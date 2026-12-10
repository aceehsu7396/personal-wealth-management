import type { PaperAccount, PaperFunds, TradingStrategy } from '../storage/schema'

// Joining a strategy card to paper trading (handbook 10 §7): an account in
// its market's shared cash pool. Used by 加入策略 on the paper page and the
// one-click 加入虛擬帳戶 in 今日研究.

export type NewPaperAccount = Omit<PaperAccount, 'id' | 'createdAt'>

// US only when every symbol is a US one.
export const marketOfSymbols = (symbols: string[]): PaperAccount['market'] => (symbols.length > 0 && symbols.every((s) => s.startsWith('US:')) ? 'US' : 'TW')

// Only the first strategy of a market asks how much money the pool starts with.
export const needsFund = (accounts: PaperAccount[], market: PaperAccount['market'], funds?: PaperFunds) => funds?.[market] === undefined && !accounts.some((a) => a.market === market)

export function paperAccountDraft(strategy: Pick<TradingStrategy, 'id' | 'name' | 'experiment'> | undefined, market: PaperAccount['market'], name = ''): NewPaperAccount {
  return {
    name: name.trim() || (strategy ? strategy.name : '自由練習'),
    strategyId: strategy?.id,
    ...(strategy?.experiment ? { experiment: true } : {}),
    market,
    initialCash: 0,
    cash: 0,
    positions: [],
    orders: [],
    equityHistory: [],
    signalLog: [],
  }
}
