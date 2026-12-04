import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { signalTradeLink } from '../lib/trades/tradeLink'
import { fetchStockData } from '../lib/screener/stockData'
import { useAppStore } from '../lib/storage/appStore'
import { useJourney } from '../lib/useJourney'
import { AutoRatingBar } from '../components/research/AutoRatingBar'
import { JourneyNotice } from '../components/JourneyNotice'
import {
  evaluateThesis,
  LYNCH_LABELS,
  STATUS_LABELS,
  VERDICT_LABELS,
} from '../lib/calculations/thesisScoring'
import { StockThesisForm, type StockThesisFormValues } from '../components/forms/StockThesisForm'
import { isStale, refreshedFields, refreshTechnical, technicalStale } from '../lib/research/autoResearch'
import { useSignals } from '../lib/research/useSignals'
import { buyDistanceOf } from '../lib/research/signals'
import { ActionBadge } from '../components/research/SignalPanel'
import { todayIsoDate } from '../lib/market/twse'
import { describeAiError } from '../lib/ai/client'
import { usePriceAutoRefresh } from '../lib/market/usePriceAutoRefresh'
import { StatCard } from '../components/StatCard'
import { IndustryAnalysisPanel } from '../components/research/IndustryAnalysisPanel'
import type { ThesisStatus } from '../lib/storage/schema'
import { inputClass } from '../components/forms/FormField'
import { fetchDailyResearch, type DailyRun } from '../lib/research/dailyResearch'
import { DailyInbox } from '../components/research/DailyInbox'
import { useActiveEtf } from '../lib/research/useActiveEtf'
import { CHANGE_LABELS, stockActivity } from '../lib/research/activeEtf'
import { actionGroupOf, defaultSegment, groupItems, matchesQuery, SEGMENT_LABELS, SEGMENTS, segmentOf, type ActionSegment } from '../lib/research/actionGroups'
import { PageHeader, primaryButton, SegmentedFilter, ShowMore } from '../components/ui'
import { routineSettled } from '../lib/paper/autoRoutine'
import { useMarketCalendar } from '../lib/market/useMarketCalendar'
import { noteRefresh, refreshesLeft } from '../lib/research/refreshBudget'

const cardClass =
  'mt-8 rounded-lg border border-gray-200 bg-white p-6 dark:border-gray-700 dark:bg-gray-800'

type Filter = ThesisStatus | 'all'

export function StocksPage() {
  const theses = useAppStore((s) => s.stockTheses)
  const policy = useAppStore((s) => s.investmentPolicy)
  const { journey } = useJourney()
  // Daily TWSE price/valuation refresh for Taiwan research cards.
  usePriceAutoRefresh()
  const addStockThesis = useAppStore((s) => s.addStockThesis)
  const updateStockThesis = useAppStore((s) => s.updateStockThesis)
  const removeStockThesis = useAppStore((s) => s.removeStockThesis)

  // null = form closed, 'new' = creating, otherwise the id being edited
  const [search, setSearch] = useSearchParams()
  const newCode = search.get('new')
  // Researched in one go from the screener (?batch=2330,2317): the cards
  // waiting for a verdict, opened one after another.
  const [queue] = useState(() => (search.get('batch') ?? '').split(',').filter(Boolean))
  const [editing, setEditing] = useState<string | null>(newCode ? 'new' : null)
  // Started from the screener (?new=2330): prefill from the daily data.
  const [prefill, setPrefill] = useState<{ ticker: string; name: string; sector: string; currentPrice?: number }>()
  useEffect(() => {
    if (!newCode) return
    const existing = theses.find((t) => t.ticker === newCode)
    if (existing) {
      setEditing(existing.id)
      setSearch({}, { replace: true })
      return
    }
    void fetchStockData().then((data) => {
      const row = data?.stocks.find((s) => s.code === newCode)
      setPrefill({ ticker: newCode, name: row?.name ?? '', sector: row?.industry ?? '', currentPrice: row?.close ?? undefined })
      setSearch({}, { replace: true })
    })
  }, [newCode, theses, setSearch])
  // A prefill applies only to the card it was opened for.
  useEffect(() => {
    if (editing === null) setPrefill(undefined)
  }, [editing])
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  // Nearest buy point first, so a daily glance shows what to look at.
  const [sortBy, setSortBy] = useState<'buy' | 'conviction'>('buy')

  const signalsFor = useSignals()
  const editingThesis =
    editing && editing !== 'new' ? theses.find((t) => t.id === editing) : undefined
  const evaluated = theses
    .filter((t) => filter === 'all' || t.status === filter)
    .map((t) => {
      const evaluation = evaluateThesis(t, policy)
      const signals = t.auto ? signalsFor(t, evaluation) : null
      return { thesis: t, evaluation, signals, distance: signals ? buyDistanceOf(signals, t.kind === 'etf') : null }
    })
    .sort(
      (a, b) =>
        (sortBy === 'buy' ? (a.distance?.rank ?? Infinity) - (b.distance?.rank ?? Infinity) : 0) ||
        b.evaluation.convictionScore - a.evaluation.convictionScore,
    )

  const active = theses.filter((t) => t.status !== 'exited')
  const activeEvaluations = active.map((t) => evaluateThesis(t, policy))
  const inBuyZone = activeEvaluations.filter(
    (e) => e.priceZone === 'buy' || e.priceZone === 'strong_buy',
  ).length
  const incomplete = activeEvaluations.filter((e) => !e.isComplete).length
  const strong = activeEvaluations.filter((e) => e.rating?.overall === 'strong').length
  const needTrim = theses
    .filter((t) => t.status === 'holding')
    .map((t) => evaluateThesis(t, policy))
    .filter((e) => e.priceZone === 'trim' || e.priceZone === 'exit_overvalued').length

  const [refreshing, setRefreshing] = useState<string | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  async function refresh(id: string) {
    const t = useAppStore.getState().stockTheses.find((x) => x.id === id)
    if (!t || t.market !== 'TW') return
    setRefreshing(id)
    try {
      updateStockThesis(id, await refreshedFields(t, todayIsoDate()))
      setRefreshError(null)
    } catch (e) {
      setRefreshError(`${t.ticker}：${describeAiError(e)}`)
    } finally {
      setRefreshing(null)
    }
  }

  // Health checks older than a week refresh in the background, and the
  // other cards get today's prices for the entry/exit signals. To leave the
  // free FinMind quota to the paper accounts and to what you click, it
  // waits until the day's paper routine is done, and does at most a few
  // cards an hour (refreshBudget.ts); the rest wait for a later visit.
  const hasPaper = useAppStore((s) => s.paperAccounts.length > 0)
  const ranAt = useAppStore((s) => s.paperRoutineRanAt)
  const closeDate = useAppStore((s) => s.paperRoutineCloseDate)
  const calendarReady = useMarketCalendar()
  const settled = calendarReady && routineSettled(new Date(), hasPaper, ranAt, closeDate)
  useEffect(() => {
    if (!settled) return
    const today = todayIsoDate()
    const live = useAppStore.getState().stockTheses.filter((t) => t.market === 'TW' && t.status !== 'exited')
    const stale = live.filter((t) => isStale(t.auto, today)).slice(0, refreshesLeft('full'))
    const pricesOnly = live.filter((t) => !stale.includes(t) && technicalStale(t.auto, today)).slice(0, refreshesLeft('prices'))
    if (stale.length + pricesOnly.length === 0) return
    let cancelled = false
    void (async () => {
      try {
        for (const t of stale) {
          if (cancelled) return
          noteRefresh('full')
          updateStockThesis(t.id, await refreshedFields(t, today))
        }
        for (const t of pricesOnly) {
          if (cancelled || !t.auto) return
          noteRefresh('prices')
          const { technical, technicalAt, chips, price, priceDate } = await refreshTechnical(t.ticker, today)
          if (cancelled) return
          const current = useAppStore.getState().stockTheses.find((x) => x.id === t.id)
          if (!current?.auto) continue
          updateStockThesis(t.id, {
            auto: { ...current.auto, technical, technicalAt, chips: chips ?? current.auto.chips, price: price ?? current.auto.price, priceDate: priceDate ?? current.auto.priceDate },
            currentPrice: price ?? current.currentPrice,
          })
        }
      } catch {
        return
      }
    })()
    return () => {
      cancelled = true
    }
  }, [updateStockThesis, settled])

  const queued = queue.map((code) => theses.find((t) => t.ticker === code)).filter((t) => t !== undefined)
  const undecided = queued.filter((t) => !t.verdict)

  const { file: activeEtf } = useActiveEtf()
  const imported = useAppStore((s) => s.dailyResearchImported)
  // Stocks a later run finished come in as retries: read the file again.
  const retryImported = useAppStore((s) => s.dailyResearchRetryImported)
  const [dailyRun, setDailyRun] = useState<DailyRun | null>(null)
  useEffect(() => {
    if (!imported) return
    let cancelled = false
    void fetchDailyResearch().then((file) => {
      if (!cancelled) setDailyRun(file?.runs.find((r) => r.date === imported) ?? null)
    })
    return () => {
      cancelled = true
    }
  }, [imported, retryImported])
  const [query, setQuery] = useState('')
  const [openRows, setOpenRows] = useState<string[]>([])
  // null until picked: the list opens on the most urgent segment with names.
  const [segment, setSegment] = useState<ActionSegment | 'all' | null>(null)
  const shown = evaluated.filter(({ thesis: t }) => matchesQuery(query, [t.ticker, t.name, t.sector, t.autoOrigin ? `每日自動研究・${t.autoOrigin.screen}` : undefined]))
  const groups = groupItems(shown, ({ thesis: t, signals }) => actionGroupOf(signals?.action ?? null, t.status === 'exited'))
  const searching = query.trim() !== ''
  const current: ActionSegment | 'all' = searching ? 'all' : (segment ?? defaultSegment(groups))
  const visibleGroups = groups.filter((g) => current === 'all' || segmentOf(g.key) === current)
  const countOf = (s: ActionSegment) => groups.filter((g) => segmentOf(g.key) === s).reduce((n, g) => n + g.items.length, 0)
  const toggleRow = (id: string) => setOpenRows((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]))
  // The form sits below the list: bring it into view when it opens.
  const formRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (editing) formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [editing])
  // 今日研究's 看研究卡: that card alone in the list, opened, scrolled to.
  const [focusThesis, setFocusThesis] = useState<string | null>(null)
  function openThesis(id: string) {
    const t = theses.find((x) => x.id === id)
    if (!t) return
    setQuery(t.ticker)
    setOpenRows((l) => (l.includes(id) ? l : [...l, id]))
    setFocusThesis(id)
  }
  useEffect(() => {
    if (!focusThesis) return
    document.getElementById(`thesis-${focusThesis}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setFocusThesis(null)
  }, [focusThesis])
  const muted = 'text-xs text-gray-600 dark:text-gray-400'

  // One line per card; the rating, valuation, health check and actions
  // open under it.
  function cardRow({ thesis: t, evaluation: e, signals, distance }: (typeof evaluated)[number]) {
    const open = openRows.includes(t.id)
    const link = signals ? signalTradeLink(signals, t) : null
    return (
      <li key={t.id} id={`thesis-${t.id}`} className="scroll-mt-20 border-b border-gray-100 py-2 last:border-0 dark:border-gray-700">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <button type="button" onClick={() => toggleRow(t.id)} aria-expanded={open} className="min-w-0 text-left font-medium text-gray-900 hover:underline dark:text-gray-100">
            {open ? '▾' : '▸'} {t.ticker} {t.name}
          </button>
          {signals && <ActionBadge action={signals.action} title={signals.headline} />}
          {distance && distance.label !== '—' && !distance.repeatsAction && (
            <span className={`text-xs whitespace-nowrap ${distance.rank === 0 ? 'font-medium text-indigo-700 dark:text-indigo-400' : 'text-gray-700 dark:text-gray-300'}`}>{distance.label}</span>
          )}
          <span className="text-xs whitespace-nowrap text-gray-700 dark:text-gray-300">
            {t.currentPrice}
            {t.kind !== 'etf' && t.fairValueBase > 0 && ` / ${t.fairValueBase.toFixed(1)}`}
          </span>
          {t.verdict ? (
            <span
              className={`rounded px-2 py-0.5 text-xs font-medium ${
                t.verdict === 'invest'
                  ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300'
                  : t.verdict === 'pass'
                    ? 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200'
                    : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'
              }`}
              title={t.verdictNote}
            >
              {VERDICT_LABELS[t.verdict]}
            </span>
          ) : (
            <span className="text-xs text-orange-700 dark:text-orange-400">待選結論</span>
          )}
          <span className={muted}>
            {t.kind === 'etf' ? 'ETF' : `${t.sector}・${LYNCH_LABELS[e.lynchCategory]}`}・{STATUS_LABELS[t.status]}
            {t.autoOrigin && `・每日自動研究・${t.autoOrigin.screen}（${t.autoOrigin.date.slice(5).replace('-', '/')}）`}
          </span>
          {link && (
            <Link to={link.to} className="ml-auto text-xs font-medium whitespace-nowrap text-indigo-700 hover:underline dark:text-indigo-400">
              {link.label} →
            </Link>
          )}
        </div>
        {open && (
          <div className="mt-2 space-y-2 pl-4 text-sm">
            {signals && (
              <div>
                <p className="text-gray-700 dark:text-gray-300">{signals.headline}</p>
                {signals.reasons.length > 0 && (
                  <ul className="mt-1 list-disc pl-5 text-xs text-gray-600 dark:text-gray-400">
                    {signals.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className={muted}>觀察評等</span>
              {e.rating ? <AutoRatingBar rating={e.rating} compact /> : <span className={muted}>—</span>}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className={muted}>
                本益比位置：{t.auto?.stock?.valuation.pe?.percentile != null ? `第 ${t.auto.stock.valuation.pe.percentile} 百分位` : '—'}
              </span>
            </div>
            {t.verdictNote && <p className={muted}>結論備註：{t.verdictNote}</p>}
            {(() => {
              const held = activeEtf ? stockActivity(activeEtf, t.ticker) : []
              if (held.length === 0) return null
              return (
                <p className={muted}>
                  主動式 ETF：
                  {held
                    .map((p) => `${p.etf} ${p.weight > 0 ? `權重 ${p.weight.toFixed(1)}%` : '已剔除'}${p.change && p.change.kind !== 'removed' ? `（${p.dataDate.slice(5).replace('-', '/')} ${CHANGE_LABELS[p.change.kind]} ${Math.round(Math.abs(p.change.sharesDelta) / 1000).toLocaleString()} 張）` : ''}`)
                    .join('、')}{' '}
                  <Link to="/research/active-etf" className="font-medium text-indigo-700 hover:underline dark:text-indigo-400">
                    看持股 →
                  </Link>
                </p>
              )
            })()}
            {t.market === 'TW' ? (
              <p className={muted}>
                {t.auto ? `體檢 ${t.auto.fetchedAt.slice(0, 10)}` : '尚未體檢'}
                {' · '}
                <button
                  type="button"
                  disabled={refreshing !== null}
                  onClick={() => void refresh(t.id)}
                  className="font-medium text-indigo-700 hover:underline disabled:opacity-50 dark:text-indigo-400"
                >
                  {refreshing === t.id ? '更新中…' : '更新體檢'}
                </button>
              </p>
            ) : (
              <p className="text-xs text-orange-700 dark:text-orange-400">美股：無自動資料</p>
            )}
            <div className="flex flex-wrap gap-3">
              {t.market === 'TW' && t.verdict && t.verdict !== 'pass' && (
                <Link to={`/sim/compare?symbol=TW:${t.ticker}&thesis=${t.id}`} className="text-xs font-medium whitespace-nowrap text-indigo-700 hover:underline dark:text-indigo-400">
                  策略比較
                </Link>
              )}
              <button
                type="button"
                onClick={() => {
                  setPendingDeleteId(null)
                  setEditing(t.id)
                }}
                className="text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-400"
              >
                編輯
              </button>
              {pendingDeleteId === t.id ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      removeStockThesis(t.id)
                      setPendingDeleteId(null)
                      if (editing === t.id) setEditing(null)
                    }}
                    className="text-xs font-medium text-red-600 hover:underline dark:text-red-400"
                  >
                    確定刪除
                  </button>
                  <button type="button" onClick={() => setPendingDeleteId(null)} className="text-xs font-medium text-gray-500 hover:underline dark:text-gray-400">
                    取消
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => setPendingDeleteId(t.id)} className="text-xs font-medium text-gray-500 hover:underline dark:text-gray-400">
                  刪除
                </button>
              )}
            </div>
          </div>
        )}
      </li>
    )
  }

  function handleSubmit(values: StockThesisFormValues) {
    if (editingThesis) updateStockThesis(editingThesis.id, values)
    else addStockThesis(values)
    const next = undecided.find((t) => t.id !== editingThesis?.id)
    setEditing(editingThesis && queue.includes(editingThesis.ticker) && next ? next.id : null)
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <PageHeader
        title="研究卡"
        summary="輸入台股或 ETF 代號，研究卡會自動體檢（免費公開資料、不用 AI）並給出觀察評等；你只要選結論。結論為「值得投資」且通過檢核，才進入交易部位建倉。"
        action={
          <button type="button" onClick={() => setEditing('new')} className={primaryButton}>
            + 新增研究卡
          </button>
        }
      />

      <JourneyNotice
        missing={journey.missingForSatellite}
        intro="研究卡隨時可以建立來觀察；實單買進前，建議先完成這些步驟："
      />

      {dailyRun && <DailyInbox run={dailyRun} onOpenThesis={openThesis} />}

      <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="研究中標的" value={`${active.length}`} hint="觀察 + 持有" />
        <StatCard label="評等體質佳" value={`${strong}`} hint="各面向都沒有留意項目" />
        <StatCard label="進入買進區" value={`${inBuyZone}`} hint={needTrim > 0 ? `持股 ${needTrim} 檔進入減碼區` : undefined} />
        <StatCard label="待選結論" value={`${incomplete}`} hint="選了結論才能建倉" />
      </div>


      {queued.length > 0 && (
        <div className="mt-8 rounded-md border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-900 dark:border-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-100">
          <p className="font-medium">
            選股研究：完成 {queued.length} 張，{undecided.length > 0 ? `待判定 ${undecided.length} 張` : '都已判定'}
          </p>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {queued.map((t) =>
              t.verdict ? (
                <span key={t.id}>
                  {t.ticker} {t.name}：{VERDICT_LABELS[t.verdict]}
                  {t.verdict !== 'pass' && (
                    <>
                      {' '}
                      <Link to={`/sim/compare?symbol=TW:${t.ticker}&thesis=${t.id}`} className="font-medium text-indigo-700 hover:underline dark:text-indigo-300">
                        一鍵策略比較 →
                      </Link>
                    </>
                  )}
                </span>
              ) : (
                <button key={t.id} type="button" onClick={() => setEditing(t.id)} className="font-medium text-indigo-700 hover:underline dark:text-indigo-300">
                  判定 {t.ticker} {t.name}
                </button>
              ),
            )}
          </p>
        </div>
      )}

      {editing && (
        <div ref={formRef} className={`${cardClass} scroll-mt-20`}>
          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
            {editingThesis ? `編輯研究卡：${editingThesis.ticker}` : '新增研究卡'}
          </h2>
          <div className="mt-4">
            <StockThesisForm
              key={`${editing}${prefill?.ticker ?? ''}`}
              prefill={editingThesis ? undefined : prefill}
              policy={policy}
              initialValues={editingThesis}
              onSubmit={handleSubmit}
              onCancel={() => setEditing(null)}
            />
          </div>
        </div>
      )}

      <div className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">研究卡</h2>
          <div className="flex flex-wrap gap-1">
            {(['buy', 'conviction'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={sortBy === s}
                onClick={() => setSortBy(s)}
                className={`rounded-md px-2 py-1 text-xs font-medium ${
                  sortBy === s
                    ? 'bg-gray-800 text-white dark:bg-gray-200 dark:text-gray-900'
                    : 'text-gray-600 hover:bg-gray-200 dark:text-gray-300 dark:hover:bg-gray-700'
                }`}
              >
                {s === 'buy' ? '依距買點' : '依信心分數'}
              </button>
            ))}
            <span className="mx-1 w-px bg-gray-200 dark:bg-gray-700" aria-hidden />
            {(['all', 'watch', 'holding', 'exited'] as Filter[]).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`rounded-md px-2 py-1 text-xs font-medium ${
                  filter === f
                    ? 'bg-gray-800 text-white dark:bg-gray-200 dark:text-gray-900'
                    : 'text-gray-600 hover:bg-gray-200 dark:text-gray-300 dark:hover:bg-gray-700'
                }`}
              >
                {f === 'all' ? '全部' : STATUS_LABELS[f]}
              </button>
            ))}
          </div>
        </div>
        {refreshError && <p className="mt-2 text-sm text-red-600 dark:text-red-400">{refreshError}</p>}
        {theses.length > 0 && (
          <div className="mt-3 w-64">
            <input className={`${inputClass} py-1 text-xs`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜尋代號、名稱或產業" aria-label="搜尋研究卡" />
          </div>
        )}
        {theses.length === 0 ? (
          <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">
            還沒有研究卡。先從能力圈內、最熟悉的公司開始。
          </p>
        ) : groups.length === 0 ? (
          <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">沒有符合的研究卡。</p>
        ) : (
          <div className="mt-3 space-y-4">
            <SegmentedFilter
              label="依建議篩選研究卡"
              value={current}
              onChange={(v) => {
                setSegment(v)
                setQuery('')
              }}
              options={[
                ...SEGMENTS.map((id) => ({ id: id as ActionSegment | 'all', label: SEGMENT_LABELS[id], count: countOf(id) })),
                { id: 'all' as const, label: '全部', count: shown.length },
              ]}
            />
            {visibleGroups.length === 0 && <p className="text-sm text-gray-500 dark:text-gray-400">這一類目前沒有研究卡。</p>}
            {visibleGroups.map((g) => (
              <section key={g.key}>
                {/* One heading per group when a segment holds several (其他, 全部). */}
                {visibleGroups.length > 1 && (
                  <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                    {g.label}
                    <span className="ml-2 text-xs font-normal text-gray-600 dark:text-gray-400">{g.items.length} 檔</span>
                  </h3>
                )}
                <ShowMore key={`${current}-${g.key}`} items={g.items} unit="檔" render={(items) => <ul>{items.map(cardRow)}</ul>} />
              </section>
            ))}
          </div>
        )}
        <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
          紀律：每季財報後 2 週內更新研究卡並逐條檢查失效條件；合理價只能因基本面事實調整，不能因股價上漲而上調。
        </p>
      </div>

      <details className={cardClass}>
        <summary className="cursor-pointer text-lg font-semibold text-gray-900 dark:text-gray-100">產業分析（AI，選用）</summary>
        <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
          先看懂產業，再挑公司：AI 上網整理產業生命週期、五力、供應鏈、趨勢與代表公司，作為判斷研究卡的素材。需要付費的 API 金鑰；報告不是買進名單，結論仍由你判斷（手冊 06 章）。
        </p>
        <div className="mt-4">
          <IndustryAnalysisPanel />
        </div>
      </details>
    </div>
  )
}
