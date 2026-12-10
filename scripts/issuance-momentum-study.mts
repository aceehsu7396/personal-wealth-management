// Handbook 附錄 Q (registered in commit e9e66fb).
// Q1, descriptive: does net share issuance over 12 months (net of stock
// dividends and splits once they show in the share count) tell anything
// about the next month?
// Q2, trial 24: of the 30 lowest-volatility names, the 10 with the
// strongest 12-1 month momentum, monthly; judged as 附錄 I §4 against B,
// with the upgrade rule against S3.
// On the validation data of 附錄 I and N. Writes
// .cache/fundamental/round-q-report.md.
//
//   NODE_OPTIONS=--max-old-space-size=6144 npx tsx scripts/issuance-momentum-study.mts [--checks-only]
//
// --checks-only prints the correctness checks without the results.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { marketCosts, runBacktest, type BacktestInput, type BacktestResult } from '../src/lib/backtest/engine.ts'
import { dividendEvents, finmindBars } from '../src/lib/backtest/finmindPrices.ts'
import { defaultParams } from '../src/lib/backtest/templates.ts'
import { outOfSampleVerdict } from '../src/lib/backtest/passRule.ts'
import { barOnOrBefore, prepareSeries, type RawStock, type Series } from '../src/lib/fundamental/data.ts'
import { wholeList, type Context } from '../src/lib/fundamental/hypothesis1.ts'
import { simulate } from '../src/lib/fundamental/portfolio.ts'
import { deflated, statsBetween, statsOf, SUBPERIODS } from '../src/lib/fundamental/evaluate.ts'
import { detectSplits, type Bar } from '../src/lib/market/priceHistory.ts'
import { createDefaultInvestmentPolicy } from '../src/lib/storage/schema.ts'
import { BACKTEST_END, BACKTEST_START, CACHE_DIR, CAPITAL, LIST_SIZE, TRIALS } from '../src/lib/validation/spec.ts'
import { meanT, quintiles, rowOnOrBefore } from '../src/lib/validation/shortMargin.ts'

const CHECKS_ONLY = process.argv.includes('--checks-only')
// 附錄 Q §3: trial 24.
const TRIALS_Q = 24
const CUT = '2020-06-30'
const HAND = '2024-05-31'
// §2: one check, |t| ≥ 2.
const T_PASS = 2
const MIN_STOCKS = 25
// §2: a corporate action counts once the share count moved by half the
// expected ratio within 120 days.
const REFLECT_DAYS = 120
const POOL = 30
const TOP = 10
const VOL_DAYS = 250
const started = Date.now()
const log = (msg: string) => console.log(`[round-q] ${((Date.now() - started) / 1000).toFixed(0)}s ${msg}`)
const read = <T,>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null)
const file = <T,>(dataset: string, id: string) => read<T[]>(`${CACHE_DIR}/finmind/${dataset}/${id}.json`)
const byDate = <T extends { date: string }>(rows: T[]) => [...rows].sort((a, b) => a.date.localeCompare(b.date))
const validDate = (d: string | undefined): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d)
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`)
const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d))

type PriceRow = Parameters<typeof finmindBars>[0][number] & { date: string }
type DividendRow = Parameters<typeof finmindBars>[1][number]
type HoldingRow = { date: string; NumberOfSharesIssued: number }

// --- Data -----------------------------------------------------------------
const listsFile = read<{ calendar: string[]; rebalances: string[]; lists: Record<string, string[]> }>(`${CACHE_DIR}/lists.json`)
if (!listsFile) throw new Error('沒有名單：先執行 npx tsx scripts/fundamental-data.mts --validation')
const { lists, rebalances } = listsFile
const fullCalendar = listsFile.calendar
const session = new Map(fullCalendar.map((d, i) => [d, i]))
const calendar = fullCalendar.filter((d) => d >= BACKTEST_START && d <= BACKTEST_END)
const codes = [...new Set(rebalances.flatMap((r) => lists[r].slice(0, LIST_SIZE)))]
const sym = (code: string) => `TW:${code}`

// Q1: a stock dividend or split, its share ratio, and the day the share
// count showed it (null: never within 120 days).
type ShareEvent = { date: string; ratio: number; reflected: string | null }
const bars: Record<string, Bar[]> = {}
const series = new Map<string, Series>()
const shares = new Map<string, { dates: string[]; n: number[]; events: ShareEvent[] }>()
for (const code of codes) {
  const prices = file<PriceRow>('TaiwanStockPrice', code)
  const dividends = file<DividendRow>('TaiwanStockDividend', code)
  if (!prices || !dividends) continue
  series.set(code, prepareSeries({ code, industry: '', prices: prices as never, dividends: dividends as never, per: [], income: [], balance: [], cashflow: [], revenue: [] } as RawStock))
  const valid = prices.filter((p) => p.open > 0 && p.close > 0 && p.max > 0 && p.min > 0)
  bars[sym(code)] = finmindBars(valid, dividends)
  const holding = byDate(file<HoldingRow>('TaiwanStockShareholding', code) ?? []).filter((r) => Number(r.NumberOfSharesIssued) > 0)
  if (holding.length === 0) continue
  const dates = holding.map((r) => r.date)
  const n = holding.map((r) => Number(r.NumberOfSharesIssued))
  // Stock dividends on a NT$10 par, and splits found in raw prices the way
  // the adjusted prices find them (priceHistory.detectSplits).
  const rawBars: Bar[] = byDate(valid).map((p) => ({ date: p.date, open: p.open, high: p.max, low: p.min, close: p.close, volume: 0 }))
  const stock = dividends.flatMap((d) => {
    const s = (d.StockEarningsDistribution ?? 0) + (d.StockStatutorySurplus ?? 0)
    return s > 0 && validDate(d.StockExDividendTradingDate) ? [{ date: d.StockExDividendTradingDate, ratio: 1 + s / 10 }] : []
  })
  const splits = detectSplits(rawBars, dividendEvents(rawBars, dividends)).map((e) => ({ date: e.date, ratio: 1 / e.factor }))
  const events = [...stock, ...splits].map((e): ShareEvent => {
    const j = rowOnOrBefore(dates, addDays(e.date, -1))
    if (j < 0) return { ...e, reflected: null }
    const limit = addDays(e.date, REFLECT_DAYS)
    for (let k = j + 1; k < dates.length && dates[k] <= limit; k++) {
      const moved = n[k] / n[j]
      if (e.ratio > 1 ? moved >= 1 + (e.ratio - 1) / 2 : moved <= 1 - (1 - e.ratio) / 2) return { ...e, reflected: dates[k] }
    }
    return { ...e, reflected: null }
  })
  shares.set(code, { dates, n, events })
}
log(`${series.size}/${codes.length} 檔有價格；${shares.size} 檔有發行股數；配股、分割 ${[...shares.values()].reduce((a, s) => a + s.events.length, 0)} 次，${[...shares.values()].reduce((a, s) => a + s.events.filter((e) => !e.reflected).length, 0)} 次在 120 天內沒有反映在股數`)

const etfPrices = file<PriceRow>('TaiwanStockPrice', '0050')
const etfDividends = file<DividendRow>('TaiwanStockDividend', '0050')
if (!etfPrices || !etfDividends) throw new Error('缺 0050 的資料')
const etf0050 = finmindBars(etfPrices.filter((p) => p.open > 0 && p.close > 0), etfDividends)

const latestRebalance = (date: string) => {
  let r = ''
  for (const d of rebalances) if (d <= date) r = d
  return r
}
const listAt = (date: string) => (lists[latestRebalance(date)] ?? []).slice(0, LIST_SIZE)
const rankCache = new Map<string, Set<string>>()
const eligible = (s: string, date: string) => {
  const r = latestRebalance(date)
  if (!rankCache.has(r)) rankCache.set(r, new Set((lists[r] ?? []).slice(0, LIST_SIZE).map(sym)))
  return rankCache.get(r)!.has(s)
}

// --- Q2 and S3: the 附錄 I set-up of S3 -----------------------------------
const P = (over: Record<string, number>) => ({ ...defaultParams('low_vol_rotation'), ...over })
const S3_PARAMS = P({ volDays: VOL_DAYS, topK: TOP })
const Q2_PARAMS = P({ volDays: VOL_DAYS, topK: TOP, momentumPool: POOL })
function inputOf(params: Record<string, number>, cut?: string): BacktestInput {
  return {
    template: 'low_vol_rotation',
    params,
    data: cut ? Object.fromEntries(Object.entries(bars).map(([s, b]) => [s, b.filter((x) => x.date <= cut)])) : bars,
    start: BACKTEST_START,
    end: cut ?? BACKTEST_END,
    initialCapital: CAPITAL,
    costs: marketCosts(1, 0),
    sizing: { mode: 'equal', riskPercent: 1 },
    eligible,
  }
}
const ctx: Context = { series, lists, rebalances, policy: createDefaultInvestmentPolicy(), cache: new Map() }
const runB = simulate(calendar, series, CAPITAL, wholeList(ctx))
const run0050 = runBacktest({ template: 'buy_hold', params: {}, data: { 'TW:0050': etf0050 }, start: BACKTEST_START, end: BACKTEST_END, initialCapital: CAPITAL, costs: marketCosts(1, 0), sizing: { mode: 'equal', riskPercent: 1 } })
const runS3 = runBacktest(inputOf(S3_PARAMS))
const runQ2 = runBacktest(inputOf(Q2_PARAMS))
log('B、0050、S3、Q2 完成')

function evaluate(result: BacktestResult, trials: number) {
  const s = statsOf(result)
  const b = statsOf(runB)
  return {
    full: s.full,
    oos: s.outOfSample,
    benchOos: b.outOfSample,
    main: outOfSampleVerdict(s.outOfSample, b.outOfSample),
    vs0050: outOfSampleVerdict(s.outOfSample, statsOf(run0050).outOfSample),
    closed: result.trades.filter((x) => x.exitReason !== 'end').length,
    deflated: deflated(result, trials)?.probability ?? null,
    subperiods: SUBPERIODS.map(([from, to]) => {
      const v = outOfSampleVerdict(statsBetween(result, from, to), statsBetween(runB, from, to))
      return { from, to, passed: v.passed, reason: v.reason }
    }),
  }
}
const s3 = evaluate(runS3, TRIALS)
const q2 = evaluate(runQ2, TRIALS_Q)

// --- Q1: net issuance at each month end -------------------------------------
const isMonthEnd = (d: string) => {
  const next = fullCalendar[session.get(d)! + 1]
  return next !== undefined && next.slice(0, 7) !== d.slice(0, 7)
}
const monthEndOf = new Map(fullCalendar.filter(isMonthEnd).map((d) => [d.slice(0, 7), d]))
const yearBefore = (date: string) => monthEndOf.get(`${Number(date.slice(0, 4)) - 1}${date.slice(4, 7)}`)
type Value = { value: number; used: string }
function adjustedShares(code: string, date: string): Value | null {
  const s = shares.get(code)
  if (!s) return null
  const j = rowOnOrBefore(s.dates, date)
  if (j < 0) return null
  let factor = 1
  let used = s.dates[j]
  for (const e of s.events) {
    if (e.reflected && e.reflected <= date) {
      factor *= e.ratio
      if (e.reflected > used) used = e.reflected
    }
  }
  return { value: s.n[j] / factor, used }
}
function issuance(code: string, date: string): (Value & { back: string; backUsed: string }) | null {
  const back = yearBefore(date)
  if (!back) return null
  const now = adjustedShares(code, date)
  const then = adjustedShares(code, back)
  if (!now || !then) return null
  return { value: Math.log(now.value / then.value), used: now.used, back, backUsed: then.used }
}
const monthEnds = calendar.filter(isMonthEnd)
type Month = { date: string; means: number[]; spread: number; n: number; sizesOk: boolean; zeros: number }
const months: Month[] = []
const values = new Map<string, number>()
const audit = { reads: 0, late: [] as string[], returns: 0, badReturns: [] as string[] }
const meanOf = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length
for (let m = 0; m + 1 < monthEnds.length; m++) {
  const t = monthEnds[m]
  const next = monthEnds[m + 1]
  const rows = listAt(t)
    .filter((c) => series.has(c))
    .sort()
    .flatMap((code) => {
      const s = series.get(code)!
      const i0 = barOnOrBefore(s, t)
      const i1 = barOnOrBefore(s, next)
      if (i0 < 0 || s.dates[i0] !== t || i1 <= i0) return []
      const v = issuance(code, t)
      if (!v) return []
      audit.reads++
      audit.returns++
      if (v.used > t || v.backUsed > v.back) audit.late.push(`${t} ${code}`)
      if (!(s.dates[i1] > t && s.dates[i1] <= next)) audit.badReturns.push(`${t} ${code}`)
      values.set(`${t} ${code}`, v.value)
      return [{ code, score: v.value, ret: s.adjClose[i1] / s.adjClose[i0] - 1 }]
    })
  if (rows.length < MIN_STOCKS) continue
  const avg = meanOf(rows.map((r) => r.ret))
  const excess = new Map(rows.map((r) => [r.code, r.ret - avg]))
  const g = quintiles(rows.map((r) => ({ key: r.code, score: r.score })))
  const means = g.map((cs) => meanOf(cs.map((c) => excess.get(c)!)))
  months.push({ date: t, means, spread: means[4] - means[0], n: rows.length, sizesOk: Math.max(...g.map((x) => x.length)) - Math.min(...g.map((x) => x.length)) <= 1, zeros: rows.filter((r) => r.score === 0).length })
}

// --- Correctness (附錄 Q §4) -----------------------------------------------
const checks: { label: string; passed: boolean; detail: string }[] = []
{
  // S3 as 附錄 I recorded it (.cache/fundamental/validation-report.json).
  type Stored = { id: string; trades: number; deflated: number; full: { cagr: number; maxDrawdown: number; sharpe: number }; oos?: { cagr: number; maxDrawdown: number } }
  const stored = read<{ outcomes: Stored[] }>(`${CACHE_DIR}/validation-report.json`)?.outcomes.find((o) => o.id === 'S3')
  const close = (a: number | null | undefined, b: number | null | undefined) => a !== null && a !== undefined && b !== null && b !== undefined && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b))
  const ok = !!stored && stored.trades === s3.closed && close(s3.deflated, stored.deflated) && close(s3.full.cagr, stored.full.cagr) && close(s3.full.maxDrawdown, stored.full.maxDrawdown) && close(s3.full.sharpe, stored.full.sharpe) && (!stored.oos || (close(s3.oos?.cagr, stored.oos.cagr) && close(s3.oos?.maxDrawdown, stored.oos.maxDrawdown)))
  checks.push({
    label: 'S3 重跑（新參數為 0）',
    passed: ok,
    detail: `平倉 ${s3.closed} 筆、全期年化 ${pct(s3.full.cagr)}、回撤 ${pct(s3.full.maxDrawdown)}、夏普 ${num(s3.full.sharpe)}、樣本外年化 ${pct(s3.oos?.cagr)}／回撤 ${pct(s3.oos?.maxDrawdown)}、校正後機率（15）${num(s3.deflated, 3)}${ok ? '，和附錄 I 相同' : `；附錄 I：${stored ? `平倉 ${stored.trades}、年化 ${pct(stored.full.cagr)}、機率 ${num(stored.deflated, 3)}` : '找不到紀錄'}`}`,
  })
}
{
  const fills = (r: BacktestResult, upTo: string) =>
    [
      ...new Set(r.trades.filter((x) => x.entryDate <= upTo).map((x) => `B ${x.symbol} ${x.entryDate} ${x.entryPrice.toFixed(4)}`)),
      ...r.trades.filter((x) => x.exitDate <= upTo && x.exitReason !== 'end').map((x) => `S ${x.symbol} ${x.exitDate} ${x.exitPrice.toFixed(4)} ${x.shares}`),
      ...r.dates.flatMap((d, i) => (d <= upTo ? [`E ${d} ${r.equity[i].toFixed(2)}`] : [])),
    ].sort()
  const cut = runBacktest(inputOf(Q2_PARAMS, CUT))
  const before = calendar.filter((d) => d < CUT).at(-1)!
  const a = fills(runQ2, before)
  const b = fills(cut, before)
  const same = a.length === b.length && a.every((x, i) => x === b[i])
  checks.push({ label: '截斷測試 Q2', passed: same, detail: same ? `${a.filter((x) => !x.startsWith('E')).length} 筆成交與 ${a.filter((x) => x.startsWith('E')).length} 日權益相同` : `第一個不同：${a.find((x, i) => x !== b[i]) ?? b.find((x, i) => x !== a[i])}` })
}
{
  // Q2 on HAND by hand: the 30 lowest 250-day volatilities among the list
  // (names trading that day), then the 10 best returns from 252 to 21
  // sessions back.
  const sd = (xs: number[]) => {
    const m = xs.reduce((a, b) => a + b, 0) / xs.length
    return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1))
  }
  const rows = listAt(HAND).flatMap((c) => {
    const b = bars[sym(c)]
    if (!b || !b.some((x) => x.date === HAND)) return []
    const closes = b.filter((x) => x.date <= HAND).map((x) => x.close)
    if (closes.length < VOL_DAYS + 1) return []
    const rets = closes.slice(-(VOL_DAYS + 1)).map((v, i, a) => (i === 0 ? NaN : v / a[i - 1] - 1)).slice(1)
    const i = closes.length - 1
    const mom = i >= 252 ? closes[i - 21] / closes[i - 252] - 1 : NaN
    return [{ s: sym(c), vol: sd(rets), mom }]
  })
  const pool = rows.sort((a, b) => a.vol - b.vol || a.s.localeCompare(b.s)).slice(0, POOL)
  const want = new Set(pool.filter((x) => Number.isFinite(x.mom)).sort((a, b) => b.mom - a.mom).slice(0, TOP).map((x) => x.s))
  const nextDay = calendar.find((d) => d > HAND)!
  const got = new Set(runQ2.trades.filter((x) => x.entryDate <= nextDay && x.exitDate > nextDay).map((x) => x.symbol))
  const same = want.size === got.size && [...want].every((x) => got.has(x))
  checks.push({ label: `手算 Q2（${HAND}）`, passed: same && want.size === TOP, detail: `手算 ${[...want].join('、')}；程式在 ${nextDay} 持有 ${[...got].join('、')}` })
}
checks.push({
  label: 'Q1 資料日期',
  passed: audit.reads > 0 && audit.late.length === 0 && audit.badReturns.length === 0,
  detail: `讀取 ${audit.reads} 次，用到月底之後資料的 ${audit.late.length} 次；報酬 ${audit.returns} 筆，起點不在月底或終點不在下個月底之前的 ${audit.badReturns.length} 筆`,
})
{
  // 2884 on 2024-07-31 from the raw rows by a separate path: each stock
  // dividend counts from the first change in shares issued after its
  // ex-date.
  const code = '2884'
  const date = '2024-07-31'
  const holding = byDate(file<HoldingRow>('TaiwanStockShareholding', code) ?? [])
  const events = (file<DividendRow>('TaiwanStockDividend', code) ?? []).flatMap((d) => {
    const s = (d.StockEarningsDistribution ?? 0) + (d.StockStatutorySurplus ?? 0)
    return s > 0 && validDate(d.StockExDividendTradingDate) ? [{ ex: d.StockExDividendTradingDate, ratio: 1 + s / 10 }] : []
  })
  const updateOf = (ex: string) => {
    const before = holding.filter((h) => h.date < ex).at(-1)?.NumberOfSharesIssued
    return holding.find((h) => h.date >= ex && h.NumberOfSharesIssued !== before)?.date ?? '9999-12-31'
  }
  const adj = (t: string) => (holding.filter((h) => h.date <= t).at(-1)?.NumberOfSharesIssued ?? NaN) / events.filter((e) => updateOf(e.ex) <= t).reduce((a, e) => a * e.ratio, 1)
  const back = yearBefore(date)!
  const hand = Math.log(adj(date) / adj(back))
  const program = values.get(`${date} ${code}`)
  const ok = program !== undefined && Math.abs(program - hand) <= 1e-12
  checks.push({ label: `Q1 手算（${code} ${date}）`, passed: ok, detail: `淨發行比例 ${pct(hand, 3)}（股數 ${back} → ${date}，扣掉已反映的配股；${date.slice(0, 4)} 年的配股除權後股數還沒更新，不調整）${ok ? '，和程式相同' : `；程式 ${program === undefined ? '沒有值' : pct(program, 3)}`}` })
}
checks.push({ label: 'Q1 五組人數', passed: months.length > 0 && months.every((m) => m.sizesOk), detail: `${months.length} 個月，每月 ${Math.min(...months.map((m) => m.n))}～${Math.max(...months.map((m) => m.n))} 檔，五組人數相差${months.every((m) => m.sizesOk) ? '都不超過 1' : '有超過 1 的月份'}` })
const correct = checks.every((c) => c.passed)
const checkLines = ['## 正確性檢查', '| 檢查 | 結果 | 說明 |', '|---|---|---|', ...checks.map((c) => `| ${c.label} | ${c.passed ? '✓' : '✗'} | ${c.detail} |`), '']
if (CHECKS_ONLY) {
  console.log(checkLines.join('\n'))
  log(`正確性 ${correct ? '全部通過' : '有未通過'}（只做檢查，沒有計算結果）`)
  process.exit(0)
}

// --- Results ---------------------------------------------------------------
const conclusion = (o: typeof q2) => {
  if (!correct) return '回測有誤，待修正'
  if (!o.main.passed || o.closed < 30 || (o.deflated ?? 0) < 0.95) return '無效'
  return o.subperiods.every((p) => p.passed) ? '有效' : '有效但不穩定'
}
const q2Conclusion = conclusion(q2)
const upgrade = q2Conclusion === '有效' && (q2.oos?.cagr ?? -Infinity) > (s3.oos?.cagr ?? Infinity) && (q2.oos?.maxDrawdown ?? -Infinity) >= (s3.oos?.maxDrawdown ?? 0) - 0.05
const oosStart = calendar[Math.floor(calendar.length * 0.7)]
const spread = (ms: Month[]) => meanT(ms.map((m) => m.spread))
const q1 = { all: spread(months), subs: SUBPERIODS.map(([from, to]) => spread(months.filter((m) => m.date >= from && m.date <= to))), oos: spread(months.filter((m) => m.date >= oosStart)), groups: [0, 1, 2, 3, 4].map((g) => meanOf(months.map((m) => m.means[g]))) }
const q1Strong = Math.abs(q1.all.t) >= T_PASS
const q1SameWay = q1.subs.every((s) => Math.sign(s.mean) === Math.sign(q1.all.mean))
const q1Verdict = !correct ? '檢查未通過，待修正' : q1Strong ? `${q1SameWay ? '有穩定的預測力' : '有方向但不穩定'}${q1.all.mean > 0 ? '（方向和預期相反）' : ''}` : '沒有可靠的預測力'
const zeroShare = months.reduce((a, m) => a + m.zeros, 0) / months.reduce((a, m) => a + m.n, 0)
const row = (id: string, label: string, o: typeof q2, c: string) =>
  `| ${id} | ${label} | ${c} | ${pct(o.full.cagr)}／${pct(o.full.maxDrawdown)} | ${num(o.full.sharpe)} | ${pct(o.oos?.cagr)}／${pct(o.oos?.maxDrawdown)} | ${o.closed} | ${num(o.deflated, 3)} | ${o.subperiods.map((p) => (p.passed ? '✓' : '✗')).join('')} |`
const lines = [
  '# 增資稀釋與低波動＋動能：結果（附錄 Q）',
  '',
  `產生時間：${new Date().toISOString().slice(0, 16)}；Q2 是第 ${TRIALS_Q} 個試驗。樣本外從 ${oosStart} 起。`,
  '',
  ...checkLines,
  '## Q2 低波動＋動能（策略試驗）',
  '| 編號 | 策略 | 結論 | 全期年化／回撤 | 全期夏普 | 樣本外年化／回撤 | 平倉 | 校正後機率 | 子期間 |',
  '|---|---|---|---|---|---|---|---|---|',
  row('Q2', '低波動 30 檔中動能前 10', q2, q2Conclusion),
  row('S3', '低波動前 10（附錄 I，機率為 15 個試驗）', s3, '有效（附錄 I）'),
  '',
  `- 主要比較對象 B：樣本外年化 ${pct(q2.benchOos?.cagr)}、回撤 ${pct(q2.benchOos?.maxDrawdown)}。Q2：${q2.main.reason}`,
  `- 和 0050 比（參考）：${q2.vs0050.reason}`,
  `- 子期間：${q2.subperiods.map((p) => `${p.from.slice(0, 7)}～${p.to.slice(0, 7)} ${p.passed ? '✓' : '✗'}（${p.reason}）`).join('；')}`,
  `- 升級條件（Q2 有效、樣本外年化高於 S3、樣本外回撤不比 S3 差超過 5 個百分點）：${upgrade ? '成立，B 軌改用 Q2' : '不成立，B 軌維持 S3'}`,
  `- 參考：S3 在 24 個試驗下的校正後機率 ${num(deflated(runS3, TRIALS_Q)?.probability ?? null, 3)}（S3 的結論照附錄 I 的 15 個試驗，不改）`,
  '',
  `## Q1 增資稀釋（${q1Verdict}）`,
  `- 五組下個月的平均超額報酬（淨發行比例 低→高）：${q1.groups.map((g) => pct(g, 2)).join('、')}`,
  `- 最高組減最低組：每月平均 ${pct(q1.all.mean, 2)}，t 值 ${num(q1.all.t)}（${q1.all.n} 個月）；樣本外 ${pct(q1.oos.mean, 2)}（t ${num(q1.oos.t)}）`,
  `- 三段子期間：${q1.subs.map((s, i) => `${SUBPERIODS[i][0].slice(0, 7)}～${SUBPERIODS[i][1].slice(0, 7)} ${pct(s.mean, 2)}（t ${num(s.t)}）`).join('；')}，${q1SameWay ? '方向一致' : '方向不一致'}`,
  `- 淨發行比例剛好為 0（12 個月股數沒變）的占 ${pct(zeroShare)}`,
  '',
]
writeFileSync(`${CACHE_DIR}/round-q-report.md`, lines.join('\n'))
log(`完成：${CACHE_DIR}/round-q-report.md；正確性 ${correct ? '全部通過' : '有未通過'}`)
