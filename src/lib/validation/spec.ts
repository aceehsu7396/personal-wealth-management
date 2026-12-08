// The fixed settings of the strategy validation, as registered in
// handbook 附錄 I (commit a5055a0). Changing any of them is a new trial.
// The point-in-time list (U150), period and costs are 附錄 F's.

export { BACKTEST_END, BACKTEST_START, CACHE_DIR, CAPITAL, LIST_SIZE, OOS_FRACTION } from '../fundamental/spec'

// Strategies with the bond or gold ETF start here (00679B listed 2017-01).
export const ETF_MIX_START = '2018-01-02'
export const ETF_MIX = ['TW:0050', 'TW:00679B', 'TW:00635U']
export const DUAL_MOMENTUM = ['TW:0050', 'TW:00679B']
export const ETFS = ['0050', '00679B', '00635U']

// List strategies hold at most 20 names, each bought with 1/20 of equity.
export const SLOTS = 20
export const TRIALS = 15
// 附錄 J adds R1 and R2: the trial count keeps adding up.
export const TRIALS_J = 17

export const ETF_MIX_SUBPERIODS: [string, string][] = [
  ['2018-01-01', '2020-12-31'],
  ['2021-01-01', '2023-12-31'],
  ['2024-01-01', '2026-11-30'],
]

export const VALIDATION_DATASETS = [
  'TaiwanStockPrice',
  'TaiwanStockDividend',
  'TaiwanStockFinancialStatements',
  'TaiwanStockMonthRevenue',
  'TaiwanStockInstitutionalInvestorsBuySell',
  'TaiwanStockMarginPurchaseShortSale',
  'TaiwanDailyShortSaleBalances',
] as const
export type ValidationDataset = (typeof VALIDATION_DATASETS)[number]

// Far enough back for the first decision in 2014-04: a year of volatility
// or momentum, 20 days of flows, and 12 quarters of EPS for the earnings
// surprise (eight year-on-year differences).
export const VALIDATION_STARTS: Record<ValidationDataset, string> = {
  TaiwanStockPrice: '2013-01-01',
  TaiwanStockDividend: '2008-01-01',
  TaiwanStockFinancialStatements: '2010-06-01',
  TaiwanStockMonthRevenue: '2012-01-01',
  TaiwanStockInstitutionalInvestorsBuySell: '2013-01-01',
  TaiwanStockMarginPurchaseShortSale: '2013-01-01',
  TaiwanDailyShortSaleBalances: '2013-01-01',
}
