import { builtInLibrary, cardFromTemplate } from '../backtest/library'
import { resolveParams } from '../backtest/templates'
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

// Track C: one fixed setup (a pullback in an uptrend), a written plan per
// trade, ordered by hand; the weekly review checks a 'discretionary'
// card's stop, risk per trade and trades a week. The setup is unvalidated
// (close to the RSI mean-reversion template, tier 3): it is there so the
// trades can be compared with one another, not because it has an edge.
export const PRACTICE_CARD: NewCard = {
  name: '主觀波段練習（休假 C 軌）',
  template: 'discretionary',
  params: {},
  symbols: [],
  edge: '練習下單流程與紀律：用固定的「多頭拉回」型態挑股，每筆先寫交易計畫，經下單前檢核與 Claude Code 唱反調，再下虛擬單。這個型態沒有被驗證有優勢（接近範本「RSI 均值回歸」），固定一種型態是為了讓每筆結果可以比較；目的是練習，不是靠它賺錢。',
  entryRules:
    '多頭拉回，四項都符合才進場：① 收盤在 200 日線之上，而且 20 日線比 5 個交易日前高；② 當天最低價落在 20 日線上下 2% 以內；③ 當天收盤高於前一天收盤；④ 接下來 20 個交易日內沒有財報公布或除權息。收盤後下單，隔天用限價單買，限價是訊號日的收盤價，沒成交就放棄。停損 = 進場價 − 2 倍 ATR(14)；股數 = 2,000 元 ÷（進場價 − 停損），可以用零股。前 2 個月每週最多 2 筆，之後每週最多 3 筆',
  exitRules:
    '三種情況出場：觸及停損；到達目標 2R，也就是進場價 + 2 ×（進場價 − 停損）；持有滿 20 個交易日都沒到，就在下一個交易日賣出。買進成交後掛目標價的限價賣單，停損設在持倉上。每筆最多虧 2,000 元；累計虧 2 萬元就暫停一週，和 AI 檢討後再繼續',
  riskPerTradePercent: 1,
  status: 'paper',
  notes: '休假 C 軌，手動下單。四項進場條件可以請 Claude Code 在下單前檢核時一起確認，再請它唱反調（附錄 G 第 6 節）。每週檢討會檢查：沒設停損、超過每筆上限、超過每週筆數。',
}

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
    { key: 'C', label: 'C 主觀波段練習', summary: '用「多頭拉回」型態挑股；每筆先寫計畫、經下單前檢核才下單；手動下單', card: PRACTICE_CARD },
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
