// React wiring for the desktop update schedule (src/lib/offline/update-schedule.ts, AQU-2988).
// The policy and its state machine live there; these hooks only connect it to the
// document's focus, to useConnectivity, and to `navigator.connection`.
import { useEffect, useRef } from "react"
import {
  markPresence,
  PRESENCE_HEARTBEAT_MS,
  startUpdateCoordinator,
  type PauseReason,
} from "@/lib/offline/update-schedule"

/** The parts of NetworkInformation we read. Absent in WKWebView and in Firefox. */
interface DataSaverHints {
  saveData?: boolean
  type?: string
  addEventListener?: (type: "change", listener: () => void) => void
  removeEventListener?: (type: "change", listener: () => void) => void
}

function networkInformation(): DataSaverHints | null {
  const nav = globalThis.navigator as (Navigator & { connection?: DataSaverHints }) | undefined
  return nav?.connection ?? null
}

/**
 * Whether the platform asked for reduced data use. Only an explicit signal counts: an
 * unknown connection is not treated as metered, so a desktop without the API keeps
 * updating normally rather than silently never updating.
 */
export function readSaveData(): boolean {
  return networkInformation()?.saveData === true
}

/** True while this window has focus. A visible but unfocused window counts as away. */
export function isWindowFocused(): boolean {
  if (typeof document === "undefined") return true
  if (document.visibilityState === "hidden") return false
  return typeof document.hasFocus === "function" ? document.hasFocus() : true
}

/**
 * Stamps "a window of this app has focus" while this one does, so every window shares
 * one away deadline. Call once per window.
 */
export function useFocusPresence(): void {
  useEffect(() => {
    let heartbeat: ReturnType<typeof setInterval> | undefined
    const stop = () => {
      clearInterval(heartbeat)
      heartbeat = undefined
    }
    const sync = () => {
      if (!isWindowFocused()) {
        stop()
        return
      }
      markPresence(Date.now())
      // Re-stamp while focused so "away" is measured from the moment focus was lost,
      // not from the moment this window opened.
      heartbeat ??= setInterval(() => markPresence(Date.now()), PRESENCE_HEARTBEAT_MS)
    }
    sync()
    window.addEventListener("focus", sync)
    window.addEventListener("blur", sync)
    document.addEventListener("visibilitychange", sync)
    return () => {
      stop()
      window.removeEventListener("focus", sync)
      window.removeEventListener("blur", sync)
      document.removeEventListener("visibilitychange", sync)
    }
  }, [])
}

export interface ScheduledUpdateCheckOptions {
  /** One check of this channel. */
  check: () => Promise<unknown>
  /** From useConnectivity: null until known. */
  online: boolean | null
  /** Web Lock name — one window polls this channel at a time. */
  lockName: string
  /** See `SchedulePlanInput.allowFinalCheck`; false means no automatic check once away. */
  allowFinalCheck?: boolean
  /** See `SchedulePlanInput.activeCheckMs`. */
  activeCheckMs?: number
  /** Changing this restarts the loop, which checks at once — for "check again now". */
  restartKey?: number
  preserveInterval?: boolean
  /** False suspends the channel entirely (nothing to offer, or not on desktop). */
  enabled?: boolean
  onPause?: (reason: PauseReason) => void
}

/**
 * Runs `check` on the desktop update schedule for as long as `enabled`. `check` is held
 * in a ref, so a caller may pass a fresh closure every render without restarting the
 * loop — restarting it would reset the away deadline and re-check immediately.
 */
export function useScheduledUpdateCheck({
  check,
  online,
  lockName,
  allowFinalCheck = false,
  activeCheckMs,
  restartKey = 0,
  preserveInterval = false,
  enabled = true,
  onPause,
}: ScheduledUpdateCheckOptions): void {
  // Focus and connectivity changes may recreate a coordinator while its
  // native command is still pending. Keep a single request across that gap.
  const pending = useRef<Promise<unknown> | null>(null)
  const attempt = useRef<{ at: number; key: number } | null>(null)
  const latestCheck = useRef(check)
  const latestOnPause = useRef(onPause)
  // Written in an effect, not during render: refs are not render values.
  useEffect(() => {
    latestCheck.current = check
    latestOnPause.current = onPause
  })

  useEffect(() => {
    if (!enabled) return
    const coordinator = startUpdateCoordinator({
      nextCheckAt: () => {
        const last = attempt.current
        if (!preserveInterval || !last || last.key !== restartKey || last.at > Date.now()) return 0
        return last.at + (activeCheckMs ?? 0)
      },
      check: () => {
        if (pending.current) return pending.current
        attempt.current = { at: Date.now(), key: restartKey }
        pending.current = latestCheck.current().finally(() => { pending.current = null })
        return pending.current
      },
      isOnline: () => online,
      isFocused: isWindowFocused,
      isSaveData: readSaveData,
      allowFinalCheck,
      activeCheckMs,
      lockName,
      onPause: (reason) => latestOnPause.current?.(reason),
    })
    // Coming back, or a connection that stops asking for reduced data, resumes a loop
    // that paused with no timer of its own.
    const wake = () => coordinator.wake()
    window.addEventListener("focus", wake)
    document.addEventListener("visibilitychange", wake)
    const connection = networkInformation()
    connection?.addEventListener?.("change", wake)
    return () => {
      coordinator.stop()
      window.removeEventListener("focus", wake)
      document.removeEventListener("visibilitychange", wake)
      connection?.removeEventListener?.("change", wake)
    }
  }, [enabled, online, lockName, allowFinalCheck, activeCheckMs, restartKey, preserveInterval])
}
