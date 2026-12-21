import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppStore } from '../../lib/storage/appStore'
import { describeAiError } from '../../lib/ai/client'
import { isDemoActive } from '../../lib/demo/demoMode'
import { CHECK_EVERY_MS, awaitingClose, closeDue, routineDue, routineRunning, taipeiDate } from '../../lib/paper/autoRoutine'
import { useRoutineRunner } from '../../lib/paper/useRoutineRunner'
import { caughtUpNote, routineCounts } from '../../lib/paper/routine'
import { RoutineProgressPanel } from './RoutineProgressPanel'
import { useMarketCalendar } from '../../lib/market/useMarketCalendar'

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Taipei' })

// 「上次更新 11/23 15:02」 next to the routine's buttons.
export function AutoRanNote() {
  const ranAt = useAppStore((s) => s.paperRoutineRanAt)
  if (!ranAt) return null
  return <span className="ml-1">・上次更新 {taipeiDate(ranAt).slice(5).replace('-', '/')} {timeOf(ranAt)}</span>
}

// Mounted once in the app shell: after each trading day's close (14:30),
// the first page opened, or one left open, runs 更新收盤價並產生建議 by
// itself (handbook 10 §7). A small panel shows the progress and stays
// with the summary until closed.
export function AutoPaperRoutine() {
  const hasAccounts = useAppStore((s) => s.paperAccounts.length > 0)
  const ranAt = useAppStore((s) => s.paperRoutineRanAt)
  const closeDate = useAppStore((s) => s.paperRoutineCloseDate)
  // Market holidays first: on one, no close is due and nothing is fetched.
  const calendarReady = useMarketCalendar()
  const [now, setNow] = useState(() => new Date())
  // Each attempt mounts a fresh runner; 0 = none showing.
  const [attempt, setAttempt] = useState(0)

  const [online, setOnline] = useState(() => navigator.onLine)

  // Check every few minutes, also in a background tab (a page left open
  // runs at 14:30 without being looked at), and at once when the computer
  // wakes: the tab comes back to the front, the window gets focus, or the
  // network returns.
  useEffect(() => {
    const check = () => {
      setOnline(navigator.onLine)
      setNow(new Date())
    }
    const id = window.setInterval(check, CHECK_EVERY_MS)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    window.addEventListener('online', check)
    window.addEventListener('offline', check)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
      window.removeEventListener('online', check)
      window.removeEventListener('offline', check)
    }
  }, [])

  // Offline (just after waking, say) it waits for the network.
  const due = hasAccounts && online && calendarReady && !isDemoActive() && routineDue(now, ranAt, closeDate) && !routineRunning()
  // A run that fetched nothing leaves the close due, so the next check
  // (or the computer waking) tries again.
  useEffect(() => {
    if (due) setAttempt((a) => a + 1)
  }, [due, now])

  return attempt > 0 ? <Runner key={attempt} onClose={() => setAttempt(0)} /> : null
}

function Runner({ onClose }: { onClose: () => void }) {
  const { run, step, progress, result, regimeLoading } = useRoutineRunner()
  const [error, setError] = useState<string | null>(null)
  const started = useRef(false)

  useEffect(() => {
    if (started.current || regimeLoading) return
    started.current = true
    withOtherTabs(run)
      .then((ran) => {
        // A button, or another tab, got there first: nothing to show.
        if (!ran) onClose()
      })
      .catch((e) => setError(describeAiError(e)))
  }, [regimeLoading, run, onClose])

  const finished = progress?.phase === 'finished' || !!error
  return (
    <div className="fixed bottom-4 left-4 z-40 w-[26rem] max-w-[calc(100vw-2rem)] rounded-lg border border-gray-200 bg-white p-3 shadow-lg dark:border-gray-700 dark:bg-gray-800">
      <div className="flex items-baseline gap-2">
        <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">收盤後自動更新虛擬帳戶</p>
        {finished && (
          <button type="button" onClick={onClose} className="ml-auto text-xs font-medium text-gray-600 hover:underline dark:text-gray-400" aria-label="關閉">
            關閉
          </button>
        )}
      </div>
      {!progress && !error && <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">{regimeLoading ? '讀取局勢中…' : (step ?? '準備中…')}</p>}
      {progress && <RoutineProgressPanel progress={progress} detail={step} compact />}
      {error && <p className="mt-2 text-xs text-red-700 dark:text-red-400">{error}</p>}
      {result && !routineCounts(result) && <p className="mt-2 text-xs text-red-700 dark:text-red-400">一個收盤價都沒有取得（可能網路還沒連上），網路恢復或 5 分鐘後會自動再試</p>}
      {result && <LateCloseNote latest={result.latestClose} />}
      {result && caughtUpNote(result) && <p className="mt-2 text-xs text-gray-700 dark:text-gray-300">{caughtUpNote(result)}</p>}
      {result && result.failed.length > 0 && <p className="mt-2 text-xs text-red-700 dark:text-red-400">{result.failed.map((f) => `${f.name} 失敗：${describeAiError(f.error)}`).join('；')}</p>}
      {finished && (
        <Link to="/sim/paper" onClick={onClose} className="mt-2 inline-block text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-400">
          到虛擬帳戶看建議 →
        </Link>
      )}
    </div>
  )
}

// Several tabs of the site (one left open, one opened by the 14:35
// schedule) must not run the day twice: one tab at a time holds the lock,
// and each first reloads the data another tab may have saved, then checks
// again whether the close is still due.
async function withOtherTabs(run: () => Promise<boolean>): Promise<boolean> {
  const fresh = async () => {
    await useAppStore.persist.rehydrate()
    const s = useAppStore.getState()
    return s.paperAccounts.length > 0 && routineDue(new Date(), s.paperRoutineRanAt, s.paperRoutineCloseDate) ? run() : false
  }
  if (!navigator.locks) return fresh()
  return navigator.locks.request('pfm:paper-routine', { ifAvailable: true }, (lock) => (lock ? fresh() : false))
}

// The run got an older close than the day's: FinMind not out yet (it tries
// again), or, from 17:30, a holiday or late data.
export function LateCloseNote({ latest }: { latest: string | null }) {
  const now = new Date()
  const due = closeDue(now)
  if (!latest || latest >= due) return null
  return (
    <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
      資料來源還沒有 {due} 的收盤，這次用的是 {latest} 的收盤；
      {awaitingClose(now, now.toISOString(), latest) ? '15 分鐘後自動再抓，最晚到 17:30' : '已過 17:30，視為休市或資料延誤，下個交易日收盤後再更新'}
    </p>
  )
}
