// The point-in-time list (handbook 附錄 F §4.1): listed common stocks
// ranked by their average trading value over the 20 trading days before
// a rebalance, from 證交所's whole-market daily quotes. Stocks delisted
// later are in it; stocks not yet listed are not.

// One trading day of the whole market: code → [trading value (NT$), close].
export interface MarketDay {
  date: string
  rows: Record<string, [number, number]>
}

// Four-digit codes not starting with 0 (ETFs are 00xx); depositary
// receipts (names ending in DR) are not common stocks.
export function isCommonStock(code: string, name: string): boolean {
  return /^[1-9]\d{3}$/.test(code) && !/DR$/i.test(name.trim())
}

// Codes by average trading value, highest first; a day without a trade
// counts as zero.
export function rankByTradeValue(days: MarketDay[]): string[] {
  const total = new Map<string, number>()
  for (const day of days) {
    for (const [code, [value]] of Object.entries(day.rows)) total.set(code, (total.get(code) ?? 0) + value)
  }
  return [...total.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([code]) => code)
}
