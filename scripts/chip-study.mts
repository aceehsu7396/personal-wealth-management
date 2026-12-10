// Handbook 附錄 N (registered in commit 26804c2): do the securities-lending
// short ratio (N1), the day-trading share (N2) and foreign ownership (N3)
// tell anything about the next month? Descriptive checks only, no trials,
// on the validation data of 附錄 I (scripts/fundamental-data.mts
// --validation --chips2). Writes .cache/fundamental/chip-report.md.
//
//   NODE_OPTIONS=--max-old-space-size=6144 npx tsx scripts/chip-study.mts [--checks-only]
//
// --checks-only prints the correctness checks and coverage without the
// results, for a trial run before all the data is in.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { barOnOrBefore, prepareSeries, type RawStock, type Series } from '../src/lib/fundamental/data.ts'
import { SUBPERIODS } from '../src/lib/fundamental/evaluate.ts'
import { BACKTEST_END, BACKTEST_START, CACHE_DIR, LIST_SIZE } from '../src/lib/validation/spec.ts'
import { meanT, quintiles, rowOnOrBefore } from '../src/lib/validation/shortMargin.ts'

const CHECKS_ONLY = process.argv.includes('--checks-only')
const HAND = '2024-05-31'
const HAND_CODE = '2330'
// 附錄 N §3: six checks at once, so |t| ≥ 2.64 (Bonferroni, 5% overall);
// |t| ≥ 2 is listed for reference only.
const T_PASS = 2.64
const T_NOTE = 2
// The change: now minus 20 sessions before; N2 sums 20 sessions.
const LAG = 20
const WINDOW = 20
// A daily balance or ratio older than the last five sessions is missing.
const FRESH = 5
const MIN_STOCKS = 25
const started = Date.now()
const log = (msg: string) => console.log(`[chips] ${((Date.now() - started) / 1000).toFixed(0)}s ${msg}`)
const read = <T,>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null)
const file = <T,>(dataset: string, id: string) => read<T[]>(`${CACHE_DIR}/finmind/${dataset}/${id}.json`)
const byDate = <T extends { date: string }>(rows: T[]) => [...rows].sort((a, b) => a.date.localeCompare(b.date))

type PriceRow = { date: string; Trading_Volume: number }
type HoldingRow = { date: string; NumberOfSharesIssued: number; ForeignInvestmentSharesRatio: number }
type SblRow = { date: string; SBLShortSalesCurrentDayBalance: number }
type DayTradeRow = { date: string; Volume: number }

// --- Data -----------------------------------------------------------------
const listsFile = read<{ calendar: string[]; rebalances: string[]; lists: Record<string, string[]> }>(`${CACHE_DIR}/lists.json`)
if (!listsFile) throw new Error('沒有名單：先執行 npx tsx scripts/fundamental-data.mts --validation')
const { lists, rebalances } = listsFile
const fullCalendar = listsFile.calendar
const session = new Map(fullCalendar.map((d, i) => [d, i]))
const calendar = fullCalendar.filter((d) => d >= BACKTEST_START && d <= BACKTEST_END)
const codes = [...new Set(rebalances.flatMap((r) => lists[r].slice(0, LIST_SIZE)))]

interface Chips {
  sbl: { dates: string[]; balance: number[] }
  holding: { dates: string[]; issued: number[]; foreign: number[] }
  // Day-trading shares by date; null when the code has no file or rows.
  dayTrade: Map<string, number> | null
  volume: Map<string, number>
}
const series = new Map<string, Series>()
const chips = new Map<string, Chips>()
const coverage = { sbl: 0, holding: 0, dayTrade: 0 }
for (const code of codes) {
  const prices = file<PriceRow>('TaiwanStockPrice', code)
  const dividends = file('TaiwanStockDividend', code)
  if (!prices || !dividends) continue
  series.set(code, prepareSeries({ code, industry: '', prices: prices as never, dividends: dividends as never, per: [], income: [], balance: [], cashflow: [], revenue: [] } as RawStock))
  const sbl = byDate(file<SblRow>('TaiwanDailyShortSaleBalances', code) ?? [])
  const holding = byDate(file<HoldingRow>('TaiwanStockShareholding', code) ?? [])
  const dayTrade = file<DayTradeRow>('TaiwanStockDayTrading', code) ?? []
  coverage.sbl += sbl.length > 0 ? 1 : 0
  coverage.holding += holding.length > 0 ? 1 : 0
  coverage.dayTrade += dayTrade.length > 0 ? 1 : 0
  chips.set(code, {
    sbl: { dates: sbl.map((r) => r.date), balance: sbl.map((r) => Number(r.SBLShortSalesCurrentDayBalance)) },
    holding: { dates: holding.map((r) => r.date), issued: holding.map((r) => Number(r.NumberOfSharesIssued)), foreign: holding.map((r) => Number(r.ForeignInvestmentSharesRatio)) },
    dayTrade: dayTrade.length > 0 ? new Map(dayTrade.map((r) => [r.date, Number(r.Volume)])) : null,
    volume: new Map(prices.map((r) => [r.date, Number(r.Trading_Volume)])),
  })
}
log(`${series.size} 檔有價格；借券 ${coverage.sbl}、持股 ${coverage.holding}、當沖 ${coverage.dayTrade} 檔有資料`)

const latestRebalance = (date: string) => {
  let r = ''
  for (const d of rebalances) if (d <= date) r = d
  return r
}
const listAt = (date: string) => (lists[latestRebalance(date)] ?? []).slice(0, LIST_SIZE).filter((c) => series.has(c))
const sessionsBefore = (date: string, n: number): string | undefined => fullCalendar[session.get(date)! - n]

// --- The indicators (附錄 N §2), known at the close of `date` --------------
// Each value carries the latest data date it read, for the audit.
type Value = { value: number; used: string }
// The row on or before `date` if it is from the last FRESH sessions; −1 if not.
function freshRow(dates: string[], date: string): number {
  const i = rowOnOrBefore(dates, date)
  const oldest = sessionsBefore(date, FRESH - 1)
  return i >= 0 && oldest !== undefined && dates[i] >= oldest ? i : -1
}
const later = (a: string, b: string) => (a > b ? a : b)
// N1: securities-lending short balance ÷ shares issued (both in shares);
// shares issued from the row on or before the date, as registered.
function n1(c: Chips, date: string): Value | null {
  const i = freshRow(c.sbl.dates, date)
  const j = rowOnOrBefore(c.holding.dates, date)
  if (i < 0 || j < 0 || !(c.holding.issued[j] > 0) || !Number.isFinite(c.sbl.balance[i])) return null
  return { value: c.sbl.balance[i] / c.holding.issued[j], used: later(c.sbl.dates[i], c.holding.dates[j]) }
}
// N2: day-trading shares ÷ all shares traded over the last 20 sessions.
// A session without a price row is left out; one with prices but no
// day-trading row counts as no day trading.
function n2(c: Chips, date: string): Value | null {
  const k = session.get(date)
  if (!c.dayTrade || k === undefined || k < WINDOW - 1) return null
  let dayTraded = 0
  let traded = 0
  let used = ''
  for (const d of fullCalendar.slice(k - WINDOW + 1, k + 1)) {
    const v = c.volume.get(d)
    if (v === undefined) continue
    traded += v
    dayTraded += c.dayTrade.get(d) ?? 0
    used = d
  }
  return traded > 0 ? { value: dayTraded / traded, used } : null
}
// N3: foreign holdings as a share of shares issued, in %.
function n3(c: Chips, date: string): Value | null {
  const i = freshRow(c.holding.dates, date)
  if (i < 0 || !Number.isFinite(c.holding.foreign[i])) return null
  return { value: c.holding.foreign[i], used: c.holding.dates[i] }
}
const INDICATORS = [
  { id: 'N1', name: '借券放空比', at: n1, unit: (v: number) => `${(v * 100).toFixed(4)}%` },
  { id: 'N2', name: '當沖比率', at: n2, unit: (v: number) => `${(v * 100).toFixed(2)}%` },
  { id: 'N3', name: '外資持股比例', at: n3, unit: (v: number) => `${v.toFixed(2)}%` },
] as const
type Id = (typeof INDICATORS)[number]['id']

// --- Month-end groups (附錄 N §1) ------------------------------------------
// A month's last session, judged on the full calendar so November 2026
// counts.
const monthEnds = calendar.filter((d) => {
  const next = fullCalendar[session.get(d)! + 1]
  return next !== undefined && next.slice(0, 7) !== d.slice(0, 7)
})
type Month = { date: string; level: number[]; change: number[]; n: number; sizesOk: boolean; zeroLevel: number; zeroChange: number }
const months: Record<Id, Month[]> = { N1: [], N2: [], N3: [] }
const values = new Map<string, { level: number; change: number }>()
const audit = { reads: 0, late: [] as string[], returns: 0, badReturns: [] as string[] }
for (let m = 0; m + 1 < monthEnds.length; m++) {
  const t = monthEnds[m]
  const next = monthEnds[m + 1]
  const back = sessionsBefore(t, LAG)
  if (!back) continue
  const list = listAt(t)
  // Each stock's return from this month end to the next, adjusted.
  const ret = new Map<string, number>()
  for (const code of list) {
    const s = series.get(code)!
    const i0 = barOnOrBefore(s, t)
    const i1 = barOnOrBefore(s, next)
    if (i0 < 0 || s.dates[i0] !== t || i1 <= i0) continue
    audit.returns++
    if (!(s.dates[i1] > t && s.dates[i1] <= next)) audit.badReturns.push(`${t} ${code}`)
    ret.set(code, s.adjClose[i1] / s.adjClose[i0] - 1)
  }
  for (const ind of INDICATORS) {
    const rows = list
      .flatMap((code) => {
        const c = chips.get(code)
        const r = ret.get(code)
        if (!c || r === undefined) return []
        const now = ind.at(c, t)
        const then = ind.at(c, back)
        if (!now || !then) return []
        audit.reads += 2
        if (now.used > t || then.used > back) audit.late.push(`${ind.id} ${t} ${code}`)
        return [{ code, level: now.value, change: now.value - then.value, ret: r }]
      })
      // Ties fall by code, not by the list's turnover order.
      .sort((a, b) => a.code.localeCompare(b.code))
    if (rows.length < MIN_STOCKS) continue
    for (const r of rows) values.set(`${ind.id} ${t} ${r.code}`, { level: r.level, change: r.change })
    const avg = rows.reduce((a, r) => a + r.ret, 0) / rows.length
    const excess = new Map(rows.map((r) => [r.code, r.ret - avg]))
    const groupMeans = (key: 'level' | 'change') => {
      const g = quintiles(rows.map((r) => ({ key: r.code, score: r[key] })))
      return { means: g.map((cs) => cs.reduce((a, c) => a + excess.get(c)!, 0) / cs.length), sizesOk: Math.max(...g.map((x) => x.length)) - Math.min(...g.map((x) => x.length)) <= 1 }
    }
    const lv = groupMeans('level')
    const ch = groupMeans('change')
    months[ind.id].push({ date: t, level: lv.means, change: ch.means, n: rows.length, sizesOk: lv.sizesOk && ch.sizesOk, zeroLevel: rows.filter((r) => r.level === 0).length, zeroChange: rows.filter((r) => r.change === 0).length })
  }
}

// --- Correctness (附錄 N §4) -----------------------------------------------
const checks: { label: string; passed: boolean; detail: string }[] = []
checks.push({
  label: '資料日期',
  passed: audit.reads > 0 && audit.late.length === 0 && audit.badReturns.length === 0,
  detail: `指標讀取 ${audit.reads} 次，用到月底之後資料的 ${audit.late.length} 次；報酬 ${audit.returns} 筆，起點不在月底或終點不在下個月底之前的 ${audit.badReturns.length} 筆`,
})
{
  // 2330 on HAND, from the raw rows by a separate path: the last row on
  // or before the date, and 2330's own last 20 price rows.
  const raw = <T extends { date: string }>(ds: string) => byDate(file<T>(ds, HAND_CODE) ?? [])
  const prices = raw<PriceRow>('TaiwanStockPrice')
  const sbl = raw<SblRow>('TaiwanDailyShortSaleBalances')
  const holding = raw<HoldingRow>('TaiwanStockShareholding')
  const dayTrade = new Map(raw<DayTradeRow>('TaiwanStockDayTrading').map((r) => [r.date, r.Volume]))
  const lastOn = <T extends { date: string }>(rows: T[], date: string) => rows.filter((r) => r.date <= date).at(-1)
  const hand = (date: string) => {
    const s = lastOn(sbl, date)
    const h = lastOn(holding, date)
    const window = prices.filter((r) => r.date <= date).slice(-WINDOW)
    if (!s || !h || window.length < WINDOW) return null
    return {
      N1: s.SBLShortSalesCurrentDayBalance / h.NumberOfSharesIssued,
      N2: window.reduce((a, r) => a + (dayTrade.get(r.date) ?? 0), 0) / window.reduce((a, r) => a + r.Trading_Volume, 0),
      N3: h.ForeignInvestmentSharesRatio,
    }
  }
  const upTo = prices.filter((r) => r.date <= HAND)
  const backDate = upTo.at(-1 - LAG)?.date
  const now = upTo.at(-1)?.date === HAND ? hand(HAND) : null
  const then = backDate ? hand(backDate) : null
  const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
  const parts = INDICATORS.map((ind) => {
    const program = values.get(`${ind.id} ${HAND} ${HAND_CODE}`)
    if (!now || !then || !program) return { ok: false, text: `${ind.id} 沒有${program ? '手算' : '程式'}的值` }
    const level = now[ind.id]
    const change = now[ind.id] - then[ind.id]
    const ok = same(level, program.level) && same(change, program.change)
    return { ok, text: `${ind.id} ${ind.unit(level)}（20 日變化 ${ind.unit(change)}）${ok ? '' : `，程式 ${ind.unit(program.level)}（${ind.unit(program.change)}）`}` }
  })
  checks.push({ label: `手算（${HAND} ${HAND_CODE}）`, passed: parts.every((p) => p.ok), detail: `${parts.map((p) => p.text).join('；')}；20 日前是 ${backDate ?? '—'}` })
}
for (const ind of INDICATORS) {
  const ms = months[ind.id]
  checks.push({
    label: `五組人數 ${ind.id}`,
    passed: ms.length > 0 && ms.every((m) => m.sizesOk),
    detail: ms.length ? `${ms.length} 個月，每月 ${Math.min(...ms.map((m) => m.n))}～${Math.max(...ms.map((m) => m.n))} 檔，五組人數相差${ms.every((m) => m.sizesOk) ? '都不超過 1' : '有超過 1 的月份'}` : '沒有月份',
  })
}
const correct = checks.every((c) => c.passed)
const pct = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`)
const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d))
const ties = INDICATORS.map((ind) => {
  const ms = months[ind.id]
  const n = ms.reduce((a, m) => a + m.n, 0)
  return `${ind.id} 水準為 0 的占 ${pct(ms.reduce((a, m) => a + m.zeroLevel, 0) / n, 1)}、變化為 0 的占 ${pct(ms.reduce((a, m) => a + m.zeroChange, 0) / n, 1)}`
})
const checkLines = [
  '## 正確性檢查',
  '| 檢查 | 結果 | 說明 |',
  '|---|---|---|',
  ...checks.map((c) => `| ${c.label} | ${c.passed ? '✓' : '✗'} | ${c.detail} |`),
  '',
  `資料：${series.size} 檔有價格；借券 ${coverage.sbl}、持股 ${coverage.holding}、當沖 ${coverage.dayTrade} 檔有資料。同分：${ties.join('；')}。`,
  '',
]
if (CHECKS_ONLY) {
  console.log(checkLines.join('\n'))
  log(`正確性 ${correct ? '全部通過' : '有未通過'}（只做檢查，沒有計算結果）`)
  process.exit(0)
}

// --- Descriptive results (附錄 N §3) ---------------------------------------
const oosStart = calendar[Math.floor(calendar.length * 0.7)]
function describe(ms: Month[], key: 'level' | 'change') {
  const spread = (xs: Month[]) => meanT(xs.map((m) => m[key][4] - m[key][0]))
  const all = spread(ms)
  const subs = SUBPERIODS.map(([from, to]) => spread(ms.filter((m) => m.date >= from && m.date <= to)))
  const sameWay = subs.every((s) => Math.sign(s.mean) === Math.sign(all.mean))
  const strong = Math.abs(all.t) >= T_PASS
  const verdict = !correct ? '檢查未通過，待修正' : strong ? (sameWay ? '有穩定的預測力' : '有方向但不穩定') : '沒有可靠的預測力'
  return {
    all,
    subs,
    sameWay,
    note: !strong && Math.abs(all.t) >= T_NOTE,
    oos: spread(ms.filter((m) => m.date >= oosStart)),
    verdict,
    groups: [0, 1, 2, 3, 4].map((g) => meanT(ms.map((m) => m[key][g])).mean),
  }
}
const results = INDICATORS.flatMap((ind) =>
  (['level', 'change'] as const).map((key) => ({ ind, key, label: `${ind.id} ${ind.name}${key === 'level' ? '水準' : ' 20 日變化'}`, d: describe(months[ind.id], key) })),
)
const lines = [
  '# 其他籌碼指標：結果（附錄 N）',
  '',
  `產生時間：${new Date().toISOString().slice(0, 16)}。描述性檢驗，不增加試驗次數。樣本外從 ${oosStart} 起。`,
  '',
  ...checkLines,
  '## 總表（最高組減最低組，每月超額報酬）',
  '| 項目 | 每月平均 | t 值 | 月數 | 三段子期間 | 樣本外 | 判定 |',
  '|---|---|---|---|---|---|---|',
  ...results.map(({ label, d }) => `| ${label} | ${pct(d.all.mean)} | ${num(d.all.t)} | ${d.all.n} | ${d.subs.map((s) => pct(s.mean)).join('／')} | ${pct(d.oos.mean)}（t ${num(d.oos.t)}） | ${d.verdict}${d.note ? '（t 值超過 2，只供參考）' : ''} |`),
  '',
  ...results.flatMap(({ label, d }) => [
    `### ${label}（${d.verdict}）`,
    `- 五組下個月的平均超額報酬（低→高）：${d.groups.map((g) => pct(g)).join('、')}`,
    `- 最高組減最低組：每月平均 ${pct(d.all.mean)}，t 值 ${num(d.all.t)}（${d.all.n} 個月）；樣本外 ${pct(d.oos.mean)}（t ${num(d.oos.t)}）`,
    `- 三段子期間：${d.subs.map((s, i) => `${SUBPERIODS[i][0].slice(0, 7)}～${SUBPERIODS[i][1].slice(0, 7)} ${pct(s.mean)}（t ${num(s.t)}）`).join('；')}${d.sameWay ? '，方向一致' : '，方向不一致'}`,
    '',
  ]),
]
writeFileSync(`${CACHE_DIR}/chip-report.md`, lines.join('\n'))
log(`完成：${CACHE_DIR}/chip-report.md；正確性 ${correct ? '全部通過' : '有未通過'}`)
