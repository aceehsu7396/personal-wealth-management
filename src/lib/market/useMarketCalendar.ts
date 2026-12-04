import { useEffect, useState } from 'react'
import { calendarLoaded, loadMarketCalendar } from './tradingCalendar'

// True once the market holidays are loaded (or failed to load): until
// then a holiday would look like a trading day whose close is due.
export function useMarketCalendar(): boolean {
  const [ready, setReady] = useState(calendarLoaded)
  useEffect(() => {
    let on = true
    void loadMarketCalendar().then(() => on && setReady(true))
    return () => {
      on = false
    }
  }, [])
  return ready
}
