// The week's 集保戶股權分散表 (TDCC open data; only the latest week is
// public), summarised per code and saved as <dir>/<YYYY-MM-DD>.json, once
// per week (handbook 附錄 N §7). The weekly workflow keeps the files on the
// tdcc-history branch.
//
//   npx tsx scripts/tdcc-snapshot.mts [dir]   # default .cache/tdcc
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { parseTdcc } from '../src/lib/market/tdcc.ts'

const dir = process.argv[2] ?? '.cache/tdcc'
const res = await fetch('https://opendata.tdcc.com.tw/getOD.ashx?id=1-5', { headers: { 'User-Agent': 'Mozilla/5.0 (personal-wealth-management data job)' } })
if (!res.ok) throw new Error(`集保公開資料：HTTP ${res.status}`)
const week = parseTdcc(await res.text())
if (!week.date || week.stocks.length < 1000) throw new Error(`集保公開資料不完整：${week.date || '沒有日期'}，${week.stocks.length} 檔`)
const path = `${dir}/${week.date}.json`
if (existsSync(path)) {
  console.log(`已有 ${path}，略過`)
} else {
  mkdirSync(dir, { recursive: true })
  const fields = ['code', 'holders', 'over1000', 'over400', 'upTo50'] as const
  writeFileSync(path, JSON.stringify({ date: week.date, fields, rows: week.stocks.map((s) => fields.map((f) => s[f])) }))
  console.log(`已寫入 ${path}：${week.stocks.length} 檔`)
}
