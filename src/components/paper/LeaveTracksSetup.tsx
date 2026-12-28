import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Field, inputClass } from '../forms/FormField'
import { Badge, Card, DataTable, primaryButton, type Column } from '../ui'
import { needsFund } from '../../lib/paper/join'
import { poolOf } from '../../lib/paper/fund'
import { TRACK_MAX_POSITIONS, defaultBudgets, leaveTracks, trackStates, type TrackKey, type TrackState } from '../../lib/paper/leaveTracks'
import { useAppStore } from '../../lib/storage/appStore'

const ISO = /^\d{4}-\d{2}-\d{2}$/
const money = (v: number) => `${Math.round(v).toLocaleString('zh-TW')} 元`
const status = (has: boolean) => (has ? <Badge tone="good">已有</Badge> : <Badge tone="info">將建立</Badge>)

const COLUMNS: Column<TrackState>[] = [
  { key: 'track', label: '軌道', render: (t) => <span className="whitespace-nowrap font-medium text-gray-900 dark:text-gray-100">{t.label}</span> },
  { key: 'what', label: '做什麼', render: (t) => <span className="text-gray-700 dark:text-gray-300">{t.summary}</span> },
  { key: 'card', label: '策略卡', render: (t) => status(!!t.existing) },
  { key: 'account', label: '虛擬帳戶', render: (t) => status(!!t.account) },
]

// The money fields' short names, in track order.
const BUDGET_LABELS: Record<TrackKey, string> = { A: 'A 實驗部位本金', B: 'B 低波動前 10', C: 'C 主觀波段練習', D1: 'D 月營收驚喜', D2: 'D 盈餘驚喜' }

// 休假四軌 (handbook 10 §7.10): the leave plan's cards and paper accounts,
// made in one go from what is missing, each with its 資金上限 so its
// suggested shares come from its own money. The amounts and dates are the
// trader's own, typed here and kept in the browser.
export function LeaveTracksSetup({ onDone }: { onDone: () => void }) {
  const strategies = useAppStore((s) => s.tradingStrategies)
  const accounts = useAppStore((s) => s.paperAccounts)
  const funds = useAppStore((s) => s.paperFunds)
  const policy = useAppStore((s) => s.investmentPolicy)
  const addTradingStrategy = useAppStore((s) => s.addTradingStrategy)
  const joinPaper = useAppStore((s) => s.joinPaper)
  const replacePaperAccount = useAppStore((s) => s.replacePaperAccount)
  const setPaperCapital = useAppStore((s) => s.setPaperCapital)
  const setInvestmentPolicy = useAppStore((s) => s.setInvestmentPolicy)

  const tracks = useMemo(() => leaveTracks(Math.min(policy.riskPerTradePercent, 1)), [policy.riskPerTradePercent])
  const states = trackStates(tracks, strategies, accounts)
  const missing = states.filter((t) => !t.existing || !t.account)
  const sleeve = policy.experiment
  const needSleeve = !sleeve || !ISO.test(sleeve.start) || !ISO.test(sleeve.end)
  const needPool = needsFund(accounts, 'TW', funds)

  const [pool, setPool] = useState('1000000')
  const poolCapital = needPool ? Number(pool) : poolOf(accounts, 'TW', funds).capital
  // A's budget is the signed sleeve's capital once the sleeve is complete.
  // Otherwise a budget typed here wins, then the account's own, the
  // sleeve's capital for A, or the default share of the pool.
  const [typed, setTyped] = useState<Partial<Record<TrackKey, string>>>({})
  const defaults = defaultBudgets(poolCapital > 0 ? poolCapital : 0)
  const budgetText = (t: TrackState): string =>
    t.key === 'A' && !needSleeve && sleeve
      ? String(sleeve.capital)
      : (typed[t.key] ?? (t.account?.budget ? String(t.account.budget) : t.key === 'A' && sleeve?.capital ? String(sleeve.capital) : String(defaults[t.key])))
  const budgetOf = (t: TrackState) => Number(budgetText(t))
  const capitalA = budgetOf(states.find((t) => t.key === 'A')!)
  const total = states.reduce((s, t) => s + (budgetOf(t) > 0 ? budgetOf(t) : 0), 0)

  const [maxLoss, setMaxLoss] = useState(sleeve?.maxLoss ? String(sleeve.maxLoss) : '')
  const [target, setTarget] = useState(sleeve?.target ? String(sleeve.target) : '')
  const [start, setStart] = useState(sleeve?.start ?? '')
  const [end, setEnd] = useState(sleeve?.end ?? '')
  const [tried, setTried] = useState(false)
  const [done, setDone] = useState('')

  // Everything that has to be right before 建立, in the order of the form.
  const errors: string[] = []
  if (needPool && !(Number(pool) > 0)) errors.push('填好台股現金池的投入資金')
  if (states.some((t) => !(budgetOf(t) > 0))) errors.push('每一軌的資金上限都要填，而且大於 0')
  else if (poolCapital > 0 && total > poolCapital) errors.push(`資金上限合計 ${money(total)}，比現金池 ${money(poolCapital)} 多：把某一軌調小，或調高現金池`)
  if (needSleeve) {
    if (!(Number(maxLoss) > 0 && Number(target) > 0)) errors.push('填好 A 的最多虧損與目標獲利')
    else if (Number(maxLoss) >= capitalA) errors.push('把 A 的最多虧損改成小於 A 的本金')
    if (!(ISO.test(start) && ISO.test(end) && start < end)) errors.push('填好實驗的開始日與結束日（結束日要在開始日之後）')
  }

  function create() {
    if (errors.length > 0) {
      setTried(true)
      return
    }
    if (needSleeve) setInvestmentPolicy({ experiment: { name: sleeve?.name ?? '休假實驗部位', capital: capitalA, maxLoss: Number(maxLoss), target: Number(target), start, end } })
    if (needPool) setPaperCapital('TW', Number(pool))
    let cards = 0
    let made = 0
    let budgets = 0
    for (const t of states) {
      let id = t.existing?.id
      if (!id) {
        id = addTradingStrategy(t.card)
        cards++
      }
      const fresh = !t.account && joinPaper(id)
      if (fresh) made++
      const account = useAppStore.getState().paperAccounts.find((a) => a.strategyId === id)
      const maxPositions = fresh ? TRACK_MAX_POSITIONS[t.key] : undefined
      if (account && (account.budget !== budgetOf(t) || maxPositions)) {
        replacePaperAccount({ ...account, budget: budgetOf(t), ...(maxPositions ? { maxPositions } : {}) })
        if (account.budget !== budgetOf(t)) budgets++
      }
    }
    setTried(false)
    setDone(`已建立 ${cards} 張策略卡、${made} 個虛擬帳戶，設好 ${budgets} 個帳戶的資金上限。${needSleeve ? '實驗部位已寫進投資政策，記得到「目標與政策」頁重新簽署。' : ''}`)
  }

  const newCards = states.filter((t) => !t.existing).length
  const newAccounts = states.filter((t) => !t.account).length
  return (
    <Card
      title="休假四軌"
      description="照休假計畫一次建立 A～D 四軌的策略卡與虛擬帳戶，並設好每一軌的資金上限。全部是虛擬交易，不下真單；已經有的會略過。"
      action={
        <button type="button" onClick={create} className={primaryButton}>
          {missing.length > 0 ? '建立缺少的卡片與帳戶' : '套用資金上限'}
        </button>
      }
    >
      <p className="text-sm text-gray-700 dark:text-gray-300">
        {missing.length === 0 ? '四軌都已建立；改了下方的資金上限，按「套用資金上限」。' : `還缺 ${newCards} 張策略卡、${newAccounts} 個虛擬帳戶。先填好下方的資金，再按右上角的按鈕。`}
      </p>
      {tried && errors.length > 0 && (
        <div role="alert" className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">
          還不能建立，先處理：
          <ol className="mt-1 list-decimal pl-5">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ol>
        </div>
      )}
      {done && (
        <p className="mt-3 text-sm text-gray-800 dark:text-gray-200">
          {done}
          <button type="button" onClick={onDone} className="ml-2 font-medium text-indigo-700 hover:underline dark:text-indigo-400">
            到總覽看全部帳戶
          </button>
        </p>
      )}

      <div className="mt-5">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">1. 資金</h3>
        <p className="mt-1 max-w-prose text-sm text-gray-600 dark:text-gray-400">
          四軌共用一個台股現金池。每一軌另外設資金上限，網站的建議股數照它自己的上限算，彼此不會搶錢；合計不要超過現金池。預設 B 一半、A 和 C 各兩成、D 兩個帳戶各 5%，可以自己改。金額只存在你的瀏覽器。
        </p>
        <div className="mt-3 grid max-w-3xl grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {needPool ? (
            <Field label="台股現金池（四軌合計，元）">
              <input type="number" min="0" step="10000" className={inputClass} value={pool} onChange={(e) => setPool(e.target.value)} />
            </Field>
          ) : (
            <div className="text-sm">
              <span className="block font-medium text-gray-700 dark:text-gray-300">台股現金池</span>
              <span className="mt-1 block text-gray-900 dark:text-gray-100">{money(poolCapital)}</span>
              <span className="text-xs text-gray-500 dark:text-gray-400">在總覽的「調整投入資金」修改</span>
            </div>
          )}
          {states.map((t) =>
            t.key === 'A' && !needSleeve ? (
              <div key={t.key} className="text-sm">
                <span className="block font-medium text-gray-700 dark:text-gray-300">{BUDGET_LABELS.A}</span>
                <span className="mt-1 block text-gray-900 dark:text-gray-100">{money(capitalA)}</span>
                <span className="text-xs text-gray-500 dark:text-gray-400">實驗部位的本金，在投資政策修改</span>
              </div>
            ) : (
              <Field key={t.key} label={`${BUDGET_LABELS[t.key]}（元）`}>
                <input type="number" min="0" step="10000" className={inputClass} value={budgetText(t)} onChange={(e) => setTyped({ ...typed, [t.key]: e.target.value })} />
              </Field>
            ),
          )}
        </div>
        <p className={`mt-2 text-xs ${poolCapital > 0 && total > poolCapital ? 'text-amber-700 dark:text-amber-400' : 'text-gray-600 dark:text-gray-400'}`}>
          資金上限合計 {money(total)}
          {poolCapital > 0 && (total > poolCapital ? `，比現金池多 ${money(total - poolCapital)}` : `，現金池還有 ${money(poolCapital - total)} 沒分配`)}。
        </p>

        <h4 className="mt-4 text-sm font-medium text-gray-900 dark:text-gray-100">A 實驗部位的規則</h4>
        {needSleeve ? (
          <>
            <p className="mt-1 max-w-prose text-sm text-gray-600 dark:text-gray-400">A 的本金就是它的資金上限。虧到上限、達到目標或期滿，就全部賣出。</p>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="最多虧損（元）">
                <input type="number" min="0" step="10000" className={inputClass} value={maxLoss} placeholder={capitalA > 0 ? String(Math.round(capitalA * 0.2)) : ''} onChange={(e) => setMaxLoss(e.target.value)} />
              </Field>
              <Field label="目標獲利（元）">
                <input type="number" min="0" step="10000" className={inputClass} value={target} placeholder={capitalA > 0 ? String(Math.round(capitalA * 0.2)) : ''} onChange={(e) => setTarget(e.target.value)} />
              </Field>
              <Field label="開始日">
                <input type="date" className={inputClass} value={start} onChange={(e) => setStart(e.target.value)} />
              </Field>
              <Field label="結束日">
                <input type="date" className={inputClass} value={end} onChange={(e) => setEnd(e.target.value)} />
              </Field>
            </div>
          </>
        ) : (
          sleeve && (
            <p className="mt-1 text-sm text-gray-700 dark:text-gray-300">
              本金 {money(sleeve.capital)}、最多虧損 {money(sleeve.maxLoss)}、目標獲利 {money(sleeve.target)}，期間 {sleeve.start}～{sleeve.end}。要改請到
              <Link to="/goals" className="font-medium text-indigo-700 hover:underline dark:text-indigo-400">
                投資政策
              </Link>
              。
            </p>
          )
        )}
      </div>

      <div className="mt-6">
        <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">2. 四軌</h3>
        <DataTable rows={states} columns={COLUMNS} rowKey={(t) => t.key} />
      </div>
    </Card>
  )
}
