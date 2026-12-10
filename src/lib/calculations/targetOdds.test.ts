import { describe, expect, it } from 'vitest'
import { filteredPath, leveragedPath, maxDrawdown, oddsTable, returnsOf, targetOutcome } from './targetOdds'

const path = (values: number[]) => (k: number) => values[k] / values[0]

describe('target odds', () => {
  const rules = { target: 0.2, stop: 0.2, days: 4 }

  it('stops at the first close past the target or the stop, else expires', () => {
    expect(targetOutcome(path([100, 110, 121, 90]), rules)).toMatchObject({ outcome: 'target', day: 2 })
    expect(targetOutcome(path([100, 95, 79, 130]), rules)).toMatchObject({ outcome: 'stop', day: 2 })
    const flat = targetOutcome(path([100, 105, 95, 101, 103]), rules)
    expect(flat.outcome).toBe('expiry')
    expect(flat.gross).toBeCloseTo(0.03, 12)
  })

  it('keeps a gap past the stop, and takes the round trip off', () => {
    const gap = targetOutcome(path([100, 70]), { ...rules, roundTrip: 0.01 })
    expect(gap.gross).toBeCloseTo(-0.3, 12)
    expect(gap.net).toBeCloseTo(0.7 * 0.99 - 1, 12)
  })

  it('counts every start with a full period after it', () => {
    // Values 100, 125, 100, 100, 100, 100: from day 0 the target is hit on
    // day 1; from day 1 (125) the next close 100 is −20%, a stop; there are
    // 6 values and 4-day periods, so starts 0 and 1 only.
    const v = [100, 125, 100, 100, 100, 100]
    const t = oddsTable(v.length, (s, k) => v[s + k] / v[s], rules)!
    expect(t.starts).toBe(2)
    expect(t.target).toBe(0.5)
    expect(t.stop).toBe(0.5)
    expect(t.worst).toBeCloseTo(-0.2, 12)
  })

  it('compounds a leveraged day by day with its cost, and sits out below the average', () => {
    // +10% then −10%: 2× is 1.2 × 0.8 = 0.96, less the cost each day.
    const lev = leveragedPath([0.1, -0.1], 2, 252 * 0.001)
    expect(lev[2]).toBeCloseTo(1.199 * (1 - 0.201), 12)
    expect(returnsOf([100, 110, 99])[1]).toBeCloseTo(-0.1, 12)
    // Reference 10, 10, 12, 8: a 2-day average; day 2's return counts only
    // when day 1 closed above its average (10 vs 10: not above).
    const f = filteredPath([10, 10, 12, 8], [0, 0.2, -0.33], 1, 0, 2)
    expect(f).toEqual([1, 1, 1, 1 * (1 - 0.33)])
    expect(maxDrawdown([1, 2, 1, 3])).toBeCloseTo(-0.5, 12)
  })
})
