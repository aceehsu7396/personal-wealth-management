import type { Bar } from '../market/priceHistory'
import type { PaperAccount, PaperOrder } from '../storage/schema'
import { tradeCheck, eventsBetween, type TradeCheck } from '../calculations/tradeCheck'
import { atr } from '../backtest/indicators'
import { snap } from '../trades/orderTicket'
import { STOP_ATR_MULTIPLE } from '../research/signals'
import { tradingDayAfter } from '../market/tradingCalendar'
import type { MarketEvent } from '../market/events'
import { strategyPnl } from './fund'

// The C track's practice ticket (handbook 附錄 G §3, §6): when the site's
// 拉回 signal shows, the card's rule turned into prices, the pre-trade
// numbers, the dates in the holding period, and the reasons not to take
// the trade, worked out by rule (no AI service): some stop the order, the
// rest are for the trader to answer before ordering.

export const PRACTICE = {
  // Most a trade may lose (NT$), the reward in R, and the holding period.
  risk: 2000,
  rewardR: 2,
  days: 20,
  // Trades a week: fewer in the leave's first two months, and a week's
  // pause once the realized loss reaches this.
  firstMonthsPerWeek: 2,
  perWeek: 3,
  pauseLoss: 20_000,
  // Below this share of trades reaching the target first, most trades end
  // at the time exit; above these, the cost or the swings are flagged.
  lowTargetShare: 0.2,
  costShare: 0.1,
  highVolatility: 0.5,
} as const

export interface PracticePlan {
  symbol: string
  entry: number
  stop: number
  target: number
  shares: number
  // The last trading day it may be held.
  until: string
}

export interface PracticeEvent {
  date: string
  what: string
  // A statement, conference or ex-dividend: the rule avoids these.
  blocks: boolean
}

export interface Objection {
  // 'block' stops the order; 'answer' asks for a reply first.
  level: 'block' | 'answer'
  text: string
}

export interface PracticeTicket {
  plan: PracticePlan
  check: TradeCheck
  events: PracticeEvent[]
  objections: Objection[]
}

// The card's prices from the signal day's close and ATR: the stop 2.5
// ATRs below (snapped up, so a tick never adds to the loss), the shares
// the 2,000 risk allows (odd lots), the target at 2R (snapped up).
export function practicePlan(code: string, close: number, atr: number, signalDate: string): PracticePlan {
  const stop = snap(close - STOP_ATR_MULTIPLE * atr, 'TW', code, 'up')
  const perShare = close - stop
  const shares = perShare > 0 ? Math.floor(PRACTICE.risk / perShare) : 0
  const target = snap(close + PRACTICE.rewardR * perShare, 'TW', code, 'up')
  let until = signalDate
  for (let i = 0; i < PRACTICE.days; i++) until = tradingDayAfter(until)
  return { symbol: `TW:${code}`, entry: close, stop, target, shares, until }
}

// Weeks run Monday to Sunday (Taiwan dates).
export function weekStart(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}

const taipeiDate = (iso: string) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 10)
const addMonths = (iso: string, months: number) => {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + months)
  return d.toISOString().slice(0, 10)
}

// The week's limit: two in the leave's first two months, three after it
// and before it (a trial run before the leave uses the later limit).
export function weeklyLimit(today: string, leaveStart?: string): number {
  return leaveStart && today >= leaveStart && today < addMonths(leaveStart, 2) ? PRACTICE.firstMonthsPerWeek : PRACTICE.perWeek
}

// The practice buys placed this week (not cancelled).
export function tradesThisWeek(account: PaperAccount, today: string): number {
  const from = weekStart(today)
  return account.orders.filter((o) => o.side === 'buy' && o.status !== 'cancelled' && taipeiDate(o.createdAt) >= from && taipeiDate(o.createdAt) <= today).length
}

// Paused: the realized loss has reached the limit and the last losing
// sale was within the past week.
export function pausedUntil(account: PaperAccount, today: string): string | null {
  if (strategyPnl(account).realized > -PRACTICE.pauseLoss) return null
  const lastLoss = account.orders
    .filter((o) => o.status === 'filled' && o.side === 'sell' && (o.realizedPnl ?? 0) < 0 && o.filledAt)
    .map((o) => o.filledAt!.slice(0, 10))
    .sort()
    .pop()
  if (!lastLoss) return null
  const d = new Date(`${lastLoss}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 7)
  const end = d.toISOString().slice(0, 10)
  return today < end ? end : null
}

const BLOCKING_KINDS = new Set(['conference', 'quarterly', 'annual', 'exdiv'])

// The dates in the holding period: each month's revenue (by the 10th,
// allowed), statement deadlines and ex-dividend dates, and the company's
// own events from the site's event file (conferences, statements).
export function practiceEvents(code: string, from: string, until: string, exDividend: string[], company: MarketEvent[]): PracticeEvent[] {
  const out: PracticeEvent[] = eventsBetween(from, until, exDividend).map((e) => ({ date: e.date, what: e.what, blocks: !e.what.startsWith('月營收') }))
  for (const e of company) {
    if (e.ticker !== code || e.date < from || e.date > until) continue
    if (out.some((x) => x.date === e.date && x.what.includes(e.title))) continue
    out.push({ date: e.date, what: e.title, blocks: BLOCKING_KINDS.has(e.kind) })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}

const pct = (v: number) => `${Math.round(v * 100)}%`
const money = (v: number) => `${Math.round(v).toLocaleString()} 元`

export interface ObjectionContext {
  account?: PaperAccount
  today: string
  leaveStart?: string
  // Cash left for the C account (its 資金上限, within the pool).
  cash?: number
}

// The reasons not to take the trade (附錄 G §6 唱反調, by rule).
export function objections(plan: PracticePlan, check: TradeCheck, events: PracticeEvent[], ctx: ObjectionContext): Objection[] {
  const out: Objection[] = []
  for (const e of events.filter((x) => x.blocks)) out.push({ level: 'block', text: `持有期間 ${e.date} 有「${e.what}」：C 的規則避開財報、法說會與除權息` })
  if (plan.shares <= 0) out.push({ level: 'block', text: '停損離收盤太遠，2,000 元的風險連 1 股都買不到' })
  if (ctx.account) {
    const limit = weeklyLimit(ctx.today, ctx.leaveStart)
    const used = tradesThisWeek(ctx.account, ctx.today)
    if (used >= limit) out.push({ level: 'block', text: `這週已經下了 ${used} 筆，C 每週最多 ${limit} 筆` })
    const paused = pausedUntil(ctx.account, ctx.today)
    if (paused) out.push({ level: 'block', text: `累計虧損已達 ${money(PRACTICE.pauseLoss)}：暫停到 ${paused}，先和 AI 檢討` })
    if (ctx.account.positions.some((p) => p.symbol === plan.symbol)) out.push({ level: 'block', text: 'C 已經持有這一檔，不重複買進' })
    const held = ctx.account.positions.filter((p) => p.symbol !== plan.symbol)
    if (held.length > 0) {
      const open = held.reduce((s, p) => s + p.shares * Math.max(p.lastPrice - (p.stopLoss ?? p.lastPrice), 0), 0)
      out.push({ level: 'answer', text: `C 已經持有 ${held.length} 檔（停損風險約 ${money(open)}）；大盤下跌時會一起跌，加上這筆最多虧約 ${money(open + PRACTICE.risk)}` })
    }
  }
  const cost = plan.shares * plan.entry * 1.002
  if (ctx.cash !== undefined && cost > ctx.cash) out.push({ level: 'block', text: `需要約 ${money(cost)}，C 的資金上限內只剩 ${money(ctx.cash)}` })
  const o = check.odds
  if (o && o.target < PRACTICE.lowTargetShare)
    out.push({ level: 'answer', text: `過去同樣的距離，${PRACTICE.days} 天內先到目標只有 ${pct(o.target)}、先到停損 ${pct(o.stop)}、兩個都沒到 ${pct(o.expiry)}：這筆多半會到期賣出，不是 2 賺 1 賠` })
  if (check.costShareOfRisk > PRACTICE.costShare) out.push({ level: 'answer', text: `一個來回的成本約 ${money(check.roundTrip)}，占可虧金額 ${pct(check.costShareOfRisk)}` })
  if (check.volatility > PRACTICE.highVolatility) out.push({ level: 'answer', text: `年化波動 ${pct(check.volatility)}，比一般大型股高，跳空時可能虧超過 2,000 元` })
  if (plan.target > check.high52) out.push({ level: 'answer', text: `目標 ${plan.target} 高於近一年高點 ${Math.round(check.high52 * 100) / 100}，要創新高才碰得到` })
  return out
}

export function practiceTicket(input: {
  code: string
  bars: Bar[]
  signalDate: string
  exDividend: string[]
  company: MarketEvent[]
  etf: boolean
  feeDiscount?: number
  ctx: ObjectionContext
}): PracticeTicket {
  const last = input.bars[input.bars.length - 1]
  const atrNow = atr(input.bars, 14).at(-1) ?? NaN
  const plan = practicePlan(input.code, last.close, atrNow, input.signalDate)
  const check = tradeCheck({ bars: input.bars, entry: plan.entry, stop: plan.stop, target: plan.target, days: PRACTICE.days, risk: PRACTICE.risk, etf: input.etf, feeDiscount: input.feeDiscount })
  const events = practiceEvents(input.code, input.signalDate, plan.until, input.exDividend, input.company)
  return { plan, check, events, objections: objections(plan, check, events, input.ctx) }
}

// The text to give Claude Code for a deeper devil's advocate.
export function practicePrompt(name: string, t: PracticeTicket, answers: string[]): string {
  const { plan, check } = t
  const o = check.odds
  return [
    `我想在 C 軌（多頭拉回練習）買 ${plan.symbol.replace('TW:', '')} ${name}：進場限價 ${plan.entry}、停損 ${plan.stop}、目標 ${plan.target}、${plan.shares} 股，最多持有到 ${plan.until}。`,
    `檢核：停損 ${check.stopAtr.toFixed(1)} 倍 ATR（ATR ${check.atr.toFixed(2)}）、報酬是風險的 ${check.reward.toFixed(1)} 倍、來回成本約 ${Math.round(check.roundTrip)} 元、年化波動 ${pct(check.volatility)}${o ? `；過去同樣距離先到目標 ${pct(o.target)}、先到停損 ${pct(o.stop)}、都沒到 ${pct(o.expiry)}` : ''}。`,
    `期間事件：${t.events.length > 0 ? t.events.map((e) => `${e.date} ${e.what}`).join('；') : '沒有'}。`,
    `網站列出的反方理由與我的回應：${t.objections.map((x, i) => `${x.text}${answers[i] ? `（我的回應：${answers[i]}）` : ''}`).join('；') || '沒有'}。`,
    '請唱反調：再列出我沒想到、不該做這筆的理由，不要預測漲跌。',
  ].join('\n')
}

// What a practice position still needs (附錄 G §3): the target's limit
// sell once bought, and the time exit once its period is over.
export interface PracticeReminder {
  symbol: string
  kind: 'target' | 'expire'
  shares: number
  price?: number
  text: string
}

export function practiceReminders(account: PaperAccount, today: string): PracticeReminder[] {
  const out: PracticeReminder[] = []
  for (const p of account.positions) {
    const buy = [...account.orders].reverse().find((o): o is PaperOrder & { practice: NonNullable<PaperOrder['practice']> } => o.symbol === p.symbol && o.side === 'buy' && o.status === 'filled' && !!o.practice)
    if (!buy) continue
    const { target, until } = buy.practice
    const sym = p.symbol.replace('TW:', '')
    if (today > until) {
      out.push({ symbol: p.symbol, kind: 'expire', shares: p.shares, text: `${sym} ${p.name} 已持有到 ${until}，依規則到期賣出` })
      continue
    }
    const sellOpen = account.orders.some((o) => o.symbol === p.symbol && o.side === 'sell' && o.status === 'open')
    if (!sellOpen) out.push({ symbol: p.symbol, kind: 'target', shares: p.shares, price: target, text: `${sym} ${p.name} 已成交，掛目標 ${target} 的限價賣單` })
  }
  return out
}
