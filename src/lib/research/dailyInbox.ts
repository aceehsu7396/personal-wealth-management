import type { PaperAccount, StockThesis, StrategyComparison, TradingStrategy } from '../storage/schema'
import { findDuplicate } from '../backtest/cardGroups'
import { cardDraftOf, entryLabel, reliablePass } from '../backtest/comparisonCard'
import { qualifies, type DailyItem, type DailyRun } from './dailyResearch'
import { failedKey } from '../backtest/strategyProfiles'

// 今日研究 on the research page: each stock of the day's run as one row
// with its three checks, 體檢 → 回測 → 虛擬, so a stock that passed goes to
// paper trading in one click.

export type InboxGroup = 'ready' | 'tested' | 'below'

export const INBOX_GROUP_LABELS: Record<InboxGroup, string> = {
  ready: '可加入虛擬',
  tested: '回測未過或證據不足',
  below: '未達留意',
}

type Row = StrategyComparison['rows'][number]

export interface InboxPass {
  row: Row
  label: string
  // The card the daily import made from this row (same template,
  // parameters and symbol), and its paper account if it has joined.
  card?: TradingStrategy
  account?: PaperAccount
  // The strategy failed validation (handbook 附錄 I): shown for reference,
  // not offered for paper trading.
  failed: boolean
}

export interface InboxRow {
  item: DailyItem
  group: InboxGroup
  thesis?: StockThesis
  test: { tone: 'good' | 'warn' | 'muted'; text: string }
  passes: InboxPass[]
}

const pct = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(1)}%`)

function testOf(item: DailyItem, all: InboxPass[]): InboxRow['test'] {
  let passes = all
  if (!item.auto) return { tone: 'muted', text: '沒有體檢，未回測' }
  if (!qualifies(item.rating)) return { tone: 'muted', text: '未達留意，未回測' }
  const c = item.comparison
  if (!c) return item.error?.startsWith('回測失敗') ? { tone: 'warn', text: '回測失敗，稍後的排程會補跑' } : { tone: 'muted', text: '尚未回測' }
  const hold = c.rows.find((r) => r.entry.template === 'buy_hold')?.stats?.outOfSample?.cagr
  const valid = passes.filter((p) => !p.failed)
  if (passes.length > 0 && valid.length === 0) {
    const oos = passes[0].row.stats?.outOfSample?.cagr
    return { tone: 'warn', text: `${passes[0].label} 樣本外 ${pct(oos)} vs 持有 ${pct(hold)}：這個策略未通過驗證，僅供參考` }
  }
  if (passes.length > 0) {
    passes = valid
    const best = passes[0].row
    const oos = best.stats?.outOfSample?.cagr
    // Passed on risk (smaller drawdown, better Sharpe) while earning less.
    const lessLoss = oos !== undefined && hold !== undefined && oos < hold ? '・以少賠通過' : ''
    return { tone: 'good', text: `✓ ${passes[0].label} 樣本外 ${pct(oos)} vs 持有 ${pct(hold)}${lessLoss}${passes.length > 1 ? `（另 ${passes.length - 1} 個範本通過）` : ''}` }
  }
  if (c.rows.some((r) => r.entry.role === 'signal' && r.passed === true)) return { tone: 'warn', text: '有範本通過，但交易少於 20 筆，證據不足' }
  return { tone: 'muted', text: '✗ 沒有範本在樣本外勝過持有' }
}

export function inboxRows(run: DailyRun, ctx: { theses: StockThesis[]; strategies: TradingStrategy[]; accounts: PaperAccount[] }): InboxRow[] {
  return run.items.map((item) => {
    const thesis = ctx.theses.find((t) => t.ticker.trim().toUpperCase() === item.code)
    const c = item.comparison
    const passes: InboxPass[] = c
      ? c.rows
          .filter(reliablePass)
          // Best out-of-sample return first.
          .sort((a, b) => (b.stats?.outOfSample?.cagr ?? -Infinity) - (a.stats?.outOfSample?.cagr ?? -Infinity))
          .map((row) => {
            const card = findDuplicate(ctx.strategies, cardDraftOf({ ...c, id: '', createdAt: '' }, row, [], 1, ''))
            return { row, label: entryLabel(row.entry), card, account: card && ctx.accounts.find((a) => a.strategyId === card.id), failed: failedKey(row.entry.key) }
          })
      : []
    const group: InboxGroup = !item.auto || !qualifies(item.rating) ? 'below' : passes.some((p) => !p.failed) ? 'ready' : 'tested'
    return { item, group, thesis, test: testOf(item, passes), passes }
  })
}
