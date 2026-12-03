import type { AutoResearch } from '../research/autoResearch'
import { autoFairValues } from '../research/autoResearch'
import { analyzeStatements, byQuarter, type DividendRow, suggestLynch, valuationStats, type FairValues, type StockHealth, type ValuationStats } from '../research/fundamentals'
import { rateAuto, type AutoRating } from '../research/rating'
import { marginOfSafetyFor, qualityTierOf } from '../calculations/thesisScoring'
import type { InvestmentPolicy, LynchCategory, StockThesis } from '../storage/schema'
import { revenueAvailable, statementAvailable } from './calendar'
import type { RawStock } from './data'

// A stock's health check, fair values and revenue trend as they could be
// known on `date` (handbook 附錄 F §3): only statements past their
// deadline, revenue past the 10th of its announcement month, and five
// years of multiples before `date`. The site's own functions do the
// computing, so the backtest tests what the research card shows.

export interface Fundamentals {
  date: string
  health: StockHealth | null
  valuation: ValuationStats
  lynch: LynchCategory | null
  rating: AutoRating | null
  fair: FairValues | null
  // The research card's buy price: base fair value less the margin of safety.
  buyPrice: number | null
  // Gross profit (four quarters) ÷ total assets.
  grossProfitability: number | null
  // Average year-on-year revenue growth (%) of the latest three announced
  // months, and of the three before them.
  revenueYoy3: number | null
  revenueYoyPrev3: number | null
  // The data used, for the date audit.
  quarter: string | null
  revenueMonth: string | null
}

const shiftYears = (date: string, years: number) => `${Number(date.slice(0, 4)) - years}${date.slice(4)}`
// The research card's window of multiples (autoResearch.ts): five years
// and 20 days, so the backtest's fair values equal the card's.
export function multiplesFrom(date: string): string {
  const d = new Date(`${shiftYears(date, 5)}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 20)
  return d.toISOString().slice(0, 10)
}

function grossProfitability(income: RawStock['income'], balance: RawStock['balance'], asOf: string): number | null {
  const q = byQuarter(income)
  const i = q.findIndex((x) => x.date === asOf)
  if (i < 3) return null
  let gp = 0
  for (let k = i - 3; k <= i; k++) {
    const v = q[k].v.GrossProfit
    if (v === undefined) return null
    gp += v
  }
  const assets = byQuarter(balance).find((x) => x.date === asOf)?.v.TotalAssets
  return assets ? gp / assets : null
}

function revenueTrend(rows: RawStock['revenue'], date: string) {
  const byMonth = new Map<number, number>()
  let latest = -1
  for (const r of rows) {
    if (!revenueAvailable(r.date, date) || !(r.revenue > 0)) continue
    const m = r.revenue_year * 12 + (r.revenue_month - 1)
    byMonth.set(m, r.revenue)
    latest = Math.max(latest, m)
  }
  const yoy = (m: number) => {
    const now = byMonth.get(m)
    const before = byMonth.get(m - 12)
    return now !== undefined && before ? (now / before - 1) * 100 : null
  }
  const avg = (from: number) => {
    const xs = [yoy(from), yoy(from - 1), yoy(from - 2)]
    return xs.every((x) => x !== null) ? (xs as number[]).reduce((a, b) => a + b, 0) / 3 : null
  }
  const month = latest < 0 ? null : `${Math.floor(latest / 12)}-${String((latest % 12) + 1).padStart(2, '0')}`
  return { revenueYoy3: latest < 0 ? null : avg(latest), revenueYoyPrev3: latest < 0 ? null : avg(latest - 3), revenueMonth: month }
}

// `price` is the latest real close before `date`.
export function fundamentalsAt(raw: RawStock, date: string, price: number | null, policy: InvestmentPolicy): Fundamentals {
  const usable = <T extends { date: string }>(rows: T[]) => rows.filter((r) => statementAvailable(r.date, date))
  const income = usable(raw.income)
  const balance = usable(raw.balance)
  const health = analyzeStatements({
    income,
    balance,
    cashflow: usable(raw.cashflow),
    dividends: raw.dividends.filter((d) => !!d.CashExDividendTradingDate && d.CashExDividendTradingDate < date) as DividendRow[],
    industry: raw.industry,
    today: date,
  })
  const from = multiplesFrom(date)
  const valuation = valuationStats(raw.per.filter((r) => r.date >= from && r.date < date))
  const lynch = health ? suggestLynch(health, raw.industry, valuation.pb?.current ?? null) : null
  const auto: AutoResearch = {
    fetchedAt: date,
    kind: 'stock',
    name: raw.code,
    industry: raw.industry,
    price,
    priceDate: null,
    stock: health && lynch ? { ...health, valuation, lynch } : null,
    etf: null,
  }
  const rating = health ? rateAuto(auto, policy, price ?? undefined) : null
  const fair = health ? autoFairValues(auto, undefined, price ?? undefined) : null
  let buyPrice: number | null = null
  if (fair && health && lynch) {
    const tier = qualityTierOf(lynch, health.fScore?.score ?? null, health.roe)
    const margin = marginOfSafetyFor({} as StockThesis, tier, policy)
    buyPrice = fair.base * (1 - margin / 100)
  }
  return {
    date,
    health,
    valuation,
    lynch,
    rating,
    fair,
    buyPrice,
    grossProfitability: health && !health.isFinancial ? grossProfitability(income, balance, health.asOf) : null,
    ...revenueTrend(raw.revenue, date),
    quarter: health?.asOf ?? null,
  }
}
