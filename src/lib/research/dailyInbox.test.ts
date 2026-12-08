import { describe, expect, it } from 'vitest'
import type { PaperAccount, StockThesis, StrategyComparison, TradingStrategy } from '../storage/schema'
import type { AutoResearch } from './autoResearch'
import type { DailyComparison, DailyRun } from './dailyResearch'
import { inboxRows } from './dailyInbox'

const st = (cagr: number, trades = 30) => ({ totalReturn: cagr, cagr, maxDrawdown: -0.1, sharpe: 1, trades, winRate: 0.5, profitFactor: 1.5, exposure: 0.5 })
const split = (oos: number, trades = 30) => ({ full: st(oos, trades), inSample: st(oos, trades), outOfSample: st(oos, trades) })
type Row = StrategyComparison['rows'][number]
const row = (key: string, template: Row['entry']['template'], passed: boolean | null, oos: number, trades = 30, role: 'signal' | 'benchmark' = 'signal'): Row =>
  ({ entry: { key, label: key, template, params: { fast: key.length }, role }, stats: split(oos, trades), passed, verdictReason: '', warnings: [], costSensitive: null, deflatedProbability: null, avgR: null }) as Row
const comparison = (symbol: string, rows: Row[]): DailyComparison =>
  ({ symbol, name: '', start: '', end: '', initialCapital: 1, outOfSampleStart: null, round: 0, trials: 1, rows, summary: { kind: 'edge', headline: '', details: [], ranking: [] }, equity: [] }) as DailyComparison
const auto = { kind: 'stock', name: 'X', industry: '', fetchedAt: 'z' } as unknown as AutoResearch

describe('今日研究 rows', () => {
  const hold = row('持有', 'buy_hold', null, 0.06, 1, 'benchmark')
  const run: DailyRun = {
    date: '2026-12-02',
    skipped: [],
    items: [
      { screenId: 'value', screenName: '價值', code: '1102', name: '亞泥', auto, rating: 'caution', comparison: comparison('TW:1102', [hold, row('均線', 'ma_cross', true, 0.08), row('趨勢濾網', 'ma_cross', true, 0.12, 40), row('少', 'donchian', true, 0.2, 5)]) },
      { screenId: 'large', screenName: '大型權值', code: '2303', name: '聯電', auto, rating: 'strong', comparison: comparison('TW:2303', [hold, row('均線', 'ma_cross', true, 0.1, 12)]) },
      { screenId: 'growth', screenName: '成長', code: '6416', name: '瑞祺電通', auto, rating: 'strong', comparison: comparison('TW:6416', [hold, row('均線', 'ma_cross', false, 0.01)]) },
      { screenId: 'momentum', screenName: '動能', code: '2413', name: '環科', auto, rating: 'caution', error: '回測失敗：逾時' },
      { screenId: 'income', screenName: '高股息', code: '2412', name: '中華電', auto, rating: 'weak' },
    ],
  }
  const card = { id: 'c1', name: '', template: 'ma_cross', params: { fast: 2 }, symbols: ['TW:1102'], status: 'paper' } as unknown as TradingStrategy
  const thesis = { id: 't1', ticker: '1102' } as StockThesis
  const account = { id: 'a1', strategyId: 'c1' } as PaperAccount
  const rows = inboxRows(run, { theses: [thesis], strategies: [card], accounts: [account] })

  it('groups by how far each stock got', () => {
    expect(rows.map((r) => r.group)).toEqual(['ready', 'tested', 'tested', 'tested', 'below'])
  })

  it('lists reliable passes best first, with their card and paper account', () => {
    const r = rows[0]
    expect(r.thesis?.id).toBe('t1')
    expect(r.passes.map((p) => p.label)).toEqual(['趨勢濾網', '均線'])
    expect(r.passes[1].card?.id).toBe('c1')
    expect(r.passes[1].account?.id).toBe('a1')
    expect(r.passes[0].card).toBeUndefined()
    expect(r.test).toEqual({ tone: 'good', text: '✓ 趨勢濾網 樣本外 12.0% vs 持有 6.0%（另 1 個範本通過）' })
  })

  it('says when a template passed by losing less, not by earning more', () => {
    const lower: DailyRun = { ...run, items: [{ ...run.items[0], comparison: comparison('TW:1102', [hold, row('均線', 'ma_cross', true, 0.04)]) }] }
    expect(inboxRows(lower, { theses: [], strategies: [], accounts: [] })[0].test.text).toBe('✓ 均線 樣本外 4.0% vs 持有 6.0%・以少賠通過')
  })

  it('shows a strategy that failed validation for reference only', () => {
    // chip_flow is 外資籌碼濾網, failed in handbook 附錄 I (S1).
    const failed: DailyRun = { ...run, items: [{ ...run.items[0], comparison: comparison('TW:1102', [hold, row('chip_flow', 'chip_flow', true, 0.2)]) }] }
    const [r] = inboxRows(failed, { theses: [], strategies: [], accounts: [] })
    expect(r.group).toBe('tested')
    expect(r.passes[0].failed).toBe(true)
    expect(r.test).toEqual({ tone: 'warn', text: 'chip_flow 樣本外 20.0% vs 持有 6.0%：這個策略未通過驗證，僅供參考' })
  })

  it('says why the others are not ready', () => {
    expect(rows.slice(1).map((r) => r.test.text)).toEqual(['有範本通過，但交易少於 20 筆，證據不足', '✗ 沒有範本在樣本外勝過持有', '回測失敗，稍後的排程會補跑', '未達留意，未回測'])
  })
})
