import { describe, expect, it } from 'vitest'
import type { Bar } from '../market/priceHistory'
import { runBacktest, symbolStatus, type BacktestInput, type ExtraSeries } from './engine'
import { dataNeedsOf, defaultParams } from './templates'

// The templates of handbook 附錄 I §2.2, the momentum skip and the entry
// filters, on small synthetic series whose answers are worked out by hand.

// Consecutive weekdays from a Monday.
function weekdays(n: number, from: string): string[] {
  const out: string[] = []
  const d = new Date(`${from}T00:00:00Z`)
  while (out.length < n) {
    if (d.getUTCDay() % 6 !== 0) out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

// Bars from closes; each open is the previous close.
function bars(closes: number[], from = '2024-01-01'): Bar[] {
  const dates = weekdays(closes.length, from)
  return closes.map((close, i) => {
    const open = i === 0 ? close : closes[i - 1]
    return { date: dates[i], open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1000 }
  })
}

const free = { feeRate: () => 0, minFee: () => 0, taxRate: () => 0 }
const run = (o: Partial<BacktestInput>) =>
  runBacktest({ template: 'buy_hold', params: {}, data: {}, start: '2000-01-01', end: '2100-01-01', initialCapital: 100_000, costs: free, sizing: { mode: 'equal', riskPercent: 1 }, ...o })

// A path that alternates up and down by `swing` around a slow drift.
const zigzag = (n: number, swing: number, start = 100) => Array.from({ length: n }, (_, i) => start * (1 + (i % 2 === 0 ? swing : -swing)) * (1 + i * 0.0001))

describe('low_vol_rotation', () => {
  it('holds the calmest names, bought at the open after the month end', () => {
    const n = 60
    const data = { 'TW:1111': bars(zigzag(n, 0.03)), 'TW:2222': bars(zigzag(n, 0.005)), 'TW:3333': bars(zigzag(n, 0.01)) }
    const r = run({ template: 'low_vol_rotation', params: { volDays: 10, topK: 2 }, data })
    const firstMonthEnd = data['TW:1111'].findIndex((b, i, a) => a[i + 1] && a[i + 1].date.slice(0, 7) !== b.date.slice(0, 7))
    const bought = [...new Set(r.trades.map((t) => t.symbol))].sort()
    expect(bought).toEqual(['TW:2222', 'TW:3333'])
    expect(r.trades.every((t) => t.entryDate === data['TW:1111'][firstMonthEnd + 1].date)).toBe(true)
  })

  it('ranks only eligible names', () => {
    const n = 60
    const data = { 'TW:1111': bars(zigzag(n, 0.03)), 'TW:2222': bars(zigzag(n, 0.005)), 'TW:3333': bars(zigzag(n, 0.01)) }
    const r = run({ template: 'low_vol_rotation', params: { volDays: 10, topK: 1 }, data, eligible: (s) => s !== 'TW:2222' })
    expect([...new Set(r.trades.map((t) => t.symbol))]).toEqual(['TW:3333'])
  })

  it('with a momentum pool, picks the strongest 12-1 month return among the calmest names', () => {
    // 1111 calmest and flat; 2222 a little less calm, rising; 3333 the
    // strongest riser but far too volatile for a pool of 2.
    const n = 320
    const path = (swing: number, drift: number) => Array.from({ length: n }, (_, i) => 100 * (1 + (i % 2 === 0 ? swing : -swing)) * (1 + i * drift))
    const data = { 'TW:1111': bars(path(0.002, 0.0001)), 'TW:2222': bars(path(0.004, 0.003)), 'TW:3333': bars(path(0.03, 0.006)) }
    const held = (momentumPool: number) => [...new Set(run({ template: 'low_vol_rotation', params: { volDays: 20, topK: 1, momentumPool }, data }).trades.map((t) => t.symbol))]
    expect(held(0)).toEqual(['TW:1111'])
    expect(held(2)).toEqual(['TW:2222'])
    expect(held(3)).toEqual(['TW:3333'])
  })
})

describe('momentum_rotation skipMonths', () => {
  it('measures from N months ago to M months ago', () => {
    // A: strong until the last month, then falls; B: flat, then jumps.
    // Skipping the last month, A ranks first; without the skip, B does.
    const n = 120
    const a = Array.from({ length: n }, (_, i) => (i < 99 ? 100 + i : 199 - (i - 99) * 4))
    const b = Array.from({ length: n }, (_, i) => (i < 99 ? 100 : 100 + (i - 99) * 6))
    const data = { 'TW:1111': bars(a), 'TW:2222': bars(b) }
    const base = { lookbackMonths: 4, topK: 1, absoluteFilter: 0 }
    const last = (skip: number) => run({ template: 'momentum_rotation', params: { ...base, skipMonths: skip }, data }).trades.at(-1)!.symbol
    expect(last(1)).toBe('TW:1111')
    expect(last(0)).toBe('TW:2222')
  })
})

describe('monthly_trend', () => {
  it('decides only on the last trading day of a month', () => {
    // Rises from the start: above its 2-month average from about day 42,
    // but bought only after the first month end past that point.
    const closes = Array.from({ length: 90 }, (_, i) => 100 + i)
    const data = { 'TW:0050': bars(closes) }
    const r = run({ template: 'monthly_trend', params: { months: 2 }, data })
    const b = data['TW:0050']
    const entry = b.findIndex((x) => x.date === r.trades[0].entryDate)
    expect(b[entry - 1].date.slice(0, 7)).not.toBe(b[entry].date.slice(0, 7))
    expect(entry - 1).toBeGreaterThanOrEqual(42)
  })
})

describe('risk_parity', () => {
  it('weights by inverse volatility and rebalances part of a position', () => {
    const n = 80
    const data = { 'TW:0050': bars(zigzag(n, 0.02)), 'TW:00679B': bars(zigzag(n, 0.005)) }
    const r = run({ template: 'risk_parity', params: { volDays: 10 }, data })
    // What is still held at the end: the calmer one about 4 times the value.
    const held = (s: string) => r.trades.filter((t) => t.symbol === s && t.exitReason === 'end').reduce((v, t) => v + t.shares * t.exitPrice, 0)
    expect(held('TW:00679B') / held('TW:0050')).toBeGreaterThan(3)
    expect(r.trades.some((t) => t.exitReason === 'rotation')).toBe(true)
  })
})

describe('trust_flow', () => {
  it('holds while investment trusts net bought over N days', () => {
    const b = bars(Array.from({ length: 12 }, () => 100))
    const trust = Object.fromEntries(b.map((x, i) => [x.date, i < 5 ? -1000 : 2000]))
    const extra: Record<string, ExtraSeries> = { 'TW:2330': { trust } }
    const r = run({ template: 'trust_flow', params: { flowDays: 3, atrStop: 0 }, data: { 'TW:2330': b }, extra })
    // Day 6's 3-day sum (days 4–6) is −1000 + 2000 + 2000 > 0: bought day 7.
    expect(r.trades[0].entryDate).toBe(b[7].date)
  })

  it('needs the trust data', () => {
    expect(dataNeedsOf('trust_flow', {})).toEqual(['trust'])
    expect(dataNeedsOf('ma_cross', { shortRiseMax: 20 })).toEqual(['short'])
    expect(dataNeedsOf('ma_cross', {})).toEqual([])
  })
})

describe('revenue_drift', () => {
  // 28 months of revenue, 2022-01 to 2024-04: flat at 100, then 130 for
  // the last 3 months (YoY +30% vs 0% in the 12 months before them, which
  // each need their own year-ago month): a surprise of 30 points.
  const months = Array.from({ length: 28 }, (_, k) => {
    const y = 2022 + Math.floor(k / 12)
    const m = (k % 12) + 1
    return `${y}-${String(m).padStart(2, '0')}`
  })
  const revenue = months.map((month, k) => {
    const [y, m] = month.split('-').map(Number)
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
    return { month, revenue: k >= 25 ? 130 : 100, availableOn: `${next}-11` }
  })

  it('enters on the first day the revenue is usable, not before', () => {
    const b = bars(Array.from({ length: 80 }, () => 100), '2024-03-04')
    const r = run({ template: 'revenue_drift', params: { surprisePct: 10, atrStop: 0 }, data: { 'TW:2330': b }, extra: { 'TW:2330': { revenue } } })
    // 2024-02 revenue (usable 03-11) would need growth back to 2022-12,
    // whose year-ago month is missing: no decision. 2024-03 revenue is the
    // first with full data (YoY 0/30/30 → 20 points above the 0 before),
    // usable Thursday 04-11; bought at Friday's open.
    expect(r.trades[0].entryDate).toBe('2024-04-12')
  })

  it('explains the reading in the live status', () => {
    const b = bars(Array.from({ length: 80 }, () => 100), '2024-03-04')
    const [st] = symbolStatus('revenue_drift', { surprisePct: 10 }, { 'TW:2330': b }, {}, undefined, { today: b.at(-1)!.date }, { 'TW:2330': { revenue } })
    expect(st.reading).toContain('依 2024-04 月營收')
    expect(st.state).toBe('enter')
    // The surprise, for ranking entries when an account holds only a few.
    expect(st.score).toBeGreaterThanOrEqual(10)
  })
})

describe('earnings_drift', () => {
  it('uses a quarter only after its deadline, and needs 13 quarters', () => {
    // 13 quarters, 2021Q1–2024Q1: EPS grows by 0.1 a quarter, with the
    // year-on-year difference wobbling (0.3 / 0.5); the last jumps by 2.
    const quarterEnds = ['03-31', '06-30', '09-30', '12-31']
    const deadlines: Record<string, string> = { '03-31': '05-30', '06-30': '08-31', '09-30': '11-29', '12-31': '03-31' }
    const eps = Array.from({ length: 13 }, (_, k) => {
      const y = 2021 + Math.floor(k / 4)
      const qe = quarterEnds[k % 4]
      const dl = deadlines[qe]
      const dy = qe === '12-31' ? y + 1 : y
      const next = new Date(`${dy}-${dl}T00:00:00Z`)
      next.setUTCDate(next.getUTCDate() + 1)
      const value = k === 12 ? 5 : 1 + k * 0.1 + (k % 2) * 0.05
      return { quarter: `${y}-${qe}`, eps: value, availableOn: next.toISOString().slice(0, 10) }
    })
    const b = bars(Array.from({ length: 70 }, () => 100), '2024-04-01')
    const r = run({ template: 'earnings_drift', params: { sueMin: 1, atrStop: 0 }, data: { 'TW:2330': b }, extra: { 'TW:2330': { eps } } })
    // 2024Q1 is usable from 2024-05-31: decided that Friday, bought Monday.
    expect(r.trades[0].entryDate).toBe('2024-06-03')
  })
})

describe('entry filters', () => {
  // Price crosses above its 3-day average on day 5 (close 104 after 100s).
  const closes = [100, 100, 100, 100, 100, 104, 105, 106, 107, 108, 109, 110]
  const b = bars(closes)
  const margin = (rise: number) => Object.fromEntries(b.map((x, i) => [x.date, i < 5 ? 1000 : 1000 * (1 + rise)]))

  it('skips an entry while the margin balance has risen too fast', () => {
    const params = { ...defaultParams('ma_cross'), fast: 1, slow: 3, atrStop: 0, marginRiseMax: 20 }
    // Day 5 vs day 1 (4 days back, the filter looks 20 back): no data then
    // → not blocked; give the filter a short window via a long series.
    const longBars = bars([...Array.from({ length: 25 }, () => 100), 104, 105, 106])
    const series = (rise: number) => Object.fromEntries(longBars.map((x, i) => [x.date, i < 25 ? 1000 : 1000 * (1 + rise)]))
    const blocked = run({ template: 'ma_cross', params, data: { 'TW:2330': longBars }, extra: { 'TW:2330': { margin: series(0.5) } } })
    const open = run({ template: 'ma_cross', params, data: { 'TW:2330': longBars }, extra: { 'TW:2330': { margin: series(0.1) } } })
    expect(blocked.trades).toHaveLength(0)
    expect(open.trades).toHaveLength(1)
  })

  it('does not block without data, and says why in the live reading', () => {
    const params = { ...defaultParams('ma_cross'), fast: 1, slow: 3, atrStop: 0, marginRiseMax: 20 }
    expect(run({ template: 'ma_cross', params, data: { 'TW:2330': b }, extra: { 'TW:2330': { margin: margin(0.5) } } }).trades).toHaveLength(1)
    const longBars = bars([...Array.from({ length: 25 }, () => 100), 104])
    const series = Object.fromEntries(longBars.map((x, i) => [x.date, i < 25 ? 1000 : 2000]))
    const [st] = symbolStatus('ma_cross', params, { 'TW:2330': longBars }, {}, undefined, undefined, { 'TW:2330': { margin: series } })
    expect(st.state).toBe('wait')
    expect(st.reading).toContain('融資 20 日增加 100%')
  })
})

describe('validation options', () => {
  it('fills at most `slots` names, by priority', () => {
    const flat = Array.from({ length: 12 }, () => 100)
    const up = [100, 100, 100, 100, 100, 104, 105, 106, 107, 108, 109, 110]
    const data = { 'TW:1111': bars(up), 'TW:2222': bars(up), 'TW:3333': bars(flat) }
    const params = { ...defaultParams('ma_cross'), fast: 1, slow: 3, atrStop: 0 }
    const r = run({ template: 'ma_cross', params, data, slots: 1, priority: (s) => (s === 'TW:2222' ? 0 : 1) })
    expect(r.trades.map((t) => t.symbol)).toEqual(['TW:2222'])
    // One slot: about the whole equity.
    expect(r.trades[0].shares * r.trades[0].entryPrice).toBeGreaterThan(90_000)
  })
})

// 附錄 L: both surprises together, and the 0050 200-day filter (with a
// 3-day average here so the hand count stays small).
describe('dual_surprise and the market filter', () => {
  const months = Array.from({ length: 28 }, (_, k) => `${2022 + Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`)
  const revenue = months.map((month, k) => {
    const [y, m] = month.split('-').map(Number)
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
    return { month, revenue: k >= 25 ? 130 : 100, availableOn: `${next}-11` }
  })
  const epsOf = (jump: boolean) => {
    const quarterEnds = ['03-31', '06-30', '09-30', '12-31']
    const deadlines: Record<string, string> = { '03-31': '05-30', '06-30': '08-31', '09-30': '11-29', '12-31': '03-31' }
    return Array.from({ length: 13 }, (_, k) => {
      const y = 2021 + Math.floor(k / 4)
      const qe = quarterEnds[k % 4]
      const next = new Date(`${qe === '12-31' ? y + 1 : y}-${deadlines[qe]}T00:00:00Z`)
      next.setUTCDate(next.getUTCDate() + 1)
      // The last quarter jumps to 5, or falls to 1 (below a year before).
      const value = k === 12 ? (jump ? 5 : 1) : 1 + k * 0.1 + (k % 2) * 0.05
      return { quarter: `${y}-${qe}`, eps: value, availableOn: next.toISOString().slice(0, 10) }
    })
  }
  const b = bars(Array.from({ length: 80 }, () => 100), '2024-03-04')

  it('holds only while both surprises stand', () => {
    // Revenue qualifies from 04-11 (2024-03 data), the 2024Q1 EPS from
    // 05-31: both from Friday 05-31, bought Monday 06-03.
    const both = run({ template: 'dual_surprise', params: { surprisePct: 10, sueMin: 1, atrStop: 0 }, data: { 'TW:2330': b }, extra: { 'TW:2330': { revenue, eps: epsOf(true) } } })
    expect(both.trades.map((t) => t.entryDate)).toEqual(['2024-06-03'])
    // Earnings falling instead: revenue alone is not enough.
    const revOnly = run({ template: 'dual_surprise', params: { surprisePct: 10, sueMin: 1, atrStop: 0 }, data: { 'TW:2330': b }, extra: { 'TW:2330': { revenue, eps: epsOf(false) } } })
    expect(revOnly.trades).toHaveLength(0)
    const [st] = symbolStatus('dual_surprise', { surprisePct: 10, sueMin: 1 }, { 'TW:2330': b }, {}, undefined, { today: b.at(-1)!.date }, { 'TW:2330': { revenue, eps: epsOf(true) } })
    expect(st.reading).toContain('同時成立')
    expect(dataNeedsOf('dual_surprise', defaultParams('dual_surprise'))).toEqual(['revenue', 'eps'])
  })

  it('sells below the market average and buys back when it recovers', () => {
    const dates = b.map((x) => x.date)
    const d = dates.indexOf('2024-06-10')
    // The market rises a point a day, but closes at 50 on 06-10, 11 and 12:
    // below its 3-day average each day (on the 12th, 50 is not above 50).
    const market = bars(dates.map((_, i) => (i >= d && i <= d + 2 ? 50 : 100 + i)), '2024-03-04')
    const r = run({ template: 'earnings_drift', params: { sueMin: 1, atrStop: 0 }, data: { 'TW:2330': b }, extra: { 'TW:2330': { eps: epsOf(true) } }, marketFilter: { bars: market, days: 3 } })
    // Bought 06-03; out at the open after 06-10; back above on 06-13, so
    // the quarter still qualifying buys again at the open of 06-14.
    expect(r.trades.map((t) => [t.entryDate, t.exitDate])).toEqual([
      ['2024-06-03', '2024-06-11'],
      ['2024-06-14', dates.at(-1)],
    ])
  })

  it('sells a stock that did not trade on the day the market broke, at its next open', () => {
    const dates = b.map((x) => x.date)
    const d = dates.indexOf('2024-06-10')
    const market = bars(dates.map((_, i) => (i >= d && i <= d + 2 ? 50 : 100 + i)), '2024-03-04')
    // Suspended on 06-10 (no bar) while the market trades (another stock
    // keeps the day): the break that day still sells it on 06-11.
    const gap = b.filter((x) => x.date !== '2024-06-10')
    const r = run({ template: 'earnings_drift', params: { sueMin: 1, atrStop: 0 }, data: { 'TW:2330': gap, 'TW:1111': b }, extra: { 'TW:2330': { eps: epsOf(true) } }, marketFilter: { bars: market, days: 3 } })
    expect(r.trades.find((t) => t.symbol === 'TW:2330')).toMatchObject({ entryDate: '2024-06-03', exitDate: '2024-06-11' })
  })
})

describe('ma_cross holdAbove', () => {
  it('buys a price already above its average only when told to hold above', () => {
    // Rising every day: the close stays above its 5-day average from the
    // first day both exist, so there is never a cross.
    const b = bars(Array.from({ length: 20 }, (_, i) => 100 + i))
    const waits = run({ template: 'ma_cross', params: { fast: 1, slow: 5, atrStop: 0 }, data: { 'TW:1111': b } })
    expect(waits.trades).toHaveLength(0)
    // Day 5 (the first with yesterday's average too) decides; bought the next open.
    const holds = run({ template: 'ma_cross', params: { fast: 1, slow: 5, atrStop: 0, holdAbove: 1 }, data: { 'TW:1111': b } })
    expect(holds.trades[0].entryDate).toBe(b[6].date)
  })
})
