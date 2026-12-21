// AQU-2523: transcripts this device has made that have not reached the server.
//
// On a slow or dropped connection a transcript sits in the outbox as a
// words-only `cell.audio.attach` for a while, and the read the cell list is
// built from does not have it yet. Transcribe all counted such a recording as
// having no transcript and sent it again (with zero-shot, paid for again). An
// offline queue made it certain after a reload: the in-memory words overlay
// (AQU-2654) is gone then, and only the outbox still knows.
//
// The rule is the one takes and AI voices already follow: while this device's
// write is queued, this device owns the change, so the recording counts as
// transcribed. Only Transcribe all's choice of what to send reads this — the
// Transcribe view and the timeline show what they showed before.
//
// - A REFUSED save (a 4xx) does not count: it is not coming, so the recording
//   is eligible again and nothing is lost. One that failed on the network or a
//   5xx is sent again on reconnect, so it still counts.
// - The NEWEST queued write for a recording decides, so a queued Clear after a
//   queued transcription leaves it to do.
// - Another device's queue is invisible here; its transcript counts once it
//   reaches the server and this device reads it.

import { getOutboxFileAudioRecords, type OutboxRecord } from "@/lib/sync/outbox"

/**
 * A save that will never arrive: refused with a 4xx, which fails the same way
 * every time. A `failed` record whose last error was a network drop (status 0)
 * or a 5xx is put back in the queue on the next reconnect
 * (`requeueTransientlyFailedOutboxEvents`), so it is still coming. The same
 * rule as `isPermanentlyRefused` in useRefusedFileEvents.ts.
 */
function refusedForGood(record: OutboxRecord): boolean {
  if ((record.status ?? "pending") !== "failed") return false
  const status = record.lastError?.status
  return status !== undefined && status >= 400 && status < 500
}

/** The key for one recording on one line. */
export function queuedTranscriptKey(cellId: string, audioId: string): string {
  return `${cellId}\u0000${audioId}`
}

/**
 * The recordings (by `queuedTranscriptKey`) whose newest still-queued write
 * gives them words. `records` in outbox order, as the outbox reads give them.
 */
export function queuedTranscriptsFrom(records: readonly OutboxRecord[], fileIds?: ReadonlySet<string>): Set<string> {
  const newest = new Map<string, boolean>()
  for (const record of records) {
    if (refusedForGood(record)) continue
    const event = record.event
    if (event.kind !== "cell.audio.attach" || !event.cellId) continue
    if (fileIds && (!event.fileId || !fileIds.has(event.fileId))) continue
    const payload = (event.payload ?? {}) as { audioId?: unknown; timings?: unknown; transcription?: unknown }
    if (typeof payload.audioId !== "string") continue
    // An attach that says nothing about words (a new take, a re-attach that
    // only moves it) leaves the answer where it was.
    const saysTimings = Array.isArray(payload.timings)
    const saysText = typeof payload.transcription === "string"
    if (!saysTimings && !saysText) continue
    const hasWords = (saysTimings && (payload.timings as unknown[]).length > 0)
      || (saysText && (payload.transcription as string).trim() !== "")
    newest.set(queuedTranscriptKey(event.cellId, payload.audioId), hasWords)
  }
  const out = new Set<string>()
  for (const [key, hasWords] of newest) if (hasWords) out.add(key)
  return out
}

/**
 * Read the outbox for these files. A failed read gives an empty set: the run
 * then chooses exactly as it did before this existed.
 */
export async function readQueuedTranscripts(projectId: string, fileIds: Iterable<string>): Promise<Set<string>> {
  const ids = [...new Set(fileIds)]
  try {
    const lists = await Promise.all(ids.map((fileId) => getOutboxFileAudioRecords(projectId, fileId)))
    return queuedTranscriptsFrom(lists.flat())
  } catch {
    return new Set()
  }
}
