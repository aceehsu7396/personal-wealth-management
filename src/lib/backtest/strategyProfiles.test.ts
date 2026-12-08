import { describe, expect, it } from 'vitest'
import { builtInLibrary } from './library'
import { REGIME_FIT, STRATEGY_PROFILES, profileOf, regimeRowOf } from './strategyProfiles'

describe('strategy profiles (附錄 I, J)', () => {
  it('describes every built-in template', () => {
    for (const t of builtInLibrary()) expect(STRATEGY_PROFILES[t.builtIn!], t.builtIn).toBeDefined()
  })

  it('points every validated profile at a row of the regime table', () => {
    for (const p of Object.values(STRATEGY_PROFILES)) if (p.trial) expect(regimeRowOf(p), p.trial).not.toBeNull()
    expect(Object.keys(REGIME_FIT.rows[STRATEGY_PROFILES['low-vol-top10'].trial!].cells)).toHaveLength(7)
  })

  it('marks only the low-volatility card valid and the trader’s own unvalidated', () => {
    expect(Object.entries(STRATEGY_PROFILES).filter(([, p]) => p.status === '有效').map(([k]) => k)).toEqual(['low-vol-top10'])
    expect(profileOf({ builtIn: undefined }).status).toBe('未驗證')
  })
})
