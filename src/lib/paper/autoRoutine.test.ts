import { afterEach, describe, expect, it } from 'vitest'
import { setClosedDays } from '../market/tradingCalendar'
import { awaitingClose, claimRoutine, routineSettled, closeDue, releaseRoutine, routineDue, taipeiDate } from './autoRoutine'

// Taiwan time is UTC+8: 14:30 there is 06:30Z.
const at = (iso: string) => new Date(iso)

afterEach(() => setClosedDays([]))

describe('closeDue', () => {
  it('is today from 14:30 on a weekday, the weekday before otherwise', () => {
    // Monday 2026-11-23.
    expect(closeDue(at('2026-11-23T06:30:00Z'))).toBe('2026-11-23')
    expect(closeDue(at('2026-11-23T06:29:00Z'))).toBe('2026-11-20')
    // Monday 07:00 Taiwan (Sunday 23:00Z).
    expect(closeDue(at('2026-11-22T23:00:00Z'))).toBe('2026-11-20')
    // Saturday and Sunday.
    expect(closeDue(at('2026-11-21T10:00:00Z'))).toBe('2026-11-20')
    expect(closeDue(at('2026-11-22T10:00:00Z'))).toBe('2026-11-20')
  })

  it('skips market holidays', () => {
    // Friday 2026-12-25 closed (行憲紀念日).
    setClosedDays(['2026-12-25'])
    expect(closeDue(at('2026-12-25T08:00:00Z'))).toBe('2026-12-24')
    expect(closeDue(at('2026-12-27T08:00:00Z'))).toBe('2026-12-24')
    // Monday 12-28 before the close.
    expect(closeDue(at('2026-12-28T02:00:00Z'))).toBe('2026-12-24')
    // Ran Thursday after the close: nothing due on the holiday or the weekend.
    expect(routineDue(at('2026-12-25T08:00:00Z'), '2026-12-24T07:00:00Z', '2026-12-24')).toBe(false)
    expect(routineDue(at('2026-12-27T08:00:00Z'), '2026-12-24T07:00:00Z', '2026-12-24')).toBe(false)
  })
})

describe('routineDue', () => {
  it('runs once after each close', () => {
    const after = at('2026-11-23T07:00:00Z')
    expect(routineDue(after, undefined)).toBe(true)
    // Ran this morning, before the close.
    expect(routineDue(after, '2026-11-23T01:00:00Z')).toBe(true)
    // Ran after today's close.
    expect(routineDue(after, '2026-11-23T06:45:00Z')).toBe(false)
    // Ran Friday after the close: due again only after Monday's.
    expect(routineDue(at('2026-11-22T10:00:00Z'), '2026-11-20T08:00:00Z')).toBe(false)
    expect(routineDue(at('2026-11-23T02:00:00Z'), '2026-11-20T08:00:00Z')).toBe(false)
    expect(routineDue(after, '2026-11-20T08:00:00Z')).toBe(true)
    // Missed Friday's close: catches up on the weekend.
    expect(routineDue(at('2026-11-21T03:00:00Z'), '2026-11-19T08:00:00Z')).toBe(true)
  })

  it('tries again every 15 minutes until 17:30 while the close is not out', () => {
    // Monday 2026-11-23: ran at 14:35 and got Friday's close.
    const ran = '2026-11-23T06:35:00Z'
    expect(routineDue(at('2026-11-23T06:45:00Z'), ran, '2026-11-20')).toBe(false)
    expect(routineDue(at('2026-11-23T06:50:00Z'), ran, '2026-11-20')).toBe(true)
    expect(awaitingClose(at('2026-11-23T06:45:00Z'), ran, '2026-11-20')).toBe(true)
    // Got Monday's close: done.
    expect(routineDue(at('2026-11-23T08:00:00Z'), ran, '2026-11-23')).toBe(false)
    expect(awaitingClose(at('2026-11-23T08:00:00Z'), ran, '2026-11-23')).toBe(false)
    // A run before 17:30 that still got Friday's tries once more, even later.
    expect(routineDue(at('2026-11-23T12:00:00Z'), '2026-11-23T09:20:00Z', '2026-11-20')).toBe(true)
    // A run from 17:30 on stands (a holiday, or the data late).
    expect(routineDue(at('2026-11-23T12:00:00Z'), '2026-11-23T09:30:00Z', '2026-11-20')).toBe(false)
    expect(awaitingClose(at('2026-11-23T12:00:00Z'), '2026-11-23T09:30:00Z', '2026-11-20')).toBe(false)
    // No Taiwan close fetched (US accounts only): the run stands.
    expect(routineDue(at('2026-11-23T08:00:00Z'), ran, undefined)).toBe(false)
  })

  it('is settled once the run for the close is done, or with no paper accounts', () => {
    const after = at('2026-11-23T07:00:00Z')
    expect(routineSettled(after, false, undefined)).toBe(true)
    expect(routineSettled(after, true, '2026-11-20T08:00:00Z', '2026-11-20')).toBe(false)
    expect(routineSettled(after, true, '2026-11-23T06:45:00Z', '2026-11-23')).toBe(true)
    // Still waiting for the day's close.
    expect(routineSettled(after, true, '2026-11-23T06:45:00Z', '2026-11-20')).toBe(false)
    // Before the close, yesterday's run counts.
    expect(routineSettled(at('2026-11-23T02:00:00Z'), true, '2026-11-20T08:00:00Z', '2026-11-20')).toBe(true)
  })

  it('reads timestamps in Taiwan time', () => {
    expect(taipeiDate('2026-11-22T23:00:00Z')).toBe('2026-11-23')
  })
})

describe('run lock', () => {
  it('lets one routine run at a time', () => {
    expect(claimRoutine()).toBe(true)
    expect(claimRoutine()).toBe(false)
    releaseRoutine()
    expect(claimRoutine()).toBe(true)
    releaseRoutine()
  })
})
