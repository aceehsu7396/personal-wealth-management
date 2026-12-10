import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useAppStore } from '../../lib/storage/appStore'
import { useJourney } from '../../lib/useJourney'
import { Field, inputClass } from './FormField'

const percent = z.coerce.number().min(0, '不可為負數').max(100, '不可超過 100')

const formSchema = z
  .object({
    targetYears: z.coerce.number().min(1).max(50),
    coreTwEquityPercent: percent,
    coreGlobalEquityPercent: percent,
    coreBondCashPercent: percent,
    satellitePercent: percent,
    maxSinglePositionPercent: percent,
    maxHighConvictionPositionPercent: percent,
    maxSectorPercentOfSatellite: percent,
    maxUsdExposurePercent: percent,
    marginOfSafetyPercent: z.coerce.number().min(0).max(90),
    maxDrawdownTolerancePercent: percent,
    drawdownCircuitBreakerPercent: percent,
    reviewDrawdownFromCostPercent: percent,
    riskPerTradePercent: z.coerce.number().min(0.1, '至少 0.1').max(5, '不建議超過 5'),
    maxOpenPositions: z.coerce.number().int().min(1).max(30),
    maxConsecutiveLosses: z.coerce.number().int().min(2, '至少 2').max(10),
    monthlyLossLimitPercent: z.coerce.number().min(1, '至少 1').max(20, '不建議超過 20'),
    targetVolatilityPercent: z.coerce.number().min(5).max(40),
    brokerFeeDiscount: z.coerce.number().min(0.1, '至少 0.1').max(1, '1 代表不打折'),
  })
  .refine(
    (v) =>
      Math.abs(
        v.coreTwEquityPercent +
          v.coreGlobalEquityPercent +
          v.coreBondCashPercent +
          v.satellitePercent -
          100,
      ) < 0.01,
    {
      message: '核心三類 + 交易部位的合計必須等於 100%',
      path: ['satellitePercent'],
    },
  )
  .refine(
    (v) => v.drawdownCircuitBreakerPercent <= v.maxDrawdownTolerancePercent,
    {
      message: '熔斷門檻應小於或等於最大回撤容忍度',
      path: ['drawdownCircuitBreakerPercent'],
    },
  )
  .refine(
    (v) => v.maxSinglePositionPercent <= v.maxHighConvictionPositionPercent,
    {
      message: '一般單檔上限應小於或等於高信心上限',
      path: ['maxSinglePositionPercent'],
    },
  )

type FormInput = z.input<typeof formSchema>
type FormOutput = z.output<typeof formSchema>

// Allocation fields carry tool examples, so the page needs no separate table.
const FIELDS: { name: keyof FormOutput; label: string; step: string; hint?: string }[] = [
  { name: 'targetYears', label: '財務獨立目標年限（年）', step: '1' },
  { name: 'coreTwEquityPercent', label: '核心：台股大盤（%）', step: '1', hint: '例：0050、006208 或台股指數型基金' },
  {
    name: 'coreGlobalEquityPercent',
    label: '核心：美股/全球（%）',
    step: '1',
    hint: '例：VT、VOO、VTI 或全球指數型基金',
  },
  { name: 'coreBondCashPercent', label: '核心：債券/現金（%）', step: '1', hint: '例：BND、短期美債' },
  {
    name: 'satellitePercent',
    label: '交易部位（衛星）上限（%）',
    step: '1',
    hint: '依策略卡交易；實際上限再受學習階段限制，未使用的額度按比例留在核心',
  },
  {
    name: 'maxSinglePositionPercent',
    label: '單檔個股上限（占總資產 %）',
    step: '0.5',
  },
  {
    name: 'maxHighConvictionPositionPercent',
    label: '高信心單檔上限（%）',
    step: '0.5',
  },
  {
    name: 'maxSectorPercentOfSatellite',
    label: '單一產業上限（占交易部位額度 %）',
    step: '1',
  },
  { name: 'maxUsdExposurePercent', label: '美元資產上限（%）', step: '1' },
  { name: 'marginOfSafetyPercent', label: '預設安全邊際（%）', step: '1' },
  {
    name: 'maxDrawdownTolerancePercent',
    label: '最大回撤容忍度（%）',
    step: '1',
  },
  {
    name: 'drawdownCircuitBreakerPercent',
    label: '回撤熔斷門檻（%）',
    step: '1',
  },
  {
    name: 'reviewDrawdownFromCostPercent',
    label: '個股複查門檻：從成本下跌（%）',
    step: '1',
  },
  { name: 'riskPerTradePercent', label: '每筆停損風險（占交易部位 %）', step: '0.1' },
  { name: 'maxOpenPositions', label: '交易部位最多同時持有（檔）', step: '1' },
  { name: 'maxConsecutiveLosses', label: '連續虧損幾筆就暫停新建倉', step: '1' },
  { name: 'monthlyLossLimitPercent', label: '單月虧損上限（占交易部位 %）', step: '0.5' },
  { name: 'targetVolatilityPercent', label: '部位目標波動度（年化 %）', step: '1' },
  { name: 'brokerFeeDiscount', label: '券商手續費折扣（例如 0.28；1 為不打折）', step: '0.01' },
]

export function InvestmentPolicyForm() {
  const policy = useAppStore((s) => s.investmentPolicy)
  const { learning } = useJourney()
  const setInvestmentPolicy = useAppStore((s) => s.setInvestmentPolicy)

  const {
    register,
    watch,
    formState: { errors },
  } = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(formSchema),
    mode: 'onChange',
    defaultValues: Object.fromEntries(
      FIELDS.map((f) => [f.name, policy[f.name]]),
    ),
  })

  useEffect(() => {
    const subscription = watch((values) => {
      const result = formSchema.safeParse(values)
      if (!result.success) return
      setInvestmentPolicy(result.data)
    })
    return () => subscription.unsubscribe()
  }, [watch, setInvestmentPolicy])

  return (
    <>
    <form className="grid grid-cols-1 gap-5 sm:grid-cols-2">
      {FIELDS.map((f) => (
        <Field key={f.name} label={f.label} error={errors[f.name]?.message}>
          <input
            type="number"
            step={f.step}
            className={inputClass}
            {...register(f.name)}
          />
          {f.hint && (
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {f.hint}
              {f.name === 'satellitePercent' && `（目前階段${learning.title}，上限 ${learning.satelliteCapPercent}%）`}
            </p>
          )}
        </Field>
      ))}
    </form>
    <ExperimentSleeveForm />
    </>
  )
}

// The one-off experiment sleeve (handbook 10 §7「實驗部位」): its own capital, loss
// cap, target and period; cards marked as experiment trade it instead of
// the per-trade rule. Saved as typed; re-sign the policy after a change.
function ExperimentSleeveForm() {
  const experiment = useAppStore((s) => s.investmentPolicy.experiment)
  const setInvestmentPolicy = useAppStore((s) => s.setInvestmentPolicy)
  const [draft, setDraft] = useState(() => ({
    name: experiment?.name ?? '休假實驗部位',
    capital: String(experiment?.capital ?? 500000),
    maxLoss: String(experiment?.maxLoss ?? 100000),
    target: String(experiment?.target ?? 100000),
    start: experiment?.start ?? '',
    end: experiment?.end ?? '',
  }))
  const save = (next: typeof draft) => {
    setDraft(next)
    const [capital, maxLoss, target] = [Number(next.capital), Number(next.maxLoss), Number(next.target)]
    if (capital > 0 && maxLoss > 0 && maxLoss <= capital && target > 0) {
      setInvestmentPolicy({ experiment: { name: next.name.trim() || '休假實驗部位', capital, maxLoss, target, start: next.start, end: next.end } })
    }
  }
  const field = (key: keyof typeof draft, label: string, type: 'text' | 'number' | 'date', step?: string) => (
    <Field label={label}>
      <input type={type} step={step} className={inputClass} value={draft[key]} onChange={(e) => save({ ...draft, [key]: e.target.value })} />
    </Field>
  )
  return (
    <div className="mt-6 rounded-md border border-gray-200 p-4 dark:border-gray-700">
      <label className="flex items-center gap-2 text-sm font-medium text-gray-900 dark:text-gray-100">
        <input type="checkbox" checked={experiment !== null} onChange={(e) => (e.target.checked ? save(draft) : setInvestmentPolicy({ experiment: null }))} />
        實驗部位（選用）
      </label>
      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
        一次性的實驗：用自己的本金、虧損上限和目標，在期間內交易一次。標為「實驗部位」的策略卡不套用每筆風險與局勢倍數，改受這裡的上限約束；達到目標、虧損上限或期滿就全部賣出，不再進場。說明見手冊 10 §7「實驗部位」。修改後請重新簽署投資政策。
      </p>
      {experiment !== null && (
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-3">
          {field('name', '名稱', 'text')}
          {field('capital', '本金（元）', 'number', '10000')}
          {field('maxLoss', '虧損上限（元，虧到就停止）', 'number', '10000')}
          {field('target', '目標（元，賺到就全部賣出）', 'number', '10000')}
          {field('start', '開始日', 'date')}
          {field('end', '結束日（期滿全部賣出）', 'date')}
        </div>
      )}
    </div>
  )
}
