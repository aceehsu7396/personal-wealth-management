import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Field, inputClass } from '../forms/FormField'
import { Badge, Card, DataTable, primaryButton, type Column } from '../ui'
import { needsFund } from '../../lib/paper/join'
import { leaveTracks, trackStates, type TrackState } from '../../lib/paper/leaveTracks'
import { useAppStore } from '../../lib/storage/appStore'

const ISO = /^\d{4}-\d{2}-\d{2}$/
const money = (v: number) => `${v.toLocaleString('zh-TW')} 元`
const status = (has: boolean) => (has ? <Badge tone="good">已有</Badge> : <Badge tone="info">將建立</Badge>)

const COLUMNS: Column<TrackState>[] = [
  { key: 'track', label: '軌道', render: (t) => <span className="whitespace-nowrap font-medium text-gray-900 dark:text-gray-100">{t.label}</span> },
  { key: 'what', label: '做什麼', render: (t) => <span className="text-gray-700 dark:text-gray-300">{t.summary}</span> },
  { key: 'card', label: '策略卡', render: (t) => status(!!t.existing) },
  { key: 'account', label: '虛擬帳戶', render: (t) => status(!!t.account) },
]

// 休假四軌 (handbook 10 §7): the leave plan's cards and paper accounts,
// made in one go from what is missing. The experiment sleeve's amounts and
// dates are the trader's own, typed here and kept in the browser.
export function LeaveTracksSetup({ onDone }: { onDone: () => void }) {
  const strategies = useAppStore((s) => s.tradingStrategies)
  const accounts = useAppStore((s) => s.paperAccounts)
  const funds = useAppStore((s) => s.paperFunds)
  const policy = useAppStore((s) => s.investmentPolicy)
  const addTradingStrategy = useAppStore((s) => s.addTradingStrategy)
  const joinPaper = useAppStore((s) => s.joinPaper)
  const setPaperCapital = useAppStore((s) => s.setPaperCapital)
  const setInvestmentPolicy = useAppStore((s) => s.setInvestmentPolicy)

  const tracks = useMemo(() => leaveTracks(Math.min(policy.riskPerTradePercent, 1)), [policy.riskPerTradePercent])
  const states = trackStates(tracks, strategies, accounts)
  const missing = states.filter((t) => !t.existing || !t.account)
  const sleeve = policy.experiment
  const needSleeve = !sleeve || !ISO.test(sleeve.start) || !ISO.test(sleeve.end)
  const needPool = needsFund(accounts, 'TW', funds)

  const [capital, setCapital] = useState(sleeve?.capital ? String(sleeve.capital) : '')
  const [maxLoss, setMaxLoss] = useState(sleeve?.maxLoss ? String(sleeve.maxLoss) : '')
  const [target, setTarget] = useState(sleeve?.target ? String(sleeve.target) : '')
  const [start, setStart] = useState(sleeve?.start ?? '')
  const [end, setEnd] = useState(sleeve?.end ?? '')
  const [pool, setPool] = useState('1000000')
  const [done, setDone] = useState('')

  // What still blocks 建立, read as 「先在下方……」.
  const sleeveError = !needSleeve
    ? ''
    : !(Number(capital) > 0 && Number(maxLoss) > 0 && Number(target) > 0)
      ? '填好實驗部位的本金、最多虧損與目標獲利'
      : Number(maxLoss) >= Number(capital)
        ? '把最多虧損改成小於本金'
        : !(ISO.test(start) && ISO.test(end) && start < end)
          ? '填好開始日與結束日（結束日要在開始日之後）'
          : ''
  const poolError = needPool && !(Number(pool) > 0) ? '填好台股現金池的投入資金' : ''

  function create() {
    if (needSleeve) setInvestmentPolicy({ experiment: { name: sleeve?.name ?? '休假實驗部位', capital: Number(capital), maxLoss: Number(maxLoss), target: Number(target), start, end } })
    if (needPool) setPaperCapital('TW', Number(pool))
    let cards = 0
    let made = 0
    for (const t of states) {
      let id = t.existing?.id
      if (!id) {
        id = addTradingStrategy(t.card)
        cards++
      }
      if (!t.account && joinPaper(id)) made++
    }
    setDone(`已建立 ${cards} 張策略卡、${made} 個虛擬帳戶。${needSleeve ? '實驗部位已寫進投資政策，記得到「目標與政策」頁重新簽署。' : ''}`)
  }

  const newCards = states.filter((t) => !t.existing).length
  const newAccounts = states.filter((t) => !t.account).length
  const blocked = sleeveError || poolError
  return (
    <Card
      title="休假四軌"
      description="照休假計畫一次建立 A～D 四軌的策略卡與虛擬帳戶。全部是虛擬交易，不下真單；已經有的會略過。"
      action={
        missing.length > 0 ? (
          <button type="button" disabled={!!blocked} onClick={create} className={primaryButton}>
            建立缺少的卡片與帳戶
          </button>
        ) : undefined
      }
    >
      <p className="mb-3 text-sm text-gray-700 dark:text-gray-300">
        {missing.length === 0 ? '四軌都已建立。' : `還缺 ${newCards} 張策略卡、${newAccounts} 個虛擬帳戶。`}
        {missing.length > 0 && blocked && <span className="ml-1 text-amber-700 dark:text-amber-400">先在下方{blocked}。</span>}
        {done && (
          <>
            <span className="ml-1">{done}</span>
            <button type="button" onClick={onDone} className="ml-2 font-medium text-indigo-700 hover:underline dark:text-indigo-400">
              到總覽看全部帳戶
            </button>
          </>
        )}
      </p>
      <DataTable rows={states} columns={COLUMNS} rowKey={(t) => t.key} />

      <div className="mt-6">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">實驗部位（A 軌用）</h3>
        {needSleeve ? (
          <>
            <p className="mt-1 max-w-prose text-sm text-gray-600 dark:text-gray-400">A 軌用這筆本金另外計算，虧到上限、達到目標或期滿就全部賣出。金額只存在你的瀏覽器。</p>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-3 lg:grid-cols-5">
              <Field label="本金（元）">
                <input type="number" min="0" step="10000" className={inputClass} value={capital} onChange={(e) => setCapital(e.target.value)} />
              </Field>
              <Field label="最多虧損（元）">
                <input type="number" min="0" step="10000" className={inputClass} value={maxLoss} onChange={(e) => setMaxLoss(e.target.value)} />
              </Field>
              <Field label="目標獲利（元）">
                <input type="number" min="0" step="10000" className={inputClass} value={target} onChange={(e) => setTarget(e.target.value)} />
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

      {needPool && (
        <div className="mt-6 max-w-xs">
          <Field label="台股現金池的投入資金（元）">
            <input type="number" min="0" step="10000" className={inputClass} value={pool} onChange={(e) => setPool(e.target.value)} />
          </Field>
          <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">B、C、D 軌共用；之後可以在總覽調整。</p>
        </div>
      )}

    </Card>
  )
}
