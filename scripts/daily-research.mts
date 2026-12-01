// Builds public/data/daily-research.json at 06:00 Taiwan time (handbook 06
// §1.1): one stock from each of seven screens and the active ETF consensus gets the automatic health
// check, and those rated 留意 or better a comparison of every library
// template over 5 years. Free data only (FinMind, 證交所). The site imports
// the results into the research cards and comparisons when it opens.
//
//   npx tsx scripts/daily-research.mts
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { StockData } from '../src/lib/screener/stockData.ts'
import { buildAutoResearch } from '../src/lib/research/autoResearch.ts'
import { rateAuto, OVERALL_LABELS } from '../src/lib/research/rating.ts'
import { ACTIVE_CONSENSUS_SCREEN, failedBacktests, mergeRuns, pickDaily, qualifies, researchDue, runSummary, withRetried, type DailyItem, type DailyResearchFile, type ExtraScreen } from '../src/lib/research/dailyResearch.ts'
import { consensus, type ActiveEtfFile } from '../src/lib/research/activeEtf.ts'
import { createDefaultInvestmentPolicy } from '../src/lib/storage/schema.ts'
import { builtInLibrary, compareEntriesOf } from '../src/lib/backtest/library.ts'
import { STRATEGY_TEMPLATES } from '../src/lib/backtest/templates.ts'
import { loadChipData, loadPriceData } from '../src/lib/backtest/data.ts'
import { runComparison, summarizeComparison, toSavedRows } from '../src/lib/backtest/compare.ts'
import { marketCosts } from '../src/lib/backtest/engine.ts'
import { isoDaysAgo } from '../src/lib/market/priceHistory.ts'

const OUT = 'public/data/daily-research.json'
const YEARS = 5
const CAPITAL = 1_000_000
const OOS = 0.3
const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
const log = (msg: string) => console.log(`[daily-research] ${msg}`)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 120)

const stockData = JSON.parse(readFileSync('public/data/stocks.json', 'utf8')) as StockData
const stocks = stockData.stocks
const prev: DailyResearchFile | null = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as DailyResearchFile) : null
// Once per trading day; a manual run with 執行每日自動研究 ticked redoes it.
const due = researchDue(today, stockData.date, prev?.runs ?? [])
// A later run the same day redoes the backtests that failed (證交所 sending
// a web page, say); RETRY_DATE redoes another day's by hand.
const retryDate = process.env.RETRY_DATE || today
const retryRun = prev?.runs.find((r) => r.date === retryDate)
const toRetry = retryRun ? failedBacktests(retryRun) : []
const research = (due.due || !!process.env.FORCE_RESEARCH) && !process.env.RETRY_DATE
if (!research && toRetry.length === 0) {
  log(`${process.env.RETRY_DATE ? `${retryDate} 沒有失敗的回測` : due.reason}，略過`)
  process.exit(0)
}
const policy = createDefaultInvestmentPolicy()
// The active ETF consensus (scripts/active-etf.mts runs first): listed
// stocks only, since the backtest needs 證交所 prices.
const ACTIVE = 'public/data/active-etf.json'
const listed = new Set(stocks.filter((s) => !s.isEtf).map((s) => s.code))
const extra: ExtraScreen[] = existsSync(ACTIVE)
  ? [{ ...ACTIVE_CONSENSUS_SCREEN, candidates: consensus(JSON.parse(readFileSync(ACTIVE, 'utf8')) as ActiveEtfFile).filter((r) => listed.has(r.code)) }]
  : []

async function compare(code: string, name: string, end = today) {
  const symbol = `TW:${code}`
  const start = isoDaysAgo(end, YEARS)
  const entries = compareEntriesOf(builtInLibrary(), 1)
  const data = await loadPriceData([symbol], start, end)
  let chips
  if (entries.some((e) => STRATEGY_TEMPLATES[e.template].chipData)) {
    try {
      chips = await loadChipData([symbol], start)
    } catch {
      // The chip template's row says it did not run; the rest still do.
    }
  }
  const result = runComparison({
    entries,
    base: { data, chips, start, end, initialCapital: CAPITAL, costs: marketCosts(policy.brokerFeeDiscount, 0), sizing: { mode: 'equal', riskPercent: policy.riskPerTradePercent } },
    oosFraction: OOS,
    maxDrawdownLimitPercent: policy.maxDrawdownTolerancePercent,
  })
  if (result.equity.length < 2) throw new Error('這段期間沒有足夠的價格資料')
  const { rows } = toSavedRows(result)
  // Saved without the curve: too large to keep every day.
  return { symbol, name, start, end, initialCapital: CAPITAL, outOfSampleStart: result.oosStart, round: 0, trials: result.trials, summary: summarizeComparison(result.rows), rows, equity: [] }
}

if (!research) {
  // Only the failed backtests, over the same period as the day's others.
  const results: { code: string; comparison?: Awaited<ReturnType<typeof compare>>; error?: string }[] = []
  for (const item of toRetry) {
    try {
      results.push({ code: item.code, comparison: await compare(item.code, item.name, retryRun!.date) })
      log(`補跑 ${item.code} ${item.name}：成功`)
    } catch (e) {
      results.push({ code: item.code, error: `回測失敗：${message(e)}` })
      log(`補跑 ${item.code} ${item.name}：仍失敗（${message(e)}）`)
    }
  }
  const run = withRetried(retryRun!, results, new Date().toISOString())
  writeFileSync(OUT, JSON.stringify({ ...prev!, generatedAt: new Date().toISOString(), runs: prev!.runs.map((r) => (r.date === run.date ? run : r)) }))
  log(`${OUT}：補跑 ${retryDate} 的 ${toRetry.length} 檔回測，${results.filter((r) => r.comparison).length} 檔成功`)
  process.exit(0)
}

const { picks, skipped } = pickDaily(stocks, prev?.log ?? [], today, extra)
if (!existsSync(ACTIVE)) skipped.push({ screenName: ACTIVE_CONSENSUS_SCREEN.screenName, reason: '沒有主動式 ETF 持股資料' })
log(`${today}：${picks.map((p) => `${p.screenName} ${p.code}`).join('、')}`)

const items: DailyItem[] = []
for (const pick of picks) {
  const item: DailyItem = { ...pick }
  try {
    item.auto = await buildAutoResearch(pick.code, today)
    item.rating = rateAuto(item.auto, policy)?.overall
  } catch (e) {
    item.error = `體檢失敗：${message(e)}`
  }
  if (item.auto && qualifies(item.rating)) {
    try {
      item.comparison = await compare(pick.code, pick.name)
    } catch (e) {
      item.error = `回測失敗：${message(e)}`
    }
  }
  log(`${pick.screenName} ${pick.code} ${pick.name}：${item.rating ? OVERALL_LABELS[item.rating] : '—'}${item.comparison ? `，回測 ${item.comparison.summary.headline}` : ''}${item.error ? `（${item.error}）` : ''}`)
  items.push(item)
}

const run = { date: today, marketDate: stockData.date, items, skipped }
writeFileSync(OUT, JSON.stringify(mergeRuns(prev, run, new Date().toISOString())))
log(`${OUT}：${runSummary(run)}${skipped.length > 0 ? `；略過 ${skipped.map((s) => `${s.screenName}（${s.reason}）`).join('、')}` : ''}`)
