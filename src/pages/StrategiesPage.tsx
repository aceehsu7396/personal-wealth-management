import { useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { applyBuiltInUpdate, builtInUpdate, cardFromTemplate, LIBRARY_CATEGORIES, LIBRARY_CATEGORY_LABELS, libraryCategory, restoreBuiltIns, useLibrary, type LibraryCategory } from '../lib/backtest/library'
import { profileOf, regimeRowOf, REGIME_FIT, type Fit, type RegimeCell, type RegimeRow, type ValidationStatus } from '../lib/backtest/strategyProfiles'
import { REGIME_KEYS } from '../lib/validation/regimeSwitch'
import { REGIME_LABELS } from '../lib/market/regime'
import { useRegime } from '../lib/market/useRegime'
import { findDuplicate } from '../lib/backtest/cardGroups'
import { SimGuide } from '../components/SimGuide'
import { useAppStore } from '../lib/storage/appStore'
import { STRATEGY_TEMPLATES, formatSymbol, resolveParams } from '../lib/backtest/templates'
import { PAPER_RULES, WEEKLY_PAPER_RULES } from '../lib/calculations/strategyProgress'
import { Badge, DataTable, Disclosure, PageHeader, primaryButton, SegmentedFilter, type Tone } from '../components/ui'
import { StrategyForm, type TemplateFormValues } from '../components/forms/StrategyForm'
import type { LibraryTemplate, RegimeKey } from '../lib/storage/schema'

const STATUS_TONE: Record<ValidationStatus, Tone> = { 有效: 'good', 未通過: 'warn', 未驗證: 'info', 基準: 'info' }
const STATUS_TEXT: Record<ValidationStatus, string> = { 有效: '驗證有效', 未通過: '未通過驗證', 未驗證: '未驗證', 基準: '基準' }
const FIT_TONE: Record<Fit, Tone> = { 適合: 'good', 中性: 'info', 不適合: 'warn', 樣本少: 'info' }
const SHORT_REGIME: Record<RegimeKey, string> = { bull: '多頭', overheated: '過熱', rebound: '反彈', range: '盤整', correction: '修正', bear: '空頭', crash: '崩跌' }
const pct0 = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`)
const fitText = (c: RegimeCell) => (c.fit === '樣本少' ? `樣本少（${c.days} 天）` : `${c.fit}（年化 ${pct0(c.annual)} 對 ${pct0(c.benchAnnual)}）`)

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
  // The market regime now (handbook 05 §7), for each card's line on how it
  // did after this regime was confirmed (附錄 J).
  const nowSegment = useRegime().history?.segments.at(-1) ?? null
  const now = nowSegment?.regime ?? null
  const mapRows = Object.entries(REGIME_FIT.rows).map(([id, row]) => ({ id, ...row }))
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
                補上 {missingBuiltIns} 個內建範本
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
          一起回測（{inCompare} 個）；套用後成為你的策略卡（開發中），列在比較與回測下方。每張卡標出驗證結果與用途（少賠、多賺、基準）；驗證沒通過的放在「未通過驗證」。
        </p>
        <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">
          {nowSegment ? (
            <>
              目前局勢：<Badge tone="info">{REGIME_LABELS[nowSegment.regime]}</Badge>（{nowSegment.confirmedOn} 確認）。
            </>
          ) : (
            '目前局勢：讀取中。'
          )}
          依
          <Link to="/handbook/附錄J" className="font-medium text-indigo-700 hover:underline dark:text-indigo-400">
            附錄 J
          </Link>
          ，照局勢切換策略沒有勝過一直持有：局勢要跌或漲一段後才確認。所以策略依用途選定後持續執行，局勢只用來調整部位大小和停損；卡片上寫的是它在這種局勢確認後的歷史表現，供了解策略的性格。
        </p>
        <Disclosure summary="策略地圖：各策略在 7 種局勢確認後的表現（附錄 J）">
          <RegimeMap rows={mapRows} now={now} />
        </Disclosure>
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
              const profile = profileOf(t)
              const row = regimeRowOf(profile)
              const update = builtInUpdate(t)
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
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <Badge tone={STATUS_TONE[profile.status]} title={profile.basis}>
                      {STATUS_TEXT[profile.status]}
                    </Badge>
                    {profile.purpose && <Badge tone="info">{profile.purpose}</Badge>}
                    {profile.observing && <Badge tone="info">前瞻觀察中</Badge>}
                  </div>
                  <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">{t.edge}</p>
                  {now && row && (
                    <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
                      「{REGIME_LABELS[now]}」確認後，歷史上{fitText(row.cells[now])}
                      {profile.exact ? '' : '，同類版本'}
                    </p>
                  )}
                  {update && (
                    <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
                      這個內建範本有新版（依附錄 I 的驗證結果更新）。
                      <button type="button" onClick={() => saveLibrary(applyBuiltInUpdate(library, t.id))} className={`${linkClass} ml-1`}>
                        更新為新版
                      </button>
                    </p>
                  )}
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
                      <p className="text-gray-600 dark:text-gray-400">驗證：{profile.basis}</p>
                      {row && (
                        <p className="text-gray-600 dark:text-gray-400">
                          各局勢確認後（附錄 J{profile.exact ? '' : '，同類版本'}）：{REGIME_KEYS.map((k) => `${SHORT_REGIME[k]} ${row.cells[k].fit}`).join('｜')}
                        </p>
                      )}
                      {profile.purpose === '少賠' && (
                        <p className="text-gray-600 dark:text-gray-400">虛擬帳戶在修正、空頭時會依局勢規則表提醒「不允許新建倉」；少賠類策略本來就要持續執行，由你自行判斷。</p>
                      )}
                      {t.suits && <p className="text-gray-600 dark:text-gray-400">適合：{t.suits}</p>}
                      {t.risk && <p className="text-orange-700 dark:text-orange-400">風險：{t.risk}</p>}
                      {!def.backtestable && <p className="text-gray-600 dark:text-gray-400">無法自動回測，套用後直接用虛擬帳戶練習。</p>}
                      {t.notes && <p className="text-gray-600 dark:text-gray-400">備註：{t.notes}</p>}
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

// Every validated strategy (附錄 I, J) against the seven regimes: how it did
// after each regime was confirmed, against its benchmark.
function RegimeMap({ rows, now }: { rows: (RegimeRow & { id: string })[]; now: RegimeKey | null }) {
  return (
    <div>
      <p className="mb-2 text-xs text-gray-600 dark:text-gray-400">
        適合、不適合：局勢確認後的年化報酬，比比較對象高或低 5 個百分點以上；不到 60 個交易日標「樣本少」。{REGIME_FIT.period}，標 ● 的是目前局勢。
      </p>
      <DataTable
        rows={rows}
        rowKey={(r) => r.id}
        columns={[
          { key: 'name', label: '策略', render: (r) => <span className="whitespace-nowrap">{r.id} {r.label}</span> },
          { key: 'conclusion', label: '結論', render: (r) => <Badge tone={r.conclusion === '有效' ? 'good' : 'warn'}>{r.conclusion}</Badge> },
          ...REGIME_KEYS.map((k) => ({
            key: k,
            label: `${k === now ? '● ' : ''}${SHORT_REGIME[k]}`,
            render: (r: RegimeRow & { id: string }) => (
              <Badge tone={FIT_TONE[r.cells[k].fit]} title={`${REGIME_LABELS[k]}：${fitText(r.cells[k])}，比較對象 ${r.bench}`}>
                {r.cells[k].fit}
              </Badge>
            ),
          })),
        ]}
      />
    </div>
  )
}
