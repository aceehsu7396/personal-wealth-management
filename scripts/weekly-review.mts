// The Friday review of the paper accounts (handbook 附錄 G), from the
// backup the site exports (設定 → 匯出備份). Writes
// downloads/weekly-review-YYYY-MM-DD.md, which stays on this computer
// (downloads/ is not tracked); nothing is sent anywhere.
//
//   npx tsx scripts/weekly-review.mts downloads/個人財富管理工具-備份-….json [--date 2027-02-19] [--risk 2000] [--max-per-week 3]
//
// --risk and --max-per-week: the discretionary cards' limits per trade
// (NT$) and buys per week.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { InvestmentPolicy, PaperAccount, TradingStrategy } from '../src/lib/storage/schema.ts'
import { formatSymbol, STRATEGY_TEMPLATES } from '../src/lib/backtest/templates.ts'
import { setClosedDays } from '../src/lib/market/tradingCalendar.ts'
import { accountWeek, nextWeekEvents } from '../src/lib/review/weekly.ts'

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith('--') && a.endsWith('.json'))
if (!file || !existsSync(file)) throw new Error('用法：npx tsx scripts/weekly-review.mts <網站匯出的備份檔.json> [--date YYYY-MM-DD] [--risk 2000] [--max-per-week 3]')
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const today = flag('date') ?? new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
const rules = { riskPerTrade: Number(flag('risk') ?? 2000), maxPerWeek: Number(flag('max-per-week') ?? 3) }

const raw = JSON.parse(readFileSync(file, 'utf8')) as { data?: unknown }
const data = (raw.data ?? raw) as { paperAccounts?: PaperAccount[]; tradingStrategies?: TradingStrategy[]; investmentPolicy?: InvestmentPolicy }
const accounts = data.paperAccounts ?? []
const strategies = data.tradingStrategies ?? []
const policy = { experiment: null, ...data.investmentPolicy } as InvestmentPolicy
if (existsSync('public/data/market-calendar.json')) setClosedDays((JSON.parse(readFileSync('public/data/market-calendar.json', 'utf8')) as { closed: string[] }).closed)

const weeks = accounts.map((a) => accountWeek(a, strategies.find((s) => s.id === a.strategyId), policy, today, rules))
const money = (v: number) => `${Math.round(v).toLocaleString()} 元`
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`)
const from = new Date(Date.parse(today) - 6 * 86_400_000).toISOString().slice(0, 10)
const fills = weeks.flatMap((w) => w.fills.map((f) => ({ ...f, account: w.name })))
const violations = weeks.flatMap((w) => w.violations.map((v) => `${w.name}：${v}`))
const tuition = weeks.filter((w) => w.discretionary).reduce((s, w) => s + Math.min(0, w.pnl), 0)
const experiment = weeks.find((w) => w.experiment)?.experiment ?? null

const lines = [
  `# 每週檢討 ${today}（本週 ${from}～${today}）`,
  '',
  '## 總覽',
  `- 虛擬帳戶 ${weeks.length} 個；本週成交 ${fills.length} 筆；違規 ${violations.length} 項`,
  `- 累計損益合計 ${money(weeks.reduce((s, w) => s + w.pnl, 0))}${weeks.some((w) => w.discretionary) ? `；主觀練習的虛擬學費 ${money(-tuition)}` : ''}`,
  ...(experiment
    ? [`- ${experiment.sleeve.name}：損益 ${money(experiment.pnl)}，目標 +${money(experiment.sleeve.target)}，還可虧 ${money(experiment.room)}${experiment.status !== 'active' ? `（${experiment.reason}）` : ''}`]
    : []),
  '',
  '## 違規',
  ...(violations.length > 0 ? violations.map((v) => `- ${v}`) : ['- 沒有']),
  '',
  '## 各帳戶',
  '| 帳戶 | 策略卡 | 累計損益 | 已實現 | 未實現 | 本週成交 | 執行率（全部） |',
  '|---|---|---|---|---|---|---|',
  ...weeks.map((w) => `| ${w.name} | ${w.strategy}${w.template ? `（${STRATEGY_TEMPLATES[w.template as keyof typeof STRATEGY_TEMPLATES]?.label ?? w.template}）` : ''} | ${money(w.pnl)} | ${money(w.realized)} | ${money(w.unrealized)} | ${w.fills.length} | ${pct(w.rate)} |`),
  '',
  '## 本週成交',
  ...(fills.length > 0
    ? fills.map((f) => `- ${f.date} ${f.account}：${f.side === 'buy' ? '買進' : '賣出'} ${formatSymbol(f.symbol)} ${f.shares.toLocaleString()} 股 @ ${f.price}${f.stopLoss !== undefined ? `，停損 ${f.stopLoss}` : ''}，費用 ${money(f.fee)}；${f.reason || '（沒寫理由）'}`)
    : ['- 沒有']),
  '',
  '## 助手建議的執行紀錄（本週）',
  // Only the accounts with suggestions or fills this week.
  ...((active) => (active.length > 0 ? active.flatMap((w) => [`**${w.name}**`, ...w.draft.map((l) => `- ${l}`), '']) : ['- 本週沒有建議也沒有成交', '']))(
    weeks.filter((w) => w.fills.length > 0 || !w.draft[0]?.startsWith('助手建議 0 筆')),
  ),
  '## 下週要注意的日子',
  ...((list) => (list.length > 0 ? list.map((e) => `- ${e.date} ${e.what}`) : ['- 沒有特別的日子']))(nextWeekEvents(today, experiment?.sleeve.end ?? '')),
  '',
  '## 和 Claude Code 討論',
  '- 這週照做與略過的理由，哪一個是規則的問題、哪一個是自己的問題？',
  '- 下週最想改的一件事是什麼？',
]
mkdirSync('downloads', { recursive: true })
const out = `downloads/weekly-review-${today}.md`
writeFileSync(out, lines.join('\n'))
console.log(`已寫入 ${out}：帳戶 ${weeks.length} 個、本週成交 ${fills.length} 筆、違規 ${violations.length} 項`)
