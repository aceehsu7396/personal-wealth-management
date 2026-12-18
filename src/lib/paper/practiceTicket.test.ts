import { afterEach, describe, expect, it } from 'vitest'
import type { PaperAccount } from '../storage/schema'
import type { TradeCheck } from '../calculations/tradeCheck'
import { setClosedDays } from '../market/tradingCalendar'
import { objections, practiceEvents, practicePlan, practicePrompt, practiceReminders, tradesThisWeek, weeklyLimit, weekStart } from './practiceTicket'

afterEach(() => setClosedDays([]))

const account = (over: Partial<PaperAccount> = {}): PaperAccount => ({ id: 'c', name: 'C', market: 'TW', initialCash: 0, cash: 0, positions: [], orders: [], equityHistory: [], signalLog: [], createdAt: '', ...over })
const check = (over: Partial<TradeCheck> = {}): TradeCheck => ({
  atr: 77.62,
  stopAtr: 2.5,
  reward: 2,
  shares: 10,
  value: 21_250,
  roundTrip: 104,
  costShareOfRisk: 0.05,
  volatility: 0.36,
  high52: 2581,
  low52: 1398,
  turnover: 8e10,
  odds: { starts: 1000, target: 0.04, stop: 0.1, expiry: 0.86, mean: 0.017, median: 0, p5: -0.09, p95: 0.1, worst: -0.1 },
  ...over,
})

describe('the C rule’s prices', () => {
  it('puts the stop 2.5 ATRs down on a valid tick, sizes 2,000 of risk and aims at 2R', () => {
    // 台積電 2026-12-18: close 2125, ATR 77.62 → 1930.95, ticks of 5 → 1935.
    const tsmc = practicePlan('2330', 2125, 77.62, '2026-12-18')
    expect(tsmc).toMatchObject({ symbol: 'TW:2330', entry: 2125, stop: 1935, shares: 10, target: 2505 })
    // 富邦金: 128.5, ATR 6.26 → 112.85, ticks of 0.5 → 113.
    const fubon = practicePlan('2881', 128.5, 6.26, '2026-12-18')
    expect(fubon).toMatchObject({ stop: 113, shares: 129, target: 159.5 })
  })

  it('holds for 20 trading days on the market calendar', () => {
    setClosedDays(['2027-01-01'])
    // From Fri 12/18: 20 weekdays, skipping New Year's Day → 2027-01-18.
    expect(practicePlan('2330', 2125, 77.62, '2026-12-18').until).toBe('2027-01-18')
  })
})

describe('the holding period’s dates', () => {
  it('allows the monthly revenue and avoids statements, conferences and ex-dividend dates', () => {
    const company = [
      { date: '2027-01-14', kind: 'conference' as const, ticker: '2330', title: '法說會', source: 'x' },
      { date: '2027-01-14', kind: 'conference' as const, ticker: '2317', title: '法說會', source: 'x' },
    ]
    const events = practiceEvents('2330', '2026-12-18', '2027-01-18', ['2027-01-05'], company)
    expect(events.map((e) => [e.date, e.blocks])).toEqual([
      ['2027-01-05', true],
      ['2027-01-10', false],
      ['2027-01-14', true],
    ])
  })
})

describe('the reasons not to trade', () => {
  const plan = practicePlan('2330', 2125, 77.62, '2026-12-18')
  const today = '2026-12-18'

  it('stops the order on a blocking date, a full week, a position held or too little cash', () => {
    const buy = (id: string, createdAt: string) => ({ id, createdAt, symbol: 'TW:2881', name: '', side: 'buy' as const, type: 'limit' as const, price: 100, shares: 1, status: 'open' as const, reason: '' })
    const busy = account({ orders: [buy('1', '2026-12-14T06:40:00Z'), buy('2', '2026-12-16T06:40:00Z'), buy('3', '2026-12-17T06:40:00Z')] })
    const list = objections(plan, check(), [{ date: '2027-01-14', what: '法說會', blocks: true }], { account: busy, today, cash: 5_000 })
    const blocks = list.filter((o) => o.level === 'block').map((o) => o.text)
    expect(blocks.some((t) => t.includes('法說會'))).toBe(true)
    expect(blocks.some((t) => t.includes('最多 3 筆'))).toBe(true)
    expect(blocks.some((t) => t.includes('只剩'))).toBe(true)
  })

  it('asks for an answer when the target is rarely reached, and lets a clean trade through', () => {
    const list = objections(plan, check(), [], { account: account(), today, cash: 100_000 })
    expect(list.every((o) => o.level === 'answer')).toBe(true)
    expect(list.map((o) => o.text).join('')).toContain('先到目標只有 4%')
    expect(objections(plan, check({ odds: null }), [], { account: account(), today, cash: 100_000 })).toEqual([])
  })

  it('counts this week’s buys from Monday, and uses two a week in the leave’s first two months', () => {
    expect(weekStart('2026-12-18')).toBe('2026-12-14')
    const a = account({ orders: [{ id: '1', createdAt: '2026-12-11T06:40:00Z', symbol: 'TW:1', name: '', side: 'buy', type: 'limit', price: 1, shares: 1, status: 'filled', reason: '' }] })
    expect(tradesThisWeek(a, '2026-12-18')).toBe(0)
    expect(weeklyLimit('2026-12-18', '2027-02-01')).toBe(3)
    expect(weeklyLimit('2027-03-15', '2027-02-01')).toBe(2)
    expect(weeklyLimit('2027-04-06', '2027-02-01')).toBe(3)
  })

  it('writes the plan and answers out for Claude Code', () => {
    const text = practicePrompt('台積電', { plan, check: check(), events: [], objections: [{ level: 'answer', text: '多半到期' }] }, ['照規則練'])
    expect(text).toContain('進場限價 2125')
    expect(text).toContain('我的回應：照規則練')
  })
})

describe('after the buy', () => {
  const bought = (until: string) =>
    account({
      positions: [{ symbol: 'TW:2330', name: '台積電', shares: 10, avgCost: 2125, lastPrice: 2150, lastPriceDate: '2026-12-21', stopLoss: 1935, openedAt: '2026-12-21' }],
      orders: [{ id: '1', createdAt: '2026-12-18T06:40:00Z', symbol: 'TW:2330', name: '台積電', side: 'buy', type: 'limit', price: 2125, shares: 10, status: 'filled', reason: '', practice: { target: 2505, until, answers: [] } }],
    })

  it('asks for the target’s sell until one is open, then the time exit after the period', () => {
    expect(practiceReminders(bought('2027-01-18'), '2026-12-21')).toEqual([expect.objectContaining({ kind: 'target', price: 2505, shares: 10 })])
    const withSell = bought('2027-01-18')
    withSell.orders.push({ id: '2', createdAt: '2026-12-21T07:00:00Z', symbol: 'TW:2330', name: '台積電', side: 'sell', type: 'limit', price: 2505, shares: 10, status: 'open', reason: '' })
    expect(practiceReminders(withSell, '2026-12-22')).toEqual([])
    expect(practiceReminders(withSell, '2027-01-19')).toEqual([expect.objectContaining({ kind: 'expire' })])
  })
})
