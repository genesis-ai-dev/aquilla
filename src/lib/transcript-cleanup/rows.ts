// The Transcribe lens's view of a cell, and the examples the cleanup learns
// from (docs/superpowers/specs/2026-10-23-transcript-cleanup-design.md §2–3).
//
// A row is a cell with a selected clip. Which transcript it edits follows the
// clip's provenance: an imported source segment's transcript is the cell's
// source `transcription` (source language); a recorded take's transcript is
// its word timings (that lane's language).

import type { CellData } from "@/hooks/useCells"
import type { Concept } from "@/lib/terminology/types"
import { isSourceSegmentSelected } from "@/lib/audio/batch-audio"
import { applyCorrections, type CorrectionRule } from "@/lib/audio/transcript-corrections"
import { CLEANUP_MAX_PAIRS, CLEANUP_MAX_SAMPLES, CLEANUP_MAX_TERMS, sameWriting, type CleanupPair } from "./prompt"

export interface TranscriptRow {
  cell: CellData
  audioId: string
  isSourceSegment: boolean
  /** What ASR heard (attachment.asrText), or null when never saved. */
  heard: string | null
  /** The transcript as it reads now. Empty when not transcribed yet. */
  transcript: string
  /** The transcript is still the AI's cleanup (no human edit since). */
  aiCleaned: boolean
  /** The take has at least one validation vote. Cleanup never touches it. */
  validated: boolean
  /** AQU-2733: the server's word on whose words the transcript is; absent
   *  when unknown (written before migration 0217). */
  byPerson?: boolean
}

const loose = (s: string): string =>
  s.toLowerCase().replace(/[\p{P}\p{S}]/gu, "").trim().split(/\s+/).filter(Boolean).join(" ")

/**
 * The clip a row is about: the recording slot's selection when it holds one
 * (a recorded take, or on a media line the imported source clip), else the
 * selected generated voice.
 *
 * Every Inworld / Gemini voice on the default track lives in the
 * generatedVoice slot (generate-voice.ts, regenerate-voice.ts), so a line
 * voiced only by TTS has an EMPTY recording slot. Reading that pointer alone
 * called a whole file of such lines "no audio yet" while the Recording tab
 * listed the takes (AQU-2146). The order is playback's (`playingTakeId`),
 * except that a media line keeps its source segment: that row's transcript is
 * the source speech (spec §2), whatever voice sits beside it.
 */
function rowAudioIdOf(cell: CellData): string | null {
  return cell.selectedAudioId ?? cell.selectedGeneratedVoiceAudioId ?? null
}

export function transcriptRowOf(cell: CellData): TranscriptRow | null {
  const audioId = rowAudioIdOf(cell)
  if (!audioId) return null
  const attachment = cell.attachments?.[audioId]
  if (!attachment || attachment.isDeleted) return null
  const isSourceSegment = isSourceSegmentSelected(cell)
  const timings = cell.audioTimings?.[audioId] ?? []
  const fromTimings = timings.map((t) => t.word).join(" ").trim()
  const transcript = isSourceSegment ? (cell.transcription?.trim() || fromTimings) : fromTimings
  return {
    cell,
    audioId,
    isSourceSegment,
    heard: attachment.asrText?.trim() || null,
    transcript,
    aiCleaned: Boolean(attachment.transcriptAi),
    validated: (attachment.validatorCount ?? 0) > 0,
    ...(attachment.transcriptByPerson != null ? { byPerson: attachment.transcriptByPerson } : {}),
  }
}

/**
 * A person settled on this transcript: it differs from what ASR heard after
 * the learned word fixes were applied (which is what transcription stores), and
 * it is not an AI cleanup still waiting for review.
 */
export function isHumanCorrected(row: TranscriptRow, learned: readonly CorrectionRule[]): boolean {
  if (row.aiCleaned || !row.transcript) return false
  // AQU-2733 review (Nov 27): the server knows whose words these are. The
  // comparison below depends on this device's learned word fixes, which are
  // learned FROM corrections: a one-word fix teaches a rule, and the take it
  // was made on then compared equal and read as untouched. It stays only for
  // transcripts written before the server kept the mark.
  if (row.byPerson !== undefined) return row.byPerson
  if (!row.heard) return false
  // `sameWriting`, not a case- and punctuation-blind comparison: a person who
  // capitalised a name or added the full stops has corrected the transcript,
  // and that correction is exactly the orthography the next cleanup must copy.
  return !sameWriting(row.transcript, applyCorrections(row.heard, learned))
}

/**
 * AQU-2733: did a person edit this take's transcript? The same test as a row's
 * (`isHumanCorrected`), for a surface holding one take rather than a row —
 * "Transcribe again" asks before it replaces that person's work.
 */
export function takeTranscriptHumanCorrected(
  attachment: { asrText?: string | null; transcriptAi?: unknown; transcriptByPerson?: boolean } | null | undefined,
  timings: ReadonlyArray<{ word: string }> | null | undefined,
  learned: readonly CorrectionRule[],
): boolean {
  if (!attachment) return false
  const transcript = (timings ?? []).map((t) => t.word).join(" ").trim()
  return isHumanCorrected(
    {
      heard: attachment.asrText?.trim() || null,
      transcript,
      aiCleaned: Boolean(attachment.transcriptAi),
      ...(attachment.transcriptByPerson != null ? { byPerson: attachment.transcriptByPerson } : {}),
    } as TranscriptRow,
    learned,
  )
}

/**
 * AQU-2733: may this take be transcribed again? A transcript a person
 * corrected by hand is theirs, so `confirmReplace` is asked first; an untouched
 * one re-runs straight away. Transcribe again and the row's Retry both ask
 * this, so neither replaces a person's words unasked.
 */
export function mayRetranscribeTake(
  attachment: { asrText?: string | null; transcriptAi?: unknown; transcriptByPerson?: boolean } | null | undefined,
  timings: ReadonlyArray<{ word: string }> | null | undefined,
  learned: readonly CorrectionRule[],
  confirmReplace: () => boolean,
): boolean {
  return !takeTranscriptHumanCorrected(attachment, timings, learned) || confirmReplace()
}

/**
 * AQU-2733 review: the cells a forced "Transcribe" over a selection should
 * run on. A transcript a person corrected by hand is theirs, so when the
 * selection holds any, `confirmReplace` is asked once with how many; declined,
 * those cells are left out and the rest still run.
 */
export function sectionsToTranscribe(
  cells: readonly CellData[],
  learned: readonly CorrectionRule[],
  confirmReplace: (count: number) => boolean,
): CellData[] {
  const edited = new Set(cells.filter((cell) => {
    const row = transcriptRowOf(cell)
    return row != null && isHumanCorrected(row, learned)
  }))
  if (edited.size === 0 || confirmReplace(edited.size)) return [...cells]
  return cells.filter((cell) => !edited.has(cell))
}

const wordSet = (s: string): Set<string> => new Set(loose(s).split(" ").filter(Boolean))

/**
 * The lane's heard → corrected pairs, most similar to `heard` first (shared
 * words), one per distinct correction. Rows in another language (a source
 * segment beside takes) are not examples for each other.
 */
export function pickCleanupPairs(
  rows: readonly TranscriptRow[],
  target: TranscriptRow,
  heard: string,
  learned: readonly CorrectionRule[],
): CleanupPair[] {
  const words = wordSet(heard)
  const seen = new Set<string>()
  return rows
    .filter((r) => r !== target && r.isSourceSegment === target.isSourceSegment && r.cell.id !== target.cell.id)
    // An example needs both sides: a row with nothing heard is none (AQU-2733:
    // a person's row from before the app kept what was heard).
    .filter((r) => !!r.heard && (isHumanCorrected(r, learned) || (r.validated && !sameWriting(r.heard, r.transcript))))
    .map((r) => {
      let overlap = 0
      for (const w of wordSet(r.heard!)) if (words.has(w)) overlap++
      return { r, overlap }
    })
    .sort((a, b) => b.overlap - a.overlap)
    .filter(({ r }) => {
      const key = `${loose(r.heard!)}\u0000${loose(r.transcript)}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, CLEANUP_MAX_PAIRS)
    .map(({ r }) => ({ heard: r.heard!, corrected: r.transcript }))
}

/** Transcripts a person validated that have no saved ASR text: spelling
 *  examples when the lane has few pairs. */
export function pickCorrectedOnly(rows: readonly TranscriptRow[], target: TranscriptRow): string[] {
  return rows
    .filter((r) => r !== target && r.isSourceSegment === target.isSourceSegment && !r.heard && r.validated && r.transcript)
    .slice(0, CLEANUP_MAX_PAIRS)
    .map((r) => r.transcript)
}

/**
 * Key terms in the language of the speech. Source speech uses the concepts'
 * headwords; a take uses the lane's approved renderings (the concepts arrive
 * already filtered to the active lane).
 */
export function cleanupTerms(concepts: readonly Concept[], isSourceSegment: boolean): { term: string }[] {
  const out = new Set<string>()
  for (const c of concepts) {
    if (c.status === "deprecated") continue
    if (isSourceSegment) {
      if (c.sourceTerm.trim()) out.add(c.sourceTerm.trim())
    } else {
      for (const r of c.renderings) if (r.status !== "forbidden" && r.rendering.trim()) out.add(r.rendering.trim())
    }
    if (out.size >= CLEANUP_MAX_TERMS) break
  }
  return [...out].slice(0, CLEANUP_MAX_TERMS).map((term) => ({ term }))
}

/**
 * Lines the team has WRITTEN in the language of a take, nearest the row first:
 * the evidence of the orthography a cleanup has when no transcript has been
 * corrected yet (a new project's first rows). Nearest, because neighbouring
 * lines share names and vocabulary.
 *
 * Never the row's own line — a take's transcript is compared with the line it
 * reads to catch misreadings, so the cleanup must not see it (prompt.ts, rule
 * 3). And none for a source segment: its lane's writing IS its transcripts,
 * which `pickCleanupPairs` and `pickCorrectedOnly` already offer.
 */
export function pickWritingSamples(cells: readonly CellData[], target: TranscriptRow): string[] {
  if (target.isSourceSegment) return []
  const at = cells.findIndex((cell) => cell.id === target.cell.id)
  const seen = new Set<string>()
  return cells
    .map((cell, i) => ({ text: cell.translated?.trim().replace(/\s+/g, " ") ?? "", distance: Math.abs(i - at), id: cell.id }))
    .filter(({ text, id }) => id !== target.cell.id && text.length > 0)
    .sort((a, b) => a.distance - b.distance)
    .filter(({ text }) => !seen.has(text) && Boolean(seen.add(text)))
    .slice(0, CLEANUP_MAX_SAMPLES)
    .map(({ text }) => text)
}

/** Source segments only: the transcripts around this one, in order. */
export function neighbourTranscripts(rows: readonly TranscriptRow[], target: TranscriptRow, radius = 2): string[] {
  if (!target.isSourceSegment) return []
  const i = rows.indexOf(target)
  if (i < 0) return []
  return rows
    .slice(Math.max(0, i - radius), i + radius + 1)
    .filter((r) => r !== target && r.isSourceSegment && r.transcript)
    .map((r) => r.transcript)
}

/** Whether two pieces of plain data (a cell and what hangs off it) say the same. */
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false
    return true
  }
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const key of keys) {
    if (!Object.hasOwn(b, key) || !sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false
  }
  return true
}

/** The rows of a file, and the label each one is listed under. */
export interface TranscriptRows {
  rows: readonly TranscriptRow[]
  /** By cell id: the line's own label, else its place among the file's cells. */
  labels: ReadonlyMap<string, string>
}

export const NO_TRANSCRIPT_ROWS: TranscriptRows = { rows: [], labels: new Map() }

/**
 * The file's rows, keeping every row OBJECT whose line did not change.
 *
 * `cells` is rebuilt — a new object per cell — whenever any cell of the file
 * changes or the file's audio is read again, so rows made afresh from it are
 * all new every time and every row of the list re-renders for one line's
 * change (AQU-2654, docs/decisions/0013: a row's props are stable). A row is
 * therefore reused when its cell says what it said before, compared by
 * content; the row keeps the cell object it was made from, which is equal to
 * the new one. When no row changed, `previous` itself is returned.
 */
export function stableTranscriptRows(cells: readonly CellData[], previous: TranscriptRows): TranscriptRows {
  const before = new Map(previous.rows.map((row) => [row.cell.id, row]))
  const rows: TranscriptRow[] = []
  const labels = new Map<string, string>()
  let same = true
  cells.forEach((cell, index) => {
    const kept = before.get(cell.id)
    const row = kept && (kept.cell === cell || sameData(kept.cell, cell)) ? kept : transcriptRowOf(cell)
    if (!row) return
    const label = cell.cellLabel ?? String(index + 1)
    if (row !== previous.rows[rows.length] || previous.labels.get(cell.id) !== label) same = false
    rows.push(row)
    labels.set(cell.id, label)
  })
  return same && rows.length === previous.rows.length ? previous : { rows, labels }
}
