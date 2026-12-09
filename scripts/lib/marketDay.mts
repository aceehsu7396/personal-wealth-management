// One trading day of 證交所 whole-market quotes (common stocks only), cached
// as JSON; null when the market did not trade. Shared by the scripts that
// rebuild the point-in-time top-150 list (handbook 附錄 F §4.1).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isCommonStock, type MarketDay } from '../../src/lib/fundamental/universe.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const num = (text: string) => Number(String(text).replace(/,/g, '').trim())

export async function marketDay(date: string, cacheDir: string, log: (msg: string) => void = console.log): Promise<MarketDay | null> {
  const path = `${cacheDir}/${date}.json`
  if (existsSync(path)) {
    const cached = JSON.parse(readFileSync(path, 'utf8')) as MarketDay | { none: true }
    return 'none' in cached ? null : cached
  }
  const save = (data: unknown) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(data))
  }
  for (let attempt = 0; ; attempt++) {
    await sleep(2500)
    try {
      const res = await fetch(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${date.replace(/-/g, '')}&type=ALLBUT0999&response=json`)
      const json = (await res.json()) as { stat: string; tables?: { fields?: string[]; data?: string[][] }[] }
      if (json.stat?.includes('沒有符合條件')) {
        save({ none: true })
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
      save(day)
      return day
    } catch (e) {
      if (attempt >= 5) throw e
      log(`證交所 ${date} 失敗（${(e as Error).message}），稍後重試`)
      await sleep(30_000 * (attempt + 1))
    }
  }
}
