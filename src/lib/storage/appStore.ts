import { create } from 'zustand'
import { persist, createJSONStorage, type StateStorage } from 'zustand/middleware'
import { upsertSnapshot } from '../calculations/netWorth'
import { purgeCaches, setItemMakingRoom } from './cacheCleanup'
import { applyDailyRun, latestRetry, type DailyRun } from '../research/dailyResearch'
import { marketOfSymbols, needsFund, paperAccountDraft } from '../paper/join'
import { defaultLibrary } from '../backtest/library'
import {
  AppDataSchema,
  SCHEMA_VERSION,
  createDefaultAppData,
  type AppData,
  type UserProfile,
  type FireAssumptions,
  type AdviceGuardrails,
  type NetWorthCheckIn,
  type MarketCheckIn,
  type DailyClose,
  type MonthlyRecord,
  type InvestmentPolicy,
  type MacroCheckIn,
  type StockThesis,
  type Holding,
  type PortfolioMeta,
  type Trade,
  type PerformanceReview,
  type Foundation,
  type MarketSnapshot,
  type ResearchReport,
  type FubonOutlook,
  type TradingStrategy,
  type BacktestRun,
  type CompareEntry,
  type LibraryTemplate,
  type StrategyComparison,
  type PaperAccount,
  type WatchItem,
  type IdeaNote,
  type TradePlan,
  type RuleVersion,
  type RegimeParamRow,
  type DipLadder,
  type PauseReview,
  type Decision,
  type ScenarioSet,
} from './schema'

// Keep localStorage bounded: only the most recent reports are stored.
export const MAX_RESEARCH_REPORTS = 30

export const STORAGE_KEY = 'pfm:appData'
const BACKUP_SUFFIX = ':corrupted-backup'

// Expired download caches go before the app data loads, so they never
// take the space it needs.
if (typeof localStorage !== 'undefined') purgeCaches('expired')

// Records across all lists, to compare two saved copies.
function recordCount(state: Record<string, unknown>): number {
  return Object.values(state).reduce<number>((n, v) => n + (Array.isArray(v) ? v.length : 0), 0)
}

// Data that once failed validation was moved to the backup key and the app
// started over. When the backup validates now (after a schema fix) and holds
// more records than the current copy, bring it back.
function restoreBackup(name: string, raw: string | null): string | null {
  const backup = localStorage.getItem(`${name}${BACKUP_SUFFIX}`)
  if (!backup) return raw
  try {
    const parsed = JSON.parse(backup)
    const result = AppDataSchema.safeParse(parsed.state)
    if (!result.success) return raw
    const current = raw ? AppDataSchema.safeParse(JSON.parse(raw).state) : null
    if (current?.success && recordCount(current.data) >= recordCount(result.data)) return raw
    if (raw) localStorage.setItem(`${name}:before-restore`, raw)
    localStorage.setItem(name, backup)
    localStorage.removeItem(`${name}${BACKUP_SUFFIX}`)
    console.warn('[appStore] 已從備份還原先前無法讀取的本機資料。')
    return backup
  } catch {
    return raw
  }
}

const validatingStorage: StateStorage = {
  getItem: (name) => {
    const raw = restoreBackup(name, localStorage.getItem(name))
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw)
      const result = AppDataSchema.safeParse(parsed.state)
      if (!result.success) {
        localStorage.setItem(`${name}${BACKUP_SUFFIX}`, raw)
        console.warn(
          `[appStore] 本機資料驗證失敗，已備份至 ${name}${BACKUP_SUFFIX}，改用預設資料。`,
          result.error,
        )
        return null
      }
      // Return the validated/transformed data, not the raw string — zod
      // defaults and preprocess-based migrations (e.g. schema evolutions)
      // only take effect if callers see result.data, not the original JSON.
      return JSON.stringify({ ...parsed, state: result.data })
    } catch (error) {
      localStorage.setItem(`${name}${BACKUP_SUFFIX}`, raw)
      console.warn(
        `[appStore] 本機資料解析失敗，已備份至 ${name}${BACKUP_SUFFIX}，改用預設資料。`,
        error,
      )
      return null
    }
  },
  setItem: (name, value) => setItemMakingRoom(name, value),
  removeItem: (name) => localStorage.removeItem(name),
}

interface AppStore extends AppData {
  setProfile: (profile: Partial<Omit<UserProfile, 'updatedAt'>>) => void
  setAssumptions: (assumptions: Partial<Omit<FireAssumptions, 'updatedAt'>>) => void
  setGuardrails: (guardrails: Partial<AdviceGuardrails>) => void
  setInvestmentPolicy: (policy: Partial<Omit<InvestmentPolicy, 'updatedAt'>>) => void
  addCheckIn: (entry: Omit<NetWorthCheckIn, 'id' | 'createdAt'>) => void
  updateCheckIn: (id: string, entry: Partial<Omit<NetWorthCheckIn, 'id' | 'createdAt'>>) => void
  removeCheckIn: (id: string) => void
  addMarketCheckIn: (entry: Omit<MarketCheckIn, 'id' | 'createdAt'>) => void
  updateMarketCheckIn: (
    id: string,
    entry: Partial<Omit<MarketCheckIn, 'id' | 'createdAt'>>,
  ) => void
  removeMarketCheckIn: (id: string) => void
  addMonthlyRecord: (entry: Omit<MonthlyRecord, 'id' | 'createdAt'>) => void
  updateMonthlyRecord: (
    id: string,
    entry: Partial<Omit<MonthlyRecord, 'id' | 'createdAt'>>,
  ) => void
  removeMonthlyRecord: (id: string) => void
  addMacroCheckIn: (entry: Omit<MacroCheckIn, 'id' | 'createdAt'>) => void
  updateMacroCheckIn: (id: string, entry: Partial<Omit<MacroCheckIn, 'id' | 'createdAt'>>) => void
  removeMacroCheckIn: (id: string) => void
  // One check-in per month: an automatic refresh replaces that month's entry.
  upsertMonthlyMacroCheckIn: (entry: Omit<MacroCheckIn, 'id' | 'createdAt'>) => void
  addStockThesis: (entry: Omit<StockThesis, 'id' | 'createdAt' | 'updatedAt'>) => string
  updateStockThesis: (
    id: string,
    entry: Partial<Omit<StockThesis, 'id' | 'createdAt' | 'updatedAt'>>,
  ) => void
  removeStockThesis: (id: string) => void
  addHolding: (entry: Omit<Holding, 'id' | 'createdAt'>) => string
  updateHolding: (id: string, entry: Partial<Omit<Holding, 'id' | 'createdAt'>>) => void
  removeHolding: (id: string) => void
  setPortfolioMeta: (meta: Partial<PortfolioMeta>) => void
  recordPortfolioValue: (totalValueTwd: number, date: string) => void
  addTrade: (entry: Omit<Trade, 'id' | 'createdAt'>) => string
  updateTrade: (id: string, entry: Partial<Omit<Trade, 'id' | 'createdAt'>>) => void
  removeTrade: (id: string) => void
  addPerformanceReview: (entry: Omit<PerformanceReview, 'id' | 'createdAt'>) => void
  removePerformanceReview: (id: string) => void
  setFoundation: (foundation: Partial<Foundation>) => void
  setMarketSnapshot: (snapshot: MarketSnapshot) => void
  // Market price refresh: leaves updatedAt alone so a daily price update does
  // not count as the user reviewing the research card.
  setThesisPrices: (prices: Record<string, number>) => void
  addResearchReport: (entry: Omit<ResearchReport, 'id' | 'createdAt'>) => string
  removeResearchReport: (id: string) => void
  // Stores a Fubon digest; re-digesting the same report replaces it.
  upsertFubonOutlook: (entry: Omit<FubonOutlook, 'id' | 'createdAt'>) => string
  removeFubonOutlook: (id: string) => void
  addTradingStrategy: (entry: Omit<TradingStrategy, 'id' | 'createdAt' | 'updatedAt'>) => string
  updateTradingStrategy: (
    id: string,
    entry: Partial<Omit<TradingStrategy, 'id' | 'createdAt' | 'updatedAt'>>,
  ) => void
  removeTradingStrategy: (id: string) => void
  addBacktestRun: (entry: Omit<BacktestRun, 'id' | 'createdAt'>) => string
  removeBacktestRun: (id: string) => void
  addStrategyComparison: (entry: Omit<StrategyComparison, 'id' | 'createdAt'>) => string
  removeStrategyComparison: (id: string) => void
  setCompareSet: (entries: CompareEntry[] | undefined) => void
  // The whole library, saved on the first change (lib/backtest/library.ts).
  setStrategyLibrary: (library: LibraryTemplate[]) => void
  // Monday = 1 … Friday = 5 (lib/backtest/weekly.ts).
  setWeeklyDecisionDay: (day: number) => void
  // One day of the daily automatic research, saved as cards and comparisons.
  importDailyResearch: (run: DailyRun) => void
  // An imported run's backtests redone later the same day (only those).
  importDailyRetry: (run: DailyRun) => void
  setPaperRoutineRanAt: (at: string, closeDate?: string) => void
  addPaperAccount: (entry: Omit<PaperAccount, 'id' | 'createdAt'>) => string
  // A strategy card into paper trading in its market's pool (開發中 → 虛擬交易):
  // the account id, or null when the pool still needs its capital or the
  // card is gone. A card already joined returns its account.
  joinPaper: (strategyId: string) => string | null
  // One stock of a daily run as a research card, even below 留意 (今日研究).
  addDailyThesis: (run: DailyRun, code: string) => void
  // Paper-account changes are computed by pure functions and saved whole.
  replacePaperAccount: (account: PaperAccount) => void
  removePaperAccount: (id: string) => void
  // The pool's capital of one market (handbook 10 §7).
  setPaperCapital: (market: 'TW' | 'US', capital: number) => void
  // Adding a symbol already on the list keeps the original entry.
  addWatchItem: (entry: Omit<WatchItem, 'addedAt'>) => void
  updateWatchItem: (symbol: string, entry: Partial<Omit<WatchItem, 'symbol' | 'addedAt'>>) => void
  removeWatchItem: (symbol: string) => void
  addIdeaNote: (entry: Pick<IdeaNote, 'nodeId' | 'title'> & Partial<Pick<IdeaNote, 'kind' | 'detail' | 'priority' | 'page'>>) => string
  // Marking an idea done stamps doneAt; reopening it clears it.
  updateIdeaNote: (id: string, entry: Partial<Omit<IdeaNote, 'id' | 'createdAt' | 'updatedAt' | 'doneAt'>>) => void
  removeIdeaNote: (id: string) => void
  addTradePlan: (entry: Omit<TradePlan, 'id' | 'createdAt' | 'updatedAt'>) => string
  updateTradePlan: (id: string, entry: Partial<Omit<TradePlan, 'id' | 'createdAt'>>) => void
  removeTradePlan: (id: string) => void
  // Keeps the latest copy of a rule set each time it is signed or changed.
  addRuleVersion: (entry: Omit<RuleVersion, 'id' | 'at'>) => void
  // Signing replaces the table and records a version with the reason.
  signRegimeParams: (rows: RegimeParamRow[], reason: string) => void
  signDipLadder: (steps: DipLadder['steps'], reason: string) => void
  markDipStep: (drawdownPercent: number, executedAt: string | null) => void
  addPauseReview: (entry: Omit<PauseReview, 'id'>) => void
  addDecision: (entry: Omit<Decision, 'id'>) => string
  updateDecision: (id: string, entry: Partial<Omit<Decision, 'id'>>) => void
  removeDecision: (id: string) => void
  addScenarioSet: (entry: Omit<ScenarioSet, 'id'>) => string
  updateScenarioSet: (id: string, entry: Partial<Omit<ScenarioSet, 'id'>>) => void
  removeScenarioSet: (id: string) => void
  mergeMarketPriceHistory: (
    taiex: DailyClose[],
    tw0050: DailyClose[],
    fetchedOn: string,
  ) => void
  resetAllData: () => void
  importData: (data: AppData) => void
}

function toAppData(state: AppData): AppData {
  return {
    schemaVersion: state.schemaVersion,
    profile: state.profile,
    assumptions: state.assumptions,
    guardrails: state.guardrails,
    checkIns: state.checkIns,
    marketCheckIns: state.marketCheckIns,
    marketPriceHistory: state.marketPriceHistory,
    monthlyRecords: state.monthlyRecords,
    investmentPolicy: state.investmentPolicy,
    macroCheckIns: state.macroCheckIns,
    stockTheses: state.stockTheses,
    holdings: state.holdings,
    portfolioMeta: state.portfolioMeta,
    trades: state.trades,
    performanceReviews: state.performanceReviews,
    foundation: state.foundation,
    marketSnapshot: state.marketSnapshot,
    researchReports: state.researchReports,
    portfolioSnapshots: state.portfolioSnapshots,
    fubonOutlooks: state.fubonOutlooks,
    tradingStrategies: state.tradingStrategies,
    backtestRuns: state.backtestRuns,
    strategyComparisons: state.strategyComparisons,
    compareSet: state.compareSet,
    strategyLibrary: state.strategyLibrary,
    tradingPrefs: state.tradingPrefs,
    dailyResearchImported: state.dailyResearchImported,
    dailyResearchRetryImported: state.dailyResearchRetryImported,
    paperRoutineRanAt: state.paperRoutineRanAt,
    paperRoutineCloseDate: state.paperRoutineCloseDate,
    paperAccounts: state.paperAccounts,
    paperFunds: state.paperFunds,
    watchlist: state.watchlist,
    ideaNotes: state.ideaNotes,
    tradePlans: state.tradePlans,
    ruleVersions: state.ruleVersions,
    regimeParams: state.regimeParams,
    dipLadder: state.dipLadder,
    pauseReviews: state.pauseReviews,
    decisions: state.decisions,
    scenarioSets: state.scenarioSets,
  }
}

// Keep localStorage bounded: only the most recent backtests are stored.
export const MAX_BACKTEST_RUNS = 40
export const MAX_STRATEGY_COMPARISONS = 20

// Your own runs are capped; the daily research's runs stay with their cards.
function capOwnRuns(list: BacktestRun[]): BacktestRun[] {
  const own = list.filter((r) => !r.auto)
  const drop = new Set(own.slice(0, Math.max(0, own.length - MAX_BACKTEST_RUNS)).map((r) => r.id))
  return list.filter((r) => !drop.has(r.id))
}

// Your own comparisons are capped here; the automatic ones separately
// (lib/research/dailyResearch.ts), so they never push yours out.
function capOwn(list: StrategyComparison[]): StrategyComparison[] {
  const own = list.filter((c) => !c.auto)
  const drop = new Set(own.slice(0, Math.max(0, own.length - MAX_STRATEGY_COMPARISONS)).map((c) => c.id))
  return list.filter((c) => !drop.has(c.id))
}

export function exportAppData(): AppData {
  return toAppData(useAppStore.getState())
}

function mergeByDate(existing: DailyClose[], incoming: DailyClose[]): DailyClose[] {
  const byDate = new Map(existing.map((point) => [point.date, point]))
  for (const point of incoming) byDate.set(point.date, point)
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date))
}

export const useAppStore = create<AppStore>()(
  persist(
    (set, get) => ({
      ...createDefaultAppData(),

      setProfile: (profile) =>
        set((state) => ({
          profile: { ...state.profile, ...profile, updatedAt: new Date().toISOString() },
        })),

      setAssumptions: (assumptions) =>
        set((state) => ({
          assumptions: {
            ...state.assumptions,
            ...assumptions,
            updatedAt: new Date().toISOString(),
          },
        })),

      setGuardrails: (guardrails) =>
        set((state) => ({ guardrails: { ...state.guardrails, ...guardrails } })),

      setInvestmentPolicy: (policy) =>
        set((state) => ({
          investmentPolicy: {
            ...state.investmentPolicy,
            ...policy,
            updatedAt: new Date().toISOString(),
          },
        })),

      addCheckIn: (entry) =>
        set((state) => ({
          checkIns: [
            ...state.checkIns,
            { ...entry, id: crypto.randomUUID(), createdAt: new Date().toISOString() },
          ],
        })),

      updateCheckIn: (id, entry) =>
        set((state) => ({
          checkIns: state.checkIns.map((c) => (c.id === id ? { ...c, ...entry } : c)),
        })),

      removeCheckIn: (id) =>
        set((state) => ({ checkIns: state.checkIns.filter((c) => c.id !== id) })),

      addMarketCheckIn: (entry) =>
        set((state) => ({
          marketCheckIns: [
            ...state.marketCheckIns,
            { ...entry, id: crypto.randomUUID(), createdAt: new Date().toISOString() },
          ],
        })),

      updateMarketCheckIn: (id, entry) =>
        set((state) => ({
          marketCheckIns: state.marketCheckIns.map((c) =>
            c.id === id ? { ...c, ...entry } : c,
          ),
        })),

      removeMarketCheckIn: (id) =>
        set((state) => ({
          marketCheckIns: state.marketCheckIns.filter((c) => c.id !== id),
        })),

      addMonthlyRecord: (entry) =>
        set((state) => ({
          monthlyRecords: [
            ...state.monthlyRecords,
            { ...entry, id: crypto.randomUUID(), createdAt: new Date().toISOString() },
          ],
        })),

      updateMonthlyRecord: (id, entry) =>
        set((state) => ({
          monthlyRecords: state.monthlyRecords.map((r) =>
            r.id === id ? { ...r, ...entry } : r,
          ),
        })),

      removeMonthlyRecord: (id) =>
        set((state) => ({
          monthlyRecords: state.monthlyRecords.filter((r) => r.id !== id),
        })),

      addMacroCheckIn: (entry) =>
        set((state) => ({
          macroCheckIns: [
            ...state.macroCheckIns,
            { ...entry, id: crypto.randomUUID(), createdAt: new Date().toISOString() },
          ],
        })),

      updateMacroCheckIn: (id, entry) =>
        set((state) => ({
          macroCheckIns: state.macroCheckIns.map((c) => (c.id === id ? { ...c, ...entry } : c)),
        })),

      upsertMonthlyMacroCheckIn: (entry) =>
        set((state) => ({
          macroCheckIns: [
            ...state.macroCheckIns.filter((c) => c.date.slice(0, 7) !== entry.date.slice(0, 7)),
            { ...entry, id: crypto.randomUUID(), createdAt: new Date().toISOString() },
          ],
        })),

      removeMacroCheckIn: (id) =>
        set((state) => ({ macroCheckIns: state.macroCheckIns.filter((c) => c.id !== id) })),

      addStockThesis: (entry) => {
        const id = crypto.randomUUID()
        const now = new Date().toISOString()
        set((state) => ({
          stockTheses: [...state.stockTheses, { ...entry, id, createdAt: now, updatedAt: now }],
        }))
        return id
      },

      updateStockThesis: (id, entry) =>
        set((state) => ({
          stockTheses: state.stockTheses.map((t) =>
            t.id === id ? { ...t, ...entry, updatedAt: new Date().toISOString() } : t,
          ),
        })),

      removeStockThesis: (id) =>
        set((state) => ({ stockTheses: state.stockTheses.filter((t) => t.id !== id) })),

      addHolding: (entry) => {
        const id = crypto.randomUUID()
        set((state) => ({
          holdings: [...state.holdings, { ...entry, id, createdAt: new Date().toISOString() }],
        }))
        return id
      },

      updateHolding: (id, entry) =>
        set((state) => ({
          holdings: state.holdings.map((h) => (h.id === id ? { ...h, ...entry } : h)),
        })),

      removeHolding: (id) =>
        set((state) => ({ holdings: state.holdings.filter((h) => h.id !== id) })),

      setPortfolioMeta: (meta) =>
        set((state) => ({ portfolioMeta: { ...state.portfolioMeta, ...meta } })),

      // Tracks the peak (for the drawdown circuit breaker) and the monthly
      // net-worth history from the same portfolio value.
      recordPortfolioValue: (totalValueTwd, date) =>
        set((state) => {
          const latest = state.portfolioSnapshots.find((s) => s.month === date.slice(0, 7))
          const snapshotChanged = !latest || latest.valueTwd !== totalValueTwd || latest.date !== date
          const newPeak = totalValueTwd > state.portfolioMeta.peakValueTwd
          if (!snapshotChanged && !newPeak) return {}
          return {
            ...(snapshotChanged
              ? { portfolioSnapshots: upsertSnapshot(state.portfolioSnapshots, totalValueTwd, date) }
              : {}),
            ...(newPeak
              ? { portfolioMeta: { ...state.portfolioMeta, peakValueTwd: totalValueTwd, peakDate: date } }
              : {}),
          }
        }),

      addTrade: (entry) => {
        const id = crypto.randomUUID()
        set((state) => ({
          trades: [...state.trades, { ...entry, id, createdAt: new Date().toISOString() }],
        }))
        return id
      },

      updateTrade: (id, entry) =>
        set((state) => ({
          trades: state.trades.map((t) => (t.id === id ? { ...t, ...entry } : t)),
        })),

      removeTrade: (id) => set((state) => ({ trades: state.trades.filter((t) => t.id !== id) })),

      addPerformanceReview: (entry) =>
        set((state) => ({
          performanceReviews: [
            ...state.performanceReviews,
            { ...entry, id: crypto.randomUUID(), createdAt: new Date().toISOString() },
          ],
        })),

      removePerformanceReview: (id) =>
        set((state) => ({
          performanceReviews: state.performanceReviews.filter((r) => r.id !== id),
        })),

      setFoundation: (foundation) =>
        set((state) => ({ foundation: { ...state.foundation, ...foundation } })),

      setMarketSnapshot: (snapshot) => set({ marketSnapshot: snapshot }),

      setThesisPrices: (prices) =>
        set((state) => ({
          stockTheses: state.stockTheses.map((t) =>
            prices[t.id] !== undefined ? { ...t, currentPrice: prices[t.id] } : t,
          ),
        })),

      addResearchReport: (entry) => {
        const id = crypto.randomUUID()
        set((state) => ({
          researchReports: [
            ...state.researchReports,
            { ...entry, id, createdAt: new Date().toISOString() },
          ].slice(-MAX_RESEARCH_REPORTS),
        }))
        return id
      },

      upsertFubonOutlook: (entry) => {
        const sameReport = (o: FubonOutlook) =>
          o.reportTitle === entry.reportTitle && o.reportDate === entry.reportDate
        // Keep the id of a re-digested report so analyses still point to it.
        const id = get().fubonOutlooks.find(sameReport)?.id ?? crypto.randomUUID()
        set((state) => ({
          fubonOutlooks: [
            ...state.fubonOutlooks.filter((o) => !sameReport(o)),
            { ...entry, id, createdAt: new Date().toISOString() },
          ].sort((a, b) => a.reportDate.localeCompare(b.reportDate)),
        }))
        return id
      },

      addTradingStrategy: (entry) => {
        const id = crypto.randomUUID()
        const now = new Date().toISOString()
        set((state) => ({
          tradingStrategies: [...state.tradingStrategies, { ...entry, id, createdAt: now, updatedAt: now }],
        }))
        return id
      },

      updateTradingStrategy: (id, entry) =>
        set((state) => ({
          tradingStrategies: state.tradingStrategies.map((t) =>
            t.id === id ? { ...t, ...entry, updatedAt: new Date().toISOString() } : t,
          ),
        })),

      removeTradingStrategy: (id) =>
        set((state) => ({
          tradingStrategies: state.tradingStrategies.filter((t) => t.id !== id),
          // An automatic card's run goes with it.
          backtestRuns: state.backtestRuns.filter((r) => !(r.auto && r.strategyId === id)),
        })),

      addBacktestRun: (entry) => {
        const id = crypto.randomUUID()
        set((state) => ({
          backtestRuns: capOwnRuns([...state.backtestRuns, { ...entry, id, createdAt: new Date().toISOString() }]),
        }))
        return id
      },

      removeBacktestRun: (id) =>
        set((state) => ({ backtestRuns: state.backtestRuns.filter((r) => r.id !== id) })),

      addStrategyComparison: (entry) => {
        const id = crypto.randomUUID()
        set((state) => ({
          strategyComparisons: capOwn([...state.strategyComparisons, { ...entry, id, createdAt: new Date().toISOString() }]),
        }))
        return id
      },

      removeStrategyComparison: (id) =>
        set((state) => ({ strategyComparisons: state.strategyComparisons.filter((c) => c.id !== id) })),

      setCompareSet: (entries) => set({ compareSet: entries }),

      setStrategyLibrary: (library) => set({ strategyLibrary: library }),
      setWeeklyDecisionDay: (day) => set({ tradingPrefs: { weeklyDecisionDay: day } }),
      setPaperRoutineRanAt: (at, closeDate) => set({ paperRoutineRanAt: at, paperRoutineCloseDate: closeDate }),
      importDailyResearch: (run) =>
        set((state) => {
          if (state.dailyResearchImported && run.date <= state.dailyResearchImported) return {}
          const cards = { library: state.strategyLibrary ?? defaultLibrary(state.compareSet), riskPercent: state.investmentPolicy.riskPerTradePercent }
          return {
            ...applyDailyRun(state, run, new Date().toISOString(), () => crypto.randomUUID(), cards),
            dailyResearchImported: run.date,
            // Its retried backtests came in with it.
            dailyResearchRetryImported: latestRetry([run], state.dailyResearchRetryImported),
          }
        }),
      importDailyRetry: (run) =>
        set((state) => {
          if (!run.retriedAt || run.retriedAt <= (state.dailyResearchRetryImported ?? '')) return {}
          const cards = { library: state.strategyLibrary ?? defaultLibrary(state.compareSet), riskPercent: state.investmentPolicy.riskPerTradePercent }
          return { ...applyDailyRun(state, run, new Date().toISOString(), () => crypto.randomUUID(), cards), dailyResearchRetryImported: run.retriedAt }
        }),

      addPaperAccount: (entry) => {
        const id = crypto.randomUUID()
        set((state) => ({
          paperAccounts: [...state.paperAccounts, { ...entry, id, createdAt: new Date().toISOString() }],
        }))
        return id
      },

      joinPaper: (strategyId) => {
        const state = get()
        const card = state.tradingStrategies.find((s) => s.id === strategyId)
        if (!card) return null
        const existing = state.paperAccounts.find((a) => a.strategyId === strategyId)
        if (existing) return existing.id
        const market = marketOfSymbols(card.symbols)
        if (needsFund(state.paperAccounts, market, state.paperFunds)) return null
        const id = get().addPaperAccount(paperAccountDraft(card, market))
        if (card.status === 'dev') get().updateTradingStrategy(card.id, { status: 'paper' })
        return id
      },

      addDailyThesis: (run, code) =>
        set((state) => {
          const items = run.items.filter((i) => i.code === code)
          const cards = { library: state.strategyLibrary ?? defaultLibrary(state.compareSet), riskPercent: state.investmentPolicy.riskPerTradePercent }
          // The health check only: its comparison (if any) is already in.
          return applyDailyRun(state, { ...run, items: items.map(({ comparison: _c, ...i }) => i) }, new Date().toISOString(), () => crypto.randomUUID(), cards, [code])
        }),

      replacePaperAccount: (account) =>
        set((state) => ({ paperAccounts: state.paperAccounts.map((a) => (a.id === account.id ? account : a)) })),

      addWatchItem: (entry) =>
        set((state) =>
          state.watchlist.some((w) => w.symbol === entry.symbol)
            ? state
            : { watchlist: [...state.watchlist, { ...entry, addedAt: new Date().toISOString().slice(0, 10) }] },
        ),

      updateWatchItem: (symbol, entry) =>
        set((state) => ({ watchlist: state.watchlist.map((w) => (w.symbol === symbol ? { ...w, ...entry } : w)) })),

      removeWatchItem: (symbol) => set((state) => ({ watchlist: state.watchlist.filter((w) => w.symbol !== symbol) })),

      addIdeaNote: (entry) => {
        const id = crypto.randomUUID()
        const now = new Date().toISOString()
        set((state) => ({
          ideaNotes: [
            ...state.ideaNotes,
            { kind: 'improve', detail: '', priority: 'medium', ...entry, id, status: 'idea', createdAt: now, updatedAt: now },
          ],
        }))
        return id
      },

      updateIdeaNote: (id, entry) =>
        set((state) => ({
          ideaNotes: state.ideaNotes.map((n) => {
            if (n.id !== id) return n
            const now = new Date().toISOString()
            const next = { ...n, ...entry, updatedAt: now }
            if (entry.status && entry.status !== n.status) next.doneAt = entry.status === 'done' ? now : undefined
            return next
          }),
        })),

      removeIdeaNote: (id) => set((state) => ({ ideaNotes: state.ideaNotes.filter((n) => n.id !== id) })),

      addTradePlan: (entry) => {
        const id = crypto.randomUUID()
        const now = new Date().toISOString()
        set((state) => ({ tradePlans: [...state.tradePlans, { ...entry, id, createdAt: now, updatedAt: now }] }))
        return id
      },

      updateTradePlan: (id, entry) =>
        set((state) => ({
          tradePlans: state.tradePlans.map((p) => {
            if (p.id !== id) return p
            const next = { ...p, ...entry, updatedAt: new Date().toISOString() }
            // The stop in force only moves up (handbook 05 §7).
            if (entry.currentStop !== undefined && p.currentStop !== undefined && entry.currentStop < p.currentStop) {
              next.currentStop = p.currentStop
            }
            return next
          }),
        })),

      removeTradePlan: (id) => set((state) => ({ tradePlans: state.tradePlans.filter((p) => p.id !== id) })),

      addRuleVersion: (entry) =>
        set((state) => ({
          ruleVersions: [...state.ruleVersions, { ...entry, id: crypto.randomUUID(), at: new Date().toISOString() }],
        })),

      signRegimeParams: (rows, reason) => {
        const now = new Date().toISOString()
        set((state) => ({
          regimeParams: { rows, signedAt: now, updatedAt: now },
          ruleVersions: [...state.ruleVersions, { id: crypto.randomUUID(), at: now, kind: 'regime_params', reason, snapshot: { rows } }],
        }))
      },

      signDipLadder: (steps, reason) => {
        const now = new Date().toISOString()
        set((state) => ({
          dipLadder: { steps, signedAt: now, updatedAt: now },
          ruleVersions: [...state.ruleVersions, { id: crypto.randomUUID(), at: now, kind: 'dip_ladder', reason, snapshot: { steps } }],
        }))
      },

      markDipStep: (drawdownPercent, executedAt) =>
        set((state) => ({
          dipLadder: {
            ...state.dipLadder,
            steps: state.dipLadder.steps.map((s) => (s.drawdownPercent === drawdownPercent ? { ...s, executedAt } : s)),
          },
        })),

      addPauseReview: (entry) => set((state) => ({ pauseReviews: [...state.pauseReviews, { ...entry, id: crypto.randomUUID() }] })),

      addDecision: (entry) => {
        const id = crypto.randomUUID()
        set((state) => ({ decisions: [...state.decisions, { ...entry, id }] }))
        return id
      },
      updateDecision: (id, entry) => set((state) => ({ decisions: state.decisions.map((d) => (d.id === id ? { ...d, ...entry } : d)) })),
      removeDecision: (id) => set((state) => ({ decisions: state.decisions.filter((d) => d.id !== id) })),
      addScenarioSet: (entry) => {
        const id = crypto.randomUUID()
        set((state) => ({ scenarioSets: [...state.scenarioSets, { ...entry, id }] }))
        return id
      },
      updateScenarioSet: (id, entry) => set((state) => ({ scenarioSets: state.scenarioSets.map((s) => (s.id === id ? { ...s, ...entry } : s)) })),
      removeScenarioSet: (id) => set((state) => ({ scenarioSets: state.scenarioSets.filter((s) => s.id !== id) })),

      removePaperAccount: (id) =>
        set((state) => ({ paperAccounts: state.paperAccounts.filter((a) => a.id !== id) })),

      setPaperCapital: (market, capital) => set((state) => ({ paperFunds: { ...state.paperFunds, [market]: { capital } } })),

      removeFubonOutlook: (id) =>
        set((state) => ({ fubonOutlooks: state.fubonOutlooks.filter((o) => o.id !== id) })),

      removeResearchReport: (id) =>
        set((state) => ({ researchReports: state.researchReports.filter((r) => r.id !== id) })),

      mergeMarketPriceHistory: (taiex, tw0050, fetchedOn) =>
        set((state) => ({
          marketPriceHistory: {
            taiex: mergeByDate(state.marketPriceHistory.taiex, taiex),
            tw0050: mergeByDate(state.marketPriceHistory.tw0050, tw0050),
            lastFetchedDate: fetchedOn,
          },
        })),

      resetAllData: () => set(createDefaultAppData()),

      importData: (data) => set(toAppData(data)),
    }),
    {
      name: STORAGE_KEY,
      version: SCHEMA_VERSION,
      storage: createJSONStorage(() => validatingStorage),
      partialize: (state) => toAppData(state),
    },
  ),
)

// Several tabs of the site share one saved copy. Without this, a tab left
// open (or opened by the 14:35 schedule) keeps its older data, and its next
// save overwrites what another tab saved in between: an order placed in
// one tab would vanish. When another tab saves, load what it saved.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY && e.newValue !== null) void useAppStore.persist.rehydrate()
  })
}
