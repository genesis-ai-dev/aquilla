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
// measured either way, so the list is the same with the box or without it,
// but for one this browser cannot decode (AQU-2488, sixth review, Nov 11):
// with the box off it is copied as saved, unmeasured, so it is never lost;
// with the box on it is left out, and its reason says how to get it. Files are named by the line's own number among every line
// of the file, hidden or not, and its reference, so hiding a line renames
// nothing.
//
// AQU-2838 (slow machines): the zip is written as the files are, each handed
// to the zip the moment it is ready and then let go (zip-stream.ts), to a
// Blob or straight to a file the person picked (`sink`). An export bigger
// than this device can hold at once (`perLineBudgetBytes`) can come out in
// parts (`splitPerLineExport`, `onlyCells`), each ending at a chapter where
// the file has chapters; every line keeps its number and its place on the
// export's clock in every part.

import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"
import type { FrameRateLabel } from "@/lib/parsers/frame-timecode"
import { parseFrontierAudioUrl } from "@/lib/audio/upload"
import { hasClipLevel } from "@/lib/export/clip-level"
import { asHeardCharacterOf, withStandInLengths, type ResolveCharacterName } from "./audio-by-character"
import { stripInternalIds } from "./internal-id-names"
import { scriptureLines, scriptureNaming } from "./scripture-line-names"
import { lineNumbersOf } from "./audio-line-labels"
import { asHeardTracksFromCells, buildAsHeardList, type AsHeardTrack, type ExportTiming } from "./as-heard/list"
import { throwIfAborted, type SkippedClip } from "./as-heard/render"
import { exportAsHeard, inPlainWords, listEntries, measureJob, partCarrierOf, reportOf, type AsHeardExport, type AsHeardJob, type AsHeardReport, type MeasuredTakes } from "./as-heard/run"
import { fileTitlePart, withoutPathParts, type AsHeardEntry, type ClipFileRecord } from "./as-heard/write"
import { uniqueEntryNames } from "./as-heard/zip-store"
import { exportFormatOf, type ExportFormat } from "./as-heard/encode"
import { blobZipSink, ZipStreamWriter, type ZipSink } from "./zip-stream"
import { sessionFiles } from "./session-files"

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
  /**
   * AQU-2560: name a scripture file's takes by project, language, book,
   * chapter and verse (`Bible_swh_LUK_001_054`). Applies only when the file's
   * cells carry verse references; any other file keeps its names. Absent (the
   * Export window leaves it out on a dubbing file), every file keeps them.
   */
  scriptureNaming?: { projectName: string }
  /** Only approved recordings: no file for the others. */
  onlyApproved?: boolean
  approvalsNeeded?: number
  /** AQU-2488 / AQU-2489: the file format (a format module id or the format); WAV, 16-bit, 48 kHz, mono unless given. */
  audioFormat?: ExportFormat
  /** AQU-2502 (Sam, Nov 9): session files for studios, in a `session/`
   *  folder beside the clips: a REAPER project, the XML Premiere Pro and
   *  DaVinci Resolve open, and Audacity labels (lib/export/session-files).
   *  Absent or off: the zip is exactly what it was before they existed. */
  sessionFiles?: boolean
  /** AQU-2502 (review finding 6, Nov 9): the film's frame rate, when known,
   *  so the session's README says which of its XMLs matches the film. */
  filmFrameRate?: FrameRateLabel | null
  signal?: AbortSignal
  /**
   * AQU-2838: export only these lines (one part of a split export). Lines
   * keep the numbers, and the places on the export's clock, they have in the
   * whole file, so L047 is still the forty-seventh line whichever part it
   * lands in.
   */
  onlyCells?: ReadonlySet<string>
  /** AQU-2838 (review, Dec 5): the whole export's takes, already measured
   *  (`exportAudioPerLineInParts` measures once for every part). */
  measured?: MeasuredTakes
}

export interface ExportPerLineResult<B extends Blob | null = Blob | null> extends AsHeardReport {
  /** The zip, or null when it was written straight to a file (`sink`), or
   *  (to a file) when it held no audio and was thrown away. */
  blob: B
  /** Files written (the list beside them not counted). */
  files: number
  /** Recordings the export held, written or not. */
  clips: number
  /** Recordings that could not be read. */
  skipped: number
  skippedClips: SkippedClip[]
  /** AQU-2488 (sixth review, Nov 11): the WAV box off: recordings this
   *  browser could not decode, copied into the zip as they were saved. Not
   *  among `skippedClips`. (Optional where a stand-in result leaves it out.) */
  copiedUnread?: SkippedClip[]
  /** Takes with no file for want of approval. */
  silenced: number
  peakPcmBytes: number
  /** AQU-2488: every audio file in the zip, as plain data (its path, track,
   *  place, length, rate and channels, line and character), for whatever is
   *  written beside the clips (a studio's session file). */
  clipFiles: ClipFileRecord[]
}

/**
 * AQU-2502 (review finding 1, Nov 9): WITH SESSION FILES, EVERY TAKE IS A
 * WAV. A studio program may not open what a take was saved as (Premiere has
 * no WebM or Opus import; REAPER reads webm only through FFmpeg or VLC), and
 * a copied file's length is the length stored for the take, not its own.
 * So the session tick writes every take as the WAV box does, in a WAV
 * format: the asked-for one when it is a WAV, today's otherwise. Read by the
 * export, its measuring and its size estimate alike.
 */
function withSessionWav<A extends Pick<ExportPerLineArgs, "format" | "audioFormat" | "sessionFiles">>(args: A): A {
  if (args.sessionFiles !== true) return args
  const audioFormat = exportFormatOf(args.audioFormat).container !== "wav" ? undefined : args.audioFormat
  return { ...args, format: "wav", audioFormat }
}

/** The as-heard job By line runs: the one place its arguments are read, so
 *  measuring for a split export measures exactly what each part would. */
function jobOf(given: ExportPerLineArgs): AsHeardJob {
  const args = withSessionWav(given)
  return {
    cells: args.cells, timing: args.timing, tracks: args.tracks ?? asHeardTracksFromCells(args.cells),
    exportSlots: args.exportSlots, includeOriginal: args.includeOriginal, keepSilentLines: args.keepSilentLines,
    characterOf: asHeardCharacterOf(args.settings, args.resolveName),
    onlyApproved: args.onlyApproved, approvalsNeeded: args.approvalsNeeded,
    io: { projectId: args.projectId, fetchBytes: args.fetchBytes, decode: args.decode, signal: args.signal },
    format: args.audioFormat, onProgress: args.onProgress, measured: args.measured,
  }
}

export async function exportAudioPerLine(args: ExportPerLineArgs): Promise<ExportPerLineResult<Blob>> {
  return (await exportAudioPerLineTo(undefined, args)) as ExportPerLineResult<Blob>
}

/**
 * AQU-2838: the same, written to `sink` (a file the person picked), where
 * the result's `blob` is null. Without one, a Blob built in parts.
 */
export async function exportAudioPerLineTo(sink: ZipSink | undefined, given: ExportPerLineArgs): Promise<ExportPerLineResult> {
  const args = withSessionWav(given)
  // AQU-1461: an id in the file's name rides into every entry of the zip.
  const fileStem = args.fileBase ? stripInternalIds(args.fileBase).trim() : ""
  // AQU-2488 (third review, Nov 10): the file's own name whole, so two
  // episodes of a series are never given the same names; AQU-2488 (fifth
  // review, Nov 10) a long one cut by its own length alone, so an export made
  // again names its files as before (`fileTitlePart`).
  const title = fileStem ? fileTitlePart(fileStem) : ""
  // AQU-2595 (review, Nov 19): the language, typed by a person, never makes a
  // folder or a step up in any name built on this prefix.
  const prefix = `${title ? `${title}_` : ""}${withoutPathParts(args.langCode)}_`
  const scripture = args.scriptureNaming
    ? scriptureNaming(args.cells, { projectName: args.scriptureNaming.projectName, langCode: args.langCode }) ?? undefined
    : undefined
  // AQU-2838 (slow machines): each file goes into the zip as soon as it is
  // written and is let go, never all held for the end.
  const zip = new ZipStreamWriter(sink ?? blobZipSink(), { signal: args.signal })
  try {
    // AQU-2488 (Sam, Nov 10): THE WAV BOX CHANGES THE FILE FORMAT AND NOTHING
    // ELSE. Ticked or not, the list, the line numbers, the names and each WAV's
    // time stamp are the same; only how each take is written differs.
    // AQU-2502: every name already in the zip, so the session folder's are
    // named among them.
    const written: string[] = []
    const exported = await exportAsHeard(
      jobOf(args),
      {
        shape: "clips", as: args.format === "wav" ? "encoded" : "original", prefix, scripture,
        onlyLineIds: args.onlyCells,
        // AQU-2502 (review finding 5, Nov 9): with session files, every file's
        // name is its own across the zip, for programs that relink by name.
        ...(args.sessionFiles === true ? { uniqueAcrossTracks: true } : {}),
        onEntry: (entry) => {
          written.push(entry.name)
          return zip.add(entry.name, entry.data)
        },
      },
    )
    const files = exported.entries.length + (exported.streamed ?? 0)
    let blob: Blob | null = null
    if (sink && files === 0) {
      // AQU-2838 (review, Dec 5): a file the person picked that would hold
      // the lists and no audio is thrown away, as a Blob of none is never
      // downloaded.
      await zip.abort()
    } else {
      // The lists beside the audio, last: they describe every file above.
      const lists = listEntries(exported)
      for (const entry of lists) await zip.add(entry.name, entry.data)
      // AQU-2502: the session folder goes after everything else in the zip,
      // and only when asked for and there is a clip to place; otherwise the
      // zip is made exactly as it always was.
      if (args.sessionFiles) {
        const taken = [...written, ...exported.entries.map((e) => e.name), ...lists.map((e) => e.name)]
        const name = `${fileStem || "Aquilla export"} (${args.langCode})`
        const about = { name, prefix, filmFrameRate: args.filmFrameRate ?? null }
        for (const entry of sessionEntries(exported, args.tracks ?? asHeardTracksFromCells(args.cells), about, taken)) await zip.add(entry.name, entry.data)
      }
      blob = await zip.finish()
    }
    // On every exported track (AQU-2488, review, Nov 9).
    const report = reportOf(exported)
    return {
      blob,
      files,
      clips: exported.clips + report.untimed + report.notASection,
      skipped: exported.skipped.length,
      skippedClips: exported.skipped,
      copiedUnread: exported.copiedUnread,
      silenced: exported.withheld,
      peakPcmBytes: exported.peakPcmBytes,
      ...report,
      clipFiles: exported.files ?? [],
    }
  } catch (err) {
    // A zip that could not be written stops the export (it is never counted
    // as a recording that could not be read), and a half-written file is
    // thrown away.
    await zip.abort()
    throw inPlainWords(err)
  }
}

/** AQU-2838: the parts of a split export, told as one. */
export function mergePerLineResults(parts: readonly Omit<ExportPerLineResult, "blob">[]): Omit<ExportPerLineResult, "blob"> {
  const sum = (pick: (r: Omit<ExportPerLineResult, "blob">) => number | undefined) => parts.reduce((n, r) => n + (pick(r) ?? 0), 0)
  return {
    files: sum((r) => r.files),
    clips: sum((r) => r.clips),
    skipped: sum((r) => r.skipped),
    skippedClips: parts.flatMap((r) => r.skippedClips),
    copiedUnread: parts.flatMap((r) => r.copiedUnread ?? []),
    silenced: sum((r) => r.silenced),
    peakPcmBytes: parts.reduce((m, r) => Math.max(m, r.peakPcmBytes), 0),
    untimed: sum((r) => r.untimed),
    notASection: sum((r) => r.notASection),
    silencedSamples: sum((r) => r.silencedSamples),
    turnedDown: parts.flatMap((r) => r.turnedDown ?? []),
    clipFiles: parts.flatMap((r) => r.clipFiles),
  }
}

/**
 * AQU-2838 (slow machines): how big an export may grow before the person is
 * offered to split it (Sam, Work Review q240). The zip is written as it goes,
 * but on an iPad or phone the finished Blob still lives in the tab's memory,
 * and Safari ends a tab well before 1 GB. A computer keeps a much larger one.
 */
export const PER_LINE_TOUCH_BUDGET_BYTES = 300 * 1024 * 1024
export const PER_LINE_DESKTOP_BUDGET_BYTES = 2 * 1024 * 1024 * 1024

/** An iPad, iPhone or Android device (iPadOS says it is a Mac, but has touch). */
function isTouchDevice(): boolean {
  if (typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 1) return true
  return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches
}

export function perLineBudgetBytes(touch = isTouchDevice()): number {
  return touch ? PER_LINE_TOUCH_BUDGET_BYTES : PER_LINE_DESKTOP_BUDGET_BYTES
}

/** What the estimate reads: the export's own list, before anything is fetched. */
export type PerLineShape = Pick<
  ExportPerLineArgs,
  | "cells" | "settings" | "resolveName" | "timing" | "tracks" | "exportSlots" | "includeOriginal" | "keepSilentLines"
  | "format" | "onlyApproved" | "approvalsNeeded" | "audioFormat" | "sessionFiles"
>

/** Bytes a second of a stored recording copied as saved: a WAV is counted as
 *  16-bit 48 kHz mono (most are that or less); anything else (webm, mp3, m4a)
 *  at 128 kbit/s, more than any of them use. */
const STORED_WAV_BYTES_PER_SEC = 48_000 * 2
const COMPRESSED_BYTES_PER_SEC = 16_000
/** A take with no length on record, nor on its line. */
const UNKNOWN_TAKE_SEC = 10
/** A file's header and its zip entry, about. */
const PER_FILE_BYTES = 200

/** Each line's estimated bytes in the zip, by cell id. */
function estimateByCell(given: PerLineShape): Map<string, number> {
  const args = withSessionWav(given)
  const tracks = args.tracks ?? asHeardTracksFromCells(args.cells)
  // The export's own list: a take nobody has measured is given its line's
  // length (the export decodes it to learn the real one).
  const list = buildAsHeardList({
    cells: withStandInLengths([...args.cells]), timing: args.timing, tracks,
    exportSlots: args.exportSlots, includeOriginal: args.includeOriginal, keepSilentLines: args.keepSilentLines,
    characterOf: asHeardCharacterOf(args.settings, args.resolveName),
    onlyApproved: args.onlyApproved, approvalsNeeded: args.approvalsNeeded,
  })
  const format = exportFormatOf(args.audioFormat)
  const encodedPerSec = format.container === "wav" ? format.sampleRate * format.channels * (format.bitDepth / 8) : format.bitrate / 8
  const out = new Map<string, number>()
  // AQU-2838 (review, Dec 5): a line's files are counted in the part they
  // go in (`partCarrierOf`, the rule `partOfList` cuts by).
  const carrierOf = partCarrierOf(list)
  const add = (cellId: string, bytes: number) => {
    const owner = carrierOf(cellId)
    out.set(owner, (out.get(owner) ?? 0) + bytes)
  }
  for (const clip of list.clips) {
    if (clip.withheld) continue
    const sec = Math.max(0, clip.endSec - clip.startSec)
    // As the writer decides (as-heard/write, `writeClips`): copied as saved
    // only when the WAV box is off and the recording plays whole at its
    // recorded level; anything else is written in the export's format.
    const copied = args.format !== "wav" && !hasClipLevel(clip) && clip.window.start <= 0 && clip.openEnd
    const ext = parseFrontierAudioUrl(clip.url)?.ext ?? ""
    const perSec = copied ? (ext === "wav" ? STORED_WAV_BYTES_PER_SEC : COMPRESSED_BYTES_PER_SEC) : encodedPerSec
    add(clip.cellId, Math.ceil(sec * perSec) + PER_FILE_BYTES)
  }
  // A take with no length on record and no line to borrow one from.
  for (const u of list.unmeasured) add(u.cellId, Math.ceil(UNKNOWN_TAKE_SEC * encodedPerSec) + PER_FILE_BYTES)
  return out
}

/** AQU-2838: about how big the zip will be, before anything is fetched. */
export function estimatePerLineZipBytes(args: PerLineShape): number {
  let total = 0
  for (const b of estimateByCell(args).values()) total += b
  return total
}

/**
 * AQU-2838: every line in parts that each fit `budget`, in line order. A part
 * ends at a chapter's end where the file has chapters (a scripture file), so
 * a chapter is split only when it alone is over the budget; other files are
 * cut wherever the budget runs out. Lines with nothing to export go with the
 * lines around them, so each part's lists name them. AQU-2838 (review, Dec
 * 5): NO PART IS EMPTY: a part with nothing to export (its lines' files are
 * all in other parts) goes in with the part after it, or the last before it.
 */
export function splitPerLineExport(args: PerLineShape, budget: number): string[][] {
  const sizes = estimateByCell(args)
  const numbers = lineNumbersOf(args.cells)
  const ordered = [...args.cells].sort((a, b) => (numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0))
  const scripture = scriptureLines(args.cells)
  const chapterOf = (id: string) => {
    const at = scripture?.get(id)
    return at ? `${at.book} ${at.chapter}` : null
  }
  // Grouped by chapter (each line its own group without).
  const groups: { ids: string[]; bytes: number }[] = []
  let lastChapter: string | null = null
  for (const cell of ordered) {
    const bytes = sizes.get(cell.id) ?? 0
    const chapter = chapterOf(cell.id)
    const last = groups[groups.length - 1]
    if (last && chapter != null && chapter === lastChapter) {
      last.ids.push(cell.id)
      last.bytes += bytes
    } else groups.push({ ids: [cell.id], bytes })
    lastChapter = chapter
  }
  const parts: { ids: string[]; bytes: number }[] = []
  for (const g of groups) {
    const last = parts[parts.length - 1]
    if (last && last.bytes + g.bytes <= budget) {
      last.ids.push(...g.ids)
      last.bytes += g.bytes
    } else if (g.bytes <= budget || g.ids.length === 1) {
      parts.push({ ids: [...g.ids], bytes: g.bytes })
    } else {
      // One chapter over the budget on its own: cut it by lines.
      for (const id of g.ids) {
        const at = parts[parts.length - 1]
        const b = sizes.get(id) ?? 0
        if (at && at.bytes + b <= budget) {
          at.ids.push(id)
          at.bytes += b
        } else parts.push({ ids: [id], bytes: b })
      }
    }
  }
  const kept: { ids: string[]; bytes: number }[] = []
  let carried: string[] = []
  for (const p of parts) {
    if (p.bytes > 0) {
      kept.push({ ids: [...carried, ...p.ids], bytes: p.bytes })
      carried = []
    } else carried.push(...p.ids)
  }
  if (carried.length > 0) {
    if (kept.length > 0) kept[kept.length - 1].ids.push(...carried)
    else kept.push({ ids: carried, bytes: 0 })
  }
  return kept.map((p) => p.ids)
}

/**
 * AQU-2838 (slow machines; review, Dec 5): BY LINE, IN PARTS, start to end.
 * The whole export's takes are measured once (`measureJob`) and every part
 * reads those lengths, so no take is fetched to be measured more than once
 * and every part's lists agree. Each part is handed to `deliver` the moment
 * it is made and is then let go: only its counts and notes are kept, so a
 * split export holds one part at a time. Parts are numbered by what was
 * delivered (a part with no audio is not), and `sink` (one part only) gets
 * the one file the person picked.
 */
export async function exportAudioPerLineInParts(
  args: Omit<ExportPerLineArgs, "onlyCells" | "measured" | "onProgress">,
  parts: readonly (readonly string[] | null)[],
  opts: {
    sink?: ZipSink
    deliver: (blob: Blob, n: number) => void
    onProgress?: (part: number, done: number, total: number) => void
    /** One part's run; absent, `exportAudioPerLineTo`. */
    run?: (sink: ZipSink | undefined, args: ExportPerLineArgs) => Promise<ExportPerLineResult>
  },
): Promise<Omit<ExportPerLineResult, "blob"> & { delivered: number }> {
  const sink = parts.length === 1 ? opts.sink : undefined
  const measured = parts.length > 1 ? await measureJob(jobOf(args)) : undefined
  const told: Omit<ExportPerLineResult, "blob">[] = []
  let delivered = 0
  // One part, run, handed over and let go, in a call of its own, so nothing
  // of this loop keeps its zip alive while the next part is made.
  const onePart = async (i: number, part: readonly string[] | null): Promise<Omit<ExportPerLineResult, "blob">> => {
    const { blob, ...summary } = await (opts.run ?? exportAudioPerLineTo)(sink, {
      ...args,
      onlyCells: part ? new Set(part) : undefined,
      measured,
      onProgress: (done, total) => opts.onProgress?.(i, done, total),
    })
    if (blob && summary.files > 0) opts.deliver(blob, ++delivered)
    return summary
  }
  for (const [i, part] of parts.entries()) {
    if (i > 0) throwIfAborted(args.signal)
    told.push(await onePart(i, part))
  }
  return { ...mergePerLineResults(told), delivered }
}

/**
 * AQU-2502: the session folder's entries for a Clips export, named among
 * everything already in the zip (`taken`: the audio and the lists), through
 * the export's own `uniqueEntryNames`. AQU-2502 (review finding 2, Nov 9):
 * made from the writer's records alone (`ClipFileRecord`: path, place, stamp,
 * and every line whose sound is in the file), never from the manifest's rows.
 */
function sessionEntries(
  exported: AsHeardExport,
  tracks: readonly AsHeardTrack[],
  about: { name: string; prefix: string; filmFrameRate: FrameRateLabel | null },
  taken: readonly string[],
): AsHeardEntry[] {
  const clips = exported.files ?? []
  if (clips.length === 0) return []
  const claim = uniqueEntryNames()
  for (const entryName of taken) claim(entryName)
  return sessionFiles({ ...about, clips, tracks, totalSec: exported.totalSec }, claim).map((file) => ({
    name: file.name,
    data: new Blob([file.text], { type: file.name.endsWith(".xml") ? "application/xml" : "text/plain;charset=utf-8" }),
  }))
}
