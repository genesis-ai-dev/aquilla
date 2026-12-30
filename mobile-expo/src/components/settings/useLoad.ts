'use no memo'
// Organization pages read the server through session.server.org (data/org.ts) and keep the last answer in memory,
// so going back and forth shows it at once; a change made on one page reads the list again wherever it shows.
// Offline, the last answer stays and the page says it refreshes when the connection is back.

import { useEffect, useState } from 'react'
import { useSession } from '../../state/app'

const kept = new Map<string, unknown>()
const stale = new Set<(key: string) => void>()

/** Reads a list again wherever it shows (after a change made on another page or sheet). */
export function invalidate(key: string) {
  for (const l of stale) l(key)
}

export function keptValue<T>(key: string): T | undefined {
  return kept.get(key) as T | undefined
}

export function keepValue(key: string, v: unknown) {
  kept.set(key, v)
}

export function useLoad<T>(key: string, load: () => Promise<T>) {
  const session = useSession()
  const [, bump] = useState(0)
  // Loading from the first draw when nothing is kept yet, so a page never says "nobody" before it asked
  const [state, setState] = useState<{ loading: boolean; error?: string }>(() => ({ loading: !kept.has(key) }))
  const reload = () => {
    if (!session.canReach) return setState({ loading: false, error: kept.has(key) ? undefined : 'Offline: this shows when you’re back online.' })
    setState({ loading: true })
    load().then(
      (v) => {
        kept.set(key, v)
        setState({ loading: false })
        bump((n) => n + 1)
      },
      (e: unknown) => setState({ loading: false, error: e instanceof Error ? e.message : 'It didn’t load.' }),
    )
  }
  useEffect(reload, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const l = (k: string) => k === key && reload()
    stale.add(l)
    return () => {
      stale.delete(l)
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return { data: kept.get(key) as T | undefined, ...state, reload }
}
