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

/**
 * Pull-to-refresh on Home and Inbox: the light refresh (the lists, as the app always did), with a spinner only for
 * the pull itself. The app's own refreshes (start, back online) set session.isRefreshing too; drawing the spinner
 * for those put it over Home's greeting (Sam, Dec 15). No toast: the lists changing is the answer.
 */
export function usePullRefresh() {
  const session = useSession()
  const [refreshing, setRefreshing] = useState(false)
  const refresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await session.refresh()
    } finally {
      setRefreshing(false)
    }
  }
  return { refreshing, refresh }
}
