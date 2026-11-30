import type { Holding, InvestmentPolicy, StockThesis } from '../storage/schema'
import type { ThesisEvaluation } from '../calculations/thesisScoring'
import type { MacroAssessment } from '../calculations/macroRegime'
import { STANCE_LABELS } from '../calculations/macroRegime'
import type { TechnicalSnapshot } from './technical'
import type { ChipSnapshot } from './chips'
import { OVERALL_LABELS } from './rating'

// Entry and exit advice for a research card (handbook chapter 07 §2.6):
// price levels from the fair values (chapter 08 §2.3 tranches), trend and
// momentum from the daily prices, plus the month's macro stance and the
// position already held. Everything is computed; nothing is typed in.

export type SignalAction = 'buy' | 'add' | 'hold' | 'trim' | 'exit' | 'wait' | 'avoid' | 'review'
export type SignalTone = 'bull' | 'bear' | 'neutral'

export const ACTION_LABELS: Record<SignalAction, string> = {
  buy: '買進',
  add: '加碼',
  hold: '續抱',
  trim: '減碼',
  exit: '出清',
  wait: '等待',
  avoid: '不建議',
  review: '需要複查',
}

// Actions on a held position that ask for attention.
export const EXIT_ALERT_ACTIONS: SignalAction[] = ['trim', 'exit', 'review']

export interface ObservedSignal {
  key: string
  tone: SignalTone
  label: string
  detail: string
  // Chip (籌碼) signals are listed under their own heading.
  group?: 'chips'
}

export interface PriceLevel {
  key: 'batch1' | 'batch2' | 'batch3' | 'trim' | 'exit' | 'stop'
  label: string
  price: number
  // Distance from the current price (%); negative = below it.
  distancePercent: number
}

export interface SignalReport {
  action: SignalAction
  headline: string
  reasons: string[]
  levels: PriceLevel[]
  signals: ObservedSignal[]
  stopLoss: number | null
  // Shares for the next batch (stocks, new or added positions only).
  suggestedShares: number | null
  sizingNote: string | null
  held: boolean
  heldShares: number | null
  asOf: string | null
}

export interface HeldPosition {
  shares: number
  avgCost: number
  // Share of the whole portfolio (%).
  weightPercent: number
}

export interface SignalInput {
  thesis: StockThesis
  evaluation: ThesisEvaluation
  macro: MacroAssessment | null
  holding: HeldPosition | null
  totalValueTwd: number
  policy: InvestmentPolicy
}

export const STOP_ATR_MULTIPLE = 2.5
export const EXIT_PREMIUM = 1.2
export const BATCH2_DISCOUNT = 0.9
const TRANCHES = 3

const round2 = (v: number) => Math.round(v * 100) / 100
const pct = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`
const gap = (from: number, to: number) => ((to - from) / from) * 100

// The held position for a card: every holding with the same ticker.
export function heldPositionOf(ticker: string, holdings: Holding[], totalValueTwd: number, fxUsdTwd: number): HeldPosition | null {
  const code = ticker.trim().toUpperCase()
  const matches = holdings.filter((h) => h.ticker.trim().toUpperCase().replace(/\.TWO?$/, '') === code && h.shares > 0)
  if (matches.length === 0) return null
  const shares = matches.reduce((a, h) => a + h.shares, 0)
  const cost = matches.reduce((a, h) => a + h.shares * h.avgCost, 0)
  const value = matches.reduce((a, h) => a + h.shares * h.currentPrice * (h.currency === 'USD' ? fxUsdTwd : 1), 0)
  return { shares, avgCost: cost / shares, weightPercent: totalValueTwd > 0 ? (value / totalValueTwd) * 100 : 0 }
}

export function stopLossOf(t: TechnicalSnapshot | null | undefined): number | null {
  if (!t?.atr14) return null
  const stop = t.close - STOP_ATR_MULTIPLE * t.atr14
  return stop > 0 ? round2(stop) : null
}

export function technicalSignals(t: TechnicalSnapshot): ObservedSignal[] {
  const out: ObservedSignal[] = []
  if (t.sma120 !== null) {
    const above = t.close > t.sma120
    const arranged = t.sma20 === null ? '' : t.sma20 > t.sma120 ? '，20 日線在 120 日線之上' : '，20 日線在 120 日線之下'
    out.push({
      key: 'trend',
      tone: above && (t.sma20 ?? t.close) > t.sma120 ? 'bull' : !above && (t.sma20 ?? t.close) < t.sma120 ? 'bear' : 'neutral',
      label: above ? '站上 120 日線（中期趨勢）' : '跌破 120 日線（中期趨勢）',
      detail: `120 日線 ${t.sma120}${arranged}`,
    })
  }
  if (t.cross === 'golden') out.push({ key: 'cross', tone: 'bull', label: '黃金交叉', detail: '近 5 日 20 日線向上穿越 120 日線' })
  if (t.cross === 'death') out.push({ key: 'cross', tone: 'bear', label: '死亡交叉', detail: '近 5 日 20 日線向下穿越 120 日線' })
  if (t.sma200 !== null) {
    const above = t.close > t.sma200
    out.push({
      key: 'longTrend',
      tone: above ? 'bull' : 'bear',
      label: above ? '站上 200 日線（長期多頭）' : '跌破 200 日線（長期轉弱）',
      detail: `200 日線 ${t.sma200}，現價${pct(gap(t.sma200, t.close))}`,
    })
  }
  if (t.high55 !== null && t.close > t.high55) {
    out.push({ key: 'breakout', tone: 'bull', label: '創 55 日新高', detail: `突破前高 ${t.high55}` })
  } else if (t.low20 !== null && t.close < t.low20) {
    out.push({ key: 'breakout', tone: 'bear', label: '跌破 20 日低點', detail: `前低 ${t.low20}，短線仍在破底` })
  }
  if (t.rsi14 !== null) {
    const longUp = t.sma200 !== null && t.close > t.sma200
    if (t.rsi14 < 30) {
      out.push({
        key: 'rsi',
        tone: longUp ? 'bull' : 'neutral',
        label: `RSI ${t.rsi14.toFixed(0)}：超賣`,
        detail: longUp ? '長期多頭中的回檔，常是分批買點' : '長期趨勢偏空，超賣可能持續',
      })
    } else if (t.rsi14 > 70) {
      out.push({ key: 'rsi', tone: 'bear', label: `RSI ${t.rsi14.toFixed(0)}：超買`, detail: '短線漲多，追價風險較高' })
    } else {
      out.push({ key: 'rsi', tone: 'neutral', label: `RSI ${t.rsi14.toFixed(0)}：中性`, detail: '介於 30～70' })
    }
  }
  const w = t.weekly
  if (w && w.sma10w !== null && w.sma30w !== null) {
    const up = w.sma10w > w.sma30w && w.sma30wRising === true
    const down = w.sma10w < w.sma30w && w.sma30wRising === false
    const parts = [
      `10 週線 ${w.sma10w}${w.sma10w > w.sma30w ? '在' : '低於'} 30 週線 ${w.sma30w}，30 週線${w.sma30wRising ? '向上' : '走平或向下'}`,
      w.rsi3w !== null ? `週 RSI(3) ${w.rsi3w.toFixed(0)}` : null,
      w.high20w !== null ? (t.close > w.high20w ? `已突破前 20 週高點 ${w.high20w}` : `離前 20 週高點 ${w.high20w} 還差 ${pct(gap(t.close, w.high20w))}`) : null,
    ]
    out.push({
      key: 'weekly',
      tone: up ? 'bull' : down ? 'bear' : 'neutral',
      label: up ? '週線多頭（週頻）' : down ? '週線空頭（週頻）' : '週線整理（週頻）',
      detail: parts.filter(Boolean).join('；'),
    })
  }
  if (t.ret12m !== null || t.ret6m !== null) {
    const main = t.ret12m ?? t.ret6m!
    const parts = [t.ret6m !== null ? `近 6 個月 ${pct(t.ret6m)}` : null, t.ret12m !== null ? `近 12 個月 ${pct(t.ret12m)}` : null]
    out.push({
      key: 'momentum',
      tone: main > 0 && (t.ret6m ?? 0) >= 0 ? 'bull' : main < 0 && (t.ret6m ?? 0) <= 0 ? 'bear' : 'neutral',
      label: main >= 0 ? '動能向上' : '動能向下',
      detail: parts.filter(Boolean).join('，'),
    })
  }
  return out
}

// Foreign ownership moving by at least this many points over 60 days.
const RATIO_MOVE_POINTS = 0.5
// Margin balance moving by at least this much over 20 days (%).
const MARGIN_MOVE_PERCENT = 10

const lotsText = (n: number) => `${n > 0 ? '買超' : '賣超'} ${Math.abs(n).toLocaleString('zh-TW')} 張`

// Observed chip signals (handbook chapter 10 §1.2). They barely predict
// returns, so they never change the action, only inform it.
export function chipSignals(c: ChipSnapshot): ObservedSignal[] {
  const out: ObservedSignal[] = []
  if (c.foreign20 !== 0) {
    const share = c.foreign20OfVolume !== null ? `，占成交量 ${Math.abs(c.foreign20OfVolume)}%` : ''
    const streak = Math.abs(c.foreignStreak) >= 3 ? `，連續 ${Math.abs(c.foreignStreak)} 日${c.foreignStreak > 0 ? '買超' : '賣超'}` : ''
    out.push({
      key: 'foreign',
      group: 'chips',
      tone: c.foreign20 > 0 ? 'bull' : 'bear',
      label: `外資近 20 日${c.foreign20 > 0 ? '買超' : '賣超'}`,
      detail: `${lotsText(c.foreign20)}${share}${streak}；近 60 日${lotsText(c.foreign60)}`,
    })
  }
  if (c.trust20 !== 0) {
    out.push({
      key: 'trust',
      group: 'chips',
      tone: c.trust20 > 0 ? 'bull' : 'bear',
      label: `投信近 20 日${c.trust20 > 0 ? '買超' : '賣超'}`,
      detail: `${lotsText(c.trust20)}；近 60 日${lotsText(c.trust60)}`,
    })
  }
  if (c.foreignRatio !== null && c.foreignRatioChange60 !== null) {
    const move = c.foreignRatioChange60
    out.push({
      key: 'foreignRatio',
      group: 'chips',
      tone: move >= RATIO_MOVE_POINTS ? 'bull' : move <= -RATIO_MOVE_POINTS ? 'bear' : 'neutral',
      label: `外資持股 ${c.foreignRatio.toFixed(1)}%`,
      detail: `近 60 日${move >= 0 ? '增加' : '減少'} ${Math.abs(move).toFixed(2)} 個百分點`,
    })
  }
  if (c.marginChange20 !== null) {
    const big = Math.abs(c.marginChange20) >= MARGIN_MOVE_PERCENT
    out.push({
      key: 'margin',
      group: 'chips',
      tone: 'neutral',
      label: big ? `融資 20 日${c.marginChange20 > 0 ? '大增' : '大減'} ${Math.abs(c.marginChange20)}%` : `融資 20 日 ${c.marginChange20 > 0 ? '+' : ''}${c.marginChange20}%`,
      detail: `${c.shortMarginRatio !== null && c.shortMarginRatio >= 0.1 ? `券資比 ${c.shortMarginRatio}%；` : ''}實測融資增加並不偏空，只用來看散戶參與程度`,
    })
  }
  return out
}

function macroSignal(macro: MacroAssessment | null): ObservedSignal {
  if (!macro) return { key: 'macro', tone: 'neutral', label: '尚無本月總經判斷', detail: '到市場頁取得富邦總經觀點後會自動帶入' }
  const tone: SignalTone = !macro.satelliteNewPositionsAllowed
    ? 'bear'
    : macro.stance === 'tailwind' || macro.stance === 'strong_tailwind' || macro.stance === 'panic_opportunity'
      ? 'bull'
      : 'neutral'
  return { key: 'macro', tone, label: `總經：${STANCE_LABELS[macro.stance]}`, detail: macro.actionNote }
}

function fundamentalSignals(thesis: StockThesis, evaluation: ThesisEvaluation): ObservedSignal[] {
  const out: ObservedSignal[] = []
  const flags = thesis.auto?.stock?.redFlags ?? []
  if (flags.length > 0) {
    out.push({ key: 'redFlags', tone: 'bear', label: '財報紅旗', detail: flags.map((f) => f.label).join('、') })
  }
  const overall = evaluation.rating?.overall
  if (overall === 'weak') out.push({ key: 'rating', tone: 'bear', label: '觀察評等偏弱', detail: '多數體檢面向未達標' })
  if (overall === 'strong') out.push({ key: 'rating', tone: 'bull', label: '觀察評等體質佳', detail: '多數體檢面向達標' })
  return out
}

// The three buy batches, highest first. Usually buy price → 10% lower →
// bear value, but a wide margin of safety can put the bear value higher.
export function tranchesOf(buyPrice: number, bear: number): { price: number; source: string }[] {
  return [
    { price: buyPrice, source: '買進價' },
    { price: buyPrice * BATCH2_DISCOUNT, source: '買進價再跌 10%' },
    { price: bear, source: '悲觀合理價' },
  ]
    .filter((t) => t.price > 0)
    .sort((a, b) => b.price - a.price)
}

function stockLevels(price: number, evaluation: ThesisEvaluation, thesis: StockThesis, stop: number | null): PriceLevel[] {
  if (evaluation.buyPrice <= 0 || thesis.fairValueBull <= 0) return []
  const keys = ['batch1', 'batch2', 'batch3'] as const
  const raw: Omit<PriceLevel, 'distancePercent'>[] = [
    { key: 'exit', label: '出清（樂觀合理價 +20%）', price: thesis.fairValueBull * EXIT_PREMIUM },
    { key: 'trim', label: '減碼（樂觀合理價）', price: thesis.fairValueBull },
    ...tranchesOf(evaluation.buyPrice, thesis.fairValueBear).map((t, i) => ({ key: keys[i], label: `第 ${i + 1} 批（${t.source}）`, price: t.price })),
  ]
  if (stop !== null) raw.push({ key: 'stop', label: `建議停損（現價 − ${STOP_ATR_MULTIPLE}×ATR）`, price: stop })
  return raw
    .filter((l) => l.price > 0)
    .map((l) => ({ ...l, price: round2(l.price), distancePercent: price > 0 ? Math.round(gap(price, l.price) * 10) / 10 : 0 }))
    .sort((a, b) => b.price - a.price)
}

// Shares for one batch: a third of the target position, but no more than
// the stop allows at the per-trade risk of the trading budget.
export function batchShares(input: {
  price: number
  stop: number | null
  targetPercent: number
  totalValueTwd: number
  policy: InvestmentPolicy
}): { shares: number; note: string } | null {
  const { price, stop, targetPercent, totalValueTwd, policy } = input
  if (price <= 0 || totalValueTwd <= 0 || targetPercent <= 0) return null
  const byTarget = Math.floor((totalValueTwd * targetPercent) / 100 / TRANCHES / price)
  if (stop === null || stop >= price) return { shares: byTarget, note: `目標部位 ${targetPercent}% 的三分之一` }
  const riskBudget = (((totalValueTwd * policy.satellitePercent) / 100) * policy.riskPerTradePercent) / 100
  const byRisk = Math.floor(riskBudget / (price - stop))
  return byRisk < byTarget
    ? { shares: byRisk, note: `受每筆風險 ${policy.riskPerTradePercent}% 限制（停損 ${round2(stop)}）` }
    : { shares: byTarget, note: `目標部位 ${targetPercent}% 的三分之一` }
}

// Plain-language basis lines shared by the advice below.
// Above a buy level it says how far the price still has to fall (the
// headline's measure); above the bull value, how much it is over.
const vs = (name: string, level: number, price: number) => {
  if (Math.abs(gap(level, price)) < 0.05) return `現價 ${round2(price)}，等於${name}`
  if (price < level) return `現價 ${round2(price)}，比${name} ${round2(level)} 低 ${Math.abs(gap(level, price)).toFixed(1)}%`
  return name === '樂觀合理價'
    ? `現價 ${round2(price)}，比${name} ${round2(level)} 高 ${gap(level, price).toFixed(1)}%`
    : `現價 ${round2(price)}，要再跌 ${Math.abs(gap(price, level)).toFixed(1)}% 才到${name} ${round2(level)}`
}

function ratingLine(thesis: StockThesis, evaluation: ThesisEvaluation): string | null {
  const overall = evaluation.rating?.overall
  const flags = thesis.auto?.stock?.redFlags ?? []
  const parts = [
    overall ? `體檢評等：${OVERALL_LABELS[overall]}` : null,
    flags.length > 0 ? `財報紅旗：${flags.map((f) => f.label).join('、')}` : null,
  ].filter((x): x is string => x !== null)
  return parts.length > 0 ? parts.join('；') : null
}

const noteLine = (thesis: StockThesis) => (thesis.verdictNote?.trim() ? `你的理由：${thesis.verdictNote.trim()}` : null)
const lines = (...xs: (string | null | undefined | false)[]) => xs.filter((x): x is string => !!x)

function decideStock(input: SignalInput, price: number, t: TechnicalSnapshot | null) {
  const { thesis, evaluation, macro, holding } = input
  const bull = thesis.fairValueBull
  const tranches = tranchesOf(evaluation.buyPrice, thesis.fairValueBear)
  // First batch (entry) and the last one (strong buy).
  const buy = tranches[0]?.price ?? 0
  const bear = tranches[tranches.length - 1]?.price ?? 0
  const trendDown = !!t && t.sma120 !== null && t.close < t.sma120 && (t.sma20 ?? t.close) < t.sma120
  const breakingDown = !!t && t.low20 !== null && t.close < t.low20
  // A macro headwind no longer blocks a buy by itself (stage 2): the regime
  // parameters decide whether new positions are allowed; this only advises.
  const headwind = macro !== null && !macro.satelliteNewPositionsAllowed
  const HEADWIND_NOTE = '總經逆風：建議縮小部位或只買第 1 批；能不能建倉由局勢參數決定'
  const rating = ratingLine(thesis, evaluation)

  if (price <= 0 || buy <= 0 || bull <= 0) {
    const missing = lines(price <= 0 && '現價', bull <= 0 && '樂觀合理價', buy <= 0 && '買進價（來自基本合理價與安全邊際）')
    return {
      action: 'wait' as const,
      headline: `等待：缺少${missing.join('、')}，算不出買賣價位`,
      reasons: ['進出場建議要拿現價和合理價比較，少了其中一項就無法判斷', '下一步：執行自動體檢，或在研究卡填入合理價'],
    }
  }

  if (holding) {
    const fromCost = holding.avgCost > 0 ? gap(holding.avgCost, price) : 0
    const costLine = `成本 ${round2(holding.avgCost)}，目前${pct(fromCost)}`
    if (thesis.verdict === 'pass') {
      return { action: 'exit' as const, headline: '你的結論已改為不投資，依計畫出清', reasons: lines('持有的理由已經不成立，繼續持有就不符合自己的計畫', noteLine(thesis), costLine) }
    }
    if (price >= bull * EXIT_PREMIUM) {
      return {
        action: 'exit' as const,
        headline: `現價超過樂觀合理價 20% 以上（出清價 ${round2(bull * EXIT_PREMIUM)}），分批出清`,
        reasons: [vs('樂觀合理價', bull, price), '已超過出清門檻 20%：價格高於最樂觀的估值，再上漲的空間主要靠市場情緒', costLine],
      }
    }
    if (price >= bull) {
      return {
        action: 'trim' as const,
        headline: `現價已達樂觀合理價 ${round2(bull)}，減碼約三分之一`,
        reasons: [vs('樂觀合理價', bull, price), '估計的上漲空間已經用完，先收回部分獲利；到出清價再全部賣出', costLine],
      }
    }
    const warnings: string[] = []
    if (fromCost <= -input.policy.reviewDrawdownFromCostPercent) {
      warnings.push(`從成本 ${round2(holding.avgCost)} 下跌 ${Math.abs(fromCost).toFixed(1)}%，超過複查門檻 ${input.policy.reviewDrawdownFromCostPercent}%`)
    }
    if ((thesis.auto?.stock?.redFlags.length ?? 0) > 0) warnings.push('財報出現紅旗')
    if (evaluation.rating?.overall === 'weak') warnings.push('觀察評等轉為偏弱')
    if (t && t.sma200 !== null && t.close < t.sma200 && t.cross === 'death') warnings.push('跌破 200 日線且出現死亡交叉')
    if (warnings.length > 0) return { action: 'review' as const, headline: '持股出現警訊，重新檢查投資理由', reasons: warnings }
    if (price <= buy && holding.weightPercent < evaluation.positionCapPercent) {
      return {
        action: 'add' as const,
        headline: `現價在第 1 批價位 ${round2(buy)} 以下，部位 ${holding.weightPercent.toFixed(1)}% 未達上限 ${evaluation.positionCapPercent}%，可加碼下一批`,
        reasons: lines(vs('第 1 批價位', buy, price), `部位 ${holding.weightPercent.toFixed(1)}%，上限 ${evaluation.positionCapPercent}%，還有加碼空間`, rating, headwind && HEADWIND_NOTE),
      }
    }
    return {
      action: 'hold' as const,
      headline: `現價在合理區間，續抱；到 ${round2(bull)} 再考慮減碼`,
      reasons: lines(
        costLine,
        price <= buy
          ? `部位 ${holding.weightPercent.toFixed(1)}% 已達上限 ${evaluation.positionCapPercent}%，便宜也不再加碼`
          : `現價介於第 1 批價位 ${round2(buy)} 和樂觀合理價 ${round2(bull)} 之間：不夠便宜到加碼，也沒有貴到該減碼`,
      ),
    }
  }

  const inBuyZone = price <= buy
  const where = inBuyZone ? vs('第 1 批價位', buy, price) : price > bull ? vs('樂觀合理價', bull, price) : vs('第 1 批價位', buy, price)
  if (thesis.verdict === 'pass') {
    return { action: 'avoid' as const, headline: '你的結論是不投資', reasons: lines('你在研究卡選了不投資，系統不會建議買進', noteLine(thesis), where) }
  }
  if (!thesis.verdict) {
    const headline = inBuyZone
      ? `等待：價格已進入買進區（≤ ${round2(buy)}），但你還沒選結論，所以先不建議買`
      : price > bull
        ? `等待：你還沒選結論，而且現價已高於樂觀合理價 ${round2(bull)}`
        : `等待：你還沒選結論；現價離第 1 批價位 ${round2(buy)} 還差 ${Math.abs(gap(price, buy)).toFixed(1)}%`
    return {
      action: 'wait' as const,
      headline,
      reasons: lines(where, rating, '買不買要由你確認投資理由後決定；系統只依你的結論給買賣建議', '下一步：在研究卡的結論選「值得投資」「觀察」或「不投資」'),
    }
  }
  if (thesis.verdict === 'watch') {
    const why = '結論為觀察：投資理由還沒確認，系統不建議買進'
    return inBuyZone
      ? { action: 'wait' as const, headline: '已進入買進區；結論改為「值得投資」即可分批進場', reasons: lines(where, why, rating) }
      : { action: 'wait' as const, headline: `結論為觀察，離第 1 批價位還差 ${Math.abs(gap(price, buy)).toFixed(1)}%`, reasons: lines(where, why, rating) }
  }
  if (price <= bear) {
    return {
      action: 'buy' as const,
      headline: `跌破第 3 批價位 ${round2(bear)}，進入強力買進區，可加速完成三批`,
      reasons: lines(vs('第 3 批價位', bear, price), '價格已低於悲觀情境的估值，安全邊際最大', rating, headwind && HEADWIND_NOTE),
    }
  }
  if (inBuyZone) {
    if (trendDown && breakingDown) {
      return {
        action: 'buy' as const,
        headline: '進入買進區但仍在破底：只買第 1 批，或等站回 20 日線再買',
        reasons: lines(where, '趨勢偏空且跌破 20 日低點：價格可能還會再跌，先少量買', rating, headwind && HEADWIND_NOTE),
      }
    }
    return {
      action: 'buy' as const,
      headline: `進入買進區（≤ ${round2(buy)}），買進第 1 批`,
      reasons: lines(where, '第 1 批價位已扣掉安全邊際，現價夠便宜', rating, headwind && HEADWIND_NOTE),
    }
  }
  if (price <= bull) {
    return {
      action: 'wait' as const,
      headline: `等待：離第 1 批價位 ${round2(buy)} 還差 ${Math.abs(gap(price, buy)).toFixed(1)}%`,
      reasons: lines(where, `現價介於第 1 批價位和樂觀合理價 ${round2(bull)} 之間：價格還算合理，但安全邊際不夠`, rating),
    }
  }
  return {
    action: 'avoid' as const,
    headline: `高於樂觀合理價 ${round2(bull)}，價格偏貴`,
    reasons: lines(where, '就算最樂觀的情境成真，現價也沒有上漲空間', rating),
  }
}

function decideEtf(input: SignalInput, t: TechnicalSnapshot | null) {
  const { thesis, holding } = input
  const core = '核心 ETF 照定期定額，不擇時；以下判斷用於交易部位的進出'
  if (thesis.verdict === 'pass') {
    return holding
      ? { action: 'exit' as const, headline: '你的結論已改為不投資，依計畫出清', reasons: lines(core, '持有的理由已經不成立，繼續持有就不符合自己的計畫', noteLine(thesis)) }
      : { action: 'avoid' as const, headline: '你的結論是不投資', reasons: lines(core, '你在研究卡選了不投資，系統不會建議買進', noteLine(thesis)) }
  }
  if (!t || t.sma120 === null || t.ret12m === null) {
    return {
      action: holding ? ('hold' as const) : ('wait' as const),
      headline: '價格資料不足一年，先照定期定額',
      reasons: [core, '趨勢判斷要看 120 日線和 12 個月報酬，需要約一年的每日價格'],
    }
  }
  const up = t.close > t.sma120 && t.ret12m > 0
  const down = t.close < t.sma120 && t.ret12m < 0
  const trend = up ? '趨勢與動能向上' : down ? '跌破 120 日線且 12 個月動能為負' : '趨勢不明'
  const facts = `收盤 ${round2(t.close)}，比 120 日線 ${round2(t.sma120)} ${pct(gap(t.sma120, t.close))}；12 個月報酬 ${pct(t.ret12m)}`
  if (holding) {
    if (down) return { action: 'review' as const, headline: '跌破 120 日線且 12 個月動能為負，檢查是否仍適合持有', reasons: [core, facts, '價格和一年動能同時轉弱，是趨勢反轉的常見訊號'] }
    return {
      action: 'hold' as const,
      headline: up ? '趨勢與動能向上，續抱' : '趨勢不明，續抱並照定期定額',
      reasons: [core, facts, up ? '站上 120 日線且一年報酬為正，沒有賣出的理由' : '兩個條件只有一個轉弱，還不到需要複查的程度'],
    }
  }
  if (!thesis.verdict) {
    return {
      action: 'wait' as const,
      headline: `等待：你還沒選結論；目前${trend}`,
      reasons: [core, facts, '買不買要由你確認投資理由後決定；系統只依你的結論給買賣建議', '下一步：在研究卡的結論選「值得投資」「觀察」或「不投資」'],
    }
  }
  if (up) return { action: 'buy' as const, headline: '站上 120 日線且 12 個月動能為正，可進場', reasons: [core, facts, '價格在中期均線之上、一年報酬為正，順勢進場'] }
  if (down) return { action: 'wait' as const, headline: '跌破 120 日線且 12 個月動能為負，等趨勢轉強', reasons: [core, facts, '價格和一年動能都向下，現在進場容易買在下跌途中'] }
  return {
    action: 'wait' as const,
    headline: '趨勢不明，等站穩 120 日線',
    reasons: [core, facts, '進場要兩個條件同時成立：站上 120 日線，且 12 個月報酬為正'],
  }
}

export function buildSignals(input: SignalInput): SignalReport {
  const { thesis, evaluation, macro, holding, totalValueTwd, policy } = input
  const t = thesis.auto?.technical ?? null
  const price = thesis.currentPrice > 0 ? thesis.currentPrice : (t?.close ?? 0)
  const stop = stopLossOf(t)
  const isEtf = thesis.kind === 'etf'
  const chips = thesis.auto?.chips
  const signals = [
    ...(t ? technicalSignals(t) : []),
    macroSignal(macro),
    ...fundamentalSignals(thesis, evaluation),
    ...(chips ? chipSignals(chips) : []),
  ]
  const decision = isEtf ? decideEtf(input, t) : decideStock(input, price, t)

  let sizing: { shares: number; note: string } | null = null
  if (!isEtf && (decision.action === 'buy' || decision.action === 'add')) {
    const remaining = holding ? evaluation.positionCapPercent - holding.weightPercent : evaluation.targetPositionPercent
    sizing = batchShares({ price, stop, targetPercent: Math.max(Math.min(evaluation.targetPositionPercent, remaining), 0), totalValueTwd, policy })
  }

  return {
    action: decision.action,
    headline: decision.headline,
    reasons: decision.reasons,
    levels: isEtf ? (stop !== null ? [{ key: 'stop', label: `參考停損（現價 − ${STOP_ATR_MULTIPLE}×ATR）`, price: stop, distancePercent: Math.round(gap(price, stop) * 10) / 10 }] : []) : stockLevels(price, evaluation, thesis, stop),
    signals,
    stopLoss: stop,
    suggestedShares: sizing?.shares ?? null,
    sizingNote: sizing?.note ?? null,
    held: holding !== null,
    heldShares: holding?.shares ?? null,
    asOf: t?.date ?? null,
  }
}

export interface BuyDistance {
  label: string
  // Sort key: 0 in the buy zone, else the % still to fall; larger = later.
  rank: number
  // The advice is to buy or add now (the 今日 page lists these).
  inZone: boolean
}

const LAST = 10_000

// How far a card is from its buy point, for the card list, the watchlist
// and the 今日 reminders.
export function buyDistanceOf(report: SignalReport, isEtf: boolean): BuyDistance {
  const inZone = report.action === 'buy' || report.action === 'add'
  if (report.action === 'trim' || report.action === 'exit' || report.action === 'review') {
    return { label: ACTION_LABELS[report.action], rank: LAST, inZone }
  }
  if (report.action === 'add') return { label: '可加碼', rank: 0, inZone }
  if (isEtf) {
    if (report.action === 'buy') return { label: '趨勢轉強，可進場', rank: 0, inZone }
    return report.action === 'wait' ? { label: '等站穩 120 日線', rank: 50, inZone } : { label: '—', rank: LAST, inZone }
  }
  const batch1 = report.levels.find((l) => l.key === 'batch1')
  if (!batch1) return { label: '—', rank: LAST, inZone }
  const batch3 = report.levels.find((l) => l.key === 'batch3')
  if (batch3 && batch3.distancePercent >= 0) return { label: '強力買進區', rank: 0, inZone }
  if (batch1.distancePercent >= 0) return { label: '已進入買進區', rank: 0, inZone }
  const fall = Math.abs(batch1.distancePercent)
  return { label: `再跌 ${fall.toFixed(1)}%`, rank: fall, inZone }
}
