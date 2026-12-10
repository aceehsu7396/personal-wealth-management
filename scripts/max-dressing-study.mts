// Handbook 附錄 O (registered in commit 8abf8f1): do lottery stocks (O1,
// MAX: the mean of the 5 largest daily returns over 20 sessions) and
// investment-trust buying before quarter ends (O2) tell anything about the
// next month? Descriptive checks only, no trials, on the validation data
// of 附錄 I and N. Writes .cache/fundamental/max-dressing-report.md.
//
//   NODE_OPTIONS=--max-old-space-size=6144 npx tsx scripts/max-dressing-study.mts [--checks-only]
//
// --checks-only prints the correctness checks and coverage without the
// results.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { barOnOrBefore, prepareSeries, type RawStock, type Series } from '../src/lib/fundamental/data.ts'
import { SUBPERIODS } from '../src/lib/fundamental/evaluate.ts'
import { BACKTEST_END, BACKTEST_START, CACHE_DIR, LIST_SIZE } from '../src/lib/validation/spec.ts'
import { meanT, quintiles, rowOnOrBefore } from '../src/lib/validation/shortMargin.ts'

const CHECKS_ONLY = process.argv.includes('--checks-only')
const HAND = '2024-05-31'
const HAND_CODE = '2330'
// 附錄 O §3: three checks, |t| ≥ 2.5; |t| ≥ 2 for reference only.
const T_PASS = 2.5
const T_NOTE = 2
const WINDOW = 20
const TOP_DAYS = 5
// §4: volatility as in 附錄 I S3.
const VOL_DAYS = 250
const MIN_STOCKS = 25
const QUARTER_ENDS = ['03', '06', '09', '12']
const started = Date.now()
const log = (msg: string) => console.log(`[max-dressing] ${((Date.now() - started) / 1000).toFixed(0)}s ${msg}`)
const read = <T,>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null)
const file = <T,>(dataset: string, id: string) => read<T[]>(`${CACHE_DIR}/finmind/${dataset}/${id}.json`)
const byDate = <T extends { date: string }>(rows: T[]) => [...rows].sort((a, b) => a.date.localeCompare(b.date))

type PriceRow = { date: string; close: number }
type HoldingRow = { date: string; NumberOfSharesIssued: number }
type FlowRow = { date: string; name: string; buy: number; sell: number }

// --- Data -----------------------------------------------------------------
const listsFile = read<{ calendar: string[]; rebalances: string[]; lists: Record<string, string[]> }>(`${CACHE_DIR}/lists.json`)
if (!listsFile) throw new Error('沒有名單：先執行 npx tsx scripts/fundamental-data.mts --validation')
const { lists, rebalances } = listsFile
const fullCalendar = listsFile.calendar
const session = new Map(fullCalendar.map((d, i) => [d, i]))
const calendar = fullCalendar.filter((d) => d >= BACKTEST_START && d <= BACKTEST_END)
const codes = [...new Set(rebalances.flatMap((r) => lists[r].slice(0, LIST_SIZE)))]

const series = new Map<string, Series>()
// Investment-trust net shares bought by date; shares issued by date.
const trust = new Map<string, Map<string, number>>()
const issued = new Map<string, { dates: string[]; shares: number[] }>()
for (const code of codes) {
  const prices = file<PriceRow>('TaiwanStockPrice', code)
  const dividends = file('TaiwanStockDividend', code)
  if (!prices || !dividends) continue
  series.set(code, prepareSeries({ code, industry: '', prices: prices as never, dividends: dividends as never, per: [], income: [], balance: [], cashflow: [], revenue: [] } as RawStock))
  const flows = (file<FlowRow>('TaiwanStockInstitutionalInvestorsBuySell', code) ?? []).filter((r) => r.name === 'Investment_Trust')
  if (flows.length > 0) trust.set(code, new Map(flows.map((r) => [r.date, Number(r.buy) - Number(r.sell)])))
  const holding = byDate(file<HoldingRow>('TaiwanStockShareholding', code) ?? [])
  if (holding.length > 0) issued.set(code, { dates: holding.map((r) => r.date), shares: holding.map((r) => Number(r.NumberOfSharesIssued)) })
}
log(`${series.size} 檔有價格；投信 ${trust.size}、發行股數 ${issued.size} 檔有資料`)

const latestRebalance = (date: string) => {
  let r = ''
  for (const d of rebalances) if (d <= date) r = d
  return r
}
const listAt = (date: string) => (lists[latestRebalance(date)] ?? []).slice(0, LIST_SIZE).filter((c) => series.has(c))
const later = (a: string, b: string) => (a > b ? a : b)

// --- The indicators (附錄 O §2), known at the close of `date` --------------
type Value = { value: number; used: string }
// O1: the mean of the 5 largest daily returns over the last 20 sessions;
// the stock must have prices on those sessions and the one before.
function maxOf(s: Series, date: string): Value | null {
  const k = session.get(date)
  if (k === undefined || k < WINDOW) return null
  const idx: number[] = []
  for (let j = k - WINDOW; j <= k; j++) {
    const i = s.pos.get(fullCalendar[j])
    if (i === undefined) return null
    idx.push(i)
  }
  const returns = idx.slice(1).map((i, j) => s.adjClose[i] / s.adjClose[idx[j]] - 1)
  if (!returns.every(Number.isFinite)) return null
  const top = [...returns].sort((a, b) => b - a).slice(0, TOP_DAYS)
  return { value: top.reduce((a, x) => a + x, 0) / TOP_DAYS, used: date }
}
// O2: investment-trust net shares over the last 20 sessions ÷ shares
// issued; a session with prices but no row counts as none.
function trustOf(code: string, s: Series, date: string): Value | null {
  const flows = trust.get(code)
  const shares = issued.get(code)
  const k = session.get(date)
  if (!flows || !shares || k === undefined || k < WINDOW - 1) return null
  const j = rowOnOrBefore(shares.dates, date)
  if (j < 0 || !(shares.shares[j] > 0)) return null
  let net = 0
  let used = ''
  for (const d of fullCalendar.slice(k - WINDOW + 1, k + 1)) {
    if (!s.pos.has(d)) continue
    net += flows.get(d) ?? 0
    used = d
  }
  return used ? { value: net / shares.shares[j], used: later(used, shares.dates[j]) } : null
}
// §4: the standard deviation of the last 250 daily returns.
function volOf(s: Series, date: string): number | null {
  const i = s.pos.get(date)
  if (i === undefined || i < VOL_DAYS) return null
  const rs: number[] = []
  for (let k = i - VOL_DAYS + 1; k <= i; k++) rs.push(s.adjClose[k] / s.adjClose[k - 1] - 1)
  const mean = rs.reduce((a, x) => a + x, 0) / rs.length
  const sd = Math.sqrt(rs.reduce((a, x) => a + (x - mean) ** 2, 0) / (rs.length - 1))
  return Number.isFinite(sd) && sd > 0 ? sd : null
}

// --- Month-end groups (附錄 O §1) ------------------------------------------
const monthEnds = calendar.filter((d) => {
  const next = fullCalendar[session.get(d)! + 1]
  return next !== undefined && next.slice(0, 7) !== d.slice(0, 7)
})
const isQuarterEnd = (date: string) => QUARTER_ENDS.includes(date.slice(5, 7))
type Groups = { means: number[]; spread: number; n: number; sizesOk: boolean }
type Month = { date: string; o1?: Groups; o2?: Groups; controlled?: number }
const months: Month[] = []
const values = new Map<string, { max?: number; trust?: number }>()
const audit = { reads: 0, late: [] as string[], returns: 0, badReturns: [] as string[] }
const meanOf = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length
function groupsOf(rows: { code: string; score: number; ret: number }[]): Groups {
  const avg = meanOf(rows.map((r) => r.ret))
  const ret = new Map(rows.map((r) => [r.code, r.ret - avg]))
  const g = quintiles(rows.map((r) => ({ key: r.code, score: r.score })))
  const means = g.map((cs) => meanOf(cs.map((c) => ret.get(c)!)))
  return { means, spread: means[4] - means[0], n: rows.length, sizesOk: Math.max(...g.map((x) => x.length)) - Math.min(...g.map((x) => x.length)) <= 1 }
}
for (let m = 0; m + 1 < monthEnds.length; m++) {
  const t = monthEnds[m]
  const next = monthEnds[m + 1]
  const ret = new Map<string, number>()
  for (const code of listAt(t)) {
    const s = series.get(code)!
    const i0 = barOnOrBefore(s, t)
    const i1 = barOnOrBefore(s, next)
    if (i0 < 0 || s.dates[i0] !== t || i1 <= i0) continue
    audit.returns++
    if (!(s.dates[i1] > t && s.dates[i1] <= next)) audit.badReturns.push(`${t} ${code}`)
    ret.set(code, s.adjClose[i1] / s.adjClose[i0] - 1)
  }
  // Ties fall by code.
  const codesNow = [...ret.keys()].sort()
  const month: Month = { date: t }
  const o1Rows = codesNow.flatMap((code) => {
    const v = maxOf(series.get(code)!, t)
    if (!v) return []
    audit.reads++
    if (v.used > t) audit.late.push(`O1 ${t} ${code}`)
    values.set(`${t} ${code}`, { ...values.get(`${t} ${code}`), max: v.value })
    return [{ code, score: v.value, ret: ret.get(code)! }]
  })
  if (o1Rows.length >= MIN_STOCKS) {
    month.o1 = groupsOf(o1Rows)
    // §4: within the low- and high-volatility halves.
    const withVol = o1Rows.flatMap((r) => {
      const vol = volOf(series.get(r.code)!, t)
      return vol === null ? [] : [{ ...r, vol }]
    })
    if (withVol.length >= 2 * MIN_STOCKS) {
      const sorted = [...withVol].sort((a, b) => a.vol - b.vol || a.code.localeCompare(b.code))
      const half = Math.floor(sorted.length / 2)
      const halves = [sorted.slice(0, half), sorted.slice(half)].map((h) => groupsOf(h.sort((a, b) => a.code.localeCompare(b.code))).spread)
      month.controlled = meanOf(halves)
    }
  }
  const o2Rows = codesNow.flatMap((code) => {
    const v = trustOf(code, series.get(code)!, t)
    if (!v) return []
    audit.reads++
    if (v.used > t) audit.late.push(`O2 ${t} ${code}`)
    values.set(`${t} ${code}`, { ...values.get(`${t} ${code}`), trust: v.value })
    return [{ code, score: v.value, ret: ret.get(code)! }]
  })
  if (o2Rows.length >= MIN_STOCKS) month.o2 = groupsOf(o2Rows)
  months.push(month)
}
const o1Months = months.filter((m) => m.o1)
const o2Months = months.filter((m) => m.o2)
const quarterMonths = o2Months.filter((m) => isQuarterEnd(m.date))
const otherMonths = o2Months.filter((m) => !isQuarterEnd(m.date))

// --- Correctness (附錄 O §5) -----------------------------------------------
const checks: { label: string; passed: boolean; detail: string }[] = []
checks.push({
  label: '資料日期',
  passed: audit.reads > 0 && audit.late.length === 0 && audit.badReturns.length === 0,
  detail: `指標讀取 ${audit.reads} 次，用到月底之後資料的 ${audit.late.length} 次；報酬 ${audit.returns} 筆，起點不在月底或終點不在下個月底之前的 ${audit.badReturns.length} 筆`,
})
{
  // 2330 on HAND from the raw rows by a separate path: its own last 21
  // closes (no dividend or split in that window), the investment trust's
  // rows on its last 20 trading days, the last shares-issued row.
  const prices = byDate(file<PriceRow>('TaiwanStockPrice', HAND_CODE) ?? []).filter((r) => r.date <= HAND)
  const closes = prices.slice(-(WINDOW + 1))
  const returns = closes.slice(1).map((r, i) => r.close / closes[i].close - 1)
  const handMax = [...returns].sort((a, b) => b - a).slice(0, TOP_DAYS).reduce((a, x) => a + x, 0) / TOP_DAYS
  const days = new Set(prices.slice(-WINDOW).map((r) => r.date))
  const net = (file<FlowRow>('TaiwanStockInstitutionalInvestorsBuySell', HAND_CODE) ?? []).filter((r) => r.name === 'Investment_Trust' && days.has(r.date)).reduce((a, r) => a + r.buy - r.sell, 0)
  const shares = byDate(file<HoldingRow>('TaiwanStockShareholding', HAND_CODE) ?? []).filter((r) => r.date <= HAND).at(-1)?.NumberOfSharesIssued ?? NaN
  const handTrust = net / shares
  const program = values.get(`${HAND} ${HAND_CODE}`)
  const same = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
  const ok = closes.at(-1)?.date === HAND && same(program?.max, handMax) && same(program?.trust, handTrust)
  checks.push({
    label: `手算（${HAND} ${HAND_CODE}）`,
    passed: ok,
    detail: `MAX ${(handMax * 100).toFixed(3)}%（漲最多的 5 天：${[...returns].sort((a, b) => b - a).slice(0, TOP_DAYS).map((x) => `${(x * 100).toFixed(2)}%`).join('、')}）；投信 20 日買超 ${net.toLocaleString()} 股 ÷ 發行股數 = ${(handTrust * 100).toFixed(4)}%${ok ? '，和程式相同' : `；程式 MAX ${program?.max}、投信 ${program?.trust}`}`,
  })
}
{
  const wrong = quarterMonths.filter((m) => fullCalendar[session.get(m.date)! + 1].slice(0, 7) === m.date.slice(0, 7))
  checks.push({ label: '季底日期', passed: quarterMonths.length > 0 && wrong.length === 0, detail: `${quarterMonths.length} 個季底（${quarterMonths[0]?.date}～${quarterMonths.at(-1)?.date}），都是 3、6、9、12 月的最後一個交易日${wrong.length ? `；不是的：${wrong.map((m) => m.date).join('、')}` : ''}` })
}
for (const [label, ms, key] of [['O1', o1Months, 'o1'], ['O2', o2Months, 'o2']] as const) {
  const ok = ms.length > 0 && ms.every((m) => m[key]!.sizesOk)
  checks.push({ label: `五組人數 ${label}`, passed: ok, detail: ms.length ? `${ms.length} 個月，每月 ${Math.min(...ms.map((m) => m[key]!.n))}～${Math.max(...ms.map((m) => m[key]!.n))} 檔，五組人數相差${ok ? '都不超過 1' : '有超過 1 的月份'}` : '沒有月份' })
}
const correct = checks.every((c) => c.passed)
const checkLines = [
  '## 正確性檢查',
  '| 檢查 | 結果 | 說明 |',
  '|---|---|---|',
  ...checks.map((c) => `| ${c.label} | ${c.passed ? '✓' : '✗'} | ${c.detail} |`),
  '',
  `資料：${series.size} 檔有價格；投信 ${trust.size}、發行股數 ${issued.size} 檔有資料；控制波動度的月份 ${o1Months.filter((m) => m.controlled !== undefined).length} 個。`,
  '',
]
if (CHECKS_ONLY) {
  console.log(checkLines.join('\n'))
  log(`正確性 ${correct ? '全部通過' : '有未通過'}（只做檢查，沒有計算結果）`)
  process.exit(0)
}

// --- Descriptive results (附錄 O §3, §4) -----------------------------------
const oosStart = calendar[Math.floor(calendar.length * 0.7)]
const inPeriod = (ms: Month[], from: string, to: string) => ms.filter((m) => m.date >= from && m.date <= to)
function welch(a: number[], b: number[]) {
  const va = a.length > 1 ? meanT(a) : null
  const vb = b.length > 1 ? meanT(b) : null
  if (!va || !vb) return { mean: NaN, t: NaN, n: a.length + b.length }
  const variance = (xs: number[], mu: number) => xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1)
  const se = Math.sqrt(variance(a, va.mean) / a.length + variance(b, vb.mean) / b.length)
  return { mean: va.mean - vb.mean, t: se > 0 ? (va.mean - vb.mean) / se : NaN, n: a.length + b.length }
}
type Stat = { mean: number; t: number; n: number }
function verdict(all: Stat, subs: Stat[]) {
  const strong = Math.abs(all.t) >= T_PASS
  const sameWay = subs.every((s) => Math.sign(s.mean) === Math.sign(all.mean))
  const text = !correct ? '檢查未通過，待修正' : strong ? (sameWay ? '有穩定的預測力' : '有方向但不穩定') : '沒有可靠的預測力'
  // Every check expected a negative spread (§3).
  const opposite = strong && all.mean > 0 ? '（方向和預期相反）' : ''
  return { text: text + opposite, note: !strong && Math.abs(all.t) >= T_NOTE, sameWay }
}
const spreadStat = (ms: Month[], key: 'o1' | 'o2') => meanT(ms.map((m) => m[key]!.spread))
const o1 = (() => {
  const all = spreadStat(o1Months, 'o1')
  const subs = SUBPERIODS.map(([from, to]) => spreadStat(inPeriod(o1Months, from, to), 'o1'))
  return { all, subs, oos: spreadStat(o1Months.filter((m) => m.date >= oosStart), 'o1'), groups: [0, 1, 2, 3, 4].map((g) => meanOf(o1Months.map((m) => m.o1!.means[g]))), ...verdict(all, subs) }
})()
const o2a = (() => {
  const all = spreadStat(quarterMonths, 'o2')
  const subs = SUBPERIODS.map(([from, to]) => spreadStat(inPeriod(quarterMonths, from, to), 'o2'))
  return { all, subs, oos: spreadStat(quarterMonths.filter((m) => m.date >= oosStart), 'o2'), groups: [0, 1, 2, 3, 4].map((g) => meanOf(quarterMonths.map((m) => m.o2!.means[g]))), ...verdict(all, subs) }
})()
const o2b = (() => {
  const diff = (ms: Month[]) =>
    welch(
      ms.filter((m) => isQuarterEnd(m.date)).map((m) => m.o2!.spread),
      ms.filter((m) => !isQuarterEnd(m.date)).map((m) => m.o2!.spread),
    )
  const all = diff(o2Months)
  const subs = SUBPERIODS.map(([from, to]) => diff(inPeriod(o2Months, from, to)))
  return { all, subs, oos: diff(o2Months.filter((m) => m.date >= oosStart)), quarter: spreadStat(quarterMonths, 'o2'), other: spreadStat(otherMonths, 'o2'), ...verdict(all, subs) }
})()
const controlledMonths = o1Months.filter((m) => m.controlled !== undefined)
const controlled = {
  all: meanT(controlledMonths.map((m) => m.controlled!)),
  subs: SUBPERIODS.map(([from, to]) => meanT(inPeriod(controlledMonths, from, to).map((m) => m.controlled!))),
}
const yearEnd = spreadStat(quarterMonths.filter((m) => m.date.slice(5, 7) === '12'), 'o2')

const pct = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`)
const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d))
const subText = (subs: Stat[]) => subs.map((s, i) => `${SUBPERIODS[i][0].slice(0, 7)}～${SUBPERIODS[i][1].slice(0, 7)} ${pct(s.mean)}（t ${num(s.t)}，${s.n}）`).join('；')
const lines = [
  '# 樂透股與投信季底作帳：結果（附錄 O）',
  '',
  `產生時間：${new Date().toISOString().slice(0, 16)}。描述性檢驗，不增加試驗次數。樣本外從 ${oosStart} 起。`,
  '',
  ...checkLines,
  '## 總表',
  '| 項目 | 每月平均 | t 值 | 個數 | 三段子期間 | 樣本外 | 判定 |',
  '|---|---|---|---|---|---|---|',
  `| O1 樂透股（最高組減最低組） | ${pct(o1.all.mean)} | ${num(o1.all.t)} | ${o1.all.n} | ${o1.subs.map((s) => pct(s.mean)).join('／')} | ${pct(o1.oos.mean)}（t ${num(o1.oos.t)}） | ${o1.text}${o1.note ? '（t 值超過 2，只供參考）' : ''} |`,
  `| O2a 季底後一個月（最高組減最低組） | ${pct(o2a.all.mean)} | ${num(o2a.all.t)} | ${o2a.all.n} | ${o2a.subs.map((s) => pct(s.mean)).join('／')} | ${pct(o2a.oos.mean)}（t ${num(o2a.oos.t)}） | ${o2a.text}${o2a.note ? '（t 值超過 2，只供參考）' : ''} |`,
  `| O2b 季底減平常 | ${pct(o2b.all.mean)} | ${num(o2b.all.t)} | ${o2b.all.n} | ${o2b.subs.map((s) => pct(s.mean)).join('／')} | ${pct(o2b.oos.mean)}（t ${num(o2b.oos.t)}） | ${o2b.text}${o2b.note ? '（t 值超過 2，只供參考）' : ''} |`,
  '',
  `### O1 樂透股（${o1.text}）`,
  `- 五組下個月的平均超額報酬（MAX 低→高）：${o1.groups.map((g) => pct(g)).join('、')}`,
  `- 最高組減最低組：每月平均 ${pct(o1.all.mean)}，t 值 ${num(o1.all.t)}（${o1.all.n} 個月）；樣本外 ${pct(o1.oos.mean)}（t ${num(o1.oos.t)}）`,
  `- 三段子期間：${subText(o1.subs)}，${o1.sameWay ? '方向一致' : '方向不一致'}`,
  `- 補充（控制波動度）：高、低波動兩半各自的最高組減最低組，平均每月 ${pct(controlled.all.mean)}，t 值 ${num(controlled.all.t)}（${controlled.all.n} 個月）；三段子期間 ${controlled.subs.map((s) => `${pct(s.mean)}（t ${num(s.t)}）`).join('、')}`,
  '',
  `### O2a 季底後一個月（${o2a.text}）`,
  `- 五組季底後一個月的平均超額報酬（投信買超比例 低→高）：${o2a.groups.map((g) => pct(g)).join('、')}`,
  `- 最高組減最低組：平均 ${pct(o2a.all.mean)}，t 值 ${num(o2a.all.t)}（${o2a.all.n} 個季底）；樣本外 ${pct(o2a.oos.mean)}（t ${num(o2a.oos.t)}）`,
  `- 三段子期間：${subText(o2a.subs)}，${o2a.sameWay ? '方向一致' : '方向不一致'}`,
  `- 補充（年底）：12 月底的最高組減最低組平均 ${pct(yearEnd.mean)}，t 值 ${num(yearEnd.t)}（${yearEnd.n} 個）`,
  '',
  `### O2b 季底減平常（${o2b.text}）`,
  `- 季底月份的最高組減最低組平均 ${pct(o2b.quarter.mean)}（t ${num(o2b.quarter.t)}，${o2b.quarter.n} 個）；其他月份 ${pct(o2b.other.mean)}（t ${num(o2b.other.t)}，${o2b.other.n} 個）`,
  `- 差距 ${pct(o2b.all.mean)}，Welch t 值 ${num(o2b.all.t)}；樣本外 ${pct(o2b.oos.mean)}（t ${num(o2b.oos.t)}）`,
  `- 三段子期間的差距：${subText(o2b.subs)}，${o2b.sameWay ? '方向一致' : '方向不一致'}`,
  '',
]
writeFileSync(`${CACHE_DIR}/max-dressing-report.md`, lines.join('\n'))
log(`完成：${CACHE_DIR}/max-dressing-report.md；正確性 ${correct ? '全部通過' : '有未通過'}`)
