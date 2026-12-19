import { useEffect, useState } from "react"
import { isTauriRuntime } from "@/lib/offline/is-tauri"

type Connection = EventTarget & { saveData?: boolean; metered?: boolean; roaming?: boolean }
type Activity = { active: boolean; coordinated: boolean; metered: boolean }
type Report = (limited: boolean) => Promise<boolean | "metered">

const reportLimit: Report = async limited => {
  try {
    const { invoke } = await import("@tauri-apps/api/core")
    // Older coordinating shells return null. Only an explicit true adds
    // a native restriction to the hints available to the webview.
    const native = await invoke<boolean | null>("set_update_limit", { limited })
    return native === true ? "metered" : true
  } catch {
    // An older shell has no coordination command. Keep its existing interval.
    return false
  }
}

export function useDesktopUpdateActivity(report: Report | undefined = reportLimit): Activity {
  const [activity, setActivity] = useState<Activity>({ active: false, coordinated: false, metered: false })
  useEffect(() => {
    if (!isTauriRuntime()) return
    const connection = (navigator as Navigator & { connection?: Connection }).connection
    let revision = 0
    let stopped = false
    let unlisten: (() => void) | undefined
    const update = () => {
      if (stopped) return
      const current = ++revision
      const limited = connection?.saveData === true || connection?.roaming === true || connection?.metered === true
      const foreground = !document.hidden && document.hasFocus()
      if (!foreground || limited) setActivity(previous => ({ ...previous, active: false, metered: false }))
      void report(limited).then(result => {
        if (current !== revision) return
        const coordinated = result !== false
        const restricted = limited || result === "metered"
        setActivity({ active: foreground && !restricted, coordinated, metered: restricted && foreground && coordinated })
      })
    }
    window.addEventListener("focus", update)
    window.addEventListener("blur", update)
    document.addEventListener("visibilitychange", update)
    connection?.addEventListener("change", update)
    update()
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      if (stopped) return
      unlisten = await listen("update://cost", update)
      if (stopped) unlisten?.()
      // Close the race between the first sample and listener registration.
      else update()
    }).catch(() => { /* Older shells report changes on focus. */ })
    return () => {
      stopped = true
      unlisten?.()
      ++revision
      window.removeEventListener("focus", update)
      window.removeEventListener("blur", update)
      document.removeEventListener("visibilitychange", update)
      connection?.removeEventListener("change", update)
    }
  }, [report])
  return activity
}
