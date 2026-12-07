// Runs the pre-registered strategy validation (handbook 附錄 I, commit
// a5055a0) on the data `fundamental-data.mts --validation` fetched, with
// the correctness checks, and writes .cache/fundamental/validation-report.md
// and .json. The rules, parameters and pass criteria are 附錄 I's; any
// change is a new trial.
//
//   NODE_OPTIONS=--max-old-space-size=5120 npx tsx scripts/strategy-validation.mts
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { marketCosts, runBacktest, symbolStatus, type BacktestInput, type BacktestResult, type ChipSeries, type ExtraSeries } from '../src/lib/backtest/engine.ts'
import { finmindBars } from '../src/lib/backtest/finmindPrices.ts'
import { epsFrom, marginFrom, revenueFrom, shortFrom, trustFrom } from '../src/lib/backtest/extraData.ts'
import { defaultParams } from '../src/lib/backtest/templates.ts'
import { outOfSampleVerdict } from '../src/lib/backtest/passRule.ts'
import { condenseFlows } from '../src/lib/research/chips.ts'
import { statementDeadline } from '../src/lib/fundamental/calendar.ts'
import { prepareSeries, type RawStock, type Series } from '../src/lib/fundamental/data.ts'
import { wholeList, type Context } from '../src/lib/fundamental/hypothesis1.ts'
import { simulate } from '../src/lib/fundamental/portfolio.ts'
import { deflated, statsBetween, statsOf, SUBPERIODS } from '../src/lib/fundamental/evaluate.ts'
import { createDefaultInvestmentPolicy } from '../src/lib/storage/schema.ts'
import { BACKTEST_END, BACKTEST_START, CACHE_DIR, CAPITAL, DUAL_MOMENTUM, ETF_MIX, ETF_MIX_START, ETF_MIX_SUBPERIODS, LIST_SIZE, SLOTS, TRIALS } from '../src/lib/validation/spec.ts'
import type { Bar } from '../src/lib/market/priceHistory.ts'
import type { BacktestStats } from '../src/lib/storage/schema.ts'

const started = Date.now()
const log = (msg: string) => console.log(`[strategy-validation] ${((Date.now() - started) / 1000).toFixed(0)}s ${msg}`)
const read = <T,>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null)
const file = <T,>(dataset: string, id: string) => read<T[]>(`${CACHE_DIR}/finmind/${dataset}/${id}.json`)
const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`)
const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d))

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

const listsFile = read<{ calendar: string[]; rebalances: string[]; lists: Record<string, string[]> }>(`${CACHE_DIR}/lists.json`)
if (!listsFile) throw new Error('沒有名單：先執行 npx tsx scripts/fundamental-data.mts --validation')
const { lists, rebalances } = listsFile
const calendar = listsFile.calendar.filter((d) => d >= BACKTEST_START && d <= BACKTEST_END)

const codes = [...new Set(rebalances.flatMap((r) => lists[r].slice(0, LIST_SIZE)))]
const sym = (code: string) => `TW:${code}`

type PriceRow = Parameters<typeof finmindBars>[0][number]
type DividendRow = Parameters<typeof finmindBars>[1][number]

const bars: Record<string, Bar[]> = {}
const chips: Record<string, ChipSeries> = {}
const extra: Record<string, ExtraSeries> = {}
const series = new Map<string, Series>()
const missing: string[] = []
for (const code of codes) {
  const prices = file<PriceRow>('TaiwanStockPrice', code)
  const dividends = file<DividendRow>('TaiwanStockDividend', code)
  if (!prices || !dividends) {
    missing.push(code)
    continue
  }
  const raw: RawStock = { code, industry: '', prices: prices as never, dividends: dividends as never, per: [], income: [], balance: [], cashflow: [], revenue: [] }
  series.set(code, prepareSeries(raw))
  bars[sym(code)] = finmindBars(prices.filter((p) => p.open > 0 && p.close > 0 && p.max > 0 && p.min > 0), dividends)
  const flows = condenseFlows(file('TaiwanStockInstitutionalInvestorsBuySell', code) ?? [])
  chips[sym(code)] = Object.fromEntries(flows.map(([d, f]) => [d, f]))
  extra[sym(code)] = {
    trust: trustFrom(flows),
    margin: marginFrom(file('TaiwanStockMarginPurchaseShortSale', code) ?? []),
    short: shortFrom(file('TaiwanDailyShortSaleBalances', code) ?? []),
    revenue: revenueFrom(file('TaiwanStockMonthRevenue', code) ?? []),
    eps: epsFrom(file('TaiwanStockFinancialStatements', code) ?? []),
  }
}
log(`${series.size}/${codes.length} 檔有價格${missing.length ? `，缺 ${missing.length} 檔：${missing.slice(0, 10).join('、')}` : ''}`)

const etfBars = (code: string) => {
  const prices = file<PriceRow>('TaiwanStockPrice', code)
  const dividends = file<DividendRow>('TaiwanStockDividend', code)
  if (!prices || !dividends) throw new Error(`缺 ETF ${code} 的資料`)
  return finmindBars(prices.filter((p) => p.open > 0 && p.close > 0), dividends)
}
const etf: Record<string, Bar[]> = Object.fromEntries(['0050', '00679B', '00635U'].map((c) => [sym(c), etfBars(c)]))

// The point-in-time list on a date: the latest rebalance on or before it.
const listAt = (date: string): string[] => {
  let r: string | undefined
  for (const d of rebalances) if (d <= date) r = d
  return r ? lists[r].slice(0, LIST_SIZE) : []
}
const rankCache = new Map<string, Map<string, number>>()
const rankAt = (date: string) => {
  let r = ''
  for (const d of rebalances) if (d <= date) r = d
  if (!rankCache.has(r)) rankCache.set(r, new Map((lists[r] ?? []).slice(0, LIST_SIZE).map((c, i) => [sym(c), i])))
  return rankCache.get(r)!
}
const eligible = (s: string, date: string) => rankAt(date).has(s)
const priority = (s: string, date: string) => rankAt(date).get(s) ?? 9999

// ---------------------------------------------------------------------------
// The registered trials (附錄 I §2)
// ---------------------------------------------------------------------------

// F1, F2 are compared with S4 itself (附錄 I §2.3); B is listed for reference.
type Bench = 'B' | '0050' | 'mix' | 'S4'
interface Trial {
  id: string
  label: string
  template: BacktestInput['template']
  params: Record<string, number>
  universe: 'U150' | 'ETF0050' | 'DUAL' | 'MIX'
  bench: Bench
  minTrades: number
  cadence?: 'weekly'
}
const P = (t: BacktestInput['template'], over: Record<string, number>) => ({ ...defaultParams(t), ...over })
const TRIAL_LIST: Trial[] = [
  { id: 'S1', label: '外資籌碼濾網', template: 'chip_flow', params: P('chip_flow', { flowDays: 20, trendDays: 0, atrStop: 0 }), universe: 'U150', bench: 'B', minTrades: 30 },
  { id: 'S2', label: 'ETF 趨勢濾網（0050 站上 200 日線）', template: 'ma_cross', params: P('ma_cross', { fast: 1, slow: 200, atrStop: 0 }), universe: 'ETF0050', bench: '0050', minTrades: 15 },
  { id: 'S3', label: '低波動前 10', template: 'low_vol_rotation', params: P('low_vol_rotation', { volDays: 250, topK: 10 }), universe: 'U150', bench: 'B', minTrades: 30 },
  { id: 'S4', label: '個股均線交叉 20／120', template: 'ma_cross', params: P('ma_cross', { fast: 20, slow: 120, atrStop: 3 }), universe: 'U150', bench: 'B', minTrades: 30 },
  { id: 'S5', label: '唐奇安突破 55／20', template: 'donchian', params: P('donchian', { entryDays: 55, exitDays: 20, atrStop: 2 }), universe: 'U150', bench: 'B', minTrades: 30 },
  { id: 'S6', label: '週線趨勢 10／30 週', template: 'weekly_ma', params: P('weekly_ma', { fastWeeks: 10, slowWeeks: 30, atrStop: 3 }), universe: 'U150', bench: 'B', minTrades: 30, cadence: 'weekly' },
  { id: 'S7', label: '雙動能（0050／00679B）', template: 'momentum_rotation', params: P('momentum_rotation', { lookbackMonths: 12, topK: 1, absoluteFilter: 1, skipMonths: 0 }), universe: 'DUAL', bench: '0050', minTrades: 10 },
  { id: 'S8', label: '12-1 個月動能前 10', template: 'momentum_rotation', params: P('momentum_rotation', { lookbackMonths: 12, skipMonths: 1, topK: 10, absoluteFilter: 0 }), universe: 'U150', bench: 'B', minTrades: 30 },
  { id: 'S10', label: '多資產趨勢（10 個月線）', template: 'monthly_trend', params: P('monthly_trend', { months: 10 }), universe: 'MIX', bench: 'mix', minTrades: 10 },
  { id: 'S11', label: '風險平價（60 日波動）', template: 'risk_parity', params: P('risk_parity', { volDays: 60 }), universe: 'MIX', bench: 'mix', minTrades: 36 },
  { id: 'S12', label: '投信籌碼濾網 10 日', template: 'trust_flow', params: P('trust_flow', { flowDays: 10, atrStop: 0 }), universe: 'U150', bench: 'B', minTrades: 30 },
  { id: 'S13', label: '月營收驚喜（10 個百分點）', template: 'revenue_drift', params: P('revenue_drift', { surprisePct: 10, atrStop: 0 }), universe: 'U150', bench: 'B', minTrades: 30 },
  { id: 'S14', label: '盈餘驚喜（1 個標準差）', template: 'earnings_drift', params: P('earnings_drift', { sueMin: 1, atrStop: 0 }), universe: 'U150', bench: 'B', minTrades: 30 },
  { id: 'F1', label: 'S4 ＋ 融資濾網 20%', template: 'ma_cross', params: P('ma_cross', { fast: 20, slow: 120, atrStop: 3, marginRiseMax: 20 }), universe: 'U150', bench: 'S4', minTrades: 30 },
  { id: 'F2', label: 'S4 ＋ 放空濾網 20%', template: 'ma_cross', params: P('ma_cross', { fast: 20, slow: 120, atrStop: 3, shortRiseMax: 20 }), universe: 'U150', bench: 'S4', minTrades: 30 },
]
if (TRIAL_LIST.length !== TRIALS) throw new Error('試驗數和附錄 I 不符')

const startOf = (t: Trial) => (t.universe === 'MIX' || t.universe === 'DUAL' ? ETF_MIX_START : BACKTEST_START)
const dataOf = (t: Trial): Record<string, Bar[]> =>
  t.universe === 'U150' ? bars : t.universe === 'ETF0050' ? { 'TW:0050': etf['TW:0050'] } : Object.fromEntries((t.universe === 'DUAL' ? DUAL_MOMENTUM : ETF_MIX).map((s) => [s, etf[s]]))

function inputOf(t: Trial, cut?: string): BacktestInput {
  const end = cut ?? BACKTEST_END
  const trim = <T,>(rows: Record<string, T[]>, dateOf: (x: T) => string) => (cut ? Object.fromEntries(Object.entries(rows).map(([s, r]) => [s, r.filter((x) => dateOf(x) <= cut)])) : rows)
  const data = trim(dataOf(t), (b: Bar) => b.date)
  const u150 = t.universe === 'U150'
  const cutSeries = (s: ChipSeries | undefined) => (s && cut ? Object.fromEntries(Object.entries(s).filter(([d]) => d <= cut)) : s)
  const ex = u150
    ? Object.fromEntries(
        Object.entries(extra).map(([s, e]) => [
          s,
          cut
            ? {
                trust: cutSeries(e.trust),
                margin: cutSeries(e.margin),
                short: cutSeries(e.short),
                revenue: e.revenue?.filter((r) => r.availableOn <= cut),
                eps: e.eps?.filter((r) => r.availableOn <= cut),
              }
            : e,
        ]),
      )
    : undefined
  return {
    template: t.template,
    params: t.params,
    data,
    chips: u150 ? (cut ? Object.fromEntries(Object.entries(chips).map(([s, c]) => [s, cutSeries(c)!])) : chips) : undefined,
    extra: ex,
    start: startOf(t),
    end,
    initialCapital: CAPITAL,
    costs: marketCosts(1, 0),
    sizing: { mode: 'equal', riskPercent: 1 },
    ...(u150 && t.template !== 'low_vol_rotation' && t.template !== 'momentum_rotation' ? { slots: SLOTS, priority } : {}),
    ...(u150 ? { eligible } : {}),
    ...(t.cadence ? { cadence: t.cadence, decisionDay: 5 } : {}),
  }
}

// ---------------------------------------------------------------------------
// Benchmarks
// ---------------------------------------------------------------------------

const policy = createDefaultInvestmentPolicy()
const ctx: Context = { series, lists, rebalances, policy, cache: new Map() }
const runB = simulate(calendar, series, CAPITAL, wholeList(ctx))
log('B（名單全買）完成')
const holdOf = (data: Record<string, Bar[]>, start: string) =>
  runBacktest({ template: 'buy_hold', params: {}, data, start, end: BACKTEST_END, initialCapital: CAPITAL, costs: marketCosts(1, 0), sizing: { mode: 'equal', riskPercent: 1 } })
const run0050 = holdOf({ 'TW:0050': etf['TW:0050'] }, BACKTEST_START)
const run0050From2018 = holdOf({ 'TW:0050': etf['TW:0050'] }, ETF_MIX_START)
const runMix = holdOf(Object.fromEntries(ETF_MIX.map((s) => [s, etf[s]])), ETF_MIX_START)
const runsById = new Map<string, BacktestResult>()
const benchOf = (t: Trial): BacktestResult => (t.bench === 'S4' ? runsById.get('S4')! : t.bench === 'B' ? runB : t.bench === 'mix' ? runMix : t.universe === 'DUAL' ? run0050From2018 : run0050)
const ref0050 = (t: Trial) => (startOf(t) === ETF_MIX_START ? run0050From2018 : run0050)

// ---------------------------------------------------------------------------
// Runs and criteria (附錄 I §4)
// ---------------------------------------------------------------------------

type Conclusion = '有效' | '有效但不穩定' | '無效' | '回測有誤，待修正'
interface Outcome {
  trial: Trial
  result: BacktestResult
  full: BacktestStats
  oos: BacktestStats | null
  benchFull: BacktestStats
  benchOos: BacktestStats | null
  main: ReturnType<typeof outOfSampleVerdict>
  vs0050: ReturnType<typeof outOfSampleVerdict>
  vsB: ReturnType<typeof outOfSampleVerdict> | null
  trades: number
  enoughTrades: boolean
  deflated: number | null
  subperiods: { from: string; to: string; passed: boolean; reason: string }[]
  turnoverTrades: number
}

const monthEndsBetween = (from: string, to: string) => {
  const ds = calendar.filter((d) => d >= from && d <= to)
  return ds.filter((d, i) => ds[i + 1] && ds[i + 1].slice(0, 7) !== d.slice(0, 7)).length
}

const outcomes: Outcome[] = []
for (const t of TRIAL_LIST) {
  const result = runBacktest(inputOf(t))
  runsById.set(t.id, result)
  const bench = benchOf(t)
  const s = statsOf(result)
  const b = statsOf(bench)
  const closed = result.trades.filter((x) => x.exitReason !== 'end').length
  const trades = t.template === 'risk_parity' ? monthEndsBetween(startOf(t), BACKTEST_END) : closed
  const periods = startOf(t) === ETF_MIX_START ? ETF_MIX_SUBPERIODS : SUBPERIODS
  const subperiods = periods.map(([from, to]) => {
    const v = outOfSampleVerdict(statsBetween(result, from, to), statsBetween(bench, from, to))
    return { from, to, passed: v.passed, reason: v.reason }
  })
  const d = deflated(result, TRIALS)?.probability ?? null
  outcomes.push({
    trial: t,
    result,
    full: s.full,
    oos: s.outOfSample,
    benchFull: b.full,
    benchOos: b.outOfSample,
    main: outOfSampleVerdict(s.outOfSample, b.outOfSample),
    vs0050: outOfSampleVerdict(s.outOfSample, statsOf(ref0050(t)).outOfSample),
    vsB: t.bench === 'S4' ? outOfSampleVerdict(s.outOfSample, statsOf(runB).outOfSample) : null,
    trades,
    enoughTrades: trades >= t.minTrades,
    deflated: d,
    subperiods,
    turnoverTrades: result.trades.length,
  })
  log(`${t.id} ${t.label} 完成：${closed} 筆平倉`)
}

// ---------------------------------------------------------------------------
// Correctness checks (附錄 I §5)
// ---------------------------------------------------------------------------

interface Check {
  label: string
  passed: boolean
  detail: string
}
const checks: Check[] = []

// 1. Truncation: every fill up to the cut is the same as with all data.
const CUT = '2020-06-30'
// Risk parity's partial sells and top-ups leave several closed trades per
// buy, carrying the first buy's date and the averaged price, so its buys
// are checked through the daily equity (which every fill moves) instead.
const fills = (r: BacktestResult, upTo: string, buys: boolean) =>
  [
    ...(buys ? [...new Set(r.trades.filter((x) => x.entryDate <= upTo).map((x) => `B ${x.symbol} ${x.entryDate} ${x.entryPrice.toFixed(4)}`))] : []),
    ...r.trades.filter((x) => x.exitDate <= upTo && x.exitReason !== 'end').map((x) => `S ${x.symbol} ${x.exitDate} ${x.exitPrice.toFixed(4)} ${x.shares}`),
    ...r.dates.flatMap((d, i) => (d <= upTo ? [`E ${d} ${r.equity[i].toFixed(2)}`] : [])),
  ].sort()
for (const o of outcomes) {
  const cut = runBacktest(inputOf(o.trial, CUT))
  // Orders decided on the cut day fill after it: compare up to the day before.
  const before = calendar.filter((d) => d < CUT).at(-1)!
  const buys = o.trial.template !== 'risk_parity'
  const a = fills(o.result, before, buys)
  const b = fills(cut, before, buys)
  const same = a.length === b.length && a.every((x, i) => x === b[i])
  checks.push({ label: `截斷測試 ${o.trial.id}`, passed: same, detail: same ? `${a.filter((x) => !x.startsWith('E')).length} 筆成交與 ${a.filter((x) => x.startsWith('E')).length} 日權益相同` : `完整 ${a.length} 筆、截斷 ${b.length} 筆，第一個不同：${a.find((x, i) => x !== b[i]) ?? b.find((x, i) => x !== a[i])}` })
}
log('截斷測試完成')

// 2. Data dates: revenue only after the 10th of the announcement month,
// EPS only after the statement deadline, and never for a month or quarter
// not over yet.
let audited = 0
const violations: string[] = []
for (const [s, e] of Object.entries(extra)) {
  for (const r of e.revenue ?? []) {
    audited++
    const announced = r.availableOn.slice(0, 7)
    if (!(r.availableOn > `${announced}-10`) || r.month >= announced) violations.push(`${s} 營收 ${r.month} 可用 ${r.availableOn}`)
  }
  for (const q of e.eps ?? []) {
    audited++
    if (!(q.availableOn > statementDeadline(q.quarter))) violations.push(`${s} EPS ${q.quarter} 可用 ${q.availableOn}`)
  }
}
checks.push({ label: '資料日期稽核', passed: violations.length === 0, detail: `檢查 ${audited} 筆月營收與季 EPS，違規 ${violations.length} 筆${violations.length ? `：${violations.slice(0, 3).join('；')}` : ''}` })

// 3. Hand checks: one 2024 decision per new template, recomputed here
// from the raw rows without the engine's helpers.
const HAND = '2024-05-31'
const closesTo = (b: Bar[], date: string) => b.filter((x) => x.date <= date).map((x) => x.close)
const sd = (xs: number[]) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1))
}
const heldOn = (r: BacktestResult, date: string) => new Set(r.trades.filter((x) => x.entryDate <= date && x.exitDate > date).map((x) => x.symbol))
const nextDay = calendar.find((d) => d > HAND)!
const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x))
const byId = (id: string) => outcomes.find((o) => o.trial.id === id)!

{
  // S3: the 10 lowest 250-day volatilities among the list on HAND.
  const vols = listAt(HAND)
    .map((c) => sym(c))
    .flatMap((s) => {
      const c = bars[s] ? closesTo(bars[s], HAND) : []
      if (c.length < 251) return []
      const rets = c.slice(-251).map((v, i, a) => (i === 0 ? NaN : v / a[i - 1] - 1)).slice(1)
      return [{ s, v: sd(rets) }]
    })
    .sort((a, b) => a.v - b.v || a.s.localeCompare(b.s))
  const want = new Set(vols.slice(0, 10).map((x) => x.s))
  const got = heldOn(byId('S3').result, nextDay)
  checks.push({ label: `手算 S3（${HAND} 低波動前 10）`, passed: same(want, got), detail: `手算 ${[...want].join('、')}；程式持有 ${[...got].join('、')}` })
}
{
  // S8: return from 252 to 21 sessions before HAND, top 10 in the list.
  const rets = listAt(HAND)
    .map((c) => sym(c))
    .flatMap((s) => {
      const c = bars[s] ? closesTo(bars[s], HAND) : []
      const i = c.length - 1
      if (i < 252) return []
      return [{ s, r: c[i - 21] / c[i - 252] - 1 }]
    })
    .sort((a, b) => b.r - a.r)
  const want = new Set(rets.slice(0, 10).map((x) => x.s))
  const got = heldOn(byId('S8').result, nextDay)
  checks.push({ label: `手算 S8（${HAND} 12-1 動能前 10）`, passed: same(want, got), detail: `手算 ${[...want].join('、')}；程式持有 ${[...got].join('、')}` })
}
{
  // S10: each ETF above its 210-day average on HAND.
  const want = new Set(
    ETF_MIX.filter((s) => {
      const c = closesTo(etf[s], HAND)
      return c.at(-1)! > c.slice(-210).reduce((a, b) => a + b, 0) / 210
    }),
  )
  const got = heldOn(byId('S10').result, nextDay)
  checks.push({ label: `手算 S10（${HAND} 10 個月線之上）`, passed: same(want, got), detail: `手算 ${[...want].join('、') || '無'}；程式持有 ${[...got].join('、') || '無'}` })
}
{
  // S11: inverse 60-day volatility weights on HAND, against the live reading.
  const inv = ETF_MIX.map((s) => {
    const c = closesTo(etf[s], HAND).slice(-61)
    return 1 / sd(c.slice(1).map((v, i) => v / c[i] - 1))
  })
  const total = inv.reduce((a, b) => a + b, 0)
  const want = inv.map((x) => (x / total) * 100)
  const data = Object.fromEntries(ETF_MIX.map((s) => [s, etf[s].filter((b) => b.date <= HAND)]))
  const st = symbolStatus('risk_parity', byId('S11').trial.params, data, {}, undefined, { today: HAND })
  const got = st.map((x) => Number(/目標權重 ([\d.]+)%/.exec(x.reading)?.[1]))
  const ok = got.every((g, i) => Math.abs(g - want[i]) < 0.06)
  checks.push({ label: `手算 S11（${HAND} 風險平價權重）`, passed: ok, detail: `手算 ${want.map((w) => w.toFixed(1)).join('／')}%；程式 ${got.join('／')}%` })
}
// S12–S14: one listed stock each, its reading against a hand calculation.
const handStock = sym(listAt(HAND)[0])
{
  const t = extra[handStock].trust ?? {}
  const days = bars[handStock].filter((b) => b.date <= HAND).slice(-10)
  const want = days.reduce((a, b) => a + (t[b.date] ?? NaN), 0)
  const data = { [handStock]: bars[handStock].filter((b) => b.date <= HAND) }
  const [st] = symbolStatus('trust_flow', byId('S12').trial.params, data, {}, undefined, { today: HAND }, { [handStock]: extra[handStock] })
  const lots = Number(/累計(?:買超|賣超) ([\d,]+) 張/.exec(st.reading)?.[1].replace(/,/g, ''))
  const ok = Math.round(Math.abs(want) / 1000) === lots && (want > 0) === st.reading.includes('買超')
  checks.push({ label: `手算 S12（${handStock} ${HAND} 投信 10 日）`, passed: ok, detail: `手算 ${Math.round(want / 1000)} 張；程式「${st.reading}」` })
}
{
  const rev = extra[handStock].revenue ?? []
  const usable = rev.filter((r) => r.availableOn <= HAND)
  const latest = usable.map((r) => r.month).sort().at(-1)!
  const value = (m: string) => rev.find((r) => r.month === m)?.revenue
  const shift = (m: string, k: number) => {
    const d = new Date(`${m}-01T00:00:00Z`)
    d.setUTCMonth(d.getUTCMonth() - k)
    return d.toISOString().slice(0, 7)
  }
  const yoy = (m: string) => (value(m)! / value(shift(m, 12))! - 1) * 100
  const recent = [0, 1, 2].map((k) => yoy(shift(latest, k))).reduce((a, b) => a + b, 0) / 3
  const prior = Array.from({ length: 12 }, (_, j) => yoy(shift(latest, 3 + j))).reduce((a, b) => a + b, 0) / 12
  const data = { [handStock]: bars[handStock].filter((b) => b.date <= HAND) }
  const [st] = symbolStatus('revenue_drift', byId('S13').trial.params, data, {}, undefined, { today: HAND }, { [handStock]: extra[handStock] })
  const ok = st.reading.includes(`依 ${latest} 月營收`) && st.reading.includes(`年增 ${recent.toFixed(1)}%`) && st.reading.includes(`${Math.abs(recent - prior).toFixed(1)} 個百分點`)
  checks.push({ label: `手算 S13（${handStock} ${HAND} 月營收）`, passed: ok, detail: `手算 ${latest}：近 3 月年增 ${recent.toFixed(1)}%、驚喜 ${(recent - prior).toFixed(1)}；程式「${st.reading}」` })
}
{
  const eps = (extra[handStock].eps ?? []).filter((q) => q.availableOn <= HAND).sort((a, b) => a.quarter.localeCompare(b.quarter))
  const q = eps.map((x) => x.quarter)
  const at = (k: number) => eps[eps.length - 1 - k]?.eps
  const diffs = Array.from({ length: 9 }, (_, k) => at(k) - at(k + 4))
  const want = diffs[0] / sd(diffs.slice(1))
  const data = { [handStock]: bars[handStock].filter((b) => b.date <= HAND) }
  const [st] = symbolStatus('earnings_drift', byId('S14').trial.params, data, {}, undefined, { today: HAND }, { [handStock]: extra[handStock] })
  const ok = st.reading.includes(`盈餘驚喜 ${want.toFixed(1)} 個標準差`)
  checks.push({ label: `手算 S14（${handStock} ${HAND} 盈餘驚喜，${q.at(-1)}）`, passed: ok, detail: `手算 ${want.toFixed(2)}；程式「${st.reading}」` })
}
{
  // F1, F2: no entry of the filter run was decided on a day its balance
  // had risen more than 20% over 20 sessions (computed here), and the
  // filter did stop some of S4's entries.
  for (const [id, key] of [
    ['F1', 'margin'],
    ['F2', 'short'],
  ] as const) {
    const rise = (symbol: string, entryDate: string) => {
      const b = bars[symbol]
      const i = b.findIndex((y) => y.date === entryDate) - 1
      if (i < 20) return NaN
      const s = extra[symbol][key] ?? {}
      const now = s[b[i].date]
      const then = s[b[i - 20].date]
      return now !== undefined && then !== undefined && then > 0 ? (now / then - 1) * 100 : NaN
    }
    const entries = byId(id).result.trades
    const leaks = entries.filter((x) => rise(x.symbol, x.entryDate) > 20)
    const wouldBlock = byId('S4').result.trades.filter((x) => rise(x.symbol, x.entryDate) > 20).length
    checks.push({
      label: `手算 ${id}（濾網）`,
      passed: leaks.length === 0 && wouldBlock > 0,
      detail: `${id} 的 ${entries.length} 筆進場中，決定當天增幅超過 20% 的 ${leaks.length} 筆；S4 的進場中該被擋下的 ${wouldBlock} 筆`,
    })
  }
}
const manual = read<Record<string, { passed: boolean; detail: string }>>(`${CACHE_DIR}/validation-manual.json`) ?? {}
for (const [label, m] of Object.entries(manual)) checks.push({ label, passed: m.passed, detail: m.detail })
const correct = checks.every((c) => c.passed)

// ---------------------------------------------------------------------------
// Conclusions and report
// ---------------------------------------------------------------------------

const conclusionOf = (o: Outcome): Conclusion => {
  if (!correct) return '回測有誤，待修正'
  if (!o.main.passed || !o.enoughTrades || (o.deflated ?? 0) < 0.95) return '無效'
  return o.subperiods.every((p) => p.passed) ? '有效' : '有效但不穩定'
}
const benchLabel = (t: Trial) => (t.bench === 'S4' ? 'S4 本身（不加濾網）' : t.bench === 'B' ? '名單全買（B）' : t.bench === 'mix' ? '三檔 ETF 各 1/3 持有' : '持有 0050')

const lines: string[] = [
  '# 策略驗證結果（附錄 I）',
  '',
  `產生時間：${new Date().toISOString().slice(0, 16)}；試驗 ${TRIALS} 個；名單 ${series.size} 檔。`,
  '',
  '## 正確性檢查',
  '| 檢查 | 結果 | 說明 |',
  '|---|---|---|',
  ...checks.map((c) => `| ${c.label} | ${c.passed ? '✓' : '✗'} | ${c.detail.replace(/\|/g, '／')} |`),
  '',
  '## 結論',
  '| 編號 | 策略 | 結論 | 樣本外對主要比較對象 | 平倉筆數 | 校正後機率 | 子期間 |',
  '|---|---|---|---|---|---|---|',
  ...outcomes.map(
    (o) =>
      `| ${o.trial.id} | ${o.trial.label} | ${conclusionOf(o)} | ${o.main.passed ? '✓' : '✗'} ${o.main.route === 'risk' ? '（少賠）' : ''} | ${o.trades}${o.enoughTrades ? '' : '（不足）'} | ${num(o.deflated, 3)} | ${o.subperiods.map((p) => (p.passed ? '✓' : '✗')).join('')} |`,
  ),
  '',
  '## 比較表',
  '| 編號 | 全期年化 | 全期最大回撤 | 全期夏普 | 樣本外年化 | 樣本外最大回撤 | 比較對象樣本外年化／回撤 |',
  '|---|---|---|---|---|---|---|',
  ...outcomes.map((o) => `| ${o.trial.id} | ${pct(o.full.cagr)} | ${pct(o.full.maxDrawdown)} | ${num(o.full.sharpe)} | ${pct(o.oos?.cagr)} | ${pct(o.oos?.maxDrawdown)} | ${pct(o.benchOos?.cagr)}／${pct(o.benchOos?.maxDrawdown)} |`),
  '',
  `基準：B 全期年化 ${pct(statsOf(runB).full.cagr)}、回撤 ${pct(statsOf(runB).full.maxDrawdown)}；0050 全期年化 ${pct(statsOf(run0050).full.cagr)}、回撤 ${pct(statsOf(run0050).full.maxDrawdown)}；三檔 ETF 各 1/3（2018 起）年化 ${pct(statsOf(runMix).full.cagr)}、回撤 ${pct(statsOf(runMix).full.maxDrawdown)}。`,
  '',
  '## 各策略明細',
  ...outcomes.flatMap((o) => [
    `### ${o.trial.id} ${o.trial.label}（${conclusionOf(o)}）`,
    `- 主要比較對象：${benchLabel(o.trial)}。${o.main.reason}`,
    ...(o.vsB ? [`- 對名單全買 B（參考）：${o.vsB.reason}`] : []),
    `- 對 0050（參考）：${o.vs0050.reason}`,
    `- 子期間：${o.subperiods.map((p) => `${p.from.slice(0, 7)}～${p.to.slice(0, 7)} ${p.passed ? '✓' : '✗'}（${p.reason}）`).join('；')}`,
    `- 成交筆數（含期末平倉）${o.turnoverTrades}；全期勝率 ${pct(o.full.winRate)}；曝險 ${pct(o.full.exposure)}`,
    '',
  ]),
]
writeFileSync(`${CACHE_DIR}/validation-report.md`, lines.join('\n'))
writeFileSync(
  `${CACHE_DIR}/validation-report.json`,
  JSON.stringify(
    {
      checks,
      outcomes: outcomes.map((o) => ({ id: o.trial.id, label: o.trial.label, conclusion: conclusionOf(o), main: o.main, vs0050: o.vs0050, trades: o.trades, deflated: o.deflated, subperiods: o.subperiods, full: o.full, oos: o.oos, benchOos: o.benchOos })),
      benchmarks: { B: statsOf(runB).full, '0050': statsOf(run0050).full, mix: statsOf(runMix).full },
    },
    null,
    2,
  ),
)
log(`完成：${CACHE_DIR}/validation-report.md；正確性 ${correct ? '全部通過' : '有未通過'}`)
