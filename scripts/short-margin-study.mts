// Handbook 附錄 M (registered in commit 2925010): does the short-to-margin
// ratio tell anything about the next month, and do the two registered
// trials (M1 the 20 highest ratios each month, M2 the forced-cover season)
// pass? On the validation data of 附錄 I (scripts/fundamental-data.mts
// --validation). Writes .cache/fundamental/short-margin-report.md.
//
//   NODE_OPTIONS=--max-old-space-size=6144 npx tsx scripts/short-margin-study.mts
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { prepareSeries, barOnOrBefore, type RawStock, type Series } from '../src/lib/fundamental/data.ts'
import { simulate, type BookView, type Order, type SimResult } from '../src/lib/fundamental/portfolio.ts'
import type { Context } from '../src/lib/fundamental/hypothesis1.ts'
import { deflated, statsBetween, statsOf, SUBPERIODS } from '../src/lib/fundamental/evaluate.ts'
import { outOfSampleVerdict } from '../src/lib/backtest/passRule.ts'
import { createDefaultInvestmentPolicy } from '../src/lib/storage/schema.ts'
import { BACKTEST_END, BACKTEST_START, CACHE_DIR, CAPITAL, LIST_SIZE } from '../src/lib/validation/spec.ts'
import { meanT, quintiles, ratioOn, type BalanceSeries } from '../src/lib/validation/shortMargin.ts'

const TRIALS = 23
const TOP = 20
const CUT = '2020-06-30'
const HAND = '2024-05-31'
const started = Date.now()
const log = (msg: string) => console.log(`[short-margin] ${((Date.now() - started) / 1000).toFixed(0)}s ${msg}`)
const read = <T,>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null)
const file = <T,>(dataset: string, id: string) => read<T[]>(`${CACHE_DIR}/finmind/${dataset}/${id}.json`)

// --- Data -----------------------------------------------------------------
const listsFile = read<{ calendar: string[]; rebalances: string[]; lists: Record<string, string[]> }>(`${CACHE_DIR}/lists.json`)
if (!listsFile) throw new Error('沒有名單：先執行 npx tsx scripts/fundamental-data.mts --validation')
const { lists, rebalances } = listsFile
const calendar = listsFile.calendar.filter((d) => d >= BACKTEST_START && d <= BACKTEST_END)
const fullCalendar = listsFile.calendar
const codes = [...new Set(rebalances.flatMap((r) => lists[r].slice(0, LIST_SIZE)))]
const series = new Map<string, Series>()
const balances = new Map<string, BalanceSeries>()
for (const code of codes) {
  const prices = file('TaiwanStockPrice', code)
  const dividends = file('TaiwanStockDividend', code)
  if (!prices || !dividends) continue
  series.set(code, prepareSeries({ code, industry: '', prices: prices as never, dividends: dividends as never, per: [], income: [], balance: [], cashflow: [], revenue: [] } as RawStock))
  const rows = (file<{ date: string; MarginPurchaseTodayBalance: number; ShortSaleTodayBalance: number }>('TaiwanStockMarginPurchaseShortSale', code) ?? []).sort((a, b) => a.date.localeCompare(b.date))
  balances.set(code, { dates: rows.map((r) => r.date), margin: rows.map((r) => r.MarginPurchaseTodayBalance), short: rows.map((r) => r.ShortSaleTodayBalance) })
}
log(`${series.size} 檔有價格、${[...balances.values()].filter((b) => b.dates.length > 0).length} 檔有融資融券`)

const latestRebalance = (date: string) => {
  let r = ''
  for (const d of rebalances) if (d <= date) r = d
  return r
}
const listAt = (date: string) => (lists[latestRebalance(date)] ?? []).slice(0, LIST_SIZE).filter((c) => series.has(c))
const prevDay = (date: string) => fullCalendar[fullCalendar.indexOf(date) - 1] ?? date
const firstOfMonth = (date: string) => {
  const i = calendar.indexOf(date)
  return i === 0 || (i > 0 && calendar[i - 1].slice(0, 7) !== date.slice(0, 7))
}

// The ratio known before `date`'s open (the previous close), for the
// stocks of the list; records every row date used, for the audit.
const usedRows: { decision: string; row: string }[] = []
function ranked(date: string, cutoff?: string): string[] {
  const known = prevDay(date)
  return listAt(date)
    .flatMap((code) => {
      const b = balances.get(code)
      if (!b) return []
      const visible = cutoff ? { dates: b.dates.filter((d) => d <= cutoff), margin: b.margin, short: b.short } : b
      const r = ratioOn(visible, known)
      if (!r) return []
      usedRows.push({ decision: date, row: r.date })
      return [{ code, ratio: r.ratio }]
    })
    .sort((a, b) => b.ratio - a.ratio || a.code.localeCompare(b.code))
    .map((x) => x.code)
}

// --- The trials --------------------------------------------------------------
function m1(cal: string[], cutoff?: string): SimResult {
  return simulate(cal, series, CAPITAL, (view: BookView): Order[] => {
    if (!firstOfMonth(view.date)) return []
    const target = new Set(ranked(view.date, cutoff).slice(0, TOP))
    const sells = [...view.holdings.keys()].filter((c) => !target.has(c)).map((code): Order => ({ side: 'sell', code, fraction: 1, reason: '跌出前 20 名' }))
    const buys = [...target].filter((c) => !view.holdings.has(c)).map((code): Order => ({ side: 'buy', code, amount: 'split', reason: '券資比前 20 名' }))
    return [...sells, ...buys]
  })
}
const isMonthStart = (date: string, month: string) => date.slice(5, 7) === month && firstOfMonth(date)
const m2 = () =>
  simulate(calendar, series, CAPITAL, (view: BookView): Order[] => {
    if (isMonthStart(view.date, '04')) return ranked(view.date).slice(0, TOP).map((code): Order => ({ side: 'buy', code, amount: 'split', reason: '強制回補季' }))
    if (isMonthStart(view.date, '07')) return [...view.holdings.keys()].map((code): Order => ({ side: 'sell', code, fraction: 1, reason: '回補季結束' }))
    return []
  })
// B: the whole list (附錄 I); B's season version: the list April to June.
const policy = createDefaultInvestmentPolicy()
const ctx: Context = { series, lists, rebalances, policy, cache: new Map() }
const { wholeList } = await import('../src/lib/fundamental/hypothesis1.ts')
const runB = simulate(calendar, series, CAPITAL, wholeList(ctx))
const runBSeason = simulate(calendar, series, CAPITAL, (view: BookView): Order[] => {
  if (isMonthStart(view.date, '04')) return listAt(view.date).map((code): Order => ({ side: 'buy', code, amount: 'split', reason: '名單（4～6 月）' }))
  if (isMonthStart(view.date, '07')) return [...view.holdings.keys()].map((code): Order => ({ side: 'sell', code, fraction: 1, reason: '季節結束' }))
  return []
})
usedRows.length = 0
const runM1 = m1(calendar)
const runM2 = m2()
log('M1、M2、B、B 季節版完成')

const evaluate = (id: string, label: string, result: SimResult, bench: SimResult, benchLabel: string) => {
  const s = statsOf(result)
  const b = statsOf(bench)
  const closed = result.trades.filter((t) => t.exitReason !== 'end').length
  return {
    id,
    label,
    benchLabel,
    full: s.full,
    oos: s.outOfSample,
    benchOos: b.outOfSample,
    main: outOfSampleVerdict(s.outOfSample, b.outOfSample),
    closed,
    deflated: deflated(result, TRIALS)?.probability ?? null,
    subperiods: SUBPERIODS.map(([from, to]) => {
      const v = outOfSampleVerdict(statsBetween(result, from, to), statsBetween(bench, from, to))
      return { from, to, passed: v.passed, reason: v.reason }
    }),
  }
}
const outcomes = [evaluate('M1', '軋空說：券資比前 20 名，每月換股', runM1, runB, '名單全買（B）'), evaluate('M2', '強制回補季：4～6 月持有券資比前 20 名', runM2, runBSeason, 'B 季節版（4～6 月持有名單）')]

// --- Correctness (附錄 M §5) -----------------------------------------------
const checks: { label: string; passed: boolean; detail: string }[] = []
{
  const before = calendar.filter((d) => d < CUT)
  const cut = m1(calendar.filter((d) => d <= CUT), CUT)
  const fills = (r: SimResult) => r.fills.filter((f) => f.date <= before[before.length - 1]).map((f) => `${f.date} ${f.side} ${f.code} ${Math.round(f.value)}`)
  const [a, b] = [fills(runM1), fills(cut)]
  const same = a.length === b.length && a.every((x, i) => x === b[i])
  checks.push({ label: '截斷測試 M1', passed: same, detail: same ? `${a.length} 筆成交相同` : `第一個不同：${a.find((x, i) => x !== b[i]) ?? b.find((x, i) => x !== a[i])}` })
}
{
  // Rows used by M1's decisions: always before the trading day.
  usedRows.length = 0
  m1(calendar)
  const late = usedRows.filter((u) => !(u.row < u.decision))
  checks.push({ label: '資料日期', passed: late.length === 0 && usedRows.length > 0, detail: `檢查 ${usedRows.length} 次讀取，用到成交日當天或之後資料的 ${late.length} 次` })
}
{
  // 2024-05-31's five highest ratios, from the raw rows by a separate path.
  const raw = listAt(HAND).flatMap((code) => {
    const rows = (file<{ date: string; MarginPurchaseTodayBalance: number; ShortSaleTodayBalance: number }>('TaiwanStockMarginPurchaseShortSale', code) ?? []).filter((r) => r.date <= HAND)
    const last = rows.reduce<(typeof rows)[number] | null>((best, r) => (!best || r.date > best.date ? r : best), null)
    return last && last.MarginPurchaseTodayBalance >= 500 ? [{ code, ratio: last.ShortSaleTodayBalance / last.MarginPurchaseTodayBalance }] : []
  })
  const top5 = raw.sort((a, b) => b.ratio - a.ratio || a.code.localeCompare(b.code)).slice(0, 5)
  const june = calendar.find((d) => d > HAND)!
  // Held after June's trades: bought by then and not sold since its last buy.
  const holding = (code: string) => {
    const lastBuy = runM1.fills.filter((f) => f.code === code && f.side === 'buy' && f.date <= june).at(-1)?.date
    const lastSell = runM1.fills.filter((f) => f.code === code && f.side === 'sell' && f.date <= june).at(-1)?.date
    return !!lastBuy && (!lastSell || lastSell < lastBuy)
  }
  const ok = top5.every((x) => holding(x.code))
  checks.push({ label: `手算（${HAND} 券資比前 5 名）`, passed: ok && top5.length === 5, detail: `手算 ${top5.map((x) => `${x.code} ${(x.ratio * 100).toFixed(1)}%`).join('、')}；${june} 換股後${ok ? '都在持股中' : '有不在持股中的'}` })
}

// --- Descriptive check (附錄 M §2) -----------------------------------------
const monthEnds = calendar.filter((d, i) => calendar[i + 1] && calendar[i + 1].slice(0, 7) !== d.slice(0, 7))
type Month = { date: string; level: number[]; change: number[]; sizesOk: boolean; n: number }
const months: Month[] = []
for (let m = 0; m + 1 < monthEnds.length; m++) {
  const t = monthEnds[m]
  const next = monthEnds[m + 1]
  const back = fullCalendar[fullCalendar.indexOf(t) - 20]
  const rows = listAt(t).flatMap((code) => {
    const b = balances.get(code)
    const s = series.get(code)!
    if (!b || !back) return []
    const now = ratioOn(b, t)
    const then = ratioOn(b, back)
    const i0 = barOnOrBefore(s, t)
    const i1 = barOnOrBefore(s, next)
    if (!now || !then || i0 < 0 || i1 <= i0 || s.dates[i0] !== t) return []
    return [{ code, level: now.ratio, change: now.ratio - then.ratio, ret: s.adjClose[i1] / s.adjClose[i0] - 1 }]
  })
  if (rows.length < 25) continue
  const avg = rows.reduce((a, r) => a + r.ret, 0) / rows.length
  const excess = new Map(rows.map((r) => [r.code, r.ret - avg]))
  const groupMeans = (key: 'level' | 'change') => {
    const g = quintiles(rows.map((r) => ({ key: r.code, score: r[key] })))
    return { means: g.map((codes) => codes.reduce((a, c) => a + excess.get(c)!, 0) / codes.length), sizesOk: Math.max(...g.map((x) => x.length)) - Math.min(...g.map((x) => x.length)) <= 1 }
  }
  const lv = groupMeans('level')
  const ch = groupMeans('change')
  months.push({ date: t, level: lv.means, change: ch.means, sizesOk: lv.sizesOk && ch.sizesOk, n: rows.length })
}
checks.push({ label: '五組人數', passed: months.every((m) => m.sizesOk), detail: `${months.length} 個月，每月 ${Math.min(...months.map((m) => m.n))}～${Math.max(...months.map((m) => m.n))} 檔，五組人數相差都不超過 1` })
const correct = checks.every((c) => c.passed)

const oosStart = calendar[Math.floor(calendar.length * 0.7)]
const describe = (key: 'level' | 'change') => {
  const spread = (ms: Month[]) => meanT(ms.map((m) => m[key][4] - m[key][0]))
  const all = spread(months)
  const subs = SUBPERIODS.map(([from, to]) => spread(months.filter((m) => m.date >= from && m.date <= to)))
  const sameWay = subs.every((s) => Math.sign(s.mean) === Math.sign(all.mean))
  const verdict = Math.abs(all.t) >= 2 ? (sameWay ? '有穩定的預測力' : '有方向但不穩定') : '沒有可靠的預測力'
  const groups = [0, 1, 2, 3, 4].map((g) => meanT(months.map((m) => m[key][g])).mean)
  return { all, subs, oos: spread(months.filter((m) => m.date >= oosStart)), verdict, groups }
}
const level = describe('level')
const change = describe('change')

const conclusion = (o: (typeof outcomes)[number]) => {
  if (!correct) return '回測有誤，待修正'
  if (!o.main.passed || o.closed < 30 || (o.deflated ?? 0) < 0.95) return '無效'
  return o.subperiods.every((p) => p.passed) ? '有效' : '有效但不穩定'
}
const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`)
const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d))
const descLines = (name: string, d: ReturnType<typeof describe>) => [
  `### 依${name}（${d.verdict}）`,
  `- 五組下個月的平均超額報酬（低→高）：${d.groups.map((g) => pct(g, 2)).join('、')}`,
  `- 最高組減最低組：每月平均 ${pct(d.all.mean, 2)}，t 值 ${num(d.all.t)}（${d.all.n} 個月）；樣本外 ${pct(d.oos.mean, 2)}（t ${num(d.oos.t)}）`,
  `- 三段子期間：${d.subs.map((s, i) => `${SUBPERIODS[i][0].slice(0, 7)}～${SUBPERIODS[i][1].slice(0, 7)} ${pct(s.mean, 2)}（t ${num(s.t)}）`).join('；')}`,
  '',
]
const lines = [
  '# 券資比：結果（附錄 M）',
  '',
  `產生時間：${new Date().toISOString().slice(0, 16)}；試驗累計 ${TRIALS} 個。`,
  '',
  '## 正確性檢查',
  '| 檢查 | 結果 | 說明 |',
  '|---|---|---|',
  ...checks.map((c) => `| ${c.label} | ${c.passed ? '✓' : '✗'} | ${c.detail} |`),
  '',
  '## 描述性檢驗：券資比準不準',
  ...descLines('券資比水準', level),
  ...descLines('券資比 20 日變化', change),
  '## 試驗',
  '| 編號 | 策略 | 結論 | 樣本外對主要比較對象 | 平倉筆數 | 校正後機率（23） | 子期間 |',
  '|---|---|---|---|---|---|---|',
  ...outcomes.map((o) => `| ${o.id} | ${o.label} | ${conclusion(o)} | ${o.main.passed ? '✓' : '✗'} ${o.main.route === 'risk' ? '（少賠）' : ''} | ${o.closed} | ${num(o.deflated, 3)} | ${o.subperiods.map((p) => (p.passed ? '✓' : '✗')).join('')} |`),
  '',
  '| 編號 | 全期年化 | 全期最大回撤 | 全期夏普 | 樣本外年化 | 樣本外最大回撤 | 比較對象樣本外年化／回撤 |',
  '|---|---|---|---|---|---|---|',
  ...outcomes.map((o) => `| ${o.id} | ${pct(o.full.cagr)} | ${pct(o.full.maxDrawdown)} | ${num(o.full.sharpe)} | ${pct(o.oos?.cagr)} | ${pct(o.oos?.maxDrawdown)} | ${pct(o.benchOos?.cagr)}／${pct(o.benchOos?.maxDrawdown)} |`),
  '',
  `名單全買（B）全期年化 ${pct(statsOf(runB).full.cagr)}、回撤 ${pct(statsOf(runB).full.maxDrawdown)}；B 季節版全期年化 ${pct(statsOf(runBSeason).full.cagr)}、回撤 ${pct(statsOf(runBSeason).full.maxDrawdown)}。`,
  '',
  ...outcomes.flatMap((o) => [
    `### ${o.id} ${o.label}（${conclusion(o)}）`,
    `- 主要比較對象：${o.benchLabel}。${o.main.reason}`,
    `- 子期間：${o.subperiods.map((p) => `${p.from.slice(0, 7)}～${p.to.slice(0, 7)} ${p.passed ? '✓' : '✗'}（${p.reason}）`).join('；')}`,
    '',
  ]),
]
writeFileSync(`${CACHE_DIR}/short-margin-report.md`, lines.join('\n'))
log(`完成：${CACHE_DIR}/short-margin-report.md；正確性 ${correct ? '全部通過' : '有未通過'}`)
