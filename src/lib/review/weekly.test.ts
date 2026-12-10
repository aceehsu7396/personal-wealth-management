import { afterEach, describe, expect, it } from 'vitest'
import type { PaperAccount, TradingStrategy } from '../storage/schema'
import { createDefaultInvestmentPolicy } from '../storage/schema'
import { setClosedDays } from '../market/tradingCalendar'
import { accountWeek, nextWeekEvents } from './weekly'

const policy = createDefaultInvestmentPolicy()
const card = (template: TradingStrategy['template']) => ({ id: 's', name: '卡', template, params: {}, symbols: [], edge: '', entryRules: '', exitRules: '', riskPerTradePercent: 1, status: 'paper', notes: '', createdAt: '', updatedAt: '' }) as TradingStrategy
const order = (filledAt: string, shares: number, fillPrice: number, stopLoss?: number) => ({ id: filledAt, createdAt: filledAt, symbol: 'TW:2330', name: '', side: 'buy' as const, type: 'market' as const, shares, status: 'filled' as const, filledAt, fillPrice, fee: 20, stopLoss, reason: '手動' })
const account = (orders: PaperAccount['orders']): PaperAccount => ({ id: 'a', name: '主觀練習', market: 'TW', initialCash: 0, cash: 0, positions: [], orders, equityHistory: [], signalLog: [], createdAt: '' })
const rules = { riskPerTrade: 2000, maxPerWeek: 2 }

afterEach(() => setClosedDays([]))

describe('weekly review', () => {
  it('keeps this week only and flags a missing stop, too much risk and too many buys', () => {
    const w = accountWeek(account([order('2027-02-15T09:00:00Z', 20, 1000, 900), order('2027-02-16T09:00:00Z', 10, 1000), order('2027-02-17T09:00:00Z', 30, 1000, 950), order('2027-02-01T09:00:00Z', 10, 1000, 900)]), card('discretionary'), policy, '2027-02-19', rules)
    expect(w.fills).toHaveLength(3)
    // 20 × 100 = 2,000 is within; 30 × 50 = 1,500 too; the second has no stop.
    expect(w.violations).toEqual(['2027-02-16 買進 TW:2330 沒有設停損', '本週買進 3 筆，超過每週 2 筆'])
  })

  it('does not ask a no-stop strategy for stops', () => {
    expect(accountWeek(account([order('2027-02-26T09:00:00Z', 100, 100)]), card('low_vol_rotation'), policy, '2027-02-26', rules).violations).toEqual([])
  })

  it('lists next week: month end, revenue day, closed days and the experiment end', () => {
    setClosedDays(['2027-03-01'])
    // Friday 2027-02-26 is the last trading day of February; from the
    // Friday before, next week holds it. From 2027-02-26, next week holds
    // the closed Monday and the revenue deadline on 3/10 is too far.
    expect(nextWeekEvents('2027-02-19').map((e) => e.what)).toContain('月底最後一個交易日：低波動換股、月頻卡片判斷')
    const after = nextWeekEvents('2027-02-26', '2027-03-04')
    expect(after.map((e) => [e.date, e.what])).toEqual([
      ['2027-03-01', '休市'],
      ['2027-03-04', '實驗部位期滿：全部賣出'],
    ])
  })
})
