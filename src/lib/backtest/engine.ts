import type { Bar } from '../market/priceHistory'
import type { BacktestStats, Cadence, StrategyTemplate } from '../storage/schema'
import { atr, priorHigh, priorLow, rsi, rsiPrice, rsiState, sma } from './indicators'
import { parseSymbol, resolveParams, STRATEGY_TEMPLATES } from './templates'
import { isMonthEndTradingDay, lastTradingDayOfMonth } from '../market/tradingCalendar'
import { cadenceOf, DEFAULT_DECISION_DAY, decisionDateOf, isWeeklyTemplate, WEEKDAY_LABELS, weeklyBars, type WeeklySeries } from './weekly'

// ---------------------------------------------------------------------------
// Inputs and outputs
// ---------------------------------------------------------------------------

// Per-symbol trading costs (fee rate and minimum fee on both sides, plus
// a transaction tax on sells).
export interface BacktestCosts {
  feeRate: (symbol: string) => number
  minFee: (symbol: string) => number
  taxRate: (symbol: string) => number
}

// Taiwan: 0.1425% commission times the broker discount (NT$20 minimum),
// securities transaction tax 0.3% for stocks and 0.1% for ETFs (codes
// starting with "00"). US: commission as entered, no transaction tax.
export function marketCosts(twFeeDiscount = 1, usFeePercent = 0): BacktestCosts {
  const isUs = (symbol: string) => parseSymbol(symbol).market === 'US'
  return {
    feeRate: (symbol) => (isUs(symbol) ? usFeePercent / 100 : 0.001425 * twFeeDiscount),
    minFee: (symbol) => (isUs(symbol) ? 0 : 20),
    taxRate: (symbol) => {
      const { market, code } = parseSymbol(symbol)
      if (market === 'US') return 0
      return code.startsWith('00') ? 0.001 : 0.003
    },
  }
}

export type SizingMode = 'equal' | 'risk'

export interface BacktestInput {
  template: StrategyTemplate
  params: Record<string, number>
  // Adjusted daily bars per symbol; bars before `start` warm up indicators.
  data: Record<string, Bar[]>
  start: string
  end: string
  initialCapital: number
  costs: BacktestCosts
  sizing: { mode: SizingMode; riskPercent: number }
  // Daily foreign net buying (shares) per symbol, for the chip template.
  chips?: Record<string, ChipSeries>
  // Weekly: entries and exits only at the decision day's close (weekly.ts).
  cadence?: Cadence
  decisionDay?: number
  // Other data per symbol: investment trust flows, margin and short
  // balances, monthly revenue, quarterly EPS (templates' `needs`, filters).
  extra?: Record<string, ExtraSeries>
  // Validation only (handbook 附錄 I): at most `slots` names, each bought
  // with 1/slots of equity; new entries only while `eligible` (the
  // point-in-time list); when signals outnumber free slots, the lower
  // `priority` goes first.
  slots?: number
  eligible?: (symbol: string, date: string) => boolean
  priority?: (symbol: string, date: string) => number
  // Validation only (附錄 L L4): while the reference closes below its
  // `days` average, every position is sold and none is opened; when it
  // closes back above, the template's rules apply again at once.
  marketFilter?: { bars: Bar[]; days: number }
}

// When a live check decides (paper trading): the cadence, and today, to
// tell whether this week's decision day has passed.
export interface DecisionTiming {
  cadence?: Cadence
  decisionDay?: number
  today?: string
}

// date → foreign net shares bought that day.
export type ChipSeries = Record<string, number>

// A month's revenue and the first date it may be used: after the 10th of
// the month it is announced in (handbook 附錄 F §3).
export interface MonthlyRevenue {
  // YYYY-MM, the month the revenue is for.
  month: string
  revenue: number
  availableOn: string
}

// A quarter's EPS (that quarter alone) and the first date it may be used:
// the day after the statement deadline.
export interface QuarterEps {
  // The quarter's last day, YYYY-MM-DD.
  quarter: string
  eps: number
  availableOn: string
}

// Data beyond prices for one symbol. Balances are in lots or shares, as
// long as each series uses one unit throughout.
export interface ExtraSeries {
  // date → investment trust net shares bought.
  trust?: ChipSeries
  // date → margin purchase balance.
  margin?: ChipSeries
  // date → short sale balance plus securities-borrowing short balance.
  short?: ChipSeries
  revenue?: MonthlyRevenue[]
  eps?: QuarterEps[]
}

export type ExitReason = 'signal' | 'stop' | 'rotation' | 'end'

export interface ClosedTrade {
  symbol: string
  entryDate: string
  entryPrice: number
  exitDate: string
  exitPrice: number
  shares: number
  pnl: number
  returnPct: number
  // Profit in units of the initial risk (entry − stop), when a stop was set.
  rMultiple: number | null
  exitReason: ExitReason
}

export interface BacktestResult {
  dates: string[]
  equity: number[]
  // External cash added on each date (DCA contributions).
  flows: number[]
  // Time-weighted return index (starts at 1); flows do not count as returns.
  index: number[]
  invested: boolean[]
  trades: ClosedTrade[]
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

interface Position {
  shares: number
  entryPrice: number
  entryDate: string
  entryBar: number
  stop: number | null
  // Total cost including the buy fee, for P&L.
  cost: number
}

interface SymbolData {
  bars: Bar[]
  at: Map<string, number>
  closes: number[]
  atr: number[]
  ind: Record<string, number[]>
  // Weekly cadence: the weeks, and the weekly templates' indicators (one
  // value per week).
  wk?: WeeklySeries
  // Weekly cadence: the previous decision bar before each bar (−1 if none),
  // so a cross is "since last week's decision", not "since yesterday".
  prevDecision?: number[]
}

type Pending = { side: 'buy' | 'sell'; reason: ExitReason; atrAtSignal?: number }

// Rolling N-day sum of foreign net buying on each bar; NaN until N days of
// chip data exist (bars without data count as missing, not zero).
function rollingFlow(bars: Bar[], chips: ChipSeries | undefined, days: number): number[] {
  const out = new Array<number>(bars.length).fill(NaN)
  if (!chips) return out
  let sum = 0
  let count = 0
  const window: (number | undefined)[] = []
  for (let i = 0; i < bars.length; i++) {
    const v = chips[bars[i].date]
    window.push(v)
    if (v !== undefined) {
      sum += v
      count += 1
    }
    if (window.length > days) {
      const old = window.shift()
      if (old !== undefined) {
        sum -= old
        count -= 1
      }
    }
    if (window.length === days && count === days) out[i] = sum
  }
  return out
}

// Standard deviation of daily returns over the last `days` returns, in
// percent per day; NaN before then.
function rollingVol(closes: number[], days: number): number[] {
  const out = new Array<number>(closes.length).fill(NaN)
  const ret = (k: number) => closes[k] / closes[k - 1] - 1
  // Running sums over the window of returns ending at i.
  let sum = 0
  let sq = 0
  for (let i = 1; i < closes.length; i++) {
    const r = ret(i)
    sum += r
    sq += r * r
    if (i > days) {
      const old = ret(i - days)
      sum -= old
      sq -= old * old
    }
    if (i >= days) out[i] = Math.sqrt(Math.max(0, (sq - (sum * sum) / days) / (days - 1))) * 100
  }
  return out
}

// How much a balance rose over `days` sessions, in percent; NaN when
// either day has no data or the base is zero.
function riseOver(bars: Bar[], series: ChipSeries | undefined, days: number): number[] {
  return bars.map((b, i) => {
    if (!series || i < days) return NaN
    const now = series[b.date]
    const before = series[bars[i - days].date]
    return now !== undefined && before !== undefined && before > 0 ? (now / before - 1) * 100 : NaN
  })
}

const monthIndex = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1
const quarterIndex = (q: string) => Number(q.slice(0, 4)) * 4 + Math.floor((Number(q.slice(5, 7)) - 1) / 3)

// On each bar, from the newest revenue month usable then: the average
// year-on-year growth of the last 3 months, how far it is above the 12
// months before them (percentage points), and whether a new month became
// usable on this bar. Needs 27 months of revenue (15 months of growth).
function revenueIndicators(bars: Bar[], rows: MonthlyRevenue[] | undefined) {
  const n = bars.length
  const out = { yoy3: new Array<number>(n).fill(NaN), surprise: new Array<number>(n).fill(NaN), event: new Array<number>(n).fill(0), month: new Array<number>(n).fill(NaN) }
  if (!rows?.length) return out
  const byMonth = new Map(rows.filter((r) => r.revenue > 0).map((r) => [monthIndex(r.month), r.revenue]))
  const yoy = (m: number) => {
    const now = byMonth.get(m)
    const before = byMonth.get(m - 12)
    return now !== undefined && before ? (now / before - 1) * 100 : NaN
  }
  const avg = (ms: number[]) => ms.map(yoy).reduce((a, b) => a + b, 0) / ms.length
  const sorted = [...rows].sort((a, b) => a.availableOn.localeCompare(b.availableOn) || a.month.localeCompare(b.month))
  let k = -1
  let latest = -Infinity
  for (let i = 0; i < n; i++) {
    const before = latest
    while (k + 1 < sorted.length && sorted[k + 1].availableOn <= bars[i].date) latest = Math.max(latest, monthIndex(sorted[++k].month))
    if (latest === -Infinity) continue
    out.month[i] = latest
    out.event[i] = i > 0 && latest !== before ? 1 : 0
    const recent = avg([latest, latest - 1, latest - 2])
    out.yoy3[i] = recent
    out.surprise[i] = recent - avg(Array.from({ length: 12 }, (_, j) => latest - 3 - j))
  }
  return out
}

// On each bar, from the newest quarter usable then: its EPS, the
// standardized surprise ((EPS − same quarter last year) ÷ the standard
// deviation of the 8 such differences before it), and whether a new
// quarter became usable on this bar.
function epsIndicators(bars: Bar[], rows: QuarterEps[] | undefined) {
  const n = bars.length
  const out = { sue: new Array<number>(n).fill(NaN), eps: new Array<number>(n).fill(NaN), event: new Array<number>(n).fill(0), quarter: new Array<number>(n).fill(NaN) }
  if (!rows?.length) return out
  const byQuarter = new Map(rows.map((r) => [quarterIndex(r.quarter), r.eps]))
  const diff = (q: number) => {
    const now = byQuarter.get(q)
    const before = byQuarter.get(q - 4)
    return now !== undefined && before !== undefined ? now - before : NaN
  }
  const sorted = [...rows].sort((a, b) => a.availableOn.localeCompare(b.availableOn) || a.quarter.localeCompare(b.quarter))
  let k = -1
  let latest = -Infinity
  for (let i = 0; i < n; i++) {
    const before = latest
    while (k + 1 < sorted.length && sorted[k + 1].availableOn <= bars[i].date) latest = Math.max(latest, quarterIndex(sorted[++k].quarter))
    if (latest === -Infinity) continue
    out.quarter[i] = latest
    out.event[i] = i > 0 && latest !== before ? 1 : 0
    out.eps[i] = byQuarter.get(latest) ?? NaN
    const past = Array.from({ length: 8 }, (_, j) => diff(latest - 1 - j))
    const mean = past.reduce((a, b) => a + b, 0) / past.length
    const sd = Math.sqrt(past.reduce((a, x) => a + (x - mean) ** 2, 0) / (past.length - 1))
    out.sue[i] = sd > 0 ? diff(latest) / sd : NaN
  }
  return out
}

// Monthly templates decide on each month's last trading day. In a
// backtest the next bar settles it; a live reading's latest bar asks the
// trading calendar.
function monthEnds(bars: Bar[], today?: string): number[] {
  return bars.map((b, i) => {
    if (i < bars.length - 1) return bars[i + 1].date.slice(0, 7) !== b.date.slice(0, 7) ? 1 : 0
    return today && isMonthEndTradingDay(b.date) ? 1 : 0
  })
}

// Why an entry filter stops a new position now, or null.
export function filterBlock(params: Record<string, number>, ind: Record<string, number[]>, i: number): string | null {
  const m = ind.marginRise?.[i]
  const s = ind.shortRise?.[i]
  if (params.marginRiseMax > 0 && m !== undefined && m > params.marginRiseMax) return `融資 20 日增加 ${m.toFixed(0)}%，超過濾網上限 ${params.marginRiseMax}%`
  if (params.shortRiseMax > 0 && s !== undefined && s > params.shortRiseMax) return `融券＋借券賣出 20 日增加 ${s.toFixed(0)}%，超過濾網上限 ${params.shortRiseMax}%`
  return null
}

function prepare(template: StrategyTemplate, params: Record<string, number>, bars: Bar[], chips?: ChipSeries, timing?: DecisionTiming, extra?: ExtraSeries): SymbolData {
  const closes = bars.map((b) => b.close)
  const ind: Record<string, number[]> = {}
  const wk = cadenceOf(template, timing?.cadence) === 'weekly' ? weeklyBars(bars, timing?.decisionDay ?? DEFAULT_DECISION_DAY, timing?.today) : undefined
  const wCloses = wk ? wk.bars.map((b) => b.close) : []
  if (template === 'weekly_ma' && wk) {
    ind.fast = sma(wCloses, params.fastWeeks)
    ind.slow = sma(wCloses, params.slowWeeks)
  } else if (template === 'weekly_breakout' && wk) {
    ind.high = priorHigh(wk.bars, params.entryWeeks)
    ind.low = priorLow(wk.bars, params.exitWeeks)
  } else if (template === 'weekly_pullback' && wk) {
    ind.trend = sma(wCloses, params.trendWeeks)
    ind.rsi = rsi(wCloses, params.rsiWeeks)
  } else if (template === 'ma_cross') {
    ind.fast = sma(closes, params.fast)
    ind.slow = sma(closes, params.slow)
  } else if (template === 'donchian') {
    ind.high = priorHigh(bars, params.entryDays)
    ind.low = priorLow(bars, params.exitDays)
  } else if (template === 'rsi_reversion') {
    ind.rsi = rsi(closes, params.rsiDays)
    ind.trend = sma(closes, params.trendDays)
  } else if (template === 'chip_flow') {
    ind.flow = rollingFlow(bars, chips, params.flowDays)
    if (params.trendDays > 0) ind.trend = sma(closes, params.trendDays)
  } else if (template === 'trust_flow') {
    ind.flow = rollingFlow(bars, extra?.trust, params.flowDays)
  } else if (template === 'monthly_trend') {
    ind.trend = sma(closes, params.months * TRADING_DAYS_PER_MONTH)
  } else if (template === 'low_vol_rotation' || template === 'risk_parity') {
    ind.vol = rollingVol(closes, params.volDays)
  } else if (template === 'revenue_drift') {
    const r = revenueIndicators(bars, extra?.revenue)
    Object.assign(ind, { yoy3: r.yoy3, surprise: r.surprise, event: r.event, month: r.month })
  } else if (template === 'earnings_drift') {
    const e = epsIndicators(bars, extra?.eps)
    Object.assign(ind, { sue: e.sue, eps: e.eps, event: e.event, quarter: e.quarter })
  } else if (template === 'dual_surprise') {
    const r = revenueIndicators(bars, extra?.revenue)
    const e = epsIndicators(bars, extra?.eps)
    Object.assign(ind, { yoy3: r.yoy3, surprise: r.surprise, month: r.month, sue: e.sue, eps: e.eps, quarter: e.quarter })
  }
  if (STRATEGY_TEMPLATES[template].monthly) ind.monthEnd = monthEnds(bars, timing?.today)
  if (params.marginRiseMax > 0) ind.marginRise = riseOver(bars, extra?.margin, 20)
  if (params.shortRiseMax > 0) ind.shortRise = riseOver(bars, extra?.short, 20)
  let prevDecision: number[] | undefined
  if (wk) {
    prevDecision = []
    let last = -1
    for (let i = 0; i < bars.length; i++) {
      prevDecision.push(last)
      if (wk.decision[i]) last = i
    }
  }
  return { bars, at: new Map(bars.map((b, i) => [b.date, i])), closes, atr: atr(bars), ind, wk, prevDecision }
}

// The weekly templates' rules at the close of week j.
function weeklySignal(template: StrategyTemplate, params: Record<string, number>, d: SymbolData, i: number, pos: Position | undefined): Pending | null {
  const { ind, wk } = d
  if (!wk) return null
  const j = wk.weekOf[i]
  const c = wk.bars[j].close
  if (template === 'weekly_ma') {
    const [f, s, f0, s0] = [ind.fast[j], ind.slow[j], ind.fast[j - 1], ind.slow[j - 1]]
    if ([f, s, f0, s0].some((v) => v === undefined || Number.isNaN(v))) return null
    if (!pos && f > s && f0 <= s0) return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    if (pos && f < s) return { side: 'sell', reason: 'signal' }
  } else if (template === 'weekly_breakout') {
    if (!pos && c > ind.high[j]) return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    if (pos && c < ind.low[j]) return { side: 'sell', reason: 'signal' }
  } else if (template === 'weekly_pullback') {
    const [r, t, t0] = [ind.rsi[j], ind.trend[j], ind.trend[j - 1]]
    if ([r, t, t0].some((v) => v === undefined || Number.isNaN(v))) return null
    if (!pos && c > t && t > t0 && r < params.entryBelow) return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    if (pos && (r > params.exitAbove || weeksHeld(d, i, pos) >= params.maxHoldWeeks)) return { side: 'sell', reason: 'signal' }
  }
  return null
}

// Weeks a position has been held, counting the week it was bought in.
function weeksHeld(d: SymbolData, i: number, pos: Position): number {
  return d.wk ? d.wk.weekOf[i] - d.wk.weekOf[Math.min(pos.entryBar, i)] + 1 : 0
}

// Entry/exit rules evaluated at the close of bar i.
// The template's order, then the entry filters (a new position only).
function signal(
  template: StrategyTemplate,
  params: Record<string, number>,
  d: SymbolData,
  i: number,
  pos: Position | undefined,
  // Live readings ask what the rules say now, decision day or not.
  anyDay = false,
  filters = true,
): Pending | null {
  const order = templateSignal(template, params, d, i, pos, anyDay)
  if (filters && order?.side === 'buy' && filterBlock(params, d.ind, i)) return null
  return order
}

function templateSignal(template: StrategyTemplate, params: Record<string, number>, d: SymbolData, i: number, pos: Position | undefined, anyDay: boolean): Pending | null {
  const { ind, closes } = d
  if (d.wk && !anyDay && !d.wk.decision[i]) return null
  if (isWeeklyTemplate(template)) return weeklySignal(template, params, d, i, pos)
  if (template === 'ma_cross') {
    const before = d.prevDecision ? d.prevDecision[i] : i - 1
    const [f, s, f0, s0] = [ind.fast[i], ind.slow[i], ind.fast[before], ind.slow[before]]
    if (before < 0) return null
    if ([f, s, f0, s0].some(Number.isNaN)) return null
    // holdAbove: above is enough, no cross needed (a trend filter).
    if (!pos && f > s && (f0 <= s0 || params.holdAbove > 0)) return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    if (pos && f < s) return { side: 'sell', reason: 'signal' }
  } else if (template === 'donchian') {
    if (!pos && closes[i] > ind.high[i]) return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    if (pos && closes[i] < ind.low[i]) return { side: 'sell', reason: 'signal' }
  } else if (template === 'rsi_reversion') {
    const r = ind.rsi[i]
    if (Number.isNaN(r) || Number.isNaN(ind.trend[i])) return null
    if (!pos && closes[i] > ind.trend[i] && r < params.entryBelow) {
      return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    }
    if (pos && (r > params.exitAbove || i - pos.entryBar >= params.maxHoldDays)) return { side: 'sell', reason: 'signal' }
  } else if (template === 'chip_flow') {
    const flow = ind.flow[i]
    if (Number.isNaN(flow)) return null
    const trendOk = !ind.trend || (!Number.isNaN(ind.trend[i]) && closes[i] > ind.trend[i])
    const hold = flow > 0 && trendOk
    if (!pos && hold) return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    if (pos && !hold) return { side: 'sell', reason: 'signal' }
  } else if (template === 'trust_flow') {
    const flow = ind.flow[i]
    if (Number.isNaN(flow)) return null
    if (!pos && flow > 0) return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    if (pos && flow <= 0) return { side: 'sell', reason: 'signal' }
  } else if (template === 'monthly_trend') {
    if (!anyDay && !ind.monthEnd[i]) return null
    const t = ind.trend[i]
    if (Number.isNaN(t)) return null
    const hold = closes[i] > t
    if (!pos && hold) return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    if (pos && !hold) return { side: 'sell', reason: 'signal' }
  } else if (template === 'revenue_drift' || template === 'earnings_drift') {
    // Decided when new data becomes usable; held until the next.
    if (!anyDay && !ind.event[i]) return null
    const hold =
      template === 'revenue_drift' ? ind.yoy3[i] > 0 && ind.surprise[i] >= params.surprisePct : ind.eps[i] > 0 && ind.sue[i] >= params.sueMin
    const known = template === 'revenue_drift' ? !Number.isNaN(ind.surprise[i]) : !Number.isNaN(ind.sue[i])
    if (!known) return null
    if (!pos && hold) return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    if (pos && !hold) return { side: 'sell', reason: 'signal' }
  } else if (template === 'dual_surprise') {
    // Both conditions on the latest data, every day (附錄 L L3).
    if (Number.isNaN(ind.surprise[i]) || Number.isNaN(ind.sue[i])) return null
    const hold = dualHolds(params, ind, i)
    if (!pos && hold) return { side: 'buy', reason: 'signal', atrAtSignal: d.atr[i] }
    if (pos && !hold) return { side: 'sell', reason: 'signal' }
  }
  return null
}

const dualHolds = (params: Record<string, number>, ind: Record<string, number[]>, i: number) =>
  ind.yoy3[i] > 0 && ind.surprise[i] >= params.surprisePct && ind.eps[i] > 0 && ind.sue[i] >= params.sueMin

// Validation only (附錄 L L4): whether the market reference (0050) closed
// above its N-day average on each date, carried to dates it has no bar.
function marketStates(filter: NonNullable<BacktestInput['marketFilter']>): Map<string, number> {
  const closes = filter.bars.map((b) => b.close)
  const avg = sma(closes, filter.days)
  return new Map(filter.bars.map((b, k) => [b.date, Number.isNaN(avg[k]) ? NaN : closes[k] > avg[k] ? 1 : 0]))
}

function marketOkOn(filter: NonNullable<BacktestInput['marketFilter']>, bars: Bar[]): number[] {
  const byDate = marketStates(filter)
  let last = NaN
  return bars.map((b) => {
    if (byDate.has(b.date)) last = byDate.get(b.date)!
    return last
  })
}

function monthOf(date: string): string {
  return date.slice(0, 7)
}

export function runBacktest(input: BacktestInput): BacktestResult {
  const { template, costs } = input
  const params = resolveParams(template, input.params)
  const symbols = Object.keys(input.data).filter((s) => input.data[s].length > 0)
  const timing: DecisionTiming = { cadence: input.cadence, decisionDay: input.decisionDay }
  const data = Object.fromEntries(symbols.map((s) => [s, prepare(template, params, input.data[s], input.chips?.[s], timing, input.extra?.[s])]))
  if (input.marketFilter) for (const s of symbols) data[s].ind.marketOk = marketOkOn(input.marketFilter, data[s].bars)
  const marketOn = input.marketFilter ? marketStates(input.marketFilter) : null
  const weekly = cadenceOf(template, input.cadence) === 'weekly'
  const day = input.decisionDay ?? DEFAULT_DECISION_DAY
  // Rotations rebalance at the end of each month, or of each week.
  const periodOf = (date: string) => (weekly ? decisionDateOf(date, day) : monthOf(date))
  const dates = [...new Set(symbols.flatMap((s) => input.data[s].map((b) => b.date)))]
    .filter((d) => d >= input.start && d <= input.end)
    .sort()

  const result: BacktestResult = { dates, equity: [], flows: [], index: [], invested: [], trades: [] }
  if (dates.length === 0 || symbols.length === 0) return result

  const isDca = template === 'dca'
  let cash = isDca ? 0 : input.initialCapital
  const positions = new Map<string, Position>()
  const lastClose = new Map<string, number>()
  let pending = new Map<string, Pending>()
  let rotationTarget: string[] | null = null
  // Risk parity: tomorrow's target weights.
  let weightTarget: Map<string, number> | null = null
  const atrStop = params.atrStop ?? 0

  const fee = (symbol: string, value: number) =>
    value > 0 ? Math.max(costs.minFee(symbol), value * costs.feeRate(symbol)) : 0
  const sellCosts = (symbol: string, value: number) => fee(symbol, value) + value * costs.taxRate(symbol)

  const equityNow = () => {
    let total = cash
    for (const [s, p] of positions) total += p.shares * (lastClose.get(s) ?? p.entryPrice)
    return total
  }

  const buy = (symbol: string, price: number, budget: number, date: string, bar: number, atrValue?: number) => {
    let shares = Math.floor(budget / (price * (1 + costs.feeRate(symbol))))
    let stop: number | null = null
    if (atrStop > 0 && atrValue && atrValue > 0) {
      stop = price - atrStop * atrValue
      if (input.sizing.mode === 'risk') {
        const riskShares = Math.floor((equityNow() * input.sizing.riskPercent) / 100 / (atrStop * atrValue))
        shares = Math.min(shares, riskShares)
      }
    }
    while (shares > 0 && shares * price + fee(symbol, shares * price) > cash) shares -= 1
    if (shares <= 0) return
    const value = shares * price
    const buyFee = fee(symbol, value)
    cash -= value + buyFee
    const existing = positions.get(symbol)
    if (existing) {
      const total = existing.shares + shares
      positions.set(symbol, {
        ...existing,
        shares: total,
        entryPrice: (existing.entryPrice * existing.shares + value) / total,
        cost: existing.cost + value + buyFee,
      })
    } else {
      positions.set(symbol, { shares, entryPrice: price, entryDate: date, entryBar: bar, stop, cost: value + buyFee })
    }
  }

  const sell = (symbol: string, price: number, date: string, reason: ExitReason) => {
    const p = positions.get(symbol)
    if (!p) return
    const value = p.shares * price
    const proceeds = value - sellCosts(symbol, value)
    cash += proceeds
    positions.delete(symbol)
    const risk = p.stop !== null ? p.entryPrice - p.stop : null
    result.trades.push({
      symbol,
      entryDate: p.entryDate,
      entryPrice: p.entryPrice,
      exitDate: date,
      exitPrice: price,
      shares: p.shares,
      pnl: proceeds - p.cost,
      returnPct: proceeds / p.cost - 1,
      rMultiple: risk && risk > 0 ? (price - p.entryPrice) / risk : null,
      exitReason: reason,
    })
  }

  // Part of a position (risk parity's rebalancing); the sold part is a
  // closed trade of its own.
  const sellShares = (symbol: string, shares: number, price: number, date: string, reason: ExitReason) => {
    const p = positions.get(symbol)
    if (!p || shares <= 0) return
    if (shares >= p.shares) return sell(symbol, price, date, reason)
    const value = shares * price
    const proceeds = value - sellCosts(symbol, value)
    const cost = (p.cost * shares) / p.shares
    cash += proceeds
    positions.set(symbol, { ...p, shares: p.shares - shares, cost: p.cost - cost })
    result.trades.push({
      symbol,
      entryDate: p.entryDate,
      entryPrice: p.entryPrice,
      exitDate: date,
      exitPrice: price,
      shares,
      pnl: proceeds - cost,
      returnPct: proceeds / cost - 1,
      rMultiple: null,
      exitReason: reason,
    })
  }

  // Buy-and-hold and DCA know their first trade in advance: day one's open.
  if (template === 'buy_hold') for (const s of symbols) pending.set(s, { side: 'buy', reason: 'signal' })

  let index = 1
  let prevEquity = 0
  for (let t = 0; t < dates.length; t++) {
    const date = dates[t]
    let flow = 0
    if (isDca && (t === 0 || monthOf(date) !== monthOf(dates[t - 1]))) {
      flow = params.monthlyAmount
      cash += flow
      for (const s of symbols) pending.set(s, { side: 'buy', reason: 'signal' })
    }

    // 1. Orders from yesterday's close fill at today's open.
    if (rotationTarget) {
      for (const s of [...positions.keys()]) {
        const i = data[s].at.get(date)
        if (i !== undefined && !rotationTarget.includes(s)) sell(s, data[s].bars[i].open, date, 'rotation')
      }
      const fresh = rotationTarget.filter((s) => !positions.has(s) && data[s].at.has(date))
      const budget = fresh.length > 0 ? cash / fresh.length : 0
      for (const s of fresh) {
        const i = data[s].at.get(date)!
        buy(s, data[s].bars[i].open, budget, date, i)
      }
      rotationTarget = null
    }
    if (weightTarget) {
      // Sells first, then buys, at today's open toward the target weights.
      const equity = equityNow()
      const plan = symbols.flatMap((s) => {
        const i = data[s].at.get(date)
        if (i === undefined) return []
        const price = data[s].bars[i].open
        const want = Math.floor((equity * (weightTarget!.get(s) ?? 0)) / (price * (1 + costs.feeRate(s))))
        return [{ s, i, price, want, have: positions.get(s)?.shares ?? 0 }]
      })
      for (const x of plan) if (x.want < x.have) sellShares(x.s, x.have - x.want, x.price, date, 'rotation')
      for (const x of plan) if (x.want > x.have) buy(x.s, x.price, (x.want - x.have) * x.price * (1 + costs.feeRate(x.s)) * 1.000001 + costs.minFee(x.s), date, x.i)
      weightTarget = null
    }
    const due = [...pending.entries()].filter(([s]) => data[s].at.has(date))
    for (const [s, order] of due) {
      if (order.side === 'sell') sell(s, data[s].bars[data[s].at.get(date)!].open, date, order.reason)
    }
    // Buy-and-hold and DCA spread today's cash over the symbols; signal
    // strategies give each symbol an equal slot of current equity.
    const buys = due.filter(([, o]) => o.side === 'buy')
    if (input.priority) buys.sort(([a], [b]) => input.priority!(a, date) - input.priority!(b, date))
    const passive = isDca || template === 'buy_hold'
    const slot = passive ? cash / Math.max(buys.length, 1) : equityNow() / (input.slots ?? symbols.length)
    for (const [s, order] of buys) {
      // With slots, a name is bought only into a free slot it can fill.
      if (input.slots && (positions.size >= input.slots || cash < slot * 0.95)) continue
      const i = data[s].at.get(date)!
      buy(s, data[s].bars[i].open, Math.min(slot, cash), date, i, order.atrAtSignal)
    }
    pending = new Map([...pending].filter(([s]) => !data[s].at.has(date)))

    // 2. Stops trigger intraday; a gap below the stop fills at the open.
    for (const [s, p] of [...positions]) {
      const i = data[s].at.get(date)
      if (i === undefined || p.stop === null) continue
      const bar = data[s].bars[i]
      if (bar.low <= p.stop) sell(s, Math.min(bar.open, p.stop), date, 'stop')
    }

    // 3. Close: mark to market, then decide tomorrow's orders.
    for (const s of symbols) {
      const i = data[s].at.get(date)
      if (i !== undefined) lastClose.set(s, data[s].bars[i].close)
    }
    const equity = equityNow()
    if (t > 0 && prevEquity > 0) index *= (equity - flow) / prevEquity
    prevEquity = equity
    result.equity.push(equity)
    result.flows.push(flow)
    result.index.push(index)
    result.invested.push(positions.size > 0)

    const eligibleNow = input.eligible ? (s: string) => input.eligible!(s, date) : undefined
    if (template === 'momentum_rotation' || template === 'weekly_rotation' || template === 'low_vol_rotation') {
      const next = dates[t + 1]
      if (next && periodOf(next) !== periodOf(date)) {
        rotationTarget = template === 'low_vol_rotation' ? rankLowVol(params, data, date, eligibleNow) : rankMomentum(params, data, date, eligibleNow)
      }
    } else if (template === 'risk_parity') {
      const next = dates[t + 1]
      if (next && monthOf(next) !== monthOf(date)) weightTarget = riskParityWeights(data, date)
    } else if (!isDca && template !== 'buy_hold') {
      // Below the market average: every position goes at its next open,
      // also one whose stock did not trade today (suspended).
      if (marketOn?.get(date) === 0) for (const s of positions.keys()) pending.set(s, { side: 'sell', reason: 'signal' })
      for (const s of symbols) {
        const i = data[s].at.get(date)
        if (i === undefined) continue
        const m = data[s].ind.marketOk
        const pos = positions.get(s)
        // The market filter (附錄 L L4): below the average, out and no
        // entries; just back above, the rules judge at once.
        if (m && m[i] === 0) {
          if (pos) pending.set(s, { side: 'sell', reason: 'signal' })
          continue
        }
        const resumed = !!m && i > 0 && m[i] === 1 && m[i - 1] === 0
        const order = resumed && !pos ? signal(template, params, data[s], i, pos, true) : signal(template, params, data[s], i, pos)
        if (order?.side === 'buy' && eligibleNow && !eligibleNow(s)) continue
        if (order) pending.set(s, order)
      }
    }
  }

  // Positions still open are closed at the last close for the trade stats.
  const lastDate = dates[dates.length - 1]
  for (const s of [...positions.keys()]) sell(s, lastClose.get(s)!, lastDate, 'end')
  return result
}

const TRADING_DAYS_PER_MONTH = 21

// Momentum rotation: top K by N-month (or N-week) return; with the
// absolute filter on, only positive momentum qualifies (otherwise stay in
// cash). The weekly template measures from the close N weeks back.
function rankMomentum(params: Record<string, number>, data: Record<string, SymbolData>, date: string, eligible?: (symbol: string) => boolean): string[] {
  const lookback = params.lookbackMonths * TRADING_DAYS_PER_MONTH
  const skip = (params.skipMonths ?? 0) * TRADING_DAYS_PER_MONTH
  const scored = Object.entries(data)
    .filter(([s]) => !eligible || eligible(s))
    .map(([s, d]) => {
      const i = d.at.get(date)
      if (i === undefined) return null
      if (params.lookbackWeeks !== undefined) {
        const base = d.wk?.bars[d.wk.weekOf[i] - params.lookbackWeeks]
        return base ? { s, ret: d.closes[i] / base.close - 1 } : null
      }
      if (i < lookback) return null
      return { s, ret: d.closes[i - skip] / d.closes[i - lookback] - 1 }
    })
    .filter((x): x is { s: string; ret: number } => x !== null)
    .filter((x) => !params.absoluteFilter || x.ret > 0)
    .sort((a, b) => b.ret - a.ret)
  return scored.slice(0, Math.max(1, params.topK)).map((x) => x.s)
}

// Low-volatility rotation: the K names with the lowest volatility. With a
// momentum pool (handbook 附錄 Q), the K strongest 12-1 month returns among
// the pool's lowest-volatility names.
function rankLowVol(params: Record<string, number>, data: Record<string, SymbolData>, date: string, eligible?: (symbol: string) => boolean): string[] {
  const calmest = volatilities(data, date)
    .filter(({ s }) => !eligible || eligible(s))
    .sort((a, b) => a.vol - b.vol || a.s.localeCompare(b.s))
  const pool = params.momentumPool ?? 0
  if (pool <= 0) return calmest.slice(0, Math.max(1, params.topK)).map((x) => x.s)
  const inPool = new Set(calmest.slice(0, pool).map((x) => x.s))
  return rankMomentum({ lookbackMonths: 12, skipMonths: 1, topK: params.topK }, data, date, (s) => inPool.has(s))
}

function volatilities(data: Record<string, SymbolData>, date: string): { s: string; vol: number }[] {
  return Object.entries(data).flatMap(([s, d]) => {
    const i = d.at.get(date)
    const vol = i === undefined ? NaN : d.ind.vol[i]
    return Number.isFinite(vol) && vol > 0 ? [{ s, vol }] : []
  })
}

// Risk parity: weights in inverse proportion to volatility.
function riskParityWeights(data: Record<string, SymbolData>, date: string): Map<string, number> {
  const vols = volatilities(data, date)
  const total = vols.reduce((a, x) => a + 1 / x.vol, 0)
  return new Map(vols.map((x) => [x.s, 1 / x.vol / total]))
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

export function computeStats(result: BacktestResult, from: number, to: number): BacktestStats {
  const { dates, index, invested } = result
  const empty: BacktestStats = { totalReturn: 0, cagr: 0, maxDrawdown: 0, sharpe: null, trades: 0, winRate: null, profitFactor: null, exposure: 0 }
  if (to <= from || index.length === 0) return empty
  const base = index[from]
  const totalReturn = index[to] / base - 1
  const years = (Date.parse(dates[to]) - Date.parse(dates[from])) / (365.25 * 86_400_000)
  const cagr = years > 0 && totalReturn > -1 ? (1 + totalReturn) ** (1 / years) - 1 : 0

  let peak = base
  let maxDrawdown = 0
  const daily: number[] = []
  for (let i = from; i <= to; i++) {
    peak = Math.max(peak, index[i])
    maxDrawdown = Math.min(maxDrawdown, index[i] / peak - 1)
    if (i > from) daily.push(index[i] / index[i - 1] - 1)
  }
  const mean = daily.reduce((a, v) => a + v, 0) / Math.max(daily.length, 1)
  const sd = Math.sqrt(daily.reduce((a, v) => a + (v - mean) ** 2, 0) / Math.max(daily.length - 1, 1))
  const sharpe = sd > 0 && daily.length > 20 ? (mean / sd) * Math.sqrt(252) : null

  const trades = result.trades.filter((tr) => tr.exitDate > dates[from] && tr.exitDate <= dates[to])
  const wins = trades.filter((tr) => tr.pnl > 0)
  const grossWin = wins.reduce((a, tr) => a + tr.pnl, 0)
  const grossLoss = -trades.filter((tr) => tr.pnl < 0).reduce((a, tr) => a + tr.pnl, 0)
  const exposed = invested.slice(from, to + 1).filter(Boolean).length

  return {
    totalReturn,
    cagr,
    maxDrawdown,
    sharpe,
    trades: trades.length,
    winRate: trades.length > 0 ? wins.length / trades.length : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    exposure: exposed / (to - from + 1),
  }
}

export interface StatsSplit {
  full: BacktestStats
  inSample: BacktestStats | null
  outOfSample: BacktestStats | null
  splitIndex: number | null
}

// The last `oosFraction` of the period is held out: parameters are judged
// on it only after they were chosen on the earlier part.
export function splitStats(result: BacktestResult, oosFraction: number): StatsSplit {
  const n = result.dates.length
  const full = computeStats(result, 0, n - 1)
  if (oosFraction <= 0 || n < 40) return { full, inSample: null, outOfSample: null, splitIndex: null }
  const split = Math.floor((n - 1) * (1 - oosFraction))
  return {
    full,
    inSample: computeStats(result, 0, split),
    outOfSample: computeStats(result, split, n - 1),
    splitIndex: split,
  }
}

export function benchmarkInput(input: BacktestInput): BacktestInput {
  return { ...input, template: 'buy_hold', params: {}, sizing: { mode: 'equal', riskPercent: input.sizing.riskPercent } }
}

// ---------------------------------------------------------------------------
// Parameter sensitivity
// ---------------------------------------------------------------------------

export interface SensitivityCell {
  a: number
  b: number
  cagr: number
  maxDrawdown: number
  oosCagr: number | null
}

export interface SensitivityGrid {
  aLabel: string
  bLabel: string
  aValues: number[]
  bValues: number[]
  cells: SensitivityCell[]
}

function around(value: number, step: number, min: number, max: number): number[] {
  const snap = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step))
  return [...new Set([snap(value * 0.75), snap(value), snap(value * 1.25)])]
}

// Varies the first two parameters by ±25%: a robust strategy changes
// smoothly; one that only works at one setting is likely curve-fitted.
export function sensitivityGrid(input: BacktestInput, oosFraction: number): SensitivityGrid | null {
  const defs = STRATEGY_TEMPLATES[input.template].params
  if (defs.length < 2) return null
  const [pa, pb] = defs
  const params = resolveParams(input.template, input.params)
  const aValues = around(params[pa.key], pa.step, pa.min, pa.max)
  const bValues = around(params[pb.key], pb.step, pb.min, pb.max)
  const cells: SensitivityCell[] = []
  for (const a of aValues) {
    for (const b of bValues) {
      const r = runBacktest({ ...input, params: { ...params, [pa.key]: a, [pb.key]: b } })
      const s = splitStats(r, oosFraction)
      cells.push({ a, b, cagr: s.full.cagr, maxDrawdown: s.full.maxDrawdown, oosCagr: s.outOfSample?.cagr ?? null })
    }
  }
  return { aLabel: pa.label, bLabel: pb.label, aValues, bValues, cells }
}

export interface SweepPoint {
  value: number
  cagr: number
  maxDrawdown: number
  oosCagr: number | null
  trades: number
  current: boolean
}

export interface ParameterSweep {
  key: string
  label: string
  points: SweepPoint[]
  // Spread of the full-period annual return across the values tested.
  cagrSpread: number
  // The best value is an isolated peak: both neighbours are much worse.
  isolatedPeak: boolean
}

// Values across a parameter's allowed range (about `count`, snapped to its
// step) plus the current value.
export function sweepValues(param: { min: number; max: number; step: number }, current: number, count = 7): number[] {
  const snap = (v: number) => Math.round(Math.min(param.max, Math.max(param.min, Math.round(v / param.step) * param.step)) * 1e6) / 1e6
  const now = snap(current)
  // Grid points too close to the current value add nothing.
  const gap = (param.max - param.min) / (count - 1) / 2
  const values = new Set<number>([now])
  for (let i = 0; i < count; i++) {
    const v = snap(param.min + ((param.max - param.min) * i) / (count - 1))
    if (Math.abs(v - now) >= gap || v === now) values.add(v)
  }
  return [...values].sort((a, b) => a - b)
}

// One parameter across its range with the others fixed: a robust setting
// sits on a broad plateau, a fragile one on a lone peak.
export function parameterSweep(input: BacktestInput, key: string, oosFraction: number, count = 7): ParameterSweep | null {
  const def = STRATEGY_TEMPLATES[input.template].params.find((x) => x.key === key)
  if (!def) return null
  const params = resolveParams(input.template, input.params)
  const points = sweepValues(def, params[key], count).map((value) => {
    const r = runBacktest({ ...input, params: { ...params, [key]: value } })
    const s = splitStats(r, oosFraction)
    return {
      value,
      cagr: s.full.cagr,
      maxDrawdown: s.full.maxDrawdown,
      oosCagr: s.outOfSample?.cagr ?? null,
      trades: s.full.trades,
      current: value === Math.round(params[key] * 1e6) / 1e6,
    }
  })
  const cagrs = points.map((x) => x.cagr)
  const best = cagrs.indexOf(Math.max(...cagrs))
  const neighbours = [points[best - 1], points[best + 1]].filter(Boolean)
  const isolatedPeak =
    neighbours.length > 0 && neighbours.every((n) => points[best].cagr - n.cagr > SWEEP_PEAK_GAP)
  return { key, label: def.label, points, cagrSpread: Math.max(...cagrs) - Math.min(...cagrs), isolatedPeak }
}

// Annual-return gap to both neighbours that marks an isolated peak.
export const SWEEP_PEAK_GAP = 0.03

// ---------------------------------------------------------------------------
// Core + trading mix
// ---------------------------------------------------------------------------

export interface MixRow {
  coreWeight: number
  cagr: number
  maxDrawdown: number
  sharpe: number | null
}

// Blends the core buy-and-hold index with the strategy index at each core
// weight, rebalancing every January.
export function coreTradingMix(strategy: BacktestResult, core: BacktestResult, step = 0.1): MixRow[] {
  const coreByDate = new Map(core.dates.map((d, i) => [d, core.index[i]]))
  const dates: string[] = []
  const s: number[] = []
  const c: number[] = []
  let lastCore: number | undefined
  strategy.dates.forEach((d, i) => {
    lastCore = coreByDate.get(d) ?? lastCore
    if (lastCore === undefined) return
    dates.push(d)
    s.push(strategy.index[i])
    c.push(lastCore)
  })
  const rows: MixRow[] = []
  for (let w = 0; w <= 1 + 1e-9; w += step) {
    const weight = Math.round(w * 100) / 100
    let core$ = weight
    let trade$ = 1 - weight
    const index = [1]
    for (let i = 1; i < dates.length; i++) {
      if (dates[i].slice(0, 4) !== dates[i - 1].slice(0, 4)) {
        const total = core$ + trade$
        core$ = total * weight
        trade$ = total * (1 - weight)
      }
      core$ *= c[i] / c[i - 1]
      trade$ *= s[i] / s[i - 1]
      index.push(core$ + trade$)
    }
    const stats = computeStats({ dates, equity: index, flows: [], index, invested: index.map(() => true), trades: [] }, 0, dates.length - 1)
    rows.push({ coreWeight: weight, cagr: stats.cagr, maxDrawdown: stats.maxDrawdown, sharpe: stats.sharpe })
  }
  return rows
}

// Weekly points for saving: the last trading day of each week.
export function weeklySample(dates: string[], ...series: number[][]): { date: string; values: number[] }[] {
  const out: { date: string; values: number[] }[] = []
  const week = (d: string) => Math.floor(Date.parse(d) / (7 * 86_400_000) + 3 / 7)
  dates.forEach((d, i) => {
    if (i === dates.length - 1 || week(dates[i + 1]) !== week(d)) out.push({ date: d, values: series.map((x) => x[i]) })
  })
  return out
}

// ---------------------------------------------------------------------------
// Today's signals (paper trading)
// ---------------------------------------------------------------------------

export interface SignalSuggestion {
  symbol: string
  side: 'buy' | 'sell'
  date: string
  close: number
  shares: number
  stopLoss?: number
  reason: string
}

// Applies a strategy's rules to the latest bar of each symbol, given what
// the paper account holds, and suggests orders for the next session.
export function latestSignals(
  template: StrategyTemplate,
  rawParams: Record<string, number>,
  data: Record<string, Bar[]>,
  held: Record<string, { shares: number; openedAt: string }>,
  equity: number,
  chips?: Record<string, ChipSeries>,
  timing?: DecisionTiming,
): SignalSuggestion[] {
  const params = resolveParams(template, rawParams)
  const symbols = Object.keys(data).filter((s) => data[s].length > 0)
  if (symbols.length === 0) return []
  const prepared = Object.fromEntries(symbols.map((s) => [s, prepare(template, params, data[s], chips?.[s], timing)]))
  const out: SignalSuggestion[] = []
  const last = (s: string) => prepared[s].bars[prepared[s].bars.length - 1]
  const stopFor = (s: string) => {
    const d = prepared[s]
    const a = d.atr[d.bars.length - 1]
    return params.atrStop > 0 && a > 0 ? Math.round((last(s).close - params.atrStop * a) * 100) / 100 : undefined
  }

  if (template === 'momentum_rotation' || template === 'weekly_rotation') {
    const date = symbols.map((s) => last(s).date).sort().pop()!
    const wk = prepared[symbols[0]].wk
    if (wk && !wk.decision[wk.decision.length - 1]) return out
    const picks = rankMomentum(params, prepared, date)
    for (const s of symbols) {
      const bar = last(s)
      if (held[s] && !picks.includes(s)) {
        out.push({ symbol: s, side: 'sell', date: bar.date, close: bar.close, shares: held[s].shares, reason: '跌出動能前段班' })
      }
    }
    for (const s of picks.filter((p) => !held[p])) {
      const bar = last(s)
      out.push({ symbol: s, side: 'buy', date: bar.date, close: bar.close, shares: Math.floor(equity / picks.length / bar.close), reason: `動能前 ${params.topK} 名` })
    }
    return out
  }

  for (const s of symbols) {
    const d = prepared[s]
    const i = d.bars.length - 1
    const bar = d.bars[i]
    const h = held[s]
    if (template === 'buy_hold' || template === 'dca') {
      const amount = template === 'dca' ? params.monthlyAmount : equity / symbols.length
      if (template === 'dca' || !h) {
        out.push({ symbol: s, side: 'buy', date: bar.date, close: bar.close, shares: Math.floor(amount / bar.close), reason: template === 'dca' ? '每月定期定額' : '買進持有' })
      }
      continue
    }
    const entryBar = h ? Math.max(d.bars.findIndex((b) => b.date >= h.openedAt), 0) : 0
    const pos = h ? { shares: h.shares, entryPrice: 0, entryDate: h.openedAt, entryBar, stop: null, cost: 0 } : undefined
    const order = signal(template, params, d, i, pos)
    if (!order) continue
    if (order.side === 'sell' && h) {
      out.push({ symbol: s, side: 'sell', date: bar.date, close: bar.close, shares: h.shares, reason: '策略出場訊號' })
    } else if (order.side === 'buy') {
      out.push({
        symbol: s,
        side: 'buy',
        date: bar.date,
        close: bar.close,
        shares: Math.floor(equity / symbols.length / bar.close),
        stopLoss: stopFor(s),
        reason: '策略進場訊號',
      })
    }
  }
  return out
}

// Every symbol's standing under the rules at the latest close, held or
// not, with the reading in words: what the indicators say and how far the
// next trigger is (the paper-trading assistant, handbook 10 §7).
export type SymbolState = 'enter' | 'exit' | 'hold' | 'wait' | 'no_data'

export interface SymbolStatus {
  symbol: string
  state: SymbolState
  date: string
  close: number
  // ATR(14) at the latest bar, or null before 14 bars.
  atr: number | null
  reading: string
  // Weekly cadence, before this week's decision day: the day that decides.
  // Entries and exits wait for it; the reading is how things stand now.
  decidesOn?: string
  // The close the next decision needs to enter or exit (handbook 10 §7).
  levels?: PriceLevels
  // How strong the signal is, for ranking entries when an account holds
  // only a few (the surprise templates: percentage points, or SD).
  score?: number
}

// A price condition on the next close that decides: the next trading day,
// or the weekly card's decision day. `note` holds the conditions that are
// not a price (foreign flow, ranking, days held).
export interface LevelSide {
  above?: number
  below?: number
  note?: string
}
export interface PriceLevels {
  entry?: LevelSide
  exit?: LevelSide
}

const lastSum = (values: number[], count: number) => (count <= 0 ? 0 : values.slice(-count).reduce((a, v) => a + v, 0))
const round2 = (v: number) => Math.round(v * 100) / 100

// The next close at which an f-period average meets an s-period one, from
// the closes before it: fast > slow above it, fast < slow below it.
export function crossPrice(history: number[], fast: number, slow: number): number | null {
  if (fast >= slow || history.length < slow - 1) return null
  const x = (lastSum(history, slow - 1) / slow - lastSum(history, fast - 1) / fast) / (1 / fast - 1 / slow)
  return x > 0 ? x : null
}

// The next close above which it stays over its n-period average.
function aboveAverage(history: number[], n: number): number | null {
  return n > 1 && history.length >= n - 1 ? lastSum(history, n - 1) / (n - 1) : null
}

const num = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2))
const gap = (from: number, to: number) => `${Math.abs((to / from - 1) * 100).toFixed(1)}%`

export function symbolStatus(
  template: StrategyTemplate,
  rawParams: Record<string, number>,
  data: Record<string, Bar[]>,
  held: Record<string, { shares: number; openedAt: string }>,
  chips?: Record<string, ChipSeries>,
  timing?: DecisionTiming,
  extra?: Record<string, ExtraSeries>,
): SymbolStatus[] {
  const params = resolveParams(template, rawParams)
  const symbols = Object.keys(data)
  const prepared = Object.fromEntries(symbols.filter((s) => data[s].length > 0).map((s) => [s, prepare(template, params, data[s], chips?.[s], timing, extra?.[s])]))
  const latest = Object.values(prepared).map((d) => d.bars[d.bars.length - 1].date).sort().pop()
  const lowVol = template === 'low_vol_rotation'
  const rotation = template === 'momentum_rotation' || template === 'weekly_rotation' || lowVol
  // The full ranking (absolute filter kept), for rotation's places.
  const ranking = rotation && latest ? (lowVol ? rankLowVol({ ...params, topK: symbols.length }, prepared, latest) : rankMomentum({ ...params, topK: symbols.length }, prepared, latest)) : []
  const weights = template === 'risk_parity' && latest ? riskParityWeights(prepared, latest) : new Map<string, number>()
  const day = timing?.decisionDay ?? DEFAULT_DECISION_DAY

  // Weekly, before the decision day: say where things stand, but entries
  // and exits wait for the decision day's close.
  return symbols.map((s): SymbolStatus => {
    const read = blockedByFilter(s, readStatus(s))
    const levels = read.state === 'no_data' ? undefined : levelsFor(s)
    const st = levels ? { ...read, levels } : read
    const monthly = STRATEGY_TEMPLATES[template].monthly
    const d = prepared[s]
    // Monthly templates, before the month's last trading day: where things
    // stand, but entries and exits wait for it.
    if (monthly && d && st.state !== 'no_data' && !d.ind.monthEnd[d.bars.length - 1]) {
      const decidesOn = lastTradingDayOfMonth(st.date)
      const when = `月底（${decidesOn.slice(5).replace('-', '/')}）收盤`
      if (st.state === 'enter') return { ...st, state: 'wait', decidesOn, reading: `${st.reading.replace(/，(進場|買進)$/, '')}；每月只在月底判斷：${when}仍成立才進場` }
      if (st.state === 'exit') return { ...st, state: 'hold', decidesOn, reading: `${st.reading.replace(/，(出場|賣出)$/, '')}；每月只在月底判斷：${when}仍成立才出場，停損照常` }
      return { ...st, decidesOn }
    }
    const wk = prepared[s]?.wk
    if (!wk || wk.decision[wk.decision.length - 1]) return st
    const decidesOn = decisionDateOf(st.date, day)
    const when = `${WEEKDAY_LABELS[day]}（${decidesOn.slice(5).replace('-', '/')}）收盤`
    if (st.state === 'enter') return { ...st, state: 'wait', decidesOn, reading: `${st.reading.replace(/，(進場|買進)$/, '')}；週頻：${when}仍成立才進場` }
    if (st.state === 'exit') return { ...st, state: 'hold', decidesOn, reading: `${st.reading.replace(/，(出場|賣出)$/, '')}；週頻：${when}仍成立才出場，停損照常` }
    return { ...st, decidesOn }
  })

  // An entry the filters stop: say so, and wait.
  function blockedByFilter(s: string, st: SymbolStatus): SymbolStatus {
    const d = prepared[s]
    if (st.state !== 'enter' || !d) return st
    const why = filterBlock(params, d.ind, d.bars.length - 1)
    return why ? { ...st, state: 'wait', reading: `${st.reading.replace(/，(進場|買進)$/, '')}；但${why}，暫不進場` } : st
  }

  // What the next deciding close must do (handbook 10 §7). Weekly
  // templates: this week's close while the week is open, else next week's.
  function levelsFor(s: string): PriceLevels | undefined {
    const d = prepared[s]
    if (!d || d.bars.length === 0) return undefined
    const i = d.bars.length - 1
    const h = held[s]
    const p = params
    const r = (v: number | null) => (v === null || !Number.isFinite(v) ? undefined : round2(v))
    const wk = d.wk
    const weekOpen = !!wk && !wk.decision[i]
    const j = wk ? wk.weekOf[i] : -1
    const wCloses = wk ? wk.bars.map((b) => b.close) : []
    const wHistory = wk ? wCloses.slice(0, weekOpen ? j : j + 1) : []
    const wBars = wk ? wk.bars.slice(0, weekOpen ? j : j + 1) : []

    if (template === 'buy_hold') return { entry: { note: '買進持有：沒有價格條件，尚未持有就買進' }, exit: { note: '不賣出' } }
    if (template === 'dca') return { entry: { note: '每月定期定額，不看價格' }, exit: { note: '不賣出' } }
    if (template === 'discretionary') return { entry: { note: '文字規則：請依策略卡自行判斷' }, exit: { note: '文字規則：請依策略卡自行判斷' } }
    if (lowVol) return { entry: { note: `月底波動排名進入最低的前 ${p.topK} 名，沒有價格門檻` }, exit: { note: `月底跌出前 ${p.topK} 名` } }
    if (rotation) return { entry: { note: `動能排名進入前 ${p.topK} 名，沒有價格門檻` }, exit: { note: `跌出前 ${p.topK} 名` } }
    if (template === 'risk_parity') return { entry: { note: `月底依 ${p.volDays} 日波動的倒數調整權重，沒有價格門檻` }, exit: { note: '不出場，只調整權重' } }
    if (template === 'monthly_trend') {
      const line = r(aboveAverage(d.closes, p.months * TRADING_DAYS_PER_MONTH))
      return { entry: { above: line, note: '月底收盤' }, exit: { below: line, note: '月底收盤' } }
    }
    if (template === 'trust_flow') return { entry: { note: `投信 ${p.flowDays} 日累計買超` }, exit: { note: `投信 ${p.flowDays} 日轉賣超` } }
    if (template === 'revenue_drift') {
      return {
        entry: { note: `下次月營收可用時：近 3 個月年增率 > 0，且比之前 12 個月平均高 ${p.surprisePct} 個百分點以上` },
        exit: { note: '下次月營收可用時條件不再成立' },
      }
    }
    if (template === 'earnings_drift') {
      return { entry: { note: `下一季財報可用時：EPS > 0，且盈餘驚喜 ≥ ${p.sueMin} 個標準差` }, exit: { note: '下一季財報可用時條件不再成立' } }
    }
    if (template === 'dual_surprise') {
      return {
        entry: { note: `月營收驚喜 ≥ ${p.surprisePct} 個百分點，且盈餘驚喜 ≥ ${p.sueMin} 個標準差，同時成立` },
        exit: { note: '任一條件不再成立' },
      }
    }

    if (template === 'donchian' || template === 'weekly_breakout') {
      const src = template === 'donchian' ? d.bars : wBars
      const [n, m] = template === 'donchian' ? [p.entryDays, p.exitDays] : [p.entryWeeks, p.exitWeeks]
      if (src.length < Math.max(n, m)) return undefined
      return {
        entry: { above: r(Math.max(...src.slice(-n).map((b) => b.high))) },
        exit: { below: r(Math.min(...src.slice(-m).map((b) => b.low))) },
      }
    }
    if (template === 'ma_cross' || template === 'weekly_ma') {
      const [history, f, sl] = template === 'ma_cross' ? [d.closes, p.fast, p.slow] : [wHistory, p.fastWeeks, p.slowWeeks]
      const x = r(crossPrice(history, f, sl))
      if (x === undefined) return undefined
      const k = template === 'ma_cross' ? i : j - (weekOpen ? 1 : 0)
      const above = !h && k >= 0 && d.ind.fast[k] > d.ind.slow[k]
      return {
        entry: { above: x, ...(above ? { note: '快線已在慢線之上：要先跌回這個價以下，再站上才進場' } : {}) },
        exit: { below: x },
      }
    }
    if (template === 'rsi_reversion' || template === 'weekly_pullback') {
      const daily = template === 'rsi_reversion'
      const [history, rp, tn] = daily ? [d.closes, p.rsiDays, p.trendDays] : [wHistory, p.rsiWeeks, p.trendWeeks]
      const state = rsiState(history, rp)
      const trend = aboveAverage(history, tn)
      if (!state || trend === null) return undefined
      const last = history[history.length - 1]
      let floor = trend
      // Weekly: the trend line must also rise from last week's.
      if (!daily && history.length >= tn) floor = Math.max(floor, tn * (lastSum(history, tn) / tn) - lastSum(history, tn - 1))
      const ceiling = rsiPrice(state, last, rp, p.entryBelow)
      const exitAbove = rsiPrice(state, last, rp, p.exitAbove)
      let holdNote: string | undefined
      if (h) {
        const entryBar = Math.max(d.bars.findIndex((b) => b.date >= h.openedAt), 0)
        const left = daily ? p.maxHoldDays - (i - entryBar) : p.maxHoldWeeks - (wk ? wk.weekOf[i] - wk.weekOf[entryBar] + 1 : 0)
        holdNote = `或持有滿 ${daily ? `${p.maxHoldDays} 個交易日` : `${p.maxHoldWeeks} 週`}（${left > 0 ? `還有 ${left} ${daily ? '天' : '週'}` : '已滿'}）`
      }
      return {
        entry: floor < ceiling ? { above: r(floor), below: r(ceiling) } : { note: `趨勢線門檻 ${round2(floor)} 高於 RSI 門檻 ${round2(ceiling)}：下一次判斷不會進場` },
        exit: { above: r(exitAbove), ...(holdNote ? { note: holdNote } : {}) },
      }
    }
    if (template === 'chip_flow') {
      const trend = p.trendDays > 0 ? r(aboveAverage(d.closes, p.trendDays)) : undefined
      return {
        entry: { ...(trend !== undefined ? { above: trend } : {}), note: `${trend !== undefined ? '且' : ''}外資 ${p.flowDays} 日買超` },
        exit: { ...(trend !== undefined ? { below: trend } : {}), note: `${trend !== undefined ? '或' : ''}外資 ${p.flowDays} 日轉賣超` },
      }
    }
    return undefined
  }

  function readStatus(s: string): SymbolStatus {
    const d = prepared[s]
    if (!d) return { symbol: s, state: 'no_data', date: '', close: NaN, atr: null, reading: '沒有價格資料' }
    const i = d.bars.length - 1
    const bar = d.bars[i]
    const a = d.atr[i]
    const base = { symbol: s, date: bar.date, close: bar.close, atr: Number.isFinite(a) && a > 0 ? a : null }
    const h = held[s]
    const at = (state: SymbolState, reading: string): SymbolStatus => ({ ...base, state, reading })
    const { ind, closes } = d
    const c = closes[i]

    if (template === 'buy_hold') return h ? at('hold', '買進持有：不賣') : at('enter', '買進持有：尚未持有，買進')
    if (template === 'dca') return at('enter', `每月定期定額 ${params.monthlyAmount.toLocaleString()} 元（本月已買就略過）`)
    if (template === 'discretionary') return at('no_data', '自訂文字規則：系統無法自動判斷，請依策略卡規則自行檢查')
    if (template === 'risk_parity') {
      const w = weights.get(s)
      const v = ind.vol[i]
      if (w === undefined || !Number.isFinite(v)) return at('no_data', `資料不足 ${params.volDays} 個交易日，算不出波動度`)
      const reading = `目標權重 ${(w * 100).toFixed(1)}%（${params.volDays} 日波動每日 ${v.toFixed(2)}%）`
      return h ? at('hold', `${reading}，續抱並在月底調整`) : at('enter', `${reading}，買進`)
    }
    if (rotation) {
      const place = ranking.indexOf(s)
      const inTop = place >= 0 && place < params.topK
      const period = template === 'weekly_rotation' ? `${params.lookbackWeeks} 週` : `${params.lookbackMonths} 個月`
      const what = lowVol ? `${params.volDays} 日波動 ${Number.isFinite(ind.vol[i]) ? `每日 ${ind.vol[i].toFixed(2)}%，` : ''}由低到高` : `${period}動能`
      const rank = place >= 0 ? `${what}排名第 ${place + 1} 名（取前 ${params.topK} 名）` : !lowVol && params.absoluteFilter ? '動能為負或資料不足，不列入排名' : '資料不足，不列入排名'
      if (h) return inTop ? at('hold', `${rank}，續抱`) : at('exit', `${rank}，跌出前段班，賣出`)
      return inTop ? at('enter', `${rank}，買進`) : at('wait', rank)
    }

    const entryBar = h ? Math.max(d.bars.findIndex((b) => b.date >= h.openedAt), 0) : 0
    const pos = h ? { shares: h.shares, entryPrice: 0, entryDate: h.openedAt, entryBar, stop: null, cost: 0 } : undefined
    const order = signal(template, params, d, i, pos, true, false)
    const enter = !h && order?.side === 'buy'
    const exit = !!h && order?.side === 'sell'

    if (isWeeklyTemplate(template) && d.wk) {
      const j = d.wk.weekOf[i]
      const wc = d.wk.bars[j].close
      const weekClose = `週收盤 ${num(wc)}`
      if (template === 'weekly_ma') {
        const [f, sl] = [ind.fast[j], ind.slow[j]]
        if (Number.isNaN(f) || Number.isNaN(sl)) return at('no_data', `資料不足 ${params.slowWeeks} 週，週均線還算不出來`)
        const fast = `${params.fastWeeks} 週線 ${num(f)}`
        const slow = `${params.slowWeeks} 週線 ${num(sl)}`
        if (enter) return at('enter', `${fast} 上穿 ${slow}，進場`)
        if (exit) return at('exit', `${fast} 跌破 ${slow}，出場`)
        if (h) return at('hold', `${fast} 在 ${slow} 之上（高 ${gap(sl, f)}），續抱`)
        return f > sl
          ? at('wait', `${fast} 已在 ${slow} 之上，但交叉發生在先前；等下一次由下往上穿越`)
          : at('wait', `${fast} 低於 ${slow}，還差 ${gap(f, sl)} 才會上穿進場`)
      }
      if (template === 'weekly_breakout') {
        const [hi, lo] = [ind.high[j], ind.low[j]]
        if (Number.isNaN(hi) || Number.isNaN(lo)) return at('no_data', `資料不足 ${params.entryWeeks} 週`)
        if (enter) return at('enter', `${weekClose} 突破前 ${params.entryWeeks} 週高點 ${num(hi)}，進場`)
        if (exit) return at('exit', `${weekClose} 跌破前 ${params.exitWeeks} 週低點 ${num(lo)}，出場`)
        if (h) return at('hold', `出場線（前 ${params.exitWeeks} 週低點）${num(lo)}，離週收盤 ${gap(wc, lo)}，續抱`)
        return at('wait', `前 ${params.entryWeeks} 週高點 ${num(hi)}，${weekClose} 還差 ${gap(wc, hi)} 才突破`)
      }
      if (template === 'weekly_pullback') {
        const [r, t, t0] = [ind.rsi[j], ind.trend[j], ind.trend[j - 1]]
        if ([r, t, t0].some((v) => v === undefined || Number.isNaN(v))) return at('no_data', `資料不足 ${params.trendWeeks} 週`)
        const rs = `週 RSI(${params.rsiWeeks}) ${r.toFixed(0)}`
        const held = pos ? weeksHeld(d, i, pos) : 0
        if (enter) return at('enter', `${weekClose} 在上升的 ${params.trendWeeks} 週線之上，${rs} 低於 ${params.entryBelow}，進場`)
        if (exit) return at('exit', r > params.exitAbove ? `${rs} 高於 ${params.exitAbove}，出場` : `已持有滿 ${params.maxHoldWeeks} 週，出場`)
        if (h) return at('hold', `${rs}，高於 ${params.exitAbove} 或持有滿 ${params.maxHoldWeeks} 週出場（第 ${held} 週），續抱`)
        if (wc <= t) return at('wait', `${weekClose} 在 ${params.trendWeeks} 週線 ${num(t)} 之下，不做多`)
        if (t <= t0) return at('wait', `${params.trendWeeks} 週線走平或下彎，不做多`)
        return at('wait', `${rs}，要低於 ${params.entryBelow} 才進場`)
      }
    }

    if (template === 'ma_cross') {
      const [f, sl] = [ind.fast[i], ind.slow[i]]
      if (Number.isNaN(f) || Number.isNaN(sl)) return at('no_data', `資料不足 ${params.slow} 個交易日，均線還算不出來`)
      const fast = params.fast <= 1 ? `收盤 ${num(f)}` : `${params.fast} 日線 ${num(f)}`
      const slow = `${params.slow} 日線 ${num(sl)}`
      if (enter) return at('enter', `${fast} 上穿 ${slow}，進場`)
      if (exit) return at('exit', `${fast} 跌破 ${slow}，出場`)
      if (h) return at('hold', `${fast} 在 ${slow} 之上（高 ${gap(sl, f)}），續抱`)
      return f > sl
        ? at('wait', `${fast} 已在 ${slow} 之上，但交叉發生在先前；等下一次由下往上穿越`)
        : at('wait', `${fast} 低於 ${slow}，還差 ${gap(f, sl)} 才會上穿進場`)
    }
    if (template === 'donchian') {
      const [hi, lo] = [ind.high[i], ind.low[i]]
      if (Number.isNaN(hi) || Number.isNaN(lo)) return at('no_data', `資料不足 ${params.entryDays} 個交易日`)
      if (enter) return at('enter', `收盤 ${num(c)} 突破前 ${params.entryDays} 日高點 ${num(hi)}，進場`)
      if (exit) return at('exit', `收盤 ${num(c)} 跌破前 ${params.exitDays} 日低點 ${num(lo)}，出場`)
      if (h) return at('hold', `出場線（前 ${params.exitDays} 日低點）${num(lo)}，離收盤 ${gap(c, lo)}，續抱`)
      return at('wait', `前 ${params.entryDays} 日高點 ${num(hi)}，收盤 ${num(c)} 還差 ${gap(c, hi)} 才突破`)
    }
    if (template === 'rsi_reversion') {
      const [r, t] = [ind.rsi[i], ind.trend[i]]
      if (Number.isNaN(r) || Number.isNaN(t)) return at('no_data', `資料不足 ${params.trendDays} 個交易日`)
      const rs = `RSI(${params.rsiDays}) ${r.toFixed(0)}`
      if (enter) return at('enter', `收盤在 ${params.trendDays} 日線之上，${rs} 低於 ${params.entryBelow}，進場`)
      if (exit) return at('exit', r > params.exitAbove ? `${rs} 高於 ${params.exitAbove}，出場` : `已持有滿 ${params.maxHoldDays} 個交易日，出場`)
      if (h) return at('hold', `${rs}，高於 ${params.exitAbove} 或持有滿 ${params.maxHoldDays} 天出場（已 ${i - entryBar} 天），續抱`)
      return c <= t
        ? at('wait', `收盤 ${num(c)} 在 ${params.trendDays} 日線 ${num(t)} 之下，不做多`)
        : at('wait', `${rs}，要低於 ${params.entryBelow} 才進場`)
    }
    if (template === 'chip_flow') {
      const flow = ind.flow[i]
      if (Number.isNaN(flow)) return at('no_data', '缺少外資買賣超資料（FinMind）')
      const lots = `外資 ${params.flowDays} 日累計${flow >= 0 ? '買超' : '賣超'} ${Math.round(Math.abs(flow) / 1000).toLocaleString()} 張`
      const trend = ind.trend ? (Number.isNaN(ind.trend[i]) ? '' : `；收盤${c > ind.trend[i] ? '在' : '低於'} ${params.trendDays} 日線`) : ''
      if (enter) return at('enter', `${lots}${trend}，進場`)
      if (exit) return at('exit', `${lots}${trend}，出場`)
      return at(h ? 'hold' : 'wait', `${lots}${trend}${h ? '，續抱' : '，等轉為買超'}`)
    }
    if (template === 'trust_flow') {
      const flow = ind.flow[i]
      if (Number.isNaN(flow)) return at('no_data', '缺少投信買賣超資料（FinMind）')
      const lots = `投信 ${params.flowDays} 日累計${flow > 0 ? '買超' : '賣超'} ${Math.round(Math.abs(flow) / 1000).toLocaleString()} 張`
      if (enter) return at('enter', `${lots}，進場`)
      if (exit) return at('exit', `${lots}，出場`)
      return at(h ? 'hold' : 'wait', `${lots}${h ? '，續抱' : '，等轉為買超'}`)
    }
    if (template === 'monthly_trend') {
      const t = ind.trend[i]
      if (Number.isNaN(t)) return at('no_data', `資料不足 ${params.months} 個月，均線還算不出來`)
      const line = `收盤 ${num(c)}，${params.months} 個月均線 ${num(t)}`
      if (enter) return at('enter', `${line}，站上均線，進場`)
      if (exit) return at('exit', `${line}，跌破均線，出場`)
      return at(h ? 'hold' : 'wait', h ? `${line}，在均線之上（高 ${gap(t, c)}），續抱` : `${line}，還差 ${gap(c, t)} 才站上`)
    }
    if (template === 'revenue_drift') {
      const [y, sp, m] = [ind.yoy3[i], ind.surprise[i], ind.month[i]]
      if (Number.isNaN(sp)) return at('no_data', '月營收資料不足（至少要 27 個月的營收）')
      const month = `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}`
      const reading = `依 ${month} 月營收：近 3 個月年增 ${y.toFixed(1)}%，比之前 12 個月平均${sp >= 0 ? '高' : '低'} ${Math.abs(sp).toFixed(1)} 個百分點（門檻 ${params.surprisePct}）`
      if (enter) return { ...at('enter', `${reading}，進場`), score: sp }
      if (exit) return at('exit', `${reading}，出場`)
      return at(h ? 'hold' : 'wait', `${reading}${h ? '，續抱到下次月營收' : '，等下次月營收'}`)
    }
    if (template === 'earnings_drift') {
      const [sue, e, q] = [ind.sue[i], ind.eps[i], ind.quarter[i]]
      if (Number.isNaN(sue)) return at('no_data', '季報資料不足（至少要 13 季的 EPS）')
      const quarter = `${Math.floor(q / 4)} 年第 ${(q % 4) + 1} 季`
      const reading = `依 ${quarter}：EPS ${e.toFixed(2)}，盈餘驚喜 ${sue.toFixed(1)} 個標準差（門檻 ${params.sueMin}）`
      if (enter) return { ...at('enter', `${reading}，進場`), score: sue }
      if (exit) return at('exit', `${reading}，出場`)
      return at(h ? 'hold' : 'wait', `${reading}${h ? '，續抱到下一季財報' : '，等下一季財報'}`)
    }
    if (template === 'dual_surprise') {
      const [y, sp, sue, e] = [ind.yoy3[i], ind.surprise[i], ind.sue[i], ind.eps[i]]
      if (Number.isNaN(sp)) return at('no_data', '月營收資料不足（至少要 27 個月的營收）')
      if (Number.isNaN(sue)) return at('no_data', '季報資料不足（至少要 13 季的 EPS）')
      const revOk = y > 0 && sp >= params.surprisePct
      const epsOk = e > 0 && sue >= params.sueMin
      const reading = `月營收驚喜 ${sp.toFixed(1)} 個百分點（門檻 ${params.surprisePct}）${revOk ? '✓' : '✗'}；盈餘驚喜 ${sue.toFixed(1)} 個標準差（門檻 ${params.sueMin}）${epsOk ? '✓' : '✗'}`
      if (enter) return at('enter', `${reading}，同時成立，進場`)
      if (exit) return at('exit', `${reading}，不再同時成立，出場`)
      return at(h ? 'hold' : 'wait', `${reading}${h ? '，續抱' : '，等兩者同時成立'}`)
    }
    return at('no_data', '這個範本沒有每日訊號')
  }
}

// ---------------------------------------------------------------------------
// Bias checks (handbook 10 §6.3)
// ---------------------------------------------------------------------------

export interface WalkSegment {
  from: string
  to: string
  // The value chosen on the data before `from`.
  value: number
  testReturn: number
}

export interface WalkForward {
  key: string
  label: string
  segments: WalkSegment[]
  cagr: number
  maxDrawdown: number
  // The current setting over the same test periods.
  fixedCagr: number
  fixedMaxDrawdown: number
}

function spanStats(parts: { index: number[]; from: number; to: number }[], dates: string[], first: number, last: number) {
  let level = 1
  let peak = 1
  let maxDrawdown = 0
  for (const p of parts) {
    for (let i = p.from + 1; i <= p.to; i++) {
      level *= p.index[i] / p.index[i - 1]
      peak = Math.max(peak, level)
      maxDrawdown = Math.min(maxDrawdown, level / peak - 1)
    }
  }
  const years = (Date.parse(dates[last]) - Date.parse(dates[first])) / (365.25 * 86_400_000)
  return { cagr: years > 0 && level > 0 ? level ** (1 / years) - 1 : 0, maxDrawdown }
}

// Anchored walk-forward on one parameter: the period is cut into
// windows + 1 equal parts; before each test part the value with the best
// annual return on all earlier data is chosen, so no choice sees the future.
export function walkForward(input: BacktestInput, key: string, windows = 4, count = 7): WalkForward | null {
  const def = STRATEGY_TEMPLATES[input.template].params.find((x) => x.key === key)
  if (!def) return null
  const params = resolveParams(input.template, input.params)
  const values = sweepValues(def, params[key], count)
  const runs = values.map((value) => ({ value, result: runBacktest({ ...input, params: { ...params, [key]: value } }) }))
  const fixed = runBacktest({ ...input, params })
  const n = fixed.dates.length
  if (n < (windows + 1) * 40) return null
  const bounds = Array.from({ length: windows + 2 }, (_, k) => Math.min(n - 1, Math.floor(((n - 1) * k) / (windows + 1))))
  const segments: WalkSegment[] = []
  const parts: { index: number[]; from: number; to: number }[] = []
  for (let k = 1; k <= windows; k++) {
    const trainEnd = bounds[k]
    const testEnd = bounds[k + 1]
    const best = runs.reduce((a, b) => (computeStats(b.result, 0, trainEnd).cagr > computeStats(a.result, 0, trainEnd).cagr ? b : a))
    const idx = best.result.index
    segments.push({ from: fixed.dates[trainEnd], to: fixed.dates[testEnd], value: best.value, testReturn: idx[testEnd] / idx[trainEnd] - 1 })
    parts.push({ index: idx, from: trainEnd, to: testEnd })
  }
  const wf = spanStats(parts, fixed.dates, bounds[1], n - 1)
  const fx = spanStats([{ index: fixed.index, from: bounds[1], to: n - 1 }], fixed.dates, bounds[1], n - 1)
  return { key, label: def.label, segments, cagr: wf.cagr, maxDrawdown: wf.maxDrawdown, fixedCagr: fx.cagr, fixedMaxDrawdown: fx.maxDrawdown }
}

// Standard normal CDF (Abramowitz–Stegun 7.1.26) and its inverse (Acklam).
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2)
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2)
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2
}

export function normInv(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239]
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572]
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416]
  const q = p < 0.02425 ? Math.sqrt(-2 * Math.log(p)) : p > 1 - 0.02425 ? Math.sqrt(-2 * Math.log(1 - p)) : 0
  if (p < 0.02425) return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  if (p > 1 - 0.02425) return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  const r = p - 0.5
  const s = r * r
  return ((((((a[0] * s + a[1]) * s + a[2]) * s + a[3]) * s + a[4]) * s + a[5]) * r) / (((((b[0] * s + b[1]) * s + b[2]) * s + b[3]) * s + b[4]) * s + 1)
}

export interface DeflatedSharpe {
  trials: number
  sharpe: number
  // The best annual Sharpe that luck alone would give after this many tries.
  luckSharpe: number
  // Probability the true Sharpe is above that, given skew and fat tails.
  probability: number
}

const EULER_GAMMA = 0.5772156649

// Deflated Sharpe ratio (Bailey & López de Prado, 2014) from daily returns.
// The spread of Sharpe across trials is taken as the estimator's own
// variance, (1 + SR²/2) / T, since the other trials are not stored.
export function deflatedSharpe(daily: number[], trials: number): DeflatedSharpe | null {
  const T = daily.length
  if (T < 60) return null
  const mean = daily.reduce((a, b) => a + b, 0) / T
  const sd = Math.sqrt(daily.reduce((a, b) => a + (b - mean) ** 2, 0) / (T - 1))
  if (sd <= 0) return null
  const sr = mean / sd
  const skew = daily.reduce((a, b) => a + ((b - mean) / sd) ** 3, 0) / T
  const kurt = daily.reduce((a, b) => a + ((b - mean) / sd) ** 4, 0) / T
  const n = Math.max(1, Math.round(trials))
  const v = (1 + (sr * sr) / 2) / T
  const sr0 = n === 1 ? 0 : Math.sqrt(v) * ((1 - EULER_GAMMA) * normInv(1 - 1 / n) + EULER_GAMMA * normInv(1 - 1 / (n * Math.E)))
  const denom = Math.sqrt(Math.max(1e-12, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr))
  return { trials: n, sharpe: sr * Math.sqrt(252), luckSharpe: sr0 * Math.sqrt(252), probability: normCdf(((sr - sr0) * Math.sqrt(T - 1)) / denom) }
}

export const dailyReturnsOf = (result: BacktestResult) => result.index.slice(1).map((v, i) => v / result.index[i] - 1)

export interface CostRow {
  multiple: number
  cagr: number
  sharpe: number | null
}

export const COST_MULTIPLES = [0, 1, 2, 3]

export function costSensitivity(input: BacktestInput): { rows: CostRow[]; sensitive: boolean } {
  const rows = COST_MULTIPLES.map((m) => {
    const costs: BacktestCosts = { feeRate: (s) => input.costs.feeRate(s) * m, minFee: (s) => input.costs.minFee(s) * m, taxRate: (s) => input.costs.taxRate(s) * m }
    const result = runBacktest({ ...input, costs })
    const stats = computeStats(result, 0, Math.max(0, result.dates.length - 1))
    return { multiple: m, cagr: stats.cagr, sharpe: stats.sharpe }
  })
  const base = rows[1].cagr
  // The edge mostly goes when costs double.
  return { rows, sensitive: base > 0 ? rows[2].cagr < base / 2 : true }
}
