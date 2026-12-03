import type { BacktestResult, ClosedTrade } from '../backtest/engine'
import { barOnOrBefore, type Series } from './data'
import { FEE_RATE, TAX_RATE } from './spec'

// A long-only portfolio run day by day (handbook 附錄 F §4): decisions use
// data before the day and trade at its open, with 證交所 costs. Returns
// come from dividend-adjusted prices; a stock that stops trading for good
// is sold at its last close.

export type Order =
  | { side: 'sell'; code: string; fraction: number; reason: string }
  // amount 'split': an equal share of the cash left after the day's sells.
  | { side: 'buy'; code: string; amount: number | 'split'; reason: string }

export interface Holding {
  code: string
  units: number
  cost: number
  entryDate: string
}

export interface BookView {
  date: string
  cash: number
  // Value at the last close before `date`.
  equity: number
  holdings: Map<string, Holding & { value: number }>
}

export interface Fill {
  date: string
  code: string
  side: 'buy' | 'sell'
  value: number
  reason: string
}

export interface SimResult extends BacktestResult {
  fills: Fill[]
  // Costs paid (fees and tax), NT$.
  costs: number
  // Stocks held at each close.
  positions: number[]
}

export function simulate(
  calendar: string[],
  series: Map<string, Series>,
  capital: number,
  decide: (view: BookView) => Order[],
): SimResult {
  let cash = capital
  const holdings = new Map<string, Holding>()
  const fills: Fill[] = []
  const trades: ClosedTrade[] = []
  const dates: string[] = []
  const equity: number[] = []
  const invested: boolean[] = []
  const positions: number[] = []
  let costs = 0
  let lastEquity = capital

  const priceOn = (code: string, date: string, field: 'adjOpen' | 'adjClose') => {
    const s = series.get(code)!
    const i = barOnOrBefore(s, date)
    return i < 0 ? null : { i, price: s[field][i], today: s.dates[i] === date }
  }
  const close = (h: Holding, value: number, date: string, reason: string) => {
    trades.push({
      symbol: h.code,
      entryDate: h.entryDate,
      entryPrice: 0,
      exitDate: date,
      exitPrice: 0,
      shares: h.units,
      pnl: value - h.cost,
      returnPct: h.cost > 0 ? value / h.cost - 1 : 0,
      rMultiple: null,
      exitReason: reason === 'end' ? 'end' : 'signal',
    })
  }
  const sell = (code: string, fraction: number, price: number, date: string, reason: string) => {
    const h = holdings.get(code)!
    const f = Math.min(1, fraction)
    const gross = h.units * f * price
    const net = gross * (1 - FEE_RATE - TAX_RATE)
    costs += gross - net
    cash += net
    fills.push({ date, code, side: 'sell', value: net, reason })
    if (f >= 1 - 1e-9) {
      close(h, net, date, reason)
      holdings.delete(code)
    } else {
      // A partial sale keeps the cost of what is left.
      h.units *= 1 - f
      h.cost *= 1 - f
    }
  }

  for (const date of calendar) {
    // Delisted holdings: sold at the last close.
    for (const h of [...holdings.values()]) {
      const s = series.get(h.code)!
      if (s.dates[s.dates.length - 1] < date) sell(h.code, 1, s.adjClose[s.dates.length - 1], date, '下市')
    }
    const view: BookView = { date, cash, equity: lastEquity, holdings: new Map() }
    for (const h of holdings.values()) {
      const p = priceOn(h.code, date, 'adjClose')
      // Yesterday's close: the value the decision sees.
      const s = series.get(h.code)!
      const i = p ? (p.today ? p.i - 1 : p.i) : -1
      view.holdings.set(h.code, { ...h, value: i >= 0 ? h.units * s.adjClose[i] : h.cost })
    }
    const orders = decide(view)
    // Sells first, then buys with the cash they freed.
    for (const o of orders) {
      if (o.side !== 'sell' || !holdings.has(o.code)) continue
      const p = priceOn(o.code, date, 'adjOpen')
      // Not trading today (suspended): kept until it trades and the next decision.
      if (!p?.today) continue
      sell(o.code, o.fraction, p.price, date, o.reason)
    }
    const buys = orders.filter((o): o is Extract<Order, { side: 'buy' }> => o.side === 'buy' && !!priceOn(o.code, date, 'adjOpen')?.today)
    const splitCount = buys.filter((o) => o.amount === 'split').length
    const splitEach = splitCount > 0 ? cash / splitCount : 0
    for (const o of buys) {
      const p = priceOn(o.code, date, 'adjOpen')!
      const amount = o.amount === 'split' ? splitEach : o.amount
      if (amount <= 0) continue
      const spend = Math.min(amount, cash)
      if (spend < 1) continue
      const fee = spend - spend / (1 + FEE_RATE)
      costs += fee
      cash -= spend
      const units = (spend - fee) / p.price
      const h = holdings.get(o.code)
      if (h) {
        h.units += units
        h.cost += spend
      } else holdings.set(o.code, { code: o.code, units, cost: spend, entryDate: date })
      fills.push({ date, code: o.code, side: 'buy', value: spend, reason: o.reason })
    }
    let value = cash
    for (const h of holdings.values()) value += h.units * (priceOn(h.code, date, 'adjClose')?.price ?? 0)
    dates.push(date)
    equity.push(value)
    invested.push(holdings.size > 0)
    positions.push(holdings.size)
    lastEquity = value
  }
  // Positions still open at the end count as closed trades at their value.
  const end = calendar[calendar.length - 1]
  for (const h of holdings.values()) close(h, h.units * (priceOn(h.code, end, 'adjClose')?.price ?? 0), end, 'end')
  return { dates, equity, flows: dates.map(() => 0), index: equity.map((v) => v / capital), invested, trades, fills, costs, positions }
}

// A seeded random generator (mulberry32) for the random portfolios.
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
