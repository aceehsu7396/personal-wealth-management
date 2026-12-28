import { builtInLibrary, cardFromTemplate } from '../backtest/library'
import { resolveParams } from '../backtest/templates'
import { STOP_ATR_MULTIPLE } from '../research/signals'
import { ENTRY_RULES } from '../trades/entrySignals'
import type { PaperAccount, TradingStrategy } from '../storage/schema'

// The leave plan's four tracks, all on paper (handbook 10 §7): A the
// experiment sleeve, B the validated low-volatility top 10, C written
// discretionary practice, D the forward-observation group (附錄 K). The
// paper page's 休假四軌 makes whichever card or account is missing; the
// amounts stay in the trader's browser, so none is written here.

export type TrackKey = 'A' | 'B' | 'C' | 'D1' | 'D2'
export type NewCard = Omit<TradingStrategy, 'id' | 'createdAt' | 'updatedAt'>
export interface LeaveTrack {
  key: TrackKey
  label: string
  summary: string
  card: NewCard
}
export interface TrackState extends LeaveTrack {
  existing?: TradingStrategy
  account?: PaperAccount
}

// Track C: one fixed setup, the site's own 拉回 entry signal (a pullback in
// an uptrend, entrySignals.ts), so the watchlist and 今日 find its
// candidates; a written plan per trade, ordered by hand. The weekly
// review checks a 'discretionary' card's stop, risk per trade and trades
// a week. The setup is unvalidated (close to the RSI mean-reversion
// template, tier 3): it is there so the trades can be compared with one
// another, not because it has an edge.
const R = ENTRY_RULES
export const PRACTICE_CARD: NewCard = {
  name: '主觀波段練習（休假 C 軌）',
  template: 'discretionary',
  params: {},
  symbols: [],
  edge: '練習下單流程與紀律：用網站的「拉回」進場訊號挑股，每筆先寫交易計畫，經下單前檢核與 Claude Code 唱反調，再下虛擬單。這個型態沒有被驗證有優勢（接近範本「RSI 均值回歸」），固定一種型態是為了讓每筆結果可以比較；目的是練習，不是靠它賺錢。',
  entryRules: `多頭拉回，用網站的「拉回」進場訊號：200 日線比 ${R.slopeSessions} 個交易日前高（往上）、收盤在 20 日線上下 ${R.pullbackBand * 100}% 以內、RSI(14) 在 ${R.pullbackRsiLow}～${R.pullbackRsiHigh} 之間。觀察名單上的股票符合時，「選股」頁的觀察名單會標「拉回」，「今日」頁也會列出。另外，接下來 20 個交易日內不能有財報公布或除權息。收盤後下單，隔天用限價單買，限價是訊號日的收盤價，沒成交就放棄。停損 = 進場價 − ${STOP_ATR_MULTIPLE} 倍 ATR(14)；股數 = 2,000 元 ÷（進場價 − 停損），可以用零股。前 2 個月每週最多 2 筆，之後每週最多 3 筆`,
  exitRules:
    '三種情況出場：觸及停損；到達目標 2R，也就是進場價 + 2 ×（進場價 − 停損）；持有滿 20 個交易日都沒到，就在下一個交易日賣出。買進成交後掛目標價的限價賣單，停損設在持倉上。每筆最多虧 2,000 元；累計虧 2 萬元就暫停一週，和 AI 檢討後再繼續',
  riskPerTradePercent: 1,
  status: 'paper',
  notes: `休假 C 軌，手動下單。候選股票加入「選股」頁的觀察名單；網站最多同時監看 ${R.maxSymbols} 檔（觀察名單、值得投資的研究卡與實單策略卡合計）。下單前請 Claude Code 跑下單前檢核並唱反調（附錄 G 第 6 節）。每週檢討會檢查：沒設停損、超過每筆上限、超過每週筆數。`,
}

// Each track's default 資金上限 as a share of the pool (handbook 附錄 G
// §3): half to B, the only validated strategy; a fifth each to A and C
// (C's risk is set per trade, so its money only has to hold a few
// positions); a tenth to D, split between its two accounts.
// The D tracks hold only their strongest few signals (附錄 G §3), so
// there are a few orders a month instead of twenty odd-lot ones.
export const TRACK_MAX_POSITIONS: Partial<Record<TrackKey, number>> = { D1: 3, D2: 3 }

export const TRACK_SHARES: Record<TrackKey, number> = { A: 0.2, B: 0.5, C: 0.2, D1: 0.05, D2: 0.05 }

export const defaultBudgets = (pool: number): Record<TrackKey, number> =>
  Object.fromEntries(Object.entries(TRACK_SHARES).map(([k, share]) => [k, Math.round((pool * share) / 1000) * 1000])) as Record<TrackKey, number>

export function leaveTracks(riskPercent: number): LeaveTrack[] {
  const library = builtInLibrary({ keepFailed: true })
  const starter = (id: string): NewCard => {
    const t = library.find((x) => x.builtIn === id)
    if (!t) throw new Error(`範本庫缺少起步卡 ${id}`)
    return { ...cardFromTemplate(t, [], riskPercent), status: 'paper' }
  }
  return [
    { key: 'A', label: 'A 實驗部位', summary: '正 2 站上 200 日線就持有、跌破就賣；用實驗部位的本金、虧損上限與目標', card: { ...starter('leveraged-200d'), experiment: true } },
    { key: 'B', label: 'B 低波動前 10', summary: '唯一通過驗證的策略；每月最後一個交易日換股，不設停損', card: starter('low-vol-top10') },
    { key: 'C', label: 'C 主觀波段練習', summary: '用網站的「拉回」訊號挑股；每筆先寫計畫、經下單前檢核才下單；手動下單', card: PRACTICE_CARD },
    { key: 'D1', label: 'D 觀察組：月營收驚喜', summary: '附錄 K 前瞻觀察中，照卡片規則操作', card: starter('v-revenue-drift') },
    { key: 'D2', label: 'D 觀察組：盈餘驚喜', summary: '附錄 K 前瞻觀察中，照卡片規則操作', card: starter('v-earnings-drift') },
  ]
}

const sameSettings = (a: Pick<TradingStrategy, 'template' | 'params'>, b: Pick<TradingStrategy, 'template' | 'params'>) =>
  a.template === b.template && JSON.stringify(resolveParams(a.template, a.params)) === JSON.stringify(resolveParams(b.template, b.params))

// Whether a card already plays the track: A any experiment card or
// 00631L on moving averages; B the same settings (an older quarterly pool
// still counts); C by name, since other text-rule cards exist; D the same
// settings on a list, not a single stock from daily research. Stopped
// cards never count.
export function playsTrack(s: TradingStrategy, t: LeaveTrack): boolean {
  if (s.status === 'retired' || s.template !== t.card.template) return false
  switch (t.key) {
    case 'A':
      return !!s.experiment || s.symbols.includes('TW:00631L')
    case 'C':
      return s.name === t.card.name
    case 'B':
      return sameSettings(s, t.card)
    default:
      return sameSettings(s, t.card) && s.symbols.length > 1
  }
}

// Each track with the card and account it already has; a card that has
// an account comes first.
export function trackStates(tracks: LeaveTrack[], strategies: TradingStrategy[], accounts: PaperAccount[]): TrackState[] {
  return tracks.map((t) => {
    const cards = strategies.filter((s) => playsTrack(s, t))
    const existing = cards.find((s) => accounts.some((a) => a.strategyId === s.id)) ?? cards[0]
    const account = existing ? accounts.find((a) => a.strategyId === existing.id) : undefined
    return { ...t, ...(existing ? { existing } : {}), ...(account ? { account } : {}) }
  })
}
