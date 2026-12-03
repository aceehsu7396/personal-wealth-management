// Run from the project root: node scripts/fundamental-checks/hand2330.mjs
// 附錄 F 第二層「手算 2330 在 2020-09-01」: written from scratch on the raw
// FinMind rows, without the site's functions.
import { readFileSync } from 'node:fs'
const ROOT = process.argv[2] ?? process.cwd()
const load = (ds) => JSON.parse(readFileSync(`${ROOT}/.cache/fundamental/finmind/${ds}/2330.json`, 'utf8'))
const D = '2020-09-01'
const income = load('TaiwanStockFinancialStatements')
const per = load('TaiwanStockPER')
const prices = load('TaiwanStockPrice')
const eps = (q) => income.find((r) => r.date === q && r.type === 'EPS')?.value
// Q2 2020 statements: deadline 2020-08-31 < 2020-09-01, so usable.
const ttm = ['2019-09-30', '2019-12-31', '2020-03-31', '2020-06-30'].reduce((a, q) => a + eps(q), 0)
const ttm3 = ['2016-09-30', '2016-12-31', '2017-03-31', '2017-06-30'].reduce((a, q) => a + eps(q), 0)
const g = Math.min(Math.max(((ttm / ttm3) ** (1 / 3) - 1) * 100, -10), 20)
// Multiples window: five years and 20 days before, up to the day before.
const from = new Date('2015-09-01T00:00:00Z')
from.setUTCDate(from.getUTCDate() - 20)
const pes = per.filter((r) => r.date >= from.toISOString().slice(0, 10) && r.date < D && r.PER > 0).map((r) => r.PER).sort((a, b) => a - b)
const pctl = (p) => {
  const i = (pes.length - 1) * p
  const lo = Math.floor(i)
  return pes[lo] + (pes[Math.ceil(i)] - pes[lo]) * (i - lo)
}
const r2 = (v) => Math.round(v * 100) / 100
const [p20, p50, p80] = [0.2, 0.5, 0.8].map((p) => r2(pctl(p)))
const next = ttm * (1 + g / 100)
const fair = { bear: r2(Math.min(ttm, next) * p20), base: r2(next * p50), bull: r2(next * p80) }
const close = prices.filter((p) => p.date < D).at(-1)
console.log(JSON.stringify({ ttm: r2(ttm), ttm3: r2(ttm3), growth: r2(g), n: pes.length, p20, p50, p80, fair, buyPriceStandard: r2(fair.base * 0.75), prevClose: close }))
