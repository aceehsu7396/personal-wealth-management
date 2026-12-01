import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useAppStore } from '../../lib/storage/appStore'
import { runsOf } from '../../lib/calculations/strategyProgress'
import { symbolLabel, symbolNames } from '../../lib/backtest/cardGroups'
import { RunTable, type RunLine } from './RunTable'

const sameSymbols = (a: string[], b: string[]) => [...a].sort().join(',') === [...b].sort().join(',')

// The backtests of the symbols being compared, one line per strategy card.
// Every card's own runs live on the card (範本庫 → 我的策略卡); runs whose
// card is gone or never existed are listed here, since no card shows them.
export function RunRecords({ symbols }: { symbols: string[] }) {
  const runs = useAppStore((s) => s.backtestRuns)
  const strategies = useAppStore((s) => s.tradingStrategies)
  const accounts = useAppStore((s) => s.paperAccounts)
  const watchlist = useAppStore((s) => s.watchlist)
  const theses = useAppStore((s) => s.stockTheses)
  const holdings = useAppStore((s) => s.holdings)

  const names = useMemo(() => symbolNames({ watchlist, stockTheses: theses, paperAccounts: accounts, holdings }), [watchlist, theses, accounts, holdings])
  if (runs.length === 0) return null

  const cards: RunLine[] =
    symbols.length === 0
      ? []
      : strategies
          .filter((s) => sameSymbols(s.symbols, symbols))
          .map((s) => ({ key: s.id, name: s.name, cardId: s.id, runs: runsOf(runs, s.id) }))
          .filter((l) => l.runs.length > 0)
  const loose: RunLine[] = runs
    .filter((r) => !r.strategyId || !strategies.some((s) => s.id === r.strategyId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((r) => ({ key: r.id, name: `${r.label}（${symbolLabel(r.symbols, names)}）`, runs: [r] }))
  const allCards = (
    <Link to="/sim/strategies" className="font-medium text-indigo-700 hover:underline dark:text-indigo-400">
      範本庫 → 我的策略卡
    </Link>
  )

  return (
    <div className="mt-8 rounded-lg border border-gray-200 bg-white p-6 dark:border-gray-700 dark:bg-gray-800">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{symbols.length > 0 ? `${symbolLabel(symbols, names)} 的回測` : '回測紀錄'}</h2>
      <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
        每張策略卡一行、顯示最新一次；策略卡要有一筆通過，才能進虛擬交易與實單（行動路線 4.2）。全部策略卡的回測在{allCards}，每張卡展開就看得到。
      </p>
      {symbols.length > 0 &&
        (cards.length > 0 ? (
          <div className="mt-3">
            <RunTable lines={cards} />
          </div>
        ) : (
          <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">這組標的的策略卡還沒有回測紀錄。</p>
        ))}
      {loose.length > 0 && (
        <>
          <h3 className="mt-5 text-sm font-semibold text-gray-900 dark:text-gray-100">沒連結策略卡的回測（{loose.length}）</h3>
          <p className="text-xs text-gray-600 dark:text-gray-400">策略卡已刪除，或當時沒有建卡；這些回測只在這裡看得到。</p>
          <div className="mt-2">
            <RunTable lines={loose} />
          </div>
        </>
      )}
    </div>
  )
}
