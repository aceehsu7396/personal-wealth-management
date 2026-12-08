import type { Bar } from '../market/priceHistory'

// The low-volatility starter's stock pool (handbook 附錄 I §7.5): of the
// point-in-time top-150 list, the `size` names with the lowest standard
// deviation of daily returns over `days` sessions up to `date`. Picking
// the top 10 within this pool matched the full 150 in 197 of 198 entries.

export const POOL_SIZE = 30
export const POOL_VOL_DAYS = 250

export function dailyVol(bars: Bar[], upTo: string, days = POOL_VOL_DAYS): number {
  let i = bars.length - 1
  while (i >= 0 && bars[i].date > upTo) i--
  if (i < days) return NaN
  const rs: number[] = []
  for (let k = i - days + 1; k <= i; k++) rs.push(bars[k].close / bars[k - 1].close - 1)
  const mean = rs.reduce((a, x) => a + x, 0) / days
  return Math.sqrt(rs.reduce((a, x) => a + (x - mean) ** 2, 0) / (days - 1))
}

// Codes of the pool, lowest volatility first; names without enough history
// are left out.
export function lowVolPool(bars: Record<string, Bar[]>, list: string[], date: string, size = POOL_SIZE, days = POOL_VOL_DAYS): string[] {
  return list
    .filter((code) => bars[code])
    .map((code) => ({ code, vol: dailyVol(bars[code], date, days) }))
    .filter((x) => Number.isFinite(x.vol) && x.vol > 0)
    .sort((a, b) => a.vol - b.vol || a.code.localeCompare(b.code))
    .slice(0, size)
    .map((x) => x.code)
}
