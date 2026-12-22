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
// - A media section's text can also be typed or cleared in the source editor;
//   that newer edit decides over an older transcript.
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
  // No error noted: the reconnect does not put it back in the queue either.
  return status === undefined || (status >= 400 && status < 500)
}

/** The key for one recording on one line. */
export function queuedTranscriptKey(cellId: string, audioId: string): string {
  return `${cellId}\u0000${audioId}`
}

/** The key for text typed into a section in the source editor. */
export function typedTextKey(cellId: string): string {
  return queuedTranscriptKey(cellId, "")
}

/** What this device's unread transcript writes say, per recording. */
export interface QueuedTranscripts {
  /** Recordings whose newest such write gives them word timings (takes). */
  readonly timings: ReadonlySet<string>
  /** Recordings whose newest such write gives them transcript text (media
   *  sections), and lines whose text was typed in the source editor
   *  (`typedTextKey`: that write names no recording). */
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
 * What one event says about a recording's words, or null. `audioId` is null
 * for an edit of a media section's text in the source editor, which is a
 * `source.cell.commit` and names no recording.
 */
function eventWords(event: OutboxRecord["event"]): (WordsStated & { cellId: string; audioId: string | null }) | null {
  if (!event.cellId) return null
  if (event.kind === "source.cell.commit") {
    const transcription = (event.payload as { transcription?: unknown } | undefined)?.transcription
    return typeof transcription === "string"
      ? { cellId: event.cellId, audioId: null, text: transcription.trim() !== "" }
      : null
  }
  if (event.kind !== "cell.audio.attach") return null
  const stated = wordsStated(event.payload)
  return stated && { ...stated, cellId: event.cellId, audioId: (event.payload as { audioId: string }).audioId }
}

/**
 * The safety bound on a delivered transcript waiting to be read: past it the
 * cells as read decide again, whatever they say. Long enough for a slow
 * connection's re-read; short enough that a transcript cleared on another
 * device meanwhile is offered again soon.
 */
export const DELIVERED_HOLD_MS = 60_000

/** `made`: when the write was made, so a late second acceptance of an older one
 *  (another tab's) does not undo a newer. `at`: when it was delivered. */
interface Delivered extends WordsStated { cellId: string; fileId: string; projectId: string; made: number; at: number }

/** Kept through a reload of this tab (ids and yes/no only, never the words):
 *  the page paints cached lines before the fresh ones arrive. */
const STORE_KEY = "aquilla.deliveredTranscripts"
function restore(): Map<string, Delivered> {
  try {
    const raw = sessionStorage.getItem(STORE_KEY)
    return new Map(raw ? JSON.parse(raw) as [string, Delivered][] : [])
  } catch {
    return new Map()
  }
}
const delivered = restore()
function store(): void {
  try {
    if (delivered.size === 0) sessionStorage.removeItem(STORE_KEY)
    else sessionStorage.setItem(STORE_KEY, JSON.stringify([...delivered]))
  } catch {
    // No storage, or full: remembered until the reload.
  }
}
const deliveredListeners = new Set<() => void>()

/** One accepted write, as the other tabs are told of it: no words, only what it says about them. */
interface AcceptedWords extends WordsStated { cellId: string; audioId: string | null; fileId: string; projectId: string; made: number }

function announce(): void {
  for (const l of deliveredListeners) l()
}

function remember(accepted: readonly AcceptedWords[]): void {
  const now = Date.now()
  for (const [key, d] of delivered) if (now - d.at > DELIVERED_HOLD_MS) delivered.delete(key)
  for (const { audioId, cellId, fileId, projectId, made, timings, text } of accepted) {
    const stated: WordsStated = { ...(timings !== undefined ? { timings } : {}), ...(text !== undefined ? { text } : {}) }
    if (audioId === null) {
      // The section's text, typed or cleared in the source editor: it replaces
      // what an earlier transcript of the same section said.
      const newest = Math.max(0, ...[...delivered.values()].filter((d) => d.cellId === cellId && d.text !== undefined).map((d) => d.made))
      if (newest > made) continue
      for (const [key, d] of delivered) if (d.cellId === cellId && d.text !== undefined) delivered.set(key, { ...d, ...stated, made })
      delivered.set(typedTextKey(cellId), { ...stated, cellId, fileId, projectId, made, at: now })
      continue
    }
    const key = queuedTranscriptKey(cellId, audioId)
    const prior = delivered.get(key)
    if (prior && prior.made > made) continue
    const typed = delivered.get(typedTextKey(cellId))
    if (text !== undefined && typed) {
      if (typed.made > made) continue
      delivered.delete(typedTextKey(cellId))
    }
    delivered.set(key, { ...prior, ...stated, cellId, fileId, projectId, made, at: now })
  }
  store()
  announce()
}

/**
 * Every tab shares one outbox, and only the tab holding the flush lock sends
 * it. The tab that made the transcripts would see its records go and never
 * learn that they arrived, so the sending tab says so here. Without
 * BroadcastChannel a tab still remembers what it sent itself.
 */
const CHANNEL = "aquilla-delivered-transcripts"
let channel: BroadcastChannel | null | undefined
function openChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel
  channel = null
  if (typeof BroadcastChannel === "undefined") return null
  try {
    const c = new BroadcastChannel(CHANNEL)
    c.addEventListener("message", (e: MessageEvent) => {
      if (Array.isArray(e.data)) remember(e.data as AcceptedWords[])
    })
    channel = c
  } catch {
    // No channel in this profile.
  }
  return channel
}

/** Start hearing what the other tabs deliver (idempotent). */
export function watchDeliveredTranscripts(): void {
  openChannel()
}

/**
 * The flush calls this with the events the server ACCEPTED, before it removes
 * them from the outbox. Accepted, not `applied[]`: a save whose first answer
 * was lost is sent again, and the server answers that replay with a bare
 * acceptance and no frame.
 */
export function noteAcceptedTranscripts(events: Iterable<OutboxRecord["event"]>): void {
  const accepted: AcceptedWords[] = []
  for (const event of events) {
    const stated = eventWords(event)
    if (stated && event.fileId) accepted.push({ ...stated, fileId: event.fileId, projectId: event.projectId, made: event.clientTs })
  }
  if (accepted.length === 0) return
  remember(accepted)
  try {
    openChannel()?.postMessage(accepted)
  } catch {
    // A closed channel: this tab still knows.
  }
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
  const before = delivered.size
  if (before === 0) return
  for (const [key, d] of delivered) if (now - d.at > DELIVERED_HOLD_MS) delivered.delete(key)
  for (const c of cells) {
    if (delivered.size === 0) break
    if (!c.selectedAudioId) continue
    const segment = isSourceSegment(c)
    for (const key of [queuedTranscriptKey(c.id, c.selectedAudioId), typedTextKey(c.id)]) {
      const d = delivered.get(key)
      if (!d) continue
      const shown = segment
        ? d.text === undefined || Boolean(c.transcription?.trim()) === d.text
        : d.timings === undefined || ((c.audioTimings?.[c.selectedAudioId]?.length ?? 0) > 0) === d.timings
      if (shown) delivered.delete(key)
    }
  }
  if (delivered.size === before) return
  store()
  announce()
}

/** @internal — tests. */
export function __resetDeliveredTranscriptsForTests(): void {
  delivered.clear()
  store()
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
    if (fileIds && (!event.fileId || !fileIds.has(event.fileId))) continue
    if (projectId !== undefined && event.projectId !== projectId) continue
    // An attach that says nothing about words (a new take, a re-attach that
    // only moves it) leaves the answer where it was.
    const stated = eventWords(event)
    if (!stated) continue
    if (stated.audioId !== null) {
      // A newer transcript replaces what was typed.
      if (stated.text !== undefined) text.delete(typedTextKey(stated.cellId))
      note(queuedTranscriptKey(stated.cellId, stated.audioId), stated)
      continue
    }
    const line = typedTextKey(stated.cellId)
    for (const key of text.keys()) if (key.startsWith(line)) text.set(key, stated.text === true)
    text.set(line, stated.text === true)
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
    records = (await Promise.all([...ids].map((fileId) => getOutboxFileAudioRecords(projectId, fileId, "source.cell.commit")))).flat()
  } catch {
    records = []
  }
  return queuedTranscriptsFrom(records, ids, projectId)
}
