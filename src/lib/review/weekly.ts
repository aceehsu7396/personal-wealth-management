import type { InvestmentPolicy, PaperAccount, TradingStrategy } from '../storage/schema'
import { executionOf, ruleHasNoStop, weeklyReview } from '../paper/assistant'
import { experimentOf, experimentState, type ExperimentState } from '../paper/experiment'
import { strategyPnl } from '../paper/fund'
import { eventsBetween } from '../calculations/tradeCheck'
import { isMonthEndTradingDay, isTradingDay } from '../market/tradingCalendar'

// The Friday review of the paper accounts (handbook 附錄 G): what filled
// this week, how often the suggestions were followed, rule breaks, each
// account's profit, the experiment's progress and next week's events.

export interface ReviewRules {
  // Discretionary cards: the most one trade may lose, and buys per week.
  riskPerTrade: number
  maxPerWeek: number
}

export interface AccountWeek {
  name: string
  strategy: string
  template: string
  experiment: ExperimentState | null
  discretionary: boolean
  pnl: number
  realized: number
  unrealized: number
  fills: { date: string; side: 'buy' | 'sell'; symbol: string; shares: number; price: number; fee: number; stopLoss?: number; reason: string }[]
  rate: number | null
  violations: string[]
  draft: string[]
}

const DAY = 86_400_000
const inWeek = (date: string, today: string) => {
  const d = (Date.parse(today) - Date.parse(date)) / DAY
  return d >= 0 && d < 7
}

export function accountWeek(account: PaperAccount, strategy: TradingStrategy | undefined, policy: InvestmentPolicy, today: string, rules: ReviewRules): AccountWeek {
  const { pnl, realized, unrealized } = strategyPnl(account)
  const fills = account.orders
    .filter((o) => o.status === 'filled' && o.filledAt && inWeek(o.filledAt.slice(0, 10), today))
    .map((o) => ({ date: o.filledAt!.slice(0, 10), side: o.side, symbol: o.symbol, shares: o.shares, price: o.fillPrice ?? o.price ?? 0, fee: o.fee ?? 0, stopLoss: o.stopLoss, reason: o.reason }))
  const discretionary = strategy?.template === 'discretionary'
  const sleeve = experimentOf(policy, strategy)
  const violations: string[] = []
  const buys = fills.filter((f) => f.side === 'buy')
  for (const b of buys) {
    if (b.stopLoss === undefined && !ruleHasNoStop(strategy)) violations.push(`${b.date} 買進 ${b.symbol} 沒有設停損`)
    if (discretionary && b.stopLoss !== undefined && b.shares * (b.price - b.stopLoss) > rules.riskPerTrade + 1) {
      violations.push(`${b.date} 買進 ${b.symbol} 停損風險 ${Math.round(b.shares * (b.price - b.stopLoss)).toLocaleString()} 元，超過每筆 ${rules.riskPerTrade.toLocaleString()} 元`)
    }
  }
  if (discretionary && buys.length > rules.maxPerWeek) violations.push(`本週買進 ${buys.length} 筆，超過每週 ${rules.maxPerWeek} 筆`)
  return {
    name: account.name,
    strategy: strategy?.name ?? '（沒有連結策略卡）',
    template: strategy?.template ?? '',
    experiment: sleeve ? experimentState(sleeve, account, today) : null,
    discretionary,
    pnl,
    realized,
    unrealized,
    fills,
    rate: executionOf(account).rate,
    violations,
    draft: weeklyReview(account, today),
  }
}

// Next week's dates to prepare for: the month's last trading day (monthly
// rebalancing), revenue and statement deadlines, closed days and the
// experiment's end.
export function nextWeekEvents(today: string, experimentEnd = ''): { date: string; what: string }[] {
  const days: string[] = []
  for (let i = 1; i <= 7; i++) days.push(new Date(Date.parse(today) + i * DAY).toISOString().slice(0, 10))
  const out = eventsBetween(days[0], days[days.length - 1])
  for (const d of days) {
    if (isTradingDay(d) && isMonthEndTradingDay(d)) out.push({ date: d, what: '月底最後一個交易日：低波動換股、月頻卡片判斷' })
  }
  for (const d of days) {
    const weekday = new Date(`${d}T00:00:00Z`).getUTCDay()
    if (weekday !== 0 && weekday !== 6 && !isTradingDay(d)) out.push({ date: d, what: '休市' })
  }
  if (experimentEnd && days.includes(experimentEnd)) out.push({ date: experimentEnd, what: '實驗部位期滿：全部賣出' })
  return out.sort((a, b) => a.date.localeCompare(b.date))
}
