// Run from the project root: npx tsx scripts/fundamental-checks/handTop5.mts
// 附錄 F 第二層「手算 2020-09-01 前 5 名」. The raw factors (EPS, ROE,
// gross profit ÷ assets, E/P, 3-month revenue YoY) are recomputed from the
// raw FinMind rows without the site's functions, and so are the
// percentiles and the composite. Only the exclusions (loss, red flags),
// the financial flag and the F-score come from the program.
import { readFileSync, existsSync } from 'node:fs'
const ROOT = process.cwd()
const { createDefaultInvestmentPolicy } = await import(`${ROOT}/src/lib/storage/schema.ts`)
const { prepareSeries } = await import(`${ROOT}/src/lib/fundamental/data.ts`)
const { fundamentalsAt } = await import(`${ROOT}/src/lib/fundamental/pointInTime.ts`)
const { scoreStocks, priceBefore } = await import(`${ROOT}/src/lib/fundamental/hypothesis1.ts`)
const { STOCK_DATASETS } = await import(`${ROOT}/src/lib/fundamental/spec.ts`)

const D = '2020-09-01'
const C = '.cache/fundamental'
const policy = createDefaultInvestmentPolicy()
const L = JSON.parse(readFileSync(`${C}/lists.json`, 'utf8'))
const codes: string[] = L.lists[D].slice(0, 150)
const info = JSON.parse(readFileSync(`${C}/finmind/TaiwanStockInfo/all.json`, 'utf8'))
const industryOf = (code: string) => {
  const rows = info.filter((r: any) => r.stock_id === code)
  return rows.find((r: any) => r.industry_category !== '電子工業')?.industry_category ?? rows[0]?.industry_category ?? ''
}
const load = (ds: string, c: string) => JSON.parse(readFileSync(`${C}/finmind/${ds}/${c}.json`, 'utf8'))
const missing = codes.filter((c) => STOCK_DATASETS.some((ds: string) => !existsSync(`${C}/finmind/${ds}/${c}.json`)))
if (missing.length) throw new Error(`缺資料：${missing.join(' ')}`)

// --- Independent factor values ------------------------------------------
const Q = ['2019-09-30', '2019-12-31', '2020-03-31', '2020-06-30'] // Q2 2020 deadline 8/31 < 9/1
const val = (rows: any[], date: string, ...types: string[]) => {
  for (const t of types) {
    const r = rows.find((x) => x.date === date && x.type === t)
    if (r) return Number(r.value)
  }
  return null
}
function independent(code: string) {
  const inc = load('TaiwanStockFinancialStatements', code)
  const bal = load('TaiwanStockBalanceSheet', code)
  const sum = (...types: string[]) => {
    const xs = Q.map((q) => val(inc, q, ...types))
    return xs.every((x) => x !== null) ? (xs as number[]).reduce((a, b) => a + b, 0) : null
  }
  const eps = sum('EPS')
  const ni = sum('EquityAttributableToOwnersOfParent', 'IncomeAfterTaxes', 'IncomeAfterTax')
  const gp = sum('GrossProfit')
  const eq = val(bal, '2020-06-30', 'EquityAttributableToOwnersOfParent', 'Equity')
  const eqPrev = val(bal, '2019-06-30', 'EquityAttributableToOwnersOfParent', 'Equity') ?? eq
  const assets = val(bal, '2020-06-30', 'TotalAssets')
  const price = load('TaiwanStockPrice', code).filter((p: any) => p.date < D && p.close > 0).at(-1)?.close ?? null
  // Revenue announced in a month is usable after the 10th of that month.
  const rev = load('TaiwanStockMonthRevenue', code).filter((r: any) => `${r.date.slice(0, 7)}-10` < D && r.revenue > 0)
  const byM = new Map<number, number>(rev.map((r: any) => [r.revenue_year * 12 + r.revenue_month - 1, r.revenue]))
  const last = Math.max(...byM.keys())
  const yoy = (m: number) => (byM.has(m) && byM.get(m - 12) ? (byM.get(m)! / byM.get(m - 12)! - 1) * 100 : null)
  const ys = [yoy(last), yoy(last - 1), yoy(last - 2)]
  return {
    eps,
    roe: ni !== null && eq !== null ? (ni / ((eq + eqPrev!) / 2)) * 100 : null,
    gpa: gp !== null && assets ? gp / assets : null,
    ep: eps !== null && price ? eps / price : null,
    rev: ys.every((y) => y !== null) ? (ys as number[]).reduce((a, b) => a + b, 0) / 3 : null,
    price,
    revMonth: `${Math.floor(last / 12)}-${(last % 12) + 1}`,
  }
}

// --- Program values -------------------------------------------------------
const series = new Map<string, any>()
const raws = new Map<string, any>()
for (const c of codes) {
  const raw = {
    code: c, industry: industryOf(c), prices: load('TaiwanStockPrice', c), dividends: load('TaiwanStockDividend', c), per: load('TaiwanStockPER', c),
    income: load('TaiwanStockFinancialStatements', c), balance: load('TaiwanStockBalanceSheet', c), cashflow: load('TaiwanStockCashFlowsStatement', c), revenue: load('TaiwanStockMonthRevenue', c),
  }
  raws.set(c, raw)
  series.set(c, prepareSeries(raw))
}
const rows = codes.map((c) => {
  const f = fundamentalsAt(raws.get(c), D, priceBefore(series.get(c), D), policy)
  const h = f?.health
  const excluded = !h ? '資料不足' : h.epsTtm === null || h.epsTtm <= 0 ? '虧損' : h.redFlags.length ? '紅旗' : null
  return { code: c, excluded, financial: !!h?.isFinancial, fscore: h?.fScore?.score ?? null, prog: { roe: h?.roe ?? null, gpa: f?.grossProfitability ?? null, eps: h?.epsTtm ?? null, rev: f?.revenueYoy3 ?? null, quarter: f?.quarter }, ind: independent(c) }
})

// Compare raw factors.
const close = (a: number | null, b: number | null) => (a === null && b === null) || (a !== null && b !== null && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)))
const diffs = rows.filter((r) => !r.excluded).flatMap((r) =>
  (['roe', 'eps', 'rev'] as const).concat(r.financial ? [] : ['gpa' as any]).filter((k) => !close(r.prog[k], (r.ind as any)[k])).map((k) => `${r.code} ${k} 程式 ${r.prog[k]} 手算 ${(r.ind as any)[k]}（季別 ${r.prog.quarter}）`),
)

// Independent percentiles: rank with ties averaged, scaled 0–100.
function pctl(xs: (number | null)[]) {
  const idx = xs.map((v, i) => [v, i] as const).filter(([v]) => v !== null) as [number, number][]
  idx.sort((a, b) => a[0] - b[0])
  const out: (number | null)[] = xs.map(() => null)
  const n = idx.length
  idx.forEach(([v], k) => {
    const lo = idx.findIndex(([w]) => w === v)
    let hi = lo
    while (hi + 1 < n && idx[hi + 1][0] === v) hi++
    out[idx[k][1]] = n === 1 ? 50 : ((lo + hi) / 2 / (n - 1)) * 100
  })
  return out
}
const el = rows.filter((r) => !r.excluded)
const P = {
  roe: pctl(el.map((r) => r.ind.roe)),
  gpa: pctl(el.map((r) => (r.financial ? null : r.ind.gpa))),
  fs: pctl(el.map((r) => (r.financial ? null : r.fscore))),
  ep: pctl(el.map((r) => r.ind.ep)),
  rev: pctl(el.map((r) => r.ind.rev)),
}
const avg = (xs: (number | null)[]) => {
  const ys = xs.filter((x): x is number => x !== null)
  return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : null
}
const scored = el
  .map((r, i) => {
    const quality = r.financial ? P.roe[i] : P.roe[i] === null ? null : avg([P.roe[i], P.gpa[i], P.fs[i]])
    const parts = [quality, P.ep[i], P.rev[i]]
    return { code: r.code, quality, value: P.ep[i], revenue: P.rev[i], composite: parts.every((x) => x !== null) ? avg(parts) : null, r }
  })
  .filter((s) => s.composite !== null)
  .sort((a, b) => b.composite! - a.composite! || a.code.localeCompare(b.code))

const program = scoreStocks({ series, lists: L.lists, rebalances: L.rebalances, policy, cache: new Map() }, codes, D, ['quality', 'value', 'revenue'])
  .filter((s: any) => Number.isFinite(s.rank))
  .sort((a: any, b: any) => a.rank - b.rank)

const f1 = (v: number | null) => (v === null ? '—' : v.toFixed(1))
console.log(`名單 ${codes.length} 檔，可排名 ${el.length} 檔（排除 ${rows.length - el.length}：${rows.filter((r) => r.excluded).map((r) => `${r.code}${r.excluded}`).join('、')}）`)
console.log(`原始數值不一致 ${diffs.length} 筆`, diffs.slice(0, 20))
console.log('手算前 5：')
for (const s of scored.slice(0, 5)) {
  const i = s.r.ind
  console.log(`  ${s.code} 品質 ${f1(s.quality)} 合理價 ${f1(s.value)} 營收 ${f1(s.revenue)} 綜合 ${f1(s.composite)} ｜ EPS ${i.eps?.toFixed(2)} 價 ${i.price} E/P ${((i.ep ?? 0) * 100).toFixed(2)}% ROE ${i.roe?.toFixed(2)}% GP/A ${i.gpa?.toFixed(3)} F ${s.r.fscore} 營收YoY3 ${i.rev?.toFixed(1)}%（到 ${i.revMonth}）`)
}
console.log('程式前 5：', program.slice(0, 5).map((s: any) => `${s.rank}.${s.code} ${f1(s.composite)}`).join('  '))
const same = program.slice(0, 20).every((s: any, k: number) => s.code === scored[k].code && Math.abs(s.composite - scored[k].composite!) < 1e-9)
console.log('前 20 名與綜合分數完全一致：', same)
