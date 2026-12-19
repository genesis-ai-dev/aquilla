import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"

type Shortage = { drive: "application" | "temporary"; bytes: number | null }

// One desktop prompt owns the check. The shared storage banner may mount later.
const listeners = new Set<() => void>()
let notice: Shortage | null = null
function subscribe(callback: () => void) {
  listeners.add(callback)
  return () => { listeners.delete(callback) }
}
function publish(value: Shortage | null) {
  if (notice?.drive === value?.drive && notice?.bytes === value?.bytes) return
  notice = value
  listeners.forEach(callback => callback())
}
export function useInstallerNotice() {
  return useSyncExternalStore(subscribe, () => notice, () => null)
}

export function useInstallerSpace(version?: string) {
  const [verified, setVerified] = useState<string>()
  const sequence = useRef({ currentRequest: 0 })
  const check = useCallback(async () => {
    if (!version) return true // Older shells do not advertise this command.
    const request = ++sequence.current.currentRequest
    let shortage: Shortage | null
    try {
      const { invoke } = await import("@tauri-apps/api/core")
      shortage = await invoke<Shortage | null>("check_installer_space", { version })
      if (shortage !== null &&
        (shortage.drive !== "application" && shortage.drive !== "temporary" ||
          shortage.bytes !== null && (!Number.isSafeInteger(shortage.bytes) || shortage.bytes <= 0))) {
        throw new Error("Invalid capacity response")
      }
    } catch {
      shortage = { drive: "application", bytes: null }
    }
    if (request !== sequence.current.currentRequest) return false
    publish(shortage)
    setVerified(shortage ? undefined : version)
    return shortage === null
  }, [version])

  useEffect(() => {
    if (!version) return
    const counter = sequence.current
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      await check()
      if (!stopped) timer = setTimeout(poll, 60_000)
    }
    void poll()
    return () => {
      stopped = true
      counter.currentRequest++
      setVerified(undefined)
      clearTimeout(timer)
      publish(null)
    }
  }, [check, version])
  return { ready: !version || verified === version, check }
}
