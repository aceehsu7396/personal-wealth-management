import { isTradingDay, tradingDayBefore } from '../market/tradingCalendar'

// 更新收盤價並產生建議 without pressing it (handbook 10 §7): the paper
// accounts live in this browser, so no server can run them; instead the
// site runs the routine itself once per trading day's close, when it is
// opened (or left open) after the close is published.

// TWSE publishes the day's bars after the 13:30 close; 14:30 is safe.
export const CLOSE_READY = { hour: 14, minute: 30 }
// How often an open page checks whether the close is in.
export const CHECK_EVERY_MS = 5 * 60 * 1000

const TAIPEI_MS = 8 * 3600_000

const taipei = (now: Date) => new Date(now.getTime() + TAIPEI_MS)
const isoOf = (d: Date) => d.toISOString().slice(0, 10)

// The latest trading day whose close should be in by now (Taiwan time):
// today from 14:30 on a trading day, otherwise the trading day before.
// Market holidays come from the TWSE calendar (tradingCalendar.ts); a
// closure it does not know (a typhoon day) counts as a trading day, and
// the routine's retries until 17:30 cover it.
export function closeDue(now: Date): string {
  const t = taipei(now)
  const today = isoOf(t)
  const ready = t.getUTCHours() > CLOSE_READY.hour || (t.getUTCHours() === CLOSE_READY.hour && t.getUTCMinutes() >= CLOSE_READY.minute)
  return ready && isTradingDay(today) ? today : tradingDayBefore(today)
}

// The Taiwan date of a run's timestamp.
export const taipeiDate = (iso: string) => isoOf(taipei(new Date(iso)))

// A run after the close that got an older close (FinMind not out yet)
// tries again every so often until this time; after it the day is taken
// as a holiday or the data as late, and the run stands.
export const CLOSE_GIVE_UP = { hour: 17, minute: 30 }
export const RETRY_EVERY_MS = 15 * 60 * 1000

const before = (t: Date, at: { hour: number; minute: number }) => t.getUTCHours() < at.hour || (t.getUTCHours() === at.hour && t.getUTCMinutes() < at.minute)

// Due when no run has happened since that close was published, or the
// run after it got only an older close and may try again. `closeDate` is
// the newest Taiwan close that run got (absent: none, or an older run).
export function routineDue(now: Date, ranAt: string | undefined, closeDate?: string): boolean {
  if (!ranAt) return true
  const due = closeDue(now)
  const ran = taipei(new Date(ranAt))
  const ranDate = isoOf(ran)
  if (ranDate > due) return false
  if (ranDate < due) return true
  // Same day: only a run after the close counts.
  if (before(ran, CLOSE_READY)) return true
  if (closeDate === undefined || closeDate >= due) return false
  // It got an older close: again later, while the day's close may still come.
  return before(ran, CLOSE_GIVE_UP) && now.getTime() - Date.parse(ranAt) >= RETRY_EVERY_MS
}

// The run got an older close than the one due, and will try again.
export const awaitingClose = (now: Date, ranAt: string | undefined, closeDate?: string) =>
  !!ranAt && closeDate !== undefined && closeDate < closeDue(now) && taipeiDate(ranAt) === closeDue(now) && !before(taipei(new Date(ranAt)), CLOSE_READY) && before(taipei(new Date(ranAt)), CLOSE_GIVE_UP)

// One routine at a time across the page: the automatic run and the buttons.
let running = false
export const routineRunning = () => running
export function claimRoutine(): boolean {
  if (running) return false
  running = true
  return true
}
export function releaseRoutine(): void {
  running = false
}

// The day's paper routine is done (or there is nothing to do): background
// work that uses the FinMind quota (research card refreshes) may start.
// Until then the quota is kept for the routine's closes and chip data.
export const routineSettled = (now: Date, hasAccounts: boolean, ranAt: string | undefined, closeDate?: string) =>
  !hasAccounts || (!routineDue(now, ranAt, closeDate) && !awaitingClose(now, ranAt, closeDate))
