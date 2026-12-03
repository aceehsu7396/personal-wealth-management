import { Link } from 'react-router-dom'
import { useAppStore } from '../../lib/storage/appStore'
import { ASSISTANT_KIND_LABELS, paperTodos } from '../../lib/paper/assistant'
import { formatSymbol } from '../../lib/backtest/templates'
import { todayIsoDate } from '../../lib/market/twse'

const SHOWN = 4

// One line at the top of every page while the paper accounts have
// suggestions to act on (handbook 10 §7): once 更新收盤價並產生建議 has
// run, each order to place or stop to raise, linked to its row in the
// assistant. It goes away as each is marked 照做, 修改 or 略過.
export function PaperTodoNotice() {
  const accounts = useAppStore((s) => s.paperAccounts)
  const strategies = useAppStore((s) => s.tradingStrategies)
  const todos = paperTodos(accounts, strategies, todayIsoDate())
  if (todos.length === 0) return null
  const severalAccounts = new Set(todos.map((t) => t.accountId)).size > 1
  const link = (accountId: string, symbol?: string) => `/sim/paper?account=${encodeURIComponent(accountId)}${symbol ? `&symbol=${encodeURIComponent(symbol)}` : ''}`
  return (
    <div role="status" className="border-b border-indigo-200 bg-indigo-50 dark:border-indigo-800 dark:bg-indigo-950/40">
      <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm text-indigo-950 dark:text-indigo-100">
        <span className="font-semibold">虛擬帳戶今日待處理 {todos.length} 筆</span>
        <span className="flex flex-wrap gap-x-2 gap-y-1 text-xs">
          {todos.slice(0, SHOWN).map((t) => (
            <Link key={`${t.accountId}|${t.kind}|${t.symbol}`} to={link(t.accountId, t.symbol)} className="font-medium underline-offset-2 hover:underline">
              {ASSISTANT_KIND_LABELS[t.kind]} {formatSymbol(t.symbol)}
              {severalAccounts && <span className="font-normal text-indigo-800 dark:text-indigo-300">（{t.accountName}）</span>}
            </Link>
          ))}
          {todos.length > SHOWN && <span>另 {todos.length - SHOWN} 筆</span>}
        </span>
        <Link to={link(todos[0].accountId)} className="ml-auto text-xs font-medium underline">
          到虛擬帳戶處理
        </Link>
      </div>
    </div>
  )
}
