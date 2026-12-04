import { beforeEach, describe, expect, it, vi } from 'vitest'
import { noteRefresh, refreshesLeft, REFRESH_PER_HOUR } from './refreshBudget'

describe('refresh budget', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    })
  })

  it('allows a few full refreshes an hour, then frees them as the hour passes', () => {
    const t0 = Date.parse('2026-12-04T08:00:00Z')
    expect(refreshesLeft('full', t0)).toBe(REFRESH_PER_HOUR.full)
    for (let i = 0; i < REFRESH_PER_HOUR.full; i++) noteRefresh('full', t0 + i * 60_000)
    expect(refreshesLeft('full', t0 + 10 * 60_000)).toBe(0)
    // Price-only updates have their own budget.
    expect(refreshesLeft('prices', t0)).toBe(REFRESH_PER_HOUR.prices)
    // An hour after the first one, one is free again.
    expect(refreshesLeft('full', t0 + 3600_000)).toBe(1)
  })
})
