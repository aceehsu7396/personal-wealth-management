import type { InvestmentPolicy, PaperAccount, PaperFunds, TradingStrategy } from '../storage/schema'
import type { RegimeContext } from '../market/regime'
import { fetchLatestTwseBar, fetchTwseBarsSince, isoDaysAgo, TWSE_REQUEST_GAP_MS, type Bar } from '../market/priceHistory'
import { fetchDataset } from '../research/finmind'
import { symbolStatus } from '../backtest/engine'
import { loadChipData, loadPriceData } from '../backtest/data'
import { STRATEGY_TEMPLATES, dataNeedsOf, formatSymbol, resolveParams, type ExtraKind } from '../backtest/templates'
import { loadExtraData } from '../backtest/extraData'
import { updatePrices, type Quote } from './paperAccount'
import { assistantItems, withSnapshot } from './assistant'
import { poolOf } from './fund'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// The latest quote, with the bars before it that came after `since`
// (the sessions a routine missed), oldest first.
export type FetchedQuote = Quote & { history?: Quote[] }

const DAY_MS = 86400000
// How far back a missed stretch is replayed (FinMind); TWSE reaches the
// month before.
export const CATCH_UP_DAYS = 62

const isoMinus = (today: string, days: number) => new Date(Date.parse(`${today}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10)
const barQuote = (b: Bar): Quote => ({ price: b.close, date: b.date, open: b.open, high: b.high, low: b.low })

// Bars after `since` (or the latest one) as a quote with its history.
function withHistory(quotes: Quote[], since?: string): FetchedQuote | null {
  const after = since ? quotes.filter((q) => q.date > since) : []
  const list = after.length > 0 ? after : quotes.slice(-1)
  const last = list.at(-1)
  if (!last) return null
  return list.length > 1 ? { ...last, history: list.slice(0, -1) } : last
}

// Daily bars from FinMind: OTC (上櫃) and US symbols, and the fallback
// when TWSE has nothing.
async function finMindBars(symbol: string, today: string, since?: string): Promise<FetchedQuote | null> {
  const [market, code] = symbol.split(':')
  const floor = isoMinus(today, CATCH_UP_DAYS)
  const start = since ? (since < floor ? floor : since) : isoMinus(today, 14)
  if (market === 'US') {
    const rows = await fetchDataset<{ date: string; Open: number; High: number; Low: number; Close: number }>('USStockPrice', code, start)
    return withHistory(rows.filter((x) => x.Close > 0).map((r) => ({ price: r.Close, date: r.date, open: r.Open, high: r.High, low: r.Low })), since)
  }
  const rows = await fetchDataset<{ date: string; open: number; max: number; min: number; close: number }>('TaiwanStockPrice', code, start)
  return withHistory(rows.filter((x) => x.close > 0).map((r) => ({ price: r.close, date: r.date, open: r.open, high: r.max, low: r.min })), since)
}

// Latest daily bars: listed TW symbols from TWSE, then FinMind for OTC
// and US ones (or when TWSE fails). A symbol that fails is reported to
// `onMiss` and skipped, so the others still update.
export async function fetchQuotes(
  symbols: string[],
  today: string,
  onStep: (s: string) => void,
  onMiss: (symbol: string) => void = () => {},
  // Each symbol as it starts (undefined) and finishes (the quote or null).
  onQuote: (symbol: string, quote: Quote | null | undefined) => void = () => {},
  // The last close already applied per symbol: bars after it come back as
  // the quote's history, to be replayed day by day.
  since: Record<string, string> = {},
): Promise<Record<string, FetchedQuote>> {
  const out: Record<string, FetchedQuote> = {}
  let twse = 0
  for (const symbol of symbols) {
    onStep(`取得 ${formatSymbol(symbol)} 最新收盤價…`)
    onQuote(symbol, undefined)
    let quote: FetchedQuote | null = null
    const after = since[symbol]
    if (symbol.startsWith('TW:')) {
      if (twse++ > 0) await sleep(TWSE_REQUEST_GAP_MS)
      try {
        if (after) quote = withHistory((await fetchTwseBarsSince(symbol.slice(3), after, today)).map(barQuote), after)
        if (!quote) {
          const bar = await fetchLatestTwseBar(symbol.slice(3), today)
          if (bar) quote = barQuote(bar)
        }
      } catch {
        // Fall back to FinMind below.
      }
    }
    if (!quote) {
      try {
        quote = await finMindBars(symbol, today, after)
      } catch {
        quote = null
      }
    }
    if (quote) out[symbol] = quote
    else onMiss(symbol)
    onQuote(symbol, quote)
  }
  return out
}

// Symbols whose price an account needs: positions, open orders and the
// linked card's symbols in the account's market.
export const priceSymbols = (account: PaperAccount, strategy?: Pick<TradingStrategy, 'symbols'>) => [
  ...new Set([
    ...account.positions.map((p) => p.symbol),
    ...account.orders.filter((o) => o.status === 'open').map((o) => o.symbol),
    ...(strategy?.symbols ?? []).filter((s) => s.startsWith(`${account.market}:`)),
  ]),
]

export interface RoutineDeps {
  fetchQuotes: typeof fetchQuotes
  loadPriceData: typeof loadPriceData
  loadChipData: typeof loadChipData
  // Other data beyond prices (handbook 附錄 I templates and filters).
  loadExtraData?: typeof loadExtraData
}

const defaultDeps: RoutineDeps = { fetchQuotes, loadPriceData, loadChipData, loadExtraData }

const EXTRA_LABELS: Record<ExtraKind, string> = { trust: '投信買賣超', margin: '融資餘額', short: '融券＋借券賣出餘額', revenue: '月營收', eps: '季報 EPS' }

export interface AdviceInput {
  account: PaperAccount
  strategy: TradingStrategy
  policy: InvestmentPolicy
  regime: RegimeContext | null
  today: string
  onStep: (s: string) => void
  // The site-wide weekly decision day, for weekly cards without their own.
  weeklyDecisionDay?: number
  // Every paper account and the cash pool, for the trading capital
  // (handbook 10 §7).
  accounts?: PaperAccount[]
  funds?: PaperFunds
  // The Taiwan close due (closeDue): bars already cached up to it are not
  // downloaded again.
  due?: string
}

// Where the live check's history starts (before the 15-month warm-up):
// a year back, except the templates that need only their volatility window
// (low volatility, 250 days): from today, about 15 months in all, half the
// monthly downloads of a new symbol.
const VOL_ONLY: ReadonlySet<string> = new Set(['low_vol_rotation', 'risk_parity'])
export function historyFrom(strategy: Pick<TradingStrategy, 'template' | 'params'>, today: string): string {
  const volDays = resolveParams(strategy.template, strategy.params).volDays ?? Infinity
  return VOL_ONLY.has(strategy.template) && volDays <= 270 ? today : isoDaysAgo(today, 1)
}

// Today's suggestions for an account (handbook 10 §7), saved on it.
export async function adviseAccount({ account, strategy, policy, regime, today, onStep, weeklyDecisionDay, accounts, funds, due }: AdviceInput, deps: RoutineDeps = defaultDeps): Promise<PaperAccount> {
  const symbols = [...new Set([...strategy.symbols, ...account.positions.map((p) => p.symbol)])]
  const data = await deps.loadPriceData(symbols, historyFrom(strategy, today), today, (p) => onStep(`下載 ${formatSymbol(p.symbol)} ${p.done}/${p.total}`), due)
  const held = Object.fromEntries(account.positions.map((p) => [p.symbol, { shares: p.shares, openedAt: p.openedAt }]))
  // Chip rows FinMind could not bring up to date: the suggestion says so.
  const staleChips: Record<string, string> = {}
  const chips = STRATEGY_TEMPLATES[strategy.template].chipData
    ? await deps.loadChipData(
        symbols,
        isoDaysAgo(today, 1),
        (p) => onStep(`下載 ${formatSymbol(p.symbol)} 法人買賣超 ${p.done + 1}/${p.total}`),
        due,
        (s, last) => (staleChips[s] = last),
      )
    : undefined
  // Investment trust flows, margin and short balances, revenue, EPS.
  const needs = dataNeedsOf(strategy.template, strategy.params)
  const staleExtra: Record<string, string[]> = {}
  const extra =
    needs.length > 0 && deps.loadExtraData
      ? await deps.loadExtraData(symbols, isoDaysAgo(today, 1), needs, due ?? today, (p) => onStep(`下載 ${formatSymbol(p.symbol)} 其他資料 ${p.done + 1}/${p.total}`), (s, kind, last) =>
          (staleExtra[s] ??= []).push(`${EXTRA_LABELS[kind]}只到 ${last}`),
        )
      : undefined
  const statuses = symbolStatus(
    strategy.template,
    strategy.params,
    data,
    held,
    chips,
    { cadence: strategy.cadence, decisionDay: strategy.decisionDay ?? weeklyDecisionDay, today },
    extra,
  )
  const items = assistantItems({ strategy, account, statuses, data, policy, regime, accounts, funds }).map((i) => {
    const notes = [
      ...(staleChips[i.symbol] ? [`法人買賣超只到 ${staleChips[i.symbol]}：FinMind 暫時取不到新資料（額度用完或連線失敗）。籌碼訊號要最近每一天都有資料，所以這檔今天不判斷進出場；停損照常檢查。稍後再按一次就會補上`] : []),
      ...(staleExtra[i.symbol] ? [`${staleExtra[i.symbol].join('、')}：FinMind 暫時取不到新資料（額度用完或連線失敗），這次用已存的資料判斷；稍後再按一次就會補上`] : []),
    ]
    return notes.length > 0 ? { ...i, basis: [...i.basis, ...notes] } : i
  })
  // Kept in step with the card, so the pool leaves its stops out of the
  // ordinary open risk (handbook 10 §7「實驗部位」).
  const flagged = strategy.experiment ? { ...account, experiment: true } : account.experiment ? { ...account, experiment: undefined } : account
  return withSnapshot(flagged, items, new Date().toISOString())
}

// Accounts the daily routine gives suggestions: linked to a card in paper
// trading. Every account gets the latest closes.
export function routineAccounts(accounts: PaperAccount[], strategies: TradingStrategy[]): { account: PaperAccount; strategy: TradingStrategy }[] {
  return accounts.flatMap((account) => {
    const strategy = strategies.find((s) => s.id === account.strategyId && s.status === 'paper')
    return strategy ? [{ account, strategy }] : []
  })
}

// What the routine is doing, for the progress panel.
export interface SymbolProgress {
  symbol: string
  // current: already at the close due, not fetched again.
  status: 'pending' | 'fetching' | 'done' | 'current' | 'missing' | 'manual'
  price?: number
  date?: string
}

export interface AccountProgress {
  id: string
  name: string
  status: 'pending' | 'prices' | 'advising' | 'done' | 'failed'
  note?: string
}

export interface RoutineProgress {
  phase: 'prices' | 'advice' | 'finished'
  symbols: SymbolProgress[]
  accounts: AccountProgress[]
}

export interface RoutineInput {
  accounts: PaperAccount[]
  strategies: TradingStrategy[]
  policy: InvestmentPolicy
  regime: RegimeContext | null
  today: string
  onStep: (s: string) => void
  weeklyDecisionDay?: number
  // The Taiwan close due (closeDue). Symbols whose last close applied is
  // already this one are not fetched again (a second run after the close
  // only fetches what is behind, say a symbol added since); absent, all are.
  due?: string
  // Prices typed in by hand (US accounts), over what was fetched.
  manual?: Record<string, Quote>
  // The cash pools: buys and sizing draw on the market's pool.
  funds?: PaperFunds
  // The latest saved account, and where to save it: each step builds
  // on what the previous one saved.
  latest: (id: string) => PaperAccount
  save: (account: PaperAccount) => void
  onProgress?: (progress: RoutineProgress) => void
}

export interface RoutineResult {
  done: string[]
  failed: { name: string; error: unknown }[]
  // Symbols no source had a close for.
  missing: string[]
  // Symbols that got a close.
  fetched: number
  // Symbols already at the close due, not fetched again.
  current: string[]
  // Missed sessions replayed before the latest one, oldest first.
  caughtUp: string[]
  // The newest Taiwan close fetched (null: none), to tell whether the
  // day's close was out yet.
  latestClose: string | null
}

// One line for the summary when missed sessions were replayed.
export function caughtUpNote(result: Pick<RoutineResult, 'caughtUp'>): string | null {
  const d = result.caughtUp
  if (d.length === 0) return null
  const range = d.length === 1 ? d[0] : `${d[0]}～${d.at(-1)}`
  return `補跑了錯過的 ${d.length} 個交易日（${range}）：掛單與停損已依當天價格處理；建議只依最新收盤產生`
}

// The newest close among the Taiwan symbols fetched.
export function latestTwClose(fetched: Record<string, { date: string }>): string | null {
  const dates = Object.entries(fetched)
    .filter(([s]) => s.startsWith('TW:'))
    .map(([, q]) => q.date)
    .sort()
  return dates.at(-1) ?? null
}

// A run that got no close at all (offline just after waking, say) does
// not count, so the next check tries again.
export const routineCounts = (result: Pick<RoutineResult, 'fetched' | 'missing'>) => result.fetched > 0 || result.missing.length === 0

// The last close applied for each symbol, over every account.
export function lastCloses(accounts: PaperAccount[]): Record<string, string> {
  const out: Record<string, string> = {}
  const see = (s: string, d?: string) => {
    if (d && (!out[s] || d > out[s])) out[s] = d
  }
  for (const a of accounts) {
    for (const [s, q] of Object.entries(a.quotes ?? {})) see(s, q.date)
    for (const p of a.positions) see(p.symbol, p.lastPriceDate)
  }
  return out
}

// The last price applied for each symbol, over every account.
export function lastPrices(accounts: PaperAccount[]): Record<string, { price: number; date: string }> {
  const out: Record<string, { price: number; date: string }> = {}
  const see = (s: string, price: number, date?: string) => {
    if (date && (!out[s] || date > out[s].date)) out[s] = { price, date }
  }
  for (const a of accounts) {
    for (const [s, q] of Object.entries(a.quotes ?? {})) see(s, q.price, q.date)
    for (const p of a.positions) see(p.symbol, p.lastPrice, p.lastPriceDate)
  }
  return out
}

// The missed sessions before each symbol's latest close, as one quote map
// per date, oldest first: replayed through updatePrices so orders fill and
// stops trigger on the day they would have.
export function missedDays(quotes: Record<string, FetchedQuote>): { date: string; quotes: Record<string, Quote> }[] {
  const byDate = new Map<string, Record<string, Quote>>()
  for (const [s, q] of Object.entries(quotes))
    for (const h of q.history ?? []) {
      const day = byDate.get(h.date) ?? {}
      day[s] = h
      byDate.set(h.date, day)
    }
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, q]) => ({ date, quotes: q }))
}

// The day's paper work in one go: the latest closes for every account,
// whatever its card (fills open orders and triggers stops; each symbol
// fetched once), then suggestions for the accounts on paper cards. Orders
// stay with the trader.
export async function runPaperRoutine(input: RoutineInput, deps: RoutineDeps = defaultDeps): Promise<RoutineResult> {
  const result: RoutineResult = { done: [], failed: [], missing: [], fetched: 0, current: [], caughtUp: [], latestClose: null }
  const since = lastCloses(input.accounts.map((a) => input.latest(a.id)))
  // Shown as already current: symbols no account needed fetched.
  const shownCurrent = new Set<string>()
  const caughtUp = new Set<string>()
  const advised = routineAccounts(input.accounts, input.strategies)
  const fetched: Record<string, FetchedQuote> = {}
  const tried = new Set<string>()
  const strategyOf = (account: PaperAccount) => input.strategies.find((s) => s.id === account.strategyId)
  // Every symbol up front, so the panel shows the whole list from the start.
  const progress: RoutineProgress = {
    phase: 'prices',
    symbols: [...new Set(input.accounts.flatMap((a) => priceSymbols(input.latest(a.id), strategyOf(a))))].map((symbol) => ({ symbol, status: 'pending' })),
    accounts: input.accounts.map((a) => ({ id: a.id, name: a.name, status: 'pending' })),
  }
  const report = () => input.onProgress?.({ phase: progress.phase, symbols: progress.symbols.map((x) => ({ ...x })), accounts: progress.accounts.map((x) => ({ ...x })) })
  const setSymbol = (symbol: string, patch: Omit<SymbolProgress, 'symbol'>) => {
    const i = progress.symbols.findIndex((x) => x.symbol === symbol)
    if (i >= 0) progress.symbols[i] = { symbol, ...patch }
    else progress.symbols.push({ symbol, ...patch })
    report()
  }
  const setAccount = (id: string, patch: Partial<AccountProgress>) => {
    progress.accounts = progress.accounts.map((a) => (a.id === id ? { ...a, ...patch } : a))
    report()
  }
  report()
  for (const account of input.accounts) {
    const strategy = strategyOf(account)
    const step = (s: string) => input.onStep(`${account.name}：${s}`)
    setAccount(account.id, { status: 'prices' })
    try {
      const symbols = priceSymbols(input.latest(account.id), strategy)
      // Already at the close due in this account: not fetched or applied
      // again (a run after one that got the close only does what is behind).
      const own = lastPrices([input.latest(account.id)])
      const isCurrent = (s: string) => !!input.due && s.startsWith('TW:') && (own[s]?.date ?? '') >= input.due
      for (const s of symbols.filter((x) => isCurrent(x) && !tried.has(x) && !shownCurrent.has(x))) {
        shownCurrent.add(s)
        setSymbol(s, { status: 'current', price: own[s].price, date: own[s].date })
      }
      const need = symbols.filter((s) => !isCurrent(s) && !tried.has(s))
      Object.assign(
        fetched,
        await deps.fetchQuotes(
          need,
          input.today,
          step,
          (s) => result.missing.push(s),
          (s, q) => setSymbol(s, q === undefined ? { status: 'fetching' } : q ? { status: 'done', price: q.price, date: q.date } : { status: 'missing' }),
          since,
        ),
      )
      for (const s of need) tried.add(s)
      const mine = Object.fromEntries(symbols.filter((s) => !isCurrent(s) && fetched[s]).map((s) => [s, fetched[s]]))
      // Missed sessions first, one day at a time, each on that day's pool cash.
      for (const day of missedDays(mine)) {
        const all = input.accounts.map((a) => input.latest(a.id))
        input.save(updatePrices(input.latest(account.id), day.quotes, poolOf(all, account.market, input.funds).cash))
        caughtUp.add(day.date)
      }
      const quotes: Record<string, Quote> = Object.fromEntries(Object.entries(mine).map(([s, { history: _, ...q }]) => [s, q]))
      for (const s of symbols) {
        const typed = input.manual?.[s]
        if (!typed) continue
        quotes[s] = typed
        setSymbol(s, { status: 'manual', price: typed.price, date: typed.date })
      }
      const all = input.accounts.map((a) => input.latest(a.id))
      input.save(updatePrices(input.latest(account.id), quotes, poolOf(all, account.market, input.funds).cash))
      if (strategy && advised.some((x) => x.account.id === account.id) && STRATEGY_TEMPLATES[strategy.template].backtestable) {
        progress.phase = 'advice'
        setAccount(account.id, { status: 'advising' })
        input.save(await adviseAccount({ account: input.latest(account.id), strategy, policy: input.policy, regime: input.regime, today: input.today, onStep: step, weeklyDecisionDay: input.weeklyDecisionDay, accounts: input.accounts.map((a) => input.latest(a.id)), funds: input.funds, due: input.due }, deps))
        progress.phase = 'prices'
      }
      result.done.push(account.name)
      setAccount(account.id, { status: 'done' })
    } catch (error) {
      result.failed.push({ name: account.name, error })
      // Symbols this account left half done.
      for (const x of progress.symbols) if (x.status === 'fetching') setSymbol(x.symbol, { status: 'missing' })
      setAccount(account.id, { status: 'failed', note: error instanceof Error ? error.message : String(error) })
    }
  }
  result.fetched = Object.keys(fetched).length
  result.caughtUp = [...caughtUp].sort()
  result.current = [...shownCurrent].filter((s) => !fetched[s])
  result.latestClose = latestTwClose({ ...Object.fromEntries(result.current.map((s) => [s, { date: since[s] }])), ...fetched })
  progress.phase = 'finished'
  report()
  return result
}
