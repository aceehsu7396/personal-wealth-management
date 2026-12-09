import { describe, expect, it } from 'vitest'
import { mergeFunds, singleFetches, type FundRow } from './fundNav'

const row = (code: string, nav: number, date: string): FundRow => [code, `基金 ${code}`, nav, date, '新台幣']

describe('fund NAV snapshot', () => {
  const previous = [row('A1', 10, '2026-12-03'), row('A2', 20, '2026-12-03'), row('A3', 30, '2026-12-03')]

  it('keeps the previous funds when the list comes back empty', () => {
    const { funds, shrunk } = mergeFunds(previous, [], [])
    expect(shrunk).toBe(true)
    expect(funds).toEqual(previous)
  })

  it('updates what the list has and keeps what it left out', () => {
    const { funds, shrunk } = mergeFunds(previous, [row('A1', 11, '2026-12-09'), row('B9', 5, '2026-12-09')], [])
    expect(shrunk).toBe(false)
    expect(funds.map((f) => [f[0], f[2]])).toEqual([
      ['A1', 11],
      ['A2', 20],
      ['A3', 30],
      ['B9', 5],
    ])
  })

  it('takes a fund fetched alone, but never an older date over a newer one', () => {
    const { funds } = mergeFunds(previous, [row('A1', 11, '2026-12-09')], [row('A2', 21, '2026-12-08'), row('A1', 9, '2026-12-01')])
    expect(funds.find((f) => f[0] === 'A2')?.[2]).toBe(21)
    expect(funds.find((f) => f[0] === 'A1')?.[2]).toBe(11)
  })

  it('fetches alone the tracked funds and those the list left out', () => {
    expect(singleFetches(previous, [row('A1', 11, '2026-12-09')], ['W1', 'A1'])).toEqual(['W1', 'A2', 'A3'])
    expect(singleFetches(previous, [], [], 2)).toEqual(['A1', 'A2'])
  })
})
