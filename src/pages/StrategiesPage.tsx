import { useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { cardFromTemplate, LIBRARY_CATEGORIES, LIBRARY_CATEGORY_LABELS, libraryCategory, restoreBuiltIns, useLibrary, type LibraryCategory } from '../lib/backtest/library'
import { findDuplicate } from '../lib/backtest/cardGroups'
import { SimGuide } from '../components/SimGuide'
import { useAppStore } from '../lib/storage/appStore'
import { STRATEGY_TEMPLATES, formatSymbol, resolveParams } from '../lib/backtest/templates'
import { PAPER_RULES, WEEKLY_PAPER_RULES } from '../lib/calculations/strategyProgress'
import { Disclosure, PageHeader, primaryButton, SegmentedFilter } from '../components/ui'
import { StrategyForm, type TemplateFormValues } from '../components/forms/StrategyForm'
import type { LibraryTemplate } from '../lib/storage/schema'

const cardClass =
  'mt-8 rounded-lg border border-gray-200 bg-white p-6 dark:border-gray-700 dark:bg-gray-800'
const linkClass = 'text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-400'

export function StrategiesPage() {
  const strategies = useAppStore((s) => s.tradingStrategies)
  const policy = useAppStore((s) => s.investmentPolicy)
  const addTradingStrategy = useAppStore((s) => s.addTradingStrategy)
  const navigate = useNavigate()
  const { search } = useLocation()
  const [libraryOpen, setLibraryOpen] = useState(true)
  const [libEditing, setLibEditing] = useState<string | null>(null)
  const [pendingLibDelete, setPendingLibDelete] = useState<string | null>(null)
  const { library, save: saveLibrary } = useLibrary()
  const inCompare = library.filter((t) => t.inCompare).length
  // null until picked: 日線訊號, or the first category that has templates.
  const [category, setCategory] = useState<LibraryCategory | 'all' | null>(null)
  const countOf = (c: LibraryCategory) => library.filter((t) => libraryCategory(t) === c).length
  const currentCategory = category ?? LIBRARY_CATEGORIES.find((c) => countOf(c) > 0) ?? 'all'
  const shownLibrary = currentCategory === 'all' ? library : library.filter((t) => libraryCategory(t) === currentCategory)
  const missingBuiltIns = restoreBuiltIns(library).length - library.length

  function applyTemplate(t: LibraryTemplate, thenCompare: boolean) {
    const draft = cardFromTemplate(t, t.symbols, Math.min(policy.riskPerTradePercent, 1))
    // 套用並比較 reuses an identical card; 套用 always makes one, as asked.
    const same = thenCompare ? findDuplicate(strategies, draft) : undefined
    const id = same?.id ?? addTradingStrategy(draft)
    // Cards live on 比較與回測: show the new one there.
    navigate(thenCompare ? `/sim/compare?strategy=${id}` : `/sim/compare?card=${id}`)
  }

  function saveTemplate(values: TemplateFormValues) {
    if (libEditing && libEditing !== 'new') saveLibrary(library.map((t) => (t.id === libEditing ? { ...t, ...values } : t)))
    else saveLibrary([...library, { ...values, id: crypto.randomUUID() }])
    setLibEditing(null)
  }

  // Cards moved to 比較與回測 (2026-12-02): old ?card= and ?new= links follow them.
  const params = new URLSearchParams(search)
  if (params.has('card') || params.has('new')) return <Navigate to={`/sim/compare${search}`} replace />

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <PageHeader
        title="範本庫"
        summary={
          <>
            存放寫好的策略範本，由你新增、修改、決定哪些納入比較；套用到個股就成為策略卡。策略卡和每次回測的結果都在
            <Link to="/sim/compare" className="font-medium text-indigo-700 hover:underline dark:text-indigo-400">
              比較與回測
            </Link>
            下方。流程是「開發中 → 回測通過 → 虛擬交易 {PAPER_RULES.months} 個月、{PAPER_RULES.fills} 筆（週頻 {WEEKLY_PAPER_RULES.fills} 筆）→ 實單」。說明見手冊{' '}
            <Link to="/handbook/10" className="font-medium text-indigo-700 hover:underline dark:text-indigo-400">
              10 交易策略開發與回測
            </Link>
            。
          </>
        }
        action={
          <button type="button" onClick={() => setLibEditing('new')} className={primaryButton}>
            新增範本
          </button>
        }
      />

      <SimGuide />

      <div className={cardClass}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">範本庫（{library.length}）</h2>
          <div className="flex flex-wrap items-center gap-3">
            {missingBuiltIns > 0 && (
              <button type="button" onClick={() => saveLibrary(restoreBuiltIns(library))} className={linkClass}>
                還原 {missingBuiltIns} 個內建範本
              </button>
            )}
            <button type="button" onClick={() => setLibraryOpen((v) => !v)} className={linkClass}>
              {libraryOpen ? '收合' : '展開'}
            </button>
          </div>
        </div>
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
          寫好優勢與進出場規則的策略範本，由你維護。勾「納入比較」的範本會在
          <Link to="/sim/compare" className="font-medium text-indigo-700 hover:underline dark:text-indigo-400">
            比較與回測
          </Link>
          一起回測（{inCompare} 個）；套用後成為你的策略卡（開發中），列在比較與回測下方。建議第一次從「0050 均線趨勢」開始。
        </p>
        {libEditing && (
          <div className="mt-4 rounded-md border border-indigo-200 p-4 dark:border-indigo-800">
            <h3 className="mb-3 text-sm font-semibold text-gray-900 dark:text-gray-100">{libEditing === 'new' ? '新增範本' : '編輯範本'}</h3>
            <StrategyForm
              key={libEditing}
              libraryEntry={libEditing === 'new' ? 'new' : library.find((t) => t.id === libEditing)}
              defaultRiskPercent={policy.riskPerTradePercent}
              onSubmit={() => undefined}
              onSubmitTemplate={saveTemplate}
              onCancel={() => setLibEditing(null)}
            />
          </div>
        )}
        {libraryOpen && (
          <div className="mt-4">
            <SegmentedFilter
              label="範本分類"
              value={currentCategory}
              onChange={setCategory}
              options={[
                ...LIBRARY_CATEGORIES.filter((c) => c !== 'mine' || countOf(c) > 0).map((id) => ({ id: id as LibraryCategory | 'all', label: LIBRARY_CATEGORY_LABELS[id], count: countOf(id) })),
                { id: 'all' as const, label: '全部', count: library.length },
              ]}
            />
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {shownLibrary.map((t) => {
              const def = STRATEGY_TEMPLATES[t.template]
              const applied = strategies.some((s) => s.name === t.name)
              return (
                <div key={t.id} className="flex flex-col rounded-md border border-gray-200 p-4 dark:border-gray-700">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-medium text-gray-900 dark:text-gray-100">{t.name}</p>
                    {def.backtestable && (
                      <label className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
                        <input type="checkbox" checked={t.inCompare} onChange={() => saveLibrary(library.map((x) => (x.id === t.id ? { ...x, inCompare: !x.inCompare } : x)))} />
                        納入比較{t.role === 'benchmark' && '（基準）'}
                      </label>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-gray-700 dark:text-gray-300">{t.edge}</p>
                  <div className="mt-auto flex flex-wrap items-center gap-3 pt-3">
                    {t.symbols.length > 0 || !def.backtestable ? (
                      <>
                        {def.backtestable && (
                          <button
                            type="button"
                            onClick={() => applyTemplate(t, true)}
                            className="rounded-md border border-indigo-600 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 dark:border-indigo-400 dark:text-indigo-300 dark:hover:bg-indigo-900/30"
                          >
                            套用並比較
                          </button>
                        )}
                        <button type="button" onClick={() => applyTemplate(t, false)} className={linkClass}>
                          {applied ? '再套用一份' : '套用'}
                        </button>
                      </>
                    ) : (
                      <span className="text-xs text-gray-600 dark:text-gray-400">在比較與回測輸入標的後，從結果「建立策略卡」</span>
                    )}
                  </div>
                  <Disclosure summary="細節與管理">
                    <div className="space-y-1 text-xs">
                      <p className="text-gray-600 dark:text-gray-400">
                        {def.label}（{def.origin}）{libraryCategory(t) === 'weekly' ? '・每週判斷' : ''}{t.symbols.length > 0 ? `・${t.symbols.map(formatSymbol).join('、')}` : '・標的不限'}
                      </p>
                      {def.params.length > 0 && (
                        <p className="text-gray-600 dark:text-gray-400">{def.params.map((x) => `${x.label} ${resolveParams(t.template, t.params)[x.key]}`).join('｜')}</p>
                      )}
                      {t.suits && <p className="text-gray-600 dark:text-gray-400">適合：{t.suits}</p>}
                      {t.risk && <p className="text-orange-700 dark:text-orange-400">風險：{t.risk}</p>}
                      {!def.backtestable && <p className="text-gray-600 dark:text-gray-400">無法自動回測，套用後直接用虛擬帳戶練習。</p>}
                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <button type="button" onClick={() => setLibEditing(t.id)} className={linkClass}>
                          編輯
                        </button>
                        {pendingLibDelete === t.id ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                saveLibrary(library.filter((x) => x.id !== t.id))
                                setPendingLibDelete(null)
                              }}
                              className="text-xs font-medium text-red-600 hover:underline dark:text-red-400"
                            >
                              確定刪除
                            </button>
                            <button type="button" onClick={() => setPendingLibDelete(null)} className="text-xs text-gray-600 hover:underline dark:text-gray-400">
                              取消
                            </button>
                          </>
                        ) : (
                          <button type="button" onClick={() => setPendingLibDelete(t.id)} className="text-xs font-medium text-gray-600 hover:underline dark:text-gray-400">
                            刪除
                          </button>
                        )}
                      </div>
                    </div>
                  </Disclosure>
                </div>
              )
            })}
            </div>
          </div>
        )}
      </div>

    </div>
  )
}
