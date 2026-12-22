/**
 * Audio for the organization's Data egress: one file's lines, in one language,
 * as zip entries in the shape chosen there.
 *
 * AQU-2488 (Sam, Nov 9): DATA EGRESS'S FOUR AUDIO SHAPES ARE THE THREE. An
 * export is what Play plays, so each is written from the list of what plays
 * when (lib/export/as-heard), in the file's own Timing choice:
 *
 *   "Every clip separately"  → Clips
 *   "One clip per file"      → Mix
 *   "One clip per voice"     → Stems per character, the silence closed up
 *   "Voice timeline stems"   → Stems per character (all start at 0:00, all the
 *                              same length — the timeline as it plays, where
 *                              they used to be takes laid end to end)
 *
 * …with the list that says where everything sits (`manifest.csv`) beside
 * them. Every track that holds sound is in them, and every piece of a cut
 * take.
 *
 * Memory discipline (AQU-1862) is the writers': a decoded take is cut and
 * handed to blob storage at once, and no file is ever one array.
 * `peakPcmBytes` and `peakStoredBytes` report what the run actually held.
 *
 * Still Data egress's own, and unchanged here (its options are a later step):
 * it takes hidden lines too, it has no "only approved" choice, and it reads
 * only the files in its table.
 */

import type { CellData } from "@/hooks/useCells"
import { resolveTargetPieces } from "@/lib/audio/track-audio"
import type { EgressAudioFormat, EgressAudioMode } from "@/lib/egress/types"
import type { ProjectTtsSettings } from "@/lib/parsers/types"
import { isDefaultTrackSlot } from "@/lib/timeline/track-slots"
import { asHeardCharacterOf } from "@/lib/export/audio-by-character"
import { asHeardTracksFromCells, type AsHeardTrack, type ExportTiming } from "@/lib/export/as-heard/list"
import { exportAsHeard, listEntries, type AsHeardShape } from "@/lib/export/as-heard/run"
import { fileNamePart } from "@/lib/export/as-heard/write"
import type { ExportFormat } from "@/lib/export/as-heard/encode"

export type AudioAssemblyMode = Exclude<EgressAudioMode, "none">

export interface AudioAssemblyArgs {
  cells: CellData[]
  settings: ProjectTtsSettings | undefined
  projectId: string
  /** Filesystem-safe base for entry names (the file's slug). */
  fileSlug: string
  langCode: string
  mode: AudioAssemblyMode
  /** AQU-2488 (E2): the file's Timing choice. */
  timing: ExportTiming
  /** The file's audio tracks; absent, read off the lines' own takes. */
  tracks?: readonly AsHeardTrack[]
  /** AQU-1575: "separate-clips" only. "wav" writes every clip as 16-bit /
   *  48 kHz / mono WAV; "original" copies a recording as it was saved when
   *  that is what plays. Absent ⇒ "original". */
  audioFormat?: EgressAudioFormat
  /** Fetch raw bytes for one clip (cache-first in production). */
  fetchBytes: (args: { projectId: string; fileId: string; audioId: string; ext: string }) => Promise<Uint8Array>
  /** Decode bytes → mono PCM at 48 kHz (production: decodeToMono48k). */
  decode: (bytes: Uint8Array) => Promise<Float32Array>
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
  /** AQU-2488 / AQU-2489: the file format (a format module id or the format); WAV, 16-bit, 48 kHz, mono unless given. */
  format?: ExportFormat
  /** AQU-2488 (second review, Nov 9): how many approvals a take needs to be
   *  "approved" in the list beside the audio: the project's own requirement. */
  approvalsNeeded?: number
  /** AQU-2488 (second review, Nov 9): following the source, how long the
   *  file's clock runs — its film's stored length — so the Mix and the stems
   *  last the film, as in the Export window. Null when not known. */
  clockLengthSec?: number | null
}

export interface AudioAssemblyResult {
  /** Entry names are relative — the engine prefixes project/lane/file dirs. */
  entries: { name: string; data: Blob }[]
  skipped: { cellId: string; reason: string }[]
  /** Peak decoded-audio bytes this run retained on the JS heap (AQU-1862). */
  peakPcmBytes: number
  /** AQU-2488 (review, Nov 9): peak stored (not yet decoded) recordings'
   *  bytes held at once. */
  peakStoredBytes?: number
  /** AQU-2488 / AQU-2489 (Nov 9): damaged samples (not numbers) written as
   *  silence, in every file; manifest.csv says how many in each file's rows. */
  silencedSamples?: number
}

function shapeFor(args: AudioAssemblyArgs): AsHeardShape {
  switch (args.mode) {
    case "separate-clips":
      return { shape: "clips", as: args.audioFormat === "wav" ? "encoded" : "original" }
    case "file-clip":
      return { shape: "mix", name: `${fileNamePart(args.fileSlug, "file")}_all` }
    case "voice-clips":
      return { shape: "stems", by: "character", closeUpSilence: true }
    case "voice-timeline":
      return { shape: "stems", by: "character", suffix: "_timeline" }
  }
}

export async function assembleAudioEntries(args: AudioAssemblyArgs): Promise<AudioAssemblyResult> {
  const tracks = args.tracks ?? asHeardTracksFromCells(args.cells)
  const exported = await exportAsHeard(
    {
      cells: args.cells, timing: args.timing, tracks,
      // Data egress takes everything: hidden lines too (its own option, later).
      includeHiddenLines: true,
      characterOf: asHeardCharacterOf(args.settings),
      clockLengthSec: args.clockLengthSec,
      approvalsNeeded: args.approvalsNeeded,
      io: { projectId: args.projectId, fetchBytes: args.fetchBytes, decode: args.decode, signal: args.signal },
      format: args.format, onProgress: args.onProgress,
    },
    shapeFor(args),
  )
  // The manifest is the transparency contract: a line with nothing recorded is
  // said, never silently dropped.
  const skipped: AudioAssemblyResult["skipped"] = []
  const placed = new Map(exported.lists[0].lines.map((l) => [l.cellId, l.state]))
  for (const cell of args.cells) {
    const hasTake = tracks.some((tr) => resolveTargetPieces({ ...cell, hidden: false } as CellData, isDefaultTrackSlot(tr.slot) ? undefined : tr.slot).length > 0)
    if (!hasTake) skipped.push({ cellId: cell.id, reason: "no audio" })
    else if (placed.get(cell.id) === "no-place") skipped.push({ cellId: cell.id, reason: "no time on this file's clock" })
  }
  for (const s of exported.skipped) skipped.push({ cellId: s.cellId, reason: s.reason })
  const entries = exported.entries.length > 0 ? [...exported.entries, ...listEntries(exported)] : []
  return { entries, skipped, peakPcmBytes: exported.peakPcmBytes, peakStoredBytes: exported.peakStoredBytes, silencedSamples: exported.silencedSamples }
}
