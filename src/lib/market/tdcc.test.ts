import { describe, expect, it } from 'vitest'
import { parseTdcc } from './tdcc'

// Two codes: 9999 with holders in a few brackets, 000218 with none.
const csv = [
  '﻿資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%',
  '20261204,9999,1,500,100000,1.00',
  '20261204,9999,8,40,2000000,9.00',
  '20261204,9999,9,30,3000000,10.00',
  '20261204,9999,12,5,2000000,15.00',
  '20261204,9999,15,2,9000000,65.00',
  '20261204,9999,17,577,16100000,100.00',
  '20261204,000218,1,0,0,0.00',
  '20261204,000218,17,0,0,0.00',
].join('\n')

describe('TDCC shareholding distribution', () => {
  it('sums the brackets of each code and drops codes without holders', () => {
    const week = parseTdcc(csv)
    expect(week.date).toBe('2026-12-04')
    expect(week.stocks).toEqual([{ code: '9999', holders: 577, over1000: 65, over400: 80, upTo50: 10 }])
  })
})
