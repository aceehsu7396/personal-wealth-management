import { describe, expect, it } from 'vitest'
import { DEFAULT_COMPARE_SET } from './compare'
import { STARTER_STRATEGIES } from './starterStrategies'
import { builtInLibrary, cardProfile, libraryCategory, cardFromTemplate, compareEntriesOf, defaultLibrary, restoreBuiltIns, untickFailed, WEEKLY_COMPARE_SET, withCompareSet } from './library'

describe('template library', () => {
  it('merges the starters and the comparison set, keeping comparison keys', () => {
    // As the daily research reads it: failed templates still compared.
    const lib = builtInLibrary({ keepFailed: true })
    expect(lib.filter((t) => t.builtIn && !t.builtIn.startsWith('compare:') && !t.builtIn.startsWith('weekly:'))).toHaveLength(STARTER_STRATEGIES.length)
    // Every default comparison entry is in the library under its key, and
    // the weekly templates (rotation only with several symbols).
    const one = compareEntriesOf(lib, 1)
    const weeklyOne = WEEKLY_COMPARE_SET.filter((e) => e.template !== 'weekly_rotation')
    expect(one.map((e) => e.key).sort()).toEqual([...DEFAULT_COMPARE_SET, ...weeklyOne].map((e) => e.key).sort())
    expect(one.filter((e) => e.cadence === 'weekly')).toHaveLength(3)
    expect(compareEntriesOf(lib, 2).some((e) => e.template === 'weekly_rotation')).toBe(true)
    expect(lib.find((t) => t.id === 'ma_200')?.builtIn).toBe('tw50-200d-filter')
    // The 120-day filter is a starter of its own, not in comparisons.
    expect(lib.find((t) => t.id === 'tw50-120d-filter')).toMatchObject({ params: { fast: 1, slow: 120, atrStop: 0 }, inCompare: false })
  })

  it('adds rotation only with two or more symbols and never a written plan', () => {
    const lib = builtInLibrary({ keepFailed: true })
    expect(compareEntriesOf(lib, 1).some((e) => e.template === 'momentum_rotation')).toBe(false)
    expect(compareEntriesOf(lib, 3).some((e) => e.template === 'momentum_rotation')).toBe(true)
    expect(compareEntriesOf(lib.map((t) => ({ ...t, inCompare: true })), 3).some((e) => e.template === 'discretionary')).toBe(false)
  })

  it('carries a saved comparison set over', () => {
    const custom = { key: 'rsi-x', label: 'RSI 3', template: 'rsi_reversion' as const, params: { rsiDays: 3 }, role: 'signal' as const }
    const lib = defaultLibrary([DEFAULT_COMPARE_SET[2], custom])
    // 唐奇安 failed validation (附錄 I S5): it leaves the comparison.
    expect(compareEntriesOf(lib, 1).map((e) => e.key)).toEqual(['rsi-x'])
  })

  it('restores only what is missing and keeps edits', () => {
    const lib = builtInLibrary().filter((t) => t.id !== 'donchian').map((t) => (t.id === 'ma_200' ? { ...t, name: '我的 200 日線' } : t))
    const back = restoreBuiltIns(lib)
    expect(back.find((t) => t.id === 'donchian')).toBeDefined()
    expect(back.find((t) => t.id === 'ma_200')?.name).toBe('我的 200 日線')
    expect(back).toHaveLength(builtInLibrary().length)
  })

  it('leaves failed templates out of comparisons, once for a saved library', () => {
    const lib = builtInLibrary()
    expect(lib.find((t) => t.id === 'chip_flow')?.inCompare).toBe(false)
    expect(lib.find((t) => t.id === 'buy_hold')?.inCompare).toBe(true)
    // A library saved before validation: failed ones unticked, the rest kept.
    const saved = builtInLibrary({ keepFailed: true }).map(({ validationSeen: _seen, ...t }) => t)
    const after = untickFailed(saved)
    expect(after.find((t) => t.id === 'chip_flow')?.inCompare).toBe(false)
    expect(after.find((t) => t.id === 'buy_hold')?.inCompare).toBe(true)
    // Ticked again by the trader: it stays.
    const again = after.map((t) => (t.id === 'chip_flow' ? { ...t, inCompare: true } : t))
    expect(untickFailed(again).find((t) => t.id === 'chip_flow')?.inCompare).toBe(true)
  })

  it('finds the validation of a card from its template and parameters', () => {
    expect(cardProfile({ template: 'chip_flow', params: { flowDays: 20, trendDays: 0, atrStop: 0 } })?.status).toBe('未通過')
    expect(cardProfile({ template: 'ma_cross', params: { fast: 7, slow: 33, atrStop: 1 } })?.status).toBe('未通過')
    expect(cardProfile({ template: 'low_vol_rotation', params: { volDays: 250, topK: 10 } })?.status).toBe('有效')
  })

  it('makes a card on the compared symbol when the entry has none', () => {
    const t = builtInLibrary().find((x) => x.id === 'buy_hold')!
    expect(cardFromTemplate(t, ['TW:2330'], 1)).toMatchObject({ name: '買進持有・2330', symbols: ['TW:2330'], status: 'dev' })
  })
})

describe('withCompareSet', () => {
  it('saves new parameters, unticks and additions', () => {
    const lib = builtInLibrary({ keepFailed: true })
    const entries = compareEntriesOf(lib, 1).map((e) => (e.key === 'donchian' ? { ...e, params: { ...e.params, entryDays: 40 } } : e))
    const extra = { key: 'rsi-x', label: 'RSI 3', template: 'rsi_reversion' as const, params: { rsiDays: 3 }, role: 'signal' as const }
    const next = withCompareSet(lib, [...entries, extra], ['ma_cross'])
    expect(next.find((t) => t.id === 'donchian')?.params.entryDays).toBe(40)
    expect(next.find((t) => t.id === 'ma_cross')?.inCompare).toBe(false)
    expect(next.at(-1)).toMatchObject({ id: 'rsi-x', name: 'RSI 3', inCompare: true })
  })

  it('sorts every template into one category', () => {
    const lib = builtInLibrary()
    const cats = new Set(lib.map(libraryCategory))
    expect([...cats].sort()).toEqual(['benchmark', 'daily', 'discretionary', 'failed', 'weekly'])
    // Weekly templates that failed validation sit under 未通過驗證.
    expect(lib.filter((t) => libraryCategory(t) === 'weekly' || (libraryCategory(t) === 'failed' && t.cadence === 'weekly'))).toHaveLength(WEEKLY_COMPARE_SET.length)
    expect(libraryCategory(lib.find((t) => t.builtIn === 'low-vol-top10')!)).toBe('daily')
    expect(libraryCategory(lib.find((t) => t.builtIn === 'v-revenue-drift')!)).toBe('failed')
    expect(libraryCategory({ ...lib[0], builtIn: undefined })).toBe('mine')
    expect(libraryCategory(lib.find((t) => t.template === 'dca')!)).toBe('benchmark')
  })
})
