import type { Bar } from '../market/priceHistory'
import { atr } from '../backtest/indicators'
import { oddsTable, type OddsRow } from './targetOdds'

// The numbers to look at before a discretionary trade (handbook 附錄 G):
// how far the stop is in ATRs, the reward against the risk, how often this
// stock's history reached the target before the stop within the period,
// how big a position the risk budget allows, what a round trip costs, and
// the dates in the period that can move the price (revenue, statements,
// ex-dividend). A history's odds are a base rate, not a forecast.

export interface TradeCheckInput {
  bars: Bar[]
  entry: number
  stop: number
  target: number
  // Trading days to hold at most.
  days: number
  // The most this trade may lose (NT$).
  risk: number
  etf: boolean
  // Broker discount on the posted 0.1425% (1 = none).
  feeDiscount?: number
}

export interface TradeCheck {
  atr: number
  stopAtr: number
  reward: number
  // Shares the risk allows (any count: odd lots), and their value.
  shares: number
  value: number
  roundTrip: number
  costShareOfRisk: number
  // Yearly volatility of daily returns over the last year.
  volatility: number
  high52: number
  low52: number
  // Average daily trading value over 20 days (NT$).
  turnover: number
  odds: OddsRow | null
}

const FEE = 0.001425
const MIN_FEE = 20

export function roundTripCost(value: number, etf: boolean, feeDiscount = 1): number {
  const fee = Math.max(MIN_FEE, value * FEE * feeDiscount)
  return fee * 2 + value * (etf ? 0.001 : 0.003)
}

export function tradeCheck(input: TradeCheckInput): TradeCheck {
  const { bars, entry, stop, target, days, risk, etf } = input
  if (!(entry > stop) || !(target > entry)) throw new Error('需要：停損 < 進場價 < 目標價')
  const a = atr(bars, 14).at(-1) ?? NaN
  const shares = Math.floor(risk / (entry - stop))
  const value = shares * entry
  const roundTrip = roundTripCost(value, etf, input.feeDiscount)
  const year = bars.slice(-253)
  const returns = year.slice(1).map((b, i) => b.close / year[i].close - 1)
  const mean = returns.reduce((s, r) => s + r, 0) / Math.max(1, returns.length)
  const sd = Math.sqrt(returns.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, returns.length - 1))
  const recent = bars.slice(-20)
  const closes = bars.map((b) => b.close)
  // The same distances from every day of the history: up to the target
  // first, down to the stop first, or neither within the period.
  const odds = oddsTable(closes.length, (s, k) => closes[s + k] / closes[s], {
    target: target / entry - 1,
    stop: 1 - stop / entry,
    days,
    roundTrip: value > 0 ? roundTrip / value : 0,
  })
  return {
    atr: a,
    stopAtr: (entry - stop) / a,
    reward: (target - entry) / (entry - stop),
    shares,
    value,
    roundTrip,
    costShareOfRisk: roundTrip / risk,
    volatility: sd * Math.sqrt(252),
    high52: Math.max(...year.map((b) => b.high)),
    low52: Math.min(...year.map((b) => b.low)),
    turnover: recent.reduce((s, b) => s + b.close * b.volume, 0) / Math.max(1, recent.length),
    odds,
  }
}

// Statement deadlines of ordinary listed companies (financial companies
// file later): annual 3/31, Q1 5/15, H1 8/14, Q3 11/14.
const REPORT_DEADLINES: [string, string][] = [
  ['03-31', '年報'],
  ['05-15', '第一季財報'],
  ['08-14', '半年報'],
  ['11-14', '第三季財報'],
]

// Dates from `from` to `to` (inclusive) that can move a stock: each
// month's revenue (by the 10th), statement deadlines, and the given
// ex-dividend dates.
export function eventsBetween(from: string, to: string, exDividend: string[] = []): { date: string; what: string }[] {
  const out: { date: string; what: string }[] = []
  const [y0, y1] = [Number(from.slice(0, 4)), Number(to.slice(0, 4))]
  for (let y = y0; y <= y1; y++) {
    for (let m = 1; m <= 12; m++) {
      const d = `${y}-${String(m).padStart(2, '0')}-10`
      if (d >= from && d <= to) out.push({ date: d, what: `月營收公布期限（${m === 1 ? 12 : m - 1} 月營收）` })
    }
    for (const [md, what] of REPORT_DEADLINES) {
      const d = `${y}-${md}`
      if (d >= from && d <= to) out.push({ date: d, what: `${what}公布期限（一般公司）` })
    }
  }
  for (const d of exDividend) if (d >= from && d <= to) out.push({ date: d, what: '除權息（開盤價會扣掉股利，可能碰到停損）' })
  return out.sort((a, b) => a.date.localeCompare(b.date))
}
