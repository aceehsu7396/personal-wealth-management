// The 集保 weekly shareholding distribution (集保戶股權分散表, TDCC open
// data id 1-5): only the latest week is public, so a weekly job keeps a
// summary of each week (handbook 附錄 N §7). Levels 1–15 are holding
// brackets in shares; 16 is an adjustment row; 17 the total.

export interface HolderSummary {
  code: string
  // Holders in all.
  holders: number
  // Share of the depository's stock held by holders of more than 1,000
  // lots (level 15), more than 400 lots (levels 12–15), and 50 lots or
  // fewer (levels 1–8), in %.
  over1000: number
  over400: number
  upTo50: number
}

export interface TdccWeek {
  date: string
  stocks: HolderSummary[]
}

// The CSV: 資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%
export function parseTdcc(csv: string): TdccWeek {
  const rows = csv.replace(/^﻿/, '').split(/\r?\n/).slice(1).filter((l) => l.trim())
  const byCode = new Map<string, HolderSummary>()
  let date = ''
  for (const line of rows) {
    const [d, rawCode, rawLevel, people, , pct] = line.split(',')
    const code = rawCode.trim()
    const level = Number(rawLevel)
    const share = Number(pct)
    if (!code || !Number.isFinite(level) || !Number.isFinite(share)) continue
    date ||= `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
    const s = byCode.get(code) ?? { code, holders: 0, over1000: 0, over400: 0, upTo50: 0 }
    if (level === 15) s.over1000 += share
    if (level >= 12 && level <= 15) s.over400 += share
    if (level >= 1 && level <= 8) s.upTo50 += share
    if (level === 17) s.holders = Number(people)
    byCode.set(code, s)
  }
  const round = (v: number) => Math.round(v * 100) / 100
  const stocks = [...byCode.values()]
    // A code with no holders is listed with empty rows: left out.
    .filter((s) => s.holders > 0)
    .map((s) => ({ ...s, over1000: round(s.over1000), over400: round(s.over400), upTo50: round(s.upTo50) }))
    .sort((a, b) => a.code.localeCompare(b.code))
  return { date, stocks }
}
