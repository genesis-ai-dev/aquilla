// Client-side export: one continuous WAV per chapter. (AQU-1201)
//
// The shape the Pattani Malay community check needed: a reviewer presses play
// once and hears a chapter outside the editor.
//
// AQU-2488 (Sam, Nov 9): BY CHAPTER IS THE MIX, SPLIT AT CHAPTERS. An export
// is what Play plays, so each chapter's file is written from the list of what
// plays when (lib/export/as-heard), in the file's own Timing choice: every
// track that holds sound, every piece of a cut take, each pause and overlap
// where Play has it, a recording that covers the whole chapter once. This
// module only says which lines belong to which chapter, and names the files;
// it places nothing.
//
// Lines play in the order Play plays them. (The old stitch sorted a chapter's
// verses by number; Play never did.)

import type { CellData } from "@/hooks/useCells"
import { resolveTargetPieces } from "@/lib/audio/track-audio"
import { isHiddenCell } from "@/lib/cells/hidden"
import { parseCanonicalRef } from "@/lib/progress/canonical-rollup"
import { isDefaultTrackSlot } from "@/lib/timeline/track-slots"
import { isUserAddedLine } from "@/lib/timeline/user-line-origin"
import { asHeardTracksFromCells, type AsHeardCharacter, type AsHeardTrack, type ExportTiming } from "./as-heard/list"
import type { SkippedClip } from "./as-heard/render"
import { bundleAsHeard, exportAsHeard, unplacedRecordings } from "./as-heard/run"
import { fileNamePart } from "./as-heard/write"
import type { ExportFormat } from "./as-heard/encode"
import { chapterLabelForCell } from "./chapter-scope"

export interface GroupAudioByChapterOptions {
  /**
   * When true, a heading's take is in its chapter's file, at the place it
   * plays. When false, headings are left out. They have no verse number, so
   * treating them like any other unreferenced line used to drop them into a
   * leftover file of headings only.
   */
  includeChapterHeadings?: boolean
}

/** A chapter of the file, and the lines that are its. */
export interface ChapterPart {
  /** "MAT 1" when the lines carry canonical refs; "__file__" otherwise. */
  key: string
  book: string | null
  chapter: string | null
  /** Every line of the chapter, recorded or not, in the file's order. */
  cellIds: string[]
}

export interface ChapterPreview {
  chapterCount: number
  clipCount: number
  /** Verses/lines in the file that still have nothing recorded. */
  missingCount: number
}

const FILE_GROUP_KEY = "__file__"

function canonicalOf(cell: CellData) {
  return parseCanonicalRef(cell.group) ?? parseCanonicalRef(cell.context) ?? parseCanonicalRef(cell.section)
}

type VerseRef = ReturnType<typeof canonicalOf>

/**
 * Each cell's verse: its own address, or — for a line added in the app, which
 * has none — the verse it sits under.
 *
 * AQU-1759: splitting a verse at its quotation marks so the quotation can be
 * voiced by someone else leaves the quotation on a row with no address (that
 * is how the USFM export reassembles the verse). Read as "no verse", its take
 * fell out of the chapter into the leftover file, and the chapter played the
 * narration with the speech missing. An added line belongs to the verse above
 * it — the same rule progress and the USFM export already follow — so it
 * joins that verse here, right after it in document order.
 */
function versesForCells(cells: readonly CellData[]): VerseRef[] {
  let above: VerseRef = null
  return cells.map((cell) => {
    const own = canonicalOf(cell)
    if (isChapterHeading(cell)) return own
    if (own) {
      above = own
      return own
    }
    return isUserAddedLine(cell) ? above : null
  })
}

function isChapterHeading(cell: CellData): boolean {
  return cell.type === "heading"
}

/** "GEN 1", "GEN 1:1", or "GEN 1:h:1" → the chapter those addresses share. */
function chapterFromLabel(raw: string | null | undefined): { book: string; chapter: string; key: string } | null {
  const label = chapterLabelForCell({ group: raw ?? "" })
  if (!label) return null
  const parts = label.split(/\s+/)
  const chapter = parts.pop()
  const book = parts.join(" ")
  if (!chapter || !book) return null
  return { book, chapter, key: label }
}

function chapterOfVerse(ref: VerseRef): { book: string; chapter: string; key: string } | null {
  if (!ref) return null
  return { book: ref.book, chapter: ref.chapter, key: `${ref.book} ${ref.chapter}` }
}

/**
 * Which chapter each cell belongs to.
 *
 * A heading often has no verse ref of its own (USFM stores "GEN 1" on the
 * section, and the editor cell may only still say `type: "heading"`). Those
 * take the chapter of the next verse, or the previous verse when the heading
 * closes the file. Other cells without a verse ref stay unassigned and collect
 * into one file, as before.
 */
function chaptersForCells(
  cells: CellData[],
  verses: readonly VerseRef[],
  includeChapterHeadings: boolean,
): Array<{ book: string; chapter: string; key: string } | null> {
  const direct = cells.map((cell, i) => {
    if (isChapterHeading(cell)) {
      if (!includeChapterHeadings) return null
      return chapterFromLabel(cell.group) ?? chapterFromLabel(cell.section) ?? chapterFromLabel(cell.context)
    }
    return chapterOfVerse(verses[i])
  })
  if (!includeChapterHeadings) return direct
  for (let i = 0; i < cells.length; i++) {
    if (!isChapterHeading(cells[i]) || direct[i]) continue
    let found: { book: string; chapter: string; key: string } | null = null
    for (let j = i + 1; j < cells.length; j++) {
      if (direct[j] && !isChapterHeading(cells[j])) {
        found = direct[j]
        break
      }
    }
    if (!found) {
      for (let j = i - 1; j >= 0; j--) {
        if (direct[j] && !isChapterHeading(cells[j])) {
          found = direct[j]
          break
        }
      }
    }
    direct[i] = found
  }
  return direct
}

/** Does the line hold a take, on any track? */
function hasTake(cell: CellData, tracks: readonly AsHeardTrack[]): boolean {
  return tracks.some((tr) => resolveTargetPieces(cell, isDefaultTrackSlot(tr.slot) ? undefined : tr.slot).length > 0)
}

/**
 * The file's lines, bucketed by chapter, chapters in the order they come.
 *
 * Lines without a parseable BOOK CH:V ref (a subtitle file, a notes dump)
 * collect into one part so the same export still produces a continuous listen.
 * Chapter headings join their chapter only when `includeChapterHeadings` is
 * set, and otherwise they are left out.
 */
export function groupAudioByChapter(cells: CellData[], opts?: GroupAudioByChapterOptions): ChapterPart[] {
  const includeChapterHeadings = opts?.includeChapterHeadings === true
  const verses = versesForCells(cells)
  const chapters = chaptersForCells(cells, verses, includeChapterHeadings)
  const order: ChapterPart[] = []
  const byKey = new Map<string, ChapterPart>()
  cells.forEach((cell, i) => {
    if (isChapterHeading(cell) && !includeChapterHeadings) return
    const chapter = chapters[i] ?? null
    const key = chapter?.key ?? FILE_GROUP_KEY
    let part = byKey.get(key)
    if (!part) {
      part = { key, book: chapter?.book ?? verses[i]?.book ?? null, chapter: chapter?.chapter ?? verses[i]?.chapter ?? null, cellIds: [] }
      byKey.set(key, part)
      order.push(part)
    }
    part.cellIds.push(cell.id)
  })
  return order
}

/** Cheap read of what would be written, before any fetch or decode. */
export function previewAudioByChapter(
  cells: CellData[],
  opts?: GroupAudioByChapterOptions & { tracks?: readonly AsHeardTrack[] },
): ChapterPreview {
  const tracks = opts?.tracks ?? asHeardTracksFromCells(cells)
  const byId = new Map(cells.map((c) => [c.id, c]))
  const recorded = (id: string) => {
    const cell = byId.get(id)
    return Boolean(cell && !isHiddenCell(cell) && hasTake(cell, tracks))
  }
  const parts = groupAudioByChapter(cells, opts).map((p) => p.cellIds.filter(recorded).length).filter((n) => n > 0)
  let missingCount = 0
  for (const cell of cells) {
    if (isChapterHeading(cell) || isHiddenCell(cell)) continue
    if (!hasTake(cell, tracks)) missingCount += 1
  }
  return { chapterCount: parts.length, clipCount: parts.reduce((n, c) => n + c, 0), missingCount }
}

/** One chapter's file name, without its extension: `MAT_1`, in the book's own
 *  script; `stitched` for a file with no chapters. */
export function chapterFileStem(part: Pick<ChapterPart, "key">): string {
  return part.key === FILE_GROUP_KEY ? "stitched" : fileNamePart(part.key)
}

export interface ExportChapterArgs {
  cells: CellData[]
  projectId: string
  fetchBytes: (args: { projectId: string; fileId: string; audioId: string; ext: string }) => Promise<Uint8Array>
  decode: (bytes: Uint8Array) => Promise<Float32Array>
  onProgress?: (done: number, total: number) => void
  includeChapterHeadings?: boolean
  /** AQU-2488 (E2): the file's Timing choice, or the other one for this export. */
  timing: ExportTiming
  /** The file's audio tracks; absent, read off the lines' own takes. */
  tracks?: readonly AsHeardTrack[]
  /** E4: the tracks to export; absent, every one. */
  exportSlots?: ReadonlySet<string>
  /** E5: the original, on the lines nobody recorded. */
  includeOriginal?: boolean
  /** E6: keep lines with nothing to play as silence (following the recordings). */
  keepSilentLines?: boolean
  characterOf?: (cell: CellData) => AsHeardCharacter
  /** Following the source: how long the file's clock runs (a film's length),
   *  so the mix lasts the film's whole length (AQU-2488, Sam, Nov 9). */
  clockLengthSec?: number | null
  /** Only approved recordings: the others are silence, so the timing holds. */
  onlyApproved?: boolean
  approvalsNeeded?: number
  /** AQU-2488 / AQU-2489: the file format (a format module id or the format); WAV, 16-bit, 48 kHz, mono unless given. */
  format?: ExportFormat
  signal?: AbortSignal
}

export interface ExportChapterResult {
  blob: Blob
  /** `.wav` when one file was written; `.zip` when several were. */
  extension: "wav" | "zip"
  /** Filename suffix the dialog appends to the user-chosen stem. */
  downloadSuffix: string
  chapters: number
  /** Recordings the export held, written or not. */
  clips: number
  /** Recordings that could not be read. */
  skipped: number
  skippedClips: SkippedClip[]
  /** AQU-965: takes withheld for want of approval, written as silence. */
  silenced: number
  /** Recordings on lines with no time, so with no place in the export. */
  untimed: number
  /** AQU-2488 (fifth review, Nov 10): recordings on lines that are not
   *  sections of the file's recording (a file of one recording's sections,
   *  following its recordings), so with no place in it either. Optional only
   *  so a stand-in result may leave it out. */
  notASection?: number
  /** The most decoded audio held at once, in bytes (review finding 14). */
  peakPcmBytes: number
  /** AQU-2488 / AQU-2489 (Nov 9): damaged samples (not numbers) written as
   *  silence, in every file; manifest.csv says how many in each file's rows.
   *  (Optional only so a stand-in result may leave it out: always set.) */
  silencedSamples?: number
  /** AQU-2488 (fifth review, Nov 10): how far each file of one voice that
   *  would have passed full scale was turned down, in dB (optional for the
   *  same reason). */
  turnedDown?: number[]
}

export async function exportAudioByChapter(args: ExportChapterArgs): Promise<ExportChapterResult> {
  const tracks = args.tracks ?? asHeardTracksFromCells(args.cells)
  const parts = groupAudioByChapter(args.cells, { includeChapterHeadings: args.includeChapterHeadings })
  const exported = await exportAsHeard(
    {
      cells: args.cells, timing: args.timing, tracks,
      exportSlots: args.exportSlots, includeOriginal: args.includeOriginal, keepSilentLines: args.keepSilentLines,
      characterOf: args.characterOf, onlyApproved: args.onlyApproved, approvalsNeeded: args.approvalsNeeded,
      clockLengthSec: args.clockLengthSec,
      io: { projectId: args.projectId, fetchBytes: args.fetchBytes, decode: args.decode, signal: args.signal },
      format: args.format, onProgress: args.onProgress,
    },
    // One part that is every line of the file is the whole file: following
    // the source it starts at 0:00 of the file's clock, like any other mix.
    // AQU-2488 (second review, Nov 9): a chapter of one voice is that
    // voice's recordings, guarded only where its own sound would pass full
    // scale; a chapter of several voices is guarded as Play's mix is.
    parts.length === 1 && parts[0].cellIds.length === args.cells.length
      ? { shape: "mix", name: chapterFileStem(parts[0]), oneVoiceAsRecorded: true }
      : { shape: "mix", name: "stitched", oneVoiceAsRecorded: true, parts: parts.map((p) => ({ name: chapterFileStem(p), lineIds: new Set(p.cellIds) })) },
  )
  // AQU-2488 (review, Nov 9): a recording on a line with no time, in a file
  // that follows its source, is a recording the file holds, with no place.
  const { untimed, notASection } = unplacedRecordings(exported)
  const counts = {
    chapters: exported.entries.length,
    clips: exported.clips + untimed + notASection,
    untimed,
    notASection,
    skipped: exported.skipped.length,
    skippedClips: exported.skipped,
    silenced: exported.withheld,
    peakPcmBytes: exported.peakPcmBytes,
    silencedSamples: exported.silencedSamples,
    turnedDown: exported.turnedDown,
  }
  if (exported.entries.length <= 1) {
    const only = exported.entries[0]
    return {
      blob: only?.data ?? new Blob([], { type: "audio/wav" }),
      extension: "wav",
      downloadSuffix: `_${only ? only.name : "stitched.wav"}`,
      ...counts,
    }
  }
  return { blob: await bundleAsHeard(exported, { signal: args.signal }), extension: "zip", downloadSuffix: "_audio-chapters.zip", ...counts }
}
