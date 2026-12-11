import { describe, expect, it } from 'vitest'
import { buildHandbook, groupOf, HANDBOOK, navTitle, parseTitle, resolveDocHref, slugOf } from './handbook'

describe('slugOf / parseTitle', () => {
  it('derives slugs and titles from file names and headings', () => {
    expect(slugOf('README.md')).toBe('index')
    expect(slugOf('01-第一步-財務地基.md')).toBe('01')
    expect(slugOf('附錄A-方法論對照.md')).toBe('附錄A')
    expect(parseTitle('# 03 財務與價值評估\n', 'x.md')).toEqual({ number: '03', title: '財務與價值評估' })
    expect(parseTitle('# 個人長期策略投資手冊', 'README.md')).toEqual({ number: null, title: '個人長期策略投資手冊' })
  })
})

describe('buildHandbook', () => {
  it('orders the overview first, then numbered chapters, then appendices', () => {
    const docs = buildHandbook({
      'x/02-b.md': '# 02 B',
      'x/附錄D1-y.md': '# 附錄D1 Y',
      'x/附錄A-z.md': '# 附錄A Z',
      'x/README.md': '# 總覽',
      'x/00-a.md': '# 00 A',
    })
    expect(docs.map((d) => d.slug)).toEqual(['index', '00', '02', '附錄A', '附錄D1'])
  })

  it('groups the appendices: references, then research with the overview first, then records', () => {
    const docs = buildHandbook({
      'x/附錄I-r.md': '# 附錄 I　R',
      'x/附錄G-p.md': '# 附錄 G　P',
      'x/附錄H-o.md': '# 附錄 H　O',
      'x/附錄F-f.md': '# 附錄 F　F',
      'x/附錄E-e.md': '# 附錄E E',
      'x/01-a.md': '# 01 A',
    })
    expect(docs.map((d) => d.slug)).toEqual(['01', '附錄E', '附錄H', '附錄G', '附錄F', '附錄I'])
    expect(['index', '10', '附錄C', '附錄D4', '附錄H', '附錄G', '附錄F', '附錄Q', '附錄Z'].map(groupOf)).toEqual(['chapters', 'chapters', 'reference', 'reference', 'research', 'research', 'records', 'records', 'records'])
  })

  it('shortens titles for the navigation', () => {
    expect(navTitle('附錄 I　交易策略驗證：事先登記與結果')).toBe('附錄 I 交易策略驗證')
    expect(navTitle('附錄A 方法論對照')).toBe('附錄 A 方法論對照')
    expect(navTitle('附錄D1 方法論詳解：投資政策與總經')).toBe('附錄 D1 方法論詳解：投資政策與總經')
    expect(navTitle('核心配置與定期定額')).toBe('核心配置與定期定額')
  })
})

describe('resolveDocHref', () => {
  const docs = buildHandbook({ 'x/04-投資組合策略與風險.md': '# 04 組合' })

  it('maps relative and URL-encoded handbook links to in-app routes', () => {
    expect(resolveDocHref('04-投資組合策略與風險.md', docs)).toBe('/handbook/04')
    expect(resolveDocHref(encodeURI('04-投資組合策略與風險.md') + '#6', docs)).toBe('/handbook/04')
  })

  it('leaves external and unknown links alone', () => {
    expect(resolveDocHref('https://fred.stlouisfed.org', docs)).toBeNull()
    expect(resolveDocHref('#section', docs)).toBeNull()
    expect(resolveDocHref('missing.md', docs)).toBeNull()
  })
})

describe('HANDBOOK', () => {
  it('bundles every strategy document and every internal link resolves', () => {
    expect(HANDBOOK.map((d) => d.slug)).toEqual([
      'index', '00', '01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '附錄A', '附錄B', '附錄C',
      '附錄D1', '附錄D2', '附錄D3', '附錄D4', '附錄D5', '附錄E', '附錄H', '附錄G', '附錄F', '附錄I', '附錄J', '附錄K', '附錄L', '附錄M', '附錄N', '附錄O', '附錄P', '附錄Q',
    ])
    for (const doc of HANDBOOK) {
      for (const [, href] of doc.content.matchAll(/\]\(([^)]+\.md[^)]*)\)/g)) {
        expect(resolveDocHref(href, HANDBOOK), `${doc.fileName} → ${href}`).not.toBeNull()
      }
    }
  })
})
