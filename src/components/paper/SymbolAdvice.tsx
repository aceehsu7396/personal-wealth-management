import type { PaperAccount, PaperFunds } from '../../lib/storage/schema'
import { symbolAdvice } from '../../lib/paper/assistant'
import { Badge } from '../ui'

const muted = 'text-xs text-gray-600 dark:text-gray-400'

// Today's suggestion for one symbol, opened in place under its row: the
// action, why, and the prices that would change it. 到助手下單 jumps to the
// full row in the 進出場助手, where the order is placed.
export function SymbolAdvice({
  account,
  symbol,
  accounts,
  funds,
  canSignal,
  onGo,
}: {
  account: PaperAccount
  symbol: string
  accounts?: PaperAccount[]
  funds?: PaperFunds
  canSignal: boolean
  onGo: () => void
}) {
  const box = 'rounded-md border border-indigo-200 bg-indigo-50/50 p-3 text-sm dark:border-indigo-800 dark:bg-indigo-950/30'
  if (!canSignal) return <div className={box}><p className={muted}>這個策略是主觀判斷，進出場助手不產生建議；照你的策略卡規則決定。</p></div>
  const a = symbolAdvice(account, symbol, accounts, funds)
  if (a.status === 'none') return <div className={box}><p className={muted}>今天還沒產生建議：交易日收盤後打開網站會自動「更新收盤價並產生建議」。</p></div>
  if (a.status === 'missing') return <div className={box}><p className={muted}>{a.date} 的建議裡沒有這檔：它不在策略卡的標的裡，助手不判斷它。</p></div>
  const actionable = ['enter', 'exit', 'stop_hit', 'raise_stop'].includes(a.item.kind)
  return (
    <div className={box}>
      <div className="flex flex-wrap items-baseline gap-2">
        <Badge tone={actionable ? 'good' : 'info'}>{a.kind}</Badge>
        <span className="font-semibold text-gray-900 dark:text-gray-100">{a.action}</span>
        <span className={muted}>依 {a.date} 收盤</span>
      </div>
      <p className="mt-1 text-gray-700 dark:text-gray-300">{a.todo}</p>
      {a.reading && <p className={`mt-1 ${muted}`}>規則讀數：{a.reading}</p>}
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 text-xs tabular-nums">
        <dt className="text-gray-600 dark:text-gray-400">進場</dt>
        <dd className="text-gray-900 dark:text-gray-100">{a.entry}</dd>
        <dt className="text-gray-600 dark:text-gray-400">出場</dt>
        <dd className="text-gray-900 dark:text-gray-100">{a.exit}</dd>
      </dl>
      <button type="button" onClick={onGo} className="mt-2 text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-400">
        {actionable ? '到助手下單 ↓' : '到進出場助手看完整說明 ↓'}
      </button>
    </div>
  )
}

// The symbol as a toggle that opens its suggestion under the row.
export function SymbolToggle({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} title="看今日建議" className="text-left font-medium text-indigo-700 hover:underline dark:text-indigo-400">
      {open ? '▾' : '▸'} {children}
    </button>
  )
}
