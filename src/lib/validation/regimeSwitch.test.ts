import { describe, expect, it } from 'vitest'
import type { RegimeHistory } from '../market/regime'
import { equityOn, knownAt, regimeTable, returnsOf, shiftVix, switchRun } from './regimeSwitch'

const seg = (regime: RegimeHistory['segments'][number]['regime'], start: string, confirmedOn: string) => ({
  regime,
  start,
  confirmedOn,
  end: '',
  startClose: 1,
  after: { m1: null, m3: null, m6: null },
})

const dates = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5']
const history: RegimeHistory = { segments: [seg('bull', 'd0', 'd0'), seg('bear', 'd1', 'd3')], raw: [], dates }

describe('regime switching (附錄 J)', () => {
  it('knows a regime only from its confirmation day', () => {
    expect(knownAt(history, dates)).toEqual(['bull', 'bull', 'bull', 'bear', 'bear', 'bear'])
  })

  it('shifts VIX by one calendar day', () => {
    expect(shiftVix([{ date: '2024-03-01', close: 20 }])).toEqual([{ date: '2024-03-02', close: 20 }])
  })

  it('switches two sessions after confirmation and pays the cost once', () => {
    // Offence +10% a day, defence 0%. Bear confirmed at d3's close: d4 is
    // still the offence, d5 the defence after paying 1%.
    const off = [0, 0.1, 0.1, 0.1, 0.1, 0.1]
    const def = [0, 0, 0, 0, 0, 0]
    const run = switchRun(dates, off, def, knownAt(history, dates), { toDefense: 0.01, toOffense: 0.02 }, 100)
    expect(run.switches).toEqual([{ date: 'd5', to: 'defense' }])
    expect(run.equity[4]).toBeCloseTo(100 * 1.1 ** 4, 9)
    expect(run.equity[5]).toBeCloseTo(100 * 1.1 ** 4 * 0.99, 9)
  })

  it('reads equity on a calendar and returns from it', () => {
    expect(equityOn({ dates: ['d1', 'd3'], equity: [10, 12] }, dates)).toEqual([10, 10, 10, 12, 12, 12])
    expect(returnsOf([10, 11, 11])).toEqual([0, 0.10000000000000009, 0])
  })

  it('tables each regime against the benchmark with the one-session lag', () => {
    // Day t belongs to the regime known at t−1: d1..d3 bull, d4 and d5 bear.
    const t = regimeTable([0, 0.01, 0.01, 0.01, 0.01, -0.01], [0, 0, 0, 0, 0, -0.02], knownAt(history, dates))
    expect(t.bull.days).toBe(3)
    expect(t.bear.days).toBe(2)
    expect(t.bull.fit).toBe('樣本少')
    expect(t.bear.annual).toBeCloseTo((1.01 * 0.99) ** 126 - 1, 9)
    expect(t.bear.benchAnnual).toBeCloseTo(0.98 ** 126 - 1, 9)
    expect(t.crash.days).toBe(0)
  })
})
