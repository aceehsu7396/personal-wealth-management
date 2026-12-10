import type { ExperimentSleeve, InvestmentPolicy, PaperAccount, TradingStrategy } from '../storage/schema'
import { strategyPnl } from './fund'

// The experiment sleeve of the investment policy (handbook 10 §7「實驗部位」): a card
// marked as experiment trades its own capital with its own loss cap and
// target, once. It is sized and checked by these instead of the per-trade
// risk rule, and reaching the target, the loss cap or the end date sells
// everything and ends it.

export type ExperimentStatus = 'before' | 'active' | 'target' | 'stopped' | 'ended'

export interface ExperimentState {
  sleeve: ExperimentSleeve
  // The account's profit so far (sold plus held).
  pnl: number
  // Cost of what it holds.
  invested: number
  // How much more it may lose: the cap, less any loss so far.
  room: number
  status: ExperimentStatus
  reason: string
}

const money = (v: number) => `${Math.round(v).toLocaleString()} 元`
const round2 = (v: number) => Math.round(v * 100) / 100

export function experimentOf(policy: Pick<InvestmentPolicy, 'experiment'>, strategy?: Pick<TradingStrategy, 'experiment'>): ExperimentSleeve | null {
  return strategy?.experiment && policy.experiment ? policy.experiment : null
}

export function experimentState(sleeve: ExperimentSleeve, account: PaperAccount, today: string): ExperimentState {
  const { pnl } = strategyPnl(account)
  const invested = account.positions.reduce((s, p) => s + p.avgCost * p.shares, 0)
  const room = Math.max(0, sleeve.maxLoss + Math.min(0, pnl))
  const base = { sleeve, pnl, invested, room }
  if (pnl >= sleeve.target) return { ...base, status: 'target', reason: `損益 ${money(pnl)} 已達目標 ${money(sleeve.target)}，實驗結束` }
  if (pnl <= -sleeve.maxLoss) return { ...base, status: 'stopped', reason: `損益 ${money(pnl)} 已達虧損上限 ${money(sleeve.maxLoss)}，實驗停止，不再進場` }
  if (sleeve.end && today > sleeve.end) return { ...base, status: 'ended', reason: `實驗期間到 ${sleeve.end} 為止，已經結束` }
  if (sleeve.start && today < sleeve.start) return { ...base, status: 'before', reason: `實驗從 ${sleeve.start} 開始，之前不進場` }
  return { ...base, status: 'active', reason: '' }
}

export const experimentOver = (s: ExperimentState) => s.status === 'target' || s.status === 'stopped' || s.status === 'ended'

// A buy in the experiment: the capital left, and the stop at which the
// whole remaining loss budget is used.
export function experimentEntry(s: ExperimentState, price: number, cash: number): { shares: number; stopLoss: number; basis: string[] } {
  const budget = Math.max(0, Math.min(s.sleeve.capital - s.invested, cash))
  const shares = Math.floor(budget / (price * 1.002))
  const stopLoss = shares > 0 ? Math.max(0, round2(price - s.room / shares)) : 0
  const drop = price > 0 && stopLoss > 0 ? ((price - stopLoss) / price) * 100 : 100
  return {
    shares,
    stopLoss,
    basis: [
      `${s.sleeve.name}：本金 ${money(s.sleeve.capital)}，已投入 ${money(s.invested)}；這筆 ${shares.toLocaleString()} 股，約 ${money(shares * price)}`,
      `停損 = ${price} − 剩餘可虧 ${money(s.room)} ÷ ${shares.toLocaleString()} 股 = ${stopLoss}（約 −${drop.toFixed(1)}%）；跳空時實際虧損可能更多`,
      `損益達 ${money(s.sleeve.target)} 全部賣出${s.sleeve.end ? `；${s.sleeve.end} 期滿全部賣出` : ''}`,
      '實驗部位依投資政策另外簽署的本金與虧損上限下單，不套用每筆 1% 與局勢部位倍數',
    ],
  }
}

// The required checks of an experiment buy, in place of the per-trade
// risk and open-risk ones.
export function experimentChecks(s: ExperimentState, order: { price: number; shares: number; stopLoss?: number }): { text: string; passed: boolean }[] {
  const cost = order.price * order.shares
  const left = s.sleeve.capital - s.invested
  const stop = order.stopLoss !== undefined && order.stopLoss > 0 && order.stopLoss < order.price ? order.stopLoss : null
  const risk = stop === null ? Infinity : order.shares * (order.price - stop)
  return [
    { text: s.status === 'active' ? `${s.sleeve.name}進行中` : s.reason, passed: s.status === 'active' },
    { text: `投入 ${money(cost)}，本金還可投入 ${money(left)}`, passed: cost <= left * 1.005 },
    {
      text: stop === null ? '實驗部位買進也必須設停損，且低於買進價' : `停損風險 ${money(risk)}，剩餘可虧 ${money(s.room)}`,
      passed: stop !== null && risk <= s.room + 1,
    },
  ]
}
