import { describe, expect, it } from 'vitest'
import type { Bar } from '../market/priceHistory'
import type { PaperAccount, TradingStrategy } from '../storage/schema'
import { createDefaultInvestmentPolicy } from '../storage/schema'
import { caughtUpNote, historyFrom, lastCloses, latestTwClose, missedDays, routineCounts, priceSymbols, routineAccounts, runPaperRoutine, type RoutineDeps, type RoutineProgress } from './routine'

const bars: Bar[] = Array.from({ length: 60 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 7, 1 + i))
  const close = i < 59 ? 100 : 110
  return { date: d.toISOString().slice(0, 10), open: close, high: close + 1, low: close - 1, close, volume: 1000 }
})
const last = bars.at(-1)!

const card = (id: string, status: TradingStrategy['status']): TradingStrategy =>
  ({ id, name: id, template: 'donchian', params: { entryDays: 20, exitDays: 10, atrStop: 2 }, symbols: ['TW:1111'], edge: '', entryRules: '', exitRules: '', riskPerTradePercent: 1, status, notes: '', createdAt: '', updatedAt: '' }) as TradingStrategy

const account = (id: string, strategyId: string): PaperAccount => ({
  id,
  name: id,
  market: 'TW',
  initialCash: 1_000_000,
  cash: 900_000,
  strategyId,
  positions: [{ symbol: 'TW:2222', name: '', shares: 100, avgCost: 1000, lastPrice: 1000, lastPriceDate: '2026-08-01', stopLoss: 950, openedAt: '2026-08-01' }],
  orders: [],
  equityHistory: [],
  signalLog: [],
  createdAt: '',
})

describe('runPaperRoutine', () => {
  it('updates prices for every account, and suggests for accounts on paper cards only', async () => {
    const strategies = [card('p', 'paper'), card('d', 'dev')]
    const store: Record<string, PaperAccount> = { a: account('a', 'p'), b: account('b', 'd') }
    expect(routineAccounts(Object.values(store), strategies).map((x) => x.account.id)).toEqual(['a'])
    const deps: RoutineDeps = {
      fetchQuotes: async (symbols) => Object.fromEntries(symbols.map((s) => [s, { price: 1010, date: last.date }])),
      loadPriceData: async (symbols) => Object.fromEntries(symbols.map((s) => [s, bars])),
      loadChipData: async () => ({}),
    }
    const res = await runPaperRoutine(
      { accounts: Object.values(store), strategies, policy: createDefaultInvestmentPolicy(), regime: null, today: last.date, onStep: () => {}, latest: (id) => store[id], save: (a) => (store[a.id] = a) },
      deps,
    )
    expect(res).toEqual({ done: ['a', 'b'], failed: [], missing: [], fetched: 2, current: [], caughtUp: [], latestClose: last.date })
    expect(store.a.positions[0].lastPrice).toBe(1010)
    expect(store.b.positions[0].lastPrice).toBe(1010)
    expect(store.b.quotes?.['TW:1111'].price).toBe(1010)
    expect(store.a.assistant?.items.find((i) => i.symbol === 'TW:1111')?.kind).toBe('enter')
    expect(store.b.assistant).toBeUndefined()
  })

  it('run again after the close, fetches only what is behind', async () => {
    const strategies = [card('p', 'paper')]
    const store: Record<string, PaperAccount> = { a: account('a', 'p') }
    const asked: string[][] = []
    const upTos: (string | undefined)[] = []
    const deps: RoutineDeps = {
      fetchQuotes: async (symbols) => {
        asked.push(symbols)
        return Object.fromEntries(symbols.map((s) => [s, { price: 1010, date: last.date }]))
      },
      loadPriceData: async (symbols, _s, _e, _p, upTo) => {
        upTos.push(upTo)
        return Object.fromEntries(symbols.map((s) => [s, bars]))
      },
      loadChipData: async () => ({}),
    }
    const run = () =>
      runPaperRoutine(
        { accounts: Object.values(store), strategies, policy: createDefaultInvestmentPolicy(), regime: null, today: last.date, due: last.date, onStep: () => {}, latest: (id) => store[id], save: (a) => (store[a.id] = a) },
        deps,
      )
    await run()
    expect(asked[0].sort()).toEqual(['TW:1111', 'TW:2222'])
    // A symbol added to the card after the close.
    strategies[0] = { ...strategies[0], symbols: ['TW:1111', 'TW:3333'] }
    const res = await run()
    expect(asked[1]).toEqual(['TW:3333'])
    expect(res.current.sort()).toEqual(['TW:1111', 'TW:2222'])
    expect(res.fetched).toBe(1)
    expect(res.latestClose).toBe(last.date)
    // The suggestions reuse bars already cached up to the close due.
    expect(upTos).toEqual([last.date, last.date])
    // Nothing behind: nothing fetched, and the run still counts.
    const again = await run()
    expect(asked[2]).toEqual([])
    expect(routineCounts(again)).toBe(true)
  })

  it('keeps going when one account fails', async () => {
    const strategies = [card('p', 'paper')]
    const store: Record<string, PaperAccount> = { a: account('a', 'p'), b: account('b', 'p') }
    let calls = 0
    const deps: RoutineDeps = {
      fetchQuotes: async () => {
        if (calls++ === 0) throw new Error('down')
        return {}
      },
      loadPriceData: async (symbols) => Object.fromEntries(symbols.map((s) => [s, bars])),
      loadChipData: async () => ({}),
    }
    const res = await runPaperRoutine(
      { accounts: Object.values(store), strategies, policy: createDefaultInvestmentPolicy(), regime: null, today: last.date, onStep: () => {}, latest: (id) => store[id], save: (a) => (store[a.id] = a) },
      deps,
    )
    expect(res.done).toEqual(['b'])
    expect(res.failed.map((f) => f.name)).toEqual(['a'])
  })
})

describe('routine progress', () => {
  it('lists every symbol up front, then reports each one and each account', async () => {
    const strategies = [card('p', 'paper'), card('d', 'dev')]
    const store: Record<string, PaperAccount> = { a: account('a', 'p'), b: account('b', 'd') }
    const deps: RoutineDeps = {
      fetchQuotes: async (symbols, _today, _step, onMiss = () => {}, onQuote = () => {}) => {
        const out: Record<string, { price: number; date: string }> = {}
        for (const s of symbols) {
          onQuote(s, undefined)
          if (s === 'TW:2222') {
            out[s] = { price: 1010, date: last.date }
            onQuote(s, out[s])
          } else {
            onMiss(s)
            onQuote(s, null)
          }
        }
        return out
      },
      loadPriceData: async (symbols) => Object.fromEntries(symbols.map((s) => [s, bars])),
      loadChipData: async () => ({}),
    }
    const seen: RoutineProgress[] = []
    await runPaperRoutine(
      { accounts: Object.values(store), strategies, policy: createDefaultInvestmentPolicy(), regime: null, today: last.date, onStep: () => {}, latest: (id) => store[id], save: (a) => (store[a.id] = a), onProgress: (p) => seen.push(p) },
      deps,
    )
    expect(seen[0].symbols.map((x) => `${x.symbol}:${x.status}`)).toEqual(['TW:2222:pending', 'TW:1111:pending'])
    expect(seen[0].accounts.map((x) => x.status)).toEqual(['pending', 'pending'])
    expect(seen.some((p) => p.symbols.some((x) => x.status === 'fetching'))).toBe(true)
    expect(seen.some((p) => p.accounts[0].status === 'advising')).toBe(true)
    const end = seen.at(-1)!
    expect(end.phase).toBe('finished')
    expect(end.symbols).toEqual([
      { symbol: 'TW:2222', status: 'done', price: 1010, date: last.date },
      { symbol: 'TW:1111', status: 'missing' },
    ])
    expect(end.accounts.map((x) => x.status)).toEqual(['done', 'done'])
  })
})

describe('price symbols', () => {
  it('adds the card symbols in the account market', () => {
    const a = { id: 'a', name: '', market: 'TW' as const, initialCash: 1, cash: 1, positions: [], orders: [], equityHistory: [], signalLog: [], createdAt: '' }
    expect(priceSymbols(a, { symbols: ['TW:2330', 'US:SPY'] })).toEqual(['TW:2330'])
  })
})

describe('catching up missed sessions', () => {
  const q = (date: string, open: number, low = open - 5, close = open) => ({ price: close, date, open, high: open + 5, low })

  it('replays each missed day so stops and open orders fill on the right day', async () => {
    // Held since 08-01 with a stop at 950; a market buy for the next open placed on 08-01.
    const start = account('a', 'none')
    start.quotes = { 'TW:2222': { price: 1000, date: '2026-08-01' } }
    start.orders = [{ id: 'o1', createdAt: '2026-08-01T10:00:00.000Z', symbol: 'TW:3333', name: '', side: 'buy', type: 'market', fillAt: 'open', shares: 10, status: 'open', reason: '' }]
    const store: Record<string, PaperAccount> = { a: start }
    let since: Record<string, string> = {}
    const deps: RoutineDeps = {
      fetchQuotes: async (_symbols, _today, _step, _miss, _onQuote, after = {}) => {
        since = after
        return {
          // 08-04 dips to 940: the stop fills that day, not on the latest one.
          'TW:2222': { ...q('2026-08-06', 1020), history: [q('2026-08-04', 990, 940, 945), q('2026-08-05', 1000)] },
          // The 08-01 order fills at the 08-04 open (300), not the 08-06 one (330).
          'TW:3333': { ...q('2026-08-06', 330), history: [q('2026-08-04', 300), q('2026-08-05', 310)] },
        }
      },
      loadPriceData: async () => ({}),
      loadChipData: async () => ({}),
    }
    const res = await runPaperRoutine(
      { accounts: [start], strategies: [], policy: createDefaultInvestmentPolicy(), regime: null, today: '2026-08-06', onStep: () => {}, latest: (id) => store[id], save: (a) => (store[a.id] = a) },
      deps,
    )
    expect(since['TW:2222']).toBe('2026-08-01')
    expect(res.caughtUp).toEqual(['2026-08-04', '2026-08-05'])
    const a = store.a
    const stop = a.orders.find((o) => o.type === 'stop')!
    expect(stop.filledAt).toBe('2026-08-04')
    expect(stop.fillPrice).toBe(950)
    expect(a.orders.find((o) => o.id === 'o1')!).toMatchObject({ status: 'filled', filledAt: '2026-08-04', fillPrice: 300 })
    expect(a.positions.find((p) => p.symbol === 'TW:3333')!.lastPrice).toBe(330)
    expect(a.equityHistory.map((p) => p.date)).toEqual(['2026-08-04', '2026-08-05', '2026-08-06'])
  })

  it('finds the last close per symbol and groups missed bars by day', () => {
    const a = { ...account('a', 'p'), quotes: { 'TW:2222': { price: 1, date: '2026-08-03' }, 'TW:9999': { price: 1, date: '2026-07-30' } } }
    expect(lastCloses([a, account('b', 'p')])).toEqual({ 'TW:2222': '2026-08-03', 'TW:9999': '2026-07-30' })
    const days = missedDays({ 'TW:1': { ...q('2026-08-06', 1), history: [q('2026-08-05', 1), q('2026-08-04', 1)] }, 'TW:2': { ...q('2026-08-06', 2), history: [q('2026-08-05', 2)] }, 'TW:3': q('2026-08-06', 3) })
    expect(days.map((d) => [d.date, Object.keys(d.quotes)])).toEqual([
      ['2026-08-04', ['TW:1']],
      ['2026-08-05', ['TW:1', 'TW:2']],
    ])
  })
})

describe('routine summary', () => {
  it('counts a run only when a close came in', () => {
    expect(routineCounts({ fetched: 0, missing: ['TW:2330'] })).toBe(false)
    expect(routineCounts({ fetched: 1, missing: ['TW:2330'] })).toBe(true)
    expect(routineCounts({ fetched: 0, missing: [] })).toBe(true)
  })

  it('names the replayed days', () => {
    expect(caughtUpNote({ caughtUp: [] })).toBeNull()
    expect(caughtUpNote({ caughtUp: ['2026-08-04', '2026-08-05'] })).toContain('2 個交易日（2026-08-04～2026-08-05）')
  })
})

describe('latestTwClose', () => {
  it('is the newest Taiwan close, ignoring other markets', () => {
    expect(latestTwClose({ 'TW:2330': { date: '2026-12-03' }, 'TW:2454': { date: '2026-12-04' }, 'US:AAPL': { date: '2026-12-05' } })).toBe('2026-12-04')
    expect(latestTwClose({ 'US:AAPL': { date: '2026-12-03' } })).toBeNull()
    expect(latestTwClose({})).toBeNull()
  })
})

describe('historyFrom', () => {
  it('reads only the volatility window for low volatility, a year for the rest', () => {
    const card = (template: TradingStrategy['template'], params: Record<string, number>) => ({ template, params }) as Pick<TradingStrategy, 'template' | 'params'>
    expect(historyFrom(card('low_vol_rotation', { volDays: 250, topK: 10 }), '2026-12-08')).toBe('2026-12-08')
    expect(historyFrom(card('ma_cross', { fast: 20, slow: 120, atrStop: 3 }), '2026-12-08')).toBe('2025-12-08')
  })
})
