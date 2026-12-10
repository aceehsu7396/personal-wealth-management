// Before a discretionary (paper) trade: the numbers to look at, from the
// stock's public price history (handbook 附錄 G, track C).
//
//   npx tsx scripts/trade-check.mts 2330 --entry 1050 --stop 990 --target 1170 [--days 20] [--risk 2000] [--discount 1]
//
// --days: trading days to hold at most; --risk: the most the trade may
// lose (NT$); --discount: the broker's fee discount (0.28 = 2.8折).
// FinMind's prices since 2015 (a free token in .env.local raises the
// quota), cached for the day in .cache/trade-check. Nothing personal is
// read or sent.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { finmindBars } from '../src/lib/backtest/finmindPrices.ts'
import { eventsBetween, tradeCheck } from '../src/lib/calculations/tradeCheck.ts'
import { setClosedDays, tradingDayAfter } from '../src/lib/market/tradingCalendar.ts'

const args = process.argv.slice(2)
const code = args[0]?.replace(/^TW:/i, '').toUpperCase()
const num = (name: string, fallback?: number) => {
  const i = args.indexOf(`--${name}`)
  const v = i >= 0 ? Number(args[i + 1]) : fallback
  if (v === undefined || !Number.isFinite(v)) throw new Error(`缺少 --${name}`)
  return v
}
if (!code) throw new Error('用法：npx tsx scripts/trade-check.mts 2330 --entry 1050 --stop 990 --target 1170 [--days 20] [--risk 2000] [--discount 1]')
const entry = num('entry')
const stop = num('stop')
const target = num('target')
const days = num('days', 20)
const risk = num('risk', 2000)
const discount = num('discount', 1)

const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
const DIR = '.cache/trade-check'
const TOKEN =
  process.env.FINMIND_TOKEN || (existsSync('.env.local') ? (readFileSync('.env.local', 'utf8').match(/^FINMIND_TOKEN=(.+)$/m)?.[1].trim() ?? '') : '')
async function finmind<T>(dataset: string): Promise<T[]> {
  const path = `${DIR}/${dataset}-${code}-${today}.json`
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')) as T[]
  const params = new URLSearchParams({ dataset, data_id: code, start_date: '2015-01-01' })
  const res = await fetch(`https://api.finmindtrade.com/api/v4/data?${params}`, { headers: TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {} })
  const json = (await res.json()) as { status: number; msg?: string; data?: T[] }
  if (!res.ok || json.status !== 200) throw new Error(`FinMind ${dataset} ${code}：${res.status} ${json.msg ?? ''}`)
  mkdirSync(DIR, { recursive: true })
  writeFileSync(path, JSON.stringify(json.data ?? []))
  return json.data ?? []
}
type PriceRow = Parameters<typeof finmindBars>[0][number]
type DividendRow = Parameters<typeof finmindBars>[1][number]
const prices = (await finmind<PriceRow>('TaiwanStockPrice')).filter((p) => p.open > 0 && p.close > 0 && p.max > 0 && p.min > 0)
const dividends = await finmind<DividendRow>('TaiwanStockDividend')
if (prices.length < 260) throw new Error(`${code} 的價格資料不到一年，無法計算`)
const bars = finmindBars(prices, dividends)

const stocks = existsSync('public/data/stocks.json') ? (JSON.parse(readFileSync('public/data/stocks.json', 'utf8')) as { stocks: { code: string; name: string; isEtf: boolean }[] }).stocks : []
const info = stocks.find((s) => s.code === code)
const etf = info?.isEtf ?? code.startsWith('00')
const c = tradeCheck({ bars, entry, stop, target, days, risk, etf, feeDiscount: discount })

// The last day of the holding period, on the trading calendar.
const calendar = existsSync('public/data/market-calendar.json') ? (JSON.parse(readFileSync('public/data/market-calendar.json', 'utf8')) as { closed: string[] }) : { closed: [] }
setClosedDays(calendar.closed)
let until = today
for (let i = 0; i < days; i++) until = tradingDayAfter(until)
const exDates = dividends.flatMap((d) => [d.CashExDividendTradingDate, d.StockExDividendTradingDate]).filter((d): d is string => !!d && d >= today)
const events = eventsBetween(today, until, exDates)

const pct = (v: number) => `${(v * 100).toFixed(0)}%`
const round = (v: number) => Math.round(v * 100) / 100
const money = (v: number) => `${Math.round(v).toLocaleString()} 元`
const last = bars[bars.length - 1]
const o = c.odds
const lines = [
  `# ${code}${info ? ` ${info.name}` : ''}：進場 ${entry}、停損 ${stop}、目標 ${target}（${days} 個交易日內）`,
  '',
  `最新收盤 ${last.close}（${last.date}）；近一年高低 ${round(c.low52)}～${round(c.high52)}（還原股價）；年化波動 ${pct(c.volatility)}；20 日均成交值 ${(c.turnover / 1e8).toFixed(1)} 億元`,
  '',
  '## 風險與報酬',
  `- 停損距離 ${(entry - stop).toFixed(2)}（${pct(1 - stop / entry)}），約 ${c.stopAtr.toFixed(1)} 倍 ATR（ATR ${c.atr.toFixed(2)}）${c.stopAtr < 1.5 ? '：停損很近，正常波動就可能碰到' : ''}`,
  `- 目標距離 ${(target - entry).toFixed(2)}（+${pct(target / entry - 1)}），報酬是風險的 ${c.reward.toFixed(1)} 倍`,
  `- 每筆最多虧 ${money(risk)}：可買 ${c.shares.toLocaleString()} 股（${Math.floor(c.shares / 1000)} 張又 ${c.shares % 1000} 股零股），約 ${money(c.value)}`,
  `- 一個來回的成本約 ${money(c.roundTrip)}（手續費${discount < 1 ? ` ${Number((discount * 10).toFixed(2))} 折` : '不打折'}＋證交稅 ${etf ? '0.1%' : '0.3%'}），占可虧金額的 ${pct(c.costShareOfRisk)}`,
  '',
  '## 這檔股票過去的機率（基準，不是預測）',
  o
    ? `從 2015 年起任一天進場、同樣的距離，${days} 個交易日內：先到目標 ${pct(o.target)}、先到停損 ${pct(o.stop)}、兩者都沒到 ${pct(o.expiry)}；扣成本後平均 ${(o.mean * 100).toFixed(1)}%（每筆約 ${money(o.mean * c.value)}）`
    : '資料不足，無法計算',
  o && o.target + o.stop > 0
    ? `- 有分出勝負的情況中，先到目標占 ${pct(o.target / (o.target + o.stop))}；報酬是風險 ${c.reward.toFixed(1)} 倍時，打平需要 ${pct(1 / (1 + c.reward))}（不計成本）`
    : null,
  '',
  `## 期間內的事件（${today}～${until}）`,
  ...(events.length > 0 ? events.map((e) => `- ${e.date} ${e.what}`) : ['- 沒有']),
  '',
  '下一步：把這份結果貼給 Claude Code，請它當反方，找出不該做這筆的理由；通過了再在虛擬帳戶下單。',
].filter((l): l is string => l !== null)
console.log(lines.join('\n'))
