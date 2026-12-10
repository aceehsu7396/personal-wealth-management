import { describe, expect, it } from 'vitest'
import { meanT, quintiles, ratioOn, rowOnOrBefore } from './shortMargin'

describe('short-to-margin ratio (附錄 M)', () => {
  const b = { dates: ['2024-05-29', '2024-05-30', '2024-05-31'], margin: [400, 1000, 2000], short: [100, 300, 500] }

  it('reads the last row on or before the date, and needs 500 lots of margin', () => {
    expect(rowOnOrBefore(b.dates, '2024-05-30')).toBe(1)
    expect(rowOnOrBefore(b.dates, '2024-05-28')).toBe(-1)
    expect(ratioOn(b, '2024-06-03')).toEqual({ ratio: 0.25, date: '2024-05-31' })
    expect(ratioOn(b, '2024-05-29')).toBeNull()
  })

  it('splits into five groups from low to high, sizes within one', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ key: `s${i}`, score: 12 - i }))
    const g = quintiles(items)
    expect(g.map((x) => x.length)).toEqual([2, 2, 3, 2, 3])
    expect(g[0]).toEqual(['s11', 's10'])
    expect(g[4]).toEqual(['s2', 's1', 's0'])
  })

  it('gives the mean and its t value', () => {
    // Mean 2, sample sd √(2/3), n 4: t = 2 ÷ (√(2/3) ÷ 2).
    const r = meanT([1, 2, 3, 2])
    expect(r.mean).toBe(2)
    expect(r.t).toBeCloseTo(2 / (Math.sqrt(2 / 3) / 2), 9)
  })
})
