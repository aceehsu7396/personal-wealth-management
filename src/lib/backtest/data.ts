import {
  fetchTwseSeries,
  loadSeries,
  seriesForBacktest,
  type Bar,
  type FetchProgress,
} from '../market/priceHistory'
import { parseSymbol } from './templates'
import type { ChipSeries } from './engine'
import { loadChipFlows, loadChipFlowsUpTo } from '../research/chips'

// Indicators need history before the test starts (200-day averages,
// 12-month momentum): fetch 15 months earlier than the start date.
export const WARMUP_MONTHS = 15

export function warmupStart(start: string): string {
  const [y, m] = start.split('-').map(Number)
  const total = y * 12 + (m - 1) - WARMUP_MONTHS
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-01`
}

export class MissingPriceDataError extends Error {
  symbols: string[]
  constructor(symbols: string[]) {
    super(`缺少價格資料：${symbols.join('、')}。美股與上櫃股票請先匯入 Yahoo Finance 的 CSV。`)
    this.name = 'MissingPriceDataError'
    this.symbols = symbols
  }
}

// Adjusted bars for each symbol: Taiwan-listed codes are downloaded from
// TWSE (cached), others must have been imported from CSV.
export async function loadPriceData(
  symbols: string[],
  start: string,
  end: string,
  onProgress?: (p: FetchProgress) => void,
  // A Taiwan series already cached up to this close is used as is: the
  // paper routine run again after the close fetches nothing for it.
  upTo?: string,
): Promise<Record<string, Bar[]>> {
  const out: Record<string, Bar[]> = {}
  const missing: string[] = []
  for (const symbol of symbols) {
    const cached = loadSeries(symbol)
    const { market, code } = parseSymbol(symbol)
    // The kept months must also reach back far enough: a series kept for a
    // card that needs a shorter history gets the missing months for a
    // longer one (a stock listed later has those months, empty).
    const reaches = !!cached && cached.months.some((m) => m <= warmupStart(start).slice(0, 7))
    const current = !!upTo && market === 'TW' && reaches && (cached?.bars.at(-1)?.date ?? '') >= upTo
    if (cached?.source === 'csv' || current) {
      out[symbol] = seriesForBacktest(cached!).bars
    } else if (market === 'TW') {
      const series = await fetchTwseSeries(code, warmupStart(start), end, onProgress)
      out[symbol] = seriesForBacktest(series).bars
    } else {
      missing.push(symbol)
    }
  }
  if (missing.length > 0) throw new MissingPriceDataError(missing)
  return out
}

export class ChipDataError extends Error {
  constructor(symbols: string[]) {
    super(`籌碼資料只支援台股：${symbols.join('、')} 無法使用外資籌碼濾網。`)
    this.name = 'ChipDataError'
  }
}

// Daily foreign net buying per Taiwan symbol (FinMind, from the warm-up start).
// With `upTo` (the paper routine): rows kept up to that close are not
// fetched again, and a failed fetch falls back to the rows kept, reported
// through `onStale` with the last date they reach.
export async function loadChipData(
  symbols: string[],
  start: string,
  onProgress?: (p: FetchProgress) => void,
  upTo?: string,
  onStale?: (symbol: string, lastDate: string) => void,
): Promise<Record<string, ChipSeries>> {
  const foreign = symbols.filter((s) => parseSymbol(s).market !== 'TW')
  if (foreign.length > 0) throw new ChipDataError(foreign)
  const out: Record<string, ChipSeries> = {}
  for (const [i, symbol] of symbols.entries()) {
    onProgress?.({ symbol, done: i, total: symbols.length })
    const code = parseSymbol(symbol).code
    let flows
    if (upTo) {
      const got = await loadChipFlowsUpTo(code, warmupStart(start), upTo)
      if (got.stale) onStale?.(symbol, got.stale)
      flows = got.flows
    } else flows = await loadChipFlows(code, warmupStart(start))
    out[symbol] = Object.fromEntries(flows.map(([date, f]) => [date, f]))
  }
  return out
}
