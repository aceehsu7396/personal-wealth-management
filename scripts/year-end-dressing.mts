// Handbook 附錄 P (registered in commit 9c6141d): the year-end window
// dressing of 附錄 O §7.3, observed forward. At December's last session,
// the top-150 list in five groups by investment-trust net buying over 20
// sessions ÷ shares issued (附錄 O's O2); at January's last session, each
// group's excess return, and the year-end spread (highest group minus
// lowest).
//
//   npx tsx scripts/year-end-dressing.mts --year 2026 [--date YYYY-MM-DD]
//
// The validation rows (.cache/fundamental) plus what came since, fetched
// from FinMind into .cache/forward the way scripts/forward-observation.mts
// does (the two share that cache). From 2026 on it writes
// scripts/data/year-end-dressing/<year>.json: the groups once December is
// over, January's returns once January is over. An earlier year (2025,
// 附錄 P §4) is only printed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { daysBefore, rebalanceDates } from '../src/lib/fundamental/calendar.ts'
import { barOnOrBefore, prepareSeries, type RawStock, type Series } from '../src/lib/fundamental/data.ts'
import { LIST_DAYS } from '../src/lib/fundamental/spec.ts'
import { rankByTradeValue, type MarketDay } from '../src/lib/fundamental/universe.ts'
import { BACKTEST_END, CACHE_DIR, LIST_SIZE } from '../src/lib/validation/spec.ts'
import { quintiles, rowOnOrBefore } from '../src/lib/validation/shortMargin.ts'
import { marketDay } from './lib/marketDay.mts'

const FIRST_YEAR = 2026
const WINDOW = 20
const HAND_CODE = '2330'
const OUT_DIR = '.cache/forward'
const RECORD_DIR = 'scripts/data/year-end-dressing'
const started = Date.now()
const log = (msg: string) => console.log(`[year-end] ${((Date.now() - started) / 1000).toFixed(0)}s ${msg}`)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const read = <T,>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null)
const write = (path: string, data: unknown) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(data, null, 1)}\n`)
}
const argOf = (name: string) => {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : undefined
}
const year = Number(argOf('--year') ?? FIRST_YEAR)
const asOf = argOf('--date') ?? new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
if (!(year >= 2014)) throw new Error('--year 要是 2014 以後的年份')
if (asOf < `${year + 1}-01-01`) throw new Error(`${year} 年 12 月還沒結束（今天 ${asOf}），還不能分組`)
// Rows past the validation data are fetched only when the year needs them.
const needsNew = `${year + 1}-01-31` > BACKTEST_END

// FinMind: the validation rows, plus what came after them (kept merged),
// as in scripts/forward-observation.mts.
const TOKEN =
  process.env.FINMIND_TOKEN || (existsSync('.env.local') ? (readFileSync('.env.local', 'utf8').match(/^FINMIND_TOKEN=(.+)$/m)?.[1].trim() ?? '') : '')
const headers: Record<string, string> = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}
let calls = 0
async function rowsOf<T extends { date: string }>(dataset: string, id: string): Promise<T[]> {
  const keptPath = `${OUT_DIR}/finmind/${dataset}/${id}.json`
  const kept = read<{ upTo: string; rows: T[] }>(keptPath)
  const base = kept?.rows ?? read<T[]>(`${CACHE_DIR}/finmind/${dataset}/${id}.json`) ?? []
  if (!needsNew || (kept && kept.upTo >= asOf)) return base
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
    const fresh = json.data ?? []
    const refetched = new Set(fresh.map((r) => r.date))
    const rows = [...base.filter((r) => !refetched.has(r.date)), ...fresh].sort((a, b) => a.date.localeCompare(b.date))
    write(keptPath, { upTo: asOf, rows })
    return rows
  }
}

type PriceRow = { date: string; close: number }
type HoldingRow = { date: string; NumberOfSharesIssued: number }
type FlowRow = { date: string; name: string; buy: number; sell: number }

// --- Calendar, list -------------------------------------------------------
const listsFile = read<{ calendar: string[]; rebalances: string[]; lists: Record<string, string[]> }>(`${CACHE_DIR}/lists.json`)
if (!listsFile) throw new Error('沒有附錄 I 的名單：先執行 scripts/fundamental-data.mts --validation')
const calendar = (await rowsOf<PriceRow>('TaiwanStockPrice', '0050')).map((p) => p.date).sort()
const session = new Map(calendar.map((d, i) => [d, i]))
const decEnd = calendar.filter((d) => d.startsWith(`${year}-12-`)).at(-1)
if (!decEnd) throw new Error(`沒有 ${year} 年 12 月的交易日資料`)
const januaryOver = asOf >= `${year + 1}-02-01`
const janEnd = januaryOver ? calendar.filter((d) => d.startsWith(`${year + 1}-01-`)).at(-1) : undefined
if (januaryOver && !janEnd) throw new Error(`沒有 ${year + 1} 年 1 月的交易日資料`)
const lists: Record<string, string[]> = { ...listsFile.lists }
const rebalances = [...listsFile.rebalances]
for (const r of rebalanceDates(calendar, '2026-12-01', decEnd).filter((d) => d > rebalances[rebalances.length - 1])) {
  const days: MarketDay[] = []
  for (const d of daysBefore(calendar, r, LIST_DAYS)) {
    const day = await marketDay(d, `${CACHE_DIR}/twse`, log)
    if (day) days.push(day)
  }
  lists[r] = rankByTradeValue(days).slice(0, LIST_SIZE * 2)
  rebalances.push(r)
}
const rebalance = rebalances.filter((r) => r <= decEnd).at(-1)!
const list = lists[rebalance].slice(0, LIST_SIZE)
log(`${year} 年底：分組日 ${decEnd}，名單 ${rebalance}（${list.length} 檔）；報酬算到 ${janEnd ?? '（1 月還沒結束）'}`)

// --- The indicator (附錄 O's O2) at December's last session ---------------
type Row = { code: string; value: number; used: string; ret?: number }
const rows: Row[] = []
const raw = new Map<string, { prices: PriceRow[]; flows: FlowRow[]; holding: HoldingRow[] }>()
for (const [i, code] of list.entries()) {
  const prices = await rowsOf<PriceRow>('TaiwanStockPrice', code)
  const dividends = await rowsOf<{ date: string }>('TaiwanStockDividend', code)
  const flows = await rowsOf<FlowRow>('TaiwanStockInstitutionalInvestorsBuySell', code)
  const holding = await rowsOf<HoldingRow>('TaiwanStockShareholding', code)
  if ((i + 1) % 25 === 0) log(`資料 ${i + 1}/${list.length}（本次 FinMind ${calls} 次）`)
  if (code === HAND_CODE) raw.set(code, { prices, flows, holding })
  if (prices.length === 0) continue
  const s: Series = prepareSeries({ code, industry: '', prices: prices as never, dividends: dividends as never, per: [], income: [], balance: [], cashflow: [], revenue: [] } as RawStock)
  const i0 = s.pos.get(decEnd)
  const trust = new Map(flows.filter((r) => r.name === 'Investment_Trust').map((r) => [r.date, Number(r.buy) - Number(r.sell)]))
  const shares = { dates: holding.map((r) => r.date), n: holding.map((r) => Number(r.NumberOfSharesIssued)) }
  const j = rowOnOrBefore(shares.dates, decEnd)
  const k = session.get(decEnd)!
  if (i0 === undefined || trust.size === 0 || j < 0 || !(shares.n[j] > 0)) continue
  let net = 0
  let used = ''
  for (const d of calendar.slice(k - WINDOW + 1, k + 1)) {
    if (!s.pos.has(d)) continue
    net += trust.get(d) ?? 0
    used = d
  }
  if (!used) continue
  const row: Row = { code, value: net / shares.n[j], used: used > shares.dates[j] ? used : shares.dates[j] }
  if (janEnd) {
    const i1 = barOnOrBefore(s, janEnd)
    if (i1 > i0) row.ret = s.adjClose[i1] / s.adjClose[i0] - 1
  }
  rows.push(row)
}

// Ties fall by code; a stock without January's return is left out of
// the spread (附錄 O §1).
const groupsOf = (rs: Row[]) => quintiles([...rs].sort((a, b) => a.code.localeCompare(b.code)).map((r) => ({ key: r.code, score: r.value })))
const groups = groupsOf(rows)
const withReturns = rows.filter((r) => r.ret !== undefined)
let groupExcess: number[] | undefined
let spread: number | undefined
let returnGroups: string[][] | undefined
if (janEnd) {
  const avg = withReturns.reduce((a, r) => a + r.ret!, 0) / withReturns.length
  const ret = new Map(withReturns.map((r) => [r.code, r.ret! - avg]))
  returnGroups = groupsOf(withReturns)
  groupExcess = returnGroups.map((g) => g.reduce((a, c) => a + ret.get(c)!, 0) / g.length)
  spread = groupExcess[4] - groupExcess[0]
}

// --- Correctness (附錄 P §4) -----------------------------------------------
const checks: { label: string; passed: boolean; detail: string }[] = []
const late = rows.filter((r) => r.used > decEnd)
checks.push({ label: '資料日期', passed: rows.length > 0 && late.length === 0, detail: `${rows.length} 檔的指標，用到分組日之後資料的 ${late.length} 檔；報酬從 ${decEnd} 收盤算到 ${janEnd ?? '（1 月還沒結束）'}` })
{
  const r = raw.get(HAND_CODE)
  const program = rows.find((x) => x.code === HAND_CODE)
  const days = new Set((r?.prices ?? []).filter((p) => p.date <= decEnd).slice(-WINDOW).map((p) => p.date))
  const net = (r?.flows ?? []).filter((f) => f.name === 'Investment_Trust' && days.has(f.date)).reduce((a, f) => a + f.buy - f.sell, 0)
  const shares = (r?.holding ?? []).filter((h) => h.date <= decEnd).at(-1)?.NumberOfSharesIssued ?? NaN
  const hand = net / shares
  const ok = !!program && Math.abs(program.value - hand) <= 1e-12 * Math.max(1, Math.abs(hand))
  checks.push({ label: `手算 ${HAND_CODE}`, passed: ok, detail: `投信 20 日買超 ${net.toLocaleString()} 股 ÷ 發行股數 = ${(hand * 100).toFixed(4)}%${ok ? '，和程式相同' : `；程式 ${program?.value}`}` })
}
for (const [label, gs] of [['分組', groups], ['報酬分組', returnGroups]] as const) {
  if (!gs) continue
  const sizes = gs.map((g) => g.length)
  checks.push({ label: `五組人數（${label}）`, passed: Math.max(...sizes) - Math.min(...sizes) <= 1, detail: `每組 ${sizes.join('、')} 檔` })
}
const correct = checks.every((c) => c.passed)

const pct = (v: number | undefined, d = 2) => (v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`)
console.log(['', `## ${year} 年底（分組日 ${decEnd}）`, '| 檢查 | 結果 | 說明 |', '|---|---|---|', ...checks.map((c) => `| ${c.label} | ${c.passed ? '✓' : '✗'} | ${c.detail} |`), ''].join('\n'))
console.log(`- 各組指標範圍（低→高）：${groups.map((g) => { const v = g.map((c) => rows.find((r) => r.code === c)!.value); return `${pct(Math.min(...v), 3)}～${pct(Math.max(...v), 3)}` }).join('；')}`)
if (groupExcess) console.log(`- 1 月各組超額報酬（低→高）：${groupExcess.map((g) => pct(g)).join('、')}；**年底差距 ${pct(spread)}**（${withReturns.length} 檔）`)
if (year >= FIRST_YEAR) {
  if (!correct) throw new Error('正確性檢查未通過，不寫紀錄')
  const path = `${RECORD_DIR}/${year}.json`
  write(path, {
    year,
    decEnd,
    rebalance,
    values: Object.fromEntries(rows.map((r) => [r.code, r.value])),
    groups,
    ...(janEnd ? { janEnd, returns: Object.fromEntries(withReturns.map((r) => [r.code, r.ret])), groupExcess, spread } : {}),
    checks,
  })
  log(`已寫入 ${path}；提交後把結果記到附錄 P §5`)
} else {
  log(`試算年份不寫紀錄；正確性 ${correct ? '全部通過' : '有未通過'}`)
}
