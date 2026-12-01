import type { BacktestRun, PaperAccount, PaperOrder, TradingStrategy } from '../storage/schema'
import { monthsBetween } from './traderReadiness'
import { outOfSampleVerdict } from '../backtest/passRule'
import { cadenceOf } from '../backtest/weekly'

// A strategy has proven itself on paper after this much forward practice.
export const PAPER_RULES = { months: 3, fills: 10 } as const
// Weekly cards trade far less often: the same three months, fewer fills
// (confirmed 2026-11-17).
export const WEEKLY_PAPER_RULES = { months: 3, fills: 6 } as const

export type PaperRules = { months: number; fills: number }

export function paperRulesFor(strategy?: Pick<TradingStrategy, 'template' | 'cadence'>): PaperRules {
  return strategy && cadenceOf(strategy.template, strategy.cadence) === 'weekly' ? WEEKLY_PAPER_RULES : PAPER_RULES
}

export function paperFills(account: PaperAccount): PaperOrder[] {
  return account.orders
    .filter((o) => o.status === 'filled' && o.filledAt)
    .sort((a, b) => (a.filledAt ?? '').localeCompare(b.filledAt ?? ''))
}

export function paperProgress(account: PaperAccount, today: string, rules: PaperRules = PAPER_RULES): { months: number; fills: number; qualifies: boolean } {
  const fills = paperFills(account)
  const months = fills.length > 0 ? Math.max(monthsBetween(fills[0].filledAt!.slice(0, 10), today), 0) : 0
  return { months, fills: fills.length, qualifies: months >= rules.months && fills.length >= rules.fills }
}

// Out of sample, beats buy-and-hold on return or on risk-adjusted terms.
export function backtestPasses(run: BacktestRun): boolean {
  return outOfSampleVerdict(run.stats.outOfSample, run.benchmark.outOfSample).passed
}

const pct1 = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(1)}%`)

// A card's backtests, newest first.
export const runsOf = (runs: BacktestRun[], strategyId: string) => runs.filter((r) => r.strategyId === strategyId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))

// The latest backtest in one line for a card's row: its out-of-sample
// return against buying and holding, and whether it passed.
export function latestRunLine(run: BacktestRun | undefined): string | null {
  if (!run) return null
  return `最新回測：樣本外 ${pct1(run.stats.outOfSample?.cagr)} vs 持有 ${pct1(run.benchmark.outOfSample?.cagr)}・${backtestPasses(run) ? '✓ 通過' : '✗ 未通過'}`
}

// Strategies with a linked paper account that meets PAPER_RULES.
export function paperProvenStrategies(
  strategies: TradingStrategy[],
  accounts: PaperAccount[],
  today: string,
): TradingStrategy[] {
  return strategies.filter((s) =>
    accounts.some((a) => a.strategyId === s.id && paperProgress(a, today, paperRulesFor(s)).qualifies),
  )
}

export interface LiveGate {
  backtestPassed: boolean
  paperProven: boolean
  allowed: boolean
}

// A strategy may trade real money once one of its own backtests passed
// out of sample and a linked paper account met PAPER_RULES.
export function liveGate(
  strategy: TradingStrategy,
  runs: BacktestRun[],
  accounts: PaperAccount[],
  today: string,
): LiveGate {
  const backtestPassed = runs.some((r) => r.strategyId === strategy.id && backtestPasses(r))
  const paperProven = accounts.some((a) => a.strategyId === strategy.id && paperProgress(a, today, paperRulesFor(strategy)).qualifies)
  return { backtestPassed, paperProven, allowed: backtestPassed && paperProven }
}
