import { describe, expect, it } from 'vitest'
import { createDefaultInvestmentPolicy } from '../storage/schema'
import type { StockHealth } from '../research/fundamentals'
import { daysBefore, rebalanceDates, revenueAvailable, statementAvailable, statementDeadline } from './calendar'
import { isCommonStock, rankByTradeValue } from './universe'
import { prepareSeries, trendAt, type RawStock } from './data'
import { fundamentalsAt, type Fundamentals } from './pointInTime'
import { H1_MAIN, hypothesis1, percentiles, wholeList, type Context, type RebalanceLog } from './hypothesis1'
import { hypothesis2, type H2Log } from './hypothesis2'
import { simulate } from './portfolio'
import { excessInterval, statsBetween } from './evaluate'
import { FEE_RATE, TAX_RATE } from './spec'

const policy = createDefaultInvestmentPolicy()

// Weekdays from `start`, n of them.
function weekdays(start: string, n: number): string[] {
  const out: string[] = []
  const d = new Date(`${start}T00:00:00Z`)
  while (out.length < n) {
    if (d.getUTCDay() % 6 !== 0) out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

function rawStock(code: string, dates: string[], closes: number[], opens = closes): RawStock {
  return {
    code,
    industry: '',
    prices: dates.map((date, i) => ({ date, open: opens[i], max: Math.max(opens[i], closes[i]), min: Math.min(opens[i], closes[i]), close: closes[i], Trading_Volume: 1 }) as never),
    dividends: [],
    per: [],
    income: [],
    balance: [],
    cashflow: [],
    revenue: [],
  }
}

describe('when data could be known', () => {
  it('waits for the later financial-industry deadlines', () => {
    expect(['2020-03-31', '2020-06-30', '2020-09-30', '2020-12-31'].map(statementDeadline)).toEqual(['2020-05-30', '2020-08-31', '2020-11-29', '2021-03-31'])
    expect(statementAvailable('2020-06-30', '2020-08-31')).toBe(false)
    expect(statementAvailable('2020-06-30', '2020-09-01')).toBe(true)
  })

  it('takes monthly revenue after the 10th of the announcement month', () => {
    expect(revenueAvailable('2020-09-01', '2020-09-10')).toBe(false)
    expect(revenueAvailable('2020-09-01', '2020-09-11')).toBe(true)
  })

  it('rebalances on the first trading day after each deadline', () => {
    const cal = weekdays('2020-03-25', 200)
    expect(rebalanceDates(cal, '2020-04-01', '2020-12-31')).toEqual(['2020-04-01', '2020-06-01', '2020-09-01', '2020-11-30'])
    expect(daysBefore(cal, '2020-04-01', 3)).toEqual(['2020-03-27', '2020-03-30', '2020-03-31'])
  })
})

describe('the point-in-time list', () => {
  it('keeps four-digit common stocks only', () => {
    expect(['2330', '0050', '9105', '2881A', '9910'].filter((c) => isCommonStock(c, c === '9105' ? '泰金寶-DR' : 'x'))).toEqual(['2330', '9910'])
  })

  it('ranks by average trading value, a missing day counting as zero', () => {
    const days = [
      { date: 'a', rows: { '1101': [100, 1], '2330': [50, 1] } as Record<string, [number, number]> },
      { date: 'b', rows: { '2330': [60, 1], '2317': [70, 1] } as Record<string, [number, number]> },
    ]
    expect(rankByTradeValue(days)).toEqual(['2330', '1101', '2317'])
  })
})

describe('percentiles', () => {
  it('spreads 0–100 and shares ties', () => {
    expect(percentiles([3, 1, null, 2, 2])).toEqual([100, 0, null, 50, 50])
  })
})

describe('the statements a decision may use', () => {
  // Five years of quarters, EPS 1 a quarter; the 2020-06-30 quarter is
  // only usable after 2020-08-31.
  const quarters: string[] = []
  for (let y = 2016; y <= 2020; y++) for (const m of ['03-31', '06-30', '09-30', '12-31']) quarters.push(`${y}-${m}`)
  const rows = (type: string, value: number) => quarters.map((date) => ({ date, type, value }))
  const raw: RawStock = {
    ...rawStock('1234', ['2020-08-28'], [40]),
    income: [...rows('EPS', 1), ...rows('Revenue', 100), ...rows('GrossProfit', 30), ...rows('IncomeAfterTaxes', 10), ...rows('OperatingIncome', 15)],
    balance: [...rows('TotalAssets', 400), ...rows('Equity', 200), ...rows('Liabilities', 200)],
  }
  it('uses the last quarter past its deadline', () => {
    expect(fundamentalsAt(raw, '2020-08-31', 40, policy).quarter).toBe('2020-03-31')
    expect(fundamentalsAt(raw, '2020-09-01', 40, policy).quarter).toBe('2020-06-30')
  })
  it('computes gross profitability from four quarters', () => {
    expect(fundamentalsAt(raw, '2020-09-01', 40, policy).grossProfitability).toBeCloseTo(120 / 400)
  })
})

describe('simulate', () => {
  const dates = ['2020-01-02', '2020-01-03', '2020-01-06']
  const s = prepareSeries(rawStock('1101', dates, [11, 12, 13], [10, 12, 14]))
  const series = new Map([['1101', s]])

  it('buys at the open with the fee and sells with fee and tax', () => {
    const r = simulate(dates, series, 1000, (v) =>
      v.date === '2020-01-02' ? [{ side: 'buy', code: '1101', amount: 'split', reason: '' }] : v.date === '2020-01-06' ? [{ side: 'sell', code: '1101', fraction: 1, reason: '' }] : [],
    )
    const units = 1000 / (1 + FEE_RATE) / 10
    expect(r.equity[0]).toBeCloseTo(units * 11)
    expect(r.equity[1]).toBeCloseTo(units * 12)
    expect(r.equity[2]).toBeCloseTo(units * 14 * (1 - FEE_RATE - TAX_RATE))
    expect(r.trades).toHaveLength(1)
    expect(r.trades[0].pnl).toBeCloseTo(units * 14 * (1 - FEE_RATE - TAX_RATE) - 1000)
  })

  it('sells a stock that stopped trading at its last close', () => {
    const cal = [...dates, '2020-01-07']
    const r = simulate(cal, series, 1000, (v) => (v.date === '2020-01-02' ? [{ side: 'buy', code: '1101', amount: 'split', reason: '' }] : []))
    const units = 1000 / (1 + FEE_RATE) / 10
    expect(r.equity[3]).toBeCloseTo(units * 13 * (1 - FEE_RATE - TAX_RATE))
    expect(r.fills.at(-1)?.reason).toBe('下市')
  })
})

// Fundamentals stubbed into the cache: health fields the rules read.
function stub(code: string, date: string, f: Omit<Partial<Fundamentals>, 'health'> & { health?: Partial<StockHealth> | null }): [string, Fundamentals] {
  const health = f.health === null ? null : ({ asOf: '2020-03-31', isFinancial: false, epsTtm: 1, roe: 10, redFlags: [], fScore: { score: 5, items: [] }, ...f.health } as StockHealth)
  return [`${code}|${date}`, { date, valuation: { pe: null, pb: null, dividendYield: null, years: 5 }, lynch: 'stalwart', rating: null, fair: null, buyPrice: null, grossProfitability: 0.2, revenueYoy3: 5, revenueYoyPrev3: 0, quarter: '2020-03-31', revenueMonth: '2020-08', ...f, health } as Fundamentals]
}

describe('假設一 rules', () => {
  // Six stocks, a portfolio of 2, hold line 3, one swap a quarter.
  const dates = weekdays('2020-01-02', 10)
  const codes = ['1001', '1002', '1003', '1004', '1005', '1006']
  const series = new Map(codes.map((c) => [c, prepareSeries(rawStock(c, dates, dates.map(() => 10)))]))
  const config = { ...H1_MAIN, size: 2, hold: 3, maxSwap: 1, factors: ['quality' as const] }
  const [d1, d2] = [dates[1], dates[5]]
  // ROE sets the quality rank: higher is better.
  const roe = (order: string[]) => order.map((c, i) => ({ c, roe: 100 - i }))
  const cache = new Map<string, Fundamentals>([
    ...roe(codes).map(({ c, roe }) => stub(c, d1, { health: { roe, isFinancial: true } })),
    // Next quarter 1006 has a loss and is left out, so 1001 ranks 4th (out
    // of the hold line) and 1002 3rd (inside it).
    ...roe(['1003', '1004', '1002', '1006', '1001', '1005']).map(({ c, roe }) => stub(c, d2, { health: { roe, isFinancial: true, epsTtm: c === '1006' ? -1 : 1 } })),
  ])
  const ctx: Context = { series, lists: { [d1]: codes, [d2]: codes }, rebalances: [d1, d2], policy, cache }

  it('buys the top names, then swaps only what left the hold line', () => {
    const logs: RebalanceLog[] = []
    simulate(dates, series, 1000, hypothesis1(ctx, config, logs))
    expect(logs[0].buys).toEqual(['1001', '1002'])
    expect(logs[1].sells.map((s) => s.code)).toEqual(['1001'])
    // 1002 kept (3rd, inside the hold line); the free slot goes to the best not held.
    expect(logs[1].buys).toEqual(['1003'])
  })

  it('the whole-list benchmark holds every stock', () => {
    const r = simulate(dates, series, 1000, wholeList({ ...ctx, lists: { [d1]: codes.slice(0, 3), [d2]: codes.slice(1, 4) } }))
    expect(r.fills.filter((f) => f.side === 'buy').map((f) => f.code)).toEqual(['1001', '1002', '1003', '1004'])
    expect(r.fills.filter((f) => f.side === 'sell').map((f) => f.code)).toEqual(['1001'])
  })
})

describe('假設二 rules', () => {
  // 150 days falling from 100 to 60, then rising back to 100.
  const dates = weekdays('2020-01-02', 300)
  const closes = dates.map((_, i) => (i < 150 ? 100 - (40 * i) / 149 : 60 + (40 * (i - 150)) / 149))
  const s = prepareSeries(rawStock('2001', dates, closes))
  const series = new Map([['2001', s]])
  const fair = { method: 'pe' as const, growthPercent: 0, multiples: [10, 15, 20] as [number, number, number], bear: 60, base: 90, bull: 120 }
  const cache = new Map(dates.map((d) => stub('2001', d, { fair, buyPrice: 67.5, rating: { overall: 'caution', dimensions: [], goodCount: 0, warnCount: 0 } })))
  const ctx: Context = { series, lists: { [dates[0]]: ['2001'] }, rebalances: [dates[0]], policy, cache }

  it('waits for the trend after the price was cheap, then buys once', () => {
    const logs: H2Log[] = []
    simulate(dates, series, 1000, hypothesis2(ctx, dates, 'trend', logs))
    const buy = logs.find((l) => l.side === 'buy')!
    const i = dates.indexOf(buy.date) - 1
    // Cheap (≤ 67.5) within 60 days, trend no longer down, still ≤ 90.
    expect(closes[i]).toBeLessThanOrEqual(90)
    expect(trendAt(s, i).trendDown).toBe(false)
    expect(trendAt(s, i - 1).trendDown).toBe(true)
    expect(logs.filter((l) => l.side === 'buy')).toHaveLength(1)
  })

  it('decides the same on truncated data (no look-ahead)', () => {
    const full: H2Log[] = []
    simulate(dates, series, 1000, hypothesis2(ctx, dates, 'trend', full))
    const cut = dates[230]
    const short = dates.filter((d) => d <= cut)
    const cutSeries = new Map([['2001', prepareSeries(rawStock('2001', short, closes.slice(0, short.length)))]])
    const part: H2Log[] = []
    simulate(short, cutSeries, 1000, hypothesis2({ ...ctx, series: cutSeries }, short, 'trend', part))
    expect(part).toEqual(full.filter((l) => l.date <= cut))
  })
})

describe('excessInterval', () => {
  it('centres on the mean daily excess, annualised', () => {
    const a = Array.from({ length: 500 }, (_, i) => 0.001 + (i % 2 ? 0.01 : -0.01))
    const b = a.map((x) => x - 0.0004)
    const ci = excessInterval(a, b)
    expect(ci.mean).toBeCloseTo(0.0004 * 252)
    expect(ci.lo).toBeCloseTo(0.0004 * 252)
  })
})

describe('statsBetween', () => {
  it('starts from the last close before the period, so its first day counts', () => {
    const r = { dates: ['2018-12-28', '2019-01-02', '2019-12-31'], equity: [100, 110, 132], flows: [0, 0, 0], index: [1, 1.1, 1.32], invested: [true, true, true], trades: [] }
    expect(statsBetween(r, '2019-01-01', '2019-12-31')?.totalReturn).toBeCloseTo(0.32)
  })
})
