import { analyticsAccount } from "@/lib/analytics-account"
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  addSession, activateSession, clearSession, listSessions, removeSession,
  loadAccountsSnapshot, publishDataOwner, rememberSessionJwt, subscribeSession, sessionKey,
  type SessionSummary,
} from "@/lib/frontier/session-store"
import {
  activateClientDataScope,
  clearPreviousAccountData,
} from "@/lib/frontier/account-data-boundary"
import type { FrontierSession } from "@/lib/frontier/types"
import { forgetAllOrgDirectories, forgetOrgDirectory } from "@/lib/offline/org-directory-cache"

export const SESSION_LOAD_TIMEOUT_MS = 5_000

async function loadSnapshotWithTimeout() {
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      loadAccountsSnapshot(),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error("Session storage did not respond")),
          SESSION_LOAD_TIMEOUT_MS,
        )
      }),
    ])
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId)
  }
}

/** Flat records of strings (sessions, their summaries): equal field by field. */
function sameFlatRecord<T extends object>(a: T | null, b: T | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const left = Object.entries(a)
  const right = b as Record<string, unknown>
  return left.length === Object.keys(b).length && left.every(([key, value]) => Object.is(value, right[key]))
}

function sameSummaries(a: SessionSummary[], b: SessionSummary[]): boolean {
  return a.length === b.length && a.every((summary, i) => sameFlatRecord(summary, b[i]))
}

class AccountTransitionFailure extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = "AccountTransitionFailure"
  }
}

function useAccountsState(enabled = true) {
  const qc = useQueryClient()
  const [active, setActive] = useState<FrontierSession | null>(null)
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [hydrated, setHydrated] = useState(false)
  const [analyticsRevision, setAnalyticsRevision] = useState(0)
  const [loadError, setLoadError] = useState<Error | null>(null)
  const [transitionError, setTransitionError] = useState<Error | null>(null)
  const refreshRequestRef = useRef(0)
  // Active session key seen by the last refresh. `undefined` = not yet loaded
  // (so the first load never triggers a clear). When a refresh observes a
  // DIFFERENT active key than before — e.g. another tab switched accounts and
  // pinged us (FRO-367) — drop this tab's React Query cache so no prior-account
  // data survives the switch. The switching tab clears via `activate` too;
  // both clears are idempotent.
  const prevKeyRef = useRef<string | null | undefined>(undefined)

  const applySnapshot = useCallback(async (
    snapshot: Awaited<ReturnType<typeof loadAccountsSnapshot>>,
    requestId: number,
  ) => {
    if (refreshRequestRef.current !== requestId) return
    const { active: nextActive, sessions: nextSessions } = snapshot
    const key = nextActive ? sessionKey(nextActive) : null
    const previousKey = prevKeyRef.current === undefined
      ? snapshot.dataOwner
      : prevKeyRef.current
    const identityChanged = previousKey !== undefined && previousKey !== key
    const leavingAccount = identityChanged && previousKey !== null

    if (identityChanged) {
      setLoading(true)
      qc.clear()
      // A null previous key may represent a real local-only workspace. First
      // login must not erase those projects; only data owned by a prior signed
      // account is disposable during an identity transition.
      if (leavingAccount) {
        try {
          await clearPreviousAccountData()
        } catch (error) {
          throw new AccountTransitionFailure(error)
        }
        if (refreshRequestRef.current !== requestId) return
      }
    }
    // Switch owner-scoped stores before exposing the matching React identity.
    // Until this point consumers either see the prior account or the global
    // neutral loading boundary; they can never pair the new JWT with old data.
    try {
      await activateClientDataScope(key, { claimLegacy: snapshot.dataOwner === undefined && (!nextActive?.accountId || key === nextActive.username) })
    } catch (error) {
      throw new AccountTransitionFailure(error)
    }
    const published = await publishDataOwner(key)
    if (!published || refreshRequestRef.current !== requestId) return
    prevKeyRef.current = key
    // AQU-2654: every read builds new objects, and the store is re-read on
    // every return to the tab (session-store's focus/visibility reconcile). A
    // new object with the same account in it is a new context value: every
    // consumer of the session re-rendered, and every effect keyed on the
    // session object re-ran, for a read that found nothing changed. Keep the
    // objects React already has unless a field moved.
    setActive(previous => sameFlatRecord(previous, nextActive) ? previous : nextActive)
    setSessions(previous => sameSummaries(previous, nextSessions) ? previous : nextSessions)
    setHydrated(true)
    setAnalyticsRevision(value => value + 1)
    setLoadError(null)
    setTransitionError(null)
    setLoading(false)
  }, [qc])

  // Collection may start only after React commits the matching identity/DOM.
  // Storage transitions invalidate synchronously before any async work.
  useLayoutEffect(() => {
    if (!enabled || !hydrated || loading || loadError || transitionError) return
    void analyticsAccount.activate(active)
    return analyticsAccount.invalidate
  }, [active, enabled, hydrated, loading, loadError, transitionError, analyticsRevision])

  // `loading` means "the first read hasn't landed yet", NOT "a refresh is in
  // flight". Re-entering it on every notification blanked whole pages behind
  // their loading gate mid-interaction: an email backfill (or any session
  // write) would unmount the open account menu along with the rest of the
  // page, destroying its local `open` state. Revalidations are silent; state
  // swaps atomically when the read resolves.
  const refresh = useCallback(async () => {
    if (!enabled) return
    analyticsAccount.invalidate()
    const requestId = ++refreshRequestRef.current
    setTransitionError(null)
    try {
      const snapshot = await loadSnapshotWithTimeout()
      await applySnapshot(snapshot, requestId)
    } catch (error) {
      if (refreshRequestRef.current !== requestId) return
      const normalized = error instanceof Error ? error : new Error(String(error))
      if (error instanceof AccountTransitionFailure) setTransitionError(normalized)
      else setLoadError(normalized)
    } finally {
      if (refreshRequestRef.current === requestId) setLoading(false)
    }
  }, [applySnapshot, enabled])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void refresh()
    const un = subscribeSession(() => {
      if (!cancelled) void refresh()
    })
    return () => {
      cancelled = true
      // Invalidate an in-flight IDB read so it cannot publish into an
      // unmounted provider after its timeout or storage request resolves.
      analyticsAccount.invalidate()
      refreshRequestRef.current += 1
      un()
    }
  }, [enabled, refresh])

  const adopt = useCallback(async (session: FrontierSession) => {
    analyticsAccount.invalidate()
    const requestId = ++refreshRequestRef.current
    const key = sessionKey(session)
    const previousKey = prevKeyRef.current
    const identityChanged = previousKey !== undefined && previousKey !== key
    const leavingAccount = identityChanged && previousKey !== null
    setTransitionError(null)
    try {
      if (identityChanged) {
        setLoading(true)
        qc.clear()
        if (leavingAccount) {
          await clearPreviousAccountData()
          if (refreshRequestRef.current !== requestId) return
        }
      }
      await activateClientDataScope(key, { claimLegacy: previousKey === undefined && (!session.accountId || key === session.username) })
      const published = await publishDataOwner(key)
      if (!published || refreshRequestRef.current !== requestId) return
      prevKeyRef.current = key
      setActive(session)
      setHydrated(true)
      setAnalyticsRevision(value => value + 1)
      setSessions((current) => {
        const next: SessionSummary = {
          key,
          username: session.username,
          email: session.email,
          createdAt: session.createdAt,
          active: true,
        }
        return [
          ...current.filter((candidate) => candidate.key !== key).map((candidate) => ({
            ...candidate,
            active: false,
          })),
          next,
        ]
      })
      setLoadError(null)
    } catch (error) {
      const normalized = error instanceof Error ? error : new Error(String(error))
      setTransitionError(normalized)
      throw normalized
    } finally {
      if (refreshRequestRef.current === requestId) setLoading(false)
    }
  }, [qc])

  const add = useCallback(async (s: FrontierSession) => {
    await addSession(s)
    await refresh()
  }, [refresh])
  // Switching accounts drops the prior account's cached projects (thin
  // client: the server re-supplies them for the newly-active session) and
  // wipes the in-memory React Query cache so no prior-account data lingers.
  const activate = useCallback(async (key: string) => {
    await activateSession(key)
    await refresh()
  }, [refresh])
  // Removing the active account auto-promotes another session; clear the
  // query cache so the UI reflects whatever account is now active (or none).
  // Signing out also drops that account's cached org lists (desktop offline
  // view): org names must not outlive the account on a shared machine. Keyed
  // by username, so only when no other session here is the same user. Both
  // read from the store at call time, not from `sessions` state: a caller
  // holding a stale (or not yet loaded) list must not skip the forget.
  const remove = useCallback(async (key: string) => {
    const removed = (await listSessions()).find((s) => s.key === key)
    await removeSession(key)
    if (removed && !(await listSessions()).some((s) => s.username === removed.username)) {
      forgetOrgDirectory(removed.username)
    }
    await refresh()
  }, [refresh])
  const removeAll = useCallback(async () => {
    await clearSession()
    forgetAllOrgDirectories()
    await refresh()
  }, [refresh])

  // One value object while nothing in it changed: this is the context value,
  // and `analyticsRevision` (not part of it) moves on every reconcile.
  return useMemo(() => ({
    active,
    sessions,
    loading,
    hydrated,
    loadError,
    transitionError,
    retryLoad: refresh,
    retryTransition: refresh,
    adopt,
    add,
    activate,
    remove,
    removeAll,
  }), [active, sessions, loading, hydrated, loadError, transitionError, refresh, adopt, add, activate, remove, removeAll])
}

type AccountsContextValue = ReturnType<typeof useAccountsState>

const AccountsContext = createContext<AccountsContextValue | null>(null)

/**
 * Loads the browser's active account once and shares it with every session
 * consumer. Without this provider each useFrontierSession/useAccounts caller
 * independently read IndexedDB and subscribed to account changes, producing
 * staggered first-paint states and unnecessary storage work.
 */
export function AccountsProvider({ children }: { children: ReactNode }) {
  const value = useAccountsState()
  rememberSessionJwt(value.active?.jwt ?? null)
  return createElement(AccountsContext.Provider, { value }, children)
}

export function useAccounts() {
  const shared = useContext(AccountsContext)
  // Keep hooks/components independently renderable in focused tests and small
  // standalone entry points. The disabled local state performs no IDB reads or
  // subscriptions when the app-level provider is present.
  const local = useAccountsState(shared == null)
  return shared ?? local
}
