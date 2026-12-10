// Handbook 附錄 M: the short-to-margin ratio (融券餘額 ÷ 融資餘額, in lots),
// known after each close; five groups by a score; the mean and t value of
// a monthly series.

export interface BalanceSeries {
  dates: string[]
  margin: number[]
  short: number[]
}

// Only stocks with at least this many lots of margin count: a small
// margin balance makes the ratio jump.
export const MIN_MARGIN = 500

// The last row on or before `date`, or −1.
export function rowOnOrBefore(dates: string[], date: string): number {
  let lo = 0
  let hi = dates.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (dates[mid] <= date) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

// The ratio known at the close of `date`, and the row's date; null when
// there is no row or the margin balance is under MIN_MARGIN.
export function ratioOn(b: BalanceSeries, date: string): { ratio: number; date: string } | null {
  const i = rowOnOrBefore(b.dates, date)
  if (i < 0 || !(b.margin[i] >= MIN_MARGIN)) return null
  return { ratio: b.short[i] / b.margin[i], date: b.dates[i] }
}

// Five groups from the lowest score to the highest; sizes differ by at
// most one; ties keep the given order.
export function quintiles<T>(items: { key: T; score: number }[]): T[][] {
  const sorted = items.map((x, i) => ({ ...x, i })).sort((a, b) => a.score - b.score || a.i - b.i)
  const n = sorted.length
  return Array.from({ length: 5 }, (_, g) => sorted.slice(Math.floor((g * n) / 5), Math.floor(((g + 1) * n) / 5)).map((x) => x.key))
}

export function meanT(xs: number[]): { mean: number; t: number; n: number } {
  const n = xs.length
  if (n < 2) return { mean: n ? xs[0] : NaN, t: NaN, n }
  const mean = xs.reduce((a, b) => a + b, 0) / n
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1))
  return { mean, t: sd > 0 ? mean / (sd / Math.sqrt(n)) : NaN, n }
}
