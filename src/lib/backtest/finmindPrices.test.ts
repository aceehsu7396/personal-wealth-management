import { describe, expect, it } from 'vitest'
import { dividendEvents, finmindBars } from './finmindPrices'
import type { PriceRow } from '../research/etfProfile'

const row = (date: string, close: number, open = close): PriceRow => ({ date, open, max: Math.max(open, close), min: Math.min(open, close), close, Trading_money: 1, Trading_Volume: 1000 })
const bars = (rows: PriceRow[]) => rows.map((p) => ({ date: p.date, open: p.open, high: p.max, low: p.min, close: p.close, volume: 0 }))

describe('FinMind dividend events', () => {
  const prices = [row('2026-07-01', 100), row('2026-07-02', 98), row('2026-07-03', 97), row('2026-07-06', 96)]

  it('cash: (prior close − cash) ÷ prior close, on the first trading day on or after the ex-date', () => {
    expect(dividendEvents(bars(prices), [{ CashEarningsDistribution: 1.5, CashStatutorySurplus: 0.5, CashExDividendTradingDate: '2026-07-02' }])).toEqual([{ date: '2026-07-02', factor: 0.98 }])
    // Ex-date on a weekend: the next trading day.
    expect(dividendEvents(bars(prices), [{ CashEarningsDistribution: 0.97, CashExDividendTradingDate: '2026-07-04' }])).toEqual([{ date: '2026-07-06', factor: 0.99 }])
  })

  it('stock: 1 ÷ (1 + stock ÷ 10); cash and stock on one date multiply', () => {
    const [e] = dividendEvents(bars(prices), [{ CashEarningsDistribution: 2, CashExDividendTradingDate: '2026-07-02', StockEarningsDistribution: 1, StockExDividendTradingDate: '2026-07-02' }])
    expect(e.date).toBe('2026-07-02')
    expect(e.factor).toBeCloseTo(0.98 / 1.1, 10)
  })

  it('skips empty dates, zero amounts and events before the first bar', () => {
    expect(dividendEvents(bars(prices), [{ CashEarningsDistribution: 1, CashExDividendTradingDate: '' }, { CashEarningsDistribution: 0, CashExDividendTradingDate: '2026-07-02' }, { CashEarningsDistribution: 1, CashExDividendTradingDate: '2026-06-01' }])).toEqual([])
  })

  it('adjusts the bars before the ex-date and drops empty rows', () => {
    const out = finmindBars([...prices, { ...row('2026-07-07', 0), open: 0 }], [{ CashEarningsDistribution: 2, CashExDividendTradingDate: '2026-07-02' }])
    expect(out.map((b) => b.date)).toEqual(['2026-07-01', '2026-07-02', '2026-07-03', '2026-07-06'])
    expect(out[0].close).toBeCloseTo(98, 10)
    expect(out[1].close).toBe(98)
  })
})
