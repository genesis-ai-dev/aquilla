/**
 * Per-project egress builder — turns one project's selected files into
 * PROJECT-RELATIVE zip entries plus the transparency report. The orchestrator
 * (org-egress) prefixes the project slug, so the entry set can be cached and
 * replayed into a later org zip regardless of sibling-project slug dedupe.
 *
 * `deps` members default to the real implementations (same pattern as
 * loadProjectCellFiles' loadRows param) so tests inject fakes — no network,
 * no Web Audio.
 */

import type { CellData } from "@/hooks/useCells"
import { loadProjectCellFiles } from "@/hooks/useProjectCells"
import { mergeCellsWithAudio } from "@/hooks/useFileAudioAttachments"
import { fetchFileAudioAttachments } from "@/lib/sync/cell-audio-read"
import type { FileAudioAttachmentsResponse } from "@/lib/sync/cell-audio-read-types"
import { resolveFileTimingMode, type AudioTimingMode, type ProjectTtsSettings } from "@/lib/parsers/types"
import { asHeardTracks, exportTimingOf } from "@/lib/export/as-heard/list"
import { hasNothingToFollow } from "@/lib/timeline/stand-in"
import { deriveTracksForFile } from "@/lib/timeline/tracks"
import { uploadedFilmLengthSec } from "@/lib/timeline/film-length"
import {
  fetchInjectedSourceText,
  fetchRawOriginalSource,
  fetchSourceSidecar,
  sourceExportOutcome,
  stableSourceOutcome,
  SourceExportError,
  type SourceExportOutcome,
} from "@/lib/sync/source-export"
import { exportFileCells, type TextExportFormat } from "@/lib/export/project-zip-export"
import { entryKey, safeNamePart } from "@/lib/export/safe-names"
import { digestOf } from "./freshness"
import { exportVttStructured } from "@/lib/export/exporters/vtt-structured"
import {
  assembleAudioEntries,
  type AudioAssemblyArgs,
  type AudioAssemblyMode,
} from "@/lib/export/audio-assembly"
import { audioCacheGet, audioCachePut } from "@/lib/audio/bytes-cache"
import { memMark } from "@/lib/perf-log"
import { fetchCellAudio } from "@/lib/audio/upload"
import type {
  EgressFileRef,
  EgressFileReport,
  EgressOptions,
  EgressProjectReport,
  EgressProjectSelection,
} from "./types"

export interface EgressZipEntry {
  /** Project-relative zip path — org-egress prefixes `<project-slug>/`. */
  path: string
  data: Blob | ArrayBuffer | Uint8Array | string
}

export interface BuildProjectExportResult {
  entries: EgressZipEntry[]
  report: EgressProjectReport
  /** True when at least one skip came from a possibly-retryable failure
   *  (network, 5xx, decode) rather than a stable project state (404 no
   *  sidecar, 403 policy, no audio). The orchestrator must not cache a zip
   *  built with transient holes — a retry could fill them. */
  hadTransientFailures: boolean
  /** AQU-2488 (second review, Nov 9): the digest of everything this build
   *  wrote from (`projectInputsDigest`, of the inputs this build itself
   *  read), for the cache key the zip is stored under. */
  inputsDigest?: string
}

/** Injected exporters use the structural minimum of the real result shapes. */
type SidecarInjector = (rawBytes: ArrayBuffer, cells: CellData[]) => Promise<{ blob: Blob }>

export interface BuildProjectExportDeps {
  jwt: string
  /** Per-file sync token mint — the sync-worker's /audio and cells reads
   *  verify the token's fileId claim, so tokens can't be shared across files. */
  getToken: (fileId: string) => Promise<string | null>
  /** Freshness digest the orchestrator computed (files + settings + audio). */
  freshnessKey: string
  /** TTS cast settings the orchestrator fetched (voice names for audio entry
   *  naming). Undefined degrades to preset voices — never fatal. */
  ttsSettings?: ProjectTtsSettings
  /** AQU-2488 (review, Nov 9): the project's old project-wide timing setting
   *  (Project Settings, before files had their own choice). A file that never
   *  chose plays by it in the workspace, so it is exported by it too. */
  projectAudioTimingMode?: AudioTimingMode | null
  /** AQU-2488 (second review, Nov 9): how many approvals a take needs, as the
   *  project's settings say (`audioValidationRequirementOf`): what the list's
   *  `approved` column means, as it does in the app. */
  approvalsNeeded?: number
  /** Audio-attachments listings the orchestrator pre-fetched for its
   *  freshness digest, keyed by {@link audioListingKey} — entries absent here
   *  are fetched via fetchAudioAttachments so standalone callers still work. */
  audioListings?: ReadonlyMap<string, FileAudioAttachmentsResponse>
  onProgress?: (phase: "text" | "audio", done: number, total: number) => void
  signal?: AbortSignal
  loadCellFiles?: typeof loadProjectCellFiles
  fetchAudioAttachments?: typeof fetchFileAudioAttachments
  fetchSidecar?: typeof fetchSourceSidecar
  fetchRawSource?: typeof fetchRawOriginalSource
  fetchInjectedText?: typeof fetchInjectedSourceText
  /** AQU-2488 (fourth review, Nov 10): what the export route answers for a
   *  file, for the cache key's probe (`projectInputsDigest`). */
  fetchSourceOutcome?: typeof sourceExportOutcome
  assembleAudio?: typeof assembleAudioEntries
  fetchAudioBytes?: AudioAssemblyArgs["fetchBytes"]
  decodeAudio?: AudioAssemblyArgs["decode"]
  exportDocxFn?: SidecarInjector
  exportPptxFn?: SidecarInjector
  exportIdmlFn?: SidecarInjector
  /** AQU-2488 (third review, Nov 10): the lines the cache key's probe already
   *  read this run (`projectInputsDigest` keeps them here): the build takes
   *  each unit's from here instead of reading them a second time. */
  linesRead?: LinesReadOnce
}

/**
 * AQU-2488 (third review, Nov 10): ONE READ OF A PROJECT'S LINES WHEN IT IS
 * REBUILT. The cache key's probe reads every unit's lines to digest them
 * (`projectInputsDigest`); a project that is then rebuilt read them all again.
 * The probe keeps each unit's lines here and the build takes them, each unit's
 * once, letting them go as it does. What is kept is bounded: up to
 * `maxCells` lines in all, the units past that read again by the build as
 * before, so a very large project never holds more than that between the two.
 * (A project that replays still reads its lines once, in the probe: that read
 * is what says nothing changed.)
 */
export class LinesReadOnce {
  private readonly byUnit = new Map<string, CellData[]>()
  private held = 0
  private readonly maxCells: number

  constructor(maxCells = HANDED_OVER_CELLS) {
    this.maxCells = maxCells
  }

  /** Kept for the build, while everything kept stays within `maxCells`. */
  keep(fileId: string, lane: string, cells: CellData[]): void {
    const key = audioListingKey(fileId, lane)
    if (this.byUnit.has(key) || this.held + cells.length > this.maxCells) return
    this.byUnit.set(key, cells)
    this.held += cells.length
  }

  /** The unit's lines, once: they are let go here. */
  take(fileId: string, lane: string): CellData[] | undefined {
    const key = audioListingKey(fileId, lane)
    const cells = this.byUnit.get(key)
    if (cells) {
      this.byUnit.delete(key)
      this.held -= cells.length
    }
    return cells
  }

  /** How many lines are kept now. */
  get cells(): number {
    return this.held
  }

  clear(): void {
    this.byUnit.clear()
    this.held = 0
  }
}

/** The most lines the probe hands to the build (`LinesReadOnce`): a whole
 *  New Testament in two languages, or a season of episodes. */
const HANDED_OVER_CELLS = 20_000

/** FileType → native round-trip plan (mirrors ExportDialog's
 *  NATIVE_EXPORT_BY_FILE_TYPE). Types absent here (ebible, helloao, obs,
 *  sdbh, audio, video, …) fall back to options.convertFormat with a note. */
type NativeTextPlan =
  | { kind: "usfm"; ext: "usfm" }
  | { kind: "sidecar"; format: "docx" | "pptx" | "idml"; ext: string }
  | { kind: "structured"; format: TextExportFormat; ext: string }
  | { kind: "vtt"; ext: "vtt" }

/** Office packages: the plain /source fetch already returns their stored
 *  bytes (X-Export-Mode: raw-sidecar), and they ignore `?mode=raw`. */
const SIDECAR_FILE_TYPES: ReadonlySet<string> = new Set(["docx", "pptx", "idml"])

const NATIVE_TEXT_BY_FILE_TYPE: Partial<Record<string, NativeTextPlan>> = {
  usfm: { kind: "usfm", ext: "usfm" },
  docx: { kind: "sidecar", format: "docx", ext: "docx" },
  pptx: { kind: "sidecar", format: "pptx", ext: "pptx" },
  idml: { kind: "sidecar", format: "idml", ext: "idml" },
  md: { kind: "structured", format: "md", ext: "md" },
  txt: { kind: "structured", format: "txt", ext: "txt" },
  vtt: { kind: "vtt", ext: "vtt" },
  srt: { kind: "structured", format: "srt", ext: "srt" },
  xliff: { kind: "structured", format: "xlf", ext: "xlf" },
  tmx: { kind: "structured", format: "tmx", ext: "tmx" },
  csv: { kind: "structured", format: "csv", ext: "csv" },
  tsv: { kind: "structured", format: "tsv", ext: "tsv" },
}

/** Shared slug convention: path-hostile runs → "-", trimmed. Dots survive the
 *  charset filter, so all-dot results ("."/"..") — which would escape their
 *  zip folder as path segments — take the fallback too. */
/**
 * AQU-1591: the key an audio-attachments listing is cached under — per FILE AND
 * LANE, because a take belongs to one lane now.
 *
 * Exported so the orchestrator's pre-fetch (org-egress) and the memo here
 * cannot drift: a pre-fetch keyed on the file alone would silently miss every
 * lookup and re-fetch every listing, which is the quiet kind of regression that
 * only shows up as a slow export.
 *
 * NUL as the separator, not `/` or `:` — a lane tag is free text off the
 * project's settings and could contain either.
 */
export function audioListingKey(fileId: string, lane: string): string {
  return `${fileId}\u0000${lane}`
}

export function egressSlug(raw: string, fallback: string): string {
  // AQU-2488 (review, Nov 9): IN ITS OWN SCRIPT, by the same rule as every
  // other export's names (lib/export/safe-names): an Arabic file's folder is
  // its Arabic name, no longer "file". Latin names come out as before
  // ("My Project" → "My-Project"). A Windows device name gets "_" before it,
  // trailing dots and spaces go, and a name is cut to 120 UTF-8 bytes on a
  // letter boundary.
  return safeNamePart(raw, { separator: "-", keep: "_", fallback, maxBytes: 120 })
}

const fileBaseSlug = (name: string): string =>
  egressSlug(name.replace(/\.[^.]+$/, ""), "file")

/** How a file's text is written, and the note when "original" has no native
 *  exporter for its type. */
function textPlanOf(options: EgressOptions, file: EgressFileRef): { plan: NativeTextPlan; note?: string } {
  const native = options.textMode === "original" ? NATIVE_TEXT_BY_FILE_TYPE[file.type] : undefined
  if (native) return { plan: native }
  return {
    plan: { kind: "structured", format: options.convertFormat, ext: options.convertFormat },
    ...(options.textMode === "original"
      ? { note: `no native round-trip exporter for type "${file.type}" — converted to ${options.convertFormat}` }
      : {}),
  }
}

/** The language a unit's text and audio are written in, and its folder. */
function laneOf(selection: EgressProjectSelection, lane: string): { laneSlug: string; laneLang: string } {
  return { laneSlug: egressSlug(lane || selection.targetLanguage, "target"), laneLang: lane || selection.targetLanguage || "und" }
}

/**
 * AQU-2488 (second review, Nov 9): one file's audio inputs in one language
 * (`AudioUnitInputs`), from its lines and its takes as the server sends them.
 * The ONE place they are put together: the build writes from this and the
 * cache key is a digest of it.
 */
export function audioUnitInputs(args: {
  selection: EgressProjectSelection
  options: EgressOptions
  deps: Pick<BuildProjectExportDeps, "ttsSettings" | "projectAudioTimingMode" | "approvalsNeeded">
  file: EgressFileRef
  lane: string
  cells: CellData[]
  listing: FileAudioAttachmentsResponse
}): AudioUnitInputs {
  const { selection, options, deps, file, lane } = args
  const mode = options.audioMode === "none" ? null : options.audioMode
  if (!mode) throw new Error("audio inputs asked for an export with no audio")
  const cells = mergeCellsWithAudio(args.cells, new Map(Object.entries(args.listing.cells)))
  // AQU-2488 (Sam, Nov 9): an export is what Play plays. The file's own
  // Timing choice (a file with nothing to follow follows its recordings), and
  // its own tracks, as the workspace reads them.
  // AQU-2488 (review, Nov 9): through the workspace's own resolver with
  // everything the workspace hands it: the project's old project-wide
  // setting, which a file that never chose plays by, and whether the file
  // carries an audio cue file (timed to the film, which outranks that
  // setting).
  const timing = exportTimingOf(
    resolveFileTimingMode(
      { timingMode: file.timingMode ?? undefined, coreMediaUrl: file.coreMediaUrl ?? undefined } as Parameters<typeof resolveFileTimingMode>[0],
      { audioTimingMode: deps.projectAudioTimingMode ?? undefined },
      // AQU-2488 (second review, Nov 9): known from the projects list, as the
      // workspace knows it (`EgressFileRef.hasAudioCues`).
      { nothingToFollow: hasNothingToFollow(cells), hasAudioCues: file.hasAudioCues === true },
    ),
  )
  return {
    cells,
    settings: deps.ttsSettings,
    projectId: selection.projectId,
    fileSlug: fileBaseSlug(file.name),
    langCode: laneOf(selection, lane).laneLang,
    mode,
    timing,
    tracks: asHeardTracks(deriveTracksForFile(file)),
    audioFormat: options.audioFormat,
    approvalsNeeded: deps.approvalsNeeded ?? 1,
    // AQU-2488 (second review, Nov 9): the film's length as its file stores
    // it, read as the Export window reads it (none for a film linked from
    // the web: then the Mix and the stems end at the last line, there too).
    clockLengthSec: timing === "source" ? uploadedFilmLengthSec(cells, file.coreMediaUrl) : null,
  }
}

/**
 * AQU-2488 (fourth review, Nov 10): WHAT THE PERSON MAY EXPORT IS IN THE KEY.
 * Where the export asks the server's export route for a file (its text made
 * there, USFM or a document's original package, or its source document), the
 * route's answer decides what the zip holds: allowed, blocked by the
 * organization's policy, or no original stored. That answer is part of the
 * cache key, so a block lifted (a promotion, a lower export floor) rebuilds
 * the project rather than replaying the zip without the document.
 */
function asksExportRoute(options: EgressOptions, file: EgressFileRef, lanes: readonly string[]): boolean {
  if (options.includeSourceDocs) return true
  const kind = textPlanOf(options, file).plan.kind
  return options.textMode !== "none" && lanes.length > 0 && (kind === "usfm" || kind === "sidecar")
}

/** The project's digest: its units' digests and, by file, what the export
 *  route answered. */
function projectDigest(units: readonly string[], access: ReadonlyMap<string, SourceExportOutcome | "unreadable">): Promise<string> {
  return digestOf({ units, access: [...access].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) })
}

/** The digest of one unit's inputs: its text's and its audio's. */
function unitDigest(lane: string, file: EgressFileRef, text: TextUnitInputs | null, audio: AudioUnitInputs | null): Promise<string> {
  return digestOf({ lane, fileId: file.id, text, audio })
}

/** Human reason for a failed /source fetch — the two policy-relevant statuses
 *  get the design's fixed copy, everything else surfaces the error verbatim. */
function sourceFetchReason(err: unknown): string {
  if (err instanceof SourceExportError) {
    if (err.status === 404) {
      return "no sidecar stored (imported before round-trip support); re-import to enable"
    }
    if (err.status === 403) return "export blocked by org policy (HTTP 403)"
  }
  return err instanceof Error ? err.message : String(err)
}

const defaultFetchAudioBytes = (
  getToken: (fileId: string) => Promise<string | null>,
): AudioAssemblyArgs["fetchBytes"] =>
  async ({ projectId, fileId, audioId, ext }) => {
    // Cache-first like batch-audio: a take's bytes may live in the OPFS cache.
    const cached = await audioCacheGet(audioId, ext)
    if (cached) return cached
    const bytes = await fetchCellAudio({
      projectId,
      fileId,
      audioId,
      ext,
      getSyncToken: (_pid, fid) => getToken(fid),
    })
    void audioCachePut(audioId, ext, bytes)
    return bytes
  }

const defaultDecodeAudio: AudioAssemblyArgs["decode"] = async (bytes) =>
  (await import("@/lib/audio/decode-mono")).decodeToMono48k(bytes)

/** File×lane text/audio units in flight at once. Each unit is one lane of one
 *  file. A small cap cuts the sequential round-trips that dominate export
 *  latency without fanning out unbounded against sync-worker. */
const FILE_LANE_FETCH_CONCURRENCY = 4

type PlannedEntry = { path: string; data: EgressZipEntry["data"] }
type PlannedSkip = { scope: string; reason: string }

/**
 * AQU-2488 (second review, Nov 9): EVERYTHING ONE FILE'S AUDIO IN ONE
 * LANGUAGE IS WRITTEN FROM — exactly what `assembleAudio` is handed, minus
 * how it reads audio. Built in one place (`audioUnitInputs`), which the build
 * writes from and the cache key is a digest of, so no input can be added to
 * the export without moving the key.
 */
export type AudioUnitInputs = Omit<AudioAssemblyArgs, "fetchBytes" | "decode" | "onProgress" | "signal">

/** …and what its text in that language is written from, beside what the
 *  server makes (USFM, a document's original package), whose freshness is the
 *  files listing's. */
interface TextUnitInputs {
  plan: NativeTextPlan
  sourceLanguage: string
  laneLang: string
  /** The lines, when the text is made from them here. */
  cells: CellData[] | null
}

/** A (file, lane) unit's inputs could not be read: a digest no good build has. */
const unreadableInputs = (fileId: string, lane: string) => `unreadable\u0000${fileId}\u0000${lane}`

interface FileLaneOutcome {
  file: EgressFileRef
  /** The digest of what this unit was written from (`unitDigest`). */
  digest: string
  notes: string[]
  textEntries: PlannedEntry[]
  textSkips: PlannedSkip[]
  textTransient: boolean
  audioEntries: PlannedEntry[]
  audioSkips: PlannedSkip[]
  audioTransient: boolean
}

/** Run `fn` over `items` with at most `concurrency` calls in flight. Results
 *  are returned in input order. The first rejection aborts scheduling; in-flight
 *  calls settle, then that error is rethrown. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  let failed = false
  let failure: unknown

  const worker = async (): Promise<void> => {
    for (;;) {
      if (failed) return
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      try {
        results[index] = await fn(items[index], index)
      } catch (err) {
        failed = true
        failure ??= err
        return
      }
    }
  }

  const workerCount = Math.min(concurrency, items.length)
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => worker()))
  }
  if (failed) throw failure
  return results
}

export async function buildProjectExport(
  selection: EgressProjectSelection,
  options: EgressOptions,
  deps: BuildProjectExportDeps,
): Promise<BuildProjectExportResult> {
  const fetchSidecar = deps.fetchSidecar ?? fetchSourceSidecar
  const fetchRawSource = deps.fetchRawSource ?? fetchRawOriginalSource
  const fetchInjectedText = deps.fetchInjectedText ?? fetchInjectedSourceText
  const assembleAudio = deps.assembleAudio ?? assembleAudioEntries
  const fetchAudioBytes = deps.fetchAudioBytes ?? defaultFetchAudioBytes(deps.getToken)
  const decodeAudio = deps.decodeAudio ?? defaultDecodeAudio
  // Sidecar injectors dynamic-import by default, like ExportDialog — the
  // docx/pptx/idml engines are heavy and most egress runs never need them.
  const exportDocxFn: SidecarInjector =
    deps.exportDocxFn ??
    (async (raw, cells) => (await import("@/lib/export/exporters/docx")).exportDocx(raw, cells))
  const exportPptxFn: SidecarInjector =
    deps.exportPptxFn ??
    (async (raw, cells) => (await import("@/lib/export/exporters/pptx")).exportPptx(raw, cells))
  const exportIdmlFn: SidecarInjector =
    deps.exportIdmlFn ??
    (async (raw, cells) => (await import("@/lib/export/exporters/idml")).exportIdml(raw, cells))

  const throwIfAborted = (): void => {
    if (deps.signal?.aborted) {
      const reason: unknown = deps.signal.reason
      throw reason ?? new DOMException("Aborted", "AbortError")
    }
  }
  /** Aborts must propagate (cancel the run), everything else becomes a skip. */
  const rethrowIfAborted = (err: unknown): void => {
    if (deps.signal?.aborted) throw err
    if (err instanceof DOMException && err.name === "AbortError") throw err
  }

  const entries: EgressZipEntry[] = []
  const errors: string[] = []
  /** Fix-9 classifier: 404/403 skips are stable project states (no sidecar,
   *  org policy: `stableSourceOutcome`); anything else could succeed on
   *  retry, so a zip containing it must not be cached (see
   *  BuildProjectExportResult). */
  let hadTransientFailures = false
  // AQU-2488 (fourth review, Nov 10): what the export route answered, by file.
  const access = new Map<string, SourceExportOutcome>()
  const fileReports = new Map<string, EgressFileReport>()
  for (const file of selection.files) {
    fileReports.set(file.id, { fileId: file.id, fileName: file.name, entries: [], skipped: [] })
  }
  const reportFor = (file: EgressFileRef): EgressFileReport => fileReports.get(file.id)!

  // Path dedupe within the project — same _2/_3 convention as audio-assembly.
  // AQU-2488 (review, Nov 9): blind to case and to how accents are encoded,
  // as macOS and Windows are when the zip is unpacked.
  const usedPaths = new Map<string, number>()
  const claimPath = (path: string): string => {
    const key = entryKey(path)
    const seen = usedPaths.get(key) ?? 0
    usedPaths.set(key, seen + 1)
    if (seen === 0) return path
    const dot = path.lastIndexOf(".")
    const slash = path.lastIndexOf("/")
    return dot > slash
      ? `${path.slice(0, dot)}_${seen + 1}${path.slice(dot)}`
      : `${path}_${seen + 1}`
  }
  const pushEntry = (report: EgressFileReport, path: string, data: EgressZipEntry["data"]): void => {
    const claimed = claimPath(path)
    entries.push({ path: claimed, data })
    report.entries.push(claimed)
  }

  const audioMode: AudioAssemblyMode | null =
    options.audioMode === "none" ? null : options.audioMode
  const wantText = options.textMode !== "none"

  // AQU-2488 (third review, Nov 10): the lines the probe read, where it kept them.
  const { listing: getAudioListing, cells: loadCells } = unitLoaders(selection, deps, "build")

  const lanes = wantText || audioMode !== null ? options.lanes : []
  const unitTotal = lanes.length * selection.files.length
  let textDone = 0
  let audioDone = 0

  const units: Array<{ lane: string; file: EgressFileRef }> = []
  for (const lane of lanes) {
    for (const file of selection.files) units.push({ lane, file })
  }

  // AQU-2488 (second review, Nov 9): EACH FILE'S AUDIO IS A FOLDER OF ITS
  // OWN. Two files whose names make the same folder ("Sermon 12.vtt" and
  // "Sermon 12.srt"; "Intro" and "intro", one folder once unpacked) used to
  // share it, and the second file's entries were renamed one by one
  // (`manifest_2.csv`, `…_2.wav`) after its list was written, so its list
  // named the first file's recordings. The second file's folder is
  // `Sermon-12_2/` instead, chosen in the order the files are listed, blind to
  // case and accents (`entryKey`), so nothing inside a folder is renamed.
  const audioFolderOf = new Map<string, string>()
  for (const lane of lanes) {
    const used = new Set<string>()
    for (const file of selection.files) {
      const base = fileBaseSlug(file.name)
      let folder = base
      for (let n = 2; used.has(entryKey(folder)); n++) folder = `${base}_${n}`
      used.add(entryKey(folder))
      audioFolderOf.set(audioListingKey(file.id, lane), folder)
    }
  }

  // Fetches run FILE_LANE_FETCH_CONCURRENCY at a time. Outcomes stay in
  // lane/file order and are committed afterwards so path dedupe and archive
  // entry order match the sequential walk.
  const outcomes = await mapWithConcurrency(units, FILE_LANE_FETCH_CONCURRENCY, async ({ lane, file }) => {
    throwIfAborted()
    const { laneSlug } = laneOf(selection, lane)
    const fileBase = fileBaseSlug(file.name)
    const outcome: FileLaneOutcome = {
      file,
      digest: "",
      notes: [],
      textEntries: [],
      textSkips: [],
      textTransient: false,
      audioEntries: [],
      audioSkips: [],
      audioTransient: false,
    }

    // Cells load lazily and once per (lane, file): usfm-only text runs never
    // pay for them; text + audio share one load.
    const getCells = loadCells(file, lane)
    // AQU-2488 (second review, Nov 9): what this unit is written from, for
    // the cache key; a part that could not be read leaves it unreadable.
    let textInputs: TextUnitInputs | null = null
    let audioInputs: AudioUnitInputs | null = null
    let unreadable = false

    if (wantText) {
      const { plan, note } = textPlanOf(options, file)
      if (note) outcome.notes.push(note)
      const path = `${laneSlug}/${fileBase}.${plan.ext}`
      try {
        textInputs = await textUnitInputs(selection, plan, lane, getCells)
        if (plan.kind === "usfm") {
          const text = await fetchInjectedText({
            projectId: selection.projectId,
            fileId: file.id,
            getToken: deps.getToken,
            targetLang: lane || undefined,
          })
          access.set(file.id, "allowed")
          outcome.textEntries.push({ path, data: text })
        } else if (plan.kind === "sidecar") {
          const raw = await fetchSidecar({
            projectId: selection.projectId,
            fileId: file.id,
            getToken: deps.getToken,
            targetLang: lane || undefined,
          })
          access.set(file.id, "allowed")
          const inject =
            plan.format === "docx" ? exportDocxFn : plan.format === "pptx" ? exportPptxFn : exportIdmlFn
          const result = await inject(raw, textInputs.cells!)
          outcome.textEntries.push({ path, data: result.blob })
        } else if (plan.kind === "vtt") {
          outcome.textEntries.push({ path, data: exportVttStructured(textInputs.cells!) })
        } else {
          const blob = exportFileCells(textInputs.cells!, plan.format, textInputs.sourceLanguage, textInputs.laneLang)
          outcome.textEntries.push({ path, data: blob })
        }
      } catch (err) {
        rethrowIfAborted(err)
        // AQU-2488 (third review, Nov 10): only a failure that could go the
        // other way next time leaves the unit unreadable. A document with no
        // original package stored (404) or one the organization's policy
        // blocks (403) is skipped the same way on every run, so the cache
        // replays it; it used to be rebuilt, audio and all, on every run.
        // AQU-2488 (fourth review, Nov 10): …until that answer changes: it is
        // in the key (`asksExportRoute`).
        const stable = stableSourceOutcome(err)
        if (stable) access.set(file.id, stable)
        else {
          unreadable = true
          outcome.textTransient = true
        }
        outcome.textSkips.push({
          scope: `${file.name} (${laneSlug})`,
          reason: sourceFetchReason(err),
        })
      }
      textDone++
      deps.onProgress?.("text", textDone, unitTotal)
    }

    if (audioMode !== null) {
      try {
        const [bareCells, listing] = await Promise.all([getCells(), getAudioListing(file, lane)])
        audioInputs = audioUnitInputs({ selection, options, deps, file, lane, cells: bareCells, listing })
        const result = await assembleAudio({ ...audioInputs, fetchBytes: fetchAudioBytes, decode: decodeAudio, signal: deps.signal })
        // AQU-1862: one heap sample per file×lane while the mem sampler runs
        // (window.startMemSampler()), carrying what the assembler retained —
        // the number the "peak memory stays bounded" check records.
        memMark(
          `egress audio ${fileBase}/${laneSlug} peak pcm ${(result.peakPcmBytes / 1048576).toFixed(1)}MB` +
            ` stored ${((result.peakStoredBytes ?? 0) / 1048576).toFixed(1)}MB`,
        )
        const folder = audioFolderOf.get(audioListingKey(file.id, lane)) ?? fileBase
        for (const e of result.entries) {
          outcome.audioEntries.push({ path: `audio/${laneSlug}/${folder}/${e.name}`, data: e.data })
        }
        const allSilent =
          result.entries.length === 0 &&
          result.skipped.length > 0 &&
          result.skipped.every((s) => s.reason === "no audio")
        if (allSilent) {
          // Collapse the per-cell "no audio" noise for audio-less files.
          outcome.audioSkips.push({
            scope: `${file.name} (audio, ${laneSlug})`,
            reason: "no audio on this file",
          })
        } else {
          for (const s of result.skipped) {
            outcome.audioSkips.push({ scope: `cell ${s.cellId} (audio, ${laneSlug})`, reason: s.reason })
          }
        }
        // Per-clip fetch/decode failures inside the assembler surface as
        // "audio failed: …" skips (its failReason) — retryable, so they
        // must poison the cache like any other transient failure.
        if (result.skipped.some((s) => s.reason.startsWith("audio failed:"))) {
          outcome.audioTransient = true
        }
      } catch (err) {
        rethrowIfAborted(err)
        unreadable = true
        // Listing fetch / cell load / assembly crashes are all retryable.
        outcome.audioTransient = true
        outcome.audioSkips.push({
          scope: `${file.name} (audio, ${laneSlug})`,
          reason: err instanceof Error ? err.message : String(err),
        })
      }
      audioDone++
      deps.onProgress?.("audio", audioDone, unitTotal)
    }

    outcome.digest = unreadable ? unreadableInputs(file.id, lane) : await unitDigest(lane, file, textInputs, audioInputs)
    return outcome
  })

  for (const outcome of outcomes) {
    const report = reportFor(outcome.file)
    if (outcome.notes.length > 0) {
      ;(report.notes ??= []).push(...outcome.notes)
    }
    for (const entry of outcome.textEntries) pushEntry(report, entry.path, entry.data)
    report.skipped.push(...outcome.textSkips)
    if (outcome.textTransient) hadTransientFailures = true
    for (const entry of outcome.audioEntries) pushEntry(report, entry.path, entry.data)
    report.skipped.push(...outcome.audioSkips)
    if (outcome.audioTransient) hadTransientFailures = true
  }

  // Source documents once per file, not per lane — the raw upload bytes are
  // lane-independent.
  if (options.includeSourceDocs) {
    for (const file of selection.files) {
      throwIfAborted()
      const report = reportFor(file)
      try {
        const fetchArgs = {
          projectId: selection.projectId,
          fileId: file.id,
          getToken: deps.getToken,
        }
        if (!SIDECAR_FILE_TYPES.has(file.type)) {
          // AQU-907: ?mode=raw returns the byte-exact original upload. A
          // sync-worker that predates the mode ignores the param and injects
          // current default-lane translations into USFM — the manifest must
          // say so rather than present the entry as the original.
          // AQU-1472: plain text now exports translated too, so every
          // non-Office file asks for raw mode; the route decides by its stored
          // format, which need not match `file.type`.
          const { bytes, rawOriginal } = await fetchRawSource(fetchArgs)
          access.set(file.id, "allowed")
          pushEntry(report, `source-documents/${egressSlug(file.name, "file")}`, bytes)
          if (!rawOriginal && file.type === "usfm") {
            ;(report.notes ??= []).push(
              "source document is the original USFM re-serialized with current default-lane translations injected — the server does not support raw mode yet",
            )
          }
        } else {
          const raw = await fetchSidecar(fetchArgs)
          access.set(file.id, "allowed")
          pushEntry(report, `source-documents/${egressSlug(file.name, "file")}`, raw)
        }
      } catch (err) {
        rethrowIfAborted(err)
        const stable = stableSourceOutcome(err)
        if (stable) access.set(file.id, stable)
        else hadTransientFailures = true
        report.skipped.push({
          scope: `${file.name} (source document)`,
          reason: sourceFetchReason(err),
        })
      }
    }
  }

  const report: EgressProjectReport = {
    projectId: selection.projectId,
    projectName: selection.projectName,
    freshnessKey: deps.freshnessKey,
    fromCache: false,
    files: selection.files.map((f) => fileReports.get(f.id)!),
    errors,
  }
  return { entries, report, hadTransientFailures, inputsDigest: await projectDigest(outcomes.map((o) => o.digest), access) }
}

/**
 * The per-unit reads every part of an export shares: a (file, lane)'s lines,
 * once per unit, and its takes' listing, once per (file, lane) for the run.
 *
 * AQU-2488 (third review, Nov 10): for the cache key's probe, each unit's
 * lines are kept as they are read (`deps.linesRead`); for the build, a unit's
 * kept lines are taken instead of read again.
 */
function unitLoaders(selection: EgressProjectSelection, deps: BuildProjectExportDeps, role: "probe" | "build"): {
  cells: (file: EgressFileRef, lane: string) => () => Promise<CellData[]>
  listing: (file: EgressFileRef, lane: string) => Promise<FileAudioAttachmentsResponse>
} {
  const loadCellFiles = deps.loadCellFiles ?? loadProjectCellFiles
  const fetchAudioAttachments = deps.fetchAudioAttachments ?? fetchFileAudioAttachments
  // Cells from loadProjectCellFiles NEVER carry attachments/selected slots
  // (buildCellData doesn't populate them — the workspace merges the per-file
  // audio read separately), so audio modes must fetch the listings and fold
  // them in with mergeCellsWithAudio or every cell reads as "no audio".
  //
  // AQU-1591: memoized per (file, LANE), not per file. Listings used to be
  // lane-independent because `cell_audio` had no lane at all — one listing
  // served every unit, which meant a three-language export wrote the same takes
  // into `audio/fra/`, `audio/swh/` and `audio/por/` whoever had voiced them.
  // A take belongs to one lane now, so each unit reads its own, and the shared
  // programme audio comes back in all of them (the read always returns
  // `role = 'source'`). Pre-fetched ones from the orchestrator (its freshness
  // digest) are reused under the same key, not fetched twice.
  const listingByFileLane = new Map<string, Promise<FileAudioAttachmentsResponse>>()
  const listing = (file: EgressFileRef, lane: string): Promise<FileAudioAttachmentsResponse> => {
    const key = audioListingKey(file.id, lane)
    let promise = listingByFileLane.get(key)
    if (!promise) {
      const prefetched = deps.audioListings?.get(key)
      promise = prefetched
        ? Promise.resolve(prefetched)
        : (async () => {
            const token = await deps.getToken(file.id)
            if (!token) throw new Error(`Couldn't get a read token for ${file.name}.`)
            return fetchAudioAttachments(selection.projectId, file.id, token, lane)
          })()
      listingByFileLane.set(key, promise)
    }
    return promise
  }
  const cells = (file: EgressFileRef, lane: string) => {
    let cellsPromise: Promise<CellData[]> | null = null
    return (): Promise<CellData[]> => {
      if (!cellsPromise) {
        const kept = role === "build" ? deps.linesRead?.take(file.id, lane) : undefined
        cellsPromise = kept
          ? Promise.resolve(kept)
          : loadCellFiles({ projectId: selection.projectId, projectFiles: [file], getToken: deps.getToken, lane }).then(([loaded]) => {
              if (role === "probe") deps.linesRead?.keep(file.id, lane, loaded.cells)
              return loaded.cells
            })
      }
      return cellsPromise
    }
  }
  return { cells, listing }
}

/** A unit's text inputs: its plan, its languages, and its lines when the
 *  text is made from them here. */
async function textUnitInputs(
  selection: EgressProjectSelection,
  plan: NativeTextPlan,
  lane: string,
  getCells: () => Promise<CellData[]>,
): Promise<TextUnitInputs> {
  return {
    plan,
    sourceLanguage: selection.sourceLanguage || "und",
    laneLang: laneOf(selection, lane).laneLang,
    // USFM is made by the server from what it holds (the files listing's
    // counters and last edit time say when that changed).
    cells: plan.kind === "usfm" ? null : await getCells(),
  }
}

/**
 * AQU-2488 (second review, Nov 9): THE CACHE KEY'S DIGEST OF EVERYTHING AN
 * EXPORT IS BUILT FROM — every (file, lane) unit's lines and takes as the
 * build will read them, put together by the same functions the build uses
 * (`textUnitInputs`, `audioUnitInputs`). So a line moved on the timeline, a
 * character given to a line, a line's timing in one language, an empty line's
 * room, a hidden line, a chapter's references, and anything later added to
 * what the export reads, all move the key; nothing is picked by hand.
 *
 * It costs one read of each unit's lines before the cache is asked. Units are
 * read a few at a time. AQU-2488 (third review, Nov 10): each unit's lines are
 * kept for the build in `deps.linesRead` when it is given (`LinesReadOnce`,
 * bounded), so a project that does not replay is built from the lines read
 * here, not read twice; past that bound only the digests are kept and the
 * build reads those units again. A unit that cannot be read gives a digest no
 * good build has: the cache is not replayed for it. AQU-2488 (fourth review,
 * Nov 10): and what the export route answers for each file it is asked for
 * (`asksExportRoute`), one light request per file.
 */
export async function projectInputsDigest(
  selection: EgressProjectSelection,
  options: EgressOptions,
  deps: BuildProjectExportDeps,
): Promise<string> {
  const audioMode = options.audioMode === "none" ? null : options.audioMode
  const wantText = options.textMode !== "none"
  const lanes = wantText || audioMode !== null ? options.lanes : []
  const units = lanes.flatMap((lane) => selection.files.map((file) => ({ lane, file })))
  const { listing, cells: loadCells } = unitLoaders(selection, deps, "probe")
  const digests = await mapWithConcurrency(units, FILE_LANE_FETCH_CONCURRENCY, async ({ lane, file }) => {
    if (deps.signal?.aborted) throw (deps.signal.reason as unknown) ?? new DOMException("Aborted", "AbortError")
    const getCells = loadCells(file, lane)
    try {
      const text = wantText ? await textUnitInputs(selection, textPlanOf(options, file).plan, lane, getCells) : null
      const audio = audioMode
        ? audioUnitInputs({ selection, options, deps, file, lane, cells: await getCells(), listing: await listing(file, lane) })
        : null
      return await unitDigest(lane, file, text, audio)
    } catch (err) {
      if (deps.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) throw err
      return unreadableInputs(file.id, lane)
    }
  })
  // What the export route answers for each file it is asked for, the body
  // let go unread; a failure that could go the other way is no answer.
  const fetchOutcome = deps.fetchSourceOutcome ?? sourceExportOutcome
  const asked = selection.files.filter((file) => asksExportRoute(options, file, lanes))
  const answers = await mapWithConcurrency(asked, FILE_LANE_FETCH_CONCURRENCY, async (file) => {
    try {
      return [file.id, await fetchOutcome({ projectId: selection.projectId, fileId: file.id, getToken: deps.getToken })] as const
    } catch (err) {
      if (deps.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) throw err
      return [file.id, "unreadable"] as const
    }
  })
  return projectDigest(digests, new Map(answers))
}
