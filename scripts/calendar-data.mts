// Builds public/data/market-calendar.json: the days the Taiwan market is
// closed (handbook 附錄 C §7). TWSE's 市場開休市日期 for this year and next
// (next year's is out from about November), plus the weekdays
// stocks-data.mts found without trading (typhoons, announced the day
// before). A failed fetch keeps the dates already published.
//
//   npx tsx scripts/calendar-data.mts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { closedFromSchedule, type MarketCalendar } from '../src/lib/market/tradingCalendar.ts'

const OUT = 'public/data/market-calendar.json'
const CLOSES = 'public/data/stock-closes.json'
const year = Number(new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 4))
const read = <T,>(path: string): T | null => {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null
  } catch {
    return null
  }
}

const previous = read<MarketCalendar>(OUT)
const errors: string[] = []
const years: number[] = []
const fetched: string[] = []
for (const y of [year, year + 1]) {
  try {
    const res = await fetch(`https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&date=${y}0101`, { signal: AbortSignal.timeout(30_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const json = (await res.json()) as { stat?: string; title?: string; data?: string[][] }
    // Asked for a year not out yet, TWSE answers with the latest one.
    if (!json.title?.includes(`${y - 1911} 年`)) {
      if (y === year) throw new Error(`回傳的是「${json.title ?? '無標題'}」`)
      console.log(`[calendar-data] ${y} 年的休市日還沒公布`)
      continue
    }
    const days = closedFromSchedule(json.data ?? []).filter((d) => d.startsWith(`${y}-`))
    if (days.length === 0) throw new Error('沒有任何休市日')
    fetched.push(...days)
    years.push(y)
  } catch (e) {
    errors.push(`證交所 ${y} 年休市日：${(e as Error).message}`)
  }
  await new Promise((r) => setTimeout(r, 2000))
}

// Years not fetched this time keep what was published.
const kept = (previous?.closed ?? []).filter((d) => !years.includes(Number(d.slice(0, 4))))
const observed = read<{ closed: string[] }>(CLOSES)?.closed ?? []
const from = `${year - 1}-01-01`
const closed = [...new Set([...kept, ...fetched, ...observed])].filter((d) => d >= from).sort()
const out: MarketCalendar = { generatedAt: new Date().toISOString(), years: [...new Set([...years, ...(previous?.years ?? []).filter((y) => y >= year - 1)])].sort(), closed, errors }
mkdirSync('public/data', { recursive: true })
writeFileSync(OUT, JSON.stringify(out))
console.log(`[calendar-data] ${closed.length} 個休市日（${out.years.join('、')} 年；另含實際沒有交易的 ${observed.length} 天）${errors.length ? `；錯誤：${errors.join('；')}` : ''}`)
