import { useEffect, useRef } from "react"
import { isTauriRuntime } from "@/lib/offline/is-tauri"

export type Transition = { kind: "navigation" | "background"; epoch: number }
export type TransitionAction = {
  run: (transition: Transition, current: () => boolean) => Promise<void>
}

async function permission(kind: Transition["kind"]) {
  try {
    const { invoke } = await import("@tauri-apps/api/core")
    const epoch = await invoke<number | null>("desktop_transition", { kind })
    return typeof epoch === "number" && Number.isSafeInteger(epoch) && epoch > 0 ? epoch : null
  } catch {
    return null
  }
}

// Only the home route is a candidate for the initial controlled rehearsal.
// The shell owns elapsed time, all-window focus and the once-per-period limit.
export function useSafeDesktopTransition(
  href: string, action: TransitionAction | null, check = permission,
) {
  const previous = useRef(href)
  useEffect(() => {
    const moved = href.split(/[?#]/)[0] !== previous.current.split(/[?#]/)[0]
    previous.current = href
    if (!action || !isTauriRuntime() || href !== "/orgs/all") return
    let disposed = false
    let busy = false
    let revision = 0
    const invalidate = () => { revision++ }
    const events = ["focus", "blur", "keydown", "pointerdown", "input", "wheel", "pagehide"]
    events.forEach(type => window.addEventListener(type, invalidate, true))
    const attempt = async (kind: Transition["kind"]) => {
      const start = revision
      const current = () => !disposed && start === revision &&
        document.hasFocus() === (kind === "navigation") && !document.body.inert &&
        !document.querySelector('dialog[open], [role="dialog"], [aria-busy="true"], [data-update-blocked]') &&
        !document.activeElement?.matches("input, textarea, select, [contenteditable]")
      if (busy || !current()) return
      busy = true
      try {
        const epoch = await check(kind)
        if (epoch !== null && current()) await action.run({ kind, epoch }, current)
      } finally {
        busy = false
      }
    }
    const background = () => { if (!document.hasFocus()) void attempt("background") }
    if (moved && document.hasFocus()) void attempt("navigation")
    else background()
    let timer: ReturnType<typeof setInterval> | undefined
    const stop = () => clearInterval(timer)
    const watch = () => {
      stop()
      const until = Date.now() + 900_000
      timer = setInterval(() => {
        if (Date.now() >= until) stop()
        else background()
      }, 5000)
    }
    if (!document.hasFocus()) watch()
    window.addEventListener("blur", watch)
    window.addEventListener("focus", stop)
    return () => {
      disposed = true
      stop()
      window.removeEventListener("blur", watch)
      window.removeEventListener("focus", stop)
      events.forEach(type => window.removeEventListener(type, invalidate, true))
    }
  }, [href, action, check])
}
