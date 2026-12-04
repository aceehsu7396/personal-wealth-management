import { afterEach, describe, expect, it } from 'vitest'
import { closedFromSchedule, isTradingDay, setClosedDays, tradingDayBefore } from './tradingCalendar'

afterEach(() => setClosedDays([]))

describe('closedFromSchedule', () => {
  it('keeps holidays and settlement-only days, not the first and last trading days', () => {
    const rows = [
      ['2026-01-01', '中華民國開國紀念日', '依規定放假1日。'],
      ['2026-01-02', '國曆新年開始交易日', '國曆新年開始交易。'],
      ['2026-02-11', '農曆春節前最後交易日', '農曆春節前最後交易。'],
      ['2026-02-12', '市場無交易，僅辦理結算交割作業。', ''],
      ['2027-12-31', '117年中華民國開國紀念日', '於116年12月31日（星期五）補假1日。'],
      ['', '說明', ''],
    ]
    expect(closedFromSchedule(rows)).toEqual(['2026-01-01', '2026-02-12', '2027-12-31'])
  })
})

describe('trading days', () => {
  it('skips weekends and the listed holidays', () => {
    setClosedDays(['2026-12-25'])
    expect(isTradingDay('2026-12-24')).toBe(true)
    expect(isTradingDay('2026-12-25')).toBe(false)
    expect(isTradingDay('2026-12-26')).toBe(false)
    // Monday 12-28: the trading day before is Thursday 12-24.
    expect(tradingDayBefore('2026-12-28')).toBe('2026-12-24')
  })
})
