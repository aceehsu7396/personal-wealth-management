// Builds public/data/daily-research.json at 06:00 Taiwan time (handbook 06
// §1.1): the top three stocks of each of seven screens and the active ETF
// consensus, taken in turns by rank, get the automatic health check, and
// those rated 留意 or better a comparison of every library template over
// 5 years. Free data only (FinMind, 證交所). A run stops at its time budget
// or when the FinMind quota runs out; a later run the same day continues
// with the rest. The site imports the results when it opens.
//
//   npx tsx scripts/daily-research.mts
//   RESEARCH_BUDGET_MIN=5 DAILY_RESEARCH_OUT=/tmp/x.json  (a local trial)
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { StockData } from '../src/lib/screener/stockData.ts'
import { buildAutoResearch } from '../src/lib/research/autoResearch.ts'
import { rateAuto, OVERALL_LABELS } from '../src/lib/research/rating.ts'
import {
  ACTIVE_CONSENSUS_SCREEN,
  failedBacktests,
  mergeRuns,
  pickDaily,
  qualifies,
  replaceRun,
  researchDue,
  runSummary,
  withContinued,
  withRetried,
  type DailyItem,
  type DailyPick,
  type DailyResearchFile,
  type DailyRun,
  type ExtraScreen,
} from '../src/lib/research/dailyResearch.ts'
import { consensus, type ActiveEtfFile } from '../src/lib/research/activeEtf.ts'
import type { Fetcher } from '../src/lib/research/finmind.ts'
import { createDefaultInvestmentPolicy } from '../src/lib/storage/schema.ts'
import { builtInLibrary, compareEntriesOf } from '../src/lib/backtest/library.ts'
import { STRATEGY_TEMPLATES } from '../src/lib/backtest/templates.ts'
import { loadChipData, loadPriceData } from '../src/lib/backtest/data.ts'
import { loadFinmindBars } from '../src/lib/backtest/finmindPrices.ts'
import { runComparison, summarizeComparison, toSavedRows } from '../src/lib/backtest/compare.ts'
import { marketCosts } from '../src/lib/backtest/engine.ts'
import { isoDaysAgo } from '../src/lib/market/priceHistory.ts'

const OUT = 'public/data/daily-research.json'
// A trial run reads the published file and writes elsewhere.
const WRITE_TO = process.env.DAILY_RESEARCH_OUT || OUT
const YEARS = 5
const CAPITAL = 1_000_000
const OOS = 0.3
// The job has 60 minutes for everything; research stops starting stocks after this.
const BUDGET_MS = Number(process.env.RESEARCH_BUDGET_MIN || 30) * 60_000
const started = Date.now()
const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
const log = (msg: string) => console.log(`[daily-research] ${msg}`)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 120)
const isQuota = (e: unknown) => message(e).includes('額度')
const seconds = (since: number) => `${((Date.now() - since) / 1000).toFixed(0)} 秒`

const stockData = JSON.parse(readFileSync('public/data/stocks.json', 'utf8')) as StockData
const stocks = stockData.stocks
const prev: DailyResearchFile | null = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as DailyResearchFile) : null
// Once per trading day; a manual run with 執行每日自動研究 ticked redoes it.
const due = researchDue(today, stockData.date, prev?.runs ?? [])
// A later run the same day continues the stocks not reached and redoes the
// backtests that failed (證交所 sending a web page, say); RETRY_DATE redoes
// another day's by hand.
const retryDate = process.env.RETRY_DATE || today
const retryRun = prev?.runs.find((r) => r.date === retryDate)
const pending = retryRun?.pending ?? []
const toRetry = retryRun ? failedBacktests(retryRun) : []
const research = (due.due || !!process.env.FORCE_RESEARCH) && !process.env.RETRY_DATE
if (!research && pending.length === 0 && toRetry.length === 0) {
  log(`${process.env.RETRY_DATE ? `${retryDate} 沒有待做或失敗的檔` : due.reason}，略過`)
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

// One answer per address for the whole run: the health check's dividends
// serve the backtest, and 0050 (the ETF benchmark) is fetched once.
const memo = new Map<string, Promise<{ ok: boolean; status: number; body: unknown }>>()
const cachedFetch: Fetcher = async (url) => {
  let hit = memo.get(url)
  if (!hit) {
    hit = fetch(url).then(async (r) => ({ ok: r.ok, status: r.status, body: r.ok ? await r.json() : null }))
    memo.set(url, hit)
    // A failure is not kept: the next ask tries again.
    hit.then((r) => !r.ok && memo.delete(url), () => memo.delete(url))
  }
  const r = await hit
  return { ok: r.ok, status: r.status, json: async () => r.body }
}

async function prices(symbol: string, code: string, start: string, end: string) {
  try {
    return { [symbol]: await loadFinmindBars(code, start, end, cachedFetch) }
  } catch (e) {
    if (isQuota(e)) throw e
    // FinMind without this stock: 證交所, one month at a time.
    return loadPriceData([symbol], start, end)
  }
}

async function compare(code: string, name: string, end = today) {
  const symbol = `TW:${code}`
  const start = isoDaysAgo(end, YEARS)
  const entries = compareEntriesOf(builtInLibrary({ keepFailed: true }), 1)
  const data = await prices(symbol, code, start, end)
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

// The stocks in order until the time budget or the FinMind quota runs out:
// the ones finished, and the ones left for a later run.
async function researchAll(picks: DailyPick[], end: string): Promise<{ done: DailyItem[]; left: DailyPick[] }> {
  const done: DailyItem[] = []
  for (const [i, pick] of picks.entries()) {
    if (Date.now() - started > BUDGET_MS) {
      log(`時間用完（${seconds(started)}），${picks.length - i} 檔留給稍後的排程`)
      return { done, left: picks.slice(i) }
    }
    const t0 = Date.now()
    const item: DailyItem = { ...pick }
    try {
      item.auto = await buildAutoResearch(pick.code, end, cachedFetch)
      item.rating = rateAuto(item.auto, policy)?.overall
    } catch (e) {
      if (isQuota(e)) {
        log(`FinMind 額度用完，${picks.length - i} 檔留給稍後的排程`)
        return { done, left: picks.slice(i) }
      }
      item.error = `體檢失敗：${message(e)}`
    }
    if (item.auto && qualifies(item.rating)) {
      try {
        item.comparison = await compare(pick.code, pick.name, end)
      } catch (e) {
        // Quota or not, the health check stands; a later run redoes the backtest.
        item.error = `回測失敗：${message(e)}`
      }
    }
    log(`${pick.screenName} ${pick.code} ${pick.name}：${item.rating ? OVERALL_LABELS[item.rating] : '—'}${item.comparison ? `，回測 ${item.comparison.summary.headline}` : ''}${item.error ? `（${item.error}）` : ''}（${seconds(t0)}）`)
    done.push(item)
    if (item.error && isQuota(item.error)) {
      log(`FinMind 額度用完，${picks.length - i - 1} 檔留給稍後的排程`)
      return { done, left: picks.slice(i + 1) }
    }
  }
  return { done, left: [] }
}

if (!research) {
  let run: DailyRun = retryRun!
  const at = () => new Date().toISOString()
  // First the stocks not reached, then the failed backtests, over the run's own date.
  if (pending.length > 0) {
    const { done, left } = await researchAll(pending, run.date)
    run = withContinued(run, done, left, at())
    log(`接續 ${run.date}：完成 ${done.length} 檔${left.length > 0 ? `，還有 ${left.length} 檔` : ''}`)
  }
  const results: { code: string; comparison?: Awaited<ReturnType<typeof compare>>; error?: string }[] = []
  for (const item of failedBacktests(run)) {
    if (Date.now() - started > BUDGET_MS) break
    try {
      results.push({ code: item.code, comparison: await compare(item.code, item.name, run.date) })
      log(`補跑 ${item.code} ${item.name}：成功`)
    } catch (e) {
      results.push({ code: item.code, error: `回測失敗：${message(e)}` })
      log(`補跑 ${item.code} ${item.name}：仍失敗（${message(e)}）`)
      if (isQuota(e)) break
    }
  }
  if (results.length > 0) run = withRetried(run, results, at())
  writeFileSync(WRITE_TO, JSON.stringify(replaceRun(prev!, run, at())))
  log(`${WRITE_TO}：${run.date} ${runSummary(run)}${results.length > 0 ? `；補跑 ${results.length} 檔回測，${results.filter((r) => r.comparison).length} 檔成功` : ''}（共 ${seconds(started)}）`)
  process.exit(0)
}

const { picks, skipped } = pickDaily(stocks, prev?.log ?? [], today, extra)
if (!existsSync(ACTIVE)) skipped.push({ screenName: ACTIVE_CONSENSUS_SCREEN.screenName, reason: '沒有主動式 ETF 持股資料' })
log(`${today}：${picks.length} 檔，${picks.map((p) => `${p.screenName} ${p.code}`).join('、')}`)

const { done, left } = await researchAll(picks, today)
const run: DailyRun = { date: today, marketDate: stockData.date, items: done, skipped, ...(left.length > 0 ? { pending: left } : {}) }
writeFileSync(WRITE_TO, JSON.stringify(mergeRuns(prev, run, new Date().toISOString())))
log(`${WRITE_TO}：${runSummary(run)}${skipped.length > 0 ? `；略過 ${skipped.map((s) => `${s.screenName}（${s.reason}）`).join('、')}` : ''}（共 ${seconds(started)}）`)
