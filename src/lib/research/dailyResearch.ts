import type { BacktestRun, LibraryTemplate, StockThesis, StrategyComparison, TradingStrategy } from '../storage/schema'
import { findDuplicate } from '../backtest/cardGroups'
import { cardDraftOf, reliablePass, runDraftOf } from '../backtest/comparisonCard'
import { failedKey } from '../backtest/strategyProfiles'
import type { StockRow } from '../screener/stockData'
import { applyScreen, PRESET_SCREENS, type PresetScreen } from '../screener/screens'
import type { AutoResearch } from './autoResearch'
import { derivedFields } from './autoResearch'
import { draftThesis } from './batchResearch'
import type { OverallRating } from './rating'

// Daily automatic research (handbook 06 §1.1): at 06:00 a GitHub Actions
// job picks the top three stocks of each screen (taking turns by rank),
// runs the health check, and backtests every library template on those
// rated 留意 or better (scripts/daily-research.mts). What one run does not
// finish, a later run the same day continues. The results are published
// with the site; those rated 留意 or better become research cards when the
// site opens, and every stock is listed in 今日研究 on the research page.

export const DAILY_RESEARCH_PATH = 'data/daily-research.json'
export const DAILY_SCREEN_IDS = ['value', 'growth', 'momentum', 'weekly-momentum', 'income', 'large', 'etf-momentum']
// Stocks per screen each day, taken in turns: every screen's first, then
// every screen's second, so a run cut short still covers each screen.
export const PICKS_PER_SCREEN = 3
// A stock researched automatically within this many days is skipped.
export const REPICK_DAYS = 30
export const KEEP_RUNS = 7
export const KEEP_LOG_DAYS = 60
// Automatic comparisons kept, apart from the ones you run yourself.
export const MAX_AUTO_COMPARISONS = 80

// A saved comparison without its curve (too large to keep every day).
export type DailyComparison = Omit<StrategyComparison, 'id' | 'createdAt'>

export interface DailyPick {
  screenId: string
  screenName: string
  code: string
  name: string
}

export interface DailyItem extends DailyPick {
  auto?: AutoResearch
  rating?: OverallRating
  comparison?: DailyComparison
  error?: string
}

export interface DailyRun {
  date: string
  // The trading day of the screener data it picked from (stocks.json).
  marketDate?: string
  items: DailyItem[]
  // Screens with nothing left to pick.
  skipped: { screenName: string; reason: string }[]
  // Picked but not reached before the time budget or the FinMind quota ran
  // out: a later run the same day continues with these.
  pending?: DailyPick[]
  // A later run the same day continued the pending stocks or redid the
  // failed backtests: when, and the codes it finished (the site imports
  // only those).
  retriedAt?: string
  retried?: string[]
}

export interface DailyResearchFile {
  generatedAt: string
  runs: DailyRun[]
  log: { code: string; date: string }[]
}

export const qualifies = (rating: OverallRating | undefined) => rating === 'strong' || rating === 'caution'

const daysBetween = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000

// A screen whose candidates come from elsewhere, already ranked (the active
// ETF consensus, lib/research/activeEtf.ts).
export interface ExtraScreen {
  screenId: string
  screenName: string
  candidates: { code: string; name: string }[]
}

export const ACTIVE_CONSENSUS_SCREEN = { screenId: 'active-consensus', screenName: '主動 ETF 共識' }

// The top stocks of each screen not researched automatically in the last
// 30 days, taken in turns by rank, never the same stock twice in a day.
export function pickDaily(stocks: StockRow[], log: DailyResearchFile['log'], today: string, extra: ExtraScreen[] = [], presets: PresetScreen[] = PRESET_SCREENS, perScreen = PICKS_PER_SCREEN) {
  const recent = new Set(log.filter((l) => daysBetween(l.date, today) < REPICK_DAYS).map((l) => l.code))
  const picks: DailyPick[] = []
  const skipped: DailyRun['skipped'] = []
  const screens: ExtraScreen[] = [
    ...DAILY_SCREEN_IDS.flatMap((id) => {
      const preset = presets.find((p) => p.id === id)
      return preset ? [{ screenId: id, screenName: preset.name, candidates: applyScreen(stocks, preset.screen) }] : []
    }),
    ...extra,
  ]
  const taken = new Set<string>()
  for (let rank = 0; rank < perScreen; rank++) {
    for (const { screenId, screenName, candidates } of screens) {
      const pick = candidates.find((s) => !recent.has(s.code) && !taken.has(s.code))
      if (!pick) continue
      taken.add(pick.code)
      picks.push({ screenId, screenName, code: pick.code, name: pick.name })
    }
  }
  for (const { screenId, screenName, candidates } of screens) {
    if (!picks.some((p) => p.screenId === screenId)) skipped.push({ screenName, reason: candidates.length === 0 ? '今天沒有符合的標的' : `符合的 ${candidates.length} 檔都在 ${REPICK_DAYS} 天內研究過` })
  }
  return { picks, skipped }
}

// Research once per trading day: on a Taiwan weekday, with screener data
// from a trading day not researched yet. Weekends and holidays (the data
// stays on the last trading day) are skipped, so after a break each screen
// still gets one stock, not one per day off.
export function researchDue(today: string, marketDate: string, runs: DailyRun[]): { due: boolean; reason: string } {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay()
  if (weekday === 0 || weekday === 6) return { due: false, reason: `${today} 是週末，不研究` }
  if (runs.some((r) => r.date === today)) return { due: false, reason: `${today} 已研究過` }
  if (runs.some((r) => r.marketDate === marketDate)) return { due: false, reason: `${marketDate} 的收盤資料已研究過（假日或資料尚未更新）` }
  return { due: true, reason: '' }
}

// A run continued by a later run the same day: the newly finished stocks
// added, the rest still pending, and the finished codes recorded for import.
export function withContinued(run: DailyRun, done: DailyItem[], pending: DailyPick[], at: string): DailyRun {
  const codes = new Set(done.map((i) => i.code))
  return {
    ...run,
    items: [...run.items.filter((i) => !codes.has(i.code)), ...done],
    pending: pending.length > 0 ? pending : undefined,
    retriedAt: at,
    retried: [...new Set([...(run.retried ?? []), ...done.filter((i) => i.auto).map((i) => i.code)])],
  }
}

// The newest run replaces one of the same date; older runs and the log age out.
export function mergeRuns(prev: DailyResearchFile | null, run: DailyRun, generatedAt: string): DailyResearchFile {
  const runs = [...(prev?.runs ?? []).filter((r) => r.date !== run.date), run].sort((a, b) => a.date.localeCompare(b.date)).slice(-KEEP_RUNS)
  const log = [
    ...(prev?.log ?? []).filter((l) => l.date !== run.date && daysBetween(l.date, run.date) < KEEP_LOG_DAYS),
    ...run.items.map((i) => ({ code: i.code, date: run.date })),
  ]
  return { generatedAt, runs, log }
}

// A continued run put back in its place, its newly finished stocks logged.
export function replaceRun(file: DailyResearchFile, run: DailyRun, generatedAt: string): DailyResearchFile {
  const logged = new Set(file.log.filter((l) => l.date === run.date).map((l) => l.code))
  return {
    generatedAt,
    runs: file.runs.map((r) => (r.date === run.date ? run : r)),
    log: [...file.log, ...run.items.filter((i) => !logged.has(i.code)).map((i) => ({ code: i.code, date: run.date }))],
  }
}

const autoKey = (c: Pick<StrategyComparison, 'auto' | 'symbol'>) => (c.auto ? c.symbol : null)

// A run imported into the saved data: new cards for new codes, a fresh
// health check (verdict and notes kept) for existing ones, and the
// comparisons, an automatic one replacing the older automatic one for the
// same symbol. Your own comparisons are never touched.
type DailyData = { stockTheses: StockThesis[]; strategyComparisons: StrategyComparison[]; tradingStrategies: TradingStrategy[]; backtestRuns: BacktestRun[] }

export function applyDailyRun(
  data: DailyData,
  run: DailyRun,
  now: string,
  newId: () => string,
  cards: { library: LibraryTemplate[]; riskPercent: number },
  // Codes to make a research card for even below 留意 (今日研究's 建立研究卡).
  force: string[] = [],
): DailyData {
  let theses = data.stockTheses
  const added: StrategyComparison[] = []
  for (const item of run.items) {
    if (!item.auto) continue
    const origin = { screen: item.screenName, date: run.date }
    const existing = theses.find((t) => t.ticker.trim().toUpperCase() === item.code)
    let thesisId: string
    if (existing) {
      thesisId = existing.id
      // A newer check made on the device stays.
      if (!existing.auto || existing.auto.fetchedAt < item.auto.fetchedAt) {
        const fresh = { auto: item.auto, kind: item.auto.kind, ...derivedFields(item.auto, existing.assumptions, existing.explainedFlags ?? {}) }
        theses = theses.map((t) => (t.id === existing.id ? { ...t, ...fresh, updatedAt: now } : t))
      }
    } else {
      // Below 留意: listed in 今日研究 only, a card on request.
      if (!qualifies(item.rating) && !force.includes(item.code)) continue
      thesisId = newId()
      theses = [...theses, { ...draftThesis(item.code, item.auto), autoOrigin: origin, id: thesisId, createdAt: now, updatedAt: now }]
    }
    if (item.comparison) added.push({ ...item.comparison, thesisId, auto: origin, id: newId(), createdAt: now })
  }
  const replaced = new Set(added.map((c) => c.symbol))
  const own = data.strategyComparisons.filter((c) => !c.auto)
  const autos = [...data.strategyComparisons.filter((c) => c.auto && !replaced.has(autoKey(c) ?? '')), ...added].slice(-MAX_AUTO_COMPARISONS)
  // Keep the saved order: oldest first.
  const comparisons = [...own, ...autos].sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  // A template that passed with enough trades becomes a card (開發中) with
  // this comparison as its backtest; one already there is left alone.
  let strategies = data.tradingStrategies
  let runs = data.backtestRuns
  for (const c of added) {
    // Strategies that failed validation (附錄 I) only show their results.
    for (const row of c.rows.filter((r) => reliablePass(r) && !failedKey(r.entry.key))) {
      const note = `每日自動研究（${c.auto?.screen}，${run.date}）建立：樣本外通過、交易 ${row.stats?.full.trades} 筆。${row.verdictReason}`
      const draft = cardDraftOf(c, row, cards.library, cards.riskPercent, note)
      if (findDuplicate(strategies, draft)) continue
      const id = newId()
      strategies = [...strategies, { ...draft, id, createdAt: now, updatedAt: now }]
      const r = runDraftOf(c, row, id)
      if (r) runs = [...runs, { ...r, id: newId(), createdAt: now }]
    }
  }
  return { stockTheses: theses, strategyComparisons: comparisons, tradingStrategies: strategies, backtestRuns: runs }
}

// Backtests that failed on a stock that qualified (留意 or better), e.g.
// when 證交所 sent a web page instead of prices: a later run the same day
// redoes only these.
export const failedBacktests = (run: DailyRun) => run.items.filter((i) => i.auto && qualifies(i.rating) && !i.comparison && (i.error ?? '').startsWith('回測失敗'))

// The run with the retried backtests in: a comparison replaces the error,
// a new failure replaces the old message.
export function withRetried(run: DailyRun, results: { code: string; comparison?: DailyComparison; error?: string }[], at: string): DailyRun {
  const ok = results.filter((r) => r.comparison).map((r) => r.code)
  return {
    ...run,
    items: run.items.map((i) => {
      const r = results.find((x) => x.code === i.code)
      if (!r) return i
      if (r.comparison) {
        const { error: _old, ...rest } = i
        return { ...rest, comparison: r.comparison }
      }
      return { ...i, error: r.error ?? i.error }
    }),
    retriedAt: at,
    retried: [...new Set([...(run.retried ?? []), ...ok])],
  }
}

// Runs already imported that a later run continued or whose failed
// backtests it redid, cut down to the stocks it finished.
export function retriesToImport(file: DailyResearchFile, imported: string | undefined, retryImported: string | undefined): DailyRun[] {
  if (!imported) return []
  return file.runs
    .filter((r) => r.date <= imported && r.retriedAt && r.retriedAt > (retryImported ?? '') && (r.retried ?? []).length > 0)
    .map((r) => ({ ...r, items: r.items.filter((i) => r.retried!.includes(i.code) && i.auto) }))
}

// The newest retry stamp among the runs, or the one already recorded.
export const latestRetry = (runs: DailyRun[], current: string | undefined) => runs.reduce((m, r) => (r.retriedAt && r.retriedAt > (m ?? '') ? r.retriedAt : m), current)

// Runs not yet imported, oldest first.
export const runsToImport = (file: DailyResearchFile, imported: string | undefined) => file.runs.filter((r) => !imported || r.date > imported)

export function runSummary(run: DailyRun): string {
  const researched = run.items.filter((i) => i.auto).length
  const tested = run.items.filter((i) => i.comparison).length
  const failed = run.items.filter((i) => i.error)
  const pending = run.pending?.length ?? 0
  return `研究 ${researched} 檔，${tested} 檔留意以上已回測${pending > 0 ? `，${pending} 檔待稍後的排程接著做` : ''}${failed.length > 0 ? `；${failed.length} 檔失敗（${failed.map((f) => `${f.code}：${f.error}`).join('、')}）` : ''}`
}

export async function fetchDailyResearch(base: string = import.meta.env.BASE_URL): Promise<DailyResearchFile | null> {
  try {
    const response = await fetch(`${base}${DAILY_RESEARCH_PATH}`, { cache: 'no-cache' })
    if (!response.ok) return null
    return (await response.json()) as DailyResearchFile
  } catch {
    return null
  }
}
