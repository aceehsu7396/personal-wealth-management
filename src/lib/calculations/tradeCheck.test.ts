import { describe, expect, it } from 'vitest'
import type { Bar } from '../market/priceHistory'
import { eventsBetween, roundTripCost, tradeCheck } from './tradeCheck'

// Flat at 100 with a 2-point daily range, so ATR is 2.
const flat = (n: number): Bar[] => Array.from({ length: n }, (_, i) => ({ date: `d${i}`, open: 100, high: 101, low: 99, close: 100, volume: 1000 }))

describe('trade check', () => {
  it('prices a round trip: two fees (at least NT$20 each) and the sale tax', () => {
    // 29,000 of a stock: fee 41.325 × 2 + tax 87.
    expect(roundTripCost(29_000, false)).toBeCloseTo(41.325 * 2 + 87, 9)
    // A small order pays the minimum fee; an ETF pays 0.1% tax.
    expect(roundTripCost(5_000, true)).toBeCloseTo(20 * 2 + 5, 9)
    expect(roundTripCost(100_000, false, 0.28)).toBeCloseTo(Math.max(20, 39.9) * 2 + 300, 9)
  })

  it('sizes by the risk and reads the stop in ATRs and the reward in R', () => {
    const c = tradeCheck({ bars: flat(300), entry: 100, stop: 93, target: 114, days: 20, risk: 2000, etf: false })
    expect(c.shares).toBe(285)
    expect(c.atr).toBeCloseTo(2, 9)
    expect(c.stopAtr).toBeCloseTo(3.5, 9)
    expect(c.reward).toBeCloseTo(2, 9)
    expect(c.turnover).toBe(100_000)
    // A flat history never moves 14% or 7%: every start expires.
    expect(c.odds?.expiry).toBe(1)
  })

  it('lists revenue days, statement deadlines and ex-dividend dates in the period', () => {
    expect(eventsBetween('2027-03-05', '2027-04-12', ['2027-03-20', '2027-06-01']).map((e) => e.date)).toEqual(['2027-03-10', '2027-03-20', '2027-03-31', '2027-04-10'])
  })
})
