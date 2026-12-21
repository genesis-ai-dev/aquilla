// React wiring for the desktop update schedule (src/lib/offline/update-schedule.ts, AQU-2988).
// The policy and its state machine live there; these hooks only connect it to the
// document's focus, to useConnectivity, and to `navigator.connection`.
import { useEffect, useRef } from "react"
import {
  ACTIVE_CHECK_MS,
  markPresence,
  PRESENCE_HEARTBEAT_MS,
  startUpdateCoordinator,
  type PauseReason,
  type UpdateCoordinator,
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
  activeCheckMs = ACTIVE_CHECK_MS,
  restartKey = 0,
  enabled = true,
  onPause,
}: ScheduledUpdateCheckOptions): void {
  // Changes to the schedule may recreate a coordinator while its
  // native command is still pending. Keep a single request across that gap.
  const pending = useRef<Promise<unknown> | null>(null)
  const attempt = useRef<{ at: number; key: number } | null>(null)
  const latestCheck = useRef(check)
  const latestOnPause = useRef(onPause)
  const latestOnline = useRef(online)
  const coordinator = useRef<UpdateCoordinator | null>(null)
  // Written in an effect, not during render: refs are not render values.
  useEffect(() => {
    latestCheck.current = check
    latestOnPause.current = onPause
  })

  // Connectivity is read through a ref rather than depended on, so a flapping connection
  // does not tear the coordinator down and build a new one. A rebuild checks immediately
  // and starts over with a fresh away stretch, so a reconnect storm used to mean one
  // check — and for the bundle channel one whole archive — per edge, instead of the one
  // the cadence allows. Waking the live coordinator keeps the dedupe: `wake()` is a no-op
  // while a timer is already pending, and revives a loop that paused with none (AQU-2988).
  useEffect(() => {
    latestOnline.current = online
    coordinator.current?.wake()
  }, [online])

  useEffect(() => {
    if (!enabled) return
    const loop = startUpdateCoordinator({
      nextCheckAt: () => {
        const last = attempt.current
        // Re-enabling on focus keeps the original deadline. A new hint can advance it.
        if (!last || last.key !== restartKey || last.at > Date.now()) return 0
        return last.at + activeCheckMs
      },
      check: () => {
        if (pending.current) return pending.current
        attempt.current = { at: Date.now(), key: restartKey }
        pending.current = latestCheck.current().finally(() => { pending.current = null })
        return pending.current
      },
      isOnline: () => latestOnline.current,
      isFocused: isWindowFocused,
      isSaveData: readSaveData,
      allowFinalCheck,
      activeCheckMs,
      lockName,
      onPause: (reason) => latestOnPause.current?.(reason),
    })
    coordinator.current = loop
    // Coming back, or a connection that stops asking for reduced data, resumes a loop
    // that paused with no timer of its own.
    const wake = () => loop.wake()
    window.addEventListener("focus", wake)
    document.addEventListener("visibilitychange", wake)
    const connection = networkInformation()
    connection?.addEventListener?.("change", wake)
    return () => {
      loop.stop()
      if (coordinator.current === loop) coordinator.current = null
      window.removeEventListener("focus", wake)
      document.removeEventListener("visibilitychange", wake)
      connection?.removeEventListener?.("change", wake)
    }
  }, [enabled, lockName, allowFinalCheck, activeCheckMs, restartKey])
}
