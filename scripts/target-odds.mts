// The odds of a target within a holding period, for a few ways of holding
// the Taiwan market (1×, 2×, half and half, 2× above its 200-day average),
// on actual ETFs and on index histories that include the 2000 and 2008
// crashes. Every trading day is one start: of all the times one could have
// started, how often the target came first, the stop came first, or
// neither by the end. Choosing among these is choosing how much risk to
// take, not finding an edge; past odds are not future ones.
//
//   npx tsx scripts/target-odds.mts [--capital 500000] [--target 0.2] [--stop 0.2] [--days 84]
//
// FinMind's public data (a free token in .env.local raises the quota),
// cached in .cache/target-odds; writes .cache/target-odds/report.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { finmindBars } from '../src/lib/backtest/finmindPrices.ts'
import { cagrOf, filteredPath, leveragedPath, maxDrawdown, oddsTable, returnsOf, type OddsRow, type TargetRules } from '../src/lib/calculations/targetOdds.ts'

const DIR = '.cache/target-odds'
const END = '2026-11-30'
const argOf = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? Number(process.argv[i + 1]) : fallback
}
const capital = argOf('capital', 500_000)
const rules: TargetRules = {
  target: argOf('target', 0.2),
  stop: argOf('stop', 0.2),
  days: argOf('days', 84),
  // Buy and sell fees (0.1425% each, no discount) and the ETF sale tax 0.1%.
  roundTrip: 0.001425 * 2 + 0.001,
}
// Yearly costs of the synthetic holdings: a 1× ETF's fee, and a 2× ETF's
// fee plus financing the second 1× (Taiwan rates, roughly).
const COST_1X = 0.002
const COST_2X = 0.01 + 0.015

const TOKEN =
  process.env.FINMIND_TOKEN || (existsSync('.env.local') ? (readFileSync('.env.local', 'utf8').match(/^FINMIND_TOKEN=(.+)$/m)?.[1].trim() ?? '') : '')
async function finmind<T>(dataset: string, id: string, start: string): Promise<T[]> {
  const path = `${DIR}/${dataset}-${id}.json`
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')) as T[]
  const params = new URLSearchParams({ dataset, data_id: id, start_date: start, end_date: END })
  const res = await fetch(`https://api.finmindtrade.com/api/v4/data?${params}`, { headers: TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {} })
  const json = (await res.json()) as { status: number; msg?: string; data?: T[] }
  if (!res.ok || json.status !== 200) throw new Error(`FinMind ${dataset} ${id}：${res.status} ${json.msg ?? ''}`)
  mkdirSync(DIR, { recursive: true })
  writeFileSync(path, JSON.stringify(json.data ?? []))
  return json.data ?? []
}

type PriceRow = Parameters<typeof finmindBars>[0][number] & { date: string }
type DividendRow = Parameters<typeof finmindBars>[1][number]
interface Series {
  dates: string[]
  values: number[]
}
const ok = (p: PriceRow) => p.open > 0 && p.close > 0 && p.max > 0 && p.min > 0
const etf = async (id: string, start: string, withDividends: boolean): Promise<Series> => {
  const prices = (await finmind<PriceRow>('TaiwanStockPrice', id, start)).filter(ok)
  const dividends = withDividends ? await finmind<DividendRow>('TaiwanStockDividend', id, start) : []
  const bars = finmindBars(prices, dividends)
  return { dates: bars.map((b) => b.date), values: bars.map((b) => b.close) }
}
const tw50 = await etf('0050', '2003-06-01', true)
const lev = await etf('00631L', '2014-10-01', false)
const tr = (await finmind<{ date: string; price: number }>('TaiwanStockTotalReturnIndex', 'TAIEX', '2003-01-01')).filter((r) => r.price > 0)
const px = (await finmind<{ date: string; close: number }>('TaiwanStockPrice', 'TAIEX', '1999-01-01')).filter((r) => r.close > 0)
const trSeries: Series = { dates: tr.map((r) => r.date), values: tr.map((r) => r.price) }
const pxSeries: Series = { dates: px.map((r) => r.date), values: px.map((r) => r.close) }

// Two series on their common dates.
function align(a: Series, b: Series): { dates: string[]; a: number[]; b: number[] } {
  const at = new Map(b.dates.map((d, i) => [d, b.values[i]]))
  const dates = a.dates.filter((d) => at.has(d))
  const aAt = new Map(a.dates.map((d, i) => [d, a.values[i]]))
  return { dates, a: dates.map((d) => aAt.get(d)!), b: dates.map((d) => at.get(d)!) }
}

interface Row {
  data: string
  approach: string
  from: string
  to: string
  odds: OddsRow
}
const rows: Row[] = []
const simple = (values: number[]) => (s: number, k: number) => values[s + k] / values[s]
const half = (a: number[], b: number[]) => (s: number, k: number) => 0.5 * (a[s + k] / a[s]) + 0.5 * (b[s + k] / b[s])
const add = (data: string, approach: string, dates: string[], ratio: (s: number, k: number) => number) => {
  const odds = oddsTable(dates.length, ratio, rules)
  if (odds) rows.push({ data, approach, from: dates[0], to: dates[dates.length - 1], odds })
}

// 1. Actual ETFs.
add('實際 ETF', 'A 持有 0050（1 倍）', tw50.dates, simple(tw50.values))
add('實際 ETF', 'B 持有 00631L（2 倍）', lev.dates, simple(lev.values))
const both = align(tw50, lev)
add('實際 ETF', 'C 一半 0050、一半 00631L', both.dates, half(both.a, both.b))
const levFiltered = filteredPath(both.a, returnsOf(both.b), 1, 0, 200)
add('實際 ETF', 'D 00631L＋0050 的 200 日線濾網', both.dates, simple(levFiltered))

// 2 and 3. Index histories with synthetic 1× and 2× holdings.
for (const [name, s] of [
  ['加權報酬指數（含息）', trSeries],
  ['加權價格指數（不含息，偏保守）', pxSeries],
] as const) {
  const r = returnsOf(s.values)
  const one = leveragedPath(r, 1, COST_1X)
  const two = leveragedPath(r, 2, COST_2X)
  add(name, 'A 1 倍', s.dates, simple(one))
  add(name, 'B 2 倍（合成）', s.dates, simple(two))
  add(name, 'C 一半 1 倍、一半 2 倍', s.dates, half(one, two))
  add(name, 'D 2 倍＋200 日線濾網', s.dates, simple(filteredPath(s.values, r, 2, COST_2X, 200)))
}

// Checks. The synthetic 2× on the total-return index against the actual
// 00631L over their common dates (00631L follows 台灣50, not the whole
// market, so some gap is expected); and the 0050 figure quoted before
// (84-day end ≥ +20% in about 15% of starts from 2013).
const overlap = align(trSeries, lev)
const synthetic = leveragedPath(returnsOf(overlap.a), 2, COST_2X)
const actualLev = overlap.b.map((v) => v / overlap.b[0])
const since2013 = tw50.values.slice(tw50.dates.findIndex((d) => d >= '2013-01-01'))
let ends = 0
let hits = 0
for (let i = 0; i + 84 < since2013.length; i++) {
  ends++
  if (since2013[i + 84] / since2013[i] - 1 >= 0.2) hits++
}

const wan = (x: number) => `${((capital * x) / 10_000).toFixed(1)} 萬`
const pct = (x: number) => `${(x * 100).toFixed(0)}%`
const lines = [
  `# 目標機率：本金 ${capital / 10_000} 萬，${rules.days} 個交易日內 +${pct(rules.target)}，−${pct(rules.stop)} 停損`,
  '',
  `每一個交易日都當一次進場點；收盤先到 +${pct(rules.target)} 算「達標」，先到 −${pct(rules.stop)} 算「停損」，都沒到就在第 ${rules.days} 天出場（「到期」）。損益已扣一買一賣的手續費與證交稅；停損用收盤價判斷，跳空時實際虧損會超過停損線。`,
  '',
  '| 資料 | 做法 | 期間 | 起點數 | 達標 | 停損 | 到期 | 平均損益 | 中位數 | 最差 5% | 最好 5% | 最差 |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.data} | ${r.approach} | ${r.from.slice(0, 7)}～${r.to.slice(0, 7)} | ${r.odds.starts} | ${pct(r.odds.target)} | ${pct(r.odds.stop)} | ${pct(r.odds.expiry)} | ${wan(r.odds.mean)} | ${wan(r.odds.median)} | ${wan(r.odds.p5)} | ${wan(r.odds.p95)} | ${wan(r.odds.worst)} |`,
  ),
  '',
  '## 檢查',
  `- 合成 2 倍與實際 00631L（${overlap.dates[0]}～${overlap.dates[overlap.dates.length - 1]}）：年化 ${pct(cagrOf(synthetic))} 對 ${pct(cagrOf(actualLev))}，最大回撤 ${pct(maxDrawdown(synthetic))} 對 ${pct(maxDrawdown(actualLev))}。`,
  `- 0050 自 2013 年起，第 84 天報酬 ≥ +20% 的起點：${pct(hits / ends)}（對話中的初步數字約 15%）。`,
  `- 合成成本：1 倍每年 ${(COST_1X * 100).toFixed(1)}%；2 倍每年 ${(COST_2X * 100).toFixed(1)}%（費用 1% 加上多出一倍的資金成本約 1.5%）。`,
]
mkdirSync(DIR, { recursive: true })
writeFileSync(`${DIR}/report.md`, lines.join('\n'))
console.log(lines.join('\n'))
