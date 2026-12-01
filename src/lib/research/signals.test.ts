import { describe, expect, it } from 'vitest'
import sample from './__fixtures__/finmind-sample.json'
import { createDefaultInvestmentPolicy, type StockThesis } from '../storage/schema'
import type { ThesisEvaluation } from '../calculations/thesisScoring'
import type { MacroAssessment } from '../calculations/macroRegime'
import { technicalSnapshot, type TechnicalSnapshot } from './technical'
import type { PriceRow } from './etfProfile'
import { batchShares, buildSignals, buyDistanceOf, heldPositionOf, stopLossOf, type HeldPosition, type PriceLevel, type SignalAction, type SignalReport } from './signals'

const policy = createDefaultInvestmentPolicy()

describe('technicalSnapshot', () => {
  const rows = (sample as unknown as Record<string, Record<string, unknown[][]>>)['0050'].prices.map(
    ([date, open, max, min, close, money]) => ({ date, open, max, min, close, Trading_money: money }) as PriceRow,
  )

  it('reads 0050 through its 2025 split', () => {
    const t = technicalSnapshot(rows)!
    const last = rows[rows.length - 1]
    expect(t.date).toBe(last.date)
    expect(t.close).toBe(last.close)
    // Averages are on the post-split scale, near the current price.
    for (const v of [t.sma20, t.sma60, t.sma120, t.sma200]) expect(Math.abs(v! / t.close - 1)).toBeLessThan(0.3)
    expect(t.rsi14!).toBeGreaterThan(0)
    expect(t.rsi14!).toBeLessThan(100)
    expect(t.atr14!).toBeGreaterThan(0)
    expect(t.atr14! / t.close).toBeLessThan(0.1)
    expect(t.high55!).toBeGreaterThanOrEqual(t.low20! * 0.8)
    expect(t.ret12m).not.toBeNull()
  })

  it('needs at least 25 sessions', () => {
    expect(technicalSnapshot(rows.slice(-10))).toBeNull()
  })
})

function tech(overrides: Partial<TechnicalSnapshot> = {}): TechnicalSnapshot {
  return {
    date: '2026-10-23',
    close: 950,
    sma20: 960,
    sma60: 940,
    sma120: 900,
    sma200: 850,
    high55: 1000,
    low20: 920,
    rsi14: 50,
    atr14: 20,
    ret6m: 5,
    ret12m: 15,
    cross: null,
    ...overrides,
  }
}

function thesis(overrides: Partial<StockThesis> = {}, t: Partial<TechnicalSnapshot> = {}): StockThesis {
  return {
    id: 't1',
    ticker: '2330',
    name: '台積電',
    market: 'TW',
    kind: 'stock',
    fairValueBear: 700,
    fairValueBase: 1200,
    fairValueBull: 1600,
    currentPrice: 950,
    verdict: 'invest',
    auto: { stock: { redFlags: [] }, technical: tech({ close: overrides.currentPrice ?? 950, ...t }) },
    ...overrides,
  } as unknown as StockThesis
}

// Buy price 1000 (base 1200, 1/6 margin), position cap 8%.
const evaluation = { buyPrice: 1000, positionCapPercent: 8, targetPositionPercent: 6, rating: { overall: 'strong' } } as unknown as ThesisEvaluation
const macroOk = { stance: 'neutral', satelliteNewPositionsAllowed: true, actionNote: '' } as MacroAssessment
const macroBad = { stance: 'headwind', satelliteNewPositionsAllowed: false, actionNote: '' } as MacroAssessment

function run(th: StockThesis, opts: { macro?: MacroAssessment | null; holding?: HeldPosition | null; ev?: Partial<ThesisEvaluation> } = {}) {
  return buildSignals({
    thesis: th,
    evaluation: { ...evaluation, ...opts.ev },
    macro: opts.macro === undefined ? macroOk : opts.macro,
    holding: opts.holding ?? null,
    totalValueTwd: 10_000_000,
    policy,
  })
}

describe('stock entry rules', () => {
  it('buys the first batch in the buy zone and lists the ladder', () => {
    const r = run(thesis())
    expect(r.action).toBe('buy')
    expect(r.levels.map((l) => l.key)).toEqual(['exit', 'trim', 'batch1', 'batch2', 'stop', 'batch3'])
    const byKey = Object.fromEntries(r.levels.map((l) => [l.key, l]))
    expect(byKey.batch1.price).toBe(1000)
    expect(byKey.batch2.price).toBe(900)
    expect(byKey.batch3.price).toBe(700)
    expect(byKey.trim.price).toBe(1600)
    expect(byKey.exit.price).toBe(1920)
    expect(byKey.stop.price).toBe(900)
    expect(byKey.batch1.distancePercent).toBeCloseTo(5.3, 1)
    // Sorted from the highest price down.
    expect(r.levels.map((l) => l.price)).toEqual([...r.levels.map((l) => l.price)].sort((a, b) => b - a))
    expect(r.suggestedShares).toBeGreaterThan(0)
  })

  it('accelerates below the bear value', () => {
    expect(run(thesis({ currentPrice: 650 })).headline).toContain('加速')
  })

  it('only buys one batch while still breaking down', () => {
    const r = run(thesis({ currentPrice: 950 }, { sma20: 880, sma120: 990, low20: 960 }))
    expect(r.action).toBe('buy')
    expect(r.headline).toContain('只買第 1 批')
  })

  it('waits above the buy price, avoids above the bull value', () => {
    const wait = run(thesis({ currentPrice: 1100 }))
    expect(wait.action).toBe('wait')
    expect(wait.headline).toContain('9.1%')
    expect(run(thesis({ currentPrice: 1700 })).action).toBe('avoid')
  })

  it('follows the verdict and the macro stance', () => {
    // The advice is objective: every verdict, or none, gives the same answer.
    for (const price of [650, 950, 1100, 1700]) {
      const base = run(thesis({ currentPrice: price }))
      for (const verdict of ['watch', 'pass', undefined] as const) {
        const r = run(thesis({ currentPrice: price, verdict }))
        expect(r.action).toBe(base.action)
        expect(r.headline).toBe(base.headline)
      }
    }
    const headwind = run(thesis(), { macro: macroBad })
    expect(headwind.action).toBe(run(thesis()).action)
    expect(headwind.reasons.some((r) => r.includes('總經逆風'))).toBe(true)
    expect(headwind.signals.find((s) => s.key === 'macro')!.tone).toBe('bear')
  })
})

describe('every advice says why', () => {
  it('says why it waits in the buy zone: a weak health check', () => {
    const weak = { rating: { overall: 'weak', dimensions: [{ label: '品質', tone: 'warn' }, { label: '成長', tone: 'warn' }, { label: '估值', tone: 'good' }] } } as never
    const zone = run(thesis(), { ev: weak })
    expect(zone.action).toBe('wait')
    expect(zone.headline).toContain('已進入買進區')
    expect(zone.headline).toContain('體檢偏弱')
    expect(zone.reasons.some((r) => r.includes('未達標：品質、成長'))).toBe(true)
    expect(zone.reasons.some((r) => r.includes('價值陷阱'))).toBe(true)
    expect(zone.suggestedShares).toBeNull()
    expect(run(thesis({ currentPrice: 650 }), { ev: weak }).headline).toContain('強力買進區')
    // Above the buy zone it waits for the price, as for any card.
    const above = run(thesis({ verdict: undefined, currentPrice: 1100 }))
    expect(above.headline).toContain('9.1%')
    expect(above.headline).not.toContain('結論')
  })

  it('names what is missing when it cannot price the card', () => {
    const r = run(thesis({ fairValueBull: 0 }))
    expect(r.headline).toContain('樂觀合理價')
    expect(r.reasons.length).toBeGreaterThan(0)
  })

  it('gives reasons for every stock action', () => {
    const held = (avgCost: number, weightPercent = 3): HeldPosition => ({ shares: 1000, avgCost, weightPercent })
    const cases = [
      run(thesis()),
      run(thesis({ currentPrice: 650 })),
      run(thesis({ currentPrice: 1100 })),
      run(thesis({ currentPrice: 1700 })),
      run(thesis({ currentPrice: 2000 }), { holding: held(900) }),
      run(thesis({ currentPrice: 1650 }), { holding: held(900) }),
      run(thesis({ currentPrice: 950 }), { holding: held(900) }),
      run(thesis({ currentPrice: 1200 }), { holding: held(1000) }),
    ]
    expect(new Set(cases.map((c) => c.action))).toEqual(new Set(['buy', 'wait', 'avoid', 'exit', 'trim', 'add', 'hold']))
    for (const c of cases) expect(c.reasons.length, `${c.action}: ${c.headline}`).toBeGreaterThan(0)
  })

  it('gives the trend numbers for every ETF action', () => {
    const etf = (verdict: StockThesis['verdict'], t: Partial<TechnicalSnapshot>) => run(thesis({ kind: 'etf', verdict } as Partial<StockThesis>, t))
    const noVerdict = etf(undefined, {})
    expect(noVerdict.action).toBe(etf('invest', {}).action)
    for (const r of [noVerdict, etf('invest', { close: 850, ret12m: -5 }), etf('invest', { close: 850, ret12m: 5 })]) {
      expect(r.reasons.some((x) => x.includes('120 日線') && x.includes('12 個月報酬'))).toBe(true)
    }
  })
})

describe('held position rules', () => {
  const held = (avgCost: number, weightPercent = 3): HeldPosition => ({ shares: 1000, avgCost, weightPercent })

  it('exits, trims, adds and holds by price', () => {
    expect(run(thesis({ currentPrice: 2000 }), { holding: held(900) }).action).toBe('exit')
    expect(run(thesis({ currentPrice: 1650 }), { holding: held(900) }).action).toBe('trim')
    expect(run(thesis({ currentPrice: 950 }), { holding: held(900) }).action).toBe('add')
    expect(run(thesis({ currentPrice: 950 }), { holding: held(900, 8) }).action).toBe('hold')
    expect(run(thesis({ currentPrice: 1200 }), { holding: held(900) }).action).toBe('hold')
    // Your verdict does not move the advice: a pass at a fair price still holds.
    expect(run(thesis({ verdict: 'pass', currentPrice: 1200 }), { holding: held(900) }).action).toBe('hold')
  })

  it('asks for a review on losses, red flags or a broken long trend', () => {
    const loss = run(thesis({ currentPrice: 700 }), { holding: held(1000) })
    expect(loss.action).toBe('review')
    expect(loss.reasons[0]).toContain('30.0%')
    const flagged = thesis({ auto: { stock: { redFlags: [{ key: 'receivables', label: '應收帳款暴增' }] }, technical: tech() } as never })
    expect(run(flagged, { holding: held(900) }).action).toBe('review')
    expect(run(thesis({}, { close: 800, sma200: 850, cross: 'death' }), { holding: held(900) }).action).toBe('review')
  })

  it('matches holdings by ticker', () => {
    const h = (ticker: string, shares: number, avgCost: number) =>
      ({ ticker, shares, avgCost, currentPrice: 1000, currency: 'TWD' }) as never
    const p = heldPositionOf('2330', [h('2330', 100, 800), h('2330.TW', 100, 1000), h('2317', 100, 1)], 1_000_000, 32)!
    expect(p.shares).toBe(200)
    expect(p.avgCost).toBe(900)
    expect(p.weightPercent).toBe(20)
    expect(heldPositionOf('0050', [], 1, 32)).toBeNull()
  })
})

describe('ETF rules', () => {
  const etf = (t: Partial<TechnicalSnapshot>, overrides: Partial<StockThesis> = {}) =>
    thesis({ kind: 'etf', fairValueBear: 0, fairValueBase: 0, fairValueBull: 0, currentPrice: 100, ...overrides }, { close: 100, ...t })

  it('enters with the trend and waits against it', () => {
    expect(run(etf({ sma120: 95, ret12m: 10 })).action).toBe('buy')
    expect(run(etf({ sma120: 105, ret12m: -5 })).action).toBe('wait')
    expect(run(etf({ sma120: 105, ret12m: -5 }), { holding: { shares: 1, avgCost: 90, weightPercent: 1 } }).action).toBe('review')
    expect(run(etf({ sma120: 95, ret12m: 10 }, { verdict: 'pass' })).action).toBe('buy')
    const r = run(etf({ sma120: 95, ret12m: 10 }))
    expect(r.reasons[0]).toContain('定期定額')
    expect(r.suggestedShares).toBeNull()
    expect(r.levels.map((l) => l.key)).toEqual(['stop'])
  })
})

describe('sizing', () => {
  it('takes the smaller of the target share and the risk limit', () => {
    // Target 6% of 10M / 3 = 200,000 → 200 shares at 1000.
    expect(batchShares({ price: 1000, stop: null, targetPercent: 6, totalValueTwd: 10_000_000, policy })!.shares).toBe(200)
    // Risk: 10M × 30% × 1% = 30,000; 30,000 / 300 = 100 shares.
    const tight = batchShares({ price: 1000, stop: 700, targetPercent: 6, totalValueTwd: 10_000_000, policy })!
    expect(tight.shares).toBe(Math.floor((10_000_000 * policy.satellitePercent * policy.riskPerTradePercent) / 10_000 / 300))
    expect(tight.note).toContain('風險')
    expect(stopLossOf(tech({ close: 100, atr14: 4 }))).toBe(90)
  })
})

describe('tranches', () => {
  it('orders the batches by price when the bear value is above the buy price', () => {
    const r = run(thesis({ fairValueBear: 950, currentPrice: 1100 }))
    const batches = r.levels.filter((l) => l.key.startsWith('batch'))
    expect(batches.map((l) => l.price)).toEqual([1000, 950, 900])
    expect(batches[1].label).toContain('悲觀合理價')
  })
})

describe('buy distance', () => {
  const level = (key: PriceLevel['key'], distancePercent: number): PriceLevel => ({ key, label: key, price: 1, distancePercent })
  const report = (action: SignalAction, levels: PriceLevel[] = []): SignalReport => ({
    action,
    headline: '',
    reasons: [],
    levels,
    signals: [],
    stopLoss: null,
    suggestedShares: null,
    sizingNote: null,
    held: false,
    heldShares: null,
    asOf: null,
  })

  it('reads how far a stock still has to fall to its first batch', () => {
    expect(buyDistanceOf(report('wait', [level('batch1', -8.26), level('batch3', -20)]), false)).toEqual({ label: '再跌 8.3%', rank: 8.26, inZone: false, repeatsAction: false })
    expect(buyDistanceOf(report('buy', [level('batch1', 0), level('batch3', -12)]), false)).toEqual({ label: '已進入買進區', rank: 0, inZone: true, repeatsAction: true })
    expect(buyDistanceOf(report('buy', [level('batch1', 30), level('batch3', 2)]), false).label).toBe('強力買進區')
    // In the zone but the verdict is still 觀察: shown, not a reminder.
    expect(buyDistanceOf(report('wait', [level('batch1', 3)]), false)).toMatchObject({ label: '已進入買進區', rank: 0, inZone: false, repeatsAction: false })
  })

  it('handles held positions, ETFs and missing data', () => {
    expect(buyDistanceOf(report('add', [level('batch1', 1)]), false)).toEqual({ label: '可加碼', rank: 0, inZone: true, repeatsAction: true })
    expect(buyDistanceOf(report('trim', [level('batch1', -40)]), false)).toMatchObject({ label: '減碼', inZone: false, repeatsAction: true })
    expect(buyDistanceOf(report('buy'), true)).toEqual({ label: '趨勢轉強，可進場', rank: 0, inZone: true, repeatsAction: true })
    expect(buyDistanceOf(report('wait'), true).rank).toBe(50)
    const missing = buyDistanceOf(report('wait'), false)
    expect(missing.label).toBe('—')
    expect(missing.rank).toBeGreaterThan(50)
  })
})
