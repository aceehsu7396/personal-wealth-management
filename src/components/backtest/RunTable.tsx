import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppStore } from '../../lib/storage/appStore'
import type { BacktestRun } from '../../lib/storage/schema'
import { backtestPasses } from '../../lib/calculations/strategyProgress'

const thClass = 'py-2 pr-3 text-left text-xs font-medium whitespace-nowrap text-gray-500 dark:text-gray-400'
const tdClass = 'py-1.5 pr-3 align-top whitespace-nowrap text-gray-700 dark:text-gray-300'
const pct = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(1)}%`)

export interface RunLine {
  key: string
  name: string
  cardId?: string
  // Newest first.
  runs: BacktestRun[]
}

// Saved backtests, one line per card with its latest run and the earlier
// ones on request. On a strategy card it is that card's runs alone, so the
// name column is left out.
export function RunTable({ lines, showName = true }: { lines: RunLine[]; showName?: boolean }) {
  const removeBacktestRun = useAppStore((s) => s.removeBacktestRun)
  const [history, setHistory] = useState<string[]>([])
  const cells = (r: BacktestRun) => (
    <>
      <td className={`${tdClass} text-xs`}>
        {r.start}～{r.end}
        {r.cadence === 'weekly' && <span className="ml-1 text-gray-500 dark:text-gray-400">・每週</span>}
        {r.auto && <span className="ml-1 text-gray-500 dark:text-gray-400">・每日自動研究</span>}
      </td>
      <td className={tdClass}>{pct(r.stats.outOfSample?.cagr)}</td>
      <td className={tdClass}>{pct(r.benchmark.outOfSample?.cagr)}</td>
      <td className={tdClass}>{pct(r.stats.full.maxDrawdown)}</td>
      <td className={tdClass}>{backtestPasses(r) ? '✓ 通過' : '✗'}</td>
      <td className={tdClass}>
        <button type="button" onClick={() => removeBacktestRun(r.id)} aria-label={`刪除 ${r.createdAt.slice(0, 10)} 存的這筆回測`} className="text-xs text-gray-600 hover:underline dark:text-gray-400">
          刪除
        </button>
      </td>
    </>
  )
  const toggle = (key: string, open: boolean) => setHistory((h) => (open ? h.filter((x) => x !== key) : [...h, key]))
  const olderButton = (l: RunLine, older: number, open: boolean) =>
    older > 0 && (
      <button type="button" onClick={() => toggle(l.key, open)} className="text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-400">
        {open ? '收合較早' : `較早 ${older} 筆`}
      </button>
    )
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-200 dark:border-gray-700">
            {[...(showName ? ['名稱'] : []), '期間', '樣本外年化', '買進持有', '最大回撤', '結果', ''].map((h) => (
              <th key={h} className={thClass}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const [latest, ...older] = l.runs
            if (!latest) return null
            const open = history.includes(l.key)
            return (
              <Fragment key={l.key}>
                <tr className="border-b border-gray-100 last:border-0 dark:border-gray-700">
                  {showName && (
                    <td className={`${tdClass} whitespace-normal`}>
                      {l.cardId ? (
                        <Link to={`/sim/strategies?card=${l.cardId}`} className="font-medium text-gray-900 hover:underline dark:text-gray-100">
                          {l.name}
                        </Link>
                      ) : (
                        l.name
                      )}
                      <span className="ml-2">{olderButton(l, older.length, open)}</span>
                    </td>
                  )}
                  {cells(latest)}
                </tr>
                {open &&
                  older.map((r) => (
                    <tr key={r.id} className="border-b border-gray-100 bg-gray-50/60 last:border-0 dark:border-gray-700 dark:bg-gray-900/30">
                      {showName && <td className={`${tdClass} pl-4 text-xs text-gray-500 dark:text-gray-400`}>{r.createdAt.slice(0, 10)} 存</td>}
                      {cells(r)}
                    </tr>
                  ))}
                {!showName && older.length > 0 && (
                  <tr>
                    <td colSpan={6} className="pt-1">
                      {olderButton(l, older.length, open)}
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
