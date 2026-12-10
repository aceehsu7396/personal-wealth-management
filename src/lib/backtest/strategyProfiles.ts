import type { LibraryTemplate, RegimeKey } from '../storage/schema'
import regimeFit from './regimeFit.json'

// What each built-in template is for and what the validation found
// (handbook 附錄 I and 附錄 J), so the library can say which strategy to
// pick and how it behaved in each market regime.

export type Purpose = '少賠' | '多賺' | '基準' | '主觀'
export type ValidationStatus = '有效' | '未通過' | '未驗證' | '基準'
export type Fit = '適合' | '中性' | '不適合' | '樣本少'

export interface StrategyProfile {
  // Unknown for the trader's own templates.
  purpose?: Purpose
  status: ValidationStatus
  // The validated trial (附錄 I or J) the regime table comes from.
  trial?: string
  // False when the trial is the same rule with other parameters or symbols.
  exact?: boolean
  // Under the forward observation of handbook 附錄 K (paper accounts of it
  // are an observation group, not a control group).
  observing?: boolean
  basis: string
}

export interface RegimeCell {
  days: number
  annual: number | null
  benchAnnual: number | null
  fit: Fit
}

export interface RegimeRow {
  label: string
  conclusion: string
  bench: string
  cells: Record<RegimeKey, RegimeCell>
}

export const REGIME_FIT = regimeFit as unknown as { source: string; period: string; rows: Record<string, RegimeRow> }

const failed = (trial: string, exact: boolean, purpose: Purpose, basis: string): StrategyProfile => ({ purpose, status: '未通過', trial, exact, basis })

// Keyed by the library entry's `builtIn`.
export const STRATEGY_PROFILES: Record<string, StrategyProfile> = {
  // Starters.
  'low-vol-top10': { purpose: '少賠', status: '有效', trial: 'S3', exact: true, basis: '附錄 I S3：靠少賠通過，樣本外回撤 −12.5%（名單全買 −39.5%），年化 18.9%（35.6%）' },
  'tw50-200d-filter': { ...failed('S2', true, '少賠', '附錄 I S2：樣本外年化 35.5% 低於持有 0050 的 39.7%，回撤也沒小到 2/3'), observing: true },
  'leveraged-200d': failed('S2', false, '多賺', '同規則的 0050 版本（附錄 I S2）未通過；正 2 版本沒有驗證，只當休假實驗部位'),
  'tw50-120d-filter': failed('S2', false, '少賠', '同類的 200 日線版本（附錄 I S2）未通過；120 日線沒有單獨驗證'),
  'tw50-trend': failed('S4', false, '少賠', '同規則的個股版本（附錄 I S4，20／120 日）未通過'),
  'etf-dual-momentum': failed('S7', false, '多賺', '同類的雙動能（附錄 I S7）只換手 6 次、未通過'),
  'turtle-breakout': failed('S5', false, '多賺', '同規則的個股版本（附錄 I S5）未通過：扣掉運氣後機率 0.807'),
  'bluechip-rsi': { purpose: '多賺', status: '未通過', basis: '附錄 H 第三級：RSI(2) 先前測過，結果不好' },
  'bluechip-chip-flow': failed('S1', false, '少賠', '同規則的名單版本（附錄 I S1）未通過：只在最近一段勝出'),
  'tsmc-trend': failed('S4', false, '多賺', '同類的均線交叉（附錄 I S4）未通過'),
  'screener-momentum': { purpose: '主觀', status: '未驗證', basis: '主觀選股不能回測；同類的 12-1 動能（附錄 I S8）未通過' },
  'value-growth': { purpose: '主觀', status: '未驗證', basis: '主觀選股不能回測；基本面只當濾網（附錄 F）' },
  'dca-benchmark': { purpose: '基準', status: '基準', basis: '比較基準，不需要優勢' },
  // The registered versions of 附錄 I.
  'v-momentum-12-1': failed('S8', true, '多賺', '附錄 I S8：樣本外年化 19.4%，回撤 −53.2%'),
  'v-multi-asset-trend': failed('S10', true, '少賠', '附錄 I S10：回撤 −14.5%，差一點達到 −14.8% 的門檻'),
  'v-risk-parity': failed('S11', true, '少賠', '附錄 I S11：夏普 1.36，略低於 1.38'),
  'v-trust-flow': failed('S12', true, '多賺', '附錄 I S12：樣本外和名單全買相同，回撤更大'),
  'v-revenue-drift': { ...failed('S13', true, '多賺', '附錄 I S13：報酬與子期間都勝出，但扣掉運氣後機率 0.851；回撤 −51%'), observing: true },
  'v-earnings-drift': { ...failed('S14', true, '多賺', '附錄 I S14：報酬與子期間都勝出，但扣掉運氣後機率 0.914；回撤 −52%'), observing: true },
  'v-dual-surprise': { purpose: '多賺', status: '未通過', basis: '附錄 L L3：報酬與三段子期間都勝出，但扣掉運氣後機率 0.855；回撤 −47%' },
  'v-low-vol-momentum': { purpose: '少賠', status: '未通過', basis: '附錄 Q Q2：少賠勝過名單全買、三段子期間都通過，但扣掉運氣後機率 0.946（24 個試驗）；回撤比低波動前 10 深約 10 個百分點' },
  'v-ma-margin-filter': failed('F1', true, '少賠', '附錄 I F1：比不加濾網好，但扣掉運氣後機率 0.698'),
  'v-ma-short-filter': failed('F2', true, '少賠', '附錄 I F2：只比不加濾網多 0.3 個百分點'),
  // The comparison set.
  'compare:ma_cross': failed('S4', false, '多賺', '同類的均線交叉（附錄 I S4）未通過'),
  'compare:ma_200': { ...failed('S2', true, '少賠', '附錄 I S2 未通過'), observing: true },
  'compare:donchian': failed('S5', false, '多賺', '同規則的個股版本（附錄 I S5）未通過'),
  'compare:rsi_reversion': { purpose: '多賺', status: '未通過', basis: '附錄 H 第三級：RSI(2) 先前測過，結果不好' },
  'compare:chip_flow': failed('S1', false, '少賠', '同規則的名單版本（附錄 I S1）未通過'),
  'compare:buy_hold': { purpose: '基準', status: '基準', basis: '比較基準' },
  'compare:dca': { purpose: '基準', status: '基準', basis: '比較基準' },
  // The weekly set.
  'weekly:weekly_ma': failed('S6', false, '多賺', '同規則的名單版本（附錄 I S6）未通過：三段子期間都輸'),
  'weekly:weekly_breakout': { purpose: '多賺', status: '未驗證', basis: '沒有驗證；同類的日線唐奇安（附錄 I S5）未通過' },
  'weekly:weekly_rotation': { purpose: '多賺', status: '未驗證', basis: '沒有驗證；同類的 12-1 動能（附錄 I S8）未通過' },
  'weekly:weekly_pullback': { purpose: '多賺', status: '未驗證', basis: '沒有驗證' },
}

const MINE: StrategyProfile = { status: '未驗證', basis: '你新增的範本，還沒有經過事先登記的驗證' }

export function profileOf(t: Pick<LibraryTemplate, 'builtIn'>): StrategyProfile {
  return (t.builtIn && STRATEGY_PROFILES[t.builtIn]) || MINE
}

// The profile of a comparison entry, by its library key (a starter's id,
// or a comparison or weekly template's key); a key of the trader's own is
// unvalidated.
export function profileOfKey(key: string): StrategyProfile {
  return STRATEGY_PROFILES[key] ?? STRATEGY_PROFILES[`compare:${key}`] ?? STRATEGY_PROFILES[`weekly:${key}`] ?? MINE
}

export const failedKey = (key: string) => profileOfKey(key).status === '未通過'

export function regimeRowOf(p: StrategyProfile): RegimeRow | null {
  return p.trial ? (REGIME_FIT.rows[p.trial] ?? null) : null
}
