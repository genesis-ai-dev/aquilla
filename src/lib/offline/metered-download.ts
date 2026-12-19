import { useEffect, useSyncExternalStore } from "react"

export type MeteredOffer = { version: string; bytes: number; signature: string }
type Request = (approved: MeteredOffer | null) => Promise<MeteredOffer | null>
type Action = { megabytes: number; busy: boolean; failed: boolean; run: () => Promise<void> }

let current: Action | null = null
const listeners = new Set<() => void>()
function publish(next: Action | null) {
  current = next
  for (const notify of listeners) notify()
}
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

export function useMeteredDownload() {
  return useSyncExternalStore(subscribe, () => current, () => null)
}

const request: Request = async approved => {
  const { invoke } = await import("@tauri-apps/api/core")
  return invoke("metered_bundle", { approved })
}

// Only the desktop coordinator polls. Multiple indicators share one click,
// and automatic navigation never receives a download action.
export function useMeteredOffers(enabled: boolean, check: Request = request) {
  useEffect(() => {
    if (!enabled) return
    let stopped = false
    let busy = false
    let revision = 0
    function show(offer: MeteredOffer | null, failed = false) {
      if (!offer || !Number.isSafeInteger(offer.bytes) || offer.bytes <= 0 || !offer.signature || !offer.version) {
        publish(null)
        return
      }
      const action: Action = {
        megabytes: Math.ceil(offer.bytes / 1_000_000), busy: false, failed,
        async run() {
          if (stopped || busy || current !== action) return
          busy = true
          ++revision
          publish({ ...action, busy: true })
          try {
            const next = await check(offer)
            if (!stopped) show(next)
          } catch {
            if (!stopped) show(offer, true)
          } finally {
            busy = false
          }
        },
      }
      publish(action)
    }
    let checking = false
    const poll = async () => {
      if (busy || checking) return
      checking = true
      const id = ++revision
      try {
        const next = await check(null)
        if (!stopped && revision === id) show(next)
      } catch {
        // A legacy shell has no command. A transient check grants no consent.
      } finally {
        checking = false
      }
    }
    void poll()
    const timer = setInterval(poll, 60_000)
    window.addEventListener("aquilla:bundle-confirmed", poll)
    return () => {
      stopped = true
      clearInterval(timer)
      window.removeEventListener("aquilla:bundle-confirmed", poll)
      publish(null)
    }
  }, [enabled, check])
}
