// The fixed settings of the fundamental backtest, as registered in
// handbook 附錄 F (commit c10b0e1). Changing any of them is a new trial.

export const CACHE_DIR = '.cache/fundamental'
export const BACKTEST_START = '2014-04-01'
export const BACKTEST_END = '2026-11-30'
export const OOS_FRACTION = 0.3
// The list: top 150 listed common stocks by 20-day average trading value;
// a holding outside the top 300 is sold for liquidity.
export const LIST_SIZE = 150
export const LIQUIDITY_RANK = 300
export const LIST_DAYS = 20
export const CAPITAL = 1_000_000
// 證交所 costs, as in every other backtest of the site.
export const FEE_RATE = 0.001425
export const TAX_RATE = 0.003

export const STOCK_DATASETS = [
  'TaiwanStockPrice',
  'TaiwanStockDividend',
  'TaiwanStockPER',
  'TaiwanStockFinancialStatements',
  'TaiwanStockBalanceSheet',
  'TaiwanStockCashFlowsStatement',
  'TaiwanStockMonthRevenue',
] as const
export type StockDataset = (typeof STOCK_DATASETS)[number]

// Far enough back for the first rebalance: a 120-day average, five years
// of multiples, a three-year EPS growth rate and a year of revenue.
export const FINMIND_STARTS: Record<StockDataset, string> = {
  TaiwanStockPrice: '2013-01-01',
  TaiwanStockDividend: '2008-01-01',
  TaiwanStockPER: '2009-01-01',
  TaiwanStockFinancialStatements: '2009-01-01',
  TaiwanStockBalanceSheet: '2011-01-01',
  TaiwanStockCashFlowsStatement: '2009-01-01',
  TaiwanStockMonthRevenue: '2012-01-01',
}
