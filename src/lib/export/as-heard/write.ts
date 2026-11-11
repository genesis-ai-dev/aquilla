// AQU-2488 (Sam, Nov 9): THE THREE SHAPES OF AN AUDIO EXPORT (E3), each
// written from the one list of what plays when (./list):
//
//   MIX    one file, as you hear it. Every exported track mixed together.
//   STEMS  one file per track, or per character. All start at 0:00 and all are
//          the same length, so they drop into any audio or video program
//          already lined up. "Close up the silence" joins each stem's sound
//          with no silence between, for a voice sample.
//   CLIPS  one file per take, or per piece of a cut take.
//
// …and one list beside them that says where everything sits (`manifestCsv`).
//
// Every writer writes as it goes (./render): no decoded take is kept once it
// has been written, and no whole file is ever one array.
//
// AQU-2488 / AQU-2489 (review, Nov 9): THE FILE FORMAT IS AN ARGUMENT, and
// every file is written through the format module (./encode →
// `openAudioEncoder` and a sink), mixed in floating point until the encoder.
// The default is today's format, WAV, 16-bit, 48 kHz, mono, and for it the
// bytes are exactly what was written before for the same samples.

import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { audioMimeForExt } from "@/lib/audio/mime"
import { readWavFormat, trimWav, withBwfTimestamp, type BextInfo } from "@/lib/export/audio-bwf"
import type { BroadcastStamp } from "@/lib/export/audio-format"
import type { AudioCodecs } from "@/lib/export/audio-format/m4a-writer"
import { hasClipLevel } from "@/lib/export/clip-level"
import { stripInternalIds } from "@/lib/export/internal-id-names"
import { MAX_ENTRY_PART_BYTES, cutMiddle, safeNamePart, utf8Bytes } from "@/lib/export/safe-names"
import { DEFAULT_TARGET_TRACK_ID, isDefaultTrackSlot } from "@/lib/timeline/track-slots"
// AQU-2488 / AQU-2489 (Nov 9): what each file is called, typed and titled,
// from the format module's own description of its format.
import { audioFileType } from "@/lib/export/audio-format"
import { encodeAudioFile, exportFormatOf, type ExportFormat } from "./encode"
import { NO_CHARACTER, ORIGINAL_TRACK_ID, type AsHeardClip, type AsHeardList, type AsHeardTrack } from "./list"
import { ClipStore, mixInto, samplesOf, streamClip, throwIfAborted, upcomingOf, type AsHeardIo, type MixClip, type SkippedClip } from "./render"
import { uniqueEntryNames } from "./zip-store"

// ── Names ───────────────────────────────────────────────────────────────────

/**
 * A name as part of a file's name, IN ITS OWN SCRIPT. The exports used to
 * reduce every name to plain Latin letters, so a character named in Arabic,
 * Hindi or Chinese became "unnamed", then "unnamed_2". Letters, marks and
 * digits of any script are kept; only what a filesystem cannot hold, and
 * spaces, become "_".
 */
export function fileNamePart(name: string, fallback = "unnamed"): string {
  // AQU-2488 (review, Nov 9): and safe to unpack (lib/export/safe-names): a
  // Windows device name ("Aux", "Con") gets "_" before it, and each part is
  // cut to 60 UTF-8 bytes on a letter boundary, so a file named by its file,
  // its line, its reference and its character stays under every disk's limit
  // in any script. (AQU-2488, third review, Nov 10: all but the file's own
  // name, which is never cut to a part's length: `fileTitlePart`.)
  return safeNamePart(stripInternalIds(name), { fallback, maxBytes: NAME_PART_BYTES })
}

/** The most UTF-8 bytes one part of a file's name (a reference, a character,
 *  a track) may take. Not the file's own name: see `fileTitlePart`. */
export const NAME_PART_BYTES = 60

/**
 * AQU-2488 (third review, Nov 10): THE FILE'S OWN NAME, as the first part of
 * every entry's name (By line, By character), NEVER CUT TO A PART'S LENGTH.
 * Cut to 60 bytes, two episodes whose names differ only after them ("Living on
 * the Edge with Chip Ingram - Keeping Your Head - Part 1" and "… - Part 2")
 * got the same names for every file, and one episode's files replaced the
 * other's when both were unpacked into one folder, which is why the file's
 * name is in every entry. It is cut only where an entry would pass the length
 * a disk allows (`fitTitle`).
 */
export function fileTitlePart(name: string, fallback = "unnamed"): string {
  return safeNamePart(stripInternalIds(name), { fallback })
}

/** Room kept for an entry's extension (".webm" is the longest written). */
const EXTENSION_ROOM = 8

/**
 * AQU-2488 (fourth review, Nov 10): THE FILE'S OWN NAME, CUT ONCE FOR THE
 * WHOLE EXPORT. `stems` are every entry's name without its extension, each
 * starting with `title`. When the longest of them would pass
 * `MAX_ENTRY_PART_BYTES` with its extension, `title` is cut from its middle
 * (its start and its end survive) to the room that one leaves, and a short
 * code made from the whole title follows the cut (`~3fa2c1`), so two long
 * titles that differ anywhere, even in the part cut out, stay apart. The same
 * cut for every entry: one export never names its file two ways. Nothing
 * after the title (the language, the line, the character) is cut. Returns
 * what each stem becomes.
 */
export function fitTitle(title: string | undefined, stems: readonly string[]): (stem: string) => string {
  const limit = MAX_ENTRY_PART_BYTES - EXTENSION_ROOM
  const own = (stem: string) => Boolean(title) && stem.startsWith(title!)
  const longest = stems.reduce((m, stem) => (own(stem) ? Math.max(m, utf8Bytes(stem.slice(title!.length))) : m), 0)
  if (!title || utf8Bytes(title) + longest <= limit) return (stem) => stem
  const code = `~${shortCode(title)}`
  const cut = cutMiddle(title, Math.max(16, limit - longest - utf8Bytes(code))) + code
  return (stem) => (own(stem) ? cut + stem.slice(title.length) : stem)
}

/** Six hex digits made from `s` (32-bit FNV-1a of its UTF-8 bytes). */
function shortCode(s: string): string {
  let h = 0x811c9dc5
  for (const b of new TextEncoder().encode(s)) h = Math.imul(h ^ b, 0x01000193) >>> 0
  return h.toString(16).padStart(8, "0").slice(0, 6)
}

function characterFilePart(name: string): string {
  return fileNamePart(name, NO_CHARACTER.name)
}

function csvCell(value: string | number | null | undefined): string {
  if (value == null) return ""
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Seconds as `HH:MM:SS.mmm`, the form every subtitle and edit tool reads. */
export function timecode(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return ""
  const ms = Math.max(0, Math.round(sec * 1000))
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  const pad = (n: number, w = 2) => String(n).padStart(w, "0")
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`
}

// ── The list in every zip ───────────────────────────────────────────────────

export interface ManifestRow {
  /** The file its sound is in; empty when it is in none (those rows go to
   *  not-exported.csv, never to manifest.csv). */
  file: string
  /** Null for a line with no number. */
  line: number | null
  reference: string | null
  character: string
  track: string
  piece: number | null
  /** On the export's clock (the file it is in starts at 0:00); null for a
   *  line with no place on it. */
  startSec: number | null
  endSec: number | null
  take: string
  /** Null for the original. */
  approved: boolean | null
  /** In manifest.csv, a note on the row (a line whose sound is in a file
   *  shared with other lines); in not-exported.csv, why it is in no file. */
  note: string
  lineId: string
  /** AQU-2488 (second review, Nov 9): Clips only. The other lines whose
   *  sound is in this row's file (lines voiced together), by number. */
  alsoLines?: number[]
}

/** AQU-2488 (second review, Nov 9): a line whose sound is in another line's
 *  file (lines voiced together), in shared-lines.csv. */
export interface SharedLineRow {
  line: number | null
  lineId: string
  file: string
  note: string
}

/** AQU-2488 (second review, Nov 9): how manifest.csv is laid out. */
export interface ManifestLayout {
  /** The `track` column: when the files are in a folder per track (Clips: the
   *  folders the zip has). Absent: when more than one track is named. */
  trackColumn?: boolean
  /** One row per FILE (Clips): the lines voiced together with a file's line
   *  are in its `also_lines`, and in shared-lines.csv. */
  alsoLines?: boolean
}

export const MANIFEST_NAME = "manifest.csv"
export const NOT_EXPORTED_NAME = "not-exported.csv"
export const SHARED_LINES_NAME = "shared-lines.csv"

/** Why a recorded line has no file, in plain words. */
export const NOT_EXPORTED = {
  notApproved: "not approved",
  unreadable: "the recording could not be read",
  /** AQU-2488 (fourth review, Nov 10): in either timing. Following the
   *  source a line with no time has no place on the file's clock; following
   *  its recordings the lines laid end to end are the ones with times. */
  noTime: "the line has no time",
  /** …a line with a time, in a file that follows its recordings and whose
   *  lines are the sections of one recording: those sections are what it
   *  plays, end to end (lib/timeline/programme, `programmeLines`). */
  notASection: "the line is not a section of this file's recording",
  hidden: "the line is hidden",
} as const

/** Is this the reason a line has no place in the export? */
export function isNoPlaceReason(note: string): boolean {
  return note === NOT_EXPORTED.noTime || note === NOT_EXPORTED.notASection
}

/** The note on a line whose sound is inside another line's file. */
export function sharedNote(lineNumber: number): string {
  return `recorded together with line ${lineNumber}: its sound is in this file`
}

/** AQU-2488 (third review, Nov 10): …and in shared-lines.csv, where each
 *  row names the file its line's sound is in: that line has no file of its
 *  own, though By line used to write a copy for each such line. (No comma,
 *  so a script that splits on commas reads it whole.) */
export function sharedLineNote(lineNumber: number): string {
  return `${sharedNote(lineNumber)} and it has no file of its own`
}

/** AQU-2488 (Sam, Nov 10): the note on every row of a file of one voice
 *  that was turned down whole so it would not pass full scale: by how much
 *  (./encode, `turnDownDb`), which a studio adds back to have the recordings
 *  at their own level. AQU-2488 (fifth review, Nov 10): and where its loudest
 *  moment is, on the same clock as the row's `start`, so a studio can find
 *  what made it so. */
export function turnedDownNote(db: number, loudestSec: number): string {
  return `turned down ${db.toFixed(1)} dB to fit; loudest at ${timecode(loudestSec)}`
}

/** Two notes on one row, in the order given. */
export function joinNotes(...notes: readonly string[]): string {
  return notes.filter((n) => n !== "").join("; ")
}

/** AQU-2488 / AQU-2489 (Nov 9): the note on every row of a file in which
 *  damaged samples (not numbers, or past +12 dBFS in their own take:
 *  ./render, `withoutDamage`) were written as silence, one sample each. */
export function silencedNote(samples: number): string {
  return `${samples} damaged sample${samples === 1 ? " was" : "s were"} written as silence`
}

/** What the list's rows say about the files they are in: how far a file
 *  was turned down, and how many damaged samples a file had silenced. */
class FileNotes {
  private readonly turnedDown = new Map<string, { db: number; note: string }>()
  private readonly silenced = new Map<string, number>()
  /** Damaged samples written as silence, in every file. */
  silencedSamples = 0

  turnedDownIn(file: string, db: number, loudestSec: number): void {
    this.turnedDown.set(file, { db, note: turnedDownNote(db, loudestSec) })
  }

  /** How far each file that was turned down was turned down, in dB. */
  get turnedDownDb(): number[] {
    return [...this.turnedDown.values()].map((t) => t.db)
  }

  silencedIn(file: string, samples: number): void {
    this.silenced.set(file, (this.silenced.get(file) ?? 0) + samples)
    this.silencedSamples += samples
  }

  /** Each row in such a file says so. */
  apply(rows: ManifestRow[]): ManifestRow[] {
    if (this.turnedDown.size === 0 && this.silenced.size === 0) return rows
    return rows.map((r) => {
      if (!r.file) return r
      const down = this.turnedDown.get(r.file)
      const silenced = this.silenced.get(r.file)
      if (down == null && silenced == null) return r
      return { ...r, note: joinNotes(r.note, down?.note ?? "", silenced != null ? silencedNote(silenced) : "") }
    })
  }
}

/** A file's name as the person sees it, for an MP3's title: without its
 *  folder or its extension. */
function titleOf(entry: string): string {
  return entry.slice(entry.lastIndexOf("/") + 1).replace(/\.[^./]+$/, "")
}

const seconds = (sec: number | null | undefined) => (sec == null || !Number.isFinite(sec) ? null : Math.round(Math.max(0, sec) * 1000) / 1000)

/**
 * ONE LIST IN EVERY ZIP: each recording, the file it is in, its line,
 * character and track, where it starts and ends on the export's clock, which
 * take it is and whether it is approved. Real names, whatever the file names
 * had to become.
 *
 * AQU-2488 (Sam, Nov 10): ONE LIST, ONE CLOCK. `start` and `end` are where
 * the take plays, on the export's clock (the file it is in starts at 0:00),
 * as a timecode and again in seconds:
 *
 *   file, [track — when the files are in a folder per track,] line,
 *   character, start, end, start_seconds, end_seconds, cell_id, reference,
 *   piece, take, approved, note, [also_lines — Clips only]
 *
 * No byte-order mark. Every row names a file; a recorded line that has none
 * is in not-exported.csv instead.
 */
export function manifestCsv(rows: readonly ManifestRow[], layout: ManifestLayout = {}): string {
  const inFiles = rows.filter((r) => r.file !== "")
  const trackColumn = layout.trackColumn ?? new Set(inFiles.map((r) => r.track)).size > 1
  const header = [
    "file", ...(trackColumn ? ["track"] : []), "line", "character", "start", "end", "start_seconds", "end_seconds", "cell_id",
    "reference", "piece", "take", "approved", "note", ...(layout.alsoLines ? ["also_lines"] : []),
  ].join(",")
  const body = inFiles.map((r) =>
    [
      csvCell(r.file),
      ...(trackColumn ? [csvCell(r.track)] : []),
      csvCell(r.line),
      csvCell(r.character),
      csvCell(timecode(r.startSec)),
      csvCell(timecode(r.endSec)),
      csvCell(seconds(r.startSec)),
      csvCell(seconds(r.endSec)),
      csvCell(r.lineId),
      csvCell(r.reference),
      csvCell(r.piece),
      csvCell(r.take),
      csvCell(r.approved == null ? "" : r.approved ? "yes" : "no"),
      csvCell(r.note),
      ...(layout.alsoLines ? [csvCell((r.alsoLines ?? []).join(" "))] : []),
    ].join(","),
  )
  return [header, ...body].join("\n") + "\n"
}

/**
 * AQU-2488 (second review, Nov 9): THE LINES VOICED TOGETHER WITH ANOTHER
 * LINE, beside manifest.csv. manifest.csv has one row per file, as By line
 * always wrote it, so a script that places each row's file places each file
 * once; a line whose sound is inside another line's file is named here, with
 * that file, and in that file's row (`also_lines`).
 */
export function sharedLinesCsv(rows: readonly SharedLineRow[]): string {
  const header = "line,cell_id,file,note"
  const body = rows.map((r) => [csvCell(r.line), csvCell(r.lineId), csvCell(r.file), csvCell(r.note)].join(","))
  return [header, ...body].join("\n") + "\n"
}

/** Does the export hold a recorded line with no file? */
export function hasNotExported(rows: readonly ManifestRow[]): boolean {
  return rows.some((r) => r.file === "")
}

/**
 * AQU-2488 (review, Nov 9): EVERY RECORDED LINE HAS A ROW. One whose
 * recording is in no file of the export (not approved, unreadable, with no
 * place in it, hidden) is listed here, with the
 * reason in plain words, rather than as a row with an empty file name.
 */
export function notExportedCsv(rows: readonly ManifestRow[]): string {
  const header = "line,character,reason,track,reference,take,cell_id"
  const body = rows
    .filter((r) => r.file === "")
    .sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity))
    .map((r) => [csvCell(r.line), csvCell(r.character), csvCell(r.note), csvCell(r.track), csvCell(r.reference), csvCell(r.take), csvCell(r.lineId)].join(","))
  return [header, ...body].join("\n") + "\n"
}

/**
 * AQU-2488 (Sam, Nov 9): ONE AUDIO FILE OF A CLIPS EXPORT, for whatever is
 * built beside the clips next (a studio's session file: Reaper, the XML
 * Premiere and DaVinci Resolve open, Audacity labels). Plain data, one per
 * file written, in `AsHeardWritten.files`.
 */
export interface ClipFileRecord {
  /** Its path inside the zip, folders included. */
  path: string
  /** The track it is on: its timeline id and its real name. */
  trackId: string
  trackName: string
  /** Where it starts on the export's clock, in seconds. */
  startSec: number
  /** …and on the file's own clock: the export's 0:00 moved to where it sits
   *  on the file (the same as `startSec` for a whole file). Its broadcast
   *  stamp gives this place. */
  timelineStartSec: number
  /** AQU-2488 (second review, Nov 9): where its broadcast-wave stamp places
   *  it, in seconds (`timelineStartSec`); null when it carries none (an M4A,
   *  or a recording copied as a compressed file). */
  stampSec: number | null
  /** How long it is, in seconds. */
  lengthSec: number
  /** Its sample rate and channel count; null for a recording copied as it
   *  was saved in a compressed format (webm, mp3), which nothing here reads. */
  sampleRate: number | null
  channels: number | null
  /** The line: its number among every line of the file (as this file's name
   *  and manifest.csv's `line` give it), its id, its own reference
   *  ("JHN 6:5"), and the piece of a cut take. */
  lineNumber: number
  lineId: string
  reference: string | null
  piece: number | null
  /** Who speaks it ("NO_CHARACTER" for a line nobody cast; "ORIGINAL"). */
  character: string
  /** The take's name, or its id. */
  take: string
  /** Copied as it was saved, rather than written by the export. */
  copied: boolean
}

export interface AsHeardEntry {
  name: string
  data: Blob
}

export interface AsHeardWritten {
  /** The audio files, in order. */
  entries: AsHeardEntry[]
  rows: ManifestRow[]
  /** Recordings that could not be read. */
  skipped: SkippedClip[]
  /** Recordings left silent (or with no file) for want of approval. */
  withheld: number
  /** Recordings written. */
  written: number
  /** How long the export runs, in seconds (Clips: the list's length). */
  totalSec: number
  /** The most decoded audio the run held at once, in bytes. */
  peakPcmBytes: number
  /** AQU-2488 (review, Nov 9): the most stored (not yet decoded) recordings'
   *  bytes the run held at once. */
  peakStoredBytes: number
  /** AQU-2488 (fifth review, Nov 10): the most cut clip sound, waiting in
   *  blob storage to be written, the run held at once. */
  peakCutBytes: number
  /** AQU-2488 / AQU-2489 (Nov 9): samples that were not numbers (a damaged
   *  recording) and were written as silence, in every file; each file that
   *  had any says how many in its rows' note. */
  silencedSamples: number
  /** AQU-2488 (fifth review, Nov 10): how far each file of one voice that
   *  would have passed full scale was turned down, in dB. */
  turnedDown: number[]
  /** Clips only: every audio file written, as plain data (`ClipFileRecord`). */
  files?: ClipFileRecord[]
  /** Clips only: the files are in a folder per track. */
  foldered?: boolean
}

interface WriteContext {
  io: AsHeardIo
  /** The file format: WAV, 16-bit, 48 kHz, mono unless given. */
  format?: ExportFormat
  /** For tests: stand-ins for the browser's AAC encoder. */
  codecs?: AudioCodecs | null
  /** Called as each recording is finished with. */
  onProgress?: (done: number, total: number) => void
  /** What the track of a clip is called (the real name, for the list). */
  tracks: readonly AsHeardTrack[]
  /** What the original is called, in the list and as a stem. */
  originalName?: string
  /** Claims an entry's name for the whole export (`uniqueEntryNames`), when
   *  several writers write into one zip. */
  claim?: (name: string) => string
  /** AQU-2488 (second review, Nov 9): Mix only. A file that holds one voice
   *  (By chapter's files) is that voice's recordings, like a stem: turned
   *  down whole only if it would pass full scale. Absent: guarded as Play
   *  is, always. */
  oneVoiceAsRecorded?: boolean
}

function trackNameOf(ctx: WriteContext): (clip: AsHeardClip) => string {
  const byId = new Map(ctx.tracks.map((tr) => [tr.id, tr.name]))
  return (clip) => (clip.trackId === ORIGINAL_TRACK_ID ? (ctx.originalName ?? "Original") : (byId.get(clip.trackId) ?? clip.trackId))
}

/**
 * AQU-2488 (review, Nov 9): where a clip sounds, by how long it was cut (to
 * its tail trim, or to its recording's own end), not by the length stored for
 * it; up to `until` (the end of the file it is mixed into), when given.
 */
function heardPlace(store: ClipStore, until?: number): (clip: AsHeardClip, index: number) => { startSec: number; endSec: number } {
  return (clip, index) => {
    const samples = store.soundSamples(index)
    const end = samples == null ? clip.endSec : clip.startSec + samples / TARGET_RATE
    if (until == null) return { startSec: clip.startSec, endSec: end }
    // In a file it is mixed into, where it sounds IN THAT FILE: a clip that
    // crosses a chapter's cut (in both parts, whole) starts at 0:00 of the
    // later file and stops at the end of the earlier one.
    return { startSec: Math.min(until, Math.max(0, clip.startSec)), endSec: Math.max(0, Math.min(until, end)) }
  }
}

function rowsFor(
  list: AsHeardList,
  ctx: WriteContext,
  fileOf: (clip: AsHeardClip, index: number) => string,
  store: ClipStore,
  place: (clip: AsHeardClip, index: number) => { startSec: number; endSec: number } = heardPlace(store, list.totalSec),
): ManifestRow[] {
  const trackName = trackNameOf(ctx)
  const referenceOf = new Map(list.lines.map((l) => [l.cellId, l.reference]))
  return list.clips.map((clip, i) => {
    const failed = !clip.withheld && !store.wasRead(i)
    const at = place(clip, i)
    return {
      file: clip.withheld || failed ? "" : fileOf(clip, i),
      line: clip.lineNumber || null,
      reference: referenceOf.get(clip.cellId) ?? null,
      character: clip.original ? "" : clip.character.name,
      track: trackName(clip),
      piece: clip.piece ?? null,
      startSec: at.startSec,
      endSec: at.endSec,
      take: clip.original ? "" : (clip.label ?? clip.audioId),
      approved: clip.approved,
      note: clip.withheld ? NOT_EXPORTED.notApproved : failed ? NOT_EXPORTED.unreadable : "",
      lineId: clip.cellId,
    }
  })
}

/** Progress, by clip: each counted once, however many times its file is
 *  written (a file of one voice that passed full scale is written twice). */
function progressOf(ctx: WriteContext, total: number): (index: number) => void {
  const done = new Set<number>()
  return (index) => {
    if (done.has(index)) return
    done.add(index)
    ctx.onProgress?.(done.size, total)
  }
}

function toMixClips(list: AsHeardList, pick: (index: number) => boolean = () => true): MixClip[] {
  const out: MixClip[] = []
  list.clips.forEach((clip, index) => {
    if (!pick(index)) return
    out.push({ index, at: samplesOf(clip.startSec) })
  })
  return out
}

function summary(list: AsHeardList, store: ClipStore): Pick<AsHeardWritten, "skipped" | "withheld" | "written" | "peakPcmBytes" | "peakStoredBytes" | "peakCutBytes"> {
  const withheld = list.clips.filter((c) => c.withheld).length
  return {
    skipped: store.skipped,
    withheld,
    written: list.clips.length - withheld - store.skipped.length,
    peakPcmBytes: store.peakPcmBytes,
    peakStoredBytes: store.peakStoredBytes,
    peakCutBytes: store.peakCutBytes,
  }
}

// ── Mix ─────────────────────────────────────────────────────────────────────

/** One file, as you hear it. No file when nothing in it could be written. */
export async function writeMix(list: AsHeardList, ctx: WriteContext & { name: string }): Promise<AsHeardWritten> {
  const format = exportFormatOf(ctx.format)
  const store = new ClipStore(list.clips, ctx.io)
  const total = samplesOf(list.totalSec)
  const tick = progressOf(ctx, list.clips.length)
  // AQU-2488 (review, Nov 9): safe to unpack, and unique among the export's
  // files (a split Mix's parts share one claim).
  const name = (ctx.claim ?? uniqueEntryNames())(`${ctx.name}.${audioFileType(format).extension}`)
  let data: Blob | null = null
  const notes = new FileNotes()
  // Nothing to write when every recording is withheld for want of approval.
  if (list.clips.some((c) => !c.withheld)) {
    // AQU-2488 (review, Nov 9): through Play's peak guard, as Play's own mix
    // is, so a loud passage is limited, not clipped.
    // AQU-2488 (second review, Nov 9; Sam, Nov 10): …except a file of one
    // voice, asked for as its recordings (By chapter): that is its
    // recordings, turned down whole only if it would pass full scale.
    const oneVoice = ctx.oneVoiceAsRecorded === true && voicesIn(list, ctx) <= 1
    const clips = toMixClips(list)
    try {
      data = await encodeAudioFile(
        {
          format, level: oneVoice ? "fit" : "guard", signal: ctx.io.signal, codecs: ctx.codecs,
          title: titleOf(name), onSilenced: (n) => notes.silencedIn(name, n), onTurnedDown: (db, at) => notes.turnedDownIn(name, db, at),
        },
        (write, again) => {
          if (again) store.again(clips.map((c) => c.index))
          return mixInto(clips, total, store, write, { onClip: tick, signal: ctx.io.signal })
        },
      )
    } finally {
      store.dispose()
    }
  } else {
    list.clips.forEach((_c, i) => tick(i))
  }
  const done = summary(list, store)
  // …or when none of them could be read.
  const entries = data && done.written > 0 ? [{ name, data }] : []
  const rows = rowsFor(list, ctx, () => (entries.length > 0 ? name : ""), store)
  return { entries, rows: notes.apply(rows), totalSec: list.totalSec, silencedSamples: notes.silencedSamples, turnedDown: notes.turnedDownDb, ...done }
}

// ── Stems ───────────────────────────────────────────────────────────────────

export interface StemOptions {
  /** One stem per track, or per character. */
  by: "track" | "character"
  /** Join each stem's sound with no silence between (a voice sample). The
   *  stems then no longer line up with each other. */
  closeUpSilence?: boolean
  /** Written before and after each stem's name. */
  prefix?: string
  suffix?: string
  /** AQU-2488 (third review, Nov 10): the file's own name, where `prefix`
   *  starts with it: cut only from its middle, and only when a name would
   *  pass the length a disk allows (`fitTitle`, once for the export). */
  title?: string
}

interface Stem {
  key: string
  name: string
  clips: number[]
}

/**
 * Which stem each clip belongs to. Per character, a take on a layer track
 * (music, effects) is nobody's line: it goes to a stem of its own track's
 * name, and so does the original.
 */
function stemsOf(list: AsHeardList, ctx: WriteContext, by: StemOptions["by"]): Stem[] {
  const trackName = trackNameOf(ctx)
  const layers = new Set(ctx.tracks.filter((tr) => tr.layer).map((tr) => tr.id))
  const main = ctx.tracks.find((tr) => isDefaultTrackSlot(tr.slot))?.id ?? DEFAULT_TARGET_TRACK_ID
  const order: Stem[] = []
  const byKey = new Map<string, Stem>()
  list.clips.forEach((clip, i) => {
    const asTrack = by === "track" || clip.original || layers.has(clip.trackId)
    // AQU-2488 (review, Nov 9): NOTHING IS MIXED THAT A STUDIO COULD NOT
    // SEPARATE AGAIN. A take on an added voice track (a second voice on the
    // same lines) used to be summed into the line's character's stem. It is a
    // stem of its own, "<character> (<track>)". (A track cast as a character
    // would go to that character's stem; nothing in the app casts a track
    // yet, so none does.)
    const second = !asTrack && clip.trackId !== main
    const key = asTrack
      ? `track\u0000${clip.trackId}`
      : second ? `character\u0000${clip.character.key}\u0000track\u0000${clip.trackId}` : `character\u0000${clip.character.key}`
    let stem = byKey.get(key)
    if (!stem) {
      stem = { key, name: asTrack ? trackName(clip) : second ? `${clip.character.name} (${trackName(clip)})` : clip.character.name, clips: [] }
      byKey.set(key, stem)
      order.push(stem)
    }
    stem.clips.push(i)
  })
  return order
}

/** The longest stem a "close up the silence" export writes, in seconds. */
export function longestClosedUpStemSec(list: AsHeardList, tracks: readonly AsHeardTrack[], by: StemOptions["by"]): number {
  return stemsOf(list, { tracks } as WriteContext, by).reduce(
    (m, stem) => Math.max(m, stem.clips.reduce((n, i) => n + (list.clips[i].withheld ? 0 : Math.max(0, list.clips[i].endSec - list.clips[i].startSec)), 0)),
    0,
  )
}

/** AQU-2488 (second review, Nov 9): how many voices a file holds — the
 *  stems it would make per character (a second voice, a music track and the
 *  original each count as one), among what it writes. */
function voicesIn(list: AsHeardList, ctx: WriteContext): number {
  return stemsOf(list, ctx, "character").filter((stem) => stem.clips.some((i) => !list.clips[i].withheld)).length
}

export async function writeStems(list: AsHeardList, ctx: WriteContext & StemOptions): Promise<AsHeardWritten> {
  const format = exportFormatOf(ctx.format)
  const store = new ClipStore(list.clips, ctx.io)
  const total = samplesOf(list.totalSec)
  const tick = progressOf(ctx, list.clips.length)
  // The name is claimed before the stem is known to hold anything, so a stem
  // left out leaves a gap in the `_2` numbering rather than renaming others.
  const claim = uniqueEntryNames()
  const entries: AsHeardEntry[] = []
  const fileOfClip = new Map<number, string>()
  const placeOfClip = new Map<number, { startSec: number; endSec: number }>()
  const notes = new FileNotes()
  const stems = stemsOf(list, ctx, ctx.by)
  const stemName = (stem: Stem) => `${ctx.prefix ?? ""}${characterFilePart(stem.name)}${ctx.suffix ?? ""}`
  const fit = fitTitle(ctx.title, stems.map(stemName))
  try {
    for (const stem of stems) {
      throwIfAborted(ctx.io.signal)
      const name = claim(`${fit(stemName(stem))}.${audioFileType(format).extension}`)
      const mine = new Set(stem.clips)
      // A stem whose every recording is withheld for want of approval is not
      // written at all (it would be a file of silence).
      if (stem.clips.every((i) => list.clips[i].withheld)) {
        stem.clips.forEach(tick)
        continue
      }
      // AQU-2488 (second review, Nov 9; Sam, Nov 10): a stem is a voice's
      // recordings, handed to a studio to mix, untouched. If its own sound
      // would pass full scale (two of its takes over each other, a raised
      // take), the whole stem is turned down by one amount, and every row of
      // it says by how much.
      const data = await encodeAudioFile({
        format, level: "fit", onTurnedDown: (db, at) => notes.turnedDownIn(name, db, at), signal: ctx.io.signal, codecs: ctx.codecs,
        title: titleOf(name), onSilenced: (n) => notes.silencedIn(name, n),
      }, async (write, again) => {
        if (again) store.again(stem.clips)
        if (!ctx.closeUpSilence) return mixInto(toMixClips(list, (i) => mine.has(i)), total, store, write, { onClip: tick, signal: ctx.io.signal })
        // Each clip after the one before it, in the order they are heard.
        let at = 0
        let damaged = 0
        for (const [k, i] of stem.clips.entries()) {
          const ready = await store.get(i, upcomingOf(stem.clips, k + 1))
          if (ready) {
            // All of it, as far as it was cut (AQU-2488, review, Nov 9).
            const have = ready.samples
            damaged += await streamClip(ready, write, ctx.io.signal)
            // Where it sits in this file, for the list.
            placeOfClip.set(i, { startSec: at / TARGET_RATE, endSec: (at + have) / TARGET_RATE })
            at += have
          }
          store.drop(i)
          tick(i)
        }
        return damaged
      })
      // A stem none of whose recordings could be read is left out: nothing of
      // it is in the export.
      if (!stem.clips.some((i) => store.wasRead(i))) continue
      for (const i of stem.clips) fileOfClip.set(i, name)
      entries.push({ name, data })
    }
  } finally {
    store.dispose()
  }
  const rows = rowsFor(
    list, ctx,
    (_clip, i) => fileOfClip.get(i) ?? "",
    store,
    ctx.closeUpSilence ? (_clip, i) => placeOfClip.get(i) ?? { startSec: 0, endSec: 0 } : heardPlace(store, list.totalSec),
  )
  return { entries, rows: notes.apply(rows), totalSec: list.totalSec, silencedSamples: notes.silencedSamples, turnedDown: notes.turnedDownDb, ...summary(list, store) }
}

// ── Clips ───────────────────────────────────────────────────────────────────

export interface ClipOptions {
  /** "original" copies a recording as it was saved WHEN that is what plays —
   *  whole, at its recorded level. Anything trimmed, cut or with its own
   *  volume or fades is written in the export's format either way: an export
   *  contains what you hear. "encoded" writes every clip in that format. */
  as: "original" | "encoded"
  /** Written before each file's name (the file and the language). */
  prefix?: string
  /** AQU-2488 (third review, Nov 10): the file's own name, where `prefix`
   *  starts with it: cut only from its middle, and only when a name would
   *  pass the length a disk allows (`fitTitle`, once for the export). */
  title?: string
}

/** `…L0047p2_JHN_6_5_JESUS`: the line's number among every line of the file
 *  (hidden or not), its piece, its own reference, its character. */
export function clipFileStem(clip: AsHeardClip, reference: string | null, prefix = ""): string {
  const line = String(clip.lineNumber).padStart(4, "0")
  const piece = clip.piece != null ? `p${clip.piece}` : ""
  const ref = reference ? `_${fileNamePart(reference, "")}`.replace(/_$/, "") : ""
  const who = clip.original ? "ORIGINAL" : characterFilePart(clip.character.name)
  return `${prefix}L${line}${piece}${ref}_${who}`
}

export async function writeClips(list: AsHeardList, ctx: WriteContext & ClipOptions): Promise<AsHeardWritten> {
  const format = exportFormatOf(ctx.format)
  const store = new ClipStore(list.clips, ctx.io)
  const tick = progressOf(ctx, list.clips.length)
  const claim = uniqueEntryNames()
  const entries: AsHeardEntry[] = []
  const fileOfClip = new Map<number, string>()
  const referenceOf = new Map(list.lines.map((l) => [l.cellId, l.reference]))
  // ONE FOLDER PER TRACK (Sam, 2026-08-26), and only when more than one track
  // has something in the export.
  const contributing = [...new Set(list.clips.filter((c) => !c.withheld).map((c) => c.trackId))]
  const folders = new Map<string, string>()
  const trackName = trackNameOf(ctx)
  const files: ClipFileRecord[] = []
  const trackNameById = (trackId: string) => trackName(list.clips.find((c) => c.trackId === trackId)!)
  if (contributing.length > 1) {
    const claimFolder = uniqueEntryNames()
    for (const trackId of contributing) folders.set(trackId, claimFolder(fileNamePart(trackNameById(trackId), "track")))
  }

  const stemOf = (clip: AsHeardClip) => clipFileStem(clip, referenceOf.get(clip.cellId) ?? null, ctx.prefix)
  const fit = fitTitle(ctx.title, list.clips.filter((c) => !c.withheld).map(stemOf))
  const clipOrder = list.clips.map((_c, i) => i)
  const turnedDownClip = new Map<number, { db: number; at: number }>()
  const silencedClip = new Map<number, number>()
  const notes = new FileNotes()
  try {
    for (const [i, clip] of list.clips.entries()) {
      throwIfAborted(ctx.io.signal)
      if (clip.withheld) {
        tick(i)
        continue
      }
      const stem = fit(stemOf(clip))
      const folder = folders.get(clip.trackId)
      // Where its stamp places it: where it plays, on the export's clock moved
      // to the file's.
      const stamp: BroadcastStamp = {
        // A hyphen, not a dash: the field is Latin-1.
        description: `${clip.original ? "ORIGINAL" : clip.character.name} - line ${clip.lineNumber}`,
        originator: "Aquilla",
        originatorRef: clip.cellId,
        timelineStartSeconds: Math.max(0, clip.startSec + list.originSec),
      }
      let data: Blob | null = null
      let ext: string = audioFileType(format).extension
      /** What the file is, for `files`: its rate and channels, how long, and
       *  whether it carries a stamp. */
      let shape: { sampleRate: number | null; channels: number | null; lengthSec: number; copied: boolean; stamped: boolean } | null = null
      const whole = clip.window.start <= 0 && clip.openEnd
      store.fetchAhead(upcomingOf(clipOrder, i))
      // Copied as stored only when that can be what plays: the whole
      // recording, or a WAV (which is cut by byte range). A piece whose
      // recording was already decoded for the piece before it is not fetched
      // a second time.
      const copyable = whole || store.storedExt(i) === "wav"
      // AQU-2488 (second review, Nov 9): …and never for a piece whose recording
      // has already failed (its one fetch did): it is listed as unreadable, as
      // the pieces before it were, and nothing of it is in the zip.
      if (ctx.as === "original" && !hasClipLevel(clip) && copyable && !store.isReady(i) && store.wasRead(i)) {
        let stored: { bytes: Uint8Array; ext: string } | null = null
        try {
          stored = await store.storedBytes(i)
        } catch (err) {
          throwIfAborted(ctx.io.signal)
          store.skipped.push({ cellId: clip.cellId, audioId: clip.audioId, reason: `audio failed: ${err instanceof Error ? err.message : String(err)}` })
        }
        if (stored && stored.bytes.length > 0) {
          // A PCM WAV is cut to what plays by byte range, in its own format.
          const cut = whole
            ? stored.bytes
            : trimWav(stored.bytes, { trimStartMs: clip.window.start * 1000, trimEndMs: clip.openEnd ? null : clip.window.end * 1000 })
          if (whole || cut !== stored.bytes) {
            // The stamp counts THIS file's samples, so it is written at the
            // file's own rate (a stored WAV is not always 48 kHz).
            const wav = readWavFormat(cut)
            const rate = wav?.sampleRate ?? TARGET_RATE
            const bext: BextInfo = { ...stamp, timeReferenceSamples: stamp.timelineStartSeconds * rate }
            data = new Blob([withBwfTimestamp(cut, bext) as BlobPart], { type: audioMimeForExt(stored.ext) })
            ext = stored.ext
            shape = {
              sampleRate: wav?.sampleRate ?? null, channels: wav?.channels ?? null, lengthSec: clip.endSec - clip.startSec, copied: true,
              stamped: wav != null,
            }
          }
        }
      }
      if (!data && store.wasRead(i)) {
        // Decoded, cut to what plays, at its volume and fades, and written in
        // the export's format: the time stamp for a WAV, none for an M4A.
        const ready = await store.get(i)
        if (ready) {
          // AQU-2488 (Sam, Nov 10): a take of one voice, as it plays: turned
          // down whole only if it would pass full scale (a raised take); its
          // row says by how much.
          data = await encodeAudioFile(
            {
              format, stamp, level: "fit", signal: ctx.io.signal, codecs: ctx.codecs,
            // Its loudest moment on the list's clock, where the take plays.
            onTurnedDown: (db, at) => turnedDownClip.set(i, { db, at: clip.startSec + at }),
              title: stem, onSilenced: (n) => silencedClip.set(i, n),
            },
            (write) => streamClip(ready, write, ctx.io.signal),
          )
          shape = {
            sampleRate: format.sampleRate, channels: format.channels, lengthSec: ready.samples / TARGET_RATE, copied: false,
            stamped: format.container === "wav",
          }
        }
      }
      store.drop(i)
      if (data) {
        const name = claim(`${folder ? `${folder}/` : ""}${stem}.${ext}`)
        fileOfClip.set(i, name)
        const down = turnedDownClip.get(i)
        if (down) notes.turnedDownIn(name, down.db, down.at)
        const silenced = silencedClip.get(i)
        if (silenced != null) notes.silencedIn(name, silenced)
        entries.push({ name, data })
        files.push({
          path: name,
          trackId: clip.trackId,
          trackName: trackName(clip),
          startSec: clip.startSec,
          timelineStartSec: clip.startSec + list.originSec,
          stampSec: shape?.stamped ? stamp.timelineStartSeconds : null,
          lengthSec: shape?.lengthSec ?? clip.endSec - clip.startSec,
          sampleRate: shape?.sampleRate ?? null,
          channels: shape?.channels ?? null,
          lineNumber: clip.lineNumber,
          lineId: clip.cellId,
          reference: referenceOf.get(clip.cellId) ?? null,
          piece: clip.piece ?? null,
          character: clip.original ? "ORIGINAL" : clip.character.name,
          take: clip.original ? "" : (clip.label ?? clip.audioId),
          copied: shape?.copied ?? false,
        })
      } else if (store.wasRead(i)) {
        store.skipped.push({ cellId: clip.cellId, audioId: clip.audioId, reason: "empty audio clip" })
      }
      tick(i)
    }
  } finally {
    store.dispose()
  }
  // A clip's file is the whole of what was cut: never stopped by the end of the list.
  const rows = rowsFor(list, ctx, (_clip, i) => fileOfClip.get(i) ?? "", store, heardPlace(store))
  return {
    entries, rows: notes.apply(rows), files, foldered: folders.size > 0, totalSec: list.totalSec, silencedSamples: notes.silencedSamples, turnedDown: notes.turnedDownDb, ...summary(list, store),
  }
}

