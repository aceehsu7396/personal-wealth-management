import { describe, expect, it } from 'vitest'
import type { PaperAccount, TradingStrategy } from '../storage/schema'
import type { SymbolStatus } from '../backtest/engine'
import { createDefaultInvestmentPolicy } from '../storage/schema'
import { assistantItems, orderChecks } from './assistant'
import { experimentEntry, experimentState } from './experiment'
import { poolOf } from './fund'

const sleeve = { name: '休假實驗部位', capital: 500_000, maxLoss: 100_000, target: 100_000, start: '2027-01-04', end: '2027-04-30' }
const policy = { ...createDefaultInvestmentPolicy(), experiment: sleeve }
const card = { id: 'x', name: '正 2＋200 日線', template: 'ma_cross', params: { fast: 1, slow: 200, atrStop: 0, holdAbove: 1 }, symbols: ['TW:00631L'], edge: '', entryRules: '', exitRules: '', riskPerTradePercent: 1, status: 'paper', notes: '', experiment: true, createdAt: '', updatedAt: '' } as TradingStrategy

const position = (lastPrice: number) => ({ symbol: 'TW:00631L', name: '', shares: 4990, avgCost: 100, lastPrice, lastPriceDate: '2027-02-01', openedAt: '2027-01-05', stopLoss: 79.96 })
// Pooled accounts start at 0 cash; a buy takes its cost out of it.
const account = (positions: PaperAccount['positions'] = [], cash = 0): PaperAccount => ({ id: 'a', name: 'x', market: 'TW', initialCash: 0, cash, positions, orders: [], equityHistory: [], signalLog: [], createdAt: '' })
const status = (date: string, state: 'enter' | 'hold'): SymbolStatus => ({ symbol: 'TW:00631L', date, close: 100, atr: 3, state, reading: '收盤在 200 日線之上' })

describe('the experiment sleeve', () => {
  it('reads the state: before, running, target, stopped, ended', () => {
    expect(experimentState(sleeve, account(), '2027-01-03').status).toBe('before')
    expect(experimentState(sleeve, account(), '2027-02-01').status).toBe('active')
    // 4,990 shares bought at 100 (499,000): at 125 the profit is 124,750.
    expect(experimentState(sleeve, account([position(125)], -499_000), '2027-02-01').status).toBe('target')
    expect(experimentState(sleeve, account([position(79)], -499_000), '2027-02-01').status).toBe('stopped')
    expect(experimentState(sleeve, account(), '2027-05-01').status).toBe('ended')
  })

  it('buys the capital with the stop at the whole loss budget', () => {
    const s = experimentState(sleeve, account(), '2027-02-01')
    // 500,000 ÷ (100 × 1.002) → 4,990 shares; 100 − 100,000 ÷ 4,990 = 79.96.
    expect(experimentEntry(s, 100, 1_000_000)).toMatchObject({ shares: 4990, stopLoss: 79.96 })
  })

  it('suggests the buy, then selling everything at the target', () => {
    const [buy] = assistantItems({ strategy: card, account: account(), statuses: [status('2027-02-01', 'enter')], data: {}, policy, funds: { TW: { capital: 1_000_000 } } })
    expect(buy).toMatchObject({ kind: 'enter', side: 'buy', shares: 4990, stopLoss: 79.96 })
    const [sell] = assistantItems({ strategy: card, account: account([position(125)], -499_000), statuses: [{ ...status('2027-02-01', 'hold'), close: 125 }], data: {}, policy, funds: { TW: { capital: 1_000_000 } } })
    expect(sell).toMatchObject({ kind: 'exit', side: 'sell', shares: 4990 })
    const [early] = assistantItems({ strategy: card, account: account(), statuses: [status('2026-12-15', 'enter')], data: {}, policy })
    expect(early.kind).toBe('wait')
  })

  it('checks the order by the sleeve, not the 1% rule', () => {
    const base = { side: 'buy' as const, price: 100, date: '2027-02-01', today: '2027-02-01', account: account(), policy, strategy: card, backtestPassed: false, funds: { TW: { capital: 1_000_000 } } }
    expect(orderChecks({ ...base, shares: 4990, stopLoss: 79.96 }).every((c) => c.passed)).toBe(true)
    // A stop that risks more than the budget, or more than the capital.
    expect(orderChecks({ ...base, shares: 4990, stopLoss: 70 }).some((c) => !c.passed)).toBe(true)
    expect(orderChecks({ ...base, shares: 6000, stopLoss: 90 }).some((c) => !c.passed)).toBe(true)
  })

  it('leaves its stops out of the pool open risk', () => {
    const accounts = [{ ...account([position(100)], -499_000), experiment: true }]
    expect(poolOf(accounts, 'TW', { TW: { capital: 1_000_000 } }).openRisk).toBe(0)
    expect(poolOf([{ ...accounts[0], experiment: undefined }], 'TW', { TW: { capital: 1_000_000 } }).openRisk).toBeGreaterThan(0)
  })
})
