import { useLayoutEffect } from "react"
import { holdDesktopUpdate, noteDesktopInput } from "./update-work"

export { hasUpdateBlocker, holdDesktopUpdate, updateRevision } from "./update-work"

export function trackUpdateInput() {
  let finish: (() => void) | undefined
  const begin = () => { finish ??= holdDesktopUpdate() }
  const end = () => { finish?.(); finish = undefined }
  const changed = noteDesktopInput
  document.addEventListener("compositionstart", begin, true)
  document.addEventListener("compositionend", end, true)
  document.addEventListener("input", changed, true)
  return () => {
    document.removeEventListener("compositionstart", begin, true)
    document.removeEventListener("compositionend", end, true)
    document.removeEventListener("input", changed, true)
    end()
  }
}

export function useDesktopUpdateHold(busy: boolean) {
  useLayoutEffect(() => {
    if (busy) return holdDesktopUpdate()
  }, [busy])
}
