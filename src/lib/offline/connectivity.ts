/**
 * Online/offline status (Phase 5 task 5) — reads the Rust-side connectivity
 * loop (`src-tauri/src/connectivity.rs`, woken by network and activity hints).
 * `get_connectivity`
 * gives the current value on mount; `connectivity://changed` pushes updates in
 * between polls.
 *
 * The Rust side does not know which backend this build talks to, so it probes
 * nothing until we hand it `AUTH_BASE` (see `ensureProbeUrl`). Hardcoding the
 * host there meant a dev build reported PRODUCTION's reachability — it would
 * say "online" while its own API was unreachable and nothing was syncing.
 */
import { useSyncExternalStore } from "react"
import { isTauriRuntime } from "./is-tauri"
import { watchNetworkHints } from "./network-observer"
import { AUTH_BASE } from "@/lib/frontier/auth"

interface ConnectivityChangedPayload {
  online: boolean
}

// One probe configuration and hint bridge per document. An older shell
// returns null for set_connectivity_probe_url and still runs its original loop.
let probeUrlSent: Promise<void> | null = null
let verifiedProbe = false
function ensureProbeUrl(): Promise<void> {
  probeUrlSent ??= (async () => {
    const { invoke } = await import("@tauri-apps/api/core")
    verifiedProbe = await invoke("set_connectivity_probe_url", { url: AUTH_BASE }) === true
    let supported = true
    watchNetworkHints(kind => {
      if (supported) void invoke("connectivity_hint", { kind }).catch(error => {
        // A temporary IPC failure must not disable hinting for this session.
        if (/not found|unknown command/i.test(String(error))) supported = false
      })
    })
  })().catch(error => {
    probeUrlSent = null
    throw error
  })
  return probeUrlSent
}

/** Only newer shells verify the response body and refuse portal redirects. */
export function hasVerifiedIdentityProbe(): boolean {
  return verifiedProbe
}

export interface ConnectivitySource {
  current(): boolean | null
  subscribe(listener: (online: boolean | null) => void): () => void
}

let latestOnline: boolean | null = null
const listeners = new Set<(online: boolean | null) => void>()
interface Watch {
  stop?: () => void
  retry?: ReturnType<typeof setTimeout>
}
let active: Watch | undefined

function publish(online: boolean | null): void {
  if (latestOnline === online) return
  latestOnline = online
  for (const listener of listeners) {
    try { listener(online) } catch (error) { console.warn("[connectivity] subscriber failed", error) }
  }
}

async function watch(watcher: Watch, delay = 1_000): Promise<void> {
  try {
    const [{ invoke }, { listen }] = await Promise.all([
      import("@tauri-apps/api/core"), import("@tauri-apps/api/event"), ensureProbeUrl(),
    ])
    if (active !== watcher) return
    // Subscribe before taking the snapshot. Any intervening event wins,
    // including an event received before listen() itself resolves.
    let changed = false
    const stop = await listen<ConnectivityChangedPayload>("connectivity://changed", event => {
      if (active !== watcher || typeof event.payload?.online !== "boolean") return
      changed = true
      publish(event.payload.online)
    })
    if (active !== watcher) return stop()
    watcher.stop = stop
    const initial = await invoke<boolean | null>("get_connectivity")
    if (active === watcher && !changed) publish(typeof initial === "boolean" ? initial : null)
  } catch {
    if (active !== watcher) return
    // Invalidate callbacks from this attempt, even if unlisten is delayed.
    const next: Watch = {}
    active = next
    watcher.stop?.()
    next.retry = setTimeout(() => void watch(next, Math.min(30_000, delay * 2)), delay)
  }
}

export const desktopConnectivity: ConnectivitySource = {
  current: () => latestOnline,
  subscribe(listener) {
    if (!isTauriRuntime()) return () => {}
    listeners.add(listener)
    if (!active) {
      active = {}
      void watch(active)
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size || !active) return
      const previous = active
      active = undefined
      latestOnline = null
      clearTimeout(previous.retry)
      previous.stop?.()
    }
  },
}

export function useConnectivity(): boolean | null {
  return useSyncExternalStore(desktopConnectivity.subscribe, desktopConnectivity.current, () => null)
}

/** A non-React caller can also read the shell before the first subscription. */
export async function isOnline(): Promise<boolean | null> {
  if (!isTauriRuntime()) return null
  if (latestOnline !== null) return latestOnline
  try {
    const { invoke } = await import("@tauri-apps/api/core")
    await ensureProbeUrl()
    const value = await invoke<boolean | null>("get_connectivity")
    return latestOnline ?? (typeof value === "boolean" ? value : null)
  } catch {
    return null
  }
}

export function startConnectivityProbe(): void {
  if (isTauriRuntime()) void ensureProbeUrl().catch(() => {})
}
