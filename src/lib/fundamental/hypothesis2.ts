import { qualifies } from '../research/dailyResearch'
import { DEADLINES } from './calendar'
import { barBefore, trendAt } from './data'
import { fundamentalsFor, listOn, type Context } from './hypothesis1'
import type { Fundamentals } from './pointInTime'
import type { BookView, Order } from './portfolio'
import { LIST_SIZE } from './spec'

// 假設二 (handbook 附錄 F §4.3): the research card says whether a stock is
// cheap, the trend says when to buy. Cheap = rated 留意 or better and a
// close at or under the buy price within the last 60 trading days; then
// one full buy once the trend is no longer down and the price is still at
// or under the base fair value. Out at 1.2 × the bull value, on a
// fundamental warning, or when the trend breaks down. Version 7 confirms
// with improving revenue instead of the trend.

export type Confirmation = 'trend' | 'revenue'

export const H2_SLOTS = 20
export const CHEAP_WINDOW = 60
export const EXIT_PREMIUM = 1.2

export interface H2Log {
  date: string
  code: string
  side: 'buy' | 'sell'
  reason: string
  quarter: string | null
  revenueMonth: string | null
}

// Days the research card's numbers are recomputed: the first trading day
// after each statement deadline and after the 10th of each month.
export function refreshDays(calendar: string[]): { all: Set<string>; statements: Set<string> } {
  const all = new Set<string>()
  const statements = new Set<string>()
  const years = [...new Set(calendar.map((d) => d.slice(0, 4)))]
  for (const y of years) {
    for (let m = 1; m <= 12; m++) {
      const day = calendar.find((c) => c > `${y}-${String(m).padStart(2, '0')}-10`)
      if (day) all.add(day)
    }
    for (const d of [...DEADLINES, '03-31']) {
      const day = calendar.find((c) => c > `${y}-${d}`)
      if (day) {
        all.add(day)
        statements.add(day)
      }
    }
  }
  return { all, statements }
}

export function hypothesis2(ctx: Context, calendar: string[], confirm: Confirmation, logs: H2Log[] = []) {
  const { all: refresh, statements } = refreshDays(calendar)
  const calIndex = new Map(calendar.map((d, i) => [d, i]))
  const lastRefresh = new Map<string, string>()
  const lastCheap = new Map<string, number>()
  const lastExit = new Map<string, number>()
  const cooldown = new Set<string>()
  let currentRefresh: string | null = null

  const fundOf = (code: string): Fundamentals | null => {
    const at = lastRefresh.get(code) ?? currentRefresh
    return at ? fundamentalsFor(ctx, code, at) : null
  }

  return (view: BookView): Order[] => {
    const t = calIndex.get(view.date)!
    if (t === 0) return []
    const prev = calendar[t - 1]
    const isRefresh = refresh.has(view.date)
    if (isRefresh) currentRefresh = view.date
    if (!currentRefresh) return []
    const listDate = [...ctx.rebalances].reverse().find((d) => d <= view.date)
    const list = listDate ? listOn(ctx, listDate, LIST_SIZE) : []
    const inList = new Set(list)
    const orders: Order[] = []
    const log = (code: string, side: 'buy' | 'sell', reason: string, f: Fundamentals | null) =>
      logs.push({ date: view.date, code, side, reason, quarter: f?.quarter ?? null, revenueMonth: f?.revenueMonth ?? null })

    // Track "closed at or under the buy price" for every stock, every day.
    for (const [code, s] of ctx.series) {
      if (ctx.exclude?.has(code)) continue
      const i = barBefore(s, view.date)
      if (i < 0 || s.dates[i] !== prev) continue
      if (isRefresh) lastRefresh.set(code, view.date)
      const f = fundOf(code)
      if (f?.buyPrice && s.rawClose[i] <= f.buyPrice) lastCheap.set(code, t - 1)
    }

    // Exits.
    let held = view.holdings.size
    for (const code of view.holdings.keys()) {
      const s = ctx.series.get(code)!
      const i = barBefore(s, view.date)
      if (i < 0 || s.dates[i] !== prev) continue
      const f = fundOf(code)
      const h = f?.health
      let reason: string | null = null
      if (f?.fair && s.rawClose[i] >= f.fair.bull * EXIT_PREMIUM) reason = '漲到出清價（樂觀合理價 × 1.2）'
      else if (isRefresh && (f?.rating?.overall === 'weak' || (h?.redFlags.length ?? 0) > 0)) {
        reason = f?.rating?.overall === 'weak' ? '基本面警訊：體檢轉為偏弱' : '基本面警訊：財報紅旗'
        cooldown.add(code)
      } else {
        const tr = trendAt(s, i)
        if (tr.trendDown && tr.breakingDown) reason = '趨勢破底'
      }
      if (reason) {
        orders.push({ side: 'sell', code, fraction: 1, reason })
        lastExit.set(code, t)
        held--
        log(code, 'sell', reason, f)
      }
    }

    // Cooldowns end on a statement day with a rating of 留意 or better.
    if (statements.has(view.date)) for (const code of [...cooldown]) if (qualifies(fundOf(code)?.rating?.overall)) cooldown.delete(code)

    // Entries.
    const slots = H2_SLOTS - held
    if (slots <= 0) return orders
    const candidates: { code: string; discount: number; f: Fundamentals }[] = []
    for (const code of list) {
      if (view.holdings.has(code) || cooldown.has(code) || !inList.has(code)) continue
      const s = ctx.series.get(code)!
      const i = barBefore(s, view.date)
      if (i < 0 || s.dates[i] !== prev) continue
      const f = fundOf(code)
      if (!f?.fair || !f.buyPrice || !qualifies(f.rating?.overall)) continue
      const cheapAt = lastCheap.get(code)
      if (cheapAt === undefined || t - 1 - cheapAt >= CHEAP_WINDOW || cheapAt < (lastExit.get(code) ?? -1)) continue
      const close = s.rawClose[i]
      if (close > f.fair.base) continue
      const confirmed =
        confirm === 'trend'
          ? !trendAt(s, i).trendDown
          : f.revenueYoy3 !== null && f.revenueYoyPrev3 !== null && f.revenueYoy3 > 0 && f.revenueYoy3 > f.revenueYoyPrev3
      if (confirmed) candidates.push({ code, discount: close / f.fair.base, f })
    }
    candidates.sort((a, b) => a.discount - b.discount || a.code.localeCompare(b.code))
    for (const c of candidates.slice(0, slots)) {
      orders.push({ side: 'buy', code: c.code, amount: view.equity / H2_SLOTS, reason: confirm === 'trend' ? '便宜＋趨勢確認' : '便宜＋營收轉佳' })
      log(c.code, 'buy', `現價為基準合理價的 ${(c.discount * 100).toFixed(0)}%`, c.f)
    }
    return orders
  }
}
