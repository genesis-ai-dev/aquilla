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
// - It counts as the normal check does (`needsTranscription`): a media
//   section by its TEXT, a take by its word TIMINGS. Each is the newest queued
//   write that states it, so the two rules cannot disagree.
// - DELIVERED is not yet READ. A transcript save's `event.applied` frame
//   carries no rows (`cell.audio.attach` is not a rows kind in the
//   sync-worker's route.ts), so the flush removes the record while the cell
//   list still lacks the words: the live applier only starts a by-ids GET of
//   the cell (useActiveCellStore's revalidateCell: a token mint and a round
//   trip), and a cue file's hidden sibling is not re-read at all until the
//   run's closing revalidate. A delivered transcript keeps counting until the
//   cells show it (`settleDeliveredTranscripts`), or DELIVERED_HOLD_MS
//   passes, as a take's words overlay is kept through its grace window.

import { getOutboxFileAudioRecords, type OutboxRecord } from "@/lib/sync/outbox"
import { subscribeAppliedEvents } from "@/lib/sync/outbox-flush"
import type { CellData } from "@/hooks/useCells"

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

/** What this device's unread transcript writes say, per recording. */
export interface QueuedTranscripts {
  /** Recordings whose newest such write gives them word timings (takes). */
  readonly timings: ReadonlySet<string>
  /** Recordings whose newest such write gives them transcript text (media sections). */
  readonly text: ReadonlySet<string>
}

export const NO_QUEUED_TRANSCRIPTS: QueuedTranscripts = { timings: new Set(), text: new Set() }

/** What one write states: `undefined` for a field it leaves alone. */
interface WordsStated { timings?: boolean; text?: boolean }

function wordsStated(payload: unknown): WordsStated | null {
  const p = (payload ?? {}) as { audioId?: unknown; timings?: unknown; transcription?: unknown }
  if (typeof p.audioId !== "string") return null
  const out: WordsStated = {}
  if (Array.isArray(p.timings)) out.timings = p.timings.length > 0
  if (typeof p.transcription === "string") out.text = p.transcription.trim() !== ""
  return out.timings === undefined && out.text === undefined ? null : out
}

/**
 * The safety bound on a delivered transcript waiting to be read: past it the
 * cells as read decide again, whatever they say. Long enough for a slow
 * connection's re-read; short enough that a transcript cleared on another
 * device meanwhile is offered again soon.
 */
export const DELIVERED_HOLD_MS = 60_000

interface Delivered extends WordsStated { fileId: string; projectId: string; at: number }
const delivered = new Map<string, Delivered>()
const deliveredListeners = new Set<() => void>()
let watching = false

/** Start remembering delivered transcript saves (idempotent). */
export function watchDeliveredTranscripts(): void {
  if (watching) return
  watching = true
  subscribeAppliedEvents((frames, sent) => {
    let changed = false
    for (const frame of frames) {
      if (frame.kind !== "cell.audio.attach") continue
      const record = sent.get(frame.id)
      const event = record?.event
      if (!event || !event.cellId || !event.fileId) continue
      const stated = wordsStated(event.payload)
      if (!stated) continue
      const key = queuedTranscriptKey(event.cellId, (event.payload as { audioId: string }).audioId)
      const prior = delivered.get(key)
      delivered.set(key, { ...(prior && prior.at > Date.now() - DELIVERED_HOLD_MS ? prior : {}), ...stated, fileId: event.fileId, projectId: event.projectId, at: Date.now() })
      changed = true
    }
    if (changed) for (const l of deliveredListeners) l()
  })
}

/** Hear a delivered transcript being remembered (for the menu count). */
export function subscribeDeliveredTranscripts(listener: () => void): () => void {
  deliveredListeners.add(listener)
  return () => { deliveredListeners.delete(listener) }
}

/** When the oldest remembered delivery stops counting, or null. */
export function nextDeliveredExpiry(now = Date.now()): number | null {
  let next: number | null = null
  for (const d of delivered.values()) {
    const end = d.at + DELIVERED_HOLD_MS
    if (end > now && (next === null || end < next)) next = end
  }
  return next
}

/**
 * Forget the delivered transcripts these cells now show (the re-read has
 * caught up), and those past DELIVERED_HOLD_MS.
 */
export function settleDeliveredTranscripts(cells: readonly CellData[], isSourceSegment: (c: CellData) => boolean, now = Date.now()): void {
  for (const [key, d] of delivered) if (now - d.at > DELIVERED_HOLD_MS) delivered.delete(key)
  if (delivered.size === 0) return
  for (const c of cells) {
    if (!c.selectedAudioId) continue
    const key = queuedTranscriptKey(c.id, c.selectedAudioId)
    const d = delivered.get(key)
    if (!d) continue
    const shown = isSourceSegment(c)
      ? d.text === undefined || Boolean(c.transcription?.trim()) === d.text
      : d.timings === undefined || ((c.audioTimings?.[c.selectedAudioId]?.length ?? 0) > 0) === d.timings
    if (shown) delivered.delete(key)
  }
}

/** @internal — tests. */
export function __resetDeliveredTranscriptsForTests(): void {
  delivered.clear()
}

/**
 * What these writes say: the delivered-but-unread ones first, then the queue
 * (`records` in outbox order, as the outbox reads give them), the newest write
 * stating a field deciding it.
 */
export function queuedTranscriptsFrom(
  records: readonly OutboxRecord[],
  fileIds?: ReadonlySet<string>,
  projectId?: string,
  now = Date.now(),
): QueuedTranscripts {
  const timings = new Map<string, boolean>()
  const text = new Map<string, boolean>()
  const note = (key: string, s: WordsStated) => {
    if (s.timings !== undefined) timings.set(key, s.timings)
    if (s.text !== undefined) text.set(key, s.text)
  }
  for (const [key, d] of delivered) {
    if (now - d.at > DELIVERED_HOLD_MS) continue
    if (fileIds && !fileIds.has(d.fileId)) continue
    if (projectId !== undefined && d.projectId !== projectId) continue
    note(key, d)
  }
  for (const record of records) {
    if (refusedForGood(record)) continue
    const event = record.event
    if (event.kind !== "cell.audio.attach" || !event.cellId) continue
    if (fileIds && (!event.fileId || !fileIds.has(event.fileId))) continue
    if (projectId !== undefined && event.projectId !== projectId) continue
    const stated = wordsStated(event.payload)
    if (!stated) continue
    // An attach that says nothing about words (a new take, a re-attach that
    // only moves it) leaves the answer where it was.
    note(queuedTranscriptKey(event.cellId, (event.payload as { audioId: string }).audioId), stated)
  }
  const yes = (m: Map<string, boolean>) => new Set([...m].filter(([, v]) => v).map(([k]) => k))
  return { timings: yes(timings), text: yes(text) }
}

/**
 * Read the outbox for these files. A failed read gives only what was
 * delivered: the run then chooses as it did before this existed.
 */
export async function readQueuedTranscripts(projectId: string, fileIds: Iterable<string>): Promise<QueuedTranscripts> {
  watchDeliveredTranscripts()
  const ids = new Set(fileIds)
  let records: OutboxRecord[] = []
  try {
    records = (await Promise.all([...ids].map((fileId) => getOutboxFileAudioRecords(projectId, fileId)))).flat()
  } catch {
    records = []
  }
  return queuedTranscriptsFrom(records, ids, projectId)
}
