// Fetches the data for the fundamental backtest (handbook 附錄 F §3) into
// .cache/fundamental/: 證交所's whole-market daily quotes for the 20
// trading days before each rebalance (the point-in-time list), then
// FinMind's statements, prices, dividends, multiples and monthly revenue
// for every stock that was ever in a list. Free data only. Resumable:
// files already fetched are kept, and a used-up FinMind quota waits and
// retries.
//
//   npx tsx scripts/fundamental-data.mts
//   npx tsx scripts/fundamental-data.mts --validation   (附錄 I's datasets
//                                                    and ETFs instead)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { daysBefore, rebalanceDates } from '../src/lib/fundamental/calendar.ts'
import { isCommonStock, rankByTradeValue, type MarketDay } from '../src/lib/fundamental/universe.ts'
import { BACKTEST_END, BACKTEST_START, CACHE_DIR, FINMIND_STARTS, LIST_DAYS, LIST_SIZE, STOCK_DATASETS } from '../src/lib/fundamental/spec.ts'
import { ETFS, VALIDATION_DATASETS, VALIDATION_STARTS } from '../src/lib/validation/spec.ts'

const VALIDATION = process.argv.includes('--validation')
const DATASETS: readonly string[] = VALIDATION ? VALIDATION_DATASETS : STOCK_DATASETS
const STARTS: Record<string, string> = VALIDATION ? VALIDATION_STARTS : FINMIND_STARTS

const TWSE_GAP_MS = 2500
const QUOTA_WAIT_MS = 10 * 60_000
const log = (msg: string) => console.log(`[fundamental-data] ${new Date().toISOString().slice(11, 19)} ${msg}`)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function readJson<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null
}
function writeJson(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(data))
}

// A free FinMind account's API token doubles the hourly quota. From the
// FINMIND_TOKEN environment variable or .env.local (not in git).
const TOKEN =
  process.env.FINMIND_TOKEN ||
  (existsSync('.env.local') ? (readFileSync('.env.local', 'utf8').match(/^FINMIND_TOKEN=(.+)$/m)?.[1].trim() ?? '') : '')
const headers: Record<string, string> = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}

let finmindCalls = 0
async function finmind<T>(dataset: string, id: string, start?: string): Promise<T[]> {
  const path = `${CACHE_DIR}/finmind/${dataset}/${id || 'all'}.json`
  const cached = readJson<T[]>(path)
  if (cached) return cached
  const params = new URLSearchParams({ dataset, ...(id ? { data_id: id } : {}), ...(start ? { start_date: start } : {}) })
  for (;;) {
    let res: Response
    try {
      res = await fetch(`https://api.finmindtrade.com/api/v4/data?${params}`, { headers })
    } catch (e) {
      log(`FinMind 連線失敗（${(e as Error).message}），1 分鐘後重試`)
      await sleep(60_000)
      continue
    }
    if (res.status === 402 || res.status === 429) {
      log(`FinMind 額度用完（已抓 ${finmindCalls} 次），${QUOTA_WAIT_MS / 60_000} 分鐘後重試`)
      await sleep(QUOTA_WAIT_MS)
      continue
    }
    const json = (await res.json()) as { status: number; msg?: string; data?: T[] }
    if (!res.ok || json.status !== 200) throw new Error(`FinMind ${dataset} ${id}：${res.status} ${json.msg ?? ''}`)
    finmindCalls++
    writeJson(path, json.data ?? [])
    return json.data ?? []
  }
}

const num = (text: string) => Number(String(text).replace(/,/g, '').trim())

// One trading day of 證交所 quotes, common stocks only; null when the day
// had no trading.
async function marketDay(date: string): Promise<MarketDay | null> {
  const path = `${CACHE_DIR}/twse/${date}.json`
  const cached = readJson<MarketDay>(path)
  if (cached) return cached
  for (let attempt = 0; ; attempt++) {
    await sleep(TWSE_GAP_MS)
    try {
      const res = await fetch(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${date.replace(/-/g, '')}&type=ALLBUT0999&response=json`)
      const json = (await res.json()) as { stat: string; tables?: { fields?: string[]; data?: string[][] }[] }
      if (json.stat?.includes('沒有符合條件')) return null
      const table = json.tables?.find((t) => t.fields?.includes('證券代號') && t.fields.includes('成交金額'))
      if (json.stat !== 'OK' || !table?.data) throw new Error(json.stat)
      const f = table.fields!
      const [iCode, iName, iValue, iClose] = ['證券代號', '證券名稱', '成交金額', '收盤價'].map((k) => f.indexOf(k))
      const rows: MarketDay['rows'] = {}
      for (const r of table.data) {
        const code = r[iCode].trim()
        if (!isCommonStock(code, r[iName])) continue
        rows[code] = [num(r[iValue]) || 0, num(r[iClose]) || 0]
      }
      const day = { date, rows }
      writeJson(path, day)
      return day
    } catch (e) {
      if (attempt >= 5) throw e
      log(`證交所 ${date} 失敗（${(e as Error).message}），稍後重試`)
      await sleep(30_000 * (attempt + 1))
    }
  }
}

// 1. The trading calendar from 0050's prices.
const calendarRows = await finmind<{ date: string }>('TaiwanStockPrice', '0050', FINMIND_STARTS.TaiwanStockPrice)
const calendar = calendarRows.map((r) => r.date).sort()
await finmind('TaiwanStockDividend', '0050', FINMIND_STARTS.TaiwanStockDividend)
const rebalances = rebalanceDates(calendar, BACKTEST_START, BACKTEST_END)
log(`FinMind ${TOKEN ? '使用帳號 token' : '匿名'}`)
log(`${rebalances.length} 個換股日：${rebalances[0]}～${rebalances.at(-1)}`)

// 2. The point-in-time lists.
const lists: Record<string, string[]> = {}
for (const [i, date] of rebalances.entries()) {
  const days: MarketDay[] = []
  for (const d of daysBefore(calendar, date, LIST_DAYS)) {
    const day = await marketDay(d)
    if (day) days.push(day)
  }
  // The top 300: 150 for the list, the rest for the liquidity check.
  lists[date] = rankByTradeValue(days).slice(0, LIST_SIZE * 2)
  log(`名單 ${i + 1}/${rebalances.length} ${date}：${days.length} 天，前三 ${lists[date].slice(0, 3).join('、')}`)
}
writeJson(`${CACHE_DIR}/lists.json`, { calendar, rebalances, lists })

// 3. FinMind data for every stock ever in a top-150 list, the most
// frequent first.
const seen = new Map<string, number>()
for (const list of Object.values(lists)) for (const code of list.slice(0, LIST_SIZE)) seen.set(code, (seen.get(code) ?? 0) + 1)
const codes = [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c)
log(`共 ${codes.length} 檔需要 FinMind 資料，約 ${codes.length * DATASETS.length} 次請求`)
await finmind('TaiwanStockInfo', '')
if (VALIDATION) {
  // The ETFs of 附錄 I (prices and dividends only).
  for (const etf of ETFS) for (const dataset of ['TaiwanStockPrice', 'TaiwanStockDividend']) await finmind(dataset, etf, '2005-01-01')
  // The TAIEX and VIX for the market regime of 附錄 J.
  await finmind('TaiwanStockPrice', 'TAIEX', '2012-01-01')
  await finmind('USStockPrice', '^VIX', '2012-01-01')
}
for (const [i, code] of codes.entries()) {
  for (const dataset of DATASETS) await finmind(dataset, code, STARTS[dataset])
  if ((i + 1) % 10 === 0 || i === codes.length - 1) log(`FinMind ${i + 1}/${codes.length} 檔完成（本次 ${finmindCalls} 次請求）`)
}

// 附錄 N: shareholding (shares issued, foreign ownership) and day-trading
// volume of every name ever in a top-150 list.
if (VALIDATION && process.argv.includes('--chips2')) {
  const CHIP2: [string, string][] = [
    ['TaiwanStockShareholding', '2013-01-01'],
    ['TaiwanStockDayTrading', '2014-01-01'],
  ]
  log(`附錄 N 另需 ${codes.length} 檔 × ${CHIP2.length} 種資料，約 ${codes.length * CHIP2.length} 次請求`)
  for (const [i, code] of codes.entries()) {
    for (const [dataset, start] of CHIP2) await finmind(dataset, code, start)
    if ((i + 1) % 20 === 0 || i === codes.length - 1) log(`附錄 N ${i + 1}/${codes.length} 檔完成（本次 ${finmindCalls} 次請求）`)
  }
}

// 附錄 L: the mid caps (ranks 151–300) not in any top-150 list, with
// prices, dividends, revenue and statements only.
if (VALIDATION && process.argv.includes('--mid')) {
  const midSeen = new Map<string, number>()
  for (const list of Object.values(lists)) for (const code of list.slice(LIST_SIZE, LIST_SIZE * 2)) if (!seen.has(code)) midSeen.set(code, (midSeen.get(code) ?? 0) + 1)
  const mid = [...midSeen.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c)
  const MID_DATASETS = ['TaiwanStockPrice', 'TaiwanStockDividend', 'TaiwanStockMonthRevenue', 'TaiwanStockFinancialStatements']
  log(`中型股另需 ${mid.length} 檔，約 ${mid.length * MID_DATASETS.length} 次請求`)
  for (const [i, code] of mid.entries()) {
    for (const dataset of MID_DATASETS) await finmind(dataset, code, STARTS[dataset])
    if ((i + 1) % 10 === 0 || i === mid.length - 1) log(`中型股 ${i + 1}/${mid.length} 檔完成（本次 ${finmindCalls} 次請求）`)
  }
}
log('完成')
