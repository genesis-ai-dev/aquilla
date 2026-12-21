// src/lib/completion/frontier-health.ts
// Lightweight availability probe for the aquilla-identity health endpoint.
// We hit /api/v2/health once per tab (cached for 60s) so the UI can enable AI
// controls without every callsite making its own network check.

import { useCallback, useEffect, useRef, useState } from "react"
import { hasVerifiedIdentityProbe, useConnectivity } from "@/lib/offline/connectivity"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { subscribeSession } from "@/lib/frontier/session-store"
import { AUTH_BASE } from "@/lib/frontier/auth"

// Phase D: repoint from api.frontierrnd.com to the local identity worker.
const HEALTH_URL = `${AUTH_BASE}/api/v2/health`
const TTL_MS = 60_000
const TIMEOUT_MS = 3_000

interface Snapshot {
  available: boolean
  checkedAt: number
}

let snapshot: Snapshot | null = null
let inflight: { controller: AbortController; result: Promise<boolean> } | null = null

function invalidateHealth() {
  snapshot = null
  inflight?.controller.abort()
  inflight = null
}

async function readHealth(signal: AbortSignal): Promise<boolean> {
  const response = await fetch(HEALTH_URL, { signal, cache: "no-store", redirect: "error" })
  if (response.status !== 200 || response.redirected) return false
  const body = await response.json()
  return body?.ok === true && body.name === "aquilla-identity"
}

export async function checkFrontierHealth(force = false): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    invalidateHealth()
    return false
  }
  // A forced check skips a completed result. All simultaneous callers still
  // share the current request, including focus and session notifications.
  if (inflight) return inflight.result
  if (!force && snapshot) {
    const age = Date.now() - snapshot.checkedAt
    if (age >= 0 && age < TTL_MS) return snapshot.available
  }
  const controller = new AbortController()
  const { signal } = controller
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS)
  const cancelled = new Promise<boolean>(resolve => {
    signal.addEventListener("abort", () => resolve(false), { once: true })
  })
  const result = Promise.race([readHealth(signal).catch(() => false), cancelled]).then(ok => {
    clearTimeout(timeout)
    if (inflight?.controller !== controller) return false
    inflight = null
    if (!signal.aborted) snapshot = { available: ok, checkedAt: Date.now() }
    else snapshot = null
    return ok && !signal.aborted
  })
  inflight = { controller, result }
  return result
}

export interface FrontierHealthState {
  available: boolean
  checking: boolean
}

export function useFrontierHealth(): FrontierHealthState {
  const [available, setAvailable] = useState<boolean>(() => snapshot?.available ?? false)
  const [checking, setChecking] = useState<boolean>(() => !snapshot)

  // What this hook last asked React to show. Every state change below goes
  // through `show`, which sets only what differs: setting a value React
  // already holds still costs a render of the host component.
  const shownRef = useRef({ available, checking })
  const show = useCallback((next: Partial<FrontierHealthState>) => {
    const shown = shownRef.current
    if (next.available !== undefined && next.available !== shown.available) {
      shown.available = next.available
      setAvailable(next.available)
    }
    if (next.checking !== undefined && next.checking !== shown.checking) {
      shown.checking = next.checking
      setChecking(next.checking)
    }
  }, [])

  const online = useConnectivity()
  const desktop = isTauriRuntime()
  const verified = desktop && online !== null && hasVerifiedIdentityProbe()
  useEffect(() => {
    // Only passive UI availability uses the shell. A user starting a batch
    // can still request a fresh check through the actual webview connection.
    if (verified) return
    let generation = 0
    function probe(force = false) {
      const current = ++generation
      if (!force || snapshot?.available !== true) show({ checking: true })
      void checkFrontierHealth(force).then(ok => {
        if (generation === current) show({ available: ok, checking: false })
      })
    }
    function onOnline() { probe(true) }
    function onOffline() {
      generation++
      invalidateHealth()
      show({ available: false, checking: false })
    }
    // Give the shared native probe a chance to publish its first reading.
    // Older or unresponsive shells still get the web path.
    let initial: ReturnType<typeof setTimeout> | undefined
    if (desktop && online === null) initial = setTimeout(() => probe(), TIMEOUT_MS)
    else probe()
    const stop = subscribeSession(onOnline)
    window.addEventListener("online", onOnline)
    window.addEventListener("offline", onOffline)
    return () => {
      generation++
      clearTimeout(initial)
      stop()
      window.removeEventListener("online", onOnline)
      window.removeEventListener("offline", onOffline)
    }
  }, [desktop, online, verified, show])

  return verified ? { available: online, checking: false } : { available, checking }
}
