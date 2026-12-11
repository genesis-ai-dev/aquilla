/**
 * How long desktop code may hold a decision for the first connectivity reading.
 *
 * Rust reports nothing until a probe completes (`null` = unknown), and a probe
 * URL that never reached it leaves that unknown for good. ExpiredSessionGate
 * and OrgContext both wait on "unknown" before choosing between sign-in and the
 * offline org view; without a bound, that wait could strand an expired session
 * on a loading overlay with no way to sign in. Past the bound, unknown is
 * treated as "not known to be offline" — sign-in, as on the web.
 *
 * The clock starts at the first subscriber (app boot), not per mount, so
 * navigating between guarded routes does not restart it. Once over, it stays
 * over: it only matters while the reading is still unknown.
 */
import { useSyncExternalStore } from "react"

/** A healthy first probe lands in a few seconds (250 ms URL poll + 3 s timeout). */
export const CONNECTIVITY_UNKNOWN_WAIT_MS = 30_000

let over = false
let timer: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!over && timer == null) {
    timer = setTimeout(() => {
      over = true
      for (const l of [...listeners]) l()
    }, CONNECTIVITY_UNKNOWN_WAIT_MS)
  }
  return () => { listeners.delete(listener) }
}

/** True once the app has waited {@link CONNECTIVITY_UNKNOWN_WAIT_MS} for a first reading. */
export function useConnectivityWaitOver(): boolean {
  return useSyncExternalStore(subscribe, () => over, () => false)
}

/** {@link useConnectivityWaitOver} for code reading it at call time rather than in render. */
export function isConnectivityWaitOver(): boolean {
  return over
}

/** Test-only: restart the clock. */
export function resetConnectivityWaitForTests(): void {
  if (timer != null) clearTimeout(timer)
  timer = null
  over = false
  listeners.clear()
}
