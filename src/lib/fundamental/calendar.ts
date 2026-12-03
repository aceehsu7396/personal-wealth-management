// When each piece of data could have been known (handbook 附錄 F §3).
// A backtest decision on `date` may only use data available before it.

// Statement deadlines, the later financial-industry ones for everyone:
// Q1 5/30, Q2 8/31, Q3 11/29, annual 3/31 of the next year.
export function statementDeadline(quarterEnd: string): string {
  const year = Number(quarterEnd.slice(0, 4))
  switch (quarterEnd.slice(5, 7)) {
    case '03':
      return `${year}-05-30`
    case '06':
      return `${year}-08-31`
    case '09':
      return `${year}-11-29`
    case '12':
      return `${year + 1}-03-31`
    default:
      throw new Error(`不是季底日期：${quarterEnd}`)
  }
}

// A quarter's statements are usable from the trading day after the deadline.
export const statementAvailable = (quarterEnd: string, date: string) => statementDeadline(quarterEnd) < date

// FinMind dates a month's revenue on the first day of the month it is
// announced in; the deadline is the 10th of that month.
export const revenueAvailable = (announcedMonth: string, date: string) => `${announcedMonth.slice(0, 7)}-10` < date

// The quarterly rebalance dates: the first trading day after each
// statement deadline, within [start, end].
export const DEADLINES = ['03-31', '05-30', '08-31', '11-29'] as const

export function rebalanceDates(calendar: string[], start: string, end: string): string[] {
  const out: string[] = []
  const firstYear = Number(start.slice(0, 4)) - 1
  const lastYear = Number(end.slice(0, 4))
  for (let y = firstYear; y <= lastYear; y++) {
    for (const d of DEADLINES) {
      const deadline = `${y}-${d}`
      const day = calendar.find((c) => c > deadline)
      if (day && day >= start && day <= end && !out.includes(day)) out.push(day)
    }
  }
  return out.sort()
}

// The `n` trading days strictly before `date`.
export function daysBefore(calendar: string[], date: string, n: number): string[] {
  const i = calendar.findIndex((c) => c >= date)
  const end = i < 0 ? calendar.length : i
  return calendar.slice(Math.max(0, end - n), end)
}
