// Client-side export: one audio file per recording, with timing. (AQU-646)
//
// Sam, 2026-08-18: "a separate track for each recording? With timing data?"
// Line by line, in the file format a broadcast studio asks for when the WAV
// box is ticked (WAV, 16-bit, 48 kHz, mono: AQU-1575).
//
// AQU-2488 (Sam, Nov 9): BY LINE IS CLIPS. One file per take, or per piece of
// a cut take, written from the list of what plays when (lib/export/as-heard),
// with a list (`manifest.csv`) that says where each one sits on the export's
// clock, in the file's own Timing choice. An export contains what you hear:
// a take that is trimmed, cut, or has its own volume or fades is decoded and
// written as it plays, whatever it was stored as; only a recording that plays
// whole, at its recorded level, is copied as it was saved (and only when the
// WAV box is off, and, AQU-2488 fifth review, Nov 10, when it passes neither
// full scale nor holds a damaged sample). Every take is decoded to be
// measured either way, so the list is the same with the box or without it. Files are named by the line's own number among every line
// of the file, hidden or not, and its reference, so hiding a line renames
// nothing.

import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"
import { asHeardCharacterOf, type ResolveCharacterName } from "./audio-by-character"
import { stripInternalIds } from "./internal-id-names"
import { asHeardTracksFromCells, type AsHeardTrack, type ExportTiming } from "./as-heard/list"
import type { SkippedClip } from "./as-heard/render"
import { bundleAsHeard, exportAsHeard, unplacedRecordings } from "./as-heard/run"
import { fileTitlePart, type ClipFileRecord } from "./as-heard/write"
import type { ExportFormat } from "./as-heard/encode"

/**
 * AQU-1575: what each take becomes in the zip. "original" copies a recording
 * as it was saved when that is what plays; "wav" writes every take as 16-bit /
 * 48 kHz / mono WAV.
 */
export type PerLineFormat = "original" | "wav"

export interface ExportPerLineArgs {
  cells: CellData[]
  settings: ProjectTtsSettings | undefined
  projectId: string
  langCode: string
  fileBase?: string
  fetchBytes: (args: { projectId: string; fileId: string; audioId: string; ext: string }) => Promise<Uint8Array>
  /** Decode bytes → mono PCM at 48 kHz (production: decodeToMono48k). */
  decode: (bytes: Uint8Array) => Promise<Float32Array>
  onProgress?: (done: number, total: number) => void
  resolveName?: ResolveCharacterName
  /** AQU-2488 (E2): the file's Timing choice, or the other one for this export. */
  timing: ExportTiming
  /** The file's audio tracks; absent, read off the lines' own takes. One
   *  folder per track when more than one has a recording in the export. */
  tracks?: readonly AsHeardTrack[]
  /** E4: the tracks to export; absent, every one. */
  exportSlots?: ReadonlySet<string>
  /** E5: the original, on the lines nobody recorded. */
  includeOriginal?: boolean
  /** E6: keep lines with nothing to play in the timing (following the recordings). */
  keepSilentLines?: boolean
  /** AQU-1575. Absent ⇒ "original". */
  format?: PerLineFormat
  /** Only approved recordings: no file for the others. */
  onlyApproved?: boolean
  approvalsNeeded?: number
  /** AQU-2488 / AQU-2489: the file format (a format module id or the format); WAV, 16-bit, 48 kHz, mono unless given. */
  audioFormat?: ExportFormat
  signal?: AbortSignal
}

export interface ExportPerLineResult {
  blob: Blob
  /** Files written (the list beside them not counted). */
  files: number
  /** Recordings the export held, written or not. */
  clips: number
  /** Recordings that could not be read. */
  skipped: number
  skippedClips: SkippedClip[]
  /** Recordings on lines with no time, so with no place in the export. */
  untimed: number
  /** AQU-2488 (fifth review, Nov 10): recordings on lines that are not
   *  sections of the file's recording (a file of one recording's sections,
   *  following its recordings), so with no place in it either. Optional only
   *  so a stand-in result may leave it out. */
  notASection?: number
  /** Takes with no file for want of approval. */
  silenced: number
  peakPcmBytes: number
  /** AQU-2488 / AQU-2489 (Nov 9): damaged samples (not numbers) written as
   *  silence, in every file; manifest.csv says how many in each file's rows.
   *  (Optional only so a stand-in result may leave it out: always set.) */
  silencedSamples?: number
  /** AQU-2488 (fifth review, Nov 10): how far each file of one voice that
   *  would have passed full scale was turned down, in dB (optional for the
   *  same reason). */
  turnedDown?: number[]
  /** AQU-2488: every audio file in the zip, as plain data (its path, track,
   *  place, length, rate and channels, line and character), for whatever is
   *  written beside the clips (a studio's session file). */
  clipFiles: ClipFileRecord[]
}

export async function exportAudioPerLine(args: ExportPerLineArgs): Promise<ExportPerLineResult> {
  const tracks = args.tracks ?? asHeardTracksFromCells(args.cells)
  // AQU-1461: an id in the file's name rides into every entry of the zip.
  const fileStem = args.fileBase ? stripInternalIds(args.fileBase).trim() : ""
  // AQU-2488 (third review, Nov 10): the file's own name whole, so two
  // episodes of a series are never given the same names; AQU-2488 (fifth
  // review, Nov 10) a long one cut by its own length alone, so an export made
  // again names its files as before (`fileTitlePart`).
  const title = fileStem ? fileTitlePart(fileStem) : ""
  const prefix = `${title ? `${title}_` : ""}${args.langCode}_`
  // AQU-2488 (Sam, Nov 10): THE WAV BOX CHANGES THE FILE FORMAT AND NOTHING
  // ELSE. Ticked or not, the list, the line numbers, the names and each WAV's
  // time stamp are the same; only how each take is written differs.
  const exported = await exportAsHeard(
    {
      cells: args.cells, timing: args.timing, tracks,
      exportSlots: args.exportSlots, includeOriginal: args.includeOriginal, keepSilentLines: args.keepSilentLines,
      characterOf: asHeardCharacterOf(args.settings, args.resolveName),
      onlyApproved: args.onlyApproved, approvalsNeeded: args.approvalsNeeded,
      io: { projectId: args.projectId, fetchBytes: args.fetchBytes, decode: args.decode, signal: args.signal },
      format: args.audioFormat, onProgress: args.onProgress,
    },
    { shape: "clips", as: args.format === "wav" ? "encoded" : "original", prefix },
  )
  // On every exported track (AQU-2488, review, Nov 9).
  const { untimed, notASection } = unplacedRecordings(exported)
  return {
    blob: await bundleAsHeard(exported, { signal: args.signal }),
    files: exported.entries.length,
    clips: exported.clips + untimed + notASection,
    skipped: exported.skipped.length,
    skippedClips: exported.skipped,
    untimed,
    notASection,
    silenced: exported.withheld,
    peakPcmBytes: exported.peakPcmBytes,
    silencedSamples: exported.silencedSamples,
    turnedDown: exported.turnedDown,
    clipFiles: exported.files ?? [],
  }
}
