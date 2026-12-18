import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Card, Disclosure, primaryButton, secondaryButton } from '../ui'
import { inputClass } from '../forms/FormField'
import { useAppStore } from '../../lib/storage/appStore'
import type { PaperAccount } from '../../lib/storage/schema'
import { loadFinmindBars, DIVIDEND_START, type FinmindDividendRow } from '../../lib/backtest/finmindPrices'
import { fetchDataset } from '../../lib/research/finmind'
import type { Bar } from '../../lib/market/priceHistory'
import { useEvents } from '../../lib/market/events'
import { useMarketCalendar } from '../../lib/market/useMarketCalendar'
import { todayIsoDate } from '../../lib/market/twse'
import { entrySignals } from '../../lib/trades/entrySignals'
import { isTwEtf } from '../../lib/trades/orderTicket'
import { placeOrder } from '../../lib/paper/paperAccount'
import { moneyOf, orderChecks } from '../../lib/paper/assistant'
import { poolOf } from '../../lib/paper/fund'
import { PRACTICE_CARD } from '../../lib/paper/leaveTracks'
import { PRACTICE, practicePrompt, practiceReminders, practiceTicket } from '../../lib/paper/practiceTicket'

const money = (v: number) => `${Math.round(v).toLocaleString('zh-TW')} 元`
const pct = (v: number) => `${Math.round(v * 100)}%`
const muted = 'text-xs text-gray-600 dark:text-gray-400'

// The C account: the one linked to the practice card (附錄 G §3).
export function usePracticeAccount(): PaperAccount | undefined {
  const accounts = useAppStore((s) => s.paperAccounts)
  const strategies = useAppStore((s) => s.tradingStrategies)
  const card = strategies.find((s) => s.name === PRACTICE_CARD.name && s.status !== 'retired')
  return card ? accounts.find((a) => a.strategyId === card.id) : undefined
}

// Five years of prices (and the dividend rows, for ex-dividend dates),
// from the browser's one-day FinMind cache.
function useHistory(code: string, today: string) {
  const [state, setState] = useState<{ bars: Bar[]; exDividend: string[] } | { error: string } | null>(null)
  useEffect(() => {
    let alive = true
    setState(null)
    const start = `${Number(today.slice(0, 4)) - 5}-01-01`
    void (async () => {
      try {
        const bars = await loadFinmindBars(code, start, today)
        const rows = await fetchDataset<FinmindDividendRow>('TaiwanStockDividend', code, DIVIDEND_START)
        const exDividend = rows.flatMap((r) => [r.CashExDividendTradingDate, r.StockExDividendTradingDate]).filter((d): d is string => !!d && d >= today)
        if (alive) setState({ bars, exDividend })
      } catch (e) {
        if (alive) setState({ error: e instanceof Error ? e.message : String(e) })
      }
    })()
    return () => {
      alive = false
    }
  }, [code, today])
  return state
}

// C 練習單 (handbook 附錄 G §3, §6): from a 拉回 signal to the C
// account's limit order, with the checks and the reasons not to trade.
export function PracticeTicketCard({ code, onClose }: { code: string; onClose: () => void }) {
  const today = todayIsoDate()
  const account = usePracticeAccount()
  const accounts = useAppStore((s) => s.paperAccounts)
  const funds = useAppStore((s) => s.paperFunds)
  const policy = useAppStore((s) => s.investmentPolicy)
  const strategies = useAppStore((s) => s.tradingStrategies)
  const watchlist = useAppStore((s) => s.watchlist)
  const replacePaperAccount = useAppStore((s) => s.replacePaperAccount)
  const company = useEvents(today)
  // The holding period counts trading days: wait for the market's holidays.
  const calendarReady = useMarketCalendar()
  const history = useHistory(code, today)
  const name = watchlist.find((w) => w.symbol === `TW:${code}`)?.name ?? ''
  const [answers, setAnswers] = useState<string[]>([])
  const [emotion, setEmotion] = useState(3)
  const [done, setDone] = useState('')
  const [copied, setCopied] = useState(false)

  const result = useMemo(() => {
    if (!history || 'error' in history || history.bars.length < 260) return null
    const last = history.bars[history.bars.length - 1]
    const signal = entrySignals(history.bars).some((s) => s.kind === 'pullback')
    const ticket = practiceTicket({
      code,
      bars: history.bars,
      signalDate: last.date,
      exDividend: history.exDividend,
      company,
      etf: isTwEtf(code),
      feeDiscount: policy.brokerFeeDiscount,
      ctx: { account, today, leaveStart: policy.experiment?.start, cash: account ? moneyOf(account, accounts, funds).cash : undefined },
    })
    if (!signal) ticket.objections.unshift({ level: 'block', text: `${last.date} 收盤沒有「拉回」訊號，照規則不進場` })
    return { ticket, last }
  }, [history, code, company, account, accounts, funds, policy, today, calendarReady])

  const card = strategies.find((s) => s.id === account?.strategyId)
  const checks =
    result && account
      ? orderChecks({ side: 'buy', price: result.ticket.plan.entry, shares: result.ticket.plan.shares, stopLoss: result.ticket.plan.stop, date: result.last.date, today, account, policy, strategy: card, backtestPassed: false, accounts, funds })
      : []
  const failed = checks.filter((c) => c.level === 'required' && !c.passed)
  const blocks = result?.ticket.objections.filter((o) => o.level === 'block') ?? []
  const toAnswer = result?.ticket.objections.map((o, i) => (o.level === 'answer' && !(answers[i] ?? '').trim() ? i : -1)).filter((i) => i >= 0) ?? []
  const canOrder = !!account && !!result && blocks.length === 0 && failed.length === 0 && toAnswer.length === 0 && !done

  function order() {
    if (!account || !result || !canOrder) return
    const { plan } = result.ticket
    const replies = result.ticket.objections.map((o, i) => `${o.text} → ${answers[i]?.trim() ?? ''}`)
    const state = useAppStore.getState()
    const latest = state.paperAccounts.find((a) => a.id === account.id) ?? account
    const next = placeOrder(
      latest,
      {
        symbol: plan.symbol,
        name,
        side: 'buy',
        type: 'limit',
        price: plan.entry,
        shares: plan.shares,
        stopLoss: plan.stop,
        reason: `C：拉回訊號。${replies.join('；')}`,
        emotion,
        practice: { target: plan.target, until: plan.until, answers: replies },
      },
      undefined,
      undefined,
      poolOf(state.paperAccounts, latest.market, state.paperFunds).cash,
    )
    replacePaperAccount(next)
    setDone(`已在 C 的帳戶下限價買單：${plan.shares} 股、限價 ${plan.entry}、停損 ${plan.stop}。下一個交易日價格回到 ${plan.entry} 以下就成交；成交後這裡會提醒你掛目標 ${plan.target} 的賣單。`)
  }

  async function copy() {
    if (!result) return
    await navigator.clipboard.writeText(practicePrompt(name, result.ticket, answers))
    setCopied(true)
  }

  const plan = result?.ticket.plan
  const check = result?.ticket.check
  const verdict = !account
    ? '還沒有 C 的帳戶：先到虛擬帳戶頁按「休假四軌」。'
    : !result
      ? null
      : blocks.length > 0 || failed.length > 0
        ? `規則擋下：${[...blocks.map((b) => b.text), ...failed.map((f) => f.text)][0]}`
        : toAnswer.length > 0
          ? `可以下單：先回應下面 ${toAnswer.length} 條反方理由。`
          : '可以下單。'

  return (
    <Card
      title={`C 練習單：${code} ${name}`}
      description="照 C 卡的規則算好價格、檢查事件，列出不該做這筆的理由。全部是虛擬交易。"
      action={
        <button type="button" className={secondaryButton} onClick={onClose}>
          關閉
        </button>
      }
    >
      {!history && <p className={muted}>讀取 {code} 近 5 年的價格與股利資料…</p>}
      {history && 'error' in history && <p className="text-sm text-red-700 dark:text-red-400">讀不到價格：{history.error}。FinMind 免費額度用完時，約 10 分鐘後再試。</p>}
      {verdict && (
        <p className={`text-sm font-medium ${blocks.length > 0 || failed.length > 0 || !account ? 'text-red-700 dark:text-red-400' : 'text-gray-900 dark:text-gray-100'}`} role="status">
          {verdict}
        </p>
      )}
      {done && <p className="mt-2 text-sm text-indigo-800 dark:text-indigo-300">{done}</p>}

      {plan && check && result && (
        <>
          <h3 className="mt-5 text-sm font-semibold text-gray-900 dark:text-gray-100">1. 規則算出的價格（{result.last.date} 收盤）</h3>
          <table className="mt-2 text-sm">
            <tbody className="[&_td]:py-1 [&_td]:pr-6 [&_th]:py-1 [&_th]:pr-4 [&_th]:text-left [&_th]:font-normal [&_th]:text-gray-600 dark:[&_th]:text-gray-400">
              <tr>
                <th>進場（隔天限價）</th>
                <td className="tabular-nums">{plan.entry}</td>
                <th>停損（{2.5} 倍 ATR）</th>
                <td className="tabular-nums">{plan.stop}</td>
              </tr>
              <tr>
                <th>股數（風險 {money(PRACTICE.risk)}）</th>
                <td className="tabular-nums">{plan.shares.toLocaleString()} 股</td>
                <th>目標（2R）</th>
                <td className="tabular-nums">{plan.target}</td>
              </tr>
              <tr>
                <th>投入</th>
                <td className="tabular-nums">{money(plan.shares * plan.entry)}</td>
                <th>最晚持有到</th>
                <td className="tabular-nums">{plan.until}</td>
              </tr>
            </tbody>
          </table>

          <h3 className="mt-5 text-sm font-semibold text-gray-900 dark:text-gray-100">2. 檢核</h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-gray-800 dark:text-gray-200">
            <li>
              停損 {check.stopAtr.toFixed(1)} 倍 ATR（ATR {check.atr.toFixed(2)}），報酬是風險的 {check.reward.toFixed(1)} 倍；一個來回的成本約 {money(check.roundTrip)}
            </li>
            {check.odds && (
              <li>
                近 5 年任一天進場、同樣的距離，{PRACTICE.days} 天內：先到目標 {pct(check.odds.target)}、先到停損 {pct(check.odds.stop)}、都沒到 {pct(check.odds.expiry)}（基準，不是預測）
              </li>
            )}
            <li>
              期間事件：
              {result.ticket.events.length === 0 ? '沒有' : result.ticket.events.map((e) => `${e.date} ${e.what}${e.blocks ? '（避開）' : ''}`).join('；')}
            </li>
          </ul>

          <h3 className="mt-5 text-sm font-semibold text-gray-900 dark:text-gray-100">3. 唱反調：不該做這筆的理由</h3>
          {result.ticket.objections.length === 0 && failed.length === 0 ? (
            <p className="mt-1 text-sm text-gray-700 dark:text-gray-300">規則找不到反對理由。仍可以複製給 Claude Code 再想一輪。</p>
          ) : (
            <ol className="mt-2 space-y-3 text-sm">
              {[...result.ticket.objections].map((o, i) => (
                <li key={o.text} className="space-y-1">
                  <span className="flex items-start gap-2">
                    <Badge tone={o.level === 'block' ? 'bad' : 'warn'}>{o.level === 'block' ? '擋下' : '要回應'}</Badge>
                    <span className="text-gray-800 dark:text-gray-200">{o.text}</span>
                  </span>
                  {o.level === 'answer' && (
                    <input
                      className={`${inputClass} max-w-xl`}
                      value={answers[i] ?? ''}
                      onChange={(e) => setAnswers(Object.assign([...answers], { [i]: e.target.value }))}
                      placeholder="你的回應：為什麼還是要做，或改成不做"
                      aria-label={`回應：${o.text}`}
                    />
                  )}
                </li>
              ))}
              {failed.map((f) => (
                <li key={f.text} className="flex items-start gap-2">
                  <Badge tone="bad">擋下</Badge>
                  <span className="text-gray-800 dark:text-gray-200">{f.text}</span>
                </li>
              ))}
            </ol>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <label className={`flex items-center gap-2 ${muted}`}>
              當下情緒
              <select className={`${inputClass} w-28`} value={emotion} onChange={(e) => setEmotion(Number(e.target.value))}>
                {[1, 2, 3, 4, 5].map((v) => (
                  <option key={v} value={v}>
                    {['', '很緊張', '有點緊張', '平靜', '有點興奮', '很興奮'][v]}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className={primaryButton} disabled={!canOrder} onClick={order}>
              下 C 的限價單
            </button>
            <button type="button" className={secondaryButton} onClick={() => void copy()}>
              {copied ? '已複製' : '複製給 Claude Code 唱反調'}
            </button>
          </div>
          <Disclosure summary="規則從哪裡來">
            <p className={muted}>
              C 卡的進出場規則與手冊
              <Link to="/handbook/附錄G" className="mx-1 font-medium text-indigo-700 hover:underline dark:text-indigo-400">
                附錄 G 第 3 節
              </Link>
              ：網站的「拉回」訊號、避開財報、法說會與除權息；停損 2.5 倍 ATR、每筆最多虧 2,000 元、目標 2R、最多持有 20 個交易日；每週筆數上限、累計虧 2 萬元暫停一週。
            </p>
          </Disclosure>
        </>
      )}
    </Card>
  )
}

// What the C account's positions still need: the target's sell once
// bought, and the time exit once the period is over.
export function PracticeReminders({ account }: { account: PaperAccount }) {
  const today = todayIsoDate()
  const replacePaperAccount = useAppStore((s) => s.replacePaperAccount)
  const items = practiceReminders(account, today)
  if (items.length === 0) return null
  function act(i: (typeof items)[number]) {
    const state = useAppStore.getState()
    const latest = state.paperAccounts.find((a) => a.id === account.id) ?? account
    const p = latest.positions.find((x) => x.symbol === i.symbol)
    if (!p) return
    const next =
      i.kind === 'target'
        ? placeOrder(latest, { symbol: i.symbol, name: p.name, side: 'sell', type: 'limit', price: i.price, shares: p.shares, reason: `C：目標價 ${i.price}（2R）` })
        : placeOrder(latest, { symbol: i.symbol, name: p.name, side: 'sell', type: 'market', shares: p.shares, reason: 'C：持有滿 20 個交易日，到期賣出' }, { price: p.lastPrice, date: p.lastPriceDate })
    replacePaperAccount(next)
  }
  return (
    <Card title="C 的待辦" description="照 C 卡的出場規則：成交後掛目標價的賣單；持有滿 20 個交易日就賣出。">
      <ul className="space-y-2 text-sm">
        {items.map((i) => (
          <li key={`${i.symbol}${i.kind}`} className="flex flex-wrap items-center gap-3">
            <span className="text-gray-800 dark:text-gray-200">{i.text}</span>
            <button type="button" className={secondaryButton} onClick={() => act(i)}>
              {i.kind === 'target' ? `掛 ${i.price} 的限價賣單` : `以最新收盤 ${account.positions.find((p) => p.symbol === i.symbol)?.lastPrice ?? ''} 賣出`}
            </button>
          </li>
        ))}
      </ul>
    </Card>
  )
}
