// Days the Taiwan market does not trade (handbook 附錄 C §7): TWSE's
// yearly 市場開休市日期 plus weekdays found without trading (typhoons),
// published in public/data/market-calendar.json by
// scripts/calendar-data.mts. Loaded once per page (and by the data
// checks), so "the latest close due" skips them and nothing is fetched on
// a day the market was shut.

export const CALENDAR_DATA_PATH = 'data/market-calendar.json'

export interface MarketCalendar {
  generatedAt: string
  // Years whose TWSE schedule is in.
  years: number[]
  // Weekdays and weekends listed as closed, oldest first.
  closed: string[]
  errors: string[]
}

const ISO = /^\d{4}-\d{2}-\d{2}$/

// TWSE rows are [date, name, note]. Every listed date is closed except the
// first and last trading days around a holiday (名稱 ends in 交易日);
// 「市場無交易，僅辦理結算交割作業」 days are closed too.
export function closedFromSchedule(rows: string[][]): string[] {
  return rows.filter((r) => ISO.test(r[0] ?? '') && !(r[1] ?? '').includes('交易日')).map((r) => r[0])
}

let closed = new Set<string>()

export function setClosedDays(days: Iterable<string>): void {
  closed = new Set(days)
}

export const isClosedDay = (iso: string) => closed.has(iso)

const weekend = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`).getUTCDay()
  return d === 0 || d === 6
}

export const isTradingDay = (iso: string) => !weekend(iso) && !closed.has(iso)

// The trading day before `iso`.
export function tradingDayBefore(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  do d.setUTCDate(d.getUTCDate() - 1)
  while (!isTradingDay(d.toISOString().slice(0, 10)))
  return d.toISOString().slice(0, 10)
}

export async function fetchMarketCalendar(base: string = import.meta.env.BASE_URL): Promise<MarketCalendar | null> {
  try {
    const res = await fetch(`${base}${CALENDAR_DATA_PATH}`, { cache: 'no-cache' })
    return res.ok ? ((await res.json()) as MarketCalendar) : null
  } catch {
    return null
  }
}

// Once per page. A failed load leaves only weekends known; the paper
// routine then falls back to retrying until 17:30 on a closed day.
let loading: Promise<void> | null = null
let loaded = false
export const calendarLoaded = () => loaded
export function loadMarketCalendar(): Promise<void> {
  loading ??= fetchMarketCalendar().then((c) => {
    if (c) setClosedDays(c.closed)
    loaded = true
  })
  return loading
}

// The trading day after `iso`.
export function tradingDayAfter(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  do d.setUTCDate(d.getUTCDate() + 1)
  while (!isTradingDay(d.toISOString().slice(0, 10)))
  return d.toISOString().slice(0, 10)
}

// Monthly templates decide at the month's last trading day.
export const isMonthEndTradingDay = (iso: string) => tradingDayAfter(iso).slice(0, 7) !== iso.slice(0, 7)

// The last trading day of the month `iso` is in.
export function lastTradingDayOfMonth(iso: string): string {
  let d = iso
  while (!isMonthEndTradingDay(d)) d = tradingDayAfter(d)
  return d
}
