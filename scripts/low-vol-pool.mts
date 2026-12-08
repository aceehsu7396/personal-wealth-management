// Refreshes the low-volatility starter's stock pool each quarter (handbook
// 附錄 I §7.5): the point-in-time top-150 list of the latest rebalance
// date (the first trading day after a statement deadline: early April,
// June, September, December), then the 30 calmest names by 250-day
// volatility. Writes src/lib/backtest/lowVolPool.json; the library then
// offers 「更新為新版」 on the card.
//
//   npx tsx scripts/low-vol-pool.mts [--date YYYY-MM-DD]
//
// About 20 證交所 requests and 300 FinMind requests (a free account's token
// in .env.local allows 600 an hour), cached under .cache/low-vol-pool/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { finmindBars } from '../src/lib/backtest/finmindPrices.ts'
import { daysBefore, rebalanceDates } from '../src/lib/fundamental/calendar.ts'
import { LIST_DAYS, LIST_SIZE } from '../src/lib/fundamental/spec.ts'
import { isCommonStock, rankByTradeValue, type MarketDay } from '../src/lib/fundamental/universe.ts'
import { lowVolPool, POOL_SIZE, POOL_VOL_DAYS } from '../src/lib/validation/lowVolPool.ts'
import type { Bar } from '../src/lib/market/priceHistory.ts'

const OUT = 'src/lib/backtest/lowVolPool.json'
const CACHE = '.cache/low-vol-pool'
const started = Date.now()
const log = (msg: string) => console.log(`[low-vol-pool] ${((Date.now() - started) / 1000).toFixed(0)}s ${msg}`)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const readJson = <T,>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null)
const writeJson = (path: string, data: unknown) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(data))
}

const arg = process.argv.indexOf('--date')
const taipeiToday = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
const asOf = arg > 0 ? process.argv[arg + 1] : taipeiToday

// Trading days: weekdays without the closed days of public/data/market-calendar.json.
const closed = new Set(readJson<{ closed: string[] }>('public/data/market-calendar.json')?.closed ?? [])
const calendar: string[] = []
for (let d = new Date(`${Number(asOf.slice(0, 4)) - 1}-01-01T00:00:00Z`); d.toISOString().slice(0, 10) <= asOf; d.setUTCDate(d.getUTCDate() + 1)) {
  const iso = d.toISOString().slice(0, 10)
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !closed.has(iso)) calendar.push(iso)
}
const rebalance = rebalanceDates(calendar, calendar[0], asOf).at(-1)
if (!rebalance) throw new Error(`${asOf} 之前找不到換股日`)
log(`換股日 ${rebalance}（${asOf} 之前最近的一個）`)

// 1. The list: average trading value over the 20 trading days before it.
const num = (text: string) => Number(String(text).replace(/,/g, '').trim())
async function marketDay(date: string): Promise<MarketDay | null> {
  const path = `${CACHE}/twse/${date}.json`
  const cached = readJson<MarketDay | { none: true }>(path)
  if (cached) return 'none' in cached ? null : cached
  for (let attempt = 0; ; attempt++) {
    await sleep(2500)
    try {
      const res = await fetch(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${date.replace(/-/g, '')}&type=ALLBUT0999&response=json`)
      const json = (await res.json()) as { stat: string; tables?: { fields?: string[]; data?: string[][] }[] }
      if (json.stat?.includes('沒有符合條件')) {
        writeJson(path, { none: true })
        return null
      }
      const table = json.tables?.find((t) => t.fields?.includes('證券代號') && t.fields.includes('成交金額'))
      if (json.stat !== 'OK' || !table?.data) throw new Error(json.stat)
      const f = table.fields!
      const [iCode, iName, iValue, iClose] = ['證券代號', '證券名稱', '成交金額', '收盤價'].map((k) => f.indexOf(k))
      const rows: MarketDay['rows'] = {}
      for (const r of table.data) {
        const code = r[iCode].trim()
        if (isCommonStock(code, r[iName])) rows[code] = [num(r[iValue]) || 0, num(r[iClose]) || 0]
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
const days: MarketDay[] = []
for (const d of daysBefore(calendar, rebalance, LIST_DAYS)) {
  const day = await marketDay(d)
  if (day) days.push(day)
}
const list = rankByTradeValue(days).slice(0, LIST_SIZE)
log(`名單：${days.length} 天，${list.length} 檔，前三 ${list.slice(0, 3).join('、')}`)

// 2. Adjusted prices for every name, enough for 250 sessions.
const TOKEN =
  process.env.FINMIND_TOKEN || (existsSync('.env.local') ? (readFileSync('.env.local', 'utf8').match(/^FINMIND_TOKEN=(.+)$/m)?.[1].trim() ?? '') : '')
const headers: Record<string, string> = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}
async function finmind<T>(dataset: string, id: string, start: string): Promise<T[]> {
  const path = `${CACHE}/${rebalance}/${dataset}/${id}.json`
  const cached = readJson<T[]>(path)
  if (cached) return cached
  const params = new URLSearchParams({ dataset, data_id: id, start_date: start, end_date: rebalance! })
  for (;;) {
    const res = await fetch(`https://api.finmindtrade.com/api/v4/data?${params}`, { headers }).catch(() => null)
    if (!res || res.status === 402 || res.status === 429) {
      log('FinMind 額度用完或連線失敗，10 分鐘後重試')
      await sleep(600_000)
      continue
    }
    const json = (await res.json()) as { status: number; msg?: string; data?: T[] }
    if (!res.ok || json.status !== 200) throw new Error(`FinMind ${dataset} ${id}：${res.status} ${json.msg ?? ''}`)
    writeJson(path, json.data ?? [])
    return json.data ?? []
  }
}
type PriceRow = Parameters<typeof finmindBars>[0][number]
type DividendRow = Parameters<typeof finmindBars>[1][number]
const from = new Date(`${rebalance}T00:00:00Z`)
from.setUTCDate(from.getUTCDate() - 420)
const start = from.toISOString().slice(0, 10)
const bars: Record<string, Bar[]> = {}
for (const [i, code] of list.entries()) {
  const prices = await finmind<PriceRow>('TaiwanStockPrice', code, start)
  const dividends = await finmind<DividendRow>('TaiwanStockDividend', code, start)
  bars[code] = finmindBars(prices.filter((p) => p.open > 0 && p.close > 0 && p.max > 0 && p.min > 0), dividends)
  if ((i + 1) % 25 === 0) log(`價格 ${i + 1}/${list.length}`)
}

// 3. The pool, and what changed.
const pool = lowVolPool(bars, list, rebalance, POOL_SIZE, POOL_VOL_DAYS)
const before = readJson<{ asOf: string; symbols: string[] }>(OUT)
const symbols = pool.map((c) => `TW:${c}`)
writeFileSync(OUT, JSON.stringify({ asOf: rebalance, listSize: LIST_SIZE, size: POOL_SIZE, volDays: POOL_VOL_DAYS, symbols }, null, 1) + '\n')
const added = symbols.filter((s) => !before?.symbols.includes(s))
const removed = before?.symbols.filter((s) => !symbols.includes(s)) ?? []
log(`股票池 ${rebalance}：${pool.join('、')}`)
log(before ? `和 ${before.asOf} 相比：新增 ${added.join('、') || '無'}；移出 ${removed.join('、') || '無'}` : '第一次產生')
log(`已寫入 ${OUT}；提交、部署後，範本庫的低波動卡會出現「更新為新版」`)
