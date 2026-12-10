// The odds of a target return within a holding period: entered on a close,
// out at the first close at or above +target (reached), at or below −stop
// (stopped), or at the last day (expired). Every trading day of a history
// is one start, so the table reads "of all the times you could have
// started, how often…". Past odds are not future ones.

export type TargetOutcome = 'target' | 'stop' | 'expiry'

export interface TargetRules {
  target: number
  stop: number
  days: number
  // One round trip's costs as a share of the amount (fees and tax).
  roundTrip?: number
}

export interface OutcomeResult {
  outcome: TargetOutcome
  // Gross change at the exit close, before costs.
  gross: number
  // After the round trip's costs.
  net: number
  day: number
}

// `ratioAt(k)` is the position's value on day k over its value at entry
// (k = 0 is the entry close).
export function targetOutcome(ratioAt: (k: number) => number, rules: TargetRules): OutcomeResult {
  const net = (gross: number) => (1 + gross) * (1 - (rules.roundTrip ?? 0)) - 1
  // A hair of tolerance: 100 → 80 is −20% even in floating point.
  const EPS = 1e-12
  for (let k = 1; k <= rules.days; k++) {
    const gross = ratioAt(k) - 1
    if (gross >= rules.target - EPS) return { outcome: 'target', gross, net: net(gross), day: k }
    if (gross <= -rules.stop + EPS) return { outcome: 'stop', gross, net: net(gross), day: k }
  }
  const gross = ratioAt(rules.days) - 1
  return { outcome: 'expiry', gross, net: net(gross), day: rules.days }
}

export interface OddsRow {
  starts: number
  target: number
  stop: number
  expiry: number
  mean: number
  median: number
  // The 5% worst and best outcomes (net), and the worst of all.
  p5: number
  p95: number
  worst: number
}

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]

// Every start with a full period after it. `ratio(start, k)` is the value
// on day start + k over the value at start.
export function oddsTable(length: number, ratio: (start: number, k: number) => number, rules: TargetRules, firstStart = 0): OddsRow | null {
  const results: OutcomeResult[] = []
  for (let s = firstStart; s + rules.days < length; s++) results.push(targetOutcome((k) => ratio(s, k), rules))
  if (results.length === 0) return null
  const nets = results.map((r) => r.net).sort((a, b) => a - b)
  const share = (o: TargetOutcome) => results.filter((r) => r.outcome === o).length / results.length
  return {
    starts: results.length,
    target: share('target'),
    stop: share('stop'),
    expiry: share('expiry'),
    mean: nets.reduce((a, b) => a + b, 0) / nets.length,
    median: quantile(nets, 0.5),
    p5: quantile(nets, 0.05),
    p95: quantile(nets, 0.95),
    worst: nets[0],
  }
}

// A value path from daily returns: `leverage` times the day's return, less
// a yearly cost (fees, and the financing of exposure above 1×).
export function leveragedPath(dailyReturns: number[], leverage: number, yearlyCost: number): number[] {
  const out = [1]
  for (const r of dailyReturns) out.push(out[out.length - 1] * (1 + leverage * r - yearlyCost / 252))
  return out
}

// Daily returns of a value series (one fewer than the values).
export const returnsOf = (values: number[]) => values.slice(1).map((v, i) => v / values[i] - 1)

// The leveraged path while the reference closed above its N-day average on
// the day before (known then), cash (0%) otherwise. Before N days, cash.
export function filteredPath(reference: number[], dailyReturns: number[], leverage: number, yearlyCost: number, days: number): number[] {
  const out = [1]
  let sum = 0
  for (let i = 0; i < dailyReturns.length; i++) {
    // Average of reference[i − days + 1 .. i], the closes up to day i.
    sum += reference[i]
    if (i >= days) sum -= reference[i - days]
    const above = i >= days - 1 && reference[i] > sum / days
    const r = above ? leverage * dailyReturns[i] - yearlyCost / 252 : 0
    out.push(out[out.length - 1] * (1 + r))
  }
  return out
}

export function maxDrawdown(values: number[]): number {
  let peak = values[0]
  let worst = 0
  for (const v of values) {
    peak = Math.max(peak, v)
    worst = Math.min(worst, v / peak - 1)
  }
  return worst
}

export const cagrOf = (values: number[], tradingDays = values.length - 1) => (values[values.length - 1] / values[0]) ** (252 / tradingDays) - 1
