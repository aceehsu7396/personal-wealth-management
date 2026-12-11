// Builds public/data/funds.json: the latest NAV of every fund on the Anue
// (鉅亨) fund list. The API needs no key but blocks browsers (no CORS), so
// GitHub Actions fetches it daily and the site reads this same-origin file.
//
// Since 2026-12 the list returns only about 350 funds, and some days none:
// the day's file starts from the previous one (restored by the deploy),
// funds the list leaves out are fetched one by one (with the tracked codes
// of scripts/fund-watch.json), and nothing is dropped.
//
//   npx tsx scripts/fund-nav.mts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mergeFunds, singleFetches, type FundNavData, type FundRow } from '../src/lib/market/fundNav.ts'

const OUT = 'public/data/funds.json'
const API = 'https://fund.api.cnyes.com/fund/api/v2/search/fund'
const UA = 'Mozilla/5.0 (personal-wealth-management data job)'
const PAGE = 2000
const FIELDS = 'nav,priceDate,cnyesId,displayNameLocal,classCurrencyLocal'

interface Row {
  cnyesId: string
  displayNameLocal: string
  nav: number | null
  priceDate: number | null
  classCurrencyLocal: string | null
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
// A source that accepts the connection but never answers would hold the
// deploy for minutes per request: give each request 30 seconds.
const REQUEST_MS = 30_000

async function page(n: number): Promise<{ rows: Row[]; last: number }> {
  // A fixed order keeps pages from overlapping while the list updates.
  const url = `${API}?keyword=&page=${n}&limit=${PAGE}&order=cnyesId&sort=asc&fields=${FIELDS}`
  const response = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(REQUEST_MS) })
  if (!response.ok) throw new Error(`${response.status} ${url}`)
  const json = (await response.json()) as { items: { data: Row[]; last_page: number } }
  return { rows: json.items.data, last: json.items.last_page }
}

// Unix seconds (Taiwan midnight) → YYYY-MM-DD in Taiwan time.
function taiwanDate(seconds: number): string {
  return new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 10)
}

const DETAIL = 'https://fund.api.cnyes.com/fund/api/v1/funds'

// One fund's latest NAV, or null when the source has none.
async function single(code: string): Promise<FundRow | null> {
  const response = await fetch(`${DETAIL}/${encodeURIComponent(code)}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(REQUEST_MS) })
  if (!response.ok) throw new Error(`${response.status} ${code}`)
  const json = (await response.json()) as { items?: { displayNameLocal?: string; nav?: number | null; priceDate?: number | null; classCurrencyName?: string | null } }
  const f = json.items
  if (!f?.nav || !f.priceDate) return null
  return [code, f.displayNameLocal ?? code, f.nav, taiwanDate(f.priceDate), f.classCurrencyName ?? '']
}

const readJson = <T,>(path: string): T | null => {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null
  } catch {
    return null
  }
}
const previous = readJson<FundNavData>(OUT)?.funds ?? []
const watch = readJson<{ codes: string[] }>('scripts/fund-watch.json')?.codes ?? []

const errors: string[] = []
const funds: FundNavData['funds'] = []
const seen = new Set<string>()
try {
  let n = 1
  let last = 1
  do {
    const r = await page(n)
    last = r.last
    for (const row of r.rows) {
      if (!row.cnyesId || !row.nav || !row.priceDate || seen.has(row.cnyesId)) continue
      seen.add(row.cnyesId)
      funds.push([row.cnyesId, row.displayNameLocal, row.nav, taiwanDate(row.priceDate), row.classCurrencyLocal ?? ''])
    }
    n += 1
    await sleep(1000)
  } while (n <= last)
} catch (error) {
  errors.push(`基金淨值：${error instanceof Error ? error.message : String(error)}`)
}

// Funds the list left out, one by one; for a fund kept from before, its
// currency stays the previous one's when the source gives none. When the
// source does not answer at all (the list failed too), three failures in
// a row end it: up to 200 timeouts would hold the deploy, and the last
// published NAVs stay.
const fetched: FundRow[] = []
let missing = 0
let failedInRow = 0
const before = new Map(previous.map((f) => [f[0], f]))
for (const code of singleFetches(previous, funds, watch)) {
  try {
    const f = await single(code)
    failedInRow = 0
    if (f) fetched.push(f[4] ? f : [f[0], f[1], f[2], f[3], before.get(code)?.[4] ?? ''])
    else missing += 1
  } catch (error) {
    missing += 1
    failedInRow += 1
    if (missing <= 3) errors.push(`基金淨值 ${code}：${error instanceof Error ? error.message : String(error)}`)
    if (failedInRow >= 3) {
      errors.push('基金淨值：連續 3 檔取不到，資料來源沒有回應，停止逐檔補抓')
      break
    }
  }
  await sleep(1000)
}

const merged = mergeFunds(previous, funds, fetched)
if (merged.shrunk) errors.push(`基金淨值：清單只回傳 ${funds.length} 檔（前一份 ${previous.length} 檔），保留前一份並逐檔補抓 ${fetched.length} 檔`)
const data: FundNavData = { generatedAt: new Date().toISOString(), errors, funds: merged.funds }
mkdirSync('public/data', { recursive: true })
writeFileSync(OUT, JSON.stringify(data))
console.log(`funds.json: ${merged.funds.length} 檔（清單 ${funds.length}、逐檔 ${fetched.length}、取不到 ${missing}）${errors.length ? `，錯誤：${errors.join('；')}` : ''}`)
