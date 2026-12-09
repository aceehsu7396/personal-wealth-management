// The forward observation of handbook 附錄 K (registered in commit
// 80e59cc): S2, S13 and S14 of 附錄 I run on, as registered, through the
// latest data, and only the observation period counts.
//
//   NODE_OPTIONS=--max-old-space-size=6144 npx tsx scripts/forward-observation.mts [--date YYYY-MM-DD]
//
// It extends the validation data (.cache/fundamental) with what came
// since: the quarterly lists from 證交所 and FinMind's prices, dividends,
// revenue and statements of the names listed in the last year, kept in
// .cache/forward. Writes .cache/forward/forward-report.md; the monthly
// line goes into 附錄 K §6 (description only until the end, §3).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { marketCosts, runBacktest, type BacktestInput, type BacktestResult, type ExtraSeries } from '../src/lib/backtest/engine.ts'
import { finmindBars } from '../src/lib/backtest/finmindPrices.ts'
import { epsFrom, revenueFrom } from '../src/lib/backtest/extraData.ts'
import { defaultParams } from '../src/lib/backtest/templates.ts'
import { outOfSampleVerdict } from '../src/lib/backtest/passRule.ts'
import { daysBefore, rebalanceDates } from '../src/lib/fundamental/calendar.ts'
import { prepareSeries, type RawStock, type Series } from '../src/lib/fundamental/data.ts'
import { wholeList, type Context } from '../src/lib/fundamental/hypothesis1.ts'
import { simulate } from '../src/lib/fundamental/portfolio.ts'
import { statsBetween, statsOf } from '../src/lib/fundamental/evaluate.ts'
import { rankByTradeValue, type MarketDay } from '../src/lib/fundamental/universe.ts'
import { BACKTEST_END, BACKTEST_START, CACHE_DIR, CAPITAL, LIST_SIZE, SLOTS } from '../src/lib/validation/spec.ts'
import { LIST_DAYS } from '../src/lib/fundamental/spec.ts'
import { createDefaultInvestmentPolicy } from '../src/lib/storage/schema.ts'
import type { Bar } from '../src/lib/market/priceHistory.ts'
import { marketDay } from './lib/marketDay.mts'

// 附錄 K §2.
const FORWARD_START = '2026-12-10'
const FORWARD_END = '2027-12-09'
const OUT_DIR = '.cache/forward'

const started = Date.now()
const log = (msg: string) => console.log(`[forward] ${((Date.now() - started) / 1000).toFixed(0)}s ${msg}`)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const read = <T,>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null)
const write = (path: string, data: unknown) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(data))
}
const pct = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(1)}%`)
const arg = process.argv.indexOf('--date')
const today = arg > 0 ? process.argv[arg + 1] : new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
const asOf = today < FORWARD_END ? today : FORWARD_END

// FinMind: the validation rows, plus what came after them (kept merged).
const TOKEN =
  process.env.FINMIND_TOKEN || (existsSync('.env.local') ? (readFileSync('.env.local', 'utf8').match(/^FINMIND_TOKEN=(.+)$/m)?.[1].trim() ?? '') : '')
const headers: Record<string, string> = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}
let calls = 0
async function rowsOf<T extends { date: string }>(dataset: string, id: string, update: boolean): Promise<T[]> {
  const keptPath = `${OUT_DIR}/finmind/${dataset}/${id}.json`
  const kept = read<{ upTo: string; rows: T[] }>(keptPath)
  const base = kept?.rows ?? read<T[]>(`${CACHE_DIR}/finmind/${dataset}/${id}.json`) ?? []
  if (!update || (kept && kept.upTo >= asOf)) return base
  const last = base.map((r) => r.date).sort().at(-1) ?? '2013-01-01'
  const params = new URLSearchParams({ dataset, data_id: id, start_date: last, end_date: asOf })
  for (;;) {
    const res = await fetch(`https://api.finmindtrade.com/api/v4/data?${params}`, { headers }).catch(() => null)
    if (!res || res.status === 402 || res.status === 429) {
      log(`FinMind 額度用完或連線失敗（已抓 ${calls} 次），10 分鐘後重試`)
      await sleep(600_000)
      continue
    }
    const json = (await res.json()) as { status: number; msg?: string; data?: T[] }
    if (!res.ok || json.status !== 200) throw new Error(`FinMind ${dataset} ${id}：${res.status} ${json.msg ?? ''}`)
    calls++
    // Statements repeat the date for every item: replace the rows of the
    // dates fetched again, keep the rest.
    const fresh = json.data ?? []
    const refetched = new Set(fresh.map((r) => r.date))
    const rows = [...base.filter((r) => !refetched.has(r.date)), ...fresh].sort((a, b) => a.date.localeCompare(b.date))
    write(keptPath, { upTo: asOf, rows })
    return rows
  }
}

// 1. The trading calendar (0050's days) and the lists, extended.
const listsFile = read<{ calendar: string[]; rebalances: string[]; lists: Record<string, string[]> }>(`${CACHE_DIR}/lists.json`)
if (!listsFile) throw new Error('沒有附錄 I 的名單：先執行 scripts/fundamental-data.mts --validation')
type PriceRow = Parameters<typeof finmindBars>[0][number] & { date: string; Trading_Volume?: number }
type DividendRow = Parameters<typeof finmindBars>[1][number] & { date: string }
const etfPrices = await rowsOf<PriceRow>('TaiwanStockPrice', '0050', true)
const etfDividends = await rowsOf<DividendRow>('TaiwanStockDividend', '0050', true)
const fullCalendar = etfPrices.map((p) => p.date).sort()
const calendar = fullCalendar.filter((d) => d >= BACKTEST_START && d <= asOf)
const newRebalances = rebalanceDates(fullCalendar, '2026-12-01', asOf)
const lists: Record<string, string[]> = { ...listsFile.lists }
for (const r of newRebalances) {
  const days: MarketDay[] = []
  for (const d of daysBefore(fullCalendar, r, LIST_DAYS)) {
    const day = await marketDay(d, `${CACHE_DIR}/twse`, log)
    if (day) days.push(day)
  }
  lists[r] = rankByTradeValue(days).slice(0, LIST_SIZE * 2)
  log(`新名單 ${r}：${days.length} 天，前三 ${lists[r].slice(0, 3).join('、')}`)
}
const rebalances = [...listsFile.rebalances, ...newRebalances]
log(`資料到 ${asOf}；換股日 ${rebalances.length} 個（新增 ${newRebalances.length} 個）`)

// 2. Data: every name ever listed (validation rows); names listed in the
// last year are brought up to date.
const recent = new Set(rebalances.filter((r) => r >= '2025-12-01').flatMap((r) => lists[r].slice(0, LIST_SIZE)))
const codes = [...new Set(rebalances.flatMap((r) => lists[r].slice(0, LIST_SIZE)))]
const sym = (c: string) => `TW:${c}`
const bars: Record<string, Bar[]> = {}
const extra: Record<string, ExtraSeries> = {}
const series = new Map<string, Series>()
for (const [i, code] of codes.entries()) {
  const update = recent.has(code) && asOf > BACKTEST_END
  const prices = await rowsOf<PriceRow>('TaiwanStockPrice', code, update)
  const dividends = await rowsOf<DividendRow>('TaiwanStockDividend', code, update)
  if (prices.length === 0) continue
  const revenue = await rowsOf<{ date: string; revenue: number; revenue_month: number; revenue_year: number }>('TaiwanStockMonthRevenue', code, update)
  const statements = await rowsOf<{ date: string; type: string; value: number }>('TaiwanStockFinancialStatements', code, update)
  const raw: RawStock = { code, industry: '', prices: prices as never, dividends: dividends as never, per: [], income: [], balance: [], cashflow: [], revenue: [] }
  series.set(code, prepareSeries(raw))
  bars[sym(code)] = finmindBars(prices.filter((p) => p.open > 0 && p.close > 0 && p.max > 0 && p.min > 0 && p.date <= asOf), dividends)
  extra[sym(code)] = { revenue: revenueFrom(revenue), eps: epsFrom(statements) }
  if ((i + 1) % 100 === 0) log(`資料 ${i + 1}/${codes.length}（本次 FinMind ${calls} 次）`)
}
const etf0050 = finmindBars(etfPrices.filter((p) => p.open > 0 && p.close > 0 && p.date <= asOf), etfDividends)

// 3. The runs, as registered in 附錄 I.
const rankAt = (date: string) => {
  let r = ''
  for (const d of rebalances) if (d <= date) r = d
  return new Map((lists[r] ?? []).slice(0, LIST_SIZE).map((c, i) => [sym(c), i]))
}
const rankCache = new Map<string, Map<string, number>>()
const ranked = (date: string) => {
  let r = ''
  for (const d of rebalances) if (d <= date) r = d
  if (!rankCache.has(r)) rankCache.set(r, rankAt(date))
  return rankCache.get(r)!
}
const base = (end: string): Omit<BacktestInput, 'template' | 'params' | 'data'> => ({
  start: BACKTEST_START,
  end,
  initialCapital: CAPITAL,
  costs: marketCosts(1, 0),
  sizing: { mode: 'equal', riskPercent: 1 },
})
const P = (t: BacktestInput['template'], over: Record<string, number>) => ({ ...defaultParams(t), ...over })
const u150 = (template: BacktestInput['template'], params: Record<string, number>, end: string): BacktestInput => ({
  ...base(end),
  template,
  params,
  data: Object.fromEntries(Object.entries(bars).map(([s, b]) => [s, b.filter((x) => x.date <= end)])),
  extra,
  slots: SLOTS,
  priority: (s, d) => ranked(d).get(s) ?? 9999,
  eligible: (s, d) => ranked(d).has(s),
})
const K = [
  { id: 'K1', from: 'S2', label: 'ETF 趨勢濾網（0050 站上 200 日線）', input: (end: string): BacktestInput => ({ ...base(end), template: 'ma_cross', params: P('ma_cross', { fast: 1, slow: 200, atrStop: 0 }), data: { 'TW:0050': etf0050.filter((x) => x.date <= end) } }), bench: '0050' },
  { id: 'K2', from: 'S13', label: '月營收驚喜（10 個百分點）', input: (end: string) => u150('revenue_drift', P('revenue_drift', { surprisePct: 10, atrStop: 0 }), end), bench: 'B' },
  { id: 'K3', from: 'S14', label: '盈餘驚喜（1 個標準差）', input: (end: string) => u150('earnings_drift', P('earnings_drift', { sueMin: 1, atrStop: 0 }), end), bench: 'B' },
] as const
const hold0050 = runBacktest({ ...base(asOf), template: 'buy_hold', params: {}, data: { 'TW:0050': etf0050 } })
const ctx: Context = { series, lists, rebalances, policy: createDefaultInvestmentPolicy(), cache: new Map() }
const runB = simulate(calendar, series, CAPITAL, wholeList(ctx))

// Consistency: run to 附錄 I's end, the extended data gives 附錄 I's own
// numbers (closed trades and annual return, from its saved report); and
// the full run trades the same before that end (no row changed).
const fillsTo = (r: BacktestResult, end: string) =>
  [...r.trades.filter((x) => x.entryDate <= end).map((x) => `B ${x.symbol} ${x.entryDate}`), ...r.trades.filter((x) => x.exitDate <= end && x.exitReason !== 'end').map((x) => `S ${x.symbol} ${x.exitDate}`)].sort()
const registered = read<{ outcomes: { id: string; trades: number; full: { cagr: number } }[] }>(`${CACHE_DIR}/validation-report.json`)
const lines: string[] = [`# 前瞻觀察（附錄 K）`, '', `資料到 ${asOf}；觀察期 ${FORWARD_START}～${FORWARD_END}；本次 FinMind ${calls} 次。`, '']
const checks: string[] = []
const rows: string[] = []
for (const k of K) {
  const result = runBacktest(k.input(asOf))
  const original = runBacktest(k.input(BACKTEST_END))
  const before = calendar.filter((d) => d < BACKTEST_END).at(-1)!
  const a = fillsTo(result, before)
  const b = fillsTo(original, before)
  const same = a.length === b.length && a.every((x, i) => x === b[i])
  const was = registered?.outcomes.find((o) => o.id === k.from)
  const closed = original.trades.filter((x) => x.exitReason !== 'end').length
  const cagr = statsOf(original).full.cagr
  const asRegistered = !!was && was.trades === closed && Math.abs(was.full.cagr - cagr) < 1e-9
  checks.push(`| 和附錄 I 一致 ${k.id} | ${same && asRegistered ? '✓' : '✗'} | 跑到 ${BACKTEST_END}：平倉 ${closed} 筆、年化 ${pct(cagr)}，附錄 I ${was ? `${was.trades} 筆、${pct(was.full.cagr)}` : '找不到報告'}；延長後 ${BACKTEST_END} 以前的 ${a.length} 筆成交${same ? '相同' : '不同'} |`)
  const bench = k.bench === 'B' ? runB : hold0050
  const s = statsBetween(result, FORWARD_START, asOf)
  const b2 = statsBetween(bench, FORWARD_START, asOf)
  const v = s && b2 ? outOfSampleVerdict(s, b2) : null
  const held = result.trades.filter((x) => x.exitReason === 'end').map((x) => x.symbol.slice(3))
  rows.push(
    `| ${k.id}（${k.from}）${k.label} | ${pct(s?.totalReturn)} | ${pct(s?.maxDrawdown)} | ${s?.sharpe?.toFixed(2) ?? '—'} | ${k.bench === 'B' ? '名單全買' : '持有 0050'} ${pct(b2?.totalReturn)}／${pct(b2?.maxDrawdown)} | ${held.length ? held.join('、') : '空手'} | ${v ? (v.passed ? '目前勝出' : '目前未勝出') : '觀察期尚無資料'} |`,
  )
}
lines.push('## 一致性檢查', '| 檢查 | 結果 | 說明 |', '|---|---|---|', ...checks, '')
lines.push(
  '## 觀察期至今（只描述，不判定；附錄 K §3）',
  '| 策略 | 報酬 | 最大回撤 | 夏普 | 比較對象報酬／回撤 | 目前持有 | 和比較對象相比 |',
  '|---|---|---|---|---|---|---|',
  ...rows,
  '',
  `觀察期結束（${FORWARD_END}）後才依附錄 K §4 判定一次。`,
)
write(`${OUT_DIR}/forward-report.json`, { asOf, calls })
writeFileSync(`${OUT_DIR}/forward-report.md`, lines.join('\n'))
log(`完成：${OUT_DIR}/forward-report.md`)
