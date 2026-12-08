import type { BacktestResult } from '../backtest/engine'
import type { IndexPoint } from '../market/indices'
import type { RegimeHistory } from '../market/regime'
import type { RegimeKey } from '../storage/schema'

// Handbook 附錄 J: the market regime as it was known on each day, the
// strategy-by-regime table, and switching between an offence and a defence
// holding by regime.

// 附錄 J §2, fixed before any result.
export const OFFENSE: ReadonlySet<RegimeKey> = new Set<RegimeKey>(['bull', 'overheated', 'rebound'])
export const REGIME_KEYS: RegimeKey[] = ['bull', 'overheated', 'rebound', 'range', 'correction', 'bear', 'crash']

// US markets close after Taiwan: a VIX close is used from the next
// calendar day on (附錄 J §1).
export const shiftVix = (vix: IndexPoint[]): IndexPoint[] =>
  vix.map((p) => {
    const d = new Date(`${p.date}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + 1)
    return { date: d.toISOString().slice(0, 10), close: p.close }
  })

// The regime known at each date's close: the latest segment confirmed on
// or before it (null before the first).
export function knownAt(history: RegimeHistory, dates: string[]): (RegimeKey | null)[] {
  const segs = history.segments
  let k = -1
  return dates.map((d) => {
    while (k + 1 < segs.length && segs[k + 1].confirmedOn <= d) k++
    return k >= 0 ? segs[k].regime : null
  })
}

// Day t's return (close t−1 → close t) belongs to the regime known `lag`
// sessions earlier: 1 for the table, 2 for switching (附錄 J §1).
export const regimeOfReturn = (known: (RegimeKey | null)[], t: number, lag: number): RegimeKey | null => (t - lag >= 0 ? known[t - lag] : null)

export const returnsOf = (equity: number[]): number[] => equity.map((v, i) => (i === 0 ? 0 : v / equity[i - 1] - 1))

// Equity of a result on the given dates (carrying the last value forward;
// the starting value before its first date).
export function equityOn(r: Pick<BacktestResult, 'dates' | 'equity'>, dates: string[]): number[] {
  const at = new Map(r.dates.map((d, i) => [d, r.equity[i]]))
  let last = r.equity[0]
  return dates.map((d) => {
    if (at.has(d)) last = at.get(d)!
    return last
  })
}

export interface SwitchCosts {
  // Share of equity paid on a switch into the defence and into the offence.
  toDefense: number
  toOffense: number
}

export interface SwitchRun {
  equity: number[]
  side: ('offense' | 'defense' | null)[]
  switches: { date: string; to: 'offense' | 'defense' }[]
}

// Daily returns of the offence or defence holding by the regime known two
// sessions before; a switch costs a share of equity on its first day.
// Before any regime is known, the offence is held.
export function switchRun(dates: string[], offense: number[], defense: number[], known: (RegimeKey | null)[], costs: SwitchCosts, capital: number): SwitchRun {
  const equity: number[] = []
  const side: SwitchRun['side'] = []
  const switches: SwitchRun['switches'] = []
  let current: 'offense' | 'defense' = 'offense'
  let value = capital
  for (let t = 0; t < dates.length; t++) {
    const regime = regimeOfReturn(known, t, 2)
    const want: 'offense' | 'defense' = regime === null ? current : OFFENSE.has(regime) ? 'offense' : 'defense'
    if (t > 0 && want !== current) {
      value *= 1 - (want === 'defense' ? costs.toDefense : costs.toOffense)
      switches.push({ date: dates[t], to: want })
      current = want
    }
    if (t > 0) value *= 1 + (current === 'offense' ? offense[t] : defense[t])
    equity.push(value)
    side.push(regime === null ? null : current)
  }
  return { equity, side, switches }
}

// A result the shared statistics accept.
export function asResult(dates: string[], equity: number[]): BacktestResult {
  return {
    dates,
    equity,
    flows: dates.map(() => 0),
    index: equity.map((v) => v / equity[0]),
    invested: dates.map(() => true),
    trades: [],
  }
}

export type Fit = '適合' | '中性' | '不適合' | '樣本少'

export interface RegimeCell {
  days: number
  // Annualised from the days in the regime; null without days.
  annual: number | null
  benchAnnual: number | null
  fit: Fit
}

// 附錄 J §6.
export const FIT_MARGIN = 0.05
export const MIN_DAYS = 60

const annualise = (rs: number[]) => (rs.length === 0 ? null : rs.reduce((v, r) => v * (1 + r), 1) ** (252 / rs.length) - 1)

export function regimeTable(returns: number[], bench: number[], known: (RegimeKey | null)[], from = 1): Record<RegimeKey, RegimeCell> {
  const out = {} as Record<RegimeKey, RegimeCell>
  for (const key of REGIME_KEYS) {
    const mine: number[] = []
    const theirs: number[] = []
    for (let t = Math.max(1, from); t < returns.length; t++) {
      if (regimeOfReturn(known, t, 1) !== key) continue
      mine.push(returns[t])
      theirs.push(bench[t])
    }
    const annual = annualise(mine)
    const benchAnnual = annualise(theirs)
    const fit: Fit =
      mine.length < MIN_DAYS || annual === null || benchAnnual === null
        ? '樣本少'
        : annual - benchAnnual >= FIT_MARGIN
          ? '適合'
          : annual - benchAnnual <= -FIT_MARGIN
            ? '不適合'
            : '中性'
    out[key] = { days: mine.length, annual, benchAnnual, fit }
  }
  return out
}
