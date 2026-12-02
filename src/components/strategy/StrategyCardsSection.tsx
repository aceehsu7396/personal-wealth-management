import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAppStore } from '../../lib/storage/appStore'
import { StrategyTemplateSchema } from '../../lib/storage/schema'
import { parseSymbolList } from '../../lib/backtest/templates'
import { symbolLabel, symbolNames } from '../../lib/backtest/cardGroups'
import { PAPER_RULES } from '../../lib/calculations/strategyProgress'
import { StrategyForm, type StrategyFormValues } from '../forms/StrategyForm'
import { RunTable, type RunLine } from '../backtest/RunTable'
import { secondaryButton } from '../ui'
import { StrategyCardList } from './StrategyCardList'

const cardClass = 'mt-8 rounded-lg border border-gray-200 bg-white p-6 dark:border-gray-700 dark:bg-gray-800'

// 我的策略卡與回測 on 比較與回測: every card with its backtests, the group
// of the symbols being compared first, plus runs no card shows.
// ?new=discretionary (or ma_cross)&symbols=TW:2317&name=… opens a new card
// prefilled from a research card; ?card=id opens and scrolls to one card.
export function StrategyCardsSection({ pinSymbols }: { pinSymbols: string[] }) {
  const strategies = useAppStore((s) => s.tradingStrategies)
  const runs = useAppStore((s) => s.backtestRuns)
  const accounts = useAppStore((s) => s.paperAccounts)
  const watchlist = useAppStore((s) => s.watchlist)
  const theses = useAppStore((s) => s.stockTheses)
  const holdings = useAppStore((s) => s.holdings)
  const policy = useAppStore((s) => s.investmentPolicy)
  const addTradingStrategy = useAppStore((s) => s.addTradingStrategy)
  const updateTradingStrategy = useAppStore((s) => s.updateTradingStrategy)

  const [search, setSearch] = useSearchParams()
  const newTemplate = StrategyTemplateSchema.safeParse(search.get('new'))
  const [draft] = useState<Partial<StrategyFormValues> | undefined>(() =>
    newTemplate.success
      ? {
          template: newTemplate.data,
          name: search.get('name') ?? '',
          symbols: parseSymbolList(search.get('symbols') ?? ''),
          // Opened from a research card: the card judged the company.
          edge:
            newTemplate.data === 'discretionary'
              ? '基本面錯價：研究卡判斷公司品質與合理價，只在價格低於合理價時分批買進'
              : newTemplate.data === 'ma_cross' && search.get('symbols')
                ? '研究卡選出的好公司，用均線趨勢決定進出，避開長期下跌段'
                : undefined,
          entryRules:
            newTemplate.data === 'discretionary'
              ? '研究卡結論為「值得投資」、現價進入買進區時，依進出場建議分 3 批建倉（每批受每筆風險限制）'
              : undefined,
          exitRules: newTemplate.data === 'discretionary' ? '研究卡建議減碼或出清、論點失效，或觸及建議停損' : undefined,
        }
      : undefined,
  )
  // null = form closed, 'new' = creating, otherwise the id being edited
  const [editing, setEditing] = useState<string | null>(draft ? 'new' : null)
  const formRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (editing) formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [editing])
  const editingStrategy = editing && editing !== 'new' ? strategies.find((s) => s.id === editing) : undefined

  const names = useMemo(() => symbolNames({ watchlist, stockTheses: theses, paperAccounts: accounts, holdings }), [watchlist, theses, accounts, holdings])
  // Runs whose card is gone or never existed: no card shows them.
  const loose: RunLine[] = runs
    .filter((r) => !r.strategyId || !strategies.some((s) => s.id === r.strategyId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((r) => ({ key: r.id, name: `${r.label}（${symbolLabel(r.symbols, names)}）`, runs: [r] }))

  function handleSubmit(values: StrategyFormValues) {
    if (editingStrategy) updateTradingStrategy(editingStrategy.id, values)
    else addTradingStrategy({ ...values, status: 'dev' })
    setEditing(null)
    if (draft) setSearch({}, { replace: true })
  }

  return (
    <div className={cardClass}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">我的策略卡與回測（{strategies.length}）</h2>
        <button type="button" onClick={() => setEditing('new')} className={secondaryButton}>
          ＋ 新增策略卡
        </button>
      </div>
      <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
        每張卡一行，顯示最新一次回測；按卡名展開看規則與全部回測。流程是「開發中 → 回測通過 → 虛擬交易 {PAPER_RULES.months} 個月 → 實單」。
      </p>

      {editing && (
        <div ref={formRef} className="mt-4 scroll-mt-20 rounded-md border border-indigo-200 p-4 dark:border-indigo-800">
          <h3 className="mb-3 text-sm font-semibold text-gray-900 dark:text-gray-100">{editingStrategy ? `編輯策略卡：${editingStrategy.name}` : '新增策略卡'}</h3>
          <StrategyForm
            key={editing}
            initial={editingStrategy}
            draft={editing === 'new' ? draft : undefined}
            defaultRiskPercent={policy.riskPerTradePercent}
            onSubmit={handleSubmit}
            onCancel={() => setEditing(null)}
          />
        </div>
      )}

      <StrategyCardList onEdit={setEditing} focusId={search.get('card')} pinSymbols={pinSymbols} />

      {loose.length > 0 && (
        <>
          <h3 className="mt-6 text-sm font-semibold text-gray-900 dark:text-gray-100">沒連結策略卡的回測（{loose.length}）</h3>
          <p className="text-xs text-gray-600 dark:text-gray-400">策略卡已刪除，或當時沒有建卡；這些回測只在這裡看得到。</p>
          <div className="mt-2">
            <RunTable lines={loose} />
          </div>
        </>
      )}
    </div>
  )
}
