import { useState } from 'react'
import { useAppStore } from '../storage/appStore'
import { useJourney } from '../useJourney'
import { useRegime } from '../market/useRegime'
import { todayIsoDate } from '../market/twse'
import { routineCounts, runPaperRoutine, type RoutineProgress, type RoutineResult } from './routine'
import { claimRoutine, closeDue, releaseRoutine } from './autoRoutine'

// The paper accounts' daily work (closes, then suggestions) with its
// progress; shared by 執行今日例行 and the automatic run after the close.
export function useRoutineRunner() {
  const strategies = useAppStore((s) => s.tradingStrategies)
  const replacePaperAccount = useAppStore((s) => s.replacePaperAccount)
  const setRanAt = useAppStore((s) => s.setPaperRoutineRanAt)
  const weeklyDecisionDay = useAppStore((s) => s.tradingPrefs?.weeklyDecisionDay)
  const { policy } = useJourney()
  // Suggestions use the regime's stop width and multiplier: wait for it.
  const { ctx: regime, loading: regimeLoading } = useRegime()
  const [step, setStep] = useState<string | null>(null)
  const [progress, setProgress] = useState<RoutineProgress | null>(null)
  const [result, setResult] = useState<RoutineResult | null>(null)

  // False when another run (a button, or the automatic one) is under way.
  async function run(): Promise<boolean> {
    if (!claimRoutine()) return false
    setResult(null)
    setProgress(null)
    setStep('開始…')
    try {
      const accounts = useAppStore.getState().paperAccounts
      const res = await runPaperRoutine({
        accounts,
        strategies,
        policy,
        regime,
        today: todayIsoDate(),
        due: closeDue(new Date()),
        onStep: setStep,
        weeklyDecisionDay,
        latest: (id) => useAppStore.getState().paperAccounts.find((a) => a.id === id)!,
        funds: useAppStore.getState().paperFunds,
        save: replacePaperAccount,
        onProgress: setProgress,
      })
      setResult(res)
      if (routineCounts(res)) setRanAt(new Date().toISOString(), res.latestClose ?? undefined)
    } finally {
      setStep(null)
      releaseRoutine()
    }
    return true
  }

  return { run, step, progress, result, regimeLoading }
}
