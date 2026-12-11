// A referenced file's lines update by themselves while the open file shows
// them (Sam, Dec 11: "no button needed"; Refresh stays for a dropped
// connection). The project socket's `event.applied` frames say which file
// changed; a change to a file the open one refers to re-reads that file, the
// same read Refresh makes.
//
// Debounced per file: a burst of edits (someone typing, a re-import of 500
// lines) is ONE re-read, a moment after the burst goes quiet, and at most
// `maxWaitMs` behind a burst that never does.
//
// Pure apart from the timers it is handed, so the tests drive it with fake
// timers.

export interface AppliedFrameLike {
  kind?: string
  file?: string
  /** Set by the server when the write came from this person's own outbox. */
  ownWrite: boolean
}

/**
 * Whether an applied event on `fileId` changes what a reference read holds.
 * Everything touching the file does, except the echo of a pairing written
 * here (that pairing was painted locally already; re-reading 500 lines for it
 * would be waste). A pairing someone else wrote still re-reads.
 */
export function changesReferenceRead(frame: AppliedFrameLike): boolean {
  if (!frame.file) return false
  if (frame.ownWrite && frame.kind === "cell.link.set") return false
  return true
}

export interface ReferenceLiveRefresherOptions {
  /** Quiet time after the last change before re-reading. */
  delayMs?: number
  /** A burst that never goes quiet still re-reads this often. */
  maxWaitMs?: number
  /** Re-read this file (the Refresh path). */
  refresh(fileId: string): void
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  now?: () => number
}

export interface ReferenceLiveRefresher {
  /** A change arrived for this file (the caller has already checked that the
   *  open file refers to it). */
  changed(fileId: string): void
  /** Drop every pending re-read (another file opened, or unmount). */
  cancel(): void
}

export const REFERENCE_REFRESH_DELAY_MS = 1500
export const REFERENCE_REFRESH_MAX_WAIT_MS = 6000

export function createReferenceLiveRefresher({
  delayMs = REFERENCE_REFRESH_DELAY_MS,
  maxWaitMs = REFERENCE_REFRESH_MAX_WAIT_MS,
  refresh,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now = () => Date.now(),
}: ReferenceLiveRefresherOptions): ReferenceLiveRefresher {
  const pending = new Map<string, { timer: unknown; firstAt: number }>()
  const fire = (fileId: string) => {
    pending.delete(fileId)
    refresh(fileId)
  }
  return {
    changed(fileId) {
      const t = now()
      const was = pending.get(fileId)
      const firstAt = was?.firstAt ?? t
      if (was) clearTimer(was.timer)
      const wait = Math.max(0, Math.min(delayMs, firstAt + maxWaitMs - t))
      pending.set(fileId, { timer: setTimer(() => fire(fileId), wait), firstAt })
    },
    cancel() {
      for (const { timer } of pending.values()) clearTimer(timer)
      pending.clear()
    },
  }
}
