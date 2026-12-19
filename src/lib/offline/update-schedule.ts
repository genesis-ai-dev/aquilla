// When the desktop app is allowed to check for, and download, an update (AQU-2988).
//
// Both desktop update channels used to poll on a fixed interval for as long as the
// app was open: the hot web bundle hourly (useStagedHotBundle) and the native shell
// every six hours (DesktopUpdatePrompt). A machine left running overnight therefore
// pulled a complete bundle for every hourly release — up to 24 full archives nobody
// was waiting for — and every window did it again, because each webview ran its own
// timer with nothing coordinating them.
//
// This module is the policy, deliberately kept free of React and of Tauri so it can
// be tested as a state machine:
//
//   - while someone is using the app, check lightweight metadata about once a minute,
//     so an app left open offers the newest release rather than the one from launch;
//   - once every window has lost focus, stop starting new automatic transfers, and
//     give in-flight work until minute 15 to finish;
//   - at minute 15, pause automatic checks and transfers entirely until someone comes
//     back. Nothing already downloaded and verified is discarded — pausing only stops
//     *new* automatic work, so sync, a committed switch and anything the user started
//     are untouched;
//   - while the OS or browser asks for reduced data use (Save data, metered, roaming),
//     pause automatic payloads. There is no prompt and no settings section for this:
//     the signal is read, never asked for.
//
// "Away" is wall-clock, shared between windows and persisted, so the deadline survives
// sleep and a reload: every window stamps `PRESENCE_KEY` in localStorage while it has
// focus, and the coordinator measures from the newest stamp. A window that is focused
// keeps bumping it, so one focused window keeps the whole app active.
//
// One window does the polling at a time. The coordinator holds a Web Lock for its
// channel; the other windows wait on it and take over when that window goes away.

/** Active use: one lightweight metadata check about this often. */
export const ACTIVE_CHECK_MS = 60_000
/** Once away, the last automatic check may happen around this mark. */
export const AWAY_FINAL_CHECK_MS = 10 * 60_000
/** Once away this long, automatic checks and transfers pause until someone returns. */
export const AWAY_DEADLINE_MS = 15 * 60_000
/** How often a focused window re-stamps its presence, so "away" starts when focus is lost. */
export const PRESENCE_HEARTBEAT_MS = 30_000
/** localStorage key holding the last moment any window of this app had focus. */
export const PRESENCE_KEY = "aquilla:desktop-update:last-focus-at"

export type PauseReason = "offline" | "save-data" | "away"

/**
 * `check` = run one check now, then re-evaluate in `nextInMs`. `wait` = nothing to do
 * now. `pause` = stop; nothing is scheduled, and only `wake()` revives the loop.
 */
export type UpdatePlan =
  | { action: "check"; nextInMs: number }
  | { action: "wait"; nextInMs: number }
  | { action: "pause"; reason: PauseReason }

export interface SchedulePlanInput {
  /** From useConnectivity: null until the first probe lands, and never assumed online. */
  online: boolean | null
  /**
   * How often to check while the app is in use. Defaults to once a minute, which is what
   * a lightweight metadata check costs; a channel whose check can start a download of its
   * own (the native shell installer) passes something far slower.
   */
  activeCheckMs?: number
  /** Wall-clock ms since the last window lost focus; null while the app has focus. */
  awayForMs: number | null
  /** The OS or browser asked for reduced data use. */
  saveData: boolean
  /**
   * Whether this channel can check metadata without starting a transfer. Only then may
   * it make the one check near minute 10, because an away check that would pull a whole
   * archive or installer is exactly what this schedule exists to prevent. The hot bundle
   * channel gains this with incremental fetch (AQU-2986).
   */
  allowFinalCheck: boolean
  /** Whether the one away check has already run for the current away stretch. */
  finalCheckDone: boolean
}

/**
 * The next thing an update channel should do. Pure: the caller supplies the world and
 * owns the timers.
 */
export function planUpdateCheck({
  online,
  activeCheckMs = ACTIVE_CHECK_MS,
  awayForMs,
  saveData,
  allowFinalCheck,
  finalCheckDone,
}: SchedulePlanInput): UpdatePlan {
  // An unknown connection is not an online one: a check now would only fail.
  if (online !== true) return { action: "pause", reason: "offline" }
  // Reduced data use pauses automatic payloads. Already-verified content still
  // activates, and a user-initiated download is not this loop's business.
  if (saveData) return { action: "pause", reason: "save-data" }
  if (awayForMs === null) return { action: "check", nextInMs: activeCheckMs }
  if (awayForMs >= AWAY_DEADLINE_MS) return { action: "pause", reason: "away" }
  if (awayForMs >= AWAY_FINAL_CHECK_MS) {
    const untilDeadline = AWAY_DEADLINE_MS - awayForMs
    return allowFinalCheck && !finalCheckDone
      ? { action: "check", nextInMs: untilDeadline }
      : { action: "wait", nextInMs: untilDeadline }
  }
  return { action: "wait", nextInMs: AWAY_FINAL_CHECK_MS - awayForMs }
}

/** The slice of localStorage this module needs; absent in a private window or a hardened webview. */
export type PresenceStorage = Pick<Storage, "getItem" | "setItem">

function storageOrNull(storage?: PresenceStorage | null): PresenceStorage | null {
  if (storage !== undefined) return storage
  try {
    return globalThis.localStorage ?? null
  } catch {
    // Blocked site data throws on access, not on use.
    return null
  }
}

/** Records that a window of this app has focus right now. Safe to call often. */
export function markPresence(now: number, storage?: PresenceStorage | null): void {
  const store = storageOrNull(storage)
  try {
    store?.setItem(PRESENCE_KEY, String(now))
  } catch {
    // A full or blocked store only costs us the shared deadline; see readLastFocusAt.
  }
}

/** The last moment any window had focus, or null when that is unknown. */
export function readLastFocusAt(storage?: PresenceStorage | null): number | null {
  const store = storageOrNull(storage)
  try {
    const raw = store?.getItem(PRESENCE_KEY) ?? null
    if (raw === null) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Without a timestamp an unfocused window waits for real focus. */
export function awayForMs(now: number, focused: boolean, storage?: PresenceStorage | null): number | null {
  if (focused) return null
  const last = readLastFocusAt(storage)
  if (last === null) return AWAY_DEADLINE_MS
  return Math.max(0, now - last)
}

export interface UpdateCoordinatorOptions {
  /** One check of this channel. Rejections are reported and never stop the loop. */
  check: () => Promise<unknown>
  /** From useConnectivity: null until known. */
  isOnline: () => boolean | null
  /** Whether this window has focus. */
  isFocused: () => boolean
  /** Whether the OS or browser asked for reduced data use. */
  isSaveData: () => boolean
  /** See `SchedulePlanInput.allowFinalCheck`. */
  allowFinalCheck: boolean
  /** See `SchedulePlanInput.activeCheckMs`. */
  activeCheckMs?: number
  /** Web Lock name: one holder polls this channel, however many windows are open. */
  lockName: string
  /** Defaults to `navigator.locks`; null runs unlocked (one window only). */
  locks?: LockManager | null
  storage?: PresenceStorage | null
  now?: () => number
  nextCheckAt?: () => number
  onPause?: (reason: PauseReason) => void
  onError?: (error: unknown) => void
}

export interface UpdateCoordinator {
  /** Stops the loop and releases the lock. Idempotent. */
  stop: () => void
  /** Re-evaluates now — after focus returns, the connection changes, or Save data clears. */
  wake: () => void
}

/**
 * Runs `check` on the schedule above, in one window at a time.
 *
 * Overlapping checks are dropped rather than queued: a check still in flight when the
 * next tick comes round means the shell is already doing the work, and asking twice
 * would be the duplicate transfer this exists to avoid.
 */
export function startUpdateCoordinator({
  check,
  isOnline,
  isFocused,
  isSaveData,
  allowFinalCheck,
  activeCheckMs,
  lockName,
  locks,
  storage,
  now = Date.now,
  nextCheckAt,
  onPause,
  onError = (error) => console.warn("[update] scheduled check failed", error),
}: UpdateCoordinatorOptions): UpdateCoordinator {
  let stopped = false
  let leading = false
  let inFlight = false
  let finalCheckDone = false
  let waitingForFocus = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const release = new AbortController()

  const run = (): void => {
    if (stopped || !leading) return
    timer = undefined
    const away = awayForMs(now(), isFocused(), storage)
    waitingForFocus = away !== null
    // A fresh away stretch gets its own single check.
    if (away === null) finalCheckDone = false
    const plan = planUpdateCheck({
      online: isOnline(),
      activeCheckMs,
      awayForMs: away,
      saveData: isSaveData(),
      allowFinalCheck,
      finalCheckDone,
    })
    if (plan.action === "pause") {
      onPause?.(plan.reason)
      return
    }
    if (plan.action === "check") {
      const delay = (nextCheckAt?.() ?? 0) - now()
      if (away === null && delay > 0) {
        timer = setTimeout(run, Math.min(delay, activeCheckMs ?? ACTIVE_CHECK_MS))
        return
      }
      if (away !== null) finalCheckDone = true
      if (!inFlight) {
        inFlight = true
        void Promise.resolve()
          .then(check)
          .catch(onError)
          .finally(() => {
            inFlight = false
          })
      }
    }
    timer = setTimeout(run, Math.max(0, plan.nextInMs))
  }

  const manager = locks !== undefined ? locks : (globalThis.navigator?.locks ?? null)
  if (!manager) {
    // No Web Locks: poll anyway rather than never updating. The desktop shell has
    // them, so this is the test/browser fallback, not the shipped path.
    leading = true
    run()
  } else {
    void manager
      .request(lockName, { signal: release.signal }, () => {
        if (stopped) return Promise.resolve()
        leading = true
        run()
        // Hold the lock for as long as this window leads; `stop()` aborts the request.
        return new Promise<void>((resolve) => {
          release.signal.addEventListener("abort", () => resolve(), { once: true })
        })
      })
      .catch((error: unknown) => {
        if (release.signal.aborted) return
        onError(error)
      })
  }

  return {
    stop: () => {
      if (stopped) return
      stopped = true
      leading = false
      clearTimeout(timer)
      timer = undefined
      release.abort()
    },
    wake: () => {
      if (stopped || !leading) return
      if (timer !== undefined) {
        if (!waitingForFocus || !isFocused()) return
        clearTimeout(timer)
      }
      run()
    },
  }
}
