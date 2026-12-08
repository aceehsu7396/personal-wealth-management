import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppStore } from '../../lib/storage/appStore'
import type { DailyRun } from '../../lib/research/dailyResearch'
import { INBOX_GROUP_LABELS, inboxRows, type InboxGroup, type InboxPass, type InboxRow } from '../../lib/research/dailyInbox'
import { OVERALL_LABELS } from '../../lib/research/rating'
import { marketOfSymbols, needsFund } from '../../lib/paper/join'
import { Badge, DataTable, SegmentedFilter, type Column } from '../ui'

const linkClass = 'text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-400'
const muted = 'text-xs text-gray-600 dark:text-gray-400'
const outlined =
  'rounded-md border border-indigo-600 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-indigo-700 hover:bg-indigo-50 dark:border-indigo-400 dark:text-indigo-300 dark:hover:bg-indigo-900/30'
const GROUPS: InboxGroup[] = ['ready', 'tested', 'below']
const TEST_TONE = { good: 'text-gray-900 dark:text-gray-100', warn: 'text-amber-800 dark:text-amber-300', muted: 'text-gray-600 dark:text-gray-400' }

// 今日研究 (handbook 06 §1.1): the day's automatic research, one row per
// stock with its three checks — 體檢 → 回測 → 虛擬 — and a one-click
// 加入虛擬帳戶 for the templates that passed with enough trades.
export function DailyInbox({ run, onOpenThesis }: { run: DailyRun; onOpenThesis: (id: string) => void }) {
  const theses = useAppStore((s) => s.stockTheses)
  const strategies = useAppStore((s) => s.tradingStrategies)
  const accounts = useAppStore((s) => s.paperAccounts)
  const funds = useAppStore((s) => s.paperFunds)
  const joinPaper = useAppStore((s) => s.joinPaper)
  const addDailyThesis = useAppStore((s) => s.addDailyThesis)

  const rows = useMemo(() => inboxRows(run, { theses, strategies, accounts }), [run, theses, strategies, accounts])
  const countOf = (g: InboxGroup) => rows.filter((r) => r.group === g).length
  // null until picked: the first group with stocks in it.
  const [group, setGroup] = useState<InboxGroup | 'all' | null>(null)
  const current = group ?? GROUPS.find((g) => countOf(g) > 0) ?? 'all'
  const shown = current === 'all' ? rows : rows.filter((r) => r.group === current)
  const qualified = rows.filter((r) => r.group !== 'below').length
  const pending = run.pending?.length ?? 0

  function paperCell(p: InboxPass, symbols: string[]) {
    if (p.account)
      return (
        <Link to={`/sim/paper?account=${p.account.id}`} className={linkClass}>
          ✓ 已加入：{p.label}
        </Link>
      )
    if (p.failed) return <span className={muted}>{p.label}：未通過驗證，僅供參考</span>
    if (!p.card) return <span className={muted}>{p.label}：策略卡已刪除或停用</span>
    // The first strategy of a market asks for the pool's capital on the paper page.
    if (needsFund(accounts, marketOfSymbols(symbols), funds))
      return (
        <Link to={`/sim/paper?strategy=${p.card.id}`} className={outlined}>
          加入虛擬帳戶：{p.label}（先設定資金）
        </Link>
      )
    const card = p.card
    return (
      <button type="button" onClick={() => joinPaper(card.id)} className={outlined}>
        加入虛擬帳戶：{p.label}
      </button>
    )
  }

  const columns: Column<InboxRow>[] = [
    {
      key: 'stock',
      label: '標的',
      render: (r) => (
        <div>
          <div className="font-medium text-gray-900 dark:text-gray-100">
            {r.item.code} {r.item.name}
          </div>
          <div className={muted}>{r.item.screenName}</div>
        </div>
      ),
    },
    {
      key: 'health',
      label: '體檢',
      render: (r) => (
        <div className="flex flex-col items-start gap-1">
          {r.item.rating ? (
            <Badge tone={r.item.rating === 'strong' ? 'good' : r.item.rating === 'caution' ? 'warn' : 'info'}>{OVERALL_LABELS[r.item.rating]}</Badge>
          ) : (
            <span className={muted}>{r.item.error?.startsWith('體檢失敗') ? '體檢失敗' : '—'}</span>
          )}
          {r.thesis ? (
            <button type="button" onClick={() => onOpenThesis(r.thesis!.id)} className={linkClass}>
              看研究卡
            </button>
          ) : (
            r.item.auto && (
              <button type="button" onClick={() => addDailyThesis(run, r.item.code)} className={linkClass}>
                建立研究卡
              </button>
            )
          )}
        </div>
      ),
    },
    {
      key: 'test',
      label: '回測（5 年，樣本外）',
      render: (r) => (
        <div className="max-w-xs whitespace-normal">
          <span className={`text-sm ${TEST_TONE[r.test.tone]}`}>{r.test.text}</span>
          {r.item.comparison && (
            <>
              {' '}
              <Link to={`/sim/compare?symbols=TW:${r.item.code}`} className={linkClass}>
                比較 →
              </Link>
            </>
          )}
        </div>
      ),
    },
    {
      key: 'paper',
      label: '虛擬交易',
      render: (r) =>
        r.passes.length === 0 ? (
          <span className={muted}>—</span>
        ) : (
          <div className="flex flex-col items-start gap-1">
            {r.passes.map((p) => (
              <span key={p.row.entry.key}>{paperCell(p, [`TW:${r.item.code}`])}</span>
            ))}
          </div>
        ),
    },
  ]

  return (
    <section className="mt-6 rounded-lg border border-gray-200 bg-white p-5 dark:border-gray-700 dark:bg-gray-800" aria-labelledby="daily-inbox">
      <h2 id="daily-inbox" className="text-lg font-semibold text-gray-900 dark:text-gray-100">
        今日研究（{run.date.slice(5).replace('-', '/')}）
      </h2>
      <p className="mt-1 text-sm text-gray-700 dark:text-gray-300">
        自動研究 {rows.length} 檔，體檢留意以上 {qualified} 檔已回測，{countOf('ready')} 檔回測可靠通過、可以加入虛擬帳戶。
        {pending > 0 && `還有 ${pending} 檔待今天稍後的排程完成。`}
      </p>
      <p className={`mt-1 ${muted}`}>
        依序看三關：體檢（研究卡）→ 回測（樣本外勝過持有，且交易 20 筆以上）→ 加入虛擬帳戶，之後每天跟著進出場助手的建議。未達留意的不自動建研究卡，需要時按「建立研究卡」。
      </p>
      <div className="mt-3">
        <SegmentedFilter
          label="今日研究分組"
          value={current}
          onChange={setGroup}
          options={[...GROUPS.map((g) => ({ id: g as InboxGroup | 'all', label: INBOX_GROUP_LABELS[g], count: countOf(g) })), { id: 'all' as const, label: '全部', count: rows.length }]}
        />
      </div>
      <div className="mt-3">
        <DataTable key={current} rows={shown} columns={columns} rowKey={(r) => r.item.code} empty="這一組沒有標的。" />
      </div>
    </section>
  )
}
