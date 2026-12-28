/**
 * Online/offline status (Phase 5 task 5) — reads the Rust-side connectivity
 * loop (`src-tauri/src/connectivity.rs`, started at app boot, polling every
 * 10s) instead of re-implementing polling on the JS side. `get_connectivity`
 * gives the current value on mount; `connectivity://changed` pushes updates in
 * between polls.
 *
 * The Rust side does not know which backend this build talks to, so it probes
 * nothing until we hand it `AUTH_BASE` (see `ensureProbeUrl`). Hardcoding the
 * host there meant a dev build reported PRODUCTION's reachability — it would
 * say "online" while its own API was unreachable and nothing was syncing.
 */
import { useEffect, useState, useSyncExternalStore } from "react"
import { isTauriRuntime } from "./is-tauri"
import { AUTH_BASE } from "@/lib/frontier/auth"

interface ConnectivityChangedPayload {
  online: boolean
}

/**
 * Tell Rust what to probe. Memoized — every call site can await it cheaply.
 *
 * Exported as `startConnectivityProbe` and called from OfflineStoreProvider at
 * app boot, not just from `useConnectivity`: the only consumer of that hook is
 * ConnectivityStatusChip, which mounts in the editor, so relying on it alone
 * left connectivity Unknown everywhere else in the app.
 */
let probeUrlSent: Promise<void> | null = null
function ensureProbeUrl(): Promise<void> {
  probeUrlSent ??= (async () => {
    const { invoke } = await import("@tauri-apps/api/core")
    await invoke("set_connectivity_probe_url", { url: AUTH_BASE })
  })().catch((error: unknown) => {
    // Let a later call retry rather than wedging connectivity as Unknown for
    // the life of the process (e.g. IPC bridge not ready yet). Rethrown for
    // watchConnectivity, which retries on it; the other callers catch it and
    // carry on.
    probeUrlSent = null
    throw error
  })
  return probeUrlSent
}

/**
 * One-shot connectivity check for non-React call sites — no event
 * subscription, just the current value. `null` outside Tauri or if the IPC
 * bridge isn't ready. Used by the completion path (Phase 6) to decide whether
 * a chat/completion request should route to the local LLM proxy instead of
 * the hosted provider.
 */
export async function isOnline(): Promise<boolean | null> {
  if (!isTauriRuntime()) return null
  try {
    const { invoke } = await import("@tauri-apps/api/core")
    // A failed hand-off is retried by the next caller; Rust may still have a
    // reading (an earlier hand-off), so ask anyway.
    await ensureProbeUrl().catch(() => {})
    // `null` here is Rust's "no probe has completed yet", which means the same
    // thing to callers as the not-Tauri case: unknown.
    return (await invoke<boolean | null>("get_connectivity")) ?? null
  } catch {
    return null
  }
}

/** `null` outside Tauri, or before the first `get_connectivity` call resolves. */
export function useConnectivity(): boolean | null {
  const [online, setOnline] = useState<boolean | null>(null)

  useEffect(() => {
    if (!isTauriRuntime()) return
    let cancelled = false
    let unlisten: (() => void) | undefined

    async function boot(): Promise<void> {
      // Dynamically imported so the plain browser SPA (which hits this
      // module's isTauriRuntime() check but never gets past it) never pulls
      // @tauri-apps/api into its bundle — same convention as the LiveStore
      // worker imports in store.ts.
      const [{ invoke }, { listen }] = await Promise.all([
        import("@tauri-apps/api/core"),
        import("@tauri-apps/api/event"),
      ])
      // Not fatal here: without the listener below this mount would stay
      // unknown for good. A later caller retries the hand-off, and the
      // change event reports the reading once Rust has one.
      await ensureProbeUrl().catch(() => {})
      const initial = await invoke<boolean | null>("get_connectivity")
      if (cancelled) return
      // Stays null (chip hidden) until the first probe lands, rather than
      // asserting a state nothing has measured yet.
      setOnline(initial ?? null)
      unlisten = await listen<ConnectivityChangedPayload>("connectivity://changed", (event) => {
        setOnline(event.payload.online)
      })
      if (cancelled) unlisten?.()
    }
    // isTauriRuntime() already gates this to the real desktop shell, but a
    // stale/mocked window.__TAURI__ (tests) or a not-yet-ready IPC bridge
    // must not surface as an unhandled rejection — this hook degrades to
    // "unknown" (null) exactly like the not-Tauri case above.
    void boot().catch(() => {})

    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  return online
}

/** Connectivity for non-React code. `null` = unknown (web, or no probe yet). */
export interface ConnectivitySource {
  current(): boolean | null
  /** Called on every change reported by the Rust loop; returns an unsubscribe. */
  subscribe(listener: (online: boolean | null) => void): () => void
}

let latestOnline: boolean | null = null
let watching = false
let listening = false
let watchRetryMs = 0
let watchRetryTimer: ReturnType<typeof setTimeout> | null = null
const WATCH_RETRY_MAX_MS = 5_000
const connectivityListeners = new Set<(online: boolean | null) => void>()

function publishConnectivity(online: boolean | null): void {
  if (online === latestOnline) return
  latestOnline = online
  for (const listener of connectivityListeners) listener(online)
}

/** Starts (once) mirroring the Rust loop into `latestOnline`. */
function watchConnectivity(): void {
  // A pending retry owns the next attempt. current() is useDesktopConnectivity's
  // getSnapshot and runs on every render; starting an attempt from there would
  // cancel the backoff and fire the IPC calls again on each render.
  if (watching || watchRetryTimer != null || !isTauriRuntime()) return
  watching = true
  void (async () => {
    const [{ invoke }, { listen }] = await Promise.all([
      import("@tauri-apps/api/core"),
      import("@tauri-apps/api/event"),
    ])
    // A failed hand-off must not keep us from listening and reading Rust's
    // value: it may already hold a URL from an earlier hand-off (a hot bundle
    // on an older shell), and a reading stuck at Unknown sends an expired
    // offline session to sign-in. The failure is rethrown afterwards, so the
    // retry below still retries the hand-off.
    const handOffError = await ensureProbeUrl().then(
      () => null,
      (error: unknown) => error ?? new Error("set_connectivity_probe_url failed"),
    )
    // Once only: a retry after a failed `get_connectivity` must not stack a
    // second listener on the first.
    if (!listening) {
      await listen<ConnectivityChangedPayload>("connectivity://changed", (event) => publishConnectivity(event.payload.online))
      listening = true
    }
    publishConnectivity((await invoke<boolean | null>("get_connectivity")) ?? null)
    if (handOffError != null) throw handOffError
    watchRetryMs = 0
  })().catch(() => {
    // Same degradation as useConnectivity: unknown until a retry succeeds.
    // Retry on our own, not only on the next current()/subscribe call: an
    // idle screen may make none before CONNECTIVITY_UNKNOWN_WAIT_MS runs out,
    // and an offline launch would then fall through to sign-in.
    watching = false
    watchRetryMs = Math.min(Math.max(watchRetryMs * 2, 250), WATCH_RETRY_MAX_MS)
    watchRetryTimer ??= setTimeout(() => {
      watchRetryTimer = null
      watchConnectivity()
    }, watchRetryMs)
  })
}

export const desktopConnectivity: ConnectivitySource = {
  current() {
    watchConnectivity()
    return latestOnline
  },
  subscribe(listener) {
    watchConnectivity()
    connectivityListeners.add(listener)
    return () => {
      connectivityListeners.delete(listener)
    }
  },
}

/**
 * {@link desktopConnectivity} as a hook. Unlike {@link useConnectivity} it
 * starts from the app-wide last known value instead of `null` on every mount,
 * so a component mounted mid-session doesn't spend its first renders "unknown".
 */
export function useDesktopConnectivity(): boolean | null {
  return useSyncExternalStore(desktopConnectivity.subscribe, desktopConnectivity.current, () => null)
}

/** Desktop-only: begin probing the backend this build talks to. No-op on web. */
export function startConnectivityProbe(): void {
  if (!isTauriRuntime()) return
  void ensureProbeUrl().catch(() => {})
}
