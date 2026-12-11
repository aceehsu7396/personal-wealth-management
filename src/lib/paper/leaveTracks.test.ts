import { describe, expect, it } from 'vitest'
import type { PaperAccount, TradingStrategy } from '../storage/schema'
import { leaveTracks, trackStates } from './leaveTracks'

const card = (over: Partial<TradingStrategy>): TradingStrategy => ({
  id: 'c',
  name: '卡',
  template: 'ma_cross',
  params: {},
  symbols: [],
  edge: '',
  entryRules: '',
  exitRules: '',
  riskPerTradePercent: 1,
  status: 'paper',
  notes: '',
  createdAt: '',
  updatedAt: '',
  ...over,
})
const account = (strategyId: string): PaperAccount => ({ id: `a-${strategyId}`, name: '帳戶', strategyId, market: 'TW', initialCash: 0, cash: 0, positions: [], orders: [], equityHistory: [], signalLog: [], createdAt: '' })
const tracks = leaveTracks(1)
const byKey = (states: ReturnType<typeof trackStates>, key: string) => states.find((s) => s.key === key)!

describe('leave tracks', () => {
  it('defines the four tracks of the leave plan', () => {
    expect(tracks.map((t) => t.key)).toEqual(['A', 'B', 'C', 'D1', 'D2'])
    const a = tracks[0].card
    expect(a).toMatchObject({ template: 'ma_cross', symbols: ['TW:00631L'], experiment: true, status: 'paper' })
    expect(a.params).toMatchObject({ fast: 1, slow: 200, atrStop: 0, holdAbove: 1 })
    expect(tracks.map((t) => t.card.template)).toEqual(['ma_cross', 'low_vol_rotation', 'discretionary', 'revenue_drift', 'earnings_drift'])
  })

  it('gives track C one written pullback setup, with no leave dates in it', () => {
    const c = tracks.find((t) => t.key === 'C')!.card
    expect(c.entryRules).toMatch(/200 日線/)
    expect(c.entryRules).toMatch(/20 日線/)
    expect(c.entryRules).toMatch(/2 倍 ATR/)
    expect(c.exitRules).toMatch(/2R/)
    expect(`${c.entryRules}${c.exitRules}`).not.toMatch(/\d+、\d+ 月/)
  })

  it('counts a card already playing a track, with its account', () => {
    const lowVol = card({ id: 'lv', template: 'low_vol_rotation', params: { volDays: 250, topK: 10 }, symbols: ['TW:1101'] })
    const experiment = card({ id: 'ex', experiment: true, symbols: ['TW:00631L'], params: { fast: 1, slow: 200 } })
    const states = trackStates(tracks, [lowVol, experiment], [account('lv')])
    expect(byKey(states, 'B').existing?.id).toBe('lv')
    expect(byKey(states, 'B').account?.id).toBe('a-lv')
    expect(byKey(states, 'A').existing?.id).toBe('ex')
    expect(byKey(states, 'A').account).toBeUndefined()
    expect(byKey(states, 'C').existing).toBeUndefined()
  })

  it('leaves out stopped cards, single stocks and other text-rule cards', () => {
    const d1 = tracks.find((t) => t.key === 'D1')!.card
    const states = trackStates(
      tracks,
      [
        card({ id: 'old', template: 'low_vol_rotation', params: { volDays: 250, topK: 10 }, status: 'retired' }),
        card({ id: 'one', template: 'revenue_drift', params: d1.params, symbols: ['TW:2383'] }),
        card({ id: 'vg', template: 'discretionary', name: '價值＋成長選股' }),
        card({ id: 'mom', template: 'low_vol_rotation', params: { volDays: 250, topK: 10, momentumPool: 30 } }),
      ],
      [],
    )
    expect(states.every((s) => !s.existing)).toBe(true)
  })

  it('prefers the card that already has an account', () => {
    const c = tracks.find((t) => t.key === 'C')!.card
    const states = trackStates(tracks, [card({ id: 'c1', template: 'discretionary', name: c.name }), card({ id: 'c2', template: 'discretionary', name: c.name })], [account('c2')])
    expect(byKey(states, 'C').existing?.id).toBe('c2')
  })
})
