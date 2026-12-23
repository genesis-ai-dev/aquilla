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
}

/**
 * Whether an applied event changes what a reference read holds: anything
 * touching a file does. (No own-echo exception: the server knows the person,
 * not the device, so skipping "own" writes would also skip what the same
 * person did on their other device. The debounce keeps it to one re-read.)
 */
export function changesReferenceRead(frame: AppliedFrameLike): boolean {
  return Boolean(frame.file)
}

/** The refresher key for re-reading only the pairings with a reference. */
export const pairingsKey = (referenceId: string) => `pairings:${referenceId}`
/** The reference whose pairings a key names, or null for a file's lines. */
export const pairingsKeyReference = (key: string): string | null =>
  key.startsWith("pairings:") ? key.slice("pairings:".length) : null

/**
 * What an applied event re-reads while `openFileId` is open: a change to a
 * file it refers to re-reads that file (its lines, and for the reference
 * lined up with, the pairings too). A pairing is stored on ONE of its two
 * files, whichever side the pairs already go (pairing-view.ts), so a pairing
 * written on the open file's side arrives as a change to the open file: that
 * re-reads the pairings with the reference lined up with (not its lines).
 */
export function referenceReadsFor(
  frame: AppliedFrameLike,
  { openFileId, refersTo, pairedReferenceId }: {
    openFileId: string | null
    refersTo: readonly string[]
    pairedReferenceId: string | null
  },
): string[] {
  if (!changesReferenceRead(frame)) return []
  if (refersTo.includes(frame.file!)) return [frame.file!]
  if (frame.file === openFileId && frame.kind === "cell.link.set" && pairedReferenceId) {
    return [pairingsKey(pairedReferenceId)]
  }
  return []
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

// Each re-read is the whole referenced file, so a burst that never goes quiet
// (someone typing steadily) re-reads at most every 30 s: weak networks.
export const REFERENCE_REFRESH_DELAY_MS = 1500
export const REFERENCE_REFRESH_MAX_WAIT_MS = 30_000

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
