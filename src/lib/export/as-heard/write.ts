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
import { parseFrontierAudioUrl } from "@/lib/audio/upload"
import { readWavFormat, trimWav, wavPassesFullScale, withBwfTimestamp, type BextInfo } from "@/lib/export/audio-bwf"
import type { BroadcastStamp } from "@/lib/export/audio-format"
import type { AudioCodecs } from "@/lib/export/audio-format/m4a-writer"
import { hasClipLevel } from "@/lib/export/clip-level"
import { stripInternalIds } from "@/lib/export/internal-id-names"
import { neutralizeFormulaLeader } from "@/lib/export/exporters/csv-safety"
import { AUDIO_NOT_EXPORTED_HEADER, AUDIO_SHARED_LINES_HEADER, audioManifestHeader } from "@/lib/export/exporters/csv-headers"
import { cutMiddle, safeNamePart, utf8Bytes } from "@/lib/export/safe-names"
import { DEFAULT_TARGET_TRACK_ID, isDefaultTrackSlot } from "@/lib/timeline/track-slots"
// AQU-2488 / AQU-2489 (Nov 9): what each file is called, typed and titled,
// from the format module's own description of its format.
import { audioFileType } from "@/lib/export/audio-format"
import { encodeAudioFile, exportFormatOf, type ExportFormat } from "./encode"
import { NO_CHARACTER, ORIGINAL_TRACK_ID, type AsHeardClip, type AsHeardLine, type AsHeardList, type AsHeardTrack } from "./list"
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
 * name is in every entry.
 *
 * AQU-2488 (fifth review, Nov 10): CUT BY THE TITLE ALONE. A title longer
 * than `TITLE_BYTES` is cut from its middle (its start and its end survive),
 * and a short code made from the whole title follows the cut (`~3fa2c1`), so
 * two long titles that differ anywhere, even in the part cut out, stay apart.
 * The cut used to depend on the longest name in the export, so adding a line
 * cast as "BARTHOLOMEW SON OF TALMAI THE ELDER", or approving a take, renamed
 * every file, and an export unpacked over the one before it left both sets.
 */
export function fileTitlePart(name: string, fallback = "unnamed"): string {
  const title = safeNamePart(stripInternalIds(name), { fallback })
  if (utf8Bytes(title) <= TITLE_BYTES) return title
  const code = `~${shortCode(title)}`
  return cutMiddle(title, TITLE_BYTES - utf8Bytes(code)) + code
}

/**
 * The most UTF-8 bytes the file's own name takes in an entry's name: one
 * fixed budget. It leaves 80 of a name part's 200 (`MAX_ENTRY_PART_BYTES`)
 * for what follows it: `_hi_L0047p2_JHN_6_5_यीशु.wav` is 34, and a session
 * file's `_hi_session_23.976fps.xml` 25. A longer rest (a 60-byte reference
 * and a 60-byte character) is cut from its end by the zip's last safety
 * (`safeEntryPath`), as any name too long always was.
 */
export const TITLE_BYTES = 120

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
  // AQU-2593: a cell that starts with a formula character (a typed track or
  // character name, a file name that takes the typed language) gets the
  // shared spreadsheet guard, the one rule every CSV the app writes follows;
  // numbers pass as they are.
  const text = typeof value === "string" ? neutralizeFormulaLeader(value) : String(value)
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
  /** AQU-2488 (fifth review, Nov 10): the line's own times in its source
   *  (its subtitle's in and out), when it has them: a second clock, the one
   *  that ties a take back to its cue. */
  sourceStartSec?: number | null
  sourceEndSec?: number | null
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
  /** AQU-2488 (sixth review, Nov 11): fetched, but this browser could not
   *  decode it, so it could not be converted (the WAV box ticked). Unticked,
   *  it is copied as it was saved (`COPIED_UNREAD_NOTE`). AQU-2502: session
   *  files hold the WAV box ticked, so their box is named first. */
  undecodable: "this browser could not read the recording; untick Convert to WAV (and Add session files, which needs it) to get it as it was saved, or try another browser",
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

/** AQU-2488 (sixth review, Nov 11): the note on the row of a recording this
 *  browser could not decode, copied into the zip as it was saved (the WAV box
 *  off) so it is never lost. Nothing measured it: its `end` is empty, and so
 *  is its `start` unless the file begins where the take plays. */
export const COPIED_UNREAD_NOTE = "this browser could not read it: copied as saved, not measured"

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

/** Sam, Dec 5 (question 245): the note on the row of a take with a volume
 *  line whose loud moments were squashed as Play squashes them. Nothing to
 *  add back: the rest of it is at its own level. (Its file is turned down as
 *  well only if other sound in it would still pass full scale, and then
 *  every row of it says so too: `turnedDownNote`.) */
export const SQUASHED_NOTE = "its loudest moments were softened as Play softens them"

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
 * AQU-2488 (Sam, Nov 10): ONE LIST. `start` and `end` are where the take
 * plays, on the export's clock (the file it is in starts at 0:00), as a
 * timecode and again in seconds. AQU-2488 (fifth review, Nov 10): after them,
 * in every export, the line's own times in its source (`source_start` …, its
 * subtitle's in and out, empty for a line with none): without them nothing in
 * the zip ties a take back to its cue in a file that follows its recordings.
 *
 *   file, [track — when the files are in a folder per track,] line,
 *   character, start, end, start_seconds, end_seconds, source_start,
 *   source_end, source_start_seconds, source_end_seconds, cell_id,
 *   reference, piece, take, approved, note, [also_lines — Clips only]
 *
 * No byte-order mark. Every row names a file; a recorded line that has none
 * is in not-exported.csv instead. AQU-2488 (sixth review, Nov 11): a
 * recording this browser could not decode, copied as it was saved, has no
 * `end` (`COPIED_UNREAD_NOTE`).
 */
export function manifestCsv(rows: readonly ManifestRow[], layout: ManifestLayout = {}): string {
  const inFiles = rows.filter((r) => r.file !== "")
  const trackColumn = layout.trackColumn ?? new Set(inFiles.map((r) => r.track)).size > 1
  // AQU-2593 / q124: the header the import recognises as ours (csv-headers).
  const header = audioManifestHeader({ trackColumn, alsoLines: layout.alsoLines }).join(",")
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
      csvCell(timecode(r.sourceStartSec ?? null)),
      csvCell(timecode(r.sourceEndSec ?? null)),
      csvCell(seconds(r.sourceStartSec)),
      csvCell(seconds(r.sourceEndSec)),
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
  const header = AUDIO_SHARED_LINES_HEADER.join(",")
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
  const header = AUDIO_NOT_EXPORTED_HEADER.join(",")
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
  /** AQU-2488 (second review, Nov 9): it carries a broadcast-wave stamp,
   *  which places it at `timelineStartSec` (0:00 when that is before the
   *  film's start); false for an M4A, or a recording copied as a compressed
   *  file. AQU-2502: a session states the file's timecode from that same
   *  place, so the two never part. */
  stamped: boolean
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
  /** AQU-2502 (review finding 2, Nov 9): every line whose sound is in this
   *  file, its own first (more than one when lines were voiced together on
   *  one recording), as the session files name them. */
  lines: ClipFileLine[]
}

/** A line whose sound is in a Clips file: the number its file is named by,
 *  who speaks it as typed, its own reference, and the piece of a cut take. */
export interface ClipFileLine {
  lineNumber: number
  character: string
  reference: string | null
  piece: number | null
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
  /** AQU-2488 (sixth review, Nov 11): Clips with the WAV box off: recordings
   *  this browser could not decode, copied into the zip as they were saved
   *  (each piece of one listed). Not among `skipped`. */
  copiedUnread: SkippedClip[]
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
  /** Clips only: every audio file written, as plain data (`ClipFileRecord`).
   *  AQU-2488 (sixth review, Nov 11): all but a recording copied unmeasured
   *  (`copiedUnread`), whose length nothing here knows. */
  files?: ClipFileRecord[]
  /** Clips only: the files are in a folder per track. */
  foldered?: boolean
  /** Clips with `onEntry` (AQU-2838): files handed out as they were written,
   *  and so not in `entries`. */
  streamed?: number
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
  /** AQU-2488 (sixth review, Nov 11): why a clip whose recording this
   *  browser could not decode is in no file. */
  undecodableNote: string = NOT_EXPORTED.unreadable,
): ManifestRow[] {
  const trackName = trackNameOf(ctx)
  const referenceOf = new Map(list.lines.map((l) => [l.cellId, l.reference]))
  return list.clips.map((clip, i) => {
    const failed = !clip.withheld && !store.wasRead(i)
    const at = place(clip, i)
    const unread = failed && store.couldNotDecode(i) ? undecodableNote : NOT_EXPORTED.unreadable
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
      note: clip.withheld ? NOT_EXPORTED.notApproved : failed ? unread : store.squashed(i) ? SQUASHED_NOTE : "",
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

function summary(list: AsHeardList, store: ClipStore): Pick<AsHeardWritten, "skipped" | "copiedUnread" | "withheld" | "written" | "peakPcmBytes" | "peakStoredBytes" | "peakCutBytes"> {
  const withheld = list.clips.filter((c) => c.withheld).length
  return {
    skipped: store.skipped,
    copiedUnread: store.copiedUnread,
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
  // AQU-2488 (second review, Nov 9; Sam, Nov 10): a file of one voice, asked
  // for as its recordings (By chapter), is its recordings, turned down whole
  // only if it would pass full scale; anything else goes through Play's guard.
  const oneVoice = ctx.oneVoiceAsRecorded === true && voicesIn(list, ctx) <= 1
  // Sam, Dec 5 (question 245): in a file of one voice, a take with a volume
  // line is squashed as Play squashes it (./render, `ClipStore`).
  const store = new ClipStore(list.clips, ctx.io, { guardLines: oneVoice })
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
    // voice (`oneVoice`, above).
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
  // Sam, Dec 5 (question 245): a take with a volume line is squashed as Play
  // squashes it (./render, `ClipStore`); the rest of the stem is untouched.
  const store = new ClipStore(list.clips, ctx.io, { guardLines: true })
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
  try {
    for (const stem of stems) {
      throwIfAborted(ctx.io.signal)
      const name = claim(`${stemName(stem)}.${audioFileType(format).extension}`)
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
   *  whole, at its recorded level, and (AQU-2488, fifth review, Nov 10) not
   *  passing full scale or damaged. Anything else is written in the export's
   *  format either way: an export contains what you hear. "encoded" writes
   *  every clip in that format. Either way every take is decoded and
   *  measured, so the list is the same. AQU-2488 (sixth review, Nov 11):
   *  except a recording this browser cannot decode, which "original" copies
   *  as it was saved (`COPIED_UNREAD_NOTE`), and "encoded" cannot write
   *  (`NOT_EXPORTED.undecodable`). */
  as: "original" | "encoded"
  /** Written before each file's name (the file and the language). */
  prefix?: string
  /** AQU-2502 (review finding 5, Nov 9): every file's name its own across
   *  the whole zip, not only within its track's folder, for a studio
   *  program that relinks by name (session files). With more than one track,
   *  a take on any track but the main one carries its track in its name, as
   *  a By character stem does ("PETER (Voices 2)" → `…_PETER_Voices_2`).
   *  Absent: names as they always were. */
  uniqueAcrossTracks?: boolean
  /** AQU-2560: a scripture file's takes are named by verse (`ScriptureNaming`). */
  scripture?: ScriptureNaming
  /**
   * AQU-2838 (slow machines): each file, handed out the moment it is written
   * (into a zip being written as it goes) and then let go: never kept in
   * `entries`, so the export never holds every file at once. A failure here
   * stops the export; it is never counted as a recording that could not be
   * read.
   */
  onEntry?: (entry: AsHeardEntry) => Promise<void>
  /**
   * AQU-2838: the tracks that get a folder, when this is one part of an
   * export split in parts: worked out from the whole export, so every part
   * has the same folders (and manifest.csv the same columns). Absent: from
   * this list's own files.
   */
  folderTrackIds?: readonly string[]
}

/**
 * AQU-2560: how Audio by line names a book of scripture's takes:
 * `<Project>_<lang>_<BOOK>_<ccc>_<vvv>`, with `_heading` or `_added` on a line
 * with no verse of its own (`scriptureSegment`). Handed over only for a
 * scripture file that is not a dubbing file.
 */
export interface ScriptureNaming {
  /** Written before each name: the project and the language. */
  prefix: string
  /** Each line's place in the book, by cell id: its name (`LUK_001_054`) and
   *  how a person says it (`LUK 1:54`), which its stamp describes it by. */
  lines: ReadonlyMap<string, { segment: string; label: string }>
}

/** `…L0047p2_JHN_6_5_JESUS`: the line's number among every line of the file
 *  (hidden or not), its piece, its own reference, its character — and, when
 *  given, the track it is on (`…_JESUS_Voices_2`). AQU-2560: a line of a
 *  scripture file named by verse, `Bible_swh_JHN_006_005_p2`, and its track
 *  after it as on any other name (`…_005_p2_Voices_2`). */
export function clipFileStem(
  clip: Pick<AsHeardClip, "cellId" | "lineNumber" | "piece" | "original" | "character">,
  reference: string | null,
  rawPrefix = "",
  naming: { track?: string; scripture?: ScriptureNaming } = {},
): string {
  const { track, scripture } = naming
  const verse = scripture?.lines.get(clip.cellId)
  if (verse) {
    const onTrack = track ? `_${fileNamePart(track, "track")}` : ""
    return `${withoutPathParts(scripture!.prefix)}${verse.segment}${clip.piece != null ? `_p${clip.piece}` : ""}${onTrack}`
  }
  const prefix = withoutPathParts(rawPrefix)
  const line = String(clip.lineNumber).padStart(4, "0")
  const piece = clip.piece != null ? `p${clip.piece}` : ""
  const ref = reference ? `_${fileNamePart(reference, "")}`.replace(/_$/, "") : ""
  const who = clip.original ? "ORIGINAL" : characterFilePart(track ? `${clip.character.name} (${track})` : clip.character.name)
  return `${prefix}L${line}${piece}${ref}_${who}`
}

/**
 * AQU-2595: THE PARTS BEFORE A FILE'S OWN NAME — the file and the language,
 * or a scripture file's project and language — come from what a person typed.
 * A slash or a backslash in them would put the file in another folder of the
 * zip, and a ".." would step out of it when unpacked; each becomes "_". Every
 * other letter stays, in any script, so nothing else is renamed. (AQU-2595,
 * review, Nov 19: the exporters clean the language with it where they build
 * every name's prefix, stems and session files included.)
 */
export function withoutPathParts(prefix: string): string {
  return prefix.replace(/[\\/]/g, "_").replace(/\.{2,}/g, "_")
}

/**
 * AQU-2488 (sixth review, Nov 11): A TAKE NOBODY HAD MEASURED whose recording
 * this browser could not decode (./run, `measureTakes`). The list cannot place
 * what nobody measured, so it is in no list; with the WAV box off the Clips
 * writer copies it as it was saved all the same, as the take on its line.
 */
export interface UnreadTake {
  cellId: string
  audioId: string
  /** Why it could not be read, in the decoder's words. */
  reason: string
  fileId: string
  url: string
  trackId: string
  /** Its line, as the list has it. */
  line: Pick<AsHeardLine, "lineNumber" | "reference" | "character">
  label: string | null
  approved: boolean
}

export async function writeClips(
  list: AsHeardList,
  ctx: WriteContext & ClipOptions & { unreadToCopy?: readonly UnreadTake[] },
): Promise<AsHeardWritten> {
  const format = exportFormatOf(ctx.format)
  // Sam, Dec 5 (question 245): a take with a volume line is squashed as Play
  // squashes it (./render, `ClipStore`).
  const store = new ClipStore(list.clips, ctx.io, { keepStoredBytes: ctx.as === "original", guardLines: true })
  const tick = progressOf(ctx, list.clips.length)
  const claim = uniqueEntryNames()
  const entries: AsHeardEntry[] = []
  let streamed = 0
  const emit = async (entry: AsHeardEntry): Promise<void> => {
    if (!ctx.onEntry) {
      entries.push(entry)
      return
    }
    await ctx.onEntry(entry)
    streamed += 1
  }
  const fileOfClip = new Map<number, string>()
  const referenceOf = new Map(list.lines.map((l) => [l.cellId, l.reference]))
  // AQU-2488 (sixth review, Nov 11): takes nobody had measured that this
  // browser cannot decode, copied as saved (the WAV box off).
  const unreadToCopy = ctx.as === "original" ? (ctx.unreadToCopy ?? []) : []
  const lineOf = new Map(list.lines.map((l) => [l.cellId, l]))
  // ONE FOLDER PER TRACK (Sam, 2026-08-26), and only when more than one track
  // has something in the export.
  const contributing = ctx.folderTrackIds
    ? [...ctx.folderTrackIds]
    : [...new Set([...list.clips.filter((c) => !c.withheld).map((c) => c.trackId), ...unreadToCopy.map((t) => t.trackId)])]
  const folders = new Map<string, string>()
  const trackName = trackNameOf(ctx)
  const files: ClipFileRecord[] = []
  const trackNameById = (trackId: string) => {
    const clip = list.clips.find((c) => c.trackId === trackId)
    return clip ? trackName(clip) : (ctx.tracks.find((tr) => tr.id === trackId)?.name ?? trackId)
  }
  if (contributing.length > 1) {
    const claimFolder = uniqueEntryNames()
    for (const trackId of contributing) folders.set(trackId, claimFolder(fileNamePart(trackNameById(trackId), "track")))
  }

  // AQU-2502 (review finding 5, Nov 9): names unique across the whole zip.
  const acrossTracks = ctx.uniqueAcrossTracks === true && folders.size > 1
  const mainTrack = ctx.tracks.find((tr) => isDefaultTrackSlot(tr.slot))?.id ?? DEFAULT_TARGET_TRACK_ID
  const claimFileName = uniqueEntryNames()

  // AQU-2502 (review finding 5): with session files, a take on any track but
  // the main one carries its track, so no two names in the zip are alike.
  const trackPart = (clip: AsHeardClip) => (acrossTracks && !clip.original && clip.trackId !== mainTrack ? trackName(clip) : undefined)
  const stemOf = (clip: AsHeardClip) =>
    clipFileStem(clip, referenceOf.get(clip.cellId) ?? null, ctx.prefix, { track: trackPart(clip), scripture: ctx.scripture })
  const clipOrder = list.clips.map((_c, i) => i)
  const turnedDownClip = new Map<number, { db: number; at: number }>()
  const silencedClip = new Map<number, number>()
  const notes = new FileNotes()
  /** AQU-2488 (sixth review, Nov 11): the file each recording this browser
   *  could not decode was copied into, once for all its clips. */
  const copiedRecording = new Map<string, string>()
  /** …and the clips of it: where its file begins, when that is where the
   *  clip plays. */
  const copiedClip = new Map<number, { startSec: number | null }>()
  try {
    for (const [i, clip] of list.clips.entries()) {
      throwIfAborted(ctx.io.signal)
      if (clip.withheld) {
        tick(i)
        continue
      }
      const stem = stemOf(clip)
      const folder = folders.get(clip.trackId)
      // Where its stamp places it: where it plays, on the export's clock moved
      // to the file's.
      const stamp: BroadcastStamp = {
        // A hyphen, not a dash: the field is Latin-1.
        // AQU-2560: a scripture line by its reference, as it is named.
        description: `${ctx.scripture?.lines.get(clip.cellId)?.label ?? (clip.original ? "ORIGINAL" : clip.character.name)} - line ${clip.lineNumber}`,
        originator: "Aquilla",
        originatorRef: clip.cellId,
        timelineStartSeconds: Math.max(0, clip.startSec + list.originSec),
      }
      let data: Blob | null = null
      let ext: string = audioFileType(format).extension
      /** What the file is, for `files`: its rate and channels, and whether it
       *  is the recording as saved, and carries a stamp. */
      let shape: { sampleRate: number | null; channels: number | null; copied: boolean; stamped: boolean } | null = null
      store.fetchAhead(upcomingOf(clipOrder, i))
      // AQU-2488 (fifth review, Nov 10): EVERY TAKE IS MEASURED THE SAME WAY,
      // the WAV box ticked or not: decoded and cut to what plays. So its end
      // in the list is its decoded length (what Play plays, not the length
      // stored for it), and its notes are the same. Only the bytes differ.
      // (AQU-2488, sixth review, Nov 11: and one this browser cannot decode
      // is copied as saved with the box off, below, and left out with it on.)
      const ready = await store.get(i)
      if (ready) {
        // Copied as it was saved only when that is the file it would be in
        // another format: the whole recording, or a WAV (cut by byte range),
        // at its recorded level, nothing over full scale in its own file and
        // nothing damaged. Anything else is written in the export's format
        // either way.
        const whole = clip.window.start <= 0 && clip.openEnd
        const mayCopy = ctx.as === "original" && !hasClipLevel(clip) && (whole || store.storedExt(i) === "wav") && ready.damage.length === 0
        // Kept by the store since it was decoded (`keepStoredBytes`).
        const stored = mayCopy ? await store.storedBytes(i) : null
        if (stored && stored.bytes.length > 0) {
          // A PCM WAV is cut to what plays by byte range, in its own format.
          const cut = whole
            ? stored.bytes
            : trimWav(stored.bytes, { trimStartMs: clip.window.start * 1000, trimEndMs: clip.openEnd ? null : clip.window.end * 1000 })
          // AQU-2488 (sixth review, Nov 11): over full scale IN ITS OWN
          // SAMPLES. The decoded sound is resampled to 48 kHz, so a WAV at
          // another rate that peaks at full scale decodes a little over it,
          // and was written again, turned down, though its file never passes
          // full scale. A WAV is judged by what it holds (a whole-number one
          // never passes); anything else by its decoded sound.
          const overFullScale = wavPassesFullScale(cut) ?? ready.peak > 1
          if ((whole || cut !== stored.bytes) && !overFullScale) {
            // The stamp counts THIS file's samples, so it is written at the
            // file's own rate (a stored WAV is not always 48 kHz).
            const wav = readWavFormat(cut)
            const rate = wav?.sampleRate ?? TARGET_RATE
            const bext: BextInfo = { ...stamp, timeReferenceSamples: stamp.timelineStartSeconds * rate }
            data = new Blob([withBwfTimestamp(cut, bext) as BlobPart], { type: audioMimeForExt(stored.ext) })
            ext = stored.ext
            shape = { sampleRate: wav?.sampleRate ?? null, channels: wav?.channels ?? null, copied: true, stamped: wav != null }
          }
        }
        if (!data) {
          // Written in the export's format, as it plays: the time stamp for a
          // WAV, none for an M4A. AQU-2488 (Sam, Nov 10): a take of one voice,
          // turned down whole only if it would pass full scale (a raised take);
          // its row says by how much.
          data = await encodeAudioFile(
            {
              format, stamp, level: "fit", signal: ctx.io.signal, codecs: ctx.codecs, title: stem,
              // Its loudest moment on the list's clock, where the take plays.
              onTurnedDown: (db, at) => turnedDownClip.set(i, { db, at: clip.startSec + at }),
              onSilenced: (n) => silencedClip.set(i, n),
            },
            (write) => streamClip(ready, write, ctx.io.signal),
          )
          shape = { sampleRate: format.sampleRate, channels: format.channels, copied: false, stamped: format.container === "wav" }
        }
      } else if (ctx.as === "original" && store.couldNotDecode(i)) {
        // AQU-2488 (sixth review, Nov 11): A RECORDING THIS BROWSER CANNOT
        // DECODE IS NEVER LOST. "Never lose someone's audio" beats "the box
        // changes only the bytes" here: there is no other way to get a take's
        // file out of the app. With the box off its stored bytes go into the
        // zip exactly as they were saved (no stamp, no cut: nothing here can
        // read them), once for every clip of it, under the name the take
        // would have had (a cut take's without its piece: the file is the
        // whole recording). Its rows say so, with no end: nothing measured it.
        const key = store.recordingKey(i)
        let name = key != null ? copiedRecording.get(key) : undefined
        const first = name == null
        if (name == null) {
          const stored = await store.storedBytes(i)?.catch(() => null)
          if (stored && stored.bytes.length > 0) {
            name = claim(`${folder ? `${folder}/` : ""}${clipFileStem({ ...clip, piece: undefined }, referenceOf.get(clip.cellId) ?? null, ctx.prefix, { scripture: ctx.scripture })}.${stored.ext}`)
            await emit({ name, data: new Blob([stored.bytes as BlobPart], { type: audioMimeForExt(stored.ext) }) })
            if (key != null) copiedRecording.set(key, name)
          }
        }
        if (name != null) {
          fileOfClip.set(i, name)
          store.copiedAsSaved(i)
          // Its start, when the file begins where it plays.
          copiedClip.set(i, { startSec: first && clip.window.start <= 0 ? clip.startSec : null })
        }
      }
      store.drop(i)
      if (data) {
        const fileName = acrossTracks ? claimFileName(`${stem}.${ext}`) : `${stem}.${ext}`
        const name = claim(`${folder ? `${folder}/` : ""}${fileName}`)
        fileOfClip.set(i, name)
        const down = turnedDownClip.get(i)
        if (down) notes.turnedDownIn(name, down.db, down.at)
        const silenced = silencedClip.get(i)
        if (silenced != null) notes.silencedIn(name, silenced)
        await emit({ name, data })
        files.push({
          path: name,
          trackId: clip.trackId,
          trackName: trackName(clip),
          startSec: clip.startSec,
          timelineStartSec: clip.startSec + list.originSec,
          stamped: shape?.stamped === true,
          lengthSec: (store.soundSamples(i) ?? 0) / TARGET_RATE,
          sampleRate: shape?.sampleRate ?? null,
          channels: shape?.channels ?? null,
          lineNumber: clip.lineNumber,
          lineId: clip.cellId,
          reference: referenceOf.get(clip.cellId) ?? null,
          piece: clip.piece ?? null,
          character: clip.original ? "ORIGINAL" : clip.character.name,
          take: clip.original ? "" : (clip.label ?? clip.audioId),
          copied: shape?.copied ?? false,
          // AQU-2502: its own line, then the others voiced together on its
          // recording, as a session names them: by the number the list and the
          // file's name give it, the character as the list calls it (as typed),
          // and the reference.
          lines: [
            {
              lineNumber: clip.lineNumber,
              character: clip.original ? "ORIGINAL" : clip.character.name,
              reference: referenceOf.get(clip.cellId) ?? null,
              piece: clip.piece ?? null,
            },
            ...(clip.coversCellIds ?? [])
              .filter((id) => id !== clip.cellId)
              .flatMap((id) => {
                const line = lineOf.get(id)
                return line ? [{ lineNumber: line.lineNumber, character: line.character.name, reference: line.reference, piece: null }] : []
              }),
          ],
        })
      }
      tick(i)
    }
  } finally {
    store.dispose()
  }
  // AQU-2488 (sixth review, Nov 11): …and a take nobody had measured that
  // this browser cannot decode, in no list: copied the same way, with
  // neither time (where it plays depends on how long it is).
  const unreadRows: ManifestRow[] = []
  const unreadCopied: SkippedClip[] = []
  for (const take of unreadToCopy) {
    throwIfAborted(ctx.io.signal)
    const parsed = parseFrontierAudioUrl(take.url)
    if (!parsed) continue
    const key = `${take.fileId}\u0000${parsed.audioId}.${parsed.ext}`
    let name = copiedRecording.get(key)
    if (name == null) {
      // Read through the export's reader, which reads what the device holds
      // first: it was fetched once already, to be measured.
      const bytes = await ctx.io
        .fetchBytes({ projectId: ctx.io.projectId, fileId: take.fileId, audioId: parsed.audioId, ext: parsed.ext })
        .catch(() => {
          throwIfAborted(ctx.io.signal)
          return null
        })
      // Not read this time: it stays unreadable.
      if (!bytes || bytes.length === 0) continue
      const folder = folders.get(take.trackId)
      name = claim(`${folder ? `${folder}/` : ""}${clipFileStem({ cellId: take.cellId, lineNumber: take.line.lineNumber, character: take.line.character }, take.line.reference, ctx.prefix, { scripture: ctx.scripture })}.${parsed.ext}`)
      await emit({ name, data: new Blob([bytes as BlobPart], { type: audioMimeForExt(parsed.ext) }) })
      copiedRecording.set(key, name)
    }
    unreadRows.push({
      file: name, line: take.line.lineNumber || null, reference: take.line.reference, character: take.line.character.name,
      track: trackNameById(take.trackId), piece: null, startSec: null, endSec: null, take: take.label ?? take.audioId,
      approved: take.approved, note: COPIED_UNREAD_NOTE, lineId: take.cellId,
    })
    unreadCopied.push({ cellId: take.cellId, audioId: take.audioId, reason: take.reason, undecodable: true })
  }
  // A clip's file is the whole of what was cut: never stopped by the end of the list.
  const rows = rowsFor(
    list, ctx, (_clip, i) => fileOfClip.get(i) ?? "", store, heardPlace(store),
    ctx.as === "encoded" ? NOT_EXPORTED.undecodable : NOT_EXPORTED.unreadable,
  ).map((r, i) => {
    const copied = copiedClip.get(i)
    return copied ? { ...r, startSec: copied.startSec, endSec: null, note: COPIED_UNREAD_NOTE } : r
  })
  const done = summary(list, store)
  return {
    entries, streamed, rows: [...notes.apply(rows), ...unreadRows], files, foldered: folders.size > 0, totalSec: list.totalSec, silencedSamples: notes.silencedSamples, turnedDown: notes.turnedDownDb,
    ...done, copiedUnread: [...done.copiedUnread, ...unreadCopied], written: done.written + unreadCopied.length,
  }
}

