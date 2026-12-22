// Attach media to an EXISTING time-ordered file (media-lens empty state).
//
// The Import dialog can't do this — `emitMediaFile` always creates a NEW
// time-ordered file — so a subtitle file (VTT/SRT) had no way to get its
// clip into the media layer. Two paths:
//   • upload a local audio/video file: bytes go to R2 once and become ONE
//     line over the whole recording (AQU-2426: split later, by choice, with
//     Split into lines…). A caller that already found the speech (a linked
//     video's own sound) still gets its segments, each attaching the shared
//     clip with a trim window (the importer's and diarization's shape);
//   • link a media URL: the clip stays at its source and playback streams it —
//     only timing/metadata is captured, nothing is copied into project storage.

import { protectDesktopWork } from "@/lib/offline/update-work"
import { v7 as uuidv7 } from "uuid"
import { mediaSegmentSpecsFromSpeech, wholeRecordingSpecs } from "@/lib/import"
import { recordMediaImportSeed, buildMediaSeedCells } from "@/lib/audio/auto-transcribe"
import { buildAudioId, deleteCellAudio, MAX_AUDIO_OBJECT_BYTES, uploadCellAudio } from "@/lib/audio/upload"
import type { MultipartUploadProgress } from "@/lib/audio/multipart-upload"
import { weakNetworkPartRequest } from "@/lib/audio/part-request"
import { keepForTranscription } from "@/lib/audio/transcribe-on-import"
import { mediaFileTooLargeMessage } from "@/lib/audio/media-limit"
import { emitCellAudioAttach, emitSourceCellCreate, InsufficientRoleError } from "@/lib/sync/events-emit"
import { getCqrsOutboxBridge } from "@/lib/sync/cqrs-bridge"
import { canAttachSourceAudio, SOURCE_AUDIO_ATTACH_FLOOR } from "@/lib/sync/role-policy"
import { primeSharedClipPcm } from "@/lib/audio/shared-clip-pcm"
import { importedMediaType } from "@/lib/import/media-picture"
import { detectFileType } from "@/lib/parsers/types"

/** A line the recording became, and the event that made it (decision 11:
 *  the caller records "Make lines from a recording" as an Undo step). */
export interface MadeLine { cellId: string; eventId: string }

export interface AttachMediaContext {
  projectId: string
  /** The existing time-ordered file receiving the media segments. */
  fileId: string
  author: string
  /** Mints a sync-token scoped to (projectId, fileId). */
  getToken: (fileId: string) => Promise<string | null>
}

export interface AttachMediaFileOptions {
  /** AQU-1681: speech already found in this clip (a linked video's sound is
   *  analysed while it is fetched). Given, the clip is not decoded again —
   *  and with its 16 kHz PCM, not even to transcribe the rows. */
  analysis?: {
    segments: readonly { startMs: number; endMs: number }[]
    durationMs: number
    pcm16k?: Float32Array
  }
  /** Cancels the upload. Once the bytes are stored the rows go in regardless:
   *  a half-made set of rows is worse than a finished one. */
  signal?: AbortSignal
  /** Called as the stored copy is uploaded, then as the rows are made. */
  onPhase?: (phase: "save" | "rows") => void
  /** AQU-2837: a big file's upload, part by part: bytes sent, speed, time
   *  left, and whether it is waiting for the connection. */
  onUploadProgress?: (progress: MultipartUploadProgress) => void
  /** The file has no film yet, so a video's picture becomes its film, as an
   *  Upload files import's does: the result's `film` is the stored upload,
   *  for the caller to set as the file's film. Off when a film is already
   *  linked: a recording added beside it never replaces it. */
  keepPicture?: boolean
  /**
   * AQU-2426: nothing brought in is cut or transcribed on its own. "whole"
   * (the default) makes one line over the whole recording; "transcribe" does
   * the same and leaves a seed for the workspace to find the lines from the
   * words (Import and transcribe…).
   */
  mode?: "whole" | "transcribe"
}

/**
 * Upload a local clip's bytes and append its media segments to the file.
 * Caller flushes the outbox and revalidates cells afterwards (diarize pattern).
 */
export const attachMediaFileToTimeline = protectDesktopWork(async function attachMediaFileToTimeline(
  file: File,
  ctx: AttachMediaContext,
  opts: AttachMediaFileOptions = {},
): Promise<{ segments: number; lines: MadeLine[]; film?: string }> {
  assertMayAttachSourceAudio()
  if (file.size > MAX_AUDIO_OBJECT_BYTES) throw new Error(mediaFileTooLargeMessage(file.name))
  const { durationMs, specs } = opts.analysis
    ? {
        durationMs: opts.analysis.durationMs,
        specs: mediaSegmentSpecsFromSpeech(opts.analysis.segments, opts.analysis.durationMs),
      }
    : await wholeRecordingSpecs(file)

  const ext = (file.name.split(".").pop() || "bin").toLowerCase()
  const audioId = buildAudioId(ctx.fileId)
  opts.onPhase?.("save")
  const upload = await uploadCellAudio({
    projectId: ctx.projectId,
    fileId: ctx.fileId,
    audioId,
    ext,
    blob: file,
    getSyncToken: (_p, f) => ctx.getToken(f),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.onUploadProgress ? { onProgress: opts.onUploadProgress } : {}),
    request: weakNetworkPartRequest,
  })
  // AQU-2837: Import and transcribe… reads it straight back: kept on this
  // device so it is never downloaded again.
  if (opts.mode === "transcribe" && !opts.analysis?.pcm16k) await keepForTranscription(file, upload, durationMs)
  opts.onPhase?.("rows")
  // Keyed the way transcription names a shared clip: its stored object.
  if (opts.analysis?.pcm16k) primeSharedClipPcm(`${upload.audioId}.${upload.ext}`, opts.analysis.pcm16k)

  const lines: MadeLine[] = []
  try {
    let prevCellId: string | null = null
    for (const [i, s] of specs.entries()) {
      const eventId = await emitSourceCellCreate({
        projectId: ctx.projectId,
        fileId: ctx.fileId,
        cellId: s.cellId,
        anchorCellId: prevCellId,
        value: file.name,
        medium: "media",
        sequenceIndex: i,
        ...(s.startMs !== undefined && s.endMs !== undefined ? { startMs: s.startMs, endMs: s.endMs } : {}),
        author: ctx.author,
      })
      await emitCellAudioAttach({
        projectId: ctx.projectId,
        fileId: ctx.fileId,
        cellId: s.cellId,
        audioId: upload.audioId,
        url: upload.url,
        slot: "recording",
        ...(file.type ? { mimeType: file.type } : {}),
        ...(durationMs !== undefined ? { durationMs: Math.round(durationMs) } : {}),
        ...(s.trimStartMs !== undefined && s.trimEndMs !== undefined
          ? { trimStartMs: s.trimStartMs, trimEndMs: s.trimEndMs }
          : {}),
        audioOrigin: "attach", // AQU-1572
        surface: "timeline",
        // AQU-1565 follow-up: this clip is the file's own recording, shared by
        // every row, not somebody's dub of one line. Without the role the
        // server stored it as a dub, which put a mic on every row and read the
        // whole file as "recorded".
        role: "source",
        author: ctx.author,
      })
      lines.push({ cellId: s.cellId, eventId })
      prevCellId = s.cellId
    }
  } catch (err) {
    // The bytes landed but an event failed → clean up the orphan blob.
    // AQU-2837: the stored name, which a resumed upload keeps from before.
    await deleteCellAudio({
      projectId: ctx.projectId,
      fileId: ctx.fileId,
      audioId: upload.audioId,
      ext,
      getSyncToken: (_p, f) => ctx.getToken(f),
    })
    throw err
  }

  // AQU-2426: only Import and transcribe… seeds the run that finds the lines
  // from the words (consumed by the workspace after its flush + revalidate).
  // NOTE this flow attaches WITHOUT the `.ext` suffix on audioId — the seed
  // mirrors exactly what it emitted.
  if (opts.mode === "transcribe") recordMediaImportSeed({
    fileId: ctx.fileId,
    cells: buildMediaSeedCells({
      fileId: ctx.fileId,
      fileName: file.name,
      specs,
      audioId: upload.audioId,
      url: upload.url,
      ...(durationMs !== undefined ? { durationMs } : {}),
    }),
  })

  // A video dropped on an empty file kept only its sound, and its picture was
  // lost. Its picture is the same stored upload, as an imported film's is.
  const typeFromName = detectFileType(file.name)
  const film = opts.keepPicture && typeFromName && (await importedMediaType(file, typeFromName)) === "video"
    ? upload.url : undefined
  return { segments: specs.length, lines, ...(film ? { film } : {}) }
})

/**
 * Attach a remote clip by URL as one whole-clip media segment. Duration is
 * probed up front (timing is required on timeline media segments); the URL is
 * stored as the attachment source and playback streams from it.
 */
export async function attachMediaUrlToTimeline(
  url: string,
  ctx: AttachMediaContext,
): Promise<{ durationMs: number; lines: MadeLine[] }> {
  assertMayAttachSourceAudio()
  const trimmed = url.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error("That doesn't look like a valid URL.")
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http(s) media URLs can be attached.")
  }

  const durationMs = await probeRemoteMediaDurationMs(trimmed)

  const cellId = uuidv7()
  const eventId = await emitSourceCellCreate({
    projectId: ctx.projectId,
    fileId: ctx.fileId,
    cellId,
    anchorCellId: null,
    value: mediaNameFromUrl(trimmed),
    medium: "media",
    sequenceIndex: 0,
    startMs: 0,
    endMs: Math.round(durationMs),
    author: ctx.author,
  })
  await emitCellAudioAttach({
    projectId: ctx.projectId,
    fileId: ctx.fileId,
    cellId,
    audioId: buildAudioId(ctx.fileId),
    url: trimmed,
    slot: "recording",
    durationMs: Math.round(durationMs),
    audioOrigin: "attach", // AQU-1572
    surface: "timeline",
    // AQU-1565 follow-up: the file's own recording, not a dub (see above).
    role: "source",
    author: ctx.author,
  })

  return { durationMs, lines: [{ cellId, eventId }] }
}

/**
 * Refuse BEFORE anything is uploaded or emitted. The attach events would be
 * refused below Project Lead anyway (`emitCellAudioAttach`), but by then the
 * rows would already be queued and the bytes uploaded, leaving rows with no
 * audio behind them. The UI only offers these actions at that rank; this is
 * the backstop for any other caller.
 */
function assertMayAttachSourceAudio(): void {
  const bridge = getCqrsOutboxBridge()
  const roleLevel = bridge?.roleLevel ?? null
  if (!canAttachSourceAudio(roleLevel)) {
    throw new InsufficientRoleError("cell.audio.attach", roleLevel ?? 0, SOURCE_AUDIO_ATTACH_FLOOR)
  }
  // AQU-2682: the server also needs access to every language. Only its yes
  // lets the attach start; "not answered yet" is refused like a no.
  if (bridge && bridge.sourceAudioCoversEveryLanguage !== undefined && bridge.sourceAudioCoversEveryLanguage !== true) {
    throw new SourceAudioLanguageError(bridge.sourceAudioCoversEveryLanguage === null)
  }
}

/**
 * AQU-2682: source audio refused because the person's access does not cover
 * every language (or the server has not said yet). The workspace withholds
 * the actions in that case, so this is the backstop for any other caller.
 */
export class SourceAudioLanguageError extends Error {
  readonly pending: boolean
  constructor(pending: boolean) {
    super(
      pending
        ? "Still checking your access. Try again in a moment."
        : "Adding this file's recording needs access to every language in this project.",
    )
    this.name = "SourceAudioLanguageError"
    this.pending = pending
  }
}

/** Display name for a URL-attached clip: the path's basename, else the host. */
export function mediaNameFromUrl(url: string): string {
  try {
    const u = new URL(url)
    const base = u.pathname.split("/").filter(Boolean).pop()
    return base ? decodeURIComponent(base) : u.hostname
  } catch {
    return url
  }
}

const PROBE_TIMEOUT_MS = 30_000

/**
 * Probe a remote clip's duration by streaming just its metadata through a
 * detached media element (no CORS needed for playback/metadata). Rejects when
 * metadata can't load or the source has no finite duration (live stream) —
 * page URLs (YouTube etc.) fail here too; only direct media links work.
 */
export function probeRemoteMediaDurationMs(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const el = document.createElement("video")
    let settled = false
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      el.removeAttribute("src")
      fn()
    }
    const timer = setTimeout(
      () => settle(() => reject(new Error("Timed out loading media metadata from that URL."))),
      PROBE_TIMEOUT_MS,
    )
    el.preload = "metadata"
    el.onloadedmetadata = () => {
      const sec = el.duration
      if (Number.isFinite(sec) && sec > 0) settle(() => resolve(sec * 1000))
      else settle(() => reject(new Error("That media source has no fixed duration (is it a live stream?).")))
    }
    el.onerror = () =>
      settle(() =>
        reject(new Error("Couldn't load media from that URL — check it's a direct link to an audio/video file.")),
      )
    el.src = url
  })
}
