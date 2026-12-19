import { migrationPressure, subscribeMigrationPressure } from "@/lib/offline/migration-space"
import { useEffect } from "react"
import { bundleBooted } from "@/lib/offline/bundle-update"
import { isTauriRuntime } from "@/lib/offline/is-tauri"

/** A React mount starts verification. Only a verified, still active document can finish it. */
export function HotBundleBoot(): null {
  useEffect(() => {
    if (!isTauriRuntime()) return
    const controller = new AbortController()
    const cancel = () => controller.abort()
    window.addEventListener("pagehide", cancel)
    bundleBooted(controller.signal, {
      waiting: () => migrationPressure() !== 0,
      subscribe: subscribeMigrationPressure,
    }).catch(() => console.warn("[bundle] launch remains unconfirmed"))
    return () => {
      cancel()
      window.removeEventListener("pagehide", cancel)
    }
  }, [])
  return null
}
