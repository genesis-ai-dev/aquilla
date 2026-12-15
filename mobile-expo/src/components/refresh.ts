// Pull to refresh, for real (Sam, Dec 12: "not just the animation"): session.refreshNow() asks the server, sends what
// waits and reads every change; the spinner stays until that work is done and then says how it went.

import { useState } from 'react'
import { useSession } from '../state/app'
import { notify } from './toast'

export function useRealRefresh() {
  const session = useSession()
  const [refreshing, setRefreshing] = useState(false)
  const refresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      const r = await session.refreshNow()
      notify(r.ok ? 'Up to date.' : r.reason)
    } catch (e) {
      notify(e instanceof Error ? `Couldn’t refresh: ${e.message}` : 'Couldn’t refresh.')
    } finally {
      setRefreshing(false)
    }
  }
  return { refreshing, refresh }
}
