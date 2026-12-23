// Fast source-import upload path (pairs with sync-worker's `POST /import`).
//
// A fresh source file (eBible = ~31k cells, USFM books, DOCX, …) is a genesis
// import: one file.create plus N chained source.cell.create events. Rather than
// dripping them through the outbox at 100-per-5s (minutes, and silent on
// failure), we stream them straight to the server's bulk endpoint in large
// chunks with visible progress. The endpoint writes events + projection rows in
// one shot per chunk (no per-event round trip), and is idempotent (INSERT OR
// IGNORE / upsert), so a failed chunk can be retried by re-running the import.
//
// The outbox remains the path for incremental edits (target commits,
// validations); only the initial bulk source load uses this.

import { EXTENSION_DATA_ROLE } from "../../../shared/tools/file-extension"
import { syncWorkerHttpOrigin } from "./sync-worker-url"
import { enqueueOutboxEvents } from "./outbox"
import { assertSourceUploadSize, sha256Hex, uploadSourceOriginal } from "./source-upload"
import { postFileRevision, type FileRevisionResult, type RevisionImport } from "./revision-import"
import {
  completeImportSession,
  recordLandedChunk,
  recordOriginalUploaded,
  releaseImportSession,
  type ImportSessionRecord,
} from "./import-session"
import { v7 as uuidv7 } from "uuid"
import { t } from "../i18n/standalone"
import type { CaptionRowsPromotion, ImportedTrackPublication } from "../../../shared/timeline-import"
import {
  MAX_IMPORT_REQUEST_BODY_BYTES,
  sourceArtifactDescriptor,
  utf8ByteLength,
  type SourceArtifactFormat,
} from "../../../shared/import-contract"
import { LocalizedError, ServerMessageError } from "@/lib/errors/localized-error"

/** Cells per HTTP request, when they are small. The worker turns each chunk
 *  into bounded multi-row Postgres inserts. A chunk also stops once its JSON
 *  nears half the server body cap: an InDesign file's per-character tracking
 *  makes 1,500 cells larger than that cap, and the route refuses the whole
 *  request before reading it. */
const CHUNK = 1500
const CHUNK_BODY_BUDGET = Math.floor(MAX_IMPORT_REQUEST_BODY_BYTES / 2)

/**
 * Where each upload request starts. The first request is always cell 0, even
 * for an empty file, so file.create has somewhere to travel. A later request
 * starts when the previous one is full: `maxCells` rows, or `maxBytes` of the
 * JSON those rows and their paired targets will occupy. One cell that is
 * itself over the byte budget still goes alone — a single cell is capped
 * elsewhere, and dropping it would leave a hole in the file.
 */
export function importChunkStarts(
  cells: readonly BulkImportCell[],
  targets: readonly TargetCommit[] = [],
  limits: { maxCells: number; maxBytes: number } = { maxCells: CHUNK, maxBytes: CHUNK_BODY_BUDGET },
): number[] {
  if (cells.length === 0) return [0]
  const targetByParent = new Map(targets.map((target) => [target.parentId, target]))
  const starts = [0]
  let bytes = 0
  let count = 0
  for (let index = 0; index < cells.length; index++) {
    const cell = cells[index]!
    const target = targetByParent.get(cell.id)
    const size = utf8ByteLength(JSON.stringify(cell))
      + (target ? utf8ByteLength(JSON.stringify(target)) : 0)
      + 1
    if (count > 0 && (count >= limits.maxCells || bytes + size > limits.maxBytes)) {
      starts.push(index)
      bytes = 0
      count = 0
    }
    bytes += size
    count += 1
  }
  return starts
}

/** The chunking a resumable session's recorded offsets are relative to
 *  (`src/lib/sync/import-session.ts`). */
export const BULK_IMPORT_CHUNK = CHUNK
const IMPORT_ATTEMPTS = 3
const IMPORT_RETRY_DELAYS_MS = [200, 800] as const

function isRetryableImportStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

async function waitForImportRetry(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error("Import cancelled")
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timeout)
      reject(new Error("Import cancelled"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export interface BulkImportCell {
  /** Client-minted event id (UUIDv7); becomes the cell's chain head. */
  id: string
  cellId: string
  anchorCellId: string | null
  value: string
  valueHtml?: string
  type?: string
  canonicalRef?: string
  /** Cue start/end in milliseconds (subtitle import). Persisted to the cells
   *  projection so VTT/character export survives reload. */
  startMs?: number
  endMs?: number
  // Timeline-segment-model (Scope A). Set at import; projected create-time.
  /** Intrinsic order key (fractional ranks allowed). */
  sequenceIndex?: number
  /** Primary content kind. Absent ⇒ 'text'. */
  medium?: "text" | "media"
  /** Supplied wording for a media segment cell (carried into virtual manifest). */
  transcription?: string
  /** D1: true on the first cell of a paragraph block. Absent/false = continuation.
   *  Drives paragraph grouping for multi-cell draft operations. */
  paragraphStart?: boolean
  /** Extensible per-cell metadata bucket (e.g. `{ attachments: [...] }` for OBS
   *  frame images). Serialized verbatim into the chunk POST body below, which
   *  the server's `/import` route projects to the `cells.metadata` JSONB column.
   *  The `source.cell.create` event payload type already allows `metadata`. */
  metadata?: Record<string, unknown>
}

export interface BulkImportFileMeta {
  /** file.create event id (UUIDv7). */
  id: string
  name: string
  fileType?: string
  role?: string
  kind?: string
  /** File-level pairing mirror of the shared cell_ids: the source file this
   *  target-side file was created against (`files.source_file_id`). */
  sourceFileId?: string
  /** The file this one hangs off (`files.anchor_file_id`). Stage 2's audio-cue
   *  sibling (role "audio-cues") is paired to its text file this way — the
   *  sibling is hidden from every file list, so the anchor is the ONLY thing
   *  that says whose timeline those cues belong to. The `/import` route has
   *  always forwarded both ids into the file.create payload and the projection
   *  has always written the columns; this type was simply never widened. */
  anchorFileId?: string
  importFormat?: string
  parserVersion?: string
  sourceLanguage?: string
  targetLanguage?: string
  sourceTextDirection?: "ltr" | "rtl"
  targetTextDirection?: "ltr" | "rtl"
  /** USFM book code (\id) — lets the server projection group/order by book. */
  bookCode?: string
  /** Timeline-segment-model order lens ('time' | 'sequence'). Stored in
   *  files.meta on the server; absent ⇒ client treats as 'sequence'. */
  orderedBy?: string
  /** Sidebar folder — "OT"/"NT" or a named collection such as a Biblica title. */
  corpusMarker?: string
  /** Versioned normalized-import summary. Per-unit locators live on cells. */
  importManifest?: object
  /** Smart Extensions apiRev 7: files.meta.extension (shared/tools/file-extension.ts). */
  extension?: Record<string, unknown>
}

export interface BulkUploadArgs {
  projectId: string
  fileId: string
  file: BulkImportFileMeta
  cells: BulkImportCell[]
  /** Raw source text for round-trip-fidelity formats (USFM). Sent with the
   *  first chunk so the worker can stash it in `file_source_blobs`. */
  rawSource?: string
  rawSourceFormat?: SourceArtifactFormat
  /** Raw binary bytes for binary formats (DOCX, PPTX). Uploaded to R2 via
   *  PUT …/files/{fileId}/source after the first chunk lands. Not bundled in
   *  the JSON payload. */
  rawBytes?: ArrayBuffer
  /** Provenance role for the preserved bytes. Defaults to source. Target-side
   * Paratext uses target while still selecting its USFM as the export skeleton. */
  artifactBindingRole?: "source" | "target" | "support"
  artifactTargetLang?: string
  updateSourceSidecar?: boolean
  artifactFidelity?: "native" | "verified-recipe" | "content-only" | "preserved-only"
  /** Optional bilingual target rows. They are committed in the same staged
   * publication as their source parents instead of appearing later via the
   * background outbox. */
  targets?: TargetCommit[]
  targetLang?: string
  /** AQU-2997: validate `targets` as they land. The server does it in the same
   * transaction as the commits, and ignores it when the importer may not
   * validate on this project. */
  validateTargets?: boolean
  /** Keep the imported file hidden after its cells and source artifact land.
   * Call `publishStagedImport` after any required secondary data (media,
   * morphology, shared package artifacts) has been persisted. */
  deferPublication?: boolean
  /** AQU-1859: the resumable session this run belongs to. When present, its
   * ids (which `projectId`/`fileId`/`file.id` must already agree with) are
   * reused instead of freshly minted, chunks it records as landed are not
   * re-sent, and it is forgotten once the upload completes — so a retry after
   * a mid-import failure finishes the SAME file instead of creating a second
   * one. Absent ⇒ a one-shot, non-resumable import (the pre-AQU-1859 path).
   * Resolve one with `resolveImportSession`. */
  session?: ImportSessionRecord
  /** AQU-2459: send the parsed units as ONE file revision instead of N
   *  `source.cell.create` rows. The first /import request still creates the
   *  file (with zero cells), the original bytes still go to R2, and the
   *  revision names that artifact's sha256. Requires `rawBytes`/`rawSource`. */
  revision?: RevisionImport
  /** Mints a sync-token scoped to (projectId, fileId). */
  getToken: (fileId: string) => Promise<string | null>
  /** Smart Extensions apiRev 7: the extension running this import (with its
   *  tool session). The server verifies it and stamps provenance on the file
   *  and every cell; it is also what lets a contributor create a data file. */
  toolOrigin?: { origin: "tool"; toolId: string; version: number; codeHash: string; session?: string }
  /** Fired after each chunk lands — drives the progress UI. */
  onProgress?: (uploaded: number, total: number) => void
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

export interface StagedAudioAttachment {
  cellId: string
  audioId: string
  url: string
  slot: "recording" | "generatedVoice"
  mimeType?: string
  voiceId?: string
  referenceAudioId?: string
  durationMs?: number
  trimStartMs?: number
  trimEndMs?: number
  timings?: { word: string; t0: number; t1: number; start: number; end: number }[]
  /** Supplied wording for a source media segment. */
  transcription?: string
  /** AQU-1565 follow-up: `"source"` for the shared programme audio an import
   *  attaches to every media row, so it is never counted as a dub. */
  role?: "dub" | "source"
}

export interface PublishStagedImportArgs {
  projectId: string
  fileId: string
  /** Retain the reveal receipt across explicit caller retries. */
  publishEventId?: string
  attachments?: StagedAudioAttachment[]
  /** Parent-scoped publication of a separate hidden caption file. */
  trackPublication?: Omit<ImportedTrackPublication, "eventId">
    & Partial<Pick<ImportedTrackPublication, "eventId">>
  /** AQU-1566: copy a staged caption file (or an attached caption track) into
   *  this linked video's own rows. Its re-genesis id is the receipt, so no
   *  reveal id is sent with it. */
  captionPromotion?: Omit<CaptionRowsPromotion, "genesisEventId">
    & Partial<Pick<CaptionRowsPromotion, "genesisEventId">>
  /** Stable uploaded clip reference; the player resolves its signed URL. */
  coreMediaUrl?: string
  /** Preview-owned picture receipt survives caller retries. */
  videoEventId?: string
  getToken: (fileId: string) => Promise<string | null>
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

export interface ReconcileImportResult {
  fileId: string
  replayed: boolean
  matched: number
  added: number
  changed: number
  unchanged: number
  /** AQU-1394: units whose source AND both neighbours are unchanged ("101%"). */
  ice: number
  /** AQU-1394: units whose source is unchanged but whose context moved ("100%"). */
  exact: number
  retainedMissing: number
  importedTargets: number
}

export interface ReconcileSourceArgs extends Omit<BulkUploadArgs, "fileId"> {
  /** Existing file whose stable units are being reconciled. */
  fileId: string
  /** Sidebar review apply. Off for the collision "Update existing" path. */
  reviewChangedSource?: boolean
  /** Clone onto fileId, then apply. sourceFileId is the untouched original. */
  fork?: boolean
  sourceFileId?: string
}

function sourceArtifactInput(args: Pick<BulkUploadArgs, "rawBytes" | "rawSource" | "rawSourceFormat">): {
  bytes?: ArrayBuffer
  format?: SourceArtifactFormat
} {
  if (args.rawBytes !== undefined && args.rawSource !== undefined) {
    throw new Error("Import source provenance is ambiguous: provide raw bytes or raw text, not both.")
  }
  const bytes = args.rawBytes
    ?? (args.rawSource !== undefined
      ? new TextEncoder().encode(args.rawSource).buffer as ArrayBuffer
      : undefined)
  const format = args.rawSourceFormat?.trim() ? args.rawSourceFormat : undefined
  if (bytes !== undefined && format === undefined) {
    throw new Error("Import source provenance is incomplete: original bytes require a source format.")
  }
  if (bytes === undefined && format !== undefined) {
    throw new Error("Import source provenance is incomplete: a source format requires original bytes.")
  }
  if (bytes) assertSourceUploadSize(bytes)
  return { bytes, format }
}

/**
 * Re-import a complete parsed file without replacing its logical cells.
 *
 * The exact original is uploaded immutably first, without changing the live
 * sidecar pointer. The reconcile transaction switches the pointer only after
 * unit matching and all projections succeed, so a failed parse/upload never
 * leaves new cells paired with an old source artifact (or vice versa).
 *
 * A fork is the exception: the destination file does not exist until reconcile
 * creates it, and the source upload refuses a missing file. The copy is written
 * first, then the original is stored against that new file.
 */
export async function reconcileSourceImport(args: ReconcileSourceArgs): Promise<ReconcileImportResult> {
  const fetchFn = args.fetchImpl ?? fetch
  let token = await args.getToken(args.fileId)
  if (!token) {
    throw new Error("Couldn't get an upload token — you may be signed out. Sign in and import again.")
  }
  if (args.signal?.aborted) throw new Error("Import cancelled")

  const fileEventId = args.file.id
  const { bytes: sourceBytes, format: sourceFormat } = sourceArtifactInput(args)
  const deferArtifact = args.fork === true
  const uploadOriginal = (updateSourceSidecar: boolean) => uploadSourceOriginal({
    projectId: args.projectId,
    fileId: args.fileId,
    artifactId: uuidv7(),
    bytes: sourceBytes!,
    format: sourceFormat!,
    artifactName: args.file.name,
    bindingRole: args.artifactBindingRole ?? "source",
    targetLang: args.artifactTargetLang,
    profileId: args.file.parserVersion?.split("@")[0],
    profileVersion: args.file.parserVersion?.split("@")[1],
    fidelity: args.artifactFidelity,
    updateSourceSidecar,
    getToken: args.getToken,
    fetchFn,
    signal: args.signal,
  })
  let uploadedArtifactId: string | undefined
  if (sourceBytes && sourceFormat && !deferArtifact) {
    const uploaded = await uploadOriginal(false)
    uploadedArtifactId = uploaded.artifactId
  }

  const url = `${syncWorkerHttpOrigin()}/import/reconcile`
  const payload = {
    projectId: args.projectId,
    fileId: args.fileId,
    file: args.file,
    cells: args.cells,
    targets: (args.targets ?? []).map((target) => ({
      ...target,
      ...(args.targetLang ? { targetLang: args.targetLang } : {}),
    })),
    ...(args.validateTargets && (args.targets?.length ?? 0) > 0 ? { validateTargets: true } : {}),
    ...(uploadedArtifactId && sourceFormat
      ? { artifactId: uploadedArtifactId, rawSourceFormat: sourceFormat }
      : {}),
    ...(args.reviewChangedSource ? { reviewChangedSource: true } : {}),
    ...(args.fork && args.sourceFileId ? { fork: true, sourceFileId: args.sourceFileId } : {}),
    clientTs: Date.now(),
  }

  let lastError: Error | null = null
  for (let attempt = 0; attempt < IMPORT_ATTEMPTS; attempt++) {
    if (args.signal?.aborted) throw new Error("Import cancelled")
    let response: Response | null = null
    try {
      response = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: args.signal,
      })
    } catch (error) {
      if (args.signal?.aborted) throw new Error("Import cancelled")
      lastError = new Error(`Re-import failed: ${error instanceof Error ? error.message : String(error)}`)
    }

    if (response) {
      if (response.ok) {
        if (deferArtifact && sourceBytes && sourceFormat) {
          await uploadOriginal(true)
        }
        args.onProgress?.(args.cells.length, args.cells.length)
        return await response.json() as ReconcileImportResult
      }
      const detail = await response.text().catch(() => "")
      lastError = new Error(
        `Re-import failed (HTTP ${response.status})${detail ? `: ${detail.slice(0, 300)}` : ""}`,
      )
      if (response.status === 401 && attempt < IMPORT_ATTEMPTS - 1) {
        const refreshed = await args.getToken(args.fileId)
        if (refreshed) {
          token = refreshed
          continue
        }
      }
      if (!isRetryableImportStatus(response.status)) throw lastError
    }
    if (attempt < IMPORT_ATTEMPTS - 1) {
      await waitForImportRetry(IMPORT_RETRY_DELAYS_MS[attempt], args.signal)
    }
  }
  // The immutable artifact remains audit-visible but unselected when this
  // fails; the old live sidecar and every existing cell remain untouched.
  throw lastError ?? new Error(`Re-import ${fileEventId} failed`)
}

/**
 * AQU-2459: the plain "Update existing" re-import as ONE file revision.
 *
 * The original is stored first without moving the source pointer (as
 * reconcile does); the revisions route then aligns the units by content,
 * writes the cells, merges the file metadata and moves the pointer in one
 * batch. A failure leaves the old cells, metadata and pointer as they were.
 */
export async function reviseSourceImport(
  args: ReconcileSourceArgs & { revision: RevisionImport },
): Promise<FileRevisionResult> {
  const fetchFn = args.fetchImpl ?? fetch
  if (args.signal?.aborted) throw new Error("Import cancelled")
  const { bytes, format } = sourceArtifactInput(args)
  if (!bytes || !format) {
    throw new Error("A revision import needs the original bytes; import the file again from its source.")
  }
  const uploaded = await uploadSourceOriginal({
    projectId: args.projectId,
    fileId: args.fileId,
    artifactId: uuidv7(),
    bytes,
    format,
    artifactName: args.file.name,
    bindingRole: args.artifactBindingRole ?? "source",
    targetLang: args.artifactTargetLang,
    profileId: args.file.parserVersion?.split("@")[0],
    profileVersion: args.file.parserVersion?.split("@")[1],
    fidelity: args.artifactFidelity,
    updateSourceSidecar: false,
    getToken: args.getToken,
    fetchFn,
    signal: args.signal,
  })
  const result = await postFileRevision({
    projectId: args.projectId,
    fileId: args.fileId,
    artifactSha256: uploaded.sha256,
    revision: args.revision,
    origin: "reimport",
    file: args.file,
    artifactId: uploaded.artifactId,
    rawSourceFormat: format,
    getToken: args.getToken,
    fetchImpl: fetchFn,
    signal: args.signal,
  })
  args.onProgress?.(args.cells.length, args.cells.length)
  return result
}

/**
 * Reveal an already-staged import. Optional media attachments are written in
 * the same worker transaction as `file.restore`, so collaborators can never
 * observe a published media file without its playable clip metadata.
 */
export interface PublishStagedImportBatchArgs {
  projectId: string
  files: Array<{ fileId: string; publishEventId?: string }>
  getToken: (fileId: string) => Promise<string | null>
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

/**
 * AQU-2459 Phase B: publish a batch of staged files in one HTTP request
 * (`POST /api/v1/projects/:projectId/import/publish-batch`), eliminating 66
 * serial publish round-trips on a whole-Bible Paratext import.
 */
export async function publishStagedImportBatch(args: PublishStagedImportBatchArgs): Promise<void> {
  if (args.files.length === 0) return
  if (args.files.length === 1) {
    return publishStagedImport({
      projectId: args.projectId,
      fileId: args.files[0].fileId,
      publishEventId: args.files[0].publishEventId,
      getToken: args.getToken,
      signal: args.signal,
      fetchImpl: args.fetchImpl,
    })
  }
  const fetchFn = args.fetchImpl ?? fetch
  let token = await args.getToken(args.files[0].fileId)
  if (!token) {
    throw new Error("Couldn't get an upload token — you may be signed out. Sign in and import again.")
  }
  const body = JSON.stringify({
    files: args.files.map((f) => ({
      fileId: f.fileId,
      publishEventId: f.publishEventId ?? uuidv7(),
    })),
    clientTs: Date.now(),
  })
  const url = `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(args.projectId)}/import/publish-batch`
  let lastError: Error | null = null

  for (let attempt = 0; attempt < IMPORT_ATTEMPTS; attempt++) {
    if (args.signal?.aborted) throw new Error("Import cancelled")
    let response: Response | null = null
    try {
      response = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body,
        signal: args.signal,
      })
    } catch (error) {
      if (args.signal?.aborted) throw new Error("Import cancelled")
      lastError = error instanceof Error ? error : new Error(String(error))
    }

    if (response) {
      if (response.ok) return
      const detail = await response.text().catch(() => "")
      lastError = new Error(
        `Batch import publication failed (HTTP ${response.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      )
      if (response.status === 401 && attempt < IMPORT_ATTEMPTS - 1) {
        const refreshed = await args.getToken(args.files[0].fileId)
        if (refreshed) {
          token = refreshed
          continue
        }
      }
      if (!isRetryableImportStatus(response.status)) throw lastError
    }

    if (attempt < IMPORT_ATTEMPTS - 1) {
      await waitForImportRetry(IMPORT_RETRY_DELAYS_MS[attempt], args.signal)
    }
  }
  throw lastError ?? new Error("Batch import publication failed")
}

export async function publishStagedImport(args: PublishStagedImportArgs): Promise<void> {
  const fetchFn = args.fetchImpl ?? fetch
  let token = await args.getToken(args.fileId)
  if (!token) {
    throw new Error("Couldn't get an upload token — you may be signed out. Sign in and import again.")
  }
  const body = JSON.stringify({
    projectId: args.projectId,
    fileId: args.fileId,
    cells: [],
    complete: true,
    ...(args.captionPromotion ? {
      captionPromotion: { ...args.captionPromotion,
        genesisEventId: args.captionPromotion.genesisEventId ?? uuidv7() },
    } : { publishEventId: args.publishEventId ?? uuidv7() }),
    ...(args.coreMediaUrl ? {
      video: { id: args.videoEventId ?? uuidv7(), coreMediaUrl: args.coreMediaUrl },
    } : {}),
    ...(args.attachments?.length ? {
      attachments: args.attachments.map((attachment) => ({ id: uuidv7(), ...attachment })),
    } : {}),
    ...(args.trackPublication ? {
      trackPublication: { ...args.trackPublication,
        eventId: args.trackPublication.eventId ?? uuidv7() },
    } : {}),
    clientTs: Date.now(),
  })
  const url = `${syncWorkerHttpOrigin()}/import`
  let lastError: Error | null = null

  for (let attempt = 0; attempt < IMPORT_ATTEMPTS; attempt++) {
    if (args.signal?.aborted) throw new Error("Import cancelled")
    let response: Response | null = null
    try {
      response = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body,
        signal: args.signal,
      })
    } catch (error) {
      if (args.signal?.aborted) throw new Error("Import cancelled")
      lastError = error instanceof Error ? error : new Error(String(error))
    }

    if (response) {
      if (response.ok) return
      const detail = await response.text().catch(() => "")
      lastError = importRefusal("Import publication failed", response.status, detail)
      if (response.status === 401 && attempt < IMPORT_ATTEMPTS - 1) {
        const refreshed = await args.getToken(args.fileId)
        if (refreshed) {
          token = refreshed
          continue
        }
      }
      if (!isRetryableImportStatus(response.status)) throw lastError
    }
    if (attempt < IMPORT_ATTEMPTS - 1) {
      await waitForImportRetry(IMPORT_RETRY_DELAYS_MS[attempt], args.signal)
    }
  }
  throw lastError ?? new Error("Import publication failed")
}

/** The sync worker's own word for a film it won't store: neither a YouTube
 *  video's link nor a film uploaded with this file. */
const FILM_REFUSAL = "invalid linked picture publication"

/**
 * What a refused import says to a person. A refusal the app knows gets a plain
 * sentence (import map X-D-film-refusal-text: the film refusal read "Upload
 * failed (HTTP 400): invalid linked picture publication"); any other keeps the
 * server's own words after the status, as before.
 */
export function importRefusalMessage(prefix: string, status: number, detail: string): string {
  if (status === 400 && detail.trim() === FILM_REFUSAL) return t("importExport.errors.filmRefused")
  return `${prefix} (HTTP ${status})${detail ? `: ${detail.slice(0, 200)}` : ""}`
}

/** The error to throw for it: the film sentence is already the reader's own
 *  words, the server's are English (AQU-3025). */
function importRefusal(prefix: string, status: number, detail: string): Error {
  const message = importRefusalMessage(prefix, status, detail)
  return status === 400 && detail.trim() === FILM_REFUSAL
    ? new LocalizedError(message)
    : new ServerMessageError(message, status)
}

/**
 * Upload a parsed source file to the server in chunks. Resolves once every
 * cell has landed; throws (with a human-readable message) on the first failure
 * so the dialog can surface it instead of silently parking work.
 */
/** apiRev 7: an extension's data-file import says so before its body is read
 *  (the sync-worker lets a contributor through only with that claim). */
function importHeaders(args: Pick<BulkUploadArgs, "toolOrigin" | "file">, token: string | null): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token ?? ""}`,
    ...(args.toolOrigin && args.file.role === EXTENSION_DATA_ROLE ? { "X-Aquilla-Extension-Data": "1" } : {}),
  }
}

export async function bulkUploadSource(args: BulkUploadArgs): Promise<void> {
  try {
    await uploadSourceChunks(args)
  } finally {
    // However this run ended, it no longer owns the key. A failure leaves the
    // stored record behind on purpose — that is the retry's resume point.
    if (args.session) releaseImportSession(args.session.key)
  }
}

async function uploadSourceChunks(args: BulkUploadArgs): Promise<void> {
  const fetchFn = args.fetchImpl ?? fetch
  const { bytes: sourceBytes, format: sourceFormat } = sourceArtifactInput(args)
  // Fail before file.create/staging so an unsupported artifact cannot leave a
  // hidden partial file in the database or trash view.
  let token = await args.getToken(args.fileId)
  if (!token) {
    throw new Error(
      "Couldn't get an upload token — you may be signed out. Sign in and import again.",
    )
  }

  const url = `${syncWorkerHttpOrigin()}/import`
  const total = args.cells.length
  const revision = args.revision
  if (revision && !(sourceBytes && sourceFormat) && !revision.allowSyntheticArtifactHash) {
    throw new Error("A revision import needs the original bytes; import the file again from its source.")
  }
  let uploaded = 0
  const session = args.session
  const stageEventId = session?.stageEventId ?? uuidv7()
  const publishEventId = session?.publishEventId ?? uuidv7()
  const artifactId = session?.artifactId ?? uuidv7()
  // Chunks a previous attempt already got an ok for. Re-sending one is safe
  // (the route is idempotent) but on a Bible-sized retry it is the whole cost
  // of the import, so skip them.
  const landed = new Set<number>(session?.landedOffsets ?? [])

  // Chunk offsets. At least one request (carrying file.create) even for a
  // zero-cell file. A revision import sends the file row alone; its units
  // travel once, below.
  const offsets = revision
    ? [0]
    : importChunkStarts(args.cells, args.targets ?? [], {
        maxCells: CHUNK,
        maxBytes: CHUNK_BODY_BUDGET,
      })
  const chunkEnd = new Map<number, number>()
  for (let index = 0; index < offsets.length; index++) {
    const start = offsets[index]!
    chunkEnd.set(start, offsets[index + 1] ?? (revision ? start : args.cells.length))
  }

  const chunkLengthAt = (offset: number): number =>
    Math.max(0, (chunkEnd.get(offset) ?? args.cells.length) - offset)

  /** Count an already-landed chunk towards progress without re-sending it. */
  const skipChunk = (offset: number): void => {
    uploaded += chunkLengthAt(offset)
    args.onProgress?.(uploaded, total)
  }

  const sendChunk = async (offset: number, isFirst: boolean): Promise<void> => {
    if (args.signal?.aborted) throw new Error("Import cancelled")
    const chunk = revision ? [] : args.cells.slice(offset, chunkEnd.get(offset) ?? args.cells.length)
    const payload: Record<string, unknown> = {
      projectId: args.projectId,
      fileId: args.fileId,
      cells: chunk,
      clientTs: Date.now(),
      ...(args.toolOrigin ? { toolOrigin: args.toolOrigin } : {}),
    }
    const sourceEventIds = new Set(chunk.map((cell) => cell.id))
    const targets = (args.targets ?? [])
      .filter((target) => sourceEventIds.has(target.parentId))
      .map((target) => ({ ...target, ...(args.targetLang ? { targetLang: args.targetLang } : {}) }))
    if (targets.length > 0) {
      payload.targets = targets
      if (args.validateTargets) payload.validateTargets = true
    }
    if (isFirst) {
      payload.file = args.file
      payload.stageEventId = stageEventId
      // Original bytes are preserved through the checksum-verified R2 route
      // below before publication. Do not duplicate a potentially-large text
      // artifact inside this JSON request.
    }

    let lastError: Error | null = null
    for (let attempt = 0; attempt < IMPORT_ATTEMPTS; attempt++) {
      if (args.signal?.aborted) throw new Error("Import cancelled")
      let response: Response | null = null
      try {
        response = await fetchFn(url, {
          method: "POST",
          headers: importHeaders(args, token),
          body: JSON.stringify(payload),
          signal: args.signal,
        })
      } catch (err) {
        if (args.signal?.aborted) throw new Error("Import cancelled")
        const reason = err instanceof Error ? err.message : "network error"
        lastError = new Error(`Upload failed: ${reason}`)
      }

      if (response) {
        if (response.ok) {
          uploaded += chunk.length
          args.onProgress?.(uploaded, total)
          // Noted before the next chunk goes out, so a tab closed mid-import
          // leaves an accurate resume point.
          if (session) await recordLandedChunk(session.key, offset)
          return
        }

        const detail = await response.text().catch(() => "")
        lastError = importRefusal("Upload failed", response.status, detail)

        // Large imports can outlive their original file token. Refresh it and
        // retry the exact same idempotent chunk once the server returns 401.
        if (response.status === 401 && attempt < IMPORT_ATTEMPTS - 1) {
          const refreshed = await args.getToken(args.fileId)
          if (refreshed) {
            token = refreshed
            continue
          }
        }
        if (!isRetryableImportStatus(response.status)) throw lastError
      }

      if (attempt < IMPORT_ATTEMPTS - 1) {
        await waitForImportRetry(IMPORT_RETRY_DELAYS_MS[attempt], args.signal)
      }
    }

    throw lastError ?? new Error("Upload failed")
  }

  const finalize = async (publish: boolean): Promise<void> => {
    let lastError: Error | null = null

    for (let attempt = 0; attempt < IMPORT_ATTEMPTS; attempt++) {
      if (args.signal?.aborted) throw new Error("Import cancelled")
      let response: Response | null = null
      try {
        response = await fetchFn(url, {
          method: "POST",
          headers: importHeaders(args, token),
          body: JSON.stringify({
            projectId: args.projectId,
            fileId: args.fileId,
            cells: [],
            complete: true,
            ...(args.toolOrigin ? { toolOrigin: args.toolOrigin } : {}),
            ...(publish ? { publishEventId } : {}),
            clientTs: Date.now(),
          }),
          signal: args.signal,
        })
      } catch (err) {
        if (err instanceof Error && err.message === "Import cancelled") throw err
        lastError = err instanceof Error ? err : new Error(String(err))
      }

      if (response) {
        if (response.ok) return
        const detail = await response.text().catch(() => "")
        lastError = new Error(
          `Import finalization failed (HTTP ${response.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
        )

        // A long-running upload can outlive its original sync token. Refresh
        // once through the normal token provider before treating 401 as fatal.
        if (response.status === 401 && attempt < IMPORT_ATTEMPTS - 1) {
          const refreshed = await args.getToken(args.fileId)
          if (refreshed) {
            token = refreshed
            continue
          }
        }
        if (!isRetryableImportStatus(response.status)) throw lastError
      }

      if (attempt < IMPORT_ATTEMPTS - 1) {
        await waitForImportRetry(IMPORT_RETRY_DELAYS_MS[attempt], args.signal)
      }
    }

    throw lastError ?? new Error("Import finalization failed")
  }

  // The first chunk carries file.create (+ side-car raw source) and must land
  // before the rest so the file row exists. Send it alone.
  if (landed.has(offsets[0])) skipChunk(offsets[0])
  else await sendChunk(offsets[0], true)

  // After the first chunk lands (file.create projected), preserve immutable
  // original bytes in R2. This is not limited to Office packages: text-based
  // formats also need an exact original for audit and future round-trip
  // serializers. Runs before subsequent chunks so provenance is available as
  // soon as any cell is written.
  let uploadFailure: unknown | null = null
  if (sourceBytes && sourceFormat && !session?.originalUploaded) {
    try {
      await uploadSourceOriginal({
        projectId: args.projectId,
        fileId: args.fileId,
        artifactId,
        bytes: sourceBytes,
        format: sourceFormat,
        artifactName: args.file.name,
        bindingRole: args.artifactBindingRole ?? "source",
        targetLang: args.artifactTargetLang,
        profileId: args.file.parserVersion?.split("@")[0],
        profileVersion: args.file.parserVersion?.split("@")[1],
        fidelity: args.artifactFidelity ?? sourceArtifactDescriptor(sourceFormat).defaultFidelity,
        updateSourceSidecar: args.updateSourceSidecar,
        getToken: args.getToken,
        fetchFn,
        signal: args.signal,
      })
      if (session) await recordOriginalUploaded(session.key)
    } catch (error) {
      uploadFailure = error
    }
  }

  // AQU-2459: the units land as one revision naming the artifact just stored
  // (or, for importers without per-file original bytes, the hash of the
  // serialized unit list). The artifact is not optional when bytes were
  // supplied: its failure is the import's failure. The checksum is computed
  // here rather than read back, so a resumed session whose upload already
  // landed can still name it.
  if (revision && (sourceBytes || revision.allowSyntheticArtifactHash)) {
    if (uploadFailure !== null) throw uploadFailure
    const artifactSha256 = sourceBytes
      ? await sha256Hex(sourceBytes)
      : await sha256Hex(new TextEncoder().encode(JSON.stringify(revision.units)).buffer as ArrayBuffer)
    const revResult = await postFileRevision({
      projectId: args.projectId,
      fileId: args.fileId,
      artifactSha256,
      revision,
      origin: revision.origin ?? "import",
      // The finalize below recomputes the counters once for the whole file.
      finalizeFollows: true,
      ...(args.toolOrigin !== undefined ? { toolOrigin: args.toolOrigin } : {}),
      getToken: args.getToken,
      fetchImpl: fetchFn,
      signal: args.signal,
    })
    uploaded = total
    args.onProgress?.(uploaded, total)

    // AQU-2459 Phase B: bilingual virtual imports write zero Postgres source
    // rows via POST .../revisions, then send target-only chunks to POST /import
    // pinned to the revision's event id.
    const rawTargets = args.targets ?? []
    if (rawTargets.length > 0) {
      const targetList = rawTargets.map((target) => ({
        ...target,
        ...(revResult.eventId ? { parentId: revResult.eventId } : {}),
        ...(args.targetLang ? { targetLang: args.targetLang } : {}),
      }))
      const targetOffsets: number[] = []
      let tBytes = 0
      let tCount = 0
      targetOffsets.push(0)
      for (let i = 0; i < targetList.length; i++) {
        const size = utf8ByteLength(JSON.stringify(targetList[i])) + 1
        if (tCount > 0 && (tCount >= CHUNK || tBytes + size > CHUNK_BODY_BUDGET)) {
          targetOffsets.push(i)
          tBytes = 0
          tCount = 0
        }
        tBytes += size
        tCount += 1
      }
      const sendTargetChunk = async (chunkIdx: number): Promise<void> => {
        const start = targetOffsets[chunkIdx]!
        const end = targetOffsets[chunkIdx + 1] ?? targetList.length
        const targetsSlice = targetList.slice(start, end)
        const payload: Record<string, unknown> = {
          projectId: args.projectId,
          fileId: args.fileId,
          cells: [],
          targets: targetsSlice,
          ...(args.validateTargets ? { validateTargets: true } : {}),
          clientTs: Date.now(),
          ...(args.toolOrigin ? { toolOrigin: args.toolOrigin } : {}),
        }
        let lastError: Error | null = null
        for (let attempt = 0; attempt < IMPORT_ATTEMPTS; attempt++) {
          if (args.signal?.aborted) throw new Error("Import cancelled")
          let response: Response | null = null
          try {
            response = await fetchFn(url, {
              method: "POST",
              headers: importHeaders(args, token),
              body: JSON.stringify(payload),
              signal: args.signal,
            })
          } catch (err) {
            if (args.signal?.aborted) throw new Error("Import cancelled")
            lastError = new Error(`Target upload failed: ${err instanceof Error ? err.message : "network error"}`)
          }
          if (response) {
            if (response.ok) return
            const detail = await response.text().catch(() => "")
            lastError = new Error(
              `Target upload failed (HTTP ${response.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
            )
            if (response.status === 401 && attempt < IMPORT_ATTEMPTS - 1) {
              const refreshed = await args.getToken(args.fileId)
              if (refreshed) {
                token = refreshed
                continue
              }
            }
            if (!isRetryableImportStatus(response.status)) throw lastError
          }
          if (attempt < IMPORT_ATTEMPTS - 1) {
            await waitForImportRetry(IMPORT_RETRY_DELAYS_MS[attempt], args.signal)
          }
        }
        throw lastError ?? new Error("Target upload failed")
      }
      let tCursor = 0
      const targetWorker = async (): Promise<void> => {
        while (uploadFailure === null && tCursor < targetOffsets.length) {
          const idx = tCursor++
          try {
            await sendTargetChunk(idx)
          } catch (err) {
            uploadFailure ??= err
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(4, targetOffsets.length) }, () => targetWorker()),
      )
    }
  }

  // The remaining chunks are independent genesis source.cell.create batches:
  // the /import endpoint allocates each request's server_seq range atomically,
  // inserts are idempotent (INSERT OR IGNORE / upsert), cell display order is
  // encoded in anchorCellId/sequenceIndex (arrival-independent), and the file
  // counter recompute self-heals. So they can upload with bounded concurrency
  // to overlap network + DB latency — ~20 sequential round trips collapse to
  // ~5 waves on a Bible-sized import. A failed chunk rejects the whole upload;
  // re-running the import is safe (idempotent).
  const rest = offsets.slice(1)
  const POOL = 4
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (uploadFailure === null && cursor < rest.length) {
      const i = cursor++
      if (landed.has(rest[i])) {
        skipChunk(rest[i])
        continue
      }
      try {
        await sendChunk(rest[i], false)
      } catch (err) {
        // Stop assigning new chunks as soon as one fails. Requests already in
        // flight are allowed to settle before the partial state is finalized.
        uploadFailure ??= err
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(POOL, rest.length) }, () => worker()),
  )

  // Finalization is a required, idempotent part of the import now: it performs
  // the single authoritative counter/progress rebuild after all concurrent
  // chunks settle. It also runs after a partial failure so whatever did land
  // remains internally consistent and recoverable.
  try {
    await finalize(uploadFailure === null && !args.deferPublication)
  } catch (finalizeError) {
    if (uploadFailure !== null) {
      const uploadMessage = uploadFailure instanceof Error
        ? uploadFailure.message
        : String(uploadFailure)
      const finalizeMessage = finalizeError instanceof Error
        ? finalizeError.message
        : String(finalizeError)
      throw new Error(`${uploadMessage}; additionally, ${finalizeMessage}`)
    }
    throw finalizeError
  }

  // Only a clean run retires the session. A failure keeps it, and with it the
  // ids and the landed-chunk list the next attempt resumes from.
  if (uploadFailure !== null) throw uploadFailure
  if (session) await completeImportSession(session.key)
}

// ---------------------------------------------------------------------------
// Macula morph-row upload (AQU-178)
// ---------------------------------------------------------------------------

export interface MorphRow {
  cell_id: string
  word_seq: number
  surface: string
  lemma?: string
  morph_code?: string
  strongs_h?: string
  strongs_g?: string
}

export interface BulkMorphUploadArgs {
  projectId: string
  fileId: string
  rows: MorphRow[]
  getToken: (fileId: string) => Promise<string | null>
  onProgress?: (uploaded: number, total: number) => void
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

/** Rows per morph-upload chunk. Each row = 1 DB upsert, kept small for DB safety. */
const MORPH_CHUNK = 500

/**
 * Upload per-word morphology rows to the server's /import-morph endpoint.
 * Additive: re-importing the same file upserts rows (idempotent on the PK
 * `(project_id, file_id, cell_id, word_seq)`). Throws on the first failure.
 */
export async function bulkUploadMorphRows(args: BulkMorphUploadArgs): Promise<void> {
  if (args.rows.length === 0) return
  const fetchFn = args.fetchImpl ?? fetch
  const token = await args.getToken(args.fileId)
  if (!token) {
    throw new Error(
      "Couldn't get an upload token — you may be signed out. Sign in and import again.",
    )
  }

  const url = `${syncWorkerHttpOrigin()}/import-morph`
  const total = args.rows.length
  let uploaded = 0

  for (let offset = 0; offset < args.rows.length; offset += MORPH_CHUNK) {
    if (args.signal?.aborted) throw new Error("Import cancelled")
    const chunk = args.rows.slice(offset, offset + MORPH_CHUNK)
    const payload = { projectId: args.projectId, fileId: args.fileId, rows: chunk }

    let res: Response
    try {
      res = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: args.signal,
      })
    } catch (err) {
      const reason = err instanceof Error ? err.message : "network error"
      throw new Error(`Morph upload failed: ${reason}`)
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "")
      throw new Error(
        `Morph upload failed (HTTP ${res.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      )
    }

    uploaded += chunk.length
    args.onProgress?.(uploaded, total)
  }
}

export interface TargetCommit {
  /** Client-minted event id (UUIDv7). */
  id: string
  /** Cell to commit — must match the paired source cell's cellId. */
  cellId: string
  /** The paired source cell's event id — the AD-2 chain parent. A first
   *  target commit at a source's event id wins the target chain slot. */
  parentId: string
  value: string
  valueHtml?: string
}

export interface BulkTargetCommitArgs {
  projectId: string
  fileId: string
  /** Author stamped on the events (server overrides from the token). */
  author: string
  /** Target-lane storage key. Empty/absent addresses the default lane. */
  targetLang?: string
  /** AQU-2997: mark every commit `validatedOnImport`, so the server validates
   *  it in the transaction that saves it. */
  validateOnImport?: boolean
  commits: TargetCommit[]
  getToken: (fileId: string) => Promise<string | null>
  onProgress?: (uploaded: number, total: number) => void
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

export interface BulkTargetCommitGroup {
  fileId: string
  commits: TargetCommit[]
}

export interface BulkTargetCommitBatchArgs
  extends Omit<BulkTargetCommitArgs, "fileId" | "commits"> {
  groups: BulkTargetCommitGroup[]
}

/** Enqueue a cross-file target import in one IndexedDB transaction. */
export async function enqueueTargetCommitBatch(args: BulkTargetCommitBatchArgs): Promise<void> {
  const total = args.groups.reduce((count, group) => count + group.commits.length, 0)
  if (total === 0) return
  const clientTs = Date.now()
  const events = args.groups.flatMap((group) => group.commits.map((commit) => ({
    id: commit.id,
    schemaVersion: 1 as const,
    kind: "target.cell.commit" as const,
    projectId: args.projectId,
    fileId: group.fileId,
    cellId: commit.cellId,
    parentId: commit.parentId,
    author: args.author,
    payload: {
      value: commit.value,
      ...(commit.valueHtml !== undefined ? { valueHtml: commit.valueHtml } : {}),
      sourceEventId: commit.parentId,
      ...(args.targetLang ? { targetLang: args.targetLang } : {}),
      // An empty translation is never validated.
      ...(args.validateOnImport && commit.value.trim() !== "" ? { validatedOnImport: true as const } : {}),
    },
    clientTs,
  })))
  await enqueueOutboxEvents(events as unknown as Parameters<typeof enqueueOutboxEvents>[0])
  args.onProgress?.(total, total)
}

/**
 * Pre-fill target translations for a bilingual import by ENQUEUING one
 * target.cell.commit per cell to the outbox (not a direct POST). Used after
 * bulkUploadSource has seeded the paired source cells (the source event ids
 * become these commits' parentId).
 *
 * Enqueue is local + instant: the background flusher drains the events
 * (idempotent by deterministic id), the pending-overlay renders them
 * immediately, and the sync badge / inspector surface progress + retry +
 * dead-letter. This is why a large import now feels instant — content shows
 * before the network settles.
 *
 * NOTE: `getToken`, `signal`, and `fetchImpl` remain on the args type for
 * caller compatibility but are unused now — the flusher owns the network.
 */
export async function enqueueTargetCommits(args: BulkTargetCommitArgs): Promise<void> {
  await enqueueTargetCommitBatch({
    ...args,
    groups: [{ fileId: args.fileId, commits: args.commits }],
  })
}
