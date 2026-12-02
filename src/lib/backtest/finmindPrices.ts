import { fetchDataset, type Fetcher } from '../research/finmind'
import type { PriceRow } from '../research/etfProfile'
import { adjustBars, detectSplits, type Bar, type PriceEvent } from '../market/priceHistory'
import { warmupStart } from './data'

// Backtest prices from FinMind in one request (scripts/daily-research.mts):
// the 證交所 route takes one request per month, two seconds apart, about
// four minutes for five years. Ex-dividend and ex-rights events come from
// TaiwanStockDividend, the same request the health check already made.

// TaiwanStockDividend: amounts per share in NT$; stock dividends on a NT$10 par.
export interface FinmindDividendRow {
  CashEarningsDistribution?: number
  CashStatutorySurplus?: number
  CashExDividendTradingDate?: string
  StockEarningsDistribution?: number
  StockStatutorySurplus?: number
  StockExDividendTradingDate?: string
}

// The health check asks for dividends from this date: the same address
// is answered from the run's cache.
export const DIVIDEND_START = '2008-01-01'

const validDate = (d: string | undefined): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d)

// Price factor per ex-date (reference price ÷ prior close): cash dividends
// (prior close − cash) ÷ prior close, stock dividends 1 ÷ (1 + stock ÷ 10);
// both on one date multiply.
export function dividendEvents(bars: Bar[], dividends: FinmindDividendRow[]): PriceEvent[] {
  const factors = new Map<string, number>()
  const add = (date: string, f: number) => factors.set(date, (factors.get(date) ?? 1) * f)
  // The first bar on or after the ex-date, and the close before it.
  const at = (date: string) => {
    const i = bars.findIndex((b) => b.date >= date)
    return i > 0 ? { date: bars[i].date, prev: bars[i - 1].close } : null
  }
  for (const d of dividends) {
    const cash = (d.CashEarningsDistribution ?? 0) + (d.CashStatutorySurplus ?? 0)
    if (cash > 0 && validDate(d.CashExDividendTradingDate)) {
      const p = at(d.CashExDividendTradingDate)
      if (p && p.prev > cash) add(p.date, (p.prev - cash) / p.prev)
    }
    const stock = (d.StockEarningsDistribution ?? 0) + (d.StockStatutorySurplus ?? 0)
    if (stock > 0 && validDate(d.StockExDividendTradingDate)) {
      const p = at(d.StockExDividendTradingDate)
      if (p) add(p.date, 1 / (1 + stock / 10))
    }
  }
  return [...factors.entries()].map(([date, factor]) => ({ date, factor })).sort((a, b) => a.date.localeCompare(b.date))
}

// Daily bars with dividends and splits adjusted, like seriesForBacktest.
export function finmindBars(prices: PriceRow[], dividends: FinmindDividendRow[]): Bar[] {
  const bars: Bar[] = prices
    .filter((p) => p.open > 0 && p.close > 0 && p.max > 0 && p.min > 0)
    .map((p) => ({ date: p.date, open: p.open, high: p.max, low: p.min, close: p.close, volume: p.Trading_Volume ?? 0 }))
    .sort((a, b) => a.date.localeCompare(b.date))
  const events = dividendEvents(bars, dividends)
  return adjustBars(bars, [...events, ...detectSplits(bars, events)])
}

export async function loadFinmindBars(code: string, start: string, end: string, fetcher?: Fetcher): Promise<Bar[]> {
  const prices = await fetchDataset<PriceRow>('TaiwanStockPrice', code, warmupStart(start), fetcher)
  const dividends = await fetchDataset<FinmindDividendRow>('TaiwanStockDividend', code, DIVIDEND_START, fetcher)
  const bars = finmindBars(prices, dividends).filter((b) => b.date <= end)
  if (bars.length < 2) throw new Error(`FinMind 沒有 ${code} 的價格`)
  return bars
}
