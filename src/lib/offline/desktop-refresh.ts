import type { Transition } from "@/hooks/useSafeDesktopTransition"
import { useSyncExternalStore } from "react"
import { isTauriRuntime } from "./is-tauri"

export type RefreshAction = { version: string; run: (transition?: Transition, currentCheck?: () => boolean) => Promise<void> }
let current: RefreshAction | null = null
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useDesktopRefresh() {
  return useSyncExternalStore(subscribe, () => current, () => null)
}

/** Publish only the action owned by the readiness gate. Old cleanup and
 * delayed clicks cannot apply a superseded release. */
export function offerDesktopRefresh(version: string, apply: (transition?: Transition, currentCheck?: () => boolean) => Promise<void>) {
  let applying = false
  const action: RefreshAction = {
    version,
    async run(transition, currentCheck) {
      if (current !== action || applying) return
      applying = true
      try { await apply(transition, currentCheck) } finally { applying = false }
    },
  }
  current = action
  for (const notify of listeners) notify()
  return () => {
    if (current !== action) return
    current = null
    for (const notify of listeners) notify()
  }
}

// A waiting release can be discovered before the shell acknowledges
// startup. Recheck once confirmation arrives, ignoring old async responses.
export function watchRefreshEligibility(version: string, generation: number, report: (value: string | null) => void) {
  let request = 0
  const check = () => {
    const id = ++request
    void canRefreshBundle(version, generation).then(ok => {
      if (id === request) report(ok ? version : null)
    })
  }
  window.addEventListener("aquilla:bundle-confirmed", check)
  check()
  return () => {
    request++
    window.removeEventListener("aquilla:bundle-confirmed", check)
  }
}

export async function canRefreshBundle(version: string, generation: number) {
  if (!isTauriRuntime()) return false
  try {
    const { invoke } = await import("@tauri-apps/api/core")
    return await invoke<boolean>("can_refresh_bundle", { version, generation }) === true
  } catch {
    return false
  }
}
