import { statementDeadline } from '../fundamental/calendar'
import { loadChipFlowsUpTo, type FlowRow } from '../research/chips'
import { requestDataset, type Fetcher } from '../research/finmind'
import { CHIP_CACHE_PREFIX } from '../storage/cacheCleanup'
import type { ChipSeries, ExtraSeries, MonthlyRevenue, QuarterEps } from './engine'
import { parseSymbol, type ExtraKind } from './templates'
import { warmupStart } from './data'

// Data beyond prices for the templates and filters of handbook 附錄 I:
// FinMind rows to the engine's ExtraSeries (shared by the site and the
// validation script), and the site's loader.

export interface MarginRow {
  date: string
  MarginPurchaseTodayBalance: number
}

export interface ShortBalanceRow {
  date: string
  MarginShortSalesCurrentDayBalance: number
  SBLShortSalesCurrentDayBalance: number
}

export interface RevenueRow {
  date: string
  revenue: number
  revenue_month: number
  revenue_year: number
}

export interface StatementRow {
  date: string
  type: string
  value: number
}

export const trustFrom = (flows: FlowRow[]): ChipSeries => Object.fromEntries(flows.map(([date, , trust]) => [date, trust]))

export const marginFrom = (rows: MarginRow[]): ChipSeries => Object.fromEntries(rows.map((r) => [r.date, r.MarginPurchaseTodayBalance]))

// Margin short sales plus securities-borrowing short sales (shares).
export const shortFrom = (rows: ShortBalanceRow[]): ChipSeries =>
  Object.fromEntries(rows.map((r) => [r.date, (r.MarginShortSalesCurrentDayBalance ?? 0) + (r.SBLShortSalesCurrentDayBalance ?? 0)]))

// FinMind dates a month's revenue on the first day of the month it is
// announced in; it may be used after the 10th (handbook 附錄 F §3).
export const revenueFrom = (rows: RevenueRow[]): MonthlyRevenue[] =>
  rows.map((r) => ({ month: `${r.revenue_year}-${String(r.revenue_month).padStart(2, '0')}`, revenue: r.revenue, availableOn: `${r.date.slice(0, 7)}-11` }))

const dayAfter = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

// Each quarter's own EPS, usable the day after the statement deadline.
export const epsFrom = (rows: StatementRow[]): QuarterEps[] =>
  rows
    .filter((r) => r.type === 'EPS' && /-(03-31|06-30|09-30|12-31)$/.test(r.date))
    .map((r) => ({ quarter: r.date, eps: r.value, availableOn: dayAfter(statementDeadline(r.date)) }))

// How far back each kind must start before the backtest or the live
// check, beyond the price warm-up: 27 months of revenue, 13 quarters.
const shiftMonths = (iso: string, months: number) => {
  const d = new Date(`${iso.slice(0, 7)}-01T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() - months)
  return d.toISOString().slice(0, 10)
}
export const extraStart = (kind: ExtraKind, start: string) => (kind === 'revenue' ? shiftMonths(start, 30) : kind === 'eps' ? shiftMonths(start, 42) : warmupStart(start))

// Rows kept per symbol and kind in this browser, without expiry (like the
// price series): rows already reaching `upTo` are used without fetching;
// otherwise only the days since the last row are fetched; when FinMind
// fails, the kept rows are used and `stale` is their last date.
type Kept<R> = { start: string; at: number; rows: R[] }

async function keptRows<R>(
  key: string,
  start: string,
  upTo: string,
  dateOf: (r: R) => string,
  fetchFrom: (from: string) => Promise<R[]>,
  // Revenue and statements: a new month or quarter has no known date,
  // so the kept rows are fetched again after this long.
  maxAgeMs?: number,
): Promise<{ rows: R[]; stale: string | null }> {
  let kept: Kept<R> | null = null
  try {
    const raw = localStorage.getItem(key)
    if (raw) kept = JSON.parse(raw) as Kept<R>
  } catch {
    kept = null
  }
  const usable = kept && kept.start <= start && kept.rows.length > 0 ? kept : null
  const last = usable ? dateOf(usable.rows[usable.rows.length - 1]) : null
  const current = usable && (maxAgeMs !== undefined ? Date.now() - usable.at < maxAgeMs : last! >= upTo)
  if (usable && current) return { rows: usable.rows, stale: null }
  try {
    const fresh = await fetchFrom(maxAgeMs !== undefined || !last ? start : last)
    const byDate = new Map((maxAgeMs !== undefined ? [] : (usable?.rows ?? [])).map((r) => [dateOf(r), r]))
    for (const r of fresh) byDate.set(dateOf(r), r)
    const rows = [...byDate.values()].sort((a, b) => dateOf(a).localeCompare(dateOf(b)))
    try {
      localStorage.setItem(key, JSON.stringify({ start: usable?.start ?? start, at: Date.now(), rows }))
    } catch {
      // Storage full: the rows still work this time.
    }
    return { rows, stale: null }
  } catch (error) {
    if (usable) return { rows: usable.rows, stale: last }
    throw error
  }
}

const DAY_MS = 86_400_000

// The extra data the cards need, per Taiwan symbol. `upTo` is the close
// the data should reach (the paper routine's close due, or the backtest's
// end); rows kept up to it are not fetched again.
export async function loadExtraData(
  symbols: string[],
  start: string,
  needs: ExtraKind[],
  upTo: string,
  onProgress?: (p: { symbol: string; done: number; total: number }) => void,
  onStale?: (symbol: string, kind: ExtraKind, lastDate: string) => void,
  fetcher?: Fetcher,
): Promise<Record<string, ExtraSeries>> {
  const out: Record<string, ExtraSeries> = {}
  const tw = symbols.filter((s) => parseSymbol(s).market === 'TW')
  for (const [i, symbol] of tw.entries()) {
    onProgress?.({ symbol, done: i, total: tw.length })
    const code = parseSymbol(symbol).code
    const series: ExtraSeries = {}
    for (const kind of needs) {
      const from = extraStart(kind, start)
      const note = (stale: string | null) => stale && onStale?.(symbol, kind, stale)
      if (kind === 'trust') {
        const got = await loadChipFlowsUpTo(code, from, upTo, fetcher)
        note(got.stale)
        series.trust = trustFrom(got.flows)
      } else if (kind === 'margin') {
        const got = await keptRows<[string, number]>(`${CHIP_CACHE_PREFIX}margin:${code}`, from, upTo, (r) => r[0], async (f) =>
          Object.entries(marginFrom(await requestDataset<MarginRow>('TaiwanStockMarginPurchaseShortSale', code, f, fetcher))),
        )
        note(got.stale)
        series.margin = Object.fromEntries(got.rows)
      } else if (kind === 'short') {
        const got = await keptRows<[string, number]>(`${CHIP_CACHE_PREFIX}short:${code}`, from, upTo, (r) => r[0], async (f) =>
          Object.entries(shortFrom(await requestDataset<ShortBalanceRow>('TaiwanDailyShortSaleBalances', code, f, fetcher))),
        )
        note(got.stale)
        series.short = Object.fromEntries(got.rows)
      } else if (kind === 'revenue') {
        const got = await keptRows<MonthlyRevenue>(
          `${CHIP_CACHE_PREFIX}revenue:${code}`,
          from,
          upTo,
          (r) => r.month,
          async (f) => revenueFrom(await requestDataset<RevenueRow>('TaiwanStockMonthRevenue', code, f, fetcher)),
          DAY_MS / 2,
        )
        note(got.stale)
        series.revenue = got.rows
      } else if (kind === 'eps') {
        const got = await keptRows<QuarterEps>(
          `${CHIP_CACHE_PREFIX}eps:${code}`,
          from,
          upTo,
          (r) => r.quarter,
          async (f) => epsFrom(await requestDataset<StatementRow>('TaiwanStockFinancialStatements', code, f, fetcher)),
          DAY_MS / 2,
        )
        note(got.stale)
        series.eps = got.rows
      }
    }
    out[symbol] = series
  }
  return out
}
