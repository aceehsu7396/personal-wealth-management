import { z } from 'zod'
import type { AutoResearch } from '../research/autoResearch'

export const SCHEMA_VERSION = 1

export const UserProfileSchema = z.object({
  currentAge: z.number(),
  currency: z.string(),
  updatedAt: z.string(),
})
export type UserProfile = z.infer<typeof UserProfileSchema>

export const FireAssumptionsSchema = z.object({
  currentNetWorth: z.number(),
  monthlyIncome: z.number(),
  savingsMode: z.enum(['amount', 'rate']),
  monthlySavingsAmount: z.number().optional(),
  savingsRatePercent: z.number().optional(),
  monthlyExpenses: z.number(),
  targetAnnualExpensesOverride: z.number().optional(),
  expectedAnnualReturnPercent: z.number(),
  expectedInflationPercent: z.number(),
  safeWithdrawalRatePercent: z.number(),
  updatedAt: z.string(),
})
export type FireAssumptions = z.infer<typeof FireAssumptionsSchema>

export const NetWorthCheckInSchema = z.object({
  id: z.string(),
  date: z.string(),
  netWorthAmount: z.number(),
  note: z.string().optional(),
  createdAt: z.string(),
})
export type NetWorthCheckIn = z.infer<typeof NetWorthCheckInSchema>

export const MarketPhaseSchema = z.enum([
  'bull_early',
  'bull_late',
  'bear',
  'recovery',
  'sideways',
  'unsure',
])
export type MarketPhase = z.infer<typeof MarketPhaseSchema>

export const ValuationZoneSchema = z.enum([
  'undervalued',
  'fair',
  'overvalued',
  'extremely_overvalued',
  'unsure',
])
export type ValuationZone = z.infer<typeof ValuationZoneSchema>

export const InterestRateLevelSchema = z.enum(['low', 'neutral', 'high', 'unsure'])
export type InterestRateLevel = z.infer<typeof InterestRateLevelSchema>

export const MarketCheckInSchema = z.object({
  id: z.string(),
  date: z.string(),
  marketPhase: MarketPhaseSchema,
  valuationZone: ValuationZoneSchema,
  interestRateLevel: InterestRateLevelSchema,
  note: z.string().optional(),
  createdAt: z.string(),
})
export type MarketCheckIn = z.infer<typeof MarketCheckInSchema>

export const MonthlyLineItemSchema = z.object({
  name: z.string().min(1, '請輸入項目名稱'),
  amount: z.number().nonnegative('金額不可為負數'),
})
export type MonthlyLineItem = z.infer<typeof MonthlyLineItemSchema>

const MonthlyRecordShapeSchema = z.object({
  id: z.string(),
  month: z.string().regex(/^\d{4}-\d{2}$/, '格式須為 YYYY-MM'),
  income: z.array(MonthlyLineItemSchema).default([]),
  expenses: z.array(MonthlyLineItemSchema).default([]),
  investments: z.array(MonthlyLineItemSchema).default([]),
  note: z.string().optional(),
  createdAt: z.string(),
})

// Records created before income/expenses became free-form lists stored them as
// fixed number fields. Detect that legacy shape and fold it into the current
// one so old localStorage data survives instead of silently losing its values.
function normalizeMonthlyRecordInput(raw: unknown): unknown {
  if (raw !== null && typeof raw === 'object' && 'salaryIncome' in raw) {
    const legacy = raw as {
      id: string
      month: string
      salaryIncome: number
      dividendIncome: number
      generalExpense: number
      householdExpense: number
      mortgageExpense: number
      investments?: MonthlyLineItem[]
      note?: string
      createdAt: string
    }
    return {
      id: legacy.id,
      month: legacy.month,
      income: [
        { name: '薪資收入', amount: legacy.salaryIncome },
        { name: '股息收入', amount: legacy.dividendIncome },
      ],
      expenses: [
        { name: '一般消費', amount: legacy.generalExpense },
        { name: '家庭消費', amount: legacy.householdExpense },
        { name: '房貸', amount: legacy.mortgageExpense },
      ],
      investments: legacy.investments ?? [],
      note: legacy.note,
      createdAt: legacy.createdAt,
    }
  }
  return raw
}

export const MonthlyRecordSchema = z.preprocess(
  normalizeMonthlyRecordInput,
  MonthlyRecordShapeSchema,
)
export type MonthlyRecord = z.infer<typeof MonthlyRecordShapeSchema>

export const AdviceGuardrailsSchema = z.object({
  rebalancingBandPercent: z.number(),
  maxTiltPercent: z.number(),
  minEquityFloorPercent: z.number(),
  reviewCadenceMonths: z.number(),
})
export type AdviceGuardrails = z.infer<typeof AdviceGuardrailsSchema>

export const DailyCloseSchema = z.object({
  date: z.string(),
  close: z.number(),
})
export type DailyClose = z.infer<typeof DailyCloseSchema>

export const MarketPriceHistorySchema = z.object({
  taiex: z.array(DailyCloseSchema),
  tw0050: z.array(DailyCloseSchema),
  lastFetchedDate: z.string().nullable(),
})
export type MarketPriceHistory = z.infer<typeof MarketPriceHistorySchema>

export const TrendSchema = z.enum(['up', 'flat', 'down'])
export type Trend = z.infer<typeof TrendSchema>

// -1 / 0 / +1 signal. For liquidity, +1 means easing; for sentiment, +1 means
// overheated and -1 means panic.
export const SignalSchema = z.number().int().min(-1).max(1)
export type Signal = z.infer<typeof SignalSchema>

export const MacroCheckInSchema = z.object({
  id: z.string(),
  date: z.string(),
  growth: z.object({
    usPmi: TrendSchema,
    usEmployment: TrendSchema,
    twBusinessSignal: TrendSchema,
    twExportOrders: TrendSchema,
  }),
  inflation: z.object({
    usCpi: TrendSchema,
    twCpi: TrendSchema,
  }),
  liquidity: z.object({
    policyRate: SignalSchema,
    yieldCurve: SignalSchema,
    creditSpread: SignalSchema,
    centralBankBalanceSheet: SignalSchema,
    usDollar: SignalSchema,
  }),
  sentiment: z.object({
    valuation: SignalSchema,
    credit: SignalSchema,
    ipoHype: SignalSchema,
    media: SignalSchema,
    margin: SignalSchema,
    vix: SignalSchema,
  }),
  policyNote: z.string().optional(),
  note: z.string().optional(),
  // Filled automatically from the monthly Fubon report + gap search: the
  // reason behind each signal (keyed by field path) and the source report.
  reasons: z.record(z.string(), z.string()).optional(),
  // The number behind each automatic judgement, for month-to-month tracking.
  metrics: z.record(z.string(), z.number()).optional(),
  reportId: z.string().optional(),
  createdAt: z.string(),
})
export type MacroCheckIn = z.infer<typeof MacroCheckInSchema>

export const MarketSchema = z.enum(['TW', 'US'])
export type Market = z.infer<typeof MarketSchema>

export const LynchCategorySchema = z.enum([
  'slow_grower',
  'stalwart',
  'fast_grower',
  'cyclical',
  'turnaround',
  'asset_play',
])
export type LynchCategory = z.infer<typeof LynchCategorySchema>

export const ThesisStatusSchema = z.enum(['watch', 'holding', 'exited'])
export type ThesisStatus = z.infer<typeof ThesisStatusSchema>

const Score1to5 = z.number().min(1).max(5)
const Score0to5 = z.number().min(0).max(5)

export const StockThesisSchema = z.object({
  id: z.string(),
  ticker: z.string(),
  name: z.string(),
  market: MarketSchema,
  sector: z.string(),
  lynchCategory: LynchCategorySchema,
  inCircleOfCompetence: z.boolean(),
  status: ThesisStatusSchema,
  thesis: z.string(),
  drivers: z.string(),
  killCriteria: z.string(),
  sources: z.string(),
  preMortem: z.string(),
  policyRisk: z.string().optional(),
  fiveForces: z.object({
    rivalry: Score1to5,
    newEntrants: Score1to5,
    substitutes: Score1to5,
    buyerPower: Score1to5,
    supplierPower: Score1to5,
  }),
  powers: z.object({
    scaleEconomies: Score0to5,
    networkEconomies: Score0to5,
    counterPositioning: Score0to5,
    switchingCosts: Score0to5,
    branding: Score0to5,
    corneredResource: Score0to5,
    processPower: Score0to5,
  }),
  // Cards saved before the fix could miss it (ETFs, financials).
  fScore: z.number().min(0).max(9).default(0),
  roicPercent: z.number().optional(),
  waccPercent: z.number().optional(),
  hasUnexplainedRedFlags: z.boolean(),
  fairValueBear: z.number(),
  fairValueBase: z.number(),
  fairValueBull: z.number(),
  currentPrice: z.number(),
  impliedGrowthPercent: z.number().optional(),
  historicalGrowthPercent: z.number().optional(),
  marginOfSafetyOverridePercent: z.number().optional(),
  // --- Automatic health check (FinMind) and the user's judgement ---
  kind: z.enum(['stock', 'etf']).default('stock'),
  // Snapshot computed from free data; validated where it is produced.
  auto: z.custom<AutoResearch>((v) => typeof v === 'object' && v !== null).optional(),
  // Created by the daily automatic research (lib/research/dailyResearch.ts).
  autoOrigin: z.object({ screen: z.string(), date: z.string() }).optional(),
  verdict: z.enum(['invest', 'watch', 'pass']).optional(),
  // Why, and what would change it (e.g. "wait for P/E back to the median").
  verdictNote: z.string().default(''),
  verdictAt: z.string().optional(),
  // User overrides of the automatic valuation.
  assumptions: z
    .object({
      growthPercent: z.number().optional(),
      multiples: z.tuple([z.number(), z.number(), z.number()]).optional(),
    })
    .optional(),
  // Automatic red flags the user has looked into: flag key → explanation.
  explainedFlags: z.record(z.string(), z.string()).default({}),
  etfRole: z.enum(['core', 'trading', 'defensive', 'income']).optional(),
  // Five forces are optional now; undefined (older cards) counts as rated.
  fiveForcesRated: z.boolean().optional(),
  updatedAt: z.string(),
  createdAt: z.string(),
})
export type StockThesis = z.infer<typeof StockThesisSchema>

export const SleeveSchema = z.enum([
  'core_tw',
  'core_global',
  'core_bond_cash',
  'satellite_tw',
  'satellite_us',
  'satellite_fund',
])
export type Sleeve = z.infer<typeof SleeveSchema>

export const CurrencySchema = z.enum(['TWD', 'USD'])
export type HoldingCurrency = z.infer<typeof CurrencySchema>

export const HoldingKindSchema = z.enum(['security', 'fund'])
export type HoldingKind = z.infer<typeof HoldingKindSchema>

export const FundTypeSchema = z.enum(['index_equity', 'active_equity', 'balanced', 'bond', 'money_market'])
export type FundType = z.infer<typeof FundTypeSchema>

// Stocks/ETFs and mutual funds share one shape: for a fund, ticker is the
// fund code, shares are units, avgCost/currentPrice are NAVs and
// priceUpdatedAt is the NAV date.
export const HoldingSchema = z.object({
  id: z.string(),
  // Absent on data saved before funds existed; treated as 'security'.
  kind: HoldingKindSchema.optional(),
  fundType: FundTypeSchema.optional(),
  expenseRatioPercent: z.number().optional(),
  provider: z.string().optional(),
  ticker: z.string(),
  name: z.string(),
  sleeve: SleeveSchema,
  currency: CurrencySchema,
  shares: z.number(),
  avgCost: z.number(),
  currentPrice: z.number(),
  sector: z.string().optional(),
  thesisId: z.string().optional(),
  // Trading-strategy positions are documented by a strategy card instead.
  strategyId: z.string().optional(),
  priceUpdatedAt: z.string().optional(),
  createdAt: z.string(),
})
export type Holding = z.infer<typeof HoldingSchema>

// Month-end style record of total portfolio value (TWD), kept automatically:
// one entry per month, overwritten by the latest value seen that month.
export const PortfolioSnapshotSchema = z.object({
  month: z.string(),
  date: z.string(),
  valueTwd: z.number(),
})
export type PortfolioSnapshot = z.infer<typeof PortfolioSnapshotSchema>

export const PortfolioMetaSchema = z.object({
  fxUsdTwd: z.number(),
  peakValueTwd: z.number(),
  peakDate: z.string().nullable(),
})
export type PortfolioMeta = z.infer<typeof PortfolioMetaSchema>

export const TradeSideSchema = z.enum(['buy', 'sell'])
export type TradeSide = z.infer<typeof TradeSideSchema>

export const TradeReasonSchema = z.enum([
  'core_dca',
  'rebalance',
  'tranche_1',
  'tranche_2',
  'tranche_3',
  'exit_thesis_broken',
  'exit_overvalued',
  'exit_opportunity_cost',
  'exit_deep_drawdown_review',
  'exit_over_limit',
  // Trading-strategy trades: entries follow a strategy card with a stop.
  'strategy_entry',
  'strategy_exit',
  'stop_loss',
])
export type TradeReason = z.infer<typeof TradeReasonSchema>

export const ChecklistItemSchema = z.object({
  key: z.string(),
  label: z.string(),
  passed: z.boolean(),
})
export type ChecklistItem = z.infer<typeof ChecklistItemSchema>

export const TradeReviewSchema = z.object({
  reviewedAt: z.string(),
  outcomeNote: z.string(),
  decisionQuality: z.number().int().min(1).max(5),
  lesson: z.string(),
})
export type TradeReview = z.infer<typeof TradeReviewSchema>

export const TradeSchema = z.object({
  id: z.string(),
  date: z.string(),
  ticker: z.string(),
  name: z.string(),
  holdingId: z.string().optional(),
  thesisId: z.string().optional(),
  strategyId: z.string().optional(),
  // The trade plan this trade carried out (handbook 04 §0).
  planId: z.string().optional(),
  stopLoss: z.number().optional(),
  side: TradeSideSchema,
  reason: TradeReasonSchema,
  shares: z.number(),
  price: z.number(),
  currency: CurrencySchema,
  checklist: z.array(ChecklistItemSchema),
  exceptionReason: z.string().optional(),
  emotion: z.number().int().min(1).max(5),
  biasNotes: z.string(),
  review6m: TradeReviewSchema.optional(),
  review12m: TradeReviewSchema.optional(),
  // Imported from a broker statement: the checklist was not run (stage 5).
  source: z.enum(['manual', 'broker']).optional(),
  fee: z.number().optional(),
  tax: z.number().optional(),
  createdAt: z.string(),
})
export type Trade = z.infer<typeof TradeSchema>

export const SleevePerformanceSchema = z.object({
  sleeve: SleeveSchema,
  startValue: z.number(),
  endValue: z.number(),
  netFlow: z.number(),
})
export type SleevePerformance = z.infer<typeof SleevePerformanceSchema>

// A quarterly snapshot for attribution. Values are TWD; benchmark returns are
// total returns for the period in percent (0050, VT in TWD, bond/cash).
export const PerformanceReviewSchema = z.object({
  id: z.string(),
  periodStart: z.string(),
  periodEnd: z.string(),
  sleeves: z.array(SleevePerformanceSchema),
  benchmarkReturns: z.object({
    tw: z.number(),
    global: z.number(),
    bondCash: z.number(),
  }),
  note: z.string().optional(),
  createdAt: z.string(),
})
export type PerformanceReview = z.infer<typeof PerformanceReviewSchema>

// A one-off experiment sleeve (handbook 10 §7「實驗部位」): its own capital, loss
// cap and target for a fixed period. Cards marked as experiment are sized
// and checked by these instead of the per-trade risk rule; reaching the
// target, the loss cap or the end sells everything, once.
export const ExperimentSleeveSchema = z.object({
  name: z.string().default('休假實驗部位'),
  capital: z.number(),
  maxLoss: z.number(),
  target: z.number(),
  // YYYY-MM-DD, or '' while the dates are not set.
  start: z.string().default(''),
  end: z.string().default(''),
})
export type ExperimentSleeve = z.infer<typeof ExperimentSleeveSchema>

export const InvestmentPolicySchema = z.object({
  targetYears: z.number(),
  coreTwEquityPercent: z.number(),
  coreGlobalEquityPercent: z.number(),
  coreBondCashPercent: z.number(),
  satellitePercent: z.number(),
  maxSinglePositionPercent: z.number(),
  maxHighConvictionPositionPercent: z.number(),
  maxSectorPercentOfSatellite: z.number(),
  maxUsdExposurePercent: z.number(),
  marginOfSafetyPercent: z.number(),
  maxDrawdownTolerancePercent: z.number(),
  drawdownCircuitBreakerPercent: z.number(),
  reviewDrawdownFromCostPercent: z.number(),
  // Trading-sleeve risk rules: risk per trade as % of the trading budget,
  // open-position limit, and whether strategy entries need a stop.
  riskPerTradePercent: z.number().default(1),
  maxOpenPositions: z.number().default(8),
  requireStopLoss: z.boolean().default(true),
  // Pause rules and sizing (stage 3): stop new trading positions after this
  // many losing trades in a row, or this % monthly loss of the trading
  // budget (Elder's 6% rule); target volatility for position sizing.
  maxConsecutiveLosses: z.number().default(3),
  monthlyLossLimitPercent: z.number().default(6),
  targetVolatilityPercent: z.number().default(15),
  // Broker commission discount on the posted 0.1425% (1 = no discount).
  brokerFeeDiscount: z.number().default(1),
  experiment: ExperimentSleeveSchema.nullable().default(null),
  signedAt: z.string().optional(),
  updatedAt: z.string(),
})
export type InvestmentPolicy = z.infer<typeof InvestmentPolicySchema>

export const FoundationSchema = z.object({
  emergencyFundAmount: z.number(),
  emergencyFundTargetMonths: z.number(),
  // Living-expense buffer required before trading full time (same cash pot).
  livingBufferMonths: z.number().default(24),
})
export type Foundation = z.infer<typeof FoundationSchema>

export const TwseValuationSchema = z.object({
  ticker: z.string(),
  name: z.string(),
  close: z.number().nullable(),
  dividendYield: z.number().nullable(),
  pe: z.number().nullable(),
  pb: z.number().nullable(),
  period: z.string(),
  date: z.string(),
})

// Latest TWSE valuation data for the tickers the user follows.
export const MarketSnapshotSchema = z.object({
  fetchedOn: z.string().nullable(),
  valuations: z.record(z.string(), TwseValuationSchema),
})
export type MarketSnapshot = z.infer<typeof MarketSnapshotSchema>

export const ResearchKindSchema = z.enum(['market', 'industry', 'stock', 'fund'])
export type ResearchKind = z.infer<typeof ResearchKindSchema>

// A report source. `fetched` documents were read in full (e.g. a PDF);
// `pages` and `citedCount` show where the report actually used them.
export const ResearchSourceSchema = z.object({
  title: z.string(),
  url: z.string(),
  kind: z.enum(['search', 'fetched']).optional(),
  pages: z.array(z.number()).optional(),
  citedCount: z.number().optional(),
})
export type ResearchSource = z.infer<typeof ResearchSourceSchema>

// An AI web-research report. `facts` holds the structured extraction (macro
// signal draft or stock facts) and is validated again where it is used.
// The 17 macro check-in signals, as "pillar.field" paths.
export const MacroSignalKeySchema = z.enum([
  'growth.usPmi',
  'growth.usEmployment',
  'growth.twBusinessSignal',
  'growth.twExportOrders',
  'inflation.usCpi',
  'inflation.twCpi',
  'liquidity.policyRate',
  'liquidity.yieldCurve',
  'liquidity.creditSpread',
  'liquidity.centralBankBalanceSheet',
  'liquidity.usDollar',
  'sentiment.valuation',
  'sentiment.credit',
  'sentiment.ipoHype',
  'sentiment.media',
  'sentiment.margin',
  'sentiment.vix',
])
export type MacroSignalKey = z.infer<typeof MacroSignalKeySchema>

// Indices and rates the Fubon outlook forecasts each month.
export const TrackedIndexSchema = z.enum([
  'taiex',
  'sp500',
  'stoxx600',
  'csi300',
  'us10y',
  'tw10y',
  'cn10y',
  'dxy',
  'eurusd',
  'usdjpy',
  'usdcny',
  'usdtwd',
])
export type TrackedIndex = z.infer<typeof TrackedIndexSchema>

export const AllocationViewSchema = z.enum(['positive', 'neutral', 'negative'])
export type AllocationView = z.infer<typeof AllocationViewSchema>

// Structured digest of one monthly Fubon "市場展望" report.
export const FubonOutlookContentSchema = z.object({
  reportTitle: z.string(),
  reportDate: z.string(),
  summary: z.string(),
  sections: z.array(
    z.object({
      title: z.string(),
      bullets: z.array(z.object({ text: z.string(), page: z.string() })),
    }),
  ),
  allocation: z.array(z.object({ asset: z.string(), view: AllocationViewSchema, note: z.string() })),
  forecasts: z.array(z.object({ index: TrackedIndexSchema, low: z.number(), high: z.number() })),
  actuals: z.array(z.object({ index: TrackedIndexSchema, value: z.number() })),
  coverage: z.array(
    z.object({
      signal: MacroSignalKeySchema,
      status: z.enum(['covered', 'partial', 'missing']),
      note: z.string(),
      page: z.string(),
    }),
  ),
})
export type FubonOutlookContent = z.infer<typeof FubonOutlookContentSchema>

export const FubonOutlookSchema = FubonOutlookContentSchema.extend({
  id: z.string(),
  pdfUrl: z.string(),
  createdAt: z.string(),
  markdown: z.string(),
  sources: z.array(ResearchSourceSchema),
  estimatedCostUsd: z.number(),
})
export type FubonOutlook = z.infer<typeof FubonOutlookSchema>

export const ResearchReportSchema = z.object({
  id: z.string(),
  kind: ResearchKindSchema,
  subject: z.string(),
  market: z.string(),
  thesisId: z.string().optional(),
  // Market analyses built on a stored Fubon digest record which one.
  fubonOutlookId: z.string().optional(),
  createdAt: z.string(),
  markdown: z.string(),
  sources: z.array(ResearchSourceSchema),
  facts: z.unknown().optional(),
  estimatedCostUsd: z.number(),
})
export type ResearchReport = z.infer<typeof ResearchReportSchema>

export function createDefaultInvestmentPolicy(): InvestmentPolicy {
  return {
    targetYears: 10,
    coreTwEquityPercent: 25,
    coreGlobalEquityPercent: 35,
    coreBondCashPercent: 10,
    satellitePercent: 30,
    maxSinglePositionPercent: 5,
    maxHighConvictionPositionPercent: 8,
    maxSectorPercentOfSatellite: 25,
    maxUsdExposurePercent: 70,
    marginOfSafetyPercent: 25,
    maxDrawdownTolerancePercent: 30,
    drawdownCircuitBreakerPercent: 20,
    reviewDrawdownFromCostPercent: 25,
    riskPerTradePercent: 1,
    maxOpenPositions: 8,
    requireStopLoss: true,
    maxConsecutiveLosses: 3,
    monthlyLossLimitPercent: 6,
    targetVolatilityPercent: 15,
    brokerFeeDiscount: 1,
    experiment: null,
    updatedAt: new Date().toISOString(),
  }
}

// ---------------------------------------------------------------------------
// Trading strategies, backtests and paper trading
// ---------------------------------------------------------------------------

export const StrategyTemplateSchema = z.enum([
  'buy_hold',
  'dca',
  'ma_cross',
  'donchian',
  'rsi_reversion',
  'momentum_rotation',
  'chip_flow',
  'weekly_ma',
  'weekly_breakout',
  'weekly_rotation',
  'weekly_pullback',
  'low_vol_rotation',
  'monthly_trend',
  'risk_parity',
  'trust_flow',
  'revenue_drift',
  'earnings_drift',
  'dual_surprise',
  'discretionary',
])
export type StrategyTemplate = z.infer<typeof StrategyTemplateSchema>

// dev → paper (virtual trading) → live (real money) → retired.
export const StrategyStatusSchema = z.enum(['dev', 'paper', 'live', 'retired'])
export type StrategyStatus = z.infer<typeof StrategyStatusSchema>

// How often entries and exits are decided: every close, or once a week at
// the close of the decision day (stops still trigger any day). The weekly
// templates are always weekly.
export const CadenceSchema = z.enum(['daily', 'weekly'])
export type Cadence = z.infer<typeof CadenceSchema>
// Monday = 1 … Friday = 5.
export const DecisionDaySchema = z.number().int().min(1).max(5)

// A strategy card: the written trading plan. Symbols are "TW:0050" or
// "US:SPY" style keys.
export const TradingStrategySchema = z.object({
  id: z.string(),
  name: z.string(),
  template: StrategyTemplateSchema,
  params: z.record(z.string(), z.number()).default({}),
  symbols: z.array(z.string()).default([]),
  edge: z.string().default(''),
  entryRules: z.string().default(''),
  exitRules: z.string().default(''),
  riskPerTradePercent: z.number().default(1),
  status: StrategyStatusSchema,
  notes: z.string().default(''),
  // Traded in the policy's experiment sleeve (its capital and loss cap).
  experiment: z.boolean().optional(),
  // Absent = daily; decisionDay absent = the site-wide setting.
  cadence: CadenceSchema.optional(),
  decisionDay: DecisionDaySchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type TradingStrategy = z.infer<typeof TradingStrategySchema>

export const BacktestStatsSchema = z.object({
  totalReturn: z.number(),
  cagr: z.number(),
  maxDrawdown: z.number(),
  sharpe: z.number().nullable(),
  trades: z.number(),
  winRate: z.number().nullable(),
  profitFactor: z.number().nullable(),
  exposure: z.number(),
})
export type BacktestStats = z.infer<typeof BacktestStatsSchema>

const BacktestSplitSchema = z.object({
  full: BacktestStatsSchema,
  inSample: BacktestStatsSchema.nullable(),
  outOfSample: BacktestStatsSchema.nullable(),
})

// A saved backtest: settings, summary statistics and a weekly equity curve.
export const BacktestRunSchema = z.object({
  id: z.string(),
  strategyId: z.string().optional(),
  label: z.string(),
  template: StrategyTemplateSchema,
  params: z.record(z.string(), z.number()),
  symbols: z.array(z.string()),
  start: z.string(),
  end: z.string(),
  initialCapital: z.number(),
  outOfSampleStart: z.string().nullable(),
  dividendAdjusted: z.boolean(),
  stats: BacktestSplitSchema,
  benchmark: BacktestSplitSchema,
  equity: z.array(z.object({ date: z.string(), strategy: z.number(), benchmark: z.number() })),
  cadence: CadenceSchema.optional(),
  decisionDay: DecisionDaySchema.optional(),
  // From the daily automatic research: kept with its card, apart from the
  // cap on your own runs.
  auto: z.boolean().optional(),
  createdAt: z.string(),
})
export type BacktestRun = z.infer<typeof BacktestRunSchema>

// One template in a strategy comparison (handbook 10 §6.5).
export const CompareEntrySchema = z.object({
  key: z.string(),
  label: z.string(),
  template: StrategyTemplateSchema,
  params: z.record(z.string(), z.number()),
  role: z.enum(['signal', 'benchmark']),
  cadence: CadenceSchema.optional(),
})
export type CompareEntry = z.infer<typeof CompareEntrySchema>

// One entry in the template library (handbook 10 §6.5): a strategy written
// out once, applied to strategy cards and run in comparisons.
export const LibraryTemplateSchema = z.object({
  id: z.string(),
  name: z.string(),
  template: StrategyTemplateSchema,
  params: z.record(z.string(), z.number()).default({}),
  // Default symbols; empty = whatever symbol is being compared.
  symbols: z.array(z.string()).default([]),
  edge: z.string().default(''),
  entryRules: z.string().default(''),
  exitRules: z.string().default(''),
  suits: z.string().default(''),
  risk: z.string().default(''),
  notes: z.string().default(''),
  role: z.enum(['signal', 'benchmark']),
  inCompare: z.boolean().default(false),
  cadence: CadenceSchema.optional(),
  // The built-in entry this came from, so a reset can bring back only
  // what is missing.
  builtIn: z.string().optional(),
  // The built-in revision it was taken from (missing = 1), so a newer one
  // can be offered.
  rev: z.number().int().optional(),
  // Seen after validation (2026-12-09): failed built-ins were unticked once.
  validationSeen: z.boolean().optional(),
})
export type LibraryTemplate = z.infer<typeof LibraryTemplateSchema>

// A saved strategy comparison: every template's summary statistics and a
// weekly curve per template, in the order of `rows`.
export const StrategyComparisonSchema = z.object({
  id: z.string(),
  thesisId: z.string().optional(),
  symbol: z.string(),
  name: z.string(),
  start: z.string(),
  end: z.string(),
  initialCapital: z.number(),
  outOfSampleStart: z.string().nullable(),
  // 0 = the default set; 1, 2… = re-runs with adjusted conditions.
  round: z.number(),
  trials: z.number(),
  rows: z.array(
    z.object({
      entry: CompareEntrySchema,
      stats: BacktestSplitSchema.nullable(),
      passed: z.boolean().nullable(),
      verdictReason: z.string(),
      warnings: z.array(z.string()),
      costSensitive: z.boolean().nullable(),
      deflatedProbability: z.number().nullable(),
      avgR: z.number().nullable(),
      avgHoldDays: z.number().nullable().optional(),
      perSymbol: z.array(z.object({ symbol: z.string(), trades: z.number(), passed: z.boolean() })).optional(),
      error: z.string().optional(),
    }),
  ),
  // The weekly rows' decision day (rows carry their cadence).
  decisionDay: DecisionDaySchema.optional(),
  summary: z.object({ kind: z.enum(['edge', 'few_trades', 'none']), headline: z.string(), details: z.array(z.string()), ranking: z.array(z.string()) }),
  // NaN does not survive JSON; a missing value is null.
  equity: z.array(z.object({ date: z.string(), values: z.array(z.number().nullable()) })),
  // From the daily automatic research: saved without its curve.
  auto: z.object({ screen: z.string(), date: z.string() }).optional(),
  createdAt: z.string(),
})
export type StrategyComparison = z.infer<typeof StrategyComparisonSchema>

export const PaperPositionSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  shares: z.number(),
  avgCost: z.number(),
  lastPrice: z.number(),
  lastPriceDate: z.string(),
  stopLoss: z.number().optional(),
  openedAt: z.string(),
})
export type PaperPosition = z.infer<typeof PaperPositionSchema>

export const PaperOrderSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  symbol: z.string(),
  name: z.string(),
  side: TradeSideSchema,
  type: z.enum(['market', 'limit', 'stop']),
  // Limit price, or the trigger price of a stop order.
  price: z.number().optional(),
  shares: z.number(),
  status: z.enum(['open', 'filled', 'cancelled']),
  // A market order that fills at the next session's open (weekly cards,
  // as in the backtest) instead of at once at the latest close.
  fillAt: z.literal('open').optional(),
  filledAt: z.string().optional(),
  fillPrice: z.number().optional(),
  fee: z.number().optional(),
  stopLoss: z.number().optional(),
  planId: z.string().optional(),
  // A C-track practice buy (附錄 G §3): its target and last holding day,
  // for the reminders to place the target's sell and the time exit.
  practice: z.object({ target: z.number(), until: z.string(), answers: z.array(z.string()).default([]) }).optional(),
  reason: z.string().default(''),
  emotion: z.number().int().min(1).max(5).optional(),
  // Realized profit of a sell, and in R (risk at entry), when known.
  realizedPnl: z.number().optional(),
  rMultiple: z.number().optional(),
})
export type PaperOrder = z.infer<typeof PaperOrderSchema>

// One cash pool per market (handbook 10 §7): every strategy in paper
// trading draws on it. capital is the money put in.
export const PaperFundSchema = z.object({ capital: z.number() })
export type PaperFund = z.infer<typeof PaperFundSchema>
export const PaperFundsSchema = z.object({ TW: PaperFundSchema.optional(), US: PaperFundSchema.optional() })
export type PaperFunds = z.infer<typeof PaperFundsSchema>

// A strategy's part of the paper money: its positions, orders and
// suggestions, without money of its own. cash is the net cash it moved
// (sales less purchases, so negative while it holds), and equity history
// its profit; the market's pool cash is the fund's capital plus every
// strategy's cash. Accounts from before the pool had their own money in
// initialCash; loading moves it into the fund (poolPaperCash).
export const PaperAccountSchema = z.object({
  id: z.string(),
  name: z.string(),
  strategyId: z.string().optional(),
  market: z.enum(['TW', 'US']),
  initialCash: z.number().default(0),
  cash: z.number(),
  positions: z.array(PaperPositionSchema),
  orders: z.array(PaperOrderSchema),
  equityHistory: z.array(z.object({ date: z.string(), equity: z.number() })),
  // The entry-exit assistant's latest suggestions, and what became of the
  // earlier ones (handbook 10 §7).
  assistant: z.lazy(() => AssistantSnapshotSchema).optional(),
  signalLog: z.array(z.lazy(() => AssistantItemSchema)).default([]),
  // The latest close of every symbol the account follows (its card's
  // symbols, positions and open orders), whatever the card's template.
  quotes: z.record(z.string(), z.object({ price: z.number(), date: z.string() })).optional(),
  // Linked to an experiment card: its stop risk stays out of the pool's
  // open-risk limit, which is for the ordinary trading cards.
  experiment: z.boolean().optional(),
  // 資金上限 (handbook 10 §7.2): the most this strategy may put in, in its
  // market's money. Its suggested shares and order checks then use its own
  // money (this plus its profit) instead of the whole pool; absent, it
  // sizes on the pool as before.
  budget: z.number().positive().optional(),
  // At most this many positions at once (the D tracks): entries ranked by
  // signal strength take the free places, each an equal share of the money.
  maxPositions: z.number().int().positive().optional(),
  createdAt: z.string(),
})
export type PaperAccount = z.infer<typeof PaperAccountSchema>

export const AssistantKindSchema = z.enum(['enter', 'exit', 'stop_hit', 'raise_stop', 'near_stop', 'hold', 'wait', 'no_data'])
export type AssistantKind = z.infer<typeof AssistantKindSchema>

// followed: ordered as suggested; modified: ordered with other shares or
// stop; skipped: passed over with a reason; missed: never acted on.
export const SignalOutcomeSchema = z.enum(['pending', 'followed', 'modified', 'skipped', 'missed'])
export type SignalOutcome = z.infer<typeof SignalOutcomeSchema>

// The close the next decision needs (handbook 10 §7): above/below a
// price, and the conditions that are not a price.
const LevelSideSchema = z.object({ above: z.number().optional(), below: z.number().optional(), note: z.string().optional() })

export const AssistantItemSchema = z.object({
  symbol: z.string(),
  kind: AssistantKindSchema,
  // The latest close's date.
  date: z.string(),
  close: z.number(),
  side: TradeSideSchema.optional(),
  shares: z.number().optional(),
  stopLoss: z.number().optional(),
  // A raised stop to apply.
  raiseTo: z.number().optional(),
  reading: z.string(),
  basis: z.array(z.string()).default([]),
  outcome: SignalOutcomeSchema.default('pending'),
  note: z.string().optional(),
  // Weekly card, before the decision day: the date that decides.
  decidesOn: z.string().optional(),
  levels: z.object({ entry: LevelSideSchema.optional(), exit: LevelSideSchema.optional() }).optional(),
  // Not held: the stop an entry now would get (close − k × ATR).
  stopEstimate: z.number().optional(),
})
export type AssistantItem = z.infer<typeof AssistantItemSchema>

export const AssistantSnapshotSchema = z.object({
  date: z.string(),
  generatedAt: z.string(),
  items: z.array(AssistantItemSchema),
})
export type AssistantSnapshot = z.infer<typeof AssistantSnapshotSchema>

// A stock or ETF the user is watching, usually added from the screener.
export const WatchItemSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  industry: z.string().default(''),
  priceAtAdd: z.number().nullable(),
  // Which screen (or 手動) put it on the list.
  source: z.string().default(''),
  note: z.string().default(''),
  addedAt: z.string(),
})
export type WatchItem = z.infer<typeof WatchItemSchema>

// A note filed under a part of the system map (architecture.ts node id, or
// "general" for the whole site): an improvement to the tool, tracked to done,
// or an insight or thought kept as written.
export const IdeaNoteKindSchema = z.enum(['improve', 'insight'])
export type IdeaNoteKind = z.infer<typeof IdeaNoteKindSchema>
export const IdeaNoteStatusSchema = z.enum(['idea', 'planned', 'done', 'dropped'])
export type IdeaNoteStatus = z.infer<typeof IdeaNoteStatusSchema>
export const IdeaNotePrioritySchema = z.enum(['high', 'medium', 'low'])
export type IdeaNotePriority = z.infer<typeof IdeaNotePrioritySchema>

export const IdeaNoteSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  // Notes written before kinds existed were all improvements.
  kind: IdeaNoteKindSchema.default('improve'),
  title: z.string(),
  detail: z.string().default(''),
  status: IdeaNoteStatusSchema,
  priority: IdeaNotePrioritySchema.default('medium'),
  // The page it was written on.
  page: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  doneAt: z.string().optional(),
})
export type IdeaNote = z.infer<typeof IdeaNoteSchema>

// A trade plan: written before a trade, it records why to enter, where the
// idea is wrong, how to exit, how much and how to place the order, plus the
// rules it rests on and the advice given (handbook 04 §0).
export const TradePlanStatusSchema = z.enum(['draft', 'open', 'closed', 'cancelled'])
export type TradePlanStatus = z.infer<typeof TradePlanStatusSchema>
export const TradePlanSourceSchema = z.enum(['thesis', 'strategy', 'core', 'manual'])
export type TradePlanSource = z.infer<typeof TradePlanSourceSchema>
export const EntryMethodSchema = z.enum(['value_batches', 'breakout', 'pullback', 'mean_reversion', 'momentum', 'event', 'dca', 'other'])
export type EntryMethod = z.infer<typeof EntryMethodSchema>
export const StopMethodSchema = z.enum(['structure', 'atr', 'percent', 'manual'])
export const TrailingMethodSchema = z.enum(['none', 'chandelier', 'moving_average', 'swing_low'])
export const AdviceLevelSchema = z.enum(['required', 'suggest', 'notice'])

export const PlanAdviceSchema = z.object({
  level: AdviceLevelSchema,
  text: z.string(),
  basis: z.string(),
  // Whether the trader followed it, and why not.
  decision: z.enum(['accepted', 'declined']).optional(),
  reason: z.string().optional(),
})
export type PlanAdvice = z.infer<typeof PlanAdviceSchema>

export const TradePlanSchema = z.object({
  id: z.string(),
  status: TradePlanStatusSchema,
  source: TradePlanSourceSchema,
  thesisId: z.string().optional(),
  strategyId: z.string().optional(),
  ticker: z.string(),
  name: z.string().default(''),
  market: z.enum(['TW', 'US']).default('TW'),
  entryMethod: EntryMethodSchema.default('other'),
  // 1 setup, 2 trigger, 3 confirmation (handbook 04 §0).
  setup: z.string().default(''),
  trigger: z.string().default(''),
  confirmation: z.string().default(''),
  // 4 invalidation: the initial stop.
  stopLoss: z.number().optional(),
  stopMethod: StopMethodSchema.default('manual'),
  // 5 size.
  entryPrice: z.number().optional(),
  // The actual average fill, set when the plan opens; R is measured from it.
  fillPrice: z.number().optional(),
  shares: z.number().optional(),
  // 14-day ATR when the plan was drafted: caps how far a gap up may be chased.
  atr: z.number().optional(),
  // 6 order.
  orderType: z.enum(['limit', 'market', 'stop']).default('limit'),
  orderNote: z.string().default(''),
  // 7 exit plan.
  trailing: TrailingMethodSchema.default('none'),
  trailingParam: z.number().optional(),
  targets: z.array(z.object({ price: z.number(), fraction: z.number() })).default([]),
  timeStopDays: z.number().optional(),
  thesisExit: z.string().default(''),
  // The stop currently in force; it only moves up.
  currentStop: z.number().optional(),
  rules: z.array(z.string()).default([]),
  regimeSnapshot: z.string().optional(),
  // The regime's size multiplier when the plan was drafted (stage 2).
  regimeMultiplier: z.number().optional(),
  // Planned batches and add-ons, each filled in turn (handbook 08 §2.3).
  batches: z
    .array(
      z.object({
        kind: z.enum(['batch', 'add']),
        price: z.number(),
        shares: z.number(),
        addedAt: z.string(),
        filledAt: z.string().optional(),
        fillPrice: z.number().optional(),
        fillShares: z.number().optional(),
      }),
    )
    .default([]),
  advice: z.array(PlanAdviceSchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
  openedAt: z.string().optional(),
  closedAt: z.string().optional(),
})
export type TradePlan = z.infer<typeof TradePlanSchema>

// A signed version of a rule set (the investment policy now, the regime
// parameter table later): what it was, when, and why it changed.
export const RuleVersionSchema = z.object({
  id: z.string(),
  kind: z.enum(['policy', 'regime_params', 'dip_ladder']),
  at: z.string(),
  reason: z.string(),
  snapshot: z.record(z.string(), z.unknown()),
})
export type RuleVersion = z.infer<typeof RuleVersionSchema>

// Market regimes (handbook 05 §7, 04 §0.1) and the signed table of what each one allows
// (handbook 04 §0.1). Parameters can only make trading more conservative.
export const RegimeKeySchema = z.enum(['bull', 'overheated', 'correction', 'bear', 'crash', 'rebound', 'range'])
export type RegimeKey = z.infer<typeof RegimeKeySchema>
export const AddOnRuleSchema = z.enum(['allowed', 'scheduled', 'none'])
export type AddOnRule = z.infer<typeof AddOnRuleSchema>

export const RegimeParamRowSchema = z.object({
  regime: RegimeKeySchema,
  allowedEntries: z.array(EntryMethodSchema),
  sizeMultiplier: z.number().min(0).max(1),
  stopAtr: z.number().min(0.5).max(4),
  addOn: AddOnRuleSchema,
  takeProfit: z.string(),
  core: z.string(),
})
export type RegimeParamRow = z.infer<typeof RegimeParamRowSchema>

export const RegimeParamsSchema = z.object({
  rows: z.array(RegimeParamRowSchema),
  signedAt: z.string().nullable(),
  updatedAt: z.string(),
})
export type RegimeParams = z.infer<typeof RegimeParamsSchema>

const ALL_ENTRIES: EntryMethod[] = ['value_batches', 'breakout', 'pullback', 'mean_reversion', 'momentum', 'event', 'dca', 'other']

// The example values of 01 §C6, until the trader signs their own.
export function createDefaultRegimeParams(): RegimeParams {
  const row = (regime: RegimeKey, allowedEntries: EntryMethod[], sizeMultiplier: number, stopAtr: number, addOn: AddOnRule, takeProfit: string, core: string): RegimeParamRow => ({
    regime,
    allowedEntries,
    sizeMultiplier,
    stopAtr,
    addOn,
    takeProfit,
    core,
  })
  return {
    rows: [
      row('bull', ALL_ENTRIES, 1, 2.5, 'allowed', '移動停損為主，讓獲利奔跑', '照定期定額'),
      row('overheated', ['breakout', 'pullback', 'dca'], 0.75, 2, 'none', '到 2R 先出一半', '觸及再平衡區間就賣出超標部分'),
      row('correction', ['value_batches', 'mean_reversion', 'dca'], 0.5, 2.5, 'scheduled', '估值出場', '照常；可依逢低階梯投入'),
      row('bear', ['value_batches', 'dca'], 0.25, 2.5, 'none', '估值出場', '依再平衡規則買進股票'),
      row('crash', [], 0, 2.5, 'none', '優先確認保證金與生活費緩衝', '不動'),
      row('rebound', ['breakout', 'value_batches', 'dca'], 0.5, 2.5, 'allowed', '移動停損', '照常'),
      row('range', ['pullback', 'mean_reversion', 'dca'], 0.75, 2.5, 'none', '區間上緣先出', '照常'),
    ],
    signedAt: null,
    updatedAt: new Date(0).toISOString(),
  }
}

// Reserve cash to put in when the TAIEX falls from its high (handbook
// 08 §2.4). A step counts as done only after the last new high.
export const DipLadderSchema = z.object({
  steps: z.array(
    z.object({
      drawdownPercent: z.number().max(0),
      amountTwd: z.number().min(0),
      executedAt: z.string().nullable(),
    }),
  ),
  signedAt: z.string().nullable(),
  updatedAt: z.string(),
})
export type DipLadder = z.infer<typeof DipLadderSchema>

// A review written after a losing streak paused new trading positions; the
// streak counts again from its date (handbook 04 §8).
export const PauseReviewSchema = z.object({
  id: z.string(),
  date: z.string(),
  streak: z.number(),
  checks: z.object({
    followedStops: z.boolean(),
    regimeChanged: z.boolean(),
    strategyStillValid: z.boolean(),
    sizeTooLarge: z.boolean(),
  }),
  notes: z.string(),
})
export type PauseReview = z.infer<typeof PauseReviewSchema>

// A non-trade decision written before it plays out (handbook 04 §5):
// the call, why, how sure, and a pre-mortem; filled in after the review date.
export const DecisionKindSchema = z.enum(['tilt', 'regime_params', 'policy', 'other'])
export type DecisionKind = z.infer<typeof DecisionKindSchema>
export const DecisionSchema = z.object({
  id: z.string(),
  date: z.string(),
  kind: DecisionKindSchema,
  title: z.string(),
  judgment: z.string(),
  reasons: z.string(),
  confidence: z.number().min(0).max(100),
  premortem: z.string(),
  reviewDate: z.string(),
  outcome: z.string().optional(),
  quality: z.number().int().min(1).max(5).optional(),
  lesson: z.string().optional(),
  reviewedAt: z.string().optional(),
})
export type Decision = z.infer<typeof DecisionSchema>

// Two to four scenarios with probabilities that sum to 100, scored once
// the horizon passes (handbook 05 §8.1–8.2). Shocks are % moves.
export const ScenarioSchema = z.object({
  name: z.string(),
  probability: z.number().min(0).max(100),
  trigger: z.string(),
  signals: z.string(),
  shock: z.object({ tw: z.number(), us: z.number(), bond: z.number(), fx: z.number() }),
  actions: z.string(),
})
export type Scenario = z.infer<typeof ScenarioSchema>
export const ScenarioSetSchema = z.object({
  id: z.string(),
  date: z.string(),
  question: z.string(),
  horizon: z.string(),
  premortem: z.string(),
  scenarios: z.array(ScenarioSchema).min(2).max(4),
  // Index of the scenario that happened, set at resolution.
  outcome: z.number().int().optional(),
  resolvedAt: z.string().optional(),
})
export type ScenarioSet = z.infer<typeof ScenarioSetSchema>

export function createDefaultDipLadder(): DipLadder {
  return {
    steps: [-10, -20, -30, -40].map((drawdownPercent) => ({ drawdownPercent, amountTwd: 0, executedAt: null })),
    signedAt: null,
    updatedAt: new Date(0).toISOString(),
  }
}

export const AppDataSchema = z.object({
  schemaVersion: z.number(),
  profile: UserProfileSchema,
  assumptions: FireAssumptionsSchema,
  guardrails: AdviceGuardrailsSchema,
  checkIns: z.array(NetWorthCheckInSchema),
  marketCheckIns: z.array(MarketCheckInSchema),
  marketPriceHistory: MarketPriceHistorySchema,
  monthlyRecords: z.array(MonthlyRecordSchema).default([]),
  investmentPolicy: InvestmentPolicySchema.default(createDefaultInvestmentPolicy),
  macroCheckIns: z.array(MacroCheckInSchema).default([]),
  stockTheses: z.array(StockThesisSchema).default([]),
  holdings: z.array(HoldingSchema).default([]),
  portfolioMeta: PortfolioMetaSchema.default({ fxUsdTwd: 32, peakValueTwd: 0, peakDate: null }),
  trades: z.array(TradeSchema).default([]),
  performanceReviews: z.array(PerformanceReviewSchema).default([]),
  foundation: FoundationSchema.default({ emergencyFundAmount: 0, emergencyFundTargetMonths: 6, livingBufferMonths: 24 }),
  marketSnapshot: MarketSnapshotSchema.default({ fetchedOn: null, valuations: {} }),
  researchReports: z.array(ResearchReportSchema).default([]),
  portfolioSnapshots: z.array(PortfolioSnapshotSchema).default([]),
  fubonOutlooks: z.array(FubonOutlookSchema).default([]),
  tradingStrategies: z.array(TradingStrategySchema).default([]),
  backtestRuns: z.array(BacktestRunSchema).default([]),
  strategyComparisons: z.array(StrategyComparisonSchema).default([]),
  // Before the template library: the user's own comparison set. Read once
  // to build the library; no longer written.
  compareSet: z.array(CompareEntrySchema).optional(),
  // The template library; absent = the built-in one (lib/backtest/library.ts).
  strategyLibrary: z.array(LibraryTemplateSchema).optional(),
  // Absent = decide weekly strategies on Friday.
  tradingPrefs: z.object({ weeklyDecisionDay: DecisionDaySchema }).optional(),
  // The last daily automatic research run imported (its date).
  dailyResearchImported: z.string().optional(),
  // The latest retry of failed backtests imported (ISO time).
  dailyResearchRetryImported: z.string().optional(),
  // When 更新收盤價並產生建議 last ran (by hand or automatically), ISO time.
  paperRoutineRanAt: z.string().optional(),
  // The newest Taiwan close that run got: older than the day's means
  // FinMind was not out yet, and the run tries again.
  paperRoutineCloseDate: z.string().optional(),
  paperAccounts: z.array(PaperAccountSchema).default([]),
  paperFunds: PaperFundsSchema.default({}),
  watchlist: z.array(WatchItemSchema).default([]),
  ideaNotes: z.array(IdeaNoteSchema).default([]),
  tradePlans: z.array(TradePlanSchema).default([]),
  ruleVersions: z.array(RuleVersionSchema).default([]),
  regimeParams: RegimeParamsSchema.default(createDefaultRegimeParams),
  dipLadder: DipLadderSchema.default(createDefaultDipLadder),
  pauseReviews: z.array(PauseReviewSchema).default([]),
  decisions: z.array(DecisionSchema).default([]),
  scenarioSets: z.array(ScenarioSetSchema).default([]),
}).transform(poolPaperCash)
export type AppData = z.infer<typeof AppDataSchema>

// Paper accounts with money of their own (before the shared pool): each
// market's initial cash goes into its fund, and every account keeps only
// what it moved, so the pool's cash, equity and the strategies' profits are
// what they were. Data already pooled is returned as is.
export function poolPaperCash<T extends { paperAccounts: PaperAccount[]; paperFunds: PaperFunds }>(data: T): T {
  if (!data.paperAccounts.some((a) => a.initialCash !== 0)) return data
  const funds: PaperFunds = { ...data.paperFunds }
  const paperAccounts = data.paperAccounts.map((a) => {
    if (a.initialCash === 0) return a
    funds[a.market] = { capital: (funds[a.market]?.capital ?? 0) + a.initialCash }
    return {
      ...a,
      cash: a.cash - a.initialCash,
      initialCash: 0,
      equityHistory: a.equityHistory.map((p) => ({ ...p, equity: p.equity - a.initialCash })),
    }
  })
  return { ...data, paperAccounts, paperFunds: funds }
}

export function createDefaultAppData(): AppData {
  const now = new Date().toISOString()
  return {
    schemaVersion: SCHEMA_VERSION,
    profile: {
      currentAge: 30,
      currency: 'TWD',
      updatedAt: now,
    },
    assumptions: {
      currentNetWorth: 0,
      monthlyIncome: 0,
      savingsMode: 'rate',
      savingsRatePercent: 20,
      monthlyExpenses: 0,
      expectedAnnualReturnPercent: 6,
      expectedInflationPercent: 2,
      safeWithdrawalRatePercent: 4,
      updatedAt: now,
    },
    guardrails: {
      rebalancingBandPercent: 5,
      maxTiltPercent: 10,
      minEquityFloorPercent: 30,
      reviewCadenceMonths: 3,
    },
    checkIns: [],
    marketCheckIns: [],
    marketPriceHistory: {
      taiex: [],
      tw0050: [],
      lastFetchedDate: null,
    },
    monthlyRecords: [],
    investmentPolicy: createDefaultInvestmentPolicy(),
    macroCheckIns: [],
    stockTheses: [],
    holdings: [],
    portfolioMeta: { fxUsdTwd: 32, peakValueTwd: 0, peakDate: null },
    trades: [],
    performanceReviews: [],
    foundation: { emergencyFundAmount: 0, emergencyFundTargetMonths: 6, livingBufferMonths: 24 },
    marketSnapshot: { fetchedOn: null, valuations: {} },
    researchReports: [],
    portfolioSnapshots: [],
    fubonOutlooks: [],
    tradingStrategies: [],
    backtestRuns: [],
    strategyComparisons: [],
    paperAccounts: [],
    paperFunds: {},
    watchlist: [],
    ideaNotes: [],
    tradePlans: [],
    ruleVersions: [],
    regimeParams: createDefaultRegimeParams(),
    dipLadder: createDefaultDipLadder(),
    pauseReviews: [],
    decisions: [],
    scenarioSets: [],
  }
}
