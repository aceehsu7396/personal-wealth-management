import type { StrategyStatus, StrategyTemplate } from '../storage/schema'

export const STRATEGY_STATUS_LABELS: Record<StrategyStatus, string> = {
  dev: '開發中',
  paper: '虛擬交易',
  live: '實單',
  retired: '停用',
}

// How to choose a parameter (handbook chapter 10 §6.1, appendix D4).
export interface ParamHelp {
  meaning: string
  // What raising or lowering the value trades off.
  higher: string
  lower: string
  // Common values and where the default comes from.
  typical: string
  pitfall: string
}

export interface TemplateParam {
  key: string
  label: string
  default: number
  min: number
  max: number
  step: number
  help: ParamHelp
}

export interface TemplateDefinition {
  label: string
  // Where the approach comes from (handbook chapter 10, appendix A).
  origin: string
  summary: string
  entry: string
  exit: string
  params: TemplateParam[]
  // Momentum rotation picks among several symbols; the rest trade each
  // symbol on its own.
  multiSymbol: boolean
  // Templates the backtester can run (discretionary is a written plan only).
  backtestable: boolean
  // Needs daily institutional flows (Taiwan symbols only).
  chipData?: boolean
  // Other data beyond prices (Taiwan symbols only; FinMind): investment
  // trust flows, monthly revenue, quarterly EPS. The margin and short
  // filters' data are needed only when switched on (dataNeedsOf).
  needs?: ExtraKind[]
  // Decides at the last trading day of each month (the rest any day).
  monthly?: boolean
  // The validated rules have no stop (handbook 附錄 I S3): the paper
  // assistant sets none and sizes each name as an equal 1/K slot.
  noStop?: boolean
}

// Data beyond prices that a template or filter reads (engine ExtraSeries).
export type ExtraKind = 'trust' | 'margin' | 'short' | 'revenue' | 'eps'

const p = (key: string, label: string, def: number, min: number, max: number, step: number, help: ParamHelp): TemplateParam => ({
  key,
  label,
  default: def,
  min,
  max,
  step,
  help,
})

// The ATR stop is shared by the trend and reversion templates.
const atrStopHelp = (typical: string): ParamHelp => ({
  meaning: '停損放在進場價下方「ATR × 倍數」的位置。ATR 是近 14 日平均每日波動幅度，波動大的標的停損自動放寬。',
  higher: '倍數越大停損越遠：較少被正常波動洗出場，但每次停損賠得多；用風險部位法時，同樣風險只能買較少股數。',
  lower: '倍數越小停損越近：每次賠得少、可買較多股數，但容易被雜訊洗掉，勝率下降、交易成本上升。',
  typical,
  pitfall: '設 0 等於不設停損，回測看起來可能更好（躲過被洗），但實單一次大跌就可能超過每筆風險上限；投資政策要求停損時不建議設 0。',
})

// Entry filters any single-symbol template can add (handbook 附錄 H §2.6):
// skip a new entry while margin or short positions pile up. 0 = off.
const FILTER_PARAMS: TemplateParam[] = [
  p('marginRiseMax', '濾網：融資 20 日增幅上限 %（0 不用）', 0, 0, 200, 5, {
    meaning: '進場訊號出現時，如果融資餘額比 20 個交易日前增加超過這個百分比，就不進場。散戶用槓桿追價時，股價容易被高估。',
    higher: '上限越高越寬鬆，擋下的進場越少。',
    lower: '上限越低擋得越多，可能錯過正常的上漲。',
    typical: '0 表示不用；附錄 I 登記的驗證用 20%。',
    pitfall: '只擋進場、不影響出場；資料缺漏時不擋。融資資料要向 FinMind 下載，會用到免費額度。',
  }),
  p('shortRiseMax', '濾網：放空 20 日增幅上限 %（0 不用）', 0, 0, 500, 5, {
    meaning: '進場訊號出現時，如果「融券餘額＋借券賣出餘額」比 20 個交易日前增加超過這個百分比，就不進場。台股研究發現放空增加的股票之後表現較差。',
    higher: '上限越高越寬鬆，擋下的進場越少。',
    lower: '上限越低擋得越多；放空餘額基數小的股票，百分比容易跳動。',
    typical: '0 表示不用；附錄 I 登記的驗證用 20%。',
    pitfall: '只擋進場、不影響出場；資料缺漏時不擋。放空資料要向 FinMind 下載，會用到免費額度。',
  }),
]

export const STRATEGY_TEMPLATES: Record<StrategyTemplate, TemplateDefinition> = {
  buy_hold: {
    label: '買進持有',
    origin: '基準（柏格）',
    summary: '第一天全部買進，一直持有。所有策略都要和它比。',
    entry: '第一個交易日全額買進',
    exit: '不出場',
    params: [],
    multiSymbol: false,
    backtestable: true,
  },
  dca: {
    label: '定期定額',
    origin: '核心配置',
    summary: '每月固定金額買進，核心 ETF 的長期投入方式。',
    entry: '每月第一個交易日投入固定金額',
    exit: '不出場',
    params: [
      p('monthlyAmount', '每月投入金額', 10000, 1000, 1000000, 1000, {
        meaning: '每月第一個交易日固定投入的金額，不看價格高低。',
        higher: '金額越大，最終資產越多，但報酬率（%）幾乎不變；要確認現金流負擔得起。',
        lower: '金額越小越容易長期持續，但累積速度慢。',
        typical: '依財務地基試算的「每月可投資金額」，通常是收入扣除生活費與緊急預備金提撥後的 50～80%。',
        pitfall: '定期定額的回測報酬率不受金額影響；不要為了回測好看而調金額，它是現金流決定的，不是最佳化的參數。',
      }),
    ],
    multiSymbol: false,
    backtestable: true,
  },
  ma_cross: {
    label: '均線交叉',
    origin: '趨勢追蹤',
    summary: '短期均線在長期均線之上持有，跌破就出場，躲開長期空頭。',
    entry: '收盤時短期均線向上穿越長期均線，隔日開盤買進',
    exit: '短期均線向下穿越長期均線，或觸及 ATR 停損',
    params: [
      p('fast', '短期均線（日）', 20, 1, 100, 1, {
        meaning: '最近 N 日收盤價的平均，代表短期趨勢；它向上穿越長期均線就進場。',
        higher: '天數越多，越平滑、假訊號越少，但進出場越慢，會錯過趨勢的開頭與結尾。',
        lower: '天數越少，反應越快，但盤整時頻繁進出（被「雙巴」），手續費與證交稅吃掉報酬。',
        typical: '常見 10、20（約一個月）、50。預設 20 日是月線，台股慣用。必須明顯小於長期均線，通常是它的 1/6～1/3。設為 1 時就是收盤價本身，變成「站上長期均線才持有」的趨勢濾網。',
        pitfall: '不要逐日微調找最高報酬；看參數敏感度與單一參數掃描，附近數值都不錯才算穩健。',
      }),
      p('slow', '長期均線（日）', 120, 20, 300, 1, {
        meaning: '最近 N 日收盤價的平均，代表中長期趨勢方向，用來判斷多頭或空頭。',
        higher: '天數越多（例如 200 日），只抓大趨勢、交易次數少、能避開長期空頭，但轉折時反應很慢。',
        lower: '天數越少，進出場較頻繁，較接近波段操作。',
        typical: '120 日約半年（半年線），200 日是國際常用的長期多空分界。預設 20／120 是台股常見的月線與半年線組合。',
        pitfall: '樣本期間太短（少於 5 年）時，長均線的交叉只有幾次，結果不具統計意義；交易次數少於 20 筆要特別保守。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 3, 0, 10, 0.5, atrStopHelp('趨勢策略常用 2～4 倍；預設 3 倍，讓趨勢有空間波動。')),
      p('holdAbove', '站上就持有（0 等交叉、1 站上就買）', 0, 0, 1, 1, {
        meaning: '0：要等短期均線「向上穿越」長期均線那天才進場；1：只要短期均線在長期均線之上就持有，不必等交叉。',
        higher: '設 1 時，一開始就在均線之上也會馬上進場，像「站上 200 日線才持有」的濾網。',
        lower: '設 0 時，已經在均線之上就要等下一次跌破再站回，才會進場。',
        typical: '一般的均線交叉用 0；當作趨勢濾網（短期均線 1 日、長期 200 日）時用 1。',
        pitfall: '設 1 時進場不看時機，可能剛好買在漲多的位置；出場規則不變，跌破就出場。',
      }),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
  },
  donchian: {
    label: '唐奇安通道突破',
    origin: '海龜交易法',
    summary: '創 N 日新高進場、跌破 M 日新低出場，讓獲利奔跑、虧損截短。',
    entry: '收盤價突破前 N 日最高價，隔日開盤買進',
    exit: '收盤價跌破前 M 日最低價，或觸及 ATR 停損',
    params: [
      p('entryDays', '進場：突破 N 日高', 55, 10, 250, 1, {
        meaning: '收盤價創過去 N 日新高時進場，代表價格突破整理區，可能展開新趨勢。',
        higher: '天數越多，只追真正的大突破，訊號少、假突破少，但進場價較高。',
        lower: '天數越少，進場較早較頻繁，但假突破多，勝率低。',
        typical: '海龜交易法的兩套系統：20 日（短）與 55 日（長）。預設 55 日，適合中長期。',
        pitfall: '突破策略勝率常只有 30～40%，靠少數大賺彌補多次小賠；不要因為勝率低就加濾網，先看獲利因子與期望值。',
      }),
      p('exitDays', '出場：跌破 M 日低', 20, 5, 120, 1, {
        meaning: '收盤價跌破過去 M 日最低價時出場，是「移動停利」：價格上漲時出場點也跟著上移。',
        higher: '天數越多，給趨勢更大回檔空間，抱得更久，但出場時回吐的獲利較多。',
        lower: '天數越少，鎖住獲利較快，但容易在正常回檔時就被洗出場。',
        typical: '海龜交易法：55 日進場配 20 日出場、20 日進場配 10 日出場。出場天數通常是進場天數的 1/3～1/2。',
        pitfall: '出場天數若大於進場天數，等於很難出場、接近買進持有，失去控制回撤的目的。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 2, 0, 10, 0.5, atrStopHelp('海龜交易法用 2 倍 ATR（2N）停損；預設 2 倍。')),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
  },
  rsi_reversion: {
    label: 'RSI 均值回歸',
    origin: '康納斯短線回檔',
    summary: '只在長期多頭（價格在長期均線之上）時，買進短線超賣的回檔。持倉時間通常只有 1～2 成，適合運用閒置現金，報酬不要和全額持有直接比。',
    entry: '收盤價在長期均線之上，且 RSI 低於進場門檻，隔日開盤買進',
    exit: 'RSI 高於出場門檻、持有超過上限天數，或觸及 ATR 停損',
    params: [
      p('rsiDays', 'RSI 天數', 2, 2, 30, 1, {
        meaning: '相對強弱指標的計算天數。RSI 介於 0～100，越低代表近期跌得越兇（超賣）。',
        higher: '天數越多，RSI 越平滑，很少跌到極端值，訊號變少。',
        lower: '天數越少，RSI 波動越劇烈，常碰到超賣，訊號多、持有期短。',
        typical: '預設 2 日，採用康納斯的短線回檔設定，搭配低於 10 進場。威爾德原始設定是 14 日，但 14 日 RSI 在 200 日線之上很少跌破 30，10 年只會交易幾次；改用 14 日時，進場門檻要提高到 35～40。',
        pitfall: 'RSI 天數與進場門檻要一起看：14 日 RSI 很少低於 20，2 日 RSI 常低於 10。只改其中一個，訊號數量可能變得極多或極少。',
      }),
      p('trendDays', '長期均線（日）', 200, 50, 300, 1, {
        meaning: '濾網：只在收盤價高於這條均線（長期多頭）時才買超賣回檔，避免在空頭中接刀。',
        higher: '天數越多，濾網越寬鬆穩定，只排除真正的長期空頭。',
        lower: '天數越少，濾網越嚴格且反覆，可能錯過多頭中的深回檔。',
        typical: '200 日是國際通用的長期多空分界，康納斯的策略也用 200 日。',
        pitfall: '拿掉濾網（設很短）時，回測可能因為某次 V 型反彈而好看，但空頭時會連續停損。',
      }),
      p('entryBelow', '進場：RSI 低於', 10, 2, 50, 1, {
        meaning: 'RSI 跌破這個值才買進，數值越低代表要跌得越深才進場。',
        higher: '門檻越高（例如 40），訊號越多但回檔較淺，反彈空間小。',
        lower: '門檻越低（例如 20），訊號少但都是深度超賣，反彈機率與幅度較大。',
        typical: '2 日 RSI 常用 5～10（預設 10）；14 日 RSI 常用 30，但搭配 200 日線濾網時很少觸發。',
        pitfall: '門檻太低時，幾年才一次訊號，交易次數不足 20 筆，回測結果多半是運氣。',
      }),
      p('exitAbove', '出場：RSI 高於', 70, 40, 95, 1, {
        meaning: 'RSI 回升到這個值就出場，代表回檔已修復。',
        higher: '門檻越高，抱得越久、單筆賺得多，但可能等不到而由最長持有天數或停損出場。',
        lower: '門檻越低，快進快出、勝率高、單筆賺得少。',
        typical: '2 日 RSI 常在回到 65～75 時出場（預設 70）；14 日 RSI 則常用 50～55。',
        pitfall: '均值回歸的本質是賺小反彈；把出場門檻拉高去抓趨勢，策略性質就變了，要另寫一張策略卡。',
      }),
      p('maxHoldDays', '最長持有（日）', 10, 3, 120, 1, {
        meaning: '持有超過這個交易日數，不管 RSI 都出場，避免資金被卡在不反彈的部位。',
        higher: '天數越多，給反彈更多時間，但資金使用效率下降。',
        lower: '天數越少，資金周轉快，但可能在反彈前就出場。',
        typical: '短線回檔策略通常 5～20 日；預設 10 日（約兩週），2 日 RSI 的反彈多半在一週內完成。',
        pitfall: '若多數交易都是「持有逾期」出場，代表進場訊號不夠準，不是天數的問題。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 3, 0, 10, 0.5, atrStopHelp('均值回歸本來就在下跌中買進，停損要比趨勢策略寬，常用 3 倍以上；預設 3 倍。')),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
  },
  momentum_rotation: {
    label: '動能輪動',
    origin: '安東納奇雙動能',
    summary: '每月把資金放在過去 N 個月漲最多的前 K 檔；全部都下跌時改持現金。',
    entry: '每月第一個交易日，依過去 N 個月報酬排序，等權買進前 K 名',
    exit: '下次調整時跌出前 K 名，或絕對動能轉負（N 個月報酬 < 0）',
    params: [
      p('lookbackMonths', '動能期間（月）', 12, 1, 24, 1, {
        meaning: '用過去幾個月的報酬排名，買進最強的標的（相對動能）。',
        higher: '期間越長，排名越穩定、換手少，但轉換慢。',
        lower: '期間越短，換手頻繁、對短期雜訊敏感，交易成本高。',
        typical: '學術研究最常見 12 個月（常排除最近 1 個月）；安東納奇的雙動能用 12 個月。3～12 個月都有文獻支持。',
        pitfall: '標的少（2～3 檔）時，不同期間的結果差異很大；用單一參數掃描確認 6～12 個月都不錯再採用。',
      }),
      p('topK', '持有前 K 名', 1, 1, 20, 1, {
        meaning: '每月等權持有排名前 K 檔。',
        higher: 'K 越大越分散、波動越低，但報酬向平均靠攏。',
        lower: 'K = 1 最集中，報酬與回撤都最極端。',
        typical: '標的 2～4 檔時用 1；標的 5 檔以上可用 2～3。K 不可大於標的數。',
        pitfall: 'K 等於標的數時，就是等權持有全部，動能排序失去作用。',
      }),
      p('skipMonths', '略過最近幾個月', 0, 0, 3, 1, {
        meaning: '計算動能時，不算最近幾個月的報酬。例如 12 個月、略過 1 個月，就是看「12 個月前到 1 個月前」的漲幅。',
        higher: '略過越多，越能避開最近一個月的短期反轉，但資訊也越舊。',
        lower: '設 0 表示算到最近一天，對最近的漲跌最敏感。',
        typical: '個股動能研究（Jegadeesh 與 Titman）通常略過 1 個月；ETF 或資產輪動多半用 0。',
        pitfall: '只對月動能有效；週動能輪動不用這個參數。',
      }),
      p('absoluteFilter', '絕對動能濾網（1 開／0 關）', 1, 0, 1, 1, {
        meaning: '開啟時，若排名第一的標的過去 N 個月報酬也是負的，就全部改持現金。',
        higher: '開啟（1）：可避開長期空頭（例如 2008、2022），代價是反彈初期常常還在現金。',
        lower: '關閉（0）：永遠持有最強的標的，空頭時跟著跌。',
        typical: '雙動能的核心就是相對加絕對動能，預設開啟。',
        pitfall: '樣本期間若沒有經歷過空頭，濾網看起來只會拖累報酬；判斷時要用包含空頭的期間。',
      }),
    ],
    multiSymbol: true,
    backtestable: true,
  },
  chip_flow: {
    label: '外資籌碼濾網',
    origin: '籌碼面（法人資金流）',
    summary: '外資近 N 日累計買超才持有，轉為賣超就出場，可選擇再搭配均線。目的不是多賺，而是在法人持續賣出時避開（手冊 10 §1.2）。只支援台股。',
    entry: '收盤時外資近 N 日累計淨買超 > 0（有設均線時並站上均線），隔日開盤買進',
    exit: '外資近 N 日累計轉為淨賣超（或跌破均線），隔日開盤賣出；可另設 ATR 停損',
    params: [
      p('flowDays', '外資累計天數（日）', 20, 1, 120, 1, {
        meaning: '把外資（含外資自營商）最近 N 個交易日的買賣超加總，大於 0 代表這段期間外資淨買進。',
        higher: '天數越多，訊號越穩定、進出越少，但轉向越慢，大跌初期可能還在持有。',
        lower: '天數越少，反應越快，但外資每天的買賣很雜，進出會非常頻繁，成本與稅吃掉報酬。',
        typical: '常見 5、10、20、60 日；預設 20 日（約一個月）。實測 2016～2026 年，20 日在 10 年約 50～60 次來回；改成 60 日進出較少，但 4 檔權值股的報酬與回撤都比 20 日差。',
        pitfall: '外資買賣超大多和股價同步，不是領先指標；不要期待它預測漲跌，它的作用是在法人持續賣出時讓你先離場。',
      }),
      p('trendDays', '搭配均線（日，0 不用）', 0, 0, 300, 1, {
        meaning: '設定後，除了外資買超，還要收盤站上這條均線才持有。',
        higher: '均線越長，只排除長期空頭；搭配後持有時間更短。',
        lower: '設 0 表示只看外資籌碼。',
        typical: '0 或 200。實測兩個條件同時成立才持有，報酬與回撤都沒有比單用外資濾網更好。',
        pitfall: '條件疊越多，持有時間越短，很容易錯過多頭；每加一個條件都要重新看樣本外結果。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 0, 0, 10, 0.5, atrStopHelp('預設 0：外資轉為賣超本身就是出場訊號；需要固定停損時常用 2～3 倍。')),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
    chipData: true,
  },
  weekly_ma: {
    label: '週線趨勢',
    origin: '趨勢追蹤（週頻）',
    summary: '用週收盤算均線：10 週線在 30 週線之上持有，跌破就出場。每週只在判斷日收盤看一次，持有通常數週到數月。',
    entry: '判斷日收盤，短期週均線向上穿越長期週均線，下個交易日開盤買進',
    exit: '判斷日收盤，短期週均線跌破長期週均線，或盤中觸及 ATR 停損',
    params: [
      p('fastWeeks', '短期均線（週）', 10, 1, 30, 1, {
        meaning: '最近 N 週週收盤價的平均，代表中短期趨勢；它向上穿越長期週均線就進場。',
        higher: '週數越多，越平滑、假訊號越少，但進出場越慢。',
        lower: '週數越少，反應越快，盤整時容易來回進出。',
        typical: '10 週約等於 50 日線，是週線操作最常用的短期線；5 週（約月線）偏短線。',
        pitfall: '週線訊號本來就少，10 年可能只有 10～20 次；不要為了增加交易次數把週數調得很短，那就變成日線策略了。',
      }),
      p('slowWeeks', '長期均線（週）', 30, 10, 60, 1, {
        meaning: '最近 N 週週收盤價的平均，代表中長期多空方向。',
        higher: '週數越多（例如 40 週，約 200 日線），只抓大趨勢、交易更少。',
        lower: '週數越少，較接近波段操作，訊號較多。',
        typical: '30 週線是溫斯坦（Stan Weinstein）階段分析的多空分界，約等於 150 日線；40 週約等於 200 日線。',
        pitfall: '短期和長期太接近（例如 10／15）時，盤整期會頻繁交叉，成本吃掉報酬。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 3, 0, 10, 0.5, atrStopHelp('週頻一週才判斷一次，停損是週中唯一的保護，常用 2.5～3 倍日 ATR；預設 3 倍。')),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
  },
  weekly_breakout: {
    label: '週線突破',
    origin: '唐奇安通道（週頻）',
    summary: '週收盤創前 N 週新高就進場，跌破前 M 週低點出場。中短期波段，持有通常 2～8 週。',
    entry: '判斷日收盤價突破前 N 週最高價，下個交易日開盤買進',
    exit: '判斷日收盤價跌破前 M 週最低價，或盤中觸及 ATR 停損',
    params: [
      p('entryWeeks', '進場：突破 N 週高', 20, 4, 52, 1, {
        meaning: '週收盤創過去 N 週新高時進場，代表價格突破中期整理區。',
        higher: '週數越多，只追大突破，訊號少、假突破少。',
        lower: '週數越少，進場早、訊號多，假突破也多。',
        typical: '20 週約一季多，接近日線的 100 日；12 週（一季）偏短、52 週（一年新高）偏長。',
        pitfall: '突破策略勝率常只有 30～40%；看獲利因子與平均持有，不要只看勝率。',
      }),
      p('exitWeeks', '出場：跌破 M 週低', 10, 2, 26, 1, {
        meaning: '週收盤跌破過去 M 週最低價就出場，出場點會隨價格上漲而上移。',
        higher: '週數越多，抱得越久，回吐的獲利也越多。',
        lower: '週數越少，鎖利快，但容易在正常回檔被洗出場。',
        typical: '通常是進場週數的 1/3～1/2：20 週進場配 8～10 週出場。',
        pitfall: '出場週數大於進場週數時，很難出場，接近買進持有。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 2, 0, 10, 0.5, atrStopHelp('海龜法用 2 倍 ATR；週頻持有較久，可放寬到 2.5～3 倍。預設 2 倍。')),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
  },
  weekly_rotation: {
    label: '每週動能輪動',
    origin: '相對動能（週頻）',
    summary: '每週判斷日依過去 N 週報酬排名，持有前 K 名；全部下跌時改持現金。適合一籃子 ETF 或權值股。',
    entry: '判斷日收盤依過去 N 週報酬排序，下個交易日開盤等權買進前 K 名',
    exit: '下週判斷日跌出前 K 名，或絕對動能轉負',
    params: [
      p('lookbackWeeks', '動能期間（週）', 12, 2, 52, 1, {
        meaning: '用過去幾週的報酬排名，買進最強的標的。',
        higher: '週數越長，排名越穩定、換手少。',
        lower: '週數越短，換手頻繁，每週都可能換股，成本高。',
        typical: '12 週（一季）是中短期動能常用的期間；26 週（半年）較穩定。4 週以下多半是雜訊。',
        pitfall: '每週調整的換手遠高於每月；一定要用實際券商折扣回測，並看成本敏感度。',
      }),
      p('topK', '持有前 K 名', 1, 1, 20, 1, {
        meaning: '每週等權持有排名前 K 檔。',
        higher: 'K 越大越分散，報酬向平均靠攏。',
        lower: 'K = 1 最集中，報酬與回撤最極端。',
        typical: '標的 2～4 檔時用 1；5 檔以上用 2～3。K 不可大於標的數。',
        pitfall: 'K 等於標的數時，就是等權持有全部，排序失去作用。',
      }),
      p('absoluteFilter', '絕對動能濾網（1 開／0 關）', 1, 0, 1, 1, {
        meaning: '開啟時，排名第一的標的過去 N 週報酬也是負的，就全部改持現金。',
        higher: '開啟（1）：空頭時多半在現金。',
        lower: '關閉（0）：永遠持有最強的標的。',
        typical: '預設開啟：中短期交易先求少賠，空頭時寧可持有現金。',
        pitfall: '短期間的絕對動能翻正翻負很頻繁，會增加進出；搭配較長的動能期間較穩。',
      }),
    ],
    multiSymbol: true,
    backtestable: true,
  },
  weekly_pullback: {
    label: '週線拉回',
    origin: '多頭回檔（週頻）',
    summary: '30 週線向上、週收盤在線上時，等週 RSI 短暫轉弱才買，回升或持有滿 N 週就出場。持有通常 1～4 週。',
    entry: '判斷日收盤在上升中的長期週均線之上，且週 RSI 低於進場門檻，下個交易日開盤買進',
    exit: '週 RSI 高於出場門檻、持有滿 N 週，或盤中觸及 ATR 停損',
    params: [
      p('trendWeeks', '長期均線（週）', 30, 10, 60, 1, {
        meaning: '濾網：只在週收盤高於這條週均線、而且均線向上時才買回檔。',
        higher: '週數越多，濾網越寬鬆穩定。',
        lower: '週數越少，濾網越嚴、越反覆。',
        typical: '30 週（約 150 日）或 40 週（約 200 日）。',
        pitfall: '拿掉濾網時，空頭中的反彈會讓你連續停損。',
      }),
      p('rsiWeeks', '週 RSI 週數', 3, 2, 14, 1, {
        meaning: '用週收盤算的 RSI，越低代表近幾週跌得越兇。',
        higher: '週數越多越平滑，很少到極端值。',
        lower: '週數越少，常碰到超賣，訊號多。',
        typical: '2～3 週對應康納斯的短 RSI 想法；14 週太慢，很少觸發。',
        pitfall: '週數和進場門檻要一起調，只改一個會讓訊號變得極多或極少。',
      }),
      p('entryBelow', '進場：週 RSI 低於', 30, 5, 50, 1, {
        meaning: '週 RSI 跌破這個值才買。',
        higher: '門檻越高，訊號多但回檔淺。',
        lower: '門檻越低，訊號少但回檔深。',
        typical: '3 週 RSI 常用 25～35；預設 30。',
        pitfall: '門檻太低時，10 年可能只有幾次，結果多半是運氣。',
      }),
      p('exitAbove', '出場：週 RSI 高於', 70, 40, 95, 1, {
        meaning: '週 RSI 回升到這個值就出場，回檔已修復。',
        higher: '抱得越久，但可能等不到而由持有上限或停損出場。',
        lower: '快進快出，勝率高、單筆賺得少。',
        typical: '60～75；預設 70。',
        pitfall: '把出場門檻拉很高去抓趨勢，策略性質就變了，改用週線趨勢範本。',
      }),
      p('maxHoldWeeks', '最長持有（週）', 4, 1, 26, 1, {
        meaning: '持有到第 N 週的判斷日，不管 RSI 都出場（含買進那一週）。',
        higher: '給反彈更多時間，但資金卡住較久。',
        lower: '周轉快，但可能在反彈前就出場。',
        typical: '中短期回檔多半 2～6 週；預設 4 週（約一個月）。',
        pitfall: '多數交易都是持有逾期出場，代表進場訊號不準，不是週數的問題。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 2.5, 0, 10, 0.5, atrStopHelp('在回檔中買進，停損要給空間；預設 2.5 倍，與投資政策的保護停損一致。')),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
  },
  low_vol_rotation: {
    label: '低波動輪動',
    origin: '低風險異常',
    summary: '每月持有波動最低的 K 檔。波動小的股票常被低估，多頭時落後、跌勢時跌得少，符合先求少賠。',
    entry: '每月最後一個交易日收盤，依過去 N 日日報酬的標準差由低到高排序，隔天開盤等權買進前 K 名',
    exit: '下次調整時跌出前 K 名',
    params: [
      p('volDays', '波動計算期間（日）', 250, 20, 500, 10, {
        meaning: '用過去幾個交易日的每日報酬算標準差，越小代表越穩。',
        higher: '期間越長，排名越穩定、換手越少，但對最近的變化反應慢。',
        lower: '期間越短，換手越多，容易被一兩次大漲大跌影響。',
        typical: '研究常用 1 年（約 250 日）；附錄 I 登記的驗證用 250 日。',
        pitfall: '新上市股票資料不足時不列入排名；低波動股常集中在金融、電信、食品，要留意產業集中。',
      }),
      p('topK', '持有前 K 名', 10, 1, 30, 1, {
        meaning: '每月等權持有波動最低的 K 檔。',
        higher: 'K 越大越分散，越接近大盤。',
        lower: 'K 越小越集中，單一股票的影響越大。',
        typical: '股票池 30 檔以上時用 10；附錄 I 登記的驗證用 10。',
        pitfall: 'K 不能大於股票池的檔數；股票池太小時，排名沒有意義。',
      }),
      p('momentumPool', '動能挑選的股票池（0 不用）', 0, 0, 100, 5, {
        meaning: '先取波動最低的這麼多檔，再從中挑過去 12 個月（扣掉最近 1 個月）漲最多的 K 檔；0 表示不看動能，就是原本的低波動前 K。',
        higher: '股票池越大，越偏向動能、離低波動越遠。',
        lower: '股票池越小，越接近原本的低波動前 K。',
        typical: '附錄 Q 登記的試驗用 30。',
        pitfall: '股票池要大於 K。附錄 Q 用 30 驗證「無效」（扣掉運氣後機率 0.946，差一點沒到 0.95），只當研究用。',
      }),
    ],
    multiSymbol: true,
    backtestable: true,
    monthly: true,
    noStop: true,
  },
  monthly_trend: {
    label: '月線趨勢（多資產）',
    origin: '法伯戰術資產配置',
    summary: '每檔各自判斷：月底收盤在 N 個月均線之上才持有，否則改持現金。用在股票、債券、黃金等不同資產，各占相同金額。',
    entry: '每月最後一個交易日收盤在 N 個月均線之上，隔天開盤買進',
    exit: '每月最後一個交易日收盤跌破 N 個月均線，隔天開盤賣出',
    params: [
      p('months', '均線期間（月）', 10, 2, 24, 1, {
        meaning: '用過去 N 個月（每月約 21 個交易日）的平均收盤價當趨勢線。',
        higher: '期間越長，進出越少，但轉向越慢。',
        lower: '期間越短，反應越快，但盤整時來回較多。',
        typical: '法伯用 10 個月；附錄 I 登記的驗證用 10 個月。',
        pitfall: '只在月底判斷，月中大跌不會出場；需要時另設停損。',
      }),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
    monthly: true,
  },
  risk_parity: {
    label: '風險平價',
    origin: '跨資產配置',
    summary: '每月依各資產波動度的倒數決定權重：波動小的多放、波動大的少放，讓每個資產承擔差不多的風險。',
    entry: '每月最後一個交易日收盤，依過去 N 日波動度的倒數算出目標權重，隔天開盤調整',
    exit: '不出場，每月調整權重',
    params: [
      p('volDays', '波動計算期間（日）', 60, 20, 250, 10, {
        meaning: '用過去幾個交易日的每日報酬算各資產的波動度。',
        higher: '期間越長，權重越穩定、調整越少。',
        lower: '期間越短，權重跟著最近的波動變化快，調整較多。',
        typical: '常見 60 日（約 3 個月）；附錄 I 登記的驗證用 60 日。',
        pitfall: '原始的風險平價會用槓桿把整體風險拉到和股票相當；本系統不用槓桿，所以報酬會比股票低。',
      }),
    ],
    multiSymbol: true,
    backtestable: true,
    monthly: true,
  },
  trust_flow: {
    label: '投信籌碼濾網',
    origin: '籌碼面（投信）',
    summary: '投信近 N 日累計買超才持有，轉為賣超就出場。研究發現投信的資訊優勢偏短期，所以天數比外資短。只支援台股。',
    entry: '收盤時投信近 N 日累計淨買超 > 0，隔日開盤買進',
    exit: '投信近 N 日累計轉為淨賣超（≤ 0），隔日開盤賣出；可另設 ATR 停損',
    params: [
      p('flowDays', '投信累計天數（日）', 10, 1, 60, 1, {
        meaning: '把投信最近 N 個交易日的買賣超加總，大於 0 代表這段期間投信淨買進。',
        higher: '天數越多，訊號越穩定、進出越少，但反應越慢。',
        lower: '天數越少，反應越快，但投信每天的買賣很雜，進出頻繁，成本吃掉報酬。',
        typical: '附錄 I 登記的驗證用 10 日（外資的一半）。',
        pitfall: '投信在季底、年底有作帳行為，第 4 季大買的股票隔年第 1 季常表現較差。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 0, 0, 10, 0.5, atrStopHelp('預設 0：投信轉為賣超本身就是出場訊號；需要固定停損時常用 2～3 倍。')),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
    needs: ['trust'],
  },
  revenue_drift: {
    label: '月營收驚喜',
    origin: '月營收公布後漂移',
    summary: '月營收公布後，如果最近 3 個月的年增率明顯優於過去一年，股價常會繼續反應一段時間。每次新月營收可以用時判斷。只支援台股。',
    entry: '新月營收可用時（公布月 10 日之後），最近 3 個月年增率平均 > 0，而且比之前 12 個月的平均高 X 個百分點以上，隔日開盤買進',
    exit: '下一次月營收可用時條件不再成立，隔日開盤賣出；可另設 ATR 停損',
    params: [
      p('surprisePct', '驚喜門檻（百分點）', 10, 0, 50, 1, {
        meaning: '最近 3 個月年增率平均，要比之前 12 個月的平均高幾個百分點，才算「明顯優於過去」。',
        higher: '門檻越高，只買成長明顯加速的，次數少但較有力。',
        lower: '門檻越低，進場越多，越接近一般的成長股。',
        typical: '附錄 I 登記的驗證用 10 個百分點。',
        pitfall: '季節性強的產業（年底旺季）年增率會跳動；一次性大單也會造成假驚喜。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 0, 0, 10, 0.5, atrStopHelp('預設 0：下一次月營收不再成立就出場；需要固定停損時常用 2～3 倍。')),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
    needs: ['revenue'],
  },
  earnings_drift: {
    label: '盈餘驚喜',
    origin: '盈餘公布後漂移',
    summary: '季報的每股盈餘明顯優於去年同季時，股價常會繼續反應到下一季。每季財報可以用時判斷。只支援台股。',
    entry: '季報可用時（公布期限之後），本季 EPS > 0，而且「本季減去年同季」除以前 8 季這項差額的標準差 ≥ 門檻，隔日開盤買進',
    exit: '下一季財報可用時條件不再成立，隔日開盤賣出；可另設 ATR 停損',
    params: [
      p('sueMin', '盈餘驚喜門檻（標準差）', 1, 0, 3, 0.5, {
        meaning: '本季 EPS 比去年同季多出多少，用過去 8 季的變動幅度來衡量；1 代表比平常的變動大一個標準差。',
        higher: '門檻越高，只買驚喜很大的，次數少。',
        lower: '門檻越低，進場越多，訊號越弱。',
        typical: '盈餘漂移研究常用 1 個標準差分組；附錄 I 登記的驗證用 1。',
        pitfall: '一次性收益（處分資產）也會造成驚喜；台股研究顯示這個效應近年可能在減弱。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 0, 0, 10, 0.5, atrStopHelp('預設 0：下一季不再成立就出場；需要固定停損時常用 2～3 倍。')),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
    needs: ['eps'],
  },
  dual_surprise: {
    label: '營收與盈餘雙重驚喜',
    origin: '月營收與盈餘公布後漂移',
    summary: '月營收驚喜和盈餘驚喜同時成立才持有：兩個獨立的基本面訊號一起出現，偶然雜訊的可能比較低。每天依已公布的最新資料判斷。只支援台股。',
    entry: '最新月營收的近 3 個月年增率 > 0 且比之前 12 個月高 X 個百分點，而且最新一季 EPS > 0、盈餘驚喜 ≥ Y 個標準差，兩者同時成立，隔日開盤買進',
    exit: '任一條件不再成立，隔日開盤賣出；可另設 ATR 停損',
    params: [
      p('surprisePct', '營收驚喜門檻（百分點）', 10, 0, 50, 1, {
        meaning: '最近 3 個月年增率平均，要比之前 12 個月的平均高幾個百分點。',
        higher: '門檻越高，同時成立的機會越少。',
        lower: '門檻越低，越常成立，訊號越弱。',
        typical: '附錄 L 登記的驗證用 10，和月營收驚喜相同。',
        pitfall: '兩個條件都要成立，持有的檔數比單一訊號少很多。',
      }),
      p('sueMin', '盈餘驚喜門檻（標準差）', 1, 0, 3, 0.5, {
        meaning: '本季 EPS 比去年同季多出的幅度，用過去 8 季的變動幅度衡量。',
        higher: '門檻越高，同時成立的機會越少。',
        lower: '門檻越低，越常成立，訊號越弱。',
        typical: '附錄 L 登記的驗證用 1，和盈餘驚喜相同。',
        pitfall: '季報一季才更新一次，盈餘條件會維持一整季。',
      }),
      p('atrStop', '停損：ATR 倍數（0 不設）', 0, 0, 10, 0.5, atrStopHelp('預設 0：條件不再成立就出場；需要固定停損時常用 2～3 倍。')),
      ...FILTER_PARAMS,
    ],
    multiSymbol: false,
    backtestable: true,
    needs: ['revenue', 'eps'],
  },
  discretionary: {
    label: '自訂（文字規則）',
    origin: '個人交易計畫',
    summary: '無法用範本表達的策略，例如基本面選股或事件交易；只寫交易計畫，不能自動回測。',
    entry: '',
    exit: '',
    params: [],
    multiSymbol: false,
    backtestable: false,
  },
}

export interface SettingHelp {
  meaning: string
  howToChoose: string
  pitfall: string
}

// Backtest settings other than the template's own parameters.
export const BACKTEST_SETTING_HELP: Record<'period' | 'capital' | 'fees' | 'sizing' | 'risk' | 'oos', SettingHelp> = {
  period: {
    meaning: '回測使用的歷史區間；開始日之前會多抓資料讓均線先算好。',
    howToChoose: '至少 5 年，最好包含一次空頭（台股 2015、2018、2020、2022）與一次多頭，才看得出策略在不同環境的表現。',
    pitfall: '只挑多頭期間會讓所有做多策略都很好看；改期間找最佳結果也是一種過度最佳化。',
  },
  capital: {
    meaning: '起始資金，用來計算股數與最低手續費。',
    howToChoose: '用你實際打算投入這個策略的金額，也就是交易部位 × 這個策略的分配比例。',
    pitfall: '資金太小時，高價股買不到一張、最低手續費 20 元占比高，結果會比實際差。',
  },
  fees: {
    meaning: '台股手續費 0.1425% 乘上券商折扣（最低 20 元），賣出另課證交稅：股票 0.3%、ETF 0.1%。',
    howToChoose: '填你券商的實際折扣（例如 2.8 折填 0.28）。不確定時用 1 偏保守。',
    pitfall: '交易次數多的策略對成本很敏感；用 0 折扣測出來的報酬，實單一定做不到。',
  },
  sizing: {
    meaning: '等額：每個標的平均分配並全額投入。風險部位法：依 ATR 停損距離決定股數，讓每筆的最大虧損等於資金的固定比例。',
    howToChoose: '要和實單一致：實單會依每筆風險 1% 下單，就用風險部位法；只想比較進出場邏輯，用等額。',
    pitfall: '風險部位法常常不會全額投入，報酬較低但回撤也小；比較時要看夏普比率與最大回撤，不能只看報酬。',
  },
  risk: {
    meaning: '風險部位法下，每筆停損時賠掉資金的百分比。',
    howToChoose: '預設帶入策略卡的設定，策略卡又不能超過投資政策的上限（通常 1%）。新手 0.5～1%。',
    pitfall: '調高風險會等比例放大報酬與回撤；連續 10 次停損在 2% 風險下就是約 −18%。',
  },
  oos: {
    meaning: '把最後一段期間保留為「樣本外」：調參數時不看它，最後才用來驗證。',
    howToChoose: '常用 20～30%。期間 10 年時，30% 約是最後 3 年。',
    pitfall: '看過樣本外結果再回去改參數，樣本外就變成樣本內，驗證失效。設 0 時無法通過行動路線 4.2。',
  },
}

// The extra data a card needs: its template's, and the filters it uses.
export function dataNeedsOf(template: StrategyTemplate, params: Record<string, number>): ExtraKind[] {
  const p = resolveParams(template, params)
  const out = new Set<ExtraKind>(STRATEGY_TEMPLATES[template].needs ?? [])
  if (p.marginRiseMax > 0) out.add('margin')
  if (p.shortRiseMax > 0) out.add('short')
  return [...out]
}

export function defaultParams(template: StrategyTemplate): Record<string, number> {
  return Object.fromEntries(STRATEGY_TEMPLATES[template].params.map((x) => [x.key, x.default]))
}

// Stored params may predate a template change; fill gaps with defaults.
export function resolveParams(template: StrategyTemplate, params: Record<string, number>): Record<string, number> {
  return { ...defaultParams(template), ...params }
}

// "TW:0050" → { market: 'TW', code: '0050' }. Bare codes default to TW.
export function parseSymbol(symbol: string): { market: 'TW' | 'US'; code: string } {
  const [a, b] = symbol.includes(':') ? symbol.split(':') : ['TW', symbol]
  return { market: a.toUpperCase() === 'US' ? 'US' : 'TW', code: b.trim().toUpperCase() }
}

export function formatSymbol(symbol: string): string {
  const { market, code } = parseSymbol(symbol)
  return market === 'TW' ? code : `${code}（美）`
}

// Free text "0050, 2330, US:SPY" → normalized keys.
export function parseSymbolList(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => {
          const { market, code } = parseSymbol(t)
          return `${market}:${code}`
        }),
    ),
  ]
}
