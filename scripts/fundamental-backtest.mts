// Runs the pre-registered fundamental backtest (handbook 附錄 F, commit
// c10b0e1) on the data scripts/fundamental-data.mts fetched, with the
// automatic checks, and writes .cache/fundamental/report.md and
// report.json. Hand checks (MOPS statements, hand calculations, 0050
// against 元大's published returns) go in .cache/fundamental/manual-checks.json;
// until they are all there the conclusion stays 「回測有誤，待修正」.
//
//   npx tsx scripts/fundamental-backtest.mts            (everything)
//   RANDOM_RUNS=50 npx tsx scripts/fundamental-backtest.mts   (a quick look)
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createDefaultInvestmentPolicy } from '../src/lib/storage/schema.ts'
import { buildAutoResearch, derivedFields } from '../src/lib/research/autoResearch.ts'
import { rateAuto } from '../src/lib/research/rating.ts'
import { statementDeadline } from '../src/lib/fundamental/calendar.ts'
import { prepareSeries, type RawStock, type Series } from '../src/lib/fundamental/data.ts'
import { fundamentalsAt, type Fundamentals } from '../src/lib/fundamental/pointInTime.ts'
import { H1_MAIN, hypothesis1, priceBefore, randomPortfolio, scoreStocks, wholeList, type Context, type H1Config, type RebalanceLog } from '../src/lib/fundamental/hypothesis1.ts'
import { hypothesis2, type Confirmation, type H2Log } from '../src/lib/fundamental/hypothesis2.ts'
import { seededRandom, simulate, type BookView, type Order, type SimResult } from '../src/lib/fundamental/portfolio.ts'
import { assess, statsBetween, statsOf, turnover, type Assessment } from '../src/lib/fundamental/evaluate.ts'
import { BACKTEST_END, BACKTEST_START, CACHE_DIR, CAPITAL, LIST_SIZE, STOCK_DATASETS } from '../src/lib/fundamental/spec.ts'
import type { Fetcher } from '../src/lib/research/finmind.ts'

const TRIALS = 7
const RANDOM_RUNS = Number(process.env.RANDOM_RUNS || 1000)
const CUTS = ['2017-06-30', '2020-06-30', '2023-06-30']
const started = Date.now()
const log = (msg: string) => console.log(`[fundamental-backtest] ${((Date.now() - started) / 1000).toFixed(0)}s ${msg}`)
const policy = createDefaultInvestmentPolicy()
const read = <T,>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null)
const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`)
const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d))

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

const listsFile = read<{ calendar: string[]; rebalances: string[]; lists: Record<string, string[]> }>(`${CACHE_DIR}/lists.json`)
if (!listsFile) throw new Error('沒有名單資料：先執行 npx tsx scripts/fundamental-data.mts')
const { lists, rebalances } = listsFile
const calendar = listsFile.calendar.filter((d) => d >= BACKTEST_START && d <= BACKTEST_END)
const info = read<{ stock_id: string; industry_category: string }[]>(`${CACHE_DIR}/finmind/TaiwanStockInfo/all.json`) ?? []
const industryOf = (code: string) => {
  const rows = info.filter((r) => r.stock_id === code)
  return rows.find((r) => r.industry_category !== '電子工業')?.industry_category ?? rows[0]?.industry_category ?? ''
}
const finmindFile = (dataset: string, id: string) => read<never[]>(`${CACHE_DIR}/finmind/${dataset}/${id}.json`)

function loadRaw(code: string): RawStock | null {
  const d = Object.fromEntries(STOCK_DATASETS.map((ds) => [ds, finmindFile(ds, code)]))
  if (STOCK_DATASETS.some((ds) => d[ds] === null)) return null
  return {
    code,
    industry: industryOf(code),
    prices: d.TaiwanStockPrice!,
    dividends: d.TaiwanStockDividend!,
    per: d.TaiwanStockPER!,
    income: d.TaiwanStockFinancialStatements!,
    balance: d.TaiwanStockBalanceSheet!,
    cashflow: d.TaiwanStockCashFlowsStatement!,
    revenue: d.TaiwanStockMonthRevenue!,
  }
}

const wanted = [...new Set(rebalances.flatMap((r) => lists[r].slice(0, LIST_SIZE)))]
const raws = new Map<string, RawStock>()
for (const code of wanted) {
  const r = loadRaw(code)
  if (r) raws.set(code, r)
}
const missing = wanted.filter((c) => !raws.has(c))
log(`${raws.size}/${wanted.length} 檔有完整資料${missing.length ? `，缺 ${missing.length} 檔` : ''}`)
const series = new Map<string, Series>([...raws].map(([c, r]) => [c, prepareSeries(r)]))
const raw0050: RawStock = { code: '0050', industry: 'ETF', prices: finmindFile('TaiwanStockPrice', '0050')!, dividends: finmindFile('TaiwanStockDividend', '0050')!, per: [], income: [], balance: [], cashflow: [], revenue: [] }
const s0050 = prepareSeries(raw0050)

function makeContext(extra: Partial<Context> = {}): Context {
  return { series, lists, rebalances, policy, cache: new Map<string, Fundamentals>(), ...extra }
}
const shared = makeContext()

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

const buyHold = (code: string) => (v: BookView): Order[] => (v.holdings.size === 0 && v.cash > 1 ? [{ side: 'buy', code, amount: 'split', reason: '買進持有' }] : [])
const runA = simulate(calendar, new Map([['0050', s0050]]), CAPITAL, buyHold('0050'))
log('A（0050）完成')
const runB = simulate(calendar, series, CAPITAL, wholeList(shared))
log('B（不選股）完成')

const h1Logs: RebalanceLog[] = []
const H1_VERSIONS: { id: number; label: string; config: H1Config }[] = [
  { id: 1, label: '假設一主版本', config: H1_MAIN },
  { id: 2, label: '只用品質＋合理價', config: { ...H1_MAIN, factors: ['quality', 'value'] } },
  { id: 3, label: '只用品質', config: { ...H1_MAIN, factors: ['quality'] } },
  { id: 4, label: '持有 30 檔', config: { ...H1_MAIN, size: 30, hold: 60, maxSwap: 8 } },
  { id: 5, label: '名單前 100 名', config: { ...H1_MAIN, listSize: 100 } },
]
const runs = new Map<number, SimResult>()
for (const v of H1_VERSIONS) {
  runs.set(v.id, simulate(calendar, series, CAPITAL, hypothesis1(shared, v.config, v.id === 1 ? h1Logs : [])))
  log(`版本 ${v.id}（${v.label}）完成`)
}
const h2Logs = new Map<number, H2Log[]>()
const H2_VERSIONS: { id: number; label: string; confirm: Confirmation }[] = [
  { id: 6, label: '假設二主版本（便宜＋趨勢確認）', confirm: 'trend' },
  { id: 7, label: '假設二：便宜＋營收轉佳', confirm: 'revenue' },
]
for (const v of H2_VERSIONS) {
  const logs: H2Log[] = []
  runs.set(v.id, simulate(calendar, series, CAPITAL, hypothesis2(shared, calendar, v.confirm, logs)))
  h2Logs.set(v.id, logs)
  log(`版本 ${v.id}（${v.label}）完成`)
}

// C: random portfolios with 假設一's swaps per quarter.
const swaps = new Map(h1Logs.map((l) => [l.date, l.sells.length]))
const randomSharpes: number[] = []
const randomSharpesBy = new Map<number, number[]>()
for (let k = 0; k < RANDOM_RUNS; k++) {
  const r = simulate(calendar, series, CAPITAL, randomPortfolio(shared, H1_MAIN, swaps, seededRandom(1000 + k)))
  randomSharpes.push(statsOf(r).outOfSample?.sharpe ?? -Infinity)
  if ((k + 1) % 100 === 0) log(`隨機組合 ${k + 1}/${RANDOM_RUNS}`)
}
randomSharpesBy.set(1, randomSharpes)

// Without the top contributor.
const contribution = new Map<string, number>()
for (const t of runs.get(1)!.trades) contribution.set(t.symbol, (contribution.get(t.symbol) ?? 0) + t.pnl)
const top = [...contribution.entries()].sort((a, b) => b[1] - a[1])[0]
const runNoTop = simulate(calendar, series, CAPITAL, hypothesis1(makeContext({ exclude: new Set([top[0]]), cache: shared.cache }), H1_MAIN))
log(`拿掉 ${top[0]} 完成`)

// ---------------------------------------------------------------------------
// Layer 1: no look-ahead
// ---------------------------------------------------------------------------

function truncateRaw(r: RawStock, cut: string): RawStock {
  const le = <T extends { date: string }>(xs: T[]) => xs.filter((x) => x.date <= cut)
  return {
    ...r,
    prices: le(r.prices as never[]) as never,
    per: le(r.per),
    income: le(r.income),
    balance: le(r.balance),
    cashflow: le(r.cashflow),
    revenue: le(r.revenue),
    dividends: r.dividends.filter((d) => (d.CashExDividendTradingDate ?? '') <= cut && (d.StockExDividendTradingDate ?? '') <= cut),
  }
}
const fillKey = (r: SimResult, cut: string) => r.fills.filter((f) => f.date <= cut).map((f) => `${f.date} ${f.code} ${f.side} ${f.value.toFixed(2)} ${f.reason}`)
const truncation: { cut: string; version: number; same: boolean; detail: string }[] = []
for (const cut of CUTS) {
  const cal = calendar.filter((d) => d <= cut)
  const cutSeries = new Map([...raws].map(([c, r]) => [c, prepareSeries(truncateRaw(r, cut))] as const).filter(([, s]) => s.dates.length > 0))
  const ctx = makeContext({ series: cutSeries, rebalances: rebalances.filter((d) => d <= cut) })
  for (const [id, decide] of [
    [1, hypothesis1(ctx, H1_MAIN)],
    [6, hypothesis2(ctx, cal, 'trend')],
  ] as const) {
    const part = simulate(cal, cutSeries, CAPITAL, decide)
    const a = fillKey(runs.get(id)!, cut)
    const b = fillKey(part, cut)
    const firstDiff = a.findIndex((x, i) => x !== b[i])
    const same = a.length === b.length && firstDiff < 0
    truncation.push({ cut, version: id, same, detail: same ? `${a.length} 筆成交相同` : `第一個不同：${a[firstDiff] ?? '—'} vs ${b[firstDiff] ?? '—'}` })
  }
  log(`截斷 ${cut} 完成`)
}

// Data dates.
const announce = (month: string) => {
  const [y, m] = month.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}
let dateViolations = 0
let dateChecked = 0
const audit = (usableFrom: string, date: string) => {
  dateChecked++
  if (usableFrom >= date) dateViolations++
}
for (const l of h1Logs) {
  for (const q of l.quarters) audit(statementDeadline(q), l.date)
  for (const m of l.revenueMonths) audit(`${announce(m)}-10`, l.date)
}
for (const logs of h2Logs.values())
  for (const l of logs) {
    if (l.quarter) audit(statementDeadline(l.quarter), l.date)
    if (l.revenueMonth) audit(`${announce(l.revenueMonth)}-10`, l.date)
  }

// The lists.
const delisted = wanted.filter((c) => {
  const s = series.get(c)
  return s && s.dates[s.dates.length - 1] < '2026-11-01'
})
let notYetListed = 0
for (const d of rebalances) for (const c of lists[d].slice(0, LIST_SIZE)) if (series.get(c) && series.get(c)!.dates[0] > d) notYetListed++

// ---------------------------------------------------------------------------
// Layer 2: the site's numbers
// ---------------------------------------------------------------------------

// The research card's own code path on the cached data, as of the end.
const siteDay = '2026-12-01'
const cacheFetcher: Fetcher = async (url) => {
  const p = new URL(url).searchParams
  const dataset = p.get('dataset')!
  const id = p.get('data_id') ?? ''
  const start = p.get('start_date') ?? ''
  // The company list is not a time series: its date is when it was fetched.
  if (dataset === 'TaiwanStockInfo') return { ok: true, status: 200, json: async () => ({ status: 200, data: info.filter((r) => r.stock_id === id) }) }
  let rows = finmindFile(dataset, id) as { date: string }[] | null
  if (!rows) return { ok: false, status: 404, json: async () => ({}) }
  if (start) rows = (rows as { date?: string }[]).filter((r) => !r.date || r.date >= start) as never
  // The card opened on the morning of siteDay: nothing from that day on.
  rows = (rows as { date?: string }[]).filter((r) => !r.date || r.date < siteDay) as never
  return { ok: true, status: 200, json: async () => ({ status: 200, data: rows }) }
}
const siteCodes = [...series.keys()].filter((c) => series.get(c)!.dates.at(-1)! >= '2026-11-27').slice(0, 10)
const siteCompare: { code: string; same: boolean; detail: string }[] = []
for (const code of siteCodes) {
  try {
    const auto = await buildAutoResearch(code, siteDay, cacheFetcher)
    const site = derivedFields(auto, undefined, {})
    const siteRating = rateAuto(auto, policy)?.overall ?? null
    const ours = fundamentalsAt(raws.get(code)!, siteDay, priceBefore(series.get(code), siteDay), policy)
    const diff = Math.max(Math.abs((ours.fair?.bear ?? 0) - site.fairValueBear), Math.abs((ours.fair?.base ?? 0) - site.fairValueBase), Math.abs((ours.fair?.bull ?? 0) - site.fairValueBull))
    const same = diff <= 0.01 && (ours.rating?.overall ?? null) === siteRating
    siteCompare.push({ code, same, detail: `合理價 ${site.fairValueBear}/${site.fairValueBase}/${site.fairValueBull} vs ${ours.fair?.bear}/${ours.fair?.base}/${ours.fair?.bull}，評等 ${siteRating} vs ${ours.rating?.overall}` })
  } catch (e) {
    siteCompare.push({ code, same: false, detail: `失敗：${(e as Error).message}` })
  }
}

// Numbers for the hand checks (manual-checks.json).
const handDate = '2020-09-01'
const hand2330 = raws.has('2330') ? fundamentalsAt(raws.get('2330')!, handDate, priceBefore(series.get('2330'), handDate), policy) : null
const handTop5 = scoreStocks(shared, [...new Set([...(lists[handDate] ?? []).slice(0, LIST_SIZE)])].filter((c) => series.has(c)), handDate, H1_MAIN.factors)
  .filter((s) => Number.isFinite(s.rank))
  .sort((a, b) => a.rank - b.rank)
  .slice(0, 5)

const yearly = [...new Set(calendar.map((d) => d.slice(0, 4)))].map((y) => {
  const s = statsBetween(runA, `${y}-01-01`, `${y}-12-31`)
  return { year: y, ret: s?.totalReturn ?? null }
})

// ---------------------------------------------------------------------------
// Manual checks and the verdicts
// ---------------------------------------------------------------------------

type Manual = Record<string, { passed: boolean; detail: string }>
const manual = read<Manual>(`${CACHE_DIR}/manual-checks.json`) ?? {}
const MANUAL_KEYS: Record<string, string> = {
  mops: '財報修正抽查（公開資訊觀測站原始財報，EPS 差異 ≤ 1%）',
  hand2330: '手算 2330 在 2020-09-01 的合理價、買進價與條件',
  handTop5: '手算 2020-09-01 前 5 名的三個分數與綜合排名',
  unitTests: '合成資料單元測試（vitest）',
  yuanta: '0050 含息報酬與元大投信公布的年度報酬，每年相差 ≤ 0.5 個百分點',
}
const layer1 = [
  ...truncation.map((t) => ({ label: `截斷測試 ${t.cut}（版本 ${t.version}）`, passed: t.same, detail: t.detail })),
  { label: '資料日期稽核', passed: dateViolations === 0 && dateChecked > 0, detail: `檢查 ${dateChecked} 筆，違規 ${dateViolations} 筆` },
  { label: '名單稽核', passed: notYetListed === 0 && delisted.length > 0, detail: `名單中之後下市 ${delisted.length} 檔；尚未上市就入選 ${notYetListed} 次` },
  { label: MANUAL_KEYS.mops, passed: !!manual.mops?.passed, detail: manual.mops?.detail ?? '尚未檢查' },
]
const layer2 = [
  { label: '今天的合理價與評等，和網站研究卡的程式比對（10 檔）', passed: siteCompare.length > 0 && siteCompare.every((s) => s.same), detail: `${siteCompare.filter((s) => s.same).length}/${siteCompare.length} 檔相同` },
  ...(['hand2330', 'handTop5', 'unitTests', 'yuanta'] as const).map((k) => ({ label: MANUAL_KEYS[k], passed: !!manual[k]?.passed, detail: manual[k]?.detail ?? '尚未檢查' })),
]
const correctness = [...layer1, ...layer2].every((c) => c.passed) && missing.length === 0

const allRandom = randomSharpesBy.get(1)!
const oosStart = calendar[Math.floor((calendar.length - 1) * 0.7)]
const assessments = new Map<number, Assessment>()
for (const v of [...H1_VERSIONS, ...H2_VERSIONS]) {
  const r = runs.get(v.id)!
  const isH1 = v.id <= 5
  const rebalanced = h1Logs.length
  const avgHold = r.positions.reduce((a, b) => a + b, 0) / r.positions.length
  const closed = r.trades.filter((t) => t.exitReason !== 'end')
  const oosTrades = closed.filter((t) => t.exitDate >= oosStart).length
  const periods = isH1
    ? { count: rebalanced, passed: rebalanced >= 40 && avgHold >= 15, label: `${rebalanced} 個換股期，平均持股 ${avgHold.toFixed(1)} 檔` }
    : { count: closed.length, passed: closed.length >= 40 && oosTrades >= 20, label: `全期 ${closed.length} 筆、樣本外 ${oosTrades} 筆交易（平均持股 ${avgHold.toFixed(1)} 檔）` }
  assessments.set(v.id, assess({ correctness, strategy: r, holdBench: runA, wholeList: runB, randomSharpes: allRandom, trials: TRIALS, periods }))
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const row = (label: string, r: SimResult) => {
  const s = statsOf(r)
  const t = turnover(r)
  const avg = r.positions.reduce((a, b) => a + b, 0) / r.positions.length
  return `| ${label} | ${pct(s.full.cagr)} | ${pct(s.full.maxDrawdown)} | ${num(s.full.sharpe)} | ${pct(s.outOfSample?.cagr)} | ${pct(s.outOfSample?.maxDrawdown)} | ${num(s.outOfSample?.sharpe)} | ${pct(t.annual, 0)} | ${pct(t.costDrag, 2)} | ${avg.toFixed(1)} |`
}
const main = assessments.get(1)!
const tick = (b: boolean) => (b ? '✓' : '✗')
const drawdownYears = ['2015', '2018', '2020', '2022']
const lines = [
  `# 基本面策略回測結果`,
  '',
  `產生時間：${new Date().toISOString().slice(0, 16)}；期間 ${calendar[0]}～${calendar.at(-1)}；樣本外從 ${oosStart} 起；隨機組合 ${RANDOM_RUNS} 次；試驗 ${TRIALS} 次。${missing.length ? `**資料未完整：缺 ${missing.length} 檔（${missing.slice(0, 10).join('、')}…）**` : ''}`,
  '',
  `## 結論（假設一主版本）：${main.conclusion}`,
  '',
  '## 五層檢查',
  '',
  '### 第一層：沒有偷看未來',
  '| 檢查 | 結果 | 說明 |',
  '|---|---|---|',
  ...layer1.map((c) => `| ${c.label} | ${tick(c.passed)} | ${c.detail} |`),
  '',
  '### 第二層：計算正確',
  '| 檢查 | 結果 | 說明 |',
  '|---|---|---|',
  ...layer2.map((c) => `| ${c.label} | ${tick(c.passed)} | ${c.detail} |`),
  '',
  '### 通過標準（第 5 節）',
  ...[...H1_VERSIONS, ...H2_VERSIONS].flatMap((v) => {
    const a = assessments.get(v.id)!
    return [
      '',
      `#### 版本 ${v.id}：${v.label} → ${a.conclusion}`,
      '| 標準 | 結果 | 說明 |',
      '|---|---|---|',
      ...a.checks.map((c) => `| ${c.label} | ${tick(c.passed)} | ${c.detail} |`),
      `| 子期間（相對 B） | ${tick(a.subperiods.every((p) => p.sameDirection))} | ${a.subperiods.map((p) => `${p.from.slice(0, 7)}～${p.to.slice(0, 7)}：${pct(p.strategy)} vs ${pct(p.benchmark)}`).join('；')} |`,
    ]
  }),
  '',
  '### 第四層：穩定性',
  `- 拿掉貢獻最大的 ${top[0]}（貢獻 ${Math.round(top[1]).toLocaleString()} 元）：年化 ${pct(statsOf(runNoTop).full.cagr)}，不選股 ${pct(statsOf(runB).full.cagr)}，超額 ${pct(statsOf(runNoTop).full.cagr - statsOf(runB).full.cagr)}`,
  `- 各年最大回撤（版本 1 / 0050 / B）：${drawdownYears.map((y) => `${y} ${pct(statsBetween(runs.get(1)!, `${y}-01-01`, `${y}-12-31`)?.maxDrawdown)} / ${pct(statsBetween(runA, `${y}-01-01`, `${y}-12-31`)?.maxDrawdown)} / ${pct(statsBetween(runB, `${y}-01-01`, `${y}-12-31`)?.maxDrawdown)}`).join('；')}`,
  '',
  '## 比較表',
  '| 組合 | 全期年化 | 全期最大回撤 | 全期夏普 | 樣本外年化 | 樣本外最大回撤 | 樣本外夏普 | 年換手率 | 每年成本 | 平均持股 |',
  '|---|---|---|---|---|---|---|---|---|---|',
  row('A：0050', runA),
  row('B：不選股（150 檔）', runB),
  ...[...H1_VERSIONS, ...H2_VERSIONS].map((v) => row(`${v.id}：${v.label}`, runs.get(v.id)!)),
  '',
  `隨機組合（C）樣本外夏普：中位數 ${num([...allRandom].sort((a, b) => a - b)[Math.floor(allRandom.length / 2)])}，第 95 百分位 ${num([...allRandom].sort((a, b) => a - b)[Math.floor(allRandom.length * 0.95)])}`,
  '',
  '## 手算核對用的程式數字',
  `- 2330 @ ${handDate}：季別 ${hand2330?.quarter}、近四季 EPS ${num(hand2330?.health?.epsTtm)}、3 年 EPS 成長 ${num(hand2330?.health?.epsCagr3y)}%、本益比 P20/P50/P80 ${num(hand2330?.valuation.pe?.p20)}/${num(hand2330?.valuation.pe?.p50)}/${num(hand2330?.valuation.pe?.p80)}、合理價 ${hand2330?.fair?.bear}/${hand2330?.fair?.base}/${hand2330?.fair?.bull}、買進價 ${num(hand2330?.buyPrice)}、評等 ${hand2330?.rating?.overall}、F 分數 ${hand2330?.health?.fScore?.score}、ROE ${num(hand2330?.health?.roe)}`,
  `- ${handDate} 前 5 名：${handTop5.map((s) => `${s.rank}. ${s.code}（品質 ${num(s.quality, 1)}、合理價 ${num(s.value, 1)}、營收 ${num(s.revenue, 1)}、綜合 ${num(s.composite, 1)}）`).join('；')}`,
  `- 0050 各年含息報酬：${yearly.map((y) => `${y.year} ${pct(y.ret)}`).join('、')}`,
  '',
  '## 網站比對明細',
  ...siteCompare.map((s) => `- ${s.code}：${tick(s.same)} ${s.detail}`),
  '',
  '## 換股紀錄（版本 1）',
  ...h1Logs.map((l) => `- ${l.date}：可選 ${l.eligible} 檔；賣 ${l.sells.map((s) => `${s.code}（${s.reason}）`).join('、') || '—'}；買 ${l.buys.join('、') || '—'}${l.trims.length ? `；減碼 ${l.trims.join('、')}` : ''}；財報 ${l.quarters.at(-1) ?? '—'}、營收 ${l.revenueMonths.at(-1) ?? '—'}`),
]
writeFileSync(`${CACHE_DIR}/report.md`, lines.join('\n'))
writeFileSync(
  `${CACHE_DIR}/report.json`,
  JSON.stringify({
    conclusion: main.conclusion,
    assessments: Object.fromEntries(assessments),
    layer1,
    layer2,
    top,
    handTop5,
    hand2330: hand2330 && { quarter: hand2330.quarter, health: hand2330.health, valuation: hand2330.valuation, fair: hand2330.fair, buyPrice: hand2330.buyPrice, rating: hand2330.rating?.overall },
    yearly,
  }),
)
log(`完成：${CACHE_DIR}/report.md（主版本結論：${main.conclusion}）`)
