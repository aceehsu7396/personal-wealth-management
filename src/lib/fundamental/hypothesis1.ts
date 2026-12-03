import type { InvestmentPolicy } from '../storage/schema'
import { barBefore, type Series } from './data'
import { fundamentalsAt, type Fundamentals } from './pointInTime'
import type { BookView, Order } from './portfolio'
import { LIQUIDITY_RANK, LIST_SIZE } from './spec'

// 假設一 (handbook 附錄 F §4.2): quality, earnings yield and revenue
// momentum ranked within the point-in-time list; the top 20 held equally,
// changed each quarter with a buy line (top 20) and a hold line (top 40),
// at most five swaps a quarter, no rebalancing back to equal weights.

export type Factor = 'quality' | 'value' | 'revenue'

export interface H1Config {
  size: number
  hold: number
  maxSwap: number
  factors: Factor[]
  listSize: number
}

export const H1_MAIN: H1Config = { size: 20, hold: 40, maxSwap: 5, factors: ['quality', 'value', 'revenue'], listSize: LIST_SIZE }
// A holding above this share of the portfolio is cut back to TRIM_TO.
export const TRIM_ABOVE = 0.1
export const TRIM_TO = 0.05

export interface Context {
  series: Map<string, Series>
  // Rebalance date → codes by trading value (top 300).
  lists: Record<string, string[]>
  rebalances: string[]
  policy: InvestmentPolicy
  // Codes left out on purpose (the "without the top contributor" check).
  exclude?: Set<string>
  cache?: Map<string, Fundamentals>
}

export interface ScoredStock {
  code: string
  // Why it cannot be held: a loss, a red flag, or missing data.
  excluded: string | null
  quality: number | null
  value: number | null
  revenue: number | null
  composite: number | null
  rank: number
}

// The latest real close before `date` (the decision's price).
export function priceBefore(s: Series | undefined, date: string): number | null {
  if (!s) return null
  const i = barBefore(s, date)
  return i >= 0 ? s.rawClose[i] : null
}

export function fundamentalsFor(ctx: Context, code: string, date: string): Fundamentals | null {
  const s = ctx.series.get(code)
  if (!s) return null
  const key = `${code}|${date}`
  let f = ctx.cache?.get(key)
  if (!f) {
    f = fundamentalsAt(s.raw, date, priceBefore(s, date), ctx.policy)
    ctx.cache?.set(key, f)
  }
  return f
}

// Percentiles 0–100 among the values present, ties sharing the average.
export function percentiles(values: (number | null)[]): (number | null)[] {
  const present = values.map((v, i) => ({ v, i })).filter((x): x is { v: number; i: number } => x.v !== null && Number.isFinite(x.v))
  const out: (number | null)[] = values.map(() => null)
  if (present.length === 0) return out
  const sorted = [...present].sort((a, b) => a.v - b.v)
  const n = sorted.length
  for (let k = 0; k < n; ) {
    let j = k
    while (j + 1 < n && sorted[j + 1].v === sorted[k].v) j++
    const p = n === 1 ? 50 : (((k + j) / 2) / (n - 1)) * 100
    for (let m = k; m <= j; m++) out[sorted[m].i] = p
    k = j + 1
  }
  return out
}

const mean = (xs: (number | null)[]) => {
  const ys = xs.filter((x): x is number => x !== null)
  return ys.length > 0 ? ys.reduce((a, b) => a + b, 0) / ys.length : null
}

export function scoreStocks(ctx: Context, codes: string[], date: string, factors: Factor[]): ScoredStock[] {
  const rows = codes.map((code) => {
    const f = fundamentalsFor(ctx, code, date)
    const price = priceBefore(ctx.series.get(code), date)
    const h = f?.health ?? null
    let excluded: string | null = null
    if (!f || !h || !price) excluded = '資料不足'
    else if (h.epsTtm === null || h.epsTtm <= 0) excluded = '虧損'
    else if (h.redFlags.length > 0) excluded = `紅旗：${h.redFlags.map((r) => r.label).join('、')}`
    return {
      code,
      excluded,
      financial: h?.isFinancial ?? false,
      roe: h?.roe ?? null,
      gpa: h && !h.isFinancial ? f!.grossProfitability : null,
      fscore: h && !h.isFinancial ? (h.fScore?.score ?? null) : null,
      ep: h?.epsTtm && price ? h.epsTtm / price : null,
      rev: f?.revenueYoy3 ?? null,
    }
  })
  const eligible = rows.filter((r) => !r.excluded)
  const pick = (key: 'roe' | 'gpa' | 'fscore' | 'ep' | 'rev') => percentiles(eligible.map((r) => r[key]))
  const [roe, gpa, fscore, ep, rev] = [pick('roe'), pick('gpa'), pick('fscore'), pick('ep'), pick('rev')]
  const scored = new Map<string, Omit<ScoredStock, 'rank'>>()
  eligible.forEach((r, i) => {
    // Financials: ROE only (no gross profit or F-score).
    const quality = r.financial ? roe[i] : roe[i] === null ? null : mean([roe[i], gpa[i], fscore[i]])
    const parts = { quality, value: ep[i], revenue: rev[i] }
    const used = factors.map((k) => parts[k])
    const composite = used.every((x) => x !== null) ? mean(used) : null
    scored.set(r.code, { code: r.code, excluded: composite === null ? '資料不足' : null, ...parts, composite })
  })
  const all = rows.map((r) => scored.get(r.code) ?? { code: r.code, excluded: r.excluded, quality: null, value: null, revenue: null, composite: null })
  const ranked = all.filter((s) => s.composite !== null).sort((a, b) => b.composite! - a.composite! || a.code.localeCompare(b.code))
  const rankOf = new Map(ranked.map((s, i) => [s.code, i + 1]))
  return all.map((s) => ({ ...s, rank: rankOf.get(s.code) ?? Infinity }))
}

export interface RebalanceLog {
  date: string
  eligible: number
  sells: { code: string; reason: string; forced: boolean }[]
  buys: string[]
  trims: string[]
  // The latest statement quarter and revenue month any decision used.
  quarters: string[]
  revenueMonths: string[]
}

// Holdings that must go whatever the cap: out of the liquid top 300, a
// loss or a red flag.
function forcedSells(view: BookView, scored: Map<string, ScoredStock>, liquid: Set<string>) {
  const out: { code: string; reason: string }[] = []
  for (const code of view.holdings.keys()) {
    const s = scored.get(code)
    if (!liquid.has(code)) out.push({ code, reason: '成交值掉出前 300 名' })
    else if (s?.excluded && s.excluded !== '資料不足') out.push({ code, reason: s.excluded })
  }
  return out
}

function trimOrders(view: BookView, keep: string[]): Order[] {
  const orders: Order[] = []
  for (const code of keep) {
    const h = view.holdings.get(code)
    if (!h || view.equity <= 0) continue
    const w = h.value / view.equity
    if (w > TRIM_ABOVE) orders.push({ side: 'sell', code, fraction: 1 - TRIM_TO / w, reason: `超過 ${TRIM_ABOVE * 100}%，減碼到 ${TRIM_TO * 100}%` })
  }
  return orders
}

export function listOn(ctx: Context, date: string, size: number): string[] {
  return (ctx.lists[date] ?? []).filter((c) => ctx.series.has(c) && !ctx.exclude?.has(c)).slice(0, size)
}

// The decision function for simulate(); `logs` collects each rebalance.
export function hypothesis1(ctx: Context, config: H1Config, logs: RebalanceLog[] = []) {
  const rebalance = new Set(ctx.rebalances)
  return (view: BookView): Order[] => {
    if (!rebalance.has(view.date)) return []
    const list = listOn(ctx, view.date, config.listSize)
    const liquid = new Set((ctx.lists[view.date] ?? []).slice(0, LIQUIDITY_RANK))
    const codes = [...new Set([...list, ...view.holdings.keys()])]
    const scoredList = scoreStocks(ctx, codes, view.date, config.factors)
    const scored = new Map(scoredList.map((s) => [s.code, s]))
    const forced = forcedSells(view, scored, liquid)
    const forcedSet = new Set(forced.map((f) => f.code))
    // Out of the hold zone, worst first, at most maxSwap.
    const outOfZone = [...view.holdings.keys()]
      .filter((c) => !forcedSet.has(c) && (scored.get(c)?.rank ?? Infinity) > config.hold)
      .sort((a, b) => (scored.get(b)?.rank ?? Infinity) - (scored.get(a)?.rank ?? Infinity))
      .slice(0, config.maxSwap)
      .map((code) => ({ code, reason: `排名 ${Number.isFinite(scored.get(code)?.rank) ? scored.get(code)!.rank : '—'}，掉出前 ${config.hold} 名` }))
    const sells = [...forced.map((f) => ({ ...f, forced: true })), ...outOfZone.map((f) => ({ ...f, forced: false }))]
    const sold = new Set(sells.map((s) => s.code))
    const keep = [...view.holdings.keys()].filter((c) => !sold.has(c))
    const need = Math.max(0, config.size - keep.length)
    const buys = scoredList
      .filter((s) => s.rank <= config.size && !view.holdings.has(s.code) && list.includes(s.code))
      .sort((a, b) => a.rank - b.rank)
      .slice(0, need)
      .map((s) => s.code)
    const trims = trimOrders(view, keep)
    const used = codes.map((c) => fundamentalsFor(ctx, c, view.date)).filter((f): f is Fundamentals => !!f)
    logs.push({
      date: view.date,
      eligible: scoredList.filter((s) => Number.isFinite(s.rank)).length,
      sells,
      buys,
      trims: trims.map((t) => t.code),
      quarters: [...new Set(used.map((f) => f.quarter).filter((q): q is string => !!q))].sort(),
      revenueMonths: [...new Set(used.map((f) => f.revenueMonth).filter((m): m is string => !!m))].sort(),
    })
    return [
      ...sells.map((s): Order => ({ side: 'sell', code: s.code, fraction: 1, reason: s.reason })),
      ...trims,
      ...buys.map((code): Order => ({ side: 'buy', code, amount: 'split', reason: `綜合排名 ${scored.get(code)!.rank}` })),
    ]
  }
}

// B: the whole list, bought equally once, then trading only the stocks
// that join or leave it; no rebalancing.
export function wholeList(ctx: Context) {
  const rebalance = new Set(ctx.rebalances)
  return (view: BookView): Order[] => {
    if (!rebalance.has(view.date)) return []
    const list = listOn(ctx, view.date, LIST_SIZE)
    const inList = new Set(list)
    const sells = [...view.holdings.keys()].filter((c) => !inList.has(c))
    const buys = list.filter((c) => !view.holdings.has(c))
    return [
      ...sells.map((code): Order => ({ side: 'sell', code, fraction: 1, reason: '離開名單' })),
      ...buys.map((code): Order => ({ side: 'buy', code, amount: 'split', reason: '加入名單' })),
    ]
  }
}

// C: random 20 from the same eligible stocks; each quarter as many swaps
// as 假設一 made that quarter, chosen at random.
export function randomPortfolio(ctx: Context, config: H1Config, swapsByDate: Map<string, number>, random: () => number) {
  const rebalance = new Set(ctx.rebalances)
  const shuffle = <T,>(xs: T[]) => {
    const a = [...xs]
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[a[i], a[j]] = [a[j], a[i]]
    }
    return a
  }
  return (view: BookView): Order[] => {
    if (!rebalance.has(view.date)) return []
    const list = listOn(ctx, view.date, config.listSize)
    const liquid = new Set((ctx.lists[view.date] ?? []).slice(0, LIQUIDITY_RANK))
    const codes = [...new Set([...list, ...view.holdings.keys()])]
    const scoredList = scoreStocks(ctx, codes, view.date, config.factors)
    const scored = new Map(scoredList.map((s) => [s.code, s]))
    const forced = forcedSells(view, scored, liquid).map((f) => f.code)
    const swaps = view.holdings.size === 0 ? 0 : (swapsByDate.get(view.date) ?? 0)
    const others = shuffle([...view.holdings.keys()].filter((c) => !forced.includes(c)))
    const sells = [...forced, ...others.slice(0, Math.max(0, swaps - forced.length))]
    const keep = [...view.holdings.keys()].filter((c) => !sells.includes(c))
    const pool = shuffle(scoredList.filter((s) => Number.isFinite(s.rank) && !view.holdings.has(s.code) && list.includes(s.code)).map((s) => s.code))
    const buys = pool.slice(0, Math.max(0, config.size - keep.length))
    return [
      ...sells.map((code): Order => ({ side: 'sell', code, fraction: 1, reason: '隨機' })),
      ...trimOrders(view, keep),
      ...buys.map((code): Order => ({ side: 'buy', code, amount: 'split', reason: '隨機' })),
    ]
  }
}
