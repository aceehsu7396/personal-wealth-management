import { describe, expect, it } from 'vitest'
import type { Bar } from '../market/priceHistory'
import { dailyVol, lowVolPool } from './lowVolPool'

const series = (closes: number[]): Bar[] => closes.map((close, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, open: close, high: close, low: close, close, volume: 1 }))

describe('low-volatility pool', () => {
  it('takes the sample deviation of daily returns up to the date', () => {
    // Returns +10%, −10% (from 110 to 99): mean 0, deviation √0.02.
    const bars = series([100, 110, 99, 500])
    expect(dailyVol(bars, '2026-01-03', 2)).toBeCloseTo(Math.sqrt(0.02), 9)
    expect(dailyVol(bars, '2026-01-02', 2)).toBeNaN()
  })

  it('keeps the calmest names of the list, without short histories', () => {
    const bars = { A: series([100, 101, 100, 101]), B: series([100, 120, 90, 130]), C: series([100, 100.5, 100, 100.5]), D: series([100]) }
    expect(lowVolPool(bars, ['A', 'B', 'C', 'D', 'E'], '2026-01-04', 2, 3)).toEqual(['C', 'A'])
  })
})
