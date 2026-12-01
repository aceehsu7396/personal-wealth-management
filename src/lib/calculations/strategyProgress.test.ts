import { describe, expect, it } from 'vitest'
import type { BacktestRun } from '../storage/schema'
import { latestRunLine, runsOf } from './strategyProgress'

const stats = (cagr: number) => ({ totalReturn: cagr, cagr, maxDrawdown: -0.2, sharpe: 1, trades: 20, winRate: 0.5, profitFactor: 1.5, exposure: 0.5 })
const run = (id: string, createdAt: string, cagr: number, hold: number, strategyId = 's1') =>
  ({ id, strategyId, createdAt, stats: { full: stats(cagr), inSample: null, outOfSample: stats(cagr) }, benchmark: { full: stats(hold), inSample: null, outOfSample: stats(hold) } }) as unknown as BacktestRun

describe('a card’s backtests', () => {
  it('lists a card’s runs newest first', () => {
    const runs = [run('a', '2026-11-01', 0.1, 0.05), run('b', '2026-11-20', 0.1, 0.05), run('c', '2026-11-10', 0.1, 0.05, 's2')]
    expect(runsOf(runs, 's1').map((r) => r.id)).toEqual(['b', 'a'])
  })

  it('reads the latest run in one line', () => {
    expect(latestRunLine(run('a', '', 0.082, 0.061))).toBe('最新回測：樣本外 8.2% vs 持有 6.1%・✓ 通過')
    expect(latestRunLine(run('a', '', -0.02, 0.061))).toBe('最新回測：樣本外 -2.0% vs 持有 6.1%・✗ 未通過')
    expect(latestRunLine(undefined)).toBeNull()
  })
})
