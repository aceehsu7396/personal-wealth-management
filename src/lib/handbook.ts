// Strategy handbook: the Markdown files under docs/strategy, bundled as raw
// text so the app can render them in place.
const rawDocs = import.meta.glob('../../docs/strategy/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

export interface HandbookDoc {
  slug: string
  fileName: string
  number: string | null
  title: string
  content: string
}

// App page that puts each chapter into practice.
export const CHAPTER_PAGES: Record<string, { to: string; label: string }> = {
  '00': { to: '/journey', label: '行動路線' },
  '01': { to: '/goals', label: '目標與政策' },
  '02': { to: '/goals', label: '目標與政策' },
  '03': { to: '/portfolio', label: '持股與風控' },
  '04': { to: '/portfolio/plans', label: '交易計畫' },
  '05': { to: '/research/market', label: '研究分析・市場' },
  '06': { to: '/research/stocks', label: '研究分析・研究卡（產業分析）' },
  '07': { to: '/research/stocks', label: '研究分析・研究卡' },
  '08': { to: '/portfolio/risk', label: '風險' },
  '09': { to: '/journey', label: '行動路線' },
  '10': { to: '/sim/strategies', label: '模擬交易・範本庫' },
  '11': { to: '/goals', label: '目標與政策・全職準備度' },
  '12': { to: '/settings', label: '設定・載入示範資料' },
  附錄B: { to: '/research/screener', label: '研究分析・選股' },
  附錄C: { to: '/goals', label: '目標與政策' },
  附錄D4: { to: '/sim/compare', label: '模擬交易・比較與回測' },
}

export function slugOf(fileName: string): string {
  if (fileName === 'README.md') return 'index'
  return fileName.split('-')[0]
}

// "# 03 核心配置與定期定額" → number "03", title "核心配置與定期定額".
export function parseTitle(content: string, fileName: string): { number: string | null; title: string } {
  const heading = content.split('\n').find((line) => line.startsWith('# '))
  const text = heading ? heading.slice(2).trim() : fileName.replace(/\.md$/, '')
  const match = /^(\d+[a-z]?)\s+(.+)$/.exec(text)
  return match ? { number: match[1], title: match[2] } : { number: null, title: text }
}

// The handbook in four groups (README 附錄): the chapters; references to
// look things up; research and plans, 附錄 H's overview first; and the raw
// pre-registered records, whose conclusions 附錄 H gathers. An appendix not
// listed is a record.
export type HandbookGroup = 'chapters' | 'reference' | 'research' | 'records'
export const HANDBOOK_GROUPS: { key: HandbookGroup; label: string }[] = [
  { key: 'chapters', label: '本文' },
  { key: 'reference', label: '參考（遇到時再查）' },
  { key: 'research', label: '研究與計畫' },
  { key: 'records', label: '驗證原始紀錄' },
]
const REFERENCE = ['附錄A', '附錄B', '附錄C', '附錄D1', '附錄D2', '附錄D3', '附錄D4', '附錄D5', '附錄E']
const RESEARCH = ['附錄H', '附錄G']

export function groupOf(slug: string): HandbookGroup {
  if (slug === 'index' || /^\d/.test(slug)) return 'chapters'
  if (REFERENCE.includes(slug)) return 'reference'
  if (RESEARCH.includes(slug)) return 'research'
  return 'records'
}

// Within a group: the overview first, then numbered chapters; research
// in the listed order; the rest by slug (e.g. 附錄A, 附錄D1).
function orderKey(slug: string): number {
  if (slug === 'index') return -1
  const research = RESEARCH.indexOf(slug)
  if (research >= 0) return research
  const n = Number.parseInt(slug, 10)
  return Number.isNaN(n) ? 1000 : n
}
const groupRank = (slug: string) => HANDBOOK_GROUPS.findIndex((g) => g.key === groupOf(slug))

export function buildHandbook(files: Record<string, string>): HandbookDoc[] {
  return Object.entries(files)
    .map(([path, content]) => {
      const fileName = path.split('/').pop()!
      const { number, title } = parseTitle(content, fileName)
      return { slug: slugOf(fileName), fileName, number, title, content }
    })
    .sort((a, b) => groupRank(a.slug) - groupRank(b.slug) || orderKey(a.slug) - orderKey(b.slug) || a.slug.localeCompare(b.slug))
}

// The title as the navigation shows it: 「附錄 X 標題」 with one plain
// space, without a record's 「：事先登記與結果」.
export function navTitle(title: string): string {
  return title
    .replace(/^附錄\s*([A-Z]\d?)[\s　]+/, '附錄 $1 ')
    .replace(/：事先登記與結果$/, '')
}

// Maps a relative link between handbook files (e.g. "04-投資組合策略與風險.md")
// to its in-app route. Returns null for anything that is not a handbook file.
export function resolveDocHref(href: string, docs: HandbookDoc[]): string | null {
  if (/^[a-z]+:/i.test(href) || href.startsWith('#')) return null
  const target = decodeURIComponent(href.split('#')[0]).split('/').pop()
  const doc = docs.find((d) => d.fileName === target)
  return doc ? `/handbook/${doc.slug}` : null
}

export const HANDBOOK: HandbookDoc[] = buildHandbook(rawDocs)
