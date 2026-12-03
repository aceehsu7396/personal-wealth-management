import { computeStats, deflatedSharpe, splitStats, type BacktestResult, type StatsSplit } from '../backtest/engine'
import { outOfSampleVerdict, type PassVerdict } from '../backtest/passRule'
import type { BacktestStats } from '../storage/schema'
import { seededRandom, type SimResult } from './portfolio'
import { OOS_FRACTION } from './spec'

// The pass criteria of handbook 附錄 F §5, computed from simulate() runs.

export const dailyReturns = (r: BacktestResult) => r.index.slice(1).map((v, i) => v / r.index[i] - 1)

export function statsOf(r: BacktestResult): StatsSplit {
  return splitStats(r, OOS_FRACTION)
}

export function verdict(strategy: StatsSplit, benchmark: StatsSplit): PassVerdict {
  return outOfSampleVerdict(strategy.outOfSample, benchmark.outOfSample)
}

// Stationary block bootstrap (Politis & Romano 1994) of the mean daily
// excess return, annualised (× 252): the 90% interval.
export function excessInterval(strategy: number[], benchmark: number[], meanBlock = 20, draws = 2000, seed = 1): { mean: number; lo: number; hi: number } {
  const n = Math.min(strategy.length, benchmark.length)
  const diff = Array.from({ length: n }, (_, i) => strategy[i] - benchmark[i])
  const mean = (diff.reduce((a, b) => a + b, 0) / n) * 252
  const random = seededRandom(seed)
  const means: number[] = []
  for (let d = 0; d < draws; d++) {
    let sum = 0
    let i = Math.floor(random() * n)
    for (let k = 0; k < n; k++) {
      sum += diff[i]
      // A new block with probability 1 / meanBlock.
      i = random() < 1 / meanBlock ? Math.floor(random() * n) : (i + 1) % n
    }
    means.push((sum / n) * 252)
  }
  means.sort((a, b) => a - b)
  return { mean, lo: means[Math.floor(draws * 0.05)], hi: means[Math.floor(draws * 0.95) - 1] }
}

// Stats over [from, to]: from the last close before `from` (so the first
// day's return counts) to the last close on or before `to`.
export function statsBetween(r: BacktestResult, from: string, to: string): BacktestStats | null {
  let i = -1
  for (let k = r.dates.length - 1; k >= 0; k--) if (r.dates[k] < from) { i = k; break }
  if (i < 0) i = r.dates.findIndex((d) => d >= from)
  let j = -1
  for (let k = r.dates.length - 1; k >= 0; k--) if (r.dates[k] <= to) { j = k; break }
  return i >= 0 && j > i ? computeStats(r, i, j) : null
}

export const SUBPERIODS: [string, string][] = [
  ['2014-04-01', '2018-03-31'],
  ['2018-04-01', '2022-03-31'],
  ['2022-04-01', '2026-11-30'],
]

// Annual one-way turnover (sales ÷ average value) and the yearly cost drag.
export function turnover(r: SimResult): { annual: number; costDrag: number } {
  const years = (Date.parse(r.dates[r.dates.length - 1]) - Date.parse(r.dates[0])) / (365.25 * 86_400_000)
  const avg = r.equity.reduce((a, b) => a + b, 0) / r.equity.length
  const sold = r.fills.filter((f) => f.side === 'sell').reduce((a, f) => a + f.value, 0)
  return { annual: sold / avg / years, costDrag: r.costs / avg / years }
}

export const deflated = (r: BacktestResult, trials: number) => deflatedSharpe(dailyReturns(r), trials)

export interface Check {
  label: string
  passed: boolean
  detail: string
}

export type Conclusion = '有效' | '有效但不穩定' | '無效' | '回測有誤，待修正'

export interface Assessment {
  checks: Check[]
  subperiods: { from: string; to: string; strategy: number | null; benchmark: number | null; sameDirection: boolean }[]
  conclusion: Conclusion
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`

// §5: items 2–7 for one version, given item 1 (correctness) and the counts.
export function assess(input: {
  correctness: boolean
  strategy: SimResult
  holdBench: SimResult
  wholeList: SimResult
  randomSharpes: number[]
  trials: number
  periods: { count: number; label: string; passed: boolean }
}): Assessment {
  const s = statsOf(input.strategy)
  const a = statsOf(input.holdBench)
  const b = statsOf(input.wholeList)
  const vsA = verdict(s, a)
  const vsB = verdict(s, b)
  const sharpe = s.outOfSample?.sharpe ?? null
  const beaten = sharpe === null ? 0 : input.randomSharpes.filter((x) => x < sharpe).length / Math.max(1, input.randomSharpes.length)
  const ds = deflated(input.strategy, input.trials)
  const ci = excessInterval(dailyReturns(input.strategy), dailyReturns(input.wholeList))
  const checks: Check[] = [
    { label: '1. 正確性檢查（第一、二層）', passed: input.correctness, detail: input.correctness ? '全部 ✓' : '有未通過的檢查' },
    { label: '2. 樣本外勝過 0050', passed: vsA.passed, detail: vsA.reason },
    { label: '3. 樣本外勝過不選股（B）', passed: vsB.passed, detail: vsB.reason },
    { label: '4. 樣本夠多', passed: input.periods.passed, detail: input.periods.label },
    { label: '5. 樣本外夏普比率贏過 95% 隨機組合（C）', passed: beaten >= 0.95, detail: `贏過 ${pct(beaten)} 的隨機組合（夏普 ${sharpe?.toFixed(2) ?? '—'}）` },
    { label: `6. 校正後機率 ≥ 0.95（試驗 ${input.trials} 次）`, passed: (ds?.probability ?? 0) >= 0.95, detail: ds ? `校正後機率 ${ds.probability.toFixed(3)}` : '資料不足' },
    { label: '7. 相對 B 的年化超額報酬，90% 信賴區間下限 > 0', passed: ci.lo > 0, detail: `平均 ${pct(ci.mean)}，90% 區間 ${pct(ci.lo)}～${pct(ci.hi)}` },
  ]
  const full = (s.full.cagr - b.full.cagr) >= 0
  const subperiods = SUBPERIODS.map(([from, to]) => {
    const x = statsBetween(input.strategy, from, to)?.cagr ?? null
    const y = statsBetween(input.wholeList, from, to)?.cagr ?? null
    return { from, to, strategy: x, benchmark: y, sameDirection: x !== null && y !== null && (x - y >= 0) === full }
  })
  const conclusion: Conclusion = !input.correctness
    ? '回測有誤，待修正'
    : checks.slice(1).some((c) => !c.passed)
      ? '無效'
      : subperiods.every((p) => p.sameDirection)
        ? '有效'
        : '有效但不穩定'
  return { checks, subperiods, conclusion }
}
