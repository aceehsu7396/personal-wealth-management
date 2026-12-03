import type { PriceRow } from '../research/etfProfile'
import type { FinRow, PerRow } from '../research/fundamentals'
import { finmindBars, type FinmindDividendRow } from '../backtest/finmindPrices'
import { adjustBars, detectSplits, type Bar } from '../market/priceHistory'
import { priorLow, sma } from '../backtest/indicators'

// One stock's raw FinMind data (handbook 附錄 F §3) and the daily series
// the backtest reads.

export interface RevenueRow {
  // The first day of the month the revenue was announced in.
  date: string
  revenue: number
  revenue_year: number
  revenue_month: number
}

export interface RawStock {
  code: string
  industry: string
  prices: PriceRow[]
  dividends: FinmindDividendRow[]
  per: PerRow[]
  income: FinRow[]
  balance: FinRow[]
  cashflow: FinRow[]
  revenue: RevenueRow[]
}

export interface Series {
  code: string
  raw: RawStock
  dates: string[]
  pos: Map<string, number>
  // Real prices: compared with fair values, which come from real EPS.
  rawOpen: number[]
  rawClose: number[]
  // Dividend- and split-adjusted: returns.
  adjOpen: number[]
  adjClose: number[]
  // The research card's trend lines (technicalSnapshot): split-adjusted
  // closes, their 20- and 120-day averages and the prior 20-day low.
  trendClose: number[]
  sma20: number[]
  sma120: number[]
  low20: number[]
}

export function prepareSeries(raw: RawStock): Series {
  const rows = raw.prices.filter((p) => p.open > 0 && p.close > 0 && p.max > 0 && p.min > 0).sort((a, b) => a.date.localeCompare(b.date))
  const bars: Bar[] = rows.map((p) => ({ date: p.date, open: p.open, high: p.max, low: p.min, close: p.close, volume: p.Trading_Volume ?? 0 }))
  const adjusted = finmindBars(rows, raw.dividends)
  const split = adjustBars(bars, detectSplits(bars))
  const trendClose = split.map((b) => b.close)
  return {
    code: raw.code,
    raw,
    dates: bars.map((b) => b.date),
    pos: new Map(bars.map((b, i) => [b.date, i])),
    rawOpen: bars.map((b) => b.open),
    rawClose: bars.map((b) => b.close),
    adjOpen: adjusted.map((b) => b.open),
    adjClose: adjusted.map((b) => b.close),
    trendClose,
    sma20: sma(trendClose, 20),
    sma120: sma(trendClose, 120),
    low20: priorLow(split, 20),
  }
}

// The index of the last bar on or before `date`, or -1.
export function barOnOrBefore(s: Series, date: string): number {
  let lo = 0
  let hi = s.dates.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (s.dates[mid] <= date) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

// The last bar strictly before `date`.
export const barBefore = (s: Series, date: string) => {
  const i = barOnOrBefore(s, date)
  return i >= 0 && s.dates[i] === date ? i - 1 : i
}

// The research card's trend reading on bar i (signals.ts decideStock):
// trend down = close under the 120-day line with the 20-day line under it
// too; breaking down = close under the prior 20-day low.
export function trendAt(s: Series, i: number): { trendDown: boolean; breakingDown: boolean } {
  const close = s.trendClose[i]
  const s120 = s.sma120[i]
  const s20 = Number.isFinite(s.sma20[i]) ? s.sma20[i] : close
  const trendDown = Number.isFinite(s120) && close < s120 && s20 < s120
  const breakingDown = Number.isFinite(s.low20[i]) && close < s.low20[i]
  return { trendDown, breakingDown }
}
