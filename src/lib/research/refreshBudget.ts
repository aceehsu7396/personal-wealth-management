// How many background research card refreshes may still run this hour
// (handbook 06 §1): each takes several FinMind requests, and the free
// quota (about 300 an hour, shared with the paper routine and everything
// else on the page) must not run out on them. The times are kept in this
// browser only; when storage is blocked the budget simply resets.

const KEY = 'pfm:refreshBudget'
const HOUR_MS = 3600_000

// Full health checks and price-only updates per hour.
export const REFRESH_PER_HOUR = { full: 3, prices: 10 } as const
export type RefreshKind = keyof typeof REFRESH_PER_HOUR

type Log = Partial<Record<RefreshKind, number[]>>

function read(): Log {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Log
  } catch {
    return {}
  }
}

// How many of `kind` may run now.
export function refreshesLeft(kind: RefreshKind, now = Date.now()): number {
  const recent = (read()[kind] ?? []).filter((t) => now - t < HOUR_MS)
  return Math.max(0, REFRESH_PER_HOUR[kind] - recent.length)
}

// Records one refresh of `kind`.
export function noteRefresh(kind: RefreshKind, now = Date.now()): void {
  const log = read()
  log[kind] = [...(log[kind] ?? []).filter((t) => now - t < HOUR_MS), now]
  try {
    localStorage.setItem(KEY, JSON.stringify(log))
  } catch {
    // Storage blocked: the budget resets, which only allows more.
  }
}
