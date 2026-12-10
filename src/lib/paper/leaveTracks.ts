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

// Track C: a written plan per trade, ordered by hand; the weekly review
// checks a 'discretionary' card's stop, risk per trade and trades a week.
export const PRACTICE_CARD: NewCard = {
  name: '主觀波段練習（休假 C 軌）',
  template: 'discretionary',
  params: {},
  symbols: [],
  edge: '練習下單流程與紀律：每筆先寫交易計畫，用下單前檢核確認停損、目標與成本，再下虛擬單。目的是練習，不是靠它賺錢。',
  entryRules: '自己挑的波段機會；下單前寫好進場價、停損、目標與理由。2、3 月每週最多 2 筆，之後每週最多 3 筆',
  exitRules: '觸及停損或目標就出場；每筆最多虧 2,000 元；累計虧 2 萬元就暫停一週，和 AI 檢討後再繼續',
  riskPerTradePercent: 1,
  status: 'paper',
  notes: '休假 C 軌，手動下單。每週檢討會檢查：沒設停損、超過每筆上限、超過每週筆數。',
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
    { key: 'C', label: 'C 主觀波段練習', summary: '每筆先寫計畫、經下單前檢核才下單；手動下單', card: PRACTICE_CARD },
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
