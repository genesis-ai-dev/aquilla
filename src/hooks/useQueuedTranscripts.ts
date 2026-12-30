// AQU-2523: this device's transcripts that the cell list does not show yet
// (still queued, or delivered and not yet read back), for the "Transcribe
// all" count, so the number offered matches what the run will send (the run
// reads them again itself when it starts).

import { useEffect, useState } from "react"
import { peekOutboxShared, subscribeToOutbox } from "@/lib/sync/outbox"
import {
  NO_QUEUED_TRANSCRIPTS,
  nextDeliveredExpiry,
  queuedTranscriptsFrom,
  readQueuedTranscripts,
  subscribeDeliveredTranscripts,
  watchDeliveredTranscripts,
  type QueuedTranscripts,
} from "@/lib/audio/queued-transcripts"

/** Changes closer together than this are read once: a run saves a row at a
 *  time, and on a long queue each read walks all of it. */
const SETTLE_MS = 400

/** The shared read's size, as the cell store reads it. */
const PEEK_LIMIT = 2000

function sameKeys(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const k of a) if (!b.has(k)) return false
  return true
}

function sameQueued(a: QueuedTranscripts, b: QueuedTranscripts): boolean {
  return sameKeys(a.timings, b.timings) && sameKeys(a.text, b.text)
}

/**
 * Re-read on every outbox change, through the shared read the other outbox
 * readers use (one IndexedDB scan per change for all of them), on every
 * delivered transcript, and when a delivered one stops counting. The value
 * only changes identity when its contents do. Empty until the first read, and
 * if a read fails: the count is then what it was before this existed.
 */
export function useQueuedTranscripts(projectId: string | null | undefined, fileId: string | null | undefined): QueuedTranscripts {
  const [queued, setQueued] = useState<QueuedTranscripts>(NO_QUEUED_TRANSCRIPTS)
  useEffect(() => {
    if (!projectId || !fileId) {
      setQueued(NO_QUEUED_TRANSCRIPTS)
      return
    }
    watchDeliveredTranscripts()
    let cancelled = false
    let expiryTimer: ReturnType<typeof setTimeout> | null = null
    const fileIds = new Set([fileId])
    const refresh = async () => {
      const all = await peekOutboxShared(PEEK_LIMIT).catch(() => [])
      if (cancelled) return
      // A queue longer than the shared read (a big offline queue, another
      // project's import) may hold this file's saves past its end: read this
      // file's records in full then, as the run does.
      const next = all.length >= PEEK_LIMIT
        ? await readQueuedTranscripts(projectId, fileIds)
        : queuedTranscriptsFrom(all, fileIds, projectId)
      if (cancelled) return
      setQueued((prev) => (sameQueued(prev, next) ? prev : next))
      // A delivered transcript stops counting on its own clock: read again then.
      if (expiryTimer !== null) clearTimeout(expiryTimer)
      const expiry = nextDeliveredExpiry()
      expiryTimer = expiry === null ? null : setTimeout(schedule, Math.max(0, expiry - Date.now()) + 50)
    }
    // One read at a time; what changes meanwhile is read once more after it.
    let reading = false
    let again = false
    let settleTimer: ReturnType<typeof setTimeout> | null = null
    const run = async () => {
      reading = true
      again = false
      await refresh().catch(() => {})
      reading = false
      if (again && !cancelled) schedule()
    }
    const schedule = () => {
      if (reading) { again = true; return }
      if (settleTimer !== null) return
      settleTimer = setTimeout(() => { settleTimer = null; void run() }, SETTLE_MS)
    }
    void run()
    const unsubOutbox = subscribeToOutbox(schedule)
    const unsubDelivered = subscribeDeliveredTranscripts(schedule)
    return () => {
      cancelled = true
      if (expiryTimer !== null) clearTimeout(expiryTimer)
      if (settleTimer !== null) clearTimeout(settleTimer)
      unsubOutbox()
      unsubDelivered()
    }
  }, [projectId, fileId])
  return queued
}
