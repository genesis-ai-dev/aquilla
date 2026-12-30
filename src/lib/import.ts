// Source import → AD-2 event log (server-first bulk upload).
//
// AD-2 makes the event log the source of truth. After parsing a file we emit:
//
//   1. file.create (genesis; project-scope)
//   2. one source.cell.create per parsed cell, chained via anchor_cell_id
//      (the previous cell's id, or null for the first)
//
// These are streamed straight to the sync worker's `POST /import` bulk endpoint
// in large chunks (see lib/sync/bulk-import.ts) rather than dripped through the
// outbox — a full eBible is ~31k cells, and the 100-per-5s outbox flush made
// that take minutes and fail silently. The cells projection lands as the server
// applies each chunk; the importer awaits completion and surfaces any error.
//
// `originals` (DOCX/PPTX blob storage in IDB) is dropped — AD-4 puts imported
// source blobs in R2; the future re-parse path fetches from R2.

import { v5 as uuidv5, v7 as uuidv7 } from "uuid"
import type { IdmlProgress } from "@aquilla/idml-roundtrip"
import { proxyOrigin } from "./net/resource-proxy"
// This module runs outside React (plain import-pipeline code, no hooks), so it
// uses the standalone t() rather than useT() — see src/lib/i18n/standalone.ts.
import { t } from "./i18n/standalone"
import type { CellUnit, FileType, FileReference, TranslatableString, OrderedBy } from "./parsers/types"
import type { SpeakerAssignment } from "./import/cast-from-speakers"
import { detectFileType, isMediaFileType, TRANSLATION_MEMORY_FILE_KIND } from "./parsers/types"
import { importedMediaType } from "./import/media-picture"
import { mediaFileTooLargeMessage } from "./audio/media-limit"
import { buildAudioId, MAX_AUDIO_OBJECT_BYTES, uploadCellAudio } from "./audio/upload"
import { analyseSpeechInFile } from "./audio/speech-analysis"
import { tileSegments } from "./timeline/tile-segments"
import { keepForTranscription } from "./audio/transcribe-on-import"
import type { MultipartUploadProgress } from "./audio/multipart-upload"
import { findUploadResume, forgetUploadResume, pickedFileIdentity } from "./audio/upload-resume"
import { importCellFingerprint } from "./sync/import-session"
import { isNetworkFailure } from "./sync/fetch-timeout"
import { weakNetworkPartRequest } from "./audio/part-request"
import { recordMediaImportSeed, buildMediaSeedCells } from "./audio/auto-transcribe"
import { createMediaCueSpecs } from "./import/media-cues"
import { youTubeVideoId } from "./video/youtube"
import { parseTextFormatOffMainThread } from "./parsers/parse-worker-client"
import { usfmSectionToStrings } from "./parsers/parse-text-formats"
import type { UsfmStructureFinding } from "./parsers/usfm-structure-check"
import {
  assembleParatextProject,
  type ParatextBook,
  type ParatextProject,
  type ProjectEntry,
  type ProjectEntryCollection,
  type ProjectSourceArtifact,
  type SkippedProjectEntry,
} from "./parsers/paratext-project"
import { buildBilingualPlan, type SourceVerse } from "./parsers/paratext-pairing"
import type { ParatextSettings } from "./parsers/paratext"
import { usxToUsfm, looksLikeUsx } from "./parsers/usx"
import {
  enqueueTargetCommitBatch,
  bulkUploadMorphRows,
  publishStagedImport,
  publishStagedImportBatch,
  reconcileSourceImport,
  reviseSourceImport,
  type MorphRow,
  type TargetCommit,
} from "./sync/bulk-import"
import { extractDocxStrings } from "./parsers/docx"
import { extractPptxStrings } from "./parsers/pptx"
import { extractIdmlStrings } from "./parsers/idml"
import { alignReimportedIdmlFile, type IdmlReimportAlignHost } from "./idml/align-reimported-targets"
// Partner readers are NOT imported here — they arrive on the `edition` descriptor
// passed to `importPartnerNotes`, so this module still compiles with the
// partner-integrations folders deleted. See docs/PARTNER-INTEGRATIONS.md.
import type { PartnerImportEdition, PartnerImportProgress } from "./partners/types"
import { extractHtmlStrings } from "./parsers/html"
import { extractEpubImport, type EpubSpineMember } from "./parsers/epub"
import { bulkUploadSource, BULK_IMPORT_CHUNK, type BulkImportCell } from "./sync/bulk-import"
import {
  buildSyntheticRevision,
  canImportAsRevision,
  normalizeRevisionStamp,
  REVISION_IMPORT_ENABLED,
  revisionUnitsFromCells,
  VIRTUAL_SOURCE_CELLS_ENABLED,
} from "./sync/revision-import"
import { importCellEventId, releaseImportSession, resolveImportSession } from "./sync/import-session"
import {
  assertSourceUploadByteLength,
  assertSourceUploadSize,
  bindSourceArtifact,
  bindSourceArtifactBatch,
  isSourceUploadRoleRefusal,
  uploadSourceOriginal,
} from "./sync/source-upload"
// The eBible parser bundles the full 31k-line vref list (~420 KB); it loads
// only when an eBible import runs, not with every module that imports this one.
import type { EBibleTranslation } from "./parsers/ebible"
import {
  fetchHelloaoComplete,
  parseHelloaoComplete,
  type HelloaoTranslation,
} from "./parsers/helloao"
import { resolveValidateOnImport } from "./import/validate-on-import"
import { parseXliff } from "./parsers/xliff"
import { parseTmx } from "./parsers/tmx"
import { parseMaculaTsv } from "./parsers/macula"
import { parseTnTsv } from "./parsers/translation-notes"
import { TRANSLATION_NOTES_FILE_KIND } from "./notes/note-files"
import { parseObsStories } from "./parsers/obs"
import { splitStringsByBook, type BookSlice } from "./import/split-by-book"
import { reimportKeysFor } from "./import/reimport-keys"
import { planSidebarReimport, type SidebarReimportMode } from "./import/reimport-copy-name"
import { getBookName } from "./file-labeling/bible-book-names"
import {
  aquillaImportMetadata,
  normalizeTranslatableStrings,
  summarizeNormalizedImport,
  type NormalizedImportFile,
} from "./import/normalized-manifest"
import { ImportService } from "./import/import-service"
import type { ImportPreviewNotice, PreparedImportFile } from "./import/import-service"
import type { SubtitleCueRepair } from "./parsers/core-types"
import type { FramesAsHundredths } from "./parsers/frame-timecode"
import {
  classifyAndParseUnknownText,
  readUnknownTextFile,
  shouldUseAiForKnownText,
  sniffKnownTextFile,
  decodeImportText,
  type AiImportClassification,
} from "./import/ai-recipe"
import type { DeclarativeImportRecipe } from "./import/normalized-manifest"
import type {
  RoundTripFidelity,
  SourceArtifactFormat,
} from "../../shared/import-contract"
import { parseUnknownFileInSandbox } from "./import/sandbox-parser"
import { assertImportCellsWithinSizeLimit } from "./import/cell-size"
import { resolveTargetCommitParent } from "@/lib/sync/target-commit-parent"
import { hasPdfHeader } from "../../shared/pdf-header"
import { formatCount } from "@/lib/i18n/format"
import { activeLocale } from "@/lib/i18n/standalone"
import { LocalizedError } from "@/lib/errors/localized-error"

export type EBibleImportPhase = "download" | "parse" | "save"
export interface EBibleProgress {
  phase: EBibleImportPhase
  received?: number
  total?: number
  /** During the "save" phase: cells uploaded so far / total. */
  cellsEnqueued?: number
  cellsTotal?: number
}

// ---------------------------------------------------------------------------
// eBible → target column (AQU-191)
// ---------------------------------------------------------------------------

/**
 * Minimal cell descriptor passed into matchEBibleToSourceCells — callers
 * supply only the fields the matcher actually needs, drawn from CellData.
 */
export interface SourceCellRef {
  /** Logical cell id (shared between source + target rows). */
  cellId: string
  /** File this cell belongs to — needed so commits are scoped correctly. */
  fileId: string
  /** AD-2 chain head for the target row; undefined → no target commit yet. */
  targetEventId?: string
  /** AD-9 staleness pin — source cell's event_id. Used as parentId for a
   *  genesis target commit when targetEventId is absent. */
  sourceEventId?: string
  /** Current target text (may be empty). Non-empty → conflict. */
  translated: string
  /** Canonical reference, e.g. "GEN 1:1". Must match the vref vocabulary. */
  canonicalRef?: string | null
}

/** One cell's match result: the incoming eBible text paired with the source cell. */
export interface EBibleMatchedCell {
  cellId: string
  fileId: string
  /** Incoming eBible text for this ref. */
  incomingText: string
  /** Existing target content (empty string when cell has no target yet). */
  currentText: string
  /** True when `currentText` is non-empty — user must choose keep vs. replace. */
  hasConflict: boolean
  /** AD-2 parentId to use when emitting the commit. */
  parentId: string
  /** Canonical reference, e.g. "GEN 1:1" — for display. */
  ref: string
}

/** Orphan verse: present in the incoming eBible but matched no source cell. */
export interface EBibleOrphan {
  ref: string
  text: string
}

export interface EBibleMatchResult {
  matched: EBibleMatchedCell[]
  orphans: EBibleOrphan[]
  /** Cells the incoming corpus never had a verse for (the rare inverse orphan).
   *  Surfaced for completeness — typically 0 for whole-Bible imports. */
  unmatchedSourceCount: number
  /** Exact imported payload retained until the user confirms the target write. */
  sourceArtifact?: TargetImportArtifact
}

export type EBibleTargetPhase = "download" | "parse" | "match" | "save"
export interface EBibleTargetProgress {
  phase: EBibleTargetPhase
  received?: number
  total?: number
  cellsEnqueued?: number
  cellsTotal?: number
}

export interface TargetImportArtifact {
  name: string
  bytes: ArrayBuffer
  format: SourceArtifactFormat
}

/**
 * Match parsed eBible verses to an existing set of source cells by canonical
 * reference. The canonical ref on each source cell is the `canonicalRef` field
 * (e.g. "GEN 1:1" from `TranslatableString.group`). Matching is exact — same
 * casing and spacing convention as the eBible vref list.
 *
 * Exported so tests can exercise matching in isolation.
 */
export function matchEBibleToSourceCells(
  verses: Array<{ ref: string; text: string }>,
  sourceCells: SourceCellRef[],
): EBibleMatchResult {
  // Build a map from canonicalRef → source cell. When multiple source cells
  // share the same ref (duplicate refs in the source file), the first one wins.
  const byRef = new Map<string, SourceCellRef>()
  for (const cell of sourceCells) {
    const ref = cell.canonicalRef
    if (ref && !byRef.has(ref)) {
      byRef.set(ref, cell)
    }
  }

  const matchedRefs = new Set<string>()
  const matched: EBibleMatchedCell[] = []
  const orphans: EBibleOrphan[] = []

  for (const verse of verses) {
    const cell = byRef.get(verse.ref)
    if (!cell) {
      orphans.push({ ref: verse.ref, text: verse.text })
      continue
    }
    matchedRefs.add(verse.ref)
    const currentText = cell.translated ?? ""
    // AD-2 parentId: chain off existing targetEventId if present, else off the
    // source cell's sourceEventId (genesis target commit). Fallback to empty
    // string only when neither is available (rare legacy cells with no event id,
    // or a lane whose cells have not finished loading). "" means "unchainable"
    // and applyEBibleTargetImport refuses to apply such a cell (AQU-1669).
    const parentId = resolveTargetCommitParent({
      targetEventId: cell.targetEventId,
      sourceEventId: cell.sourceEventId,
    }) ?? ""
    matched.push({
      cellId: cell.cellId,
      fileId: cell.fileId,
      incomingText: verse.text,
      currentText,
      hasConflict: currentText.trim().length > 0,
      parentId,
      ref: verse.ref,
    })
  }

  const unmatchedSourceCount = sourceCells.filter(
    (c) => c.canonicalRef && !matchedRefs.has(c.canonicalRef),
  ).length

  return { matched, orphans, unmatchedSourceCount }
}

/**
 * Download a specific eBible translation, parse it, and match its verses
 * against the provided source cells. Returns the match result so the caller
 * can show a review screen before committing.
 */
export async function prepareEBibleTargetImport(
  translation: EBibleTranslation,
  sourceCells: SourceCellRef[],
  onProgress?: (p: EBibleTargetProgress) => void,
  signal?: AbortSignal,
): Promise<EBibleMatchResult> {
  onProgress?.({ phase: "download", received: 0, total: 0 })

  const { fetchTranslationText, parseEBibleCorpus } = await import("./parsers/ebible")
  const corpusText = await fetchTranslationText(
    translation.id,
    (received, total) => onProgress?.({ phase: "download", received, total }),
    signal,
  )

  onProgress?.({ phase: "parse" })
  const strings = parseEBibleCorpus(corpusText)
  if (strings.length === 0) {
    throw new LocalizedError(t("importExport.errors.ebibleEmptyCorpus", { title: translation.title }))
  }

  const verses = strings.map((s) => ({
    ref: s.globalReferences?.[0] ?? s.context,
    text: s.original,
  }))

  onProgress?.({ phase: "match" })
  return {
    ...matchEBibleToSourceCells(verses, sourceCells),
    sourceArtifact: {
      name: `${translation.id}.txt`,
      bytes: new TextEncoder().encode(corpusText).buffer as ArrayBuffer,
      format: "ebible",
    },
  }
}

/**
 * Emit target.cell.commit events for the approved cells. `selectedCellIds` is
 * the set the user approved in the review screen — subset of matchResult.matched.
 * Cells with hasConflict=true and not in selectedCellIds are kept (skipped).
 *
 * parentId handling: each MatchedCell already carries the correct AD-2 parentId
 * (targetEventId ?? sourceEventId), so commits are always properly chained. A
 * selected cell that resolved to neither (parentId "") cannot be chained at
 * all, and AQU-1669 is what dropping those quietly cost: this throws instead,
 * so the caller can roll its optimistic patch back and show the failure.
 */
export async function applyEBibleTargetImport(
  matchResult: EBibleMatchResult,
  selectedCellIds: Set<string>,
  ctx: Pick<ImportContext, "projectId" | "author" | "getToken" | "signal" | "targetLang" | "validateImportedTargets"> & {
    sourceArtifact?: TargetImportArtifact
  },
  onProgress?: (p: EBibleTargetProgress) => void,
): Promise<{ committedCount: number; skippedCount: number }> {
  const toCommit = matchResult.matched.filter((m) => selectedCellIds.has(m.cellId))
  if (toCommit.length === 0) {
    return { committedCount: 0, skippedCount: matchResult.matched.length }
  }

  // Group by fileId — each file needs its own token.
  const byFile = new Map<string, EBibleMatchedCell[]>()
  for (const m of toCommit) {
    const arr = byFile.get(m.fileId) ?? []
    arr.push(m)
    byFile.set(m.fileId, arr)
  }

  // AQU-1669: a selected cell whose AD-2 parent never resolved (parentId "" —
  // no targetEventId and no sourceEventId) used to be dropped right here, with
  // the drop folded into `committedCount`. When that silently emptied the whole
  // batch the caller still reported success: the artifact upload below was
  // skipped (`groups.length > 0` was false), no commit was enqueued, and the
  // dialog closed over an optimistic patch nobody ever undid — the translations
  // sat in the editor looking saved and were gone on reopen, with no warning.
  // A cell the user explicitly selected is never safe to drop quietly, so fail
  // the whole apply loudly instead and let handleApply roll the patch back.
  const unchainable = toCommit.filter((cell) => !cell.parentId)
  if (unchainable.length > 0) {
    throw new LocalizedError(
      t("importExport.errors.unchainableTargetCells", {
        count: unchainable.length,
        total: toCommit.length,
      }),
    )
  }

  const groups = [...byFile].map(([fileId, cells]) => ({
    fileId,
    commits: cells.map((cell) => ({
      id: uuidv7(),
      cellId: cell.cellId,
      parentId: cell.parentId,
      value: cell.incomingText,
    })),
  })).filter((group) => group.commits.length > 0)
  // Every selected cell is chainable by the guard above, so this is exactly the
  // count the user approved — never a quietly reduced one (AQU-1669).
  const committedCount = groups.reduce((count, group) => count + group.commits.length, 0)

  // Preserve the exact target-side input before queuing any edits. One
  // immutable artifact can bind to several Aquilla files, and the active lane
  // is part of every binding so later audit/export never confuses languages.
  //
  // AQU-1365: the artifact routes sit at Project lead (500), but a target
  // import only needs Contributor (400) for its commits, and the Import
  // button now opens a translation import for Contributors. A role refusal
  // (403) therefore skips the preserved copy and still imports the text;
  // any other failure still stops the import before a commit is queued.
  const sourceArtifact = ctx.sourceArtifact ?? matchResult.sourceArtifact
  if (sourceArtifact && groups.length > 0) {
    try {
      await preserveTargetArtifact(sourceArtifact, groups.map((group) => group.fileId), ctx)
    } catch (error) {
      if (!isSourceUploadRoleRefusal(error)) throw error
    }
  }

  onProgress?.({ phase: "save", cellsEnqueued: 0, cellsTotal: committedCount })
  await enqueueTargetCommitBatch({
    projectId: ctx.projectId,
    author: ctx.author,
    targetLang: ctx.targetLang,
    validateOnImport: resolveValidateOnImport(ctx),
    groups,
    getToken: ctx.getToken,
    signal: ctx.signal,
    onProgress: (count) => {
      onProgress?.({ phase: "save", cellsEnqueued: count, cellsTotal: committedCount })
    },
  })

  const skippedCount = matchResult.matched.length - committedCount
  return { committedCount, skippedCount }
}

/** Upload a target import's original once and bind it to every file it fills. */
async function preserveTargetArtifact(
  sourceArtifact: TargetImportArtifact,
  fileIds: readonly string[],
  ctx: Pick<ImportContext, "projectId" | "getToken" | "signal" | "targetLang">,
): Promise<void> {
  const [firstFileId, ...otherFileIds] = fileIds
  const artifactId = uuidv7()
  await uploadSourceOriginal({
    projectId: ctx.projectId,
    fileId: firstFileId,
    artifactId,
    bytes: sourceArtifact.bytes,
    format: sourceArtifact.format,
    artifactName: sourceArtifact.name,
    bindingRole: "target",
    targetLang: ctx.targetLang,
    profileId: `builtin:target-${sourceArtifact.format}`,
    profileVersion: "1",
    fidelity: "preserved-only",
    updateSourceSidecar: false,
    getToken: ctx.getToken,
    signal: ctx.signal,
  })
  for (const fileId of otherFileIds) {
    await bindSourceArtifact({
      projectId: ctx.projectId,
      fileId,
      artifactId,
      memberPath: sourceArtifact.name,
      profileId: `builtin:target-${sourceArtifact.format}`,
      profileVersion: "1",
      fidelity: "preserved-only",
      bindingRole: "target",
      targetLang: ctx.targetLang,
      getToken: ctx.getToken,
      signal: ctx.signal,
    })
  }
}

export type MaculaImportPhase = "parse" | "save" | "morph"
export interface MaculaProgress {
  phase: MaculaImportPhase
  /** During the "save" phase: cells uploaded so far / total. */
  cellsEnqueued?: number
  cellsTotal?: number
  /** During the "morph" phase: morph rows uploaded so far / total. */
  morphEnqueued?: number
  morphTotal?: number
}

export type TnImportPhase = "parse" | "save"
export interface TnProgress {
  phase: TnImportPhase
  cellsEnqueued?: number
  cellsTotal?: number
  /** Number of rows skipped due to missing canonical_ref */
  skippedCount?: number
}

/**
 * Encode an ArrayBuffer to a base64 string. Retained because the acceptance
 * parity suite imports it; the DOCX/PPTX import path no longer base64-encodes
 * source bytes — it uploads the raw bytes to R2 via
 * PUT …/files/{fileId}/source (see `rawBytes` below).
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ""
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

export interface ImportResult {
  name: string
  strings: TranslatableString[]
  /** Raw source bytes for round-trip-fidelity formats (USFM today). Stored
   *  side-car so export can reconstruct the original markup with current
   *  translations substituted. */
  rawSource?: string
  rawSourceFormat?: SourceArtifactFormat
  /** Raw binary bytes for binary formats (DOCX, PPTX). Uploaded directly to R2
   *  via PUT …/files/{fileId}/source instead of being base64-encoded in the
   *  import event payload. Not subject to the old 512 KB cap. */
  rawBytes?: ArrayBuffer
  /** USFM book code (\id), when known. Persisted on the file projection so the
   *  sidebar can group + order by canonical book. */
  bookCode?: string
  /** Sidebar folder for the imported file — "OT"/"NT" for scripture, or a
   *  named collection such as one publisher title from a partner integration. */
  corpusMarker?: string | undefined
  /** Original filename (e.g. "01GENarONAV12.SFM") — preserved for export naming
   *  and hover-to-see-original when we rename the file to a localized book name. */
  originalName?: string
  /** AI-assisted unknown-format recipe, shown in preview and persisted. */
  importRecipe?: DeclarativeImportRecipe
  importClassification?: Omit<AiImportClassification, "recipe"> & { recipe: DeclarativeImportRecipe }
  importNotices?: ImportPreviewNotice[]
  /** Paratext-parity chapter/verse + marker findings (AQU-1731), USFM only.
   *  Carried as codes + refs and translated in the preview. */
  structureFindings?: UsfmStructureFinding[]
  /** Subtitle cue counts from the parse core (AQU-2119). Turned into preview
   *  notices by `preparedParsedFile`; absent when nothing was repaired or
   *  refused. */
  cueRepair?: SubtitleCueRepair
  /** AQU-2197: cue times that look like frame numbers written as hundredths.
   *  The preview offers to convert them at a frame rate the person picks. */
  framesAsHundredths?: FramesAsHundredths
  roundTripFidelity?: RoundTripFidelity
  /** Exact container for a multi-book import. Stored once and bound to every
   * emitted book instead of becoming every book's export skeleton. */
  sharedSourceArtifact?: TargetImportArtifact
  /** EPUB spine members shown in the chapter picker. Absent for other formats. */
  epubMembers?: EpubSpineMember[]
}

export interface ImportContext {
  projectId: string
  /** Authoring user id; events carry this as `author`. Per AD-2, system-emitted
   *  imports use the triggering admin's user id, not a synthetic 'system'. */
  author: string
  /** Optional language pair to stamp on the `file.create` payload. */
  sourceLanguage?: string
  targetLanguage?: string
  /** Target-lane storage key. Empty/absent means the project's default lane. */
  targetLang?: string
  /**
   * AQU-2997: an import that brings in an existing translation validates it as
   * it lands, once, by the importer. Absent, the import dialog's choice decides
   * (`lib/import/validate-on-import.ts`, on by default). The server does it in
   * the transaction that saves the text, and leaves the text unvalidated when
   * the importer may not validate on this project.
   */
  validateImportedTargets?: boolean
  /** Identity JWT used only for AI-assisted classification of unknown text. */
  identityToken?: string
  /** AQU-1720: what one imported cell is for docx/txt/md. `paragraph` keeps a
   *  paragraph whole (one dubbing clip per cell); absent/`sentence` segments it
   *  as before. Forwarded to `prepareImportFile` when this context drives the
   *  parse itself (no pre-`prepared` result from the dialog's preview). */
  cellUnit?: CellUnit
  sourceTextDirection?: "ltr" | "rtl"
  targetTextDirection?: "ltr" | "rtl"
  /** Mints a sync-token scoped to (projectId, fileId) for the bulk upload. */
  getToken: (fileId: string) => Promise<string | null>
  /** Fired as cells upload — drives the dialog progress UI. */
  onCellEnqueued?: (uploaded: number, total: number) => void
  /** Aborts the in-flight upload (dialog close / cancel). */
  signal?: AbortSignal
  /**
   * AQU-287: Books (or files) the user chose to skip on collision.
   * Keys are USFM bookCodes (uppercase, e.g. "GEN") for Paratext imports, or
   * normalised file names (lowercase trimmed) for single-file imports.
   * `importParatextProject`, `importParatextAsTarget`, and `importFile` all
   * honour this set — matching items are added to `skipped` with reason
   * "skipped by user" rather than being uploaded.
   */
  skipKeys?: ReadonlySet<string>
  /** Existing files selected for safe unit-identity reconciliation. Keys use
   * the same normalized book-code/name vocabulary as skipKeys. */
  reimportFileIds?: ReadonlyMap<string, string>
  /** IDML re-import that keeps translations (update, or an updated copy):
   *  after reconcile, place each kept translation into the new style runs.
   *  Absent when AI completion is not configured. */
  alignReimportedIdml?: IdmlReimportAlignHost
  /** Replaces the upload phase label, for example while styles are aligning. */
  onPhase?: (label: string) => void
  onAlignProgress?: (done: number, total: number) => void
  /** Sidebar re-import of one chosen file. Forces that file (or a copy of it)
   *  and ignores any translation embedded in the upload. */
  sidebarReimport?: {
    mode: SidebarReimportMode
    targetFileId: string
    existingNames: readonly string[]
    /** Already-translated collision suffix ("updated" or "blank"). */
    suffix: string
  }
  /** Advanced orchestrators can keep fresh files hidden while persisting
   * package-level or format-specific secondary data. */
  deferPublication?: boolean
  /** Per-file import provenance, keyed by normalized file name
   *  (`name.trim().toLowerCase()` — the skipKeys vocabulary). A matching
   *  entry is stamped as `importManifest.origin` and projected verbatim to
   *  `files.meta.aquillaImport.origin` (linked-sync hook, e.g. Google Drive). */
  origins?: ReadonlyMap<string, Record<string, unknown>>
  /** Optional YouTube picture paired with the user's uploaded source media. */
  mediaPictureUrl?: string
  /** User-reviewed timed wording for this media file. */
  mediaTextSource?: {
    cues: readonly TranslatableString[]
    artifact?: TargetImportArtifact
  }
  /**
   * AQU-2426 (Sam, Nov 3 and 5): with no wording, how the recording comes in.
   * Nothing brought in is cut into lines or transcribed on its own: it comes in
   * WHOLE, as one Source audio line, unless the person chose Import and
   * transcribe…, which then finds the lines from its words once it is in
   * (the workspace consumes the seed this leaves). Default "whole".
   */
  mediaMode?: "whole" | "transcribe"
  /** AQU-2837: a big recording's or film's upload, part by part: bytes sent,
   *  speed, time left, and whether it is waiting for the connection. */
  onMediaUpload?: (progress: MultipartUploadProgress) => void
}

type PrepareImportContext = Pick<
  ImportContext,
  "projectId" | "identityToken" | "sourceLanguage" | "targetLanguage" | "signal" | "cellUnit"
> & {
  onIdmlProgress?: (progress: IdmlProgress) => void
  /** AQU-2838: a PDF's reading progress, page by page. */
  onPdfProgress?: (page: number, pages: number) => void
  /** AQU-634: USFM front-matter opt-out forwarded into parseFile. */
  excludeFrontMatter?: boolean
}

/**
 * Renders a caught error for a per-book `skipped[].reason` field — plain-text
 * diagnostic data shown in the import result report, not a translated UI
 * string. `.message` is now a clean keyed frame (see source-upload.ts); the
 * HTTP status/body detail it used to splice into `.message` lives on `.cause`
 * instead, so append it here to keep the report as informative as before.
 */
function errorDetailForSkipReason(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = typeof error.cause === "string" ? error.cause : undefined
  return cause ? `${error.message} (${cause})` : error.message
}

function preparedParsedFile(
  file: File,
  fileType: FileType,
  results: ImportResult[],
): PreparedImportFile {
  if (results.length === 0 || results.every((result) => result.strings.length === 0)) {
    throw new LocalizedError(t("importExport.errors.noImportableContent", { fileName: file.name, fileType }))
  }
  return { fileType, results: results.map(withSubtitleCueNotices) }
}

/** AQU-2119: turn the parse core's subtitle cue counts into preview notices.
 *  The core carries numbers only, so the wording is resolved here — the same
 *  split `structureFindings` uses. A repaired cue is reported rather than
 *  passed over in silence because the alternative, before the repair existed,
 *  was losing it; a cue the parser still refused is reported for the same
 *  reason. */
function withSubtitleCueNotices(result: ImportResult): ImportResult {
  const repair = result.cueRepair
  if (!repair) return result
  const notices: ImportPreviewNotice[] = []
  if (repair.repairedShortForm > 0) {
    notices.push({
      code: "subtitle-short-form-timestamps",
      severity: "warning",
      message: t("importExport.notices.subtitleShortFormTimestamps", {
        count: repair.repairedShortForm,
      }),
    })
  }
  if (repair.droppedCues > 0) {
    notices.push({
      code: "subtitle-cues-unreadable",
      severity: "warning",
      message: t("importExport.notices.subtitleCuesUnreadable", { count: repair.droppedCues }),
    })
  }
  if (notices.length === 0) return result
  return { ...result, importNotices: [...(result.importNotices ?? []), ...notices] }
}

async function prepareSandboxImport(
  file: File,
  ctx: PrepareImportContext & { identityToken: string },
  firstError: unknown,
  retainedBytes?: ArrayBuffer,
): Promise<PreparedImportFile> {
  const sandboxed = await parseUnknownFileInSandbox(file, {
    identityToken: ctx.identityToken,
    projectId: ctx.projectId,
    sourceLanguage: ctx.sourceLanguage,
    targetLanguage: ctx.targetLanguage,
    signal: ctx.signal,
  }).catch((sandboxError) => {
    const first = firstError instanceof Error ? firstError.message : String(firstError)
    const second = sandboxError instanceof Error ? sandboxError.message : String(sandboxError)
    // `first`/`second` are raw upstream messages (already possibly server
    // text) — interpolated as data inside the translated frame, not
    // themselves translated.
    throw new LocalizedError(t("importExport.errors.sandboxFallbackFailed", { primary: first, fallback: second }))
  })
  return {
    fileType: "custom",
    results: [{
      name: file.name,
      strings: sandboxed.strings,
      rawBytes: retainedBytes ?? await file.arrayBuffer(),
      rawSourceFormat: "custom-original",
      importRecipe: sandboxed.classification.recipe,
      importClassification: sandboxed.classification,
    }],
  }
}

function normalizeImportedDirection(value: string | undefined | null): "ltr" | "rtl" | undefined {
  const normalized = value?.trim().toLowerCase()
  return normalized === "ltr" || normalized === "rtl" ? normalized : undefined
}

export interface ImportFileResult {
  refs: FileReference[]
  /** Speaker→cellId pairs from every subtitle cue, sharing the same cellIds as
   *  the uploaded cells (single parse). Empty for non-subtitle formats. */
  speakerPairs: SpeakerAssignment[]
  skipped?: { book: string; reason: string }[]
}

/** Stable domain kind is intentionally distinct from the parser/extension.
 * TMX files participate in translation-memory retrieval even though their
 * deterministic parser id remains `tmx`. */
export function importedFileKind(fileType: FileType): string {
  return fileType === "tmx" ? TRANSLATION_MEMORY_FILE_KIND : fileType
}

/** Merge caller-supplied provenance into the versioned import summary. */
function manifestWithOrigin(
  manifest: object,
  origins: ReadonlyMap<string, Record<string, unknown>> | undefined,
  fileName: string,
): object {
  const origin = origins?.get(fileName.trim().toLowerCase()) ?? origins?.get("*")
  return origin ? { ...manifest, origin } : manifest
}

// A receipt for this import only. Keep it off persisted project file metadata.
// AQU-2997: only an import that did NOT validate its own text leaves one, since
// the receipt exists to offer "Validate imported books" afterwards.
const importedWithTargetText = new WeakSet<FileReference>()

export function importedBookIdsForValidation(refs: readonly FileReference[]): string[] {
  const books = refs.filter(ref => ref.bookCode)
  return books.some(ref => importedWithTargetText.has(ref)) ? books.map(ref => ref.id) : []
}

/**
 * Import a single user-supplied file. Each `ImportResult` (one per book for
 * USFM, one overall for single-blob formats) becomes one Aquilla File with
 * a chain of `source.cell.create` events.
 *
 * Returns `refs` (same as before) plus `speakerPairs` — the (cellId, speaker)
 * pairs produced by the *same* `buildBulkCellsWithSpeakers` call that minted
 * the uploaded cells, so the cellIds are guaranteed to match.
 */
export async function importFile(
  file: File,
  ctx: ImportContext,
  prepared?: PreparedImportFile,
): Promise<ImportFileResult> {
  const service = new ImportService<ImportContext, FileReference>({
    detectFileType,
    isMediaFileType,
    parseFile,
    emitMediaFile,
    emitParsedFile,
  })
  const ready = prepared ?? await prepareImportFile(file, ctx)
  if (ctx.sidebarReimport && ready.results.length !== 1) {
    throw new LocalizedError(t("importExport.reimport.oneDocument"))
  }
  const sharedArtifact = ready.results.find((result) => result.sharedSourceArtifact)?.sharedSourceArtifact
  const multiResult = ready.results.length > 1
  const imported = await service.importFile(
    file,
    multiResult ? { ...ctx, deferPublication: true } : ctx,
    ready,
  )
  if (!multiResult) return { refs: imported.refs, speakerPairs: imported.speakerPairs }

  if (sharedArtifact && imported.refs.length > 0) {
    const artifactId = uuidv7()
    await uploadSourceOriginal({
      projectId: ctx.projectId,
      fileId: imported.refs[0].id,
      artifactId,
      artifactName: sharedArtifact.name,
      bytes: sharedArtifact.bytes,
      format: sharedArtifact.format,
      bindingRole: "support",
      memberPath: imported.refs[0].name,
      profileId: `builtin:multi-${sharedArtifact.format}`,
      profileVersion: "1",
      fidelity: "preserved-only",
      updateSourceSidecar: false,
      getToken: ctx.getToken,
      signal: ctx.signal,
    })
    for (const ref of imported.refs.slice(1)) {
      await bindSourceArtifact({
        projectId: ctx.projectId,
        fileId: ref.id,
        artifactId,
        memberPath: ref.name,
        profileId: `builtin:multi-${sharedArtifact.format}`,
        profileVersion: "1",
        fidelity: "preserved-only",
        getToken: ctx.getToken,
        signal: ctx.signal,
      })
    }
  }

  const existingFileIds = new Set(ctx.reimportFileIds?.values() ?? [])
  const refs: FileReference[] = []
  const skipped: { book: string; reason: string }[] = []
  for (const ref of imported.refs) {
    if (existingFileIds.has(ref.id)) {
      refs.push(ref)
      continue
    }
    try {
      await publishStagedImport({
        projectId: ctx.projectId,
        fileId: ref.id,
        getToken: ctx.getToken,
        signal: ctx.signal,
      })
      refs.push(ref)
    } catch (error) {
      skipped.push({
        book: ref.name,
        reason: `publication failed: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }
  if (refs.length === 0 && skipped.length > 0) {
    throw new LocalizedError(t("importExport.errors.importCouldNotPublish", { reason: skipped[0].reason }))
  }
  return { refs, speakerPairs: imported.speakerPairs, ...(skipped.length ? { skipped } : {}) }
}

/** AQU-2551: a PDF whose name lost its extension ("report", "x.pdf.download")
 *  is still a PDF, and must not take the unknown-file path to the AI sandbox.
 *  Review finding 13 / re-review finding 9: its header ("%PDF-") is taken
 *  where pdf.js takes it (shared/pdf-header); a text file that mentions
 *  "%PDF-" mid-line is not a PDF. */
async function pdfByContent(file: File): Promise<FileType | null> {
  return hasPdfHeader(new Uint8Array(await file.slice(0, 1024).arrayBuffer())) ? "pdf" : null
}

/** Parse/classify exactly once so preview and commit use the same immutable
 * recipe and parsed units. Deterministic content sniffing precedes AI. */
export async function prepareImportFile(
  file: File,
  ctx: PrepareImportContext,
): Promise<PreparedImportFile> {
  if (file.size === 0) throw new LocalizedError(t("importExport.errors.emptyFile", { fileName: file.name }))
  const typeByName = detectFileType(file.name)
  // A film or recording is checked against its own 2 GB ceiling where it is
  // uploaded, in parts (emitMediaFile, AQU-1853). The 95 MB ceiling below is
  // the text source's: run first, it refused every film over 95 MB, so the
  // media ceiling could never be reached (AQU-2344).
  if (typeByName && isMediaFileType(typeByName)) return { fileType: typeByName, results: [] }
  // Fail before parsing/decompression and before any server event. The same
  // ceiling is enforced again by the artifact route as a trust boundary.
  assertSourceUploadByteLength(file.size)
  const extensionType = typeByName ?? await pdfByContent(file)
  if (extensionType) {
    // Opaque packages need their deterministic binary adapter. Textual
    // extensions are sniffed as content first so a USFM document named .txt,
    // or an XLIFF named .xml by an upstream tool, is not flattened as prose.
    try {
      if (extensionType === "docx" || extensionType === "pdf" || extensionType === "pptx" || extensionType === "idml" || extensionType === "epub") {
        return preparedParsedFile(
          file,
          extensionType,
          await parseFile(
            file,
            extensionType,
            extensionType === "idml"
              ? { signal: ctx.signal, onIdmlProgress: ctx.onIdmlProgress }
              : { cellUnit: ctx.cellUnit, onPdfProgress: ctx.onPdfProgress },
          ),
        )
      }
      const bytes = await file.arrayBuffer()
      const text = decodeImportText(bytes, file.name)
      const sniffedType = sniffKnownTextFile(text)
      const fileType = sniffedType ?? extensionType
      let analysisError: unknown
      if (
        ctx.identityToken
        && sniffedType === null
        && shouldUseAiForKnownText(fileType, text)
      ) {
        try {
          const assisted = await classifyAndParseUnknownText(file, {
            identityToken: ctx.identityToken,
            projectId: ctx.projectId,
            sourceLanguage: ctx.sourceLanguage,
            targetLanguage: ctx.targetLanguage,
            signal: ctx.signal,
          }, { text, bytes })
          return {
            fileType: "custom",
            results: [{
              name: file.name,
              strings: assisted.strings,
              rawBytes: bytes,
              rawSourceFormat: "custom-original",
              importRecipe: assisted.classification.recipe,
              importClassification: assisted.classification,
            }],
          }
        } catch (error) {
          // A well-defined built-in parser is still a safe fallback when model
          // infrastructure is unavailable. Make that downgrade explicit in the
          // mandatory preview instead of failing or silently flattening data.
          analysisError = error
        }
      }
      const prepared = preparedParsedFile(file, fileType, await parseFile(file, fileType, {
        excludeFrontMatter: ctx.excludeFrontMatter,
        cellUnit: ctx.cellUnit,
      }))
      if (analysisError) {
        prepared.results = prepared.results.map((result) => ({
          ...result,
          importNotices: [...(result.importNotices ?? []), {
            code: "basic-parser-fallback" as const,
            severity: "warning" as const,
            message: t("importExport.notices.basicParserFallback"),
          }],
        }))
      }
      return prepared
    } catch (error) {
      // IDML is an opaque UCF/ZIP package with a strict, versioned parser.
      // Never flatten or execute generated parser code against it: doing so
      // discards its source-artifact and locator contract and can only produce
      // a non-round-trippable "custom" import.
      if (extensionType === "idml") throw error
      // AQU-2551: a PDF the reader refuses (scanned, empty, locked, damaged)
      // is told why. The sandbox cannot read a scan or open a locked file
      // either, and would only make a slower, different guess at the rest.
      if (extensionType === "pdf") throw error
      if (!ctx.identityToken) throw error
      return prepareSandboxImport(file, { ...ctx, identityToken: ctx.identityToken }, error)
    }
  }

  let inspected: Awaited<ReturnType<typeof readUnknownTextFile>> | undefined
  let declarativeError: unknown
  try {
    inspected = await readUnknownTextFile(file, ctx.signal)
    const sniffedType = sniffKnownTextFile(inspected.text)
    if (sniffedType) {
      return preparedParsedFile(file, sniffedType, await parseFile(file, sniffedType, {
        excludeFrontMatter: ctx.excludeFrontMatter,
        cellUnit: ctx.cellUnit,
      }))
    }
    if (!ctx.identityToken) {
      throw new LocalizedError(t("importExport.errors.unsupportedFileTypeSignIn", { fileName: file.name }))
    }
    const assisted = await classifyAndParseUnknownText(file, {
      identityToken: ctx.identityToken,
      projectId: ctx.projectId,
      sourceLanguage: ctx.sourceLanguage,
      targetLanguage: ctx.targetLanguage,
      signal: ctx.signal,
    }, inspected)
    return {
      fileType: "custom",
      results: [{
        name: file.name,
        strings: assisted.strings,
        rawBytes: inspected.bytes,
        rawSourceFormat: "custom-original",
        importRecipe: assisted.classification.recipe,
        importClassification: assisted.classification,
      }],
    }
  } catch (error) {
    declarativeError = error
  }
  if (!ctx.identityToken) throw declarativeError

  // The safe declarative recipe is the preferred AI path. Only formats it
  // cannot decode or express are escalated to generated code, and that code
  // executes in the isolated import sandbox—not in this browser/runtime.
  return prepareSandboxImport(
    file,
    { ...ctx, identityToken: ctx.identityToken },
    declarativeError,
    inspected?.bytes,
  )
}

export async function importEBible(
  translation: EBibleTranslation,
  ctx: ImportContext,
  onProgress?: (p: EBibleProgress) => void,
  signal?: AbortSignal,
): Promise<FileReference[]> {
  onProgress?.({ phase: "download", received: 0, total: 0 })

  const { fetchTranslationText, parseEBibleCorpus } = await import("./parsers/ebible")
  const corpusText = await fetchTranslationText(
    translation.id,
    (received, total) => onProgress?.({ phase: "download", received, total }),
    signal,
  )

  onProgress?.({ phase: "parse" })
  const strings = parseEBibleCorpus(corpusText)
  if (strings.length === 0) {
    // Many eBible translations marked "downloadable" have empty corpus files —
    // the text is omitted for copyright reasons (only newlines are present).
    throw new LocalizedError(t("importExport.errors.ebibleEmptyCorpus", { title: translation.title }))
  }

  onProgress?.({ phase: "save", cellsEnqueued: 0, cellsTotal: strings.length })

  const fileName = `${translation.title} (${translation.id})`

  // eBible has no speaker tags — ignore speakerPairs.
  return emitScriptureBooks(
    strings,
    {
      fileType: "ebible",
      singleFileName: fileName,
      rawSourceFormat: "ebible",
      wholeRawSource: corpusText,
      // A book's slice of a vref-aligned corpus is the same one-line-per-verse
      // shape, so each per-book file gets a valid original of its own rather
      // than 66 copies of the whole Bible. Same trade the multi-book USFM split
      // makes: content-only fidelity, per-book skeleton.
      bookRawSource: (slice) => slice.strings.map((string) => string.original).join("\n"),
    },
    {
      ...ctx,
      sourceTextDirection: normalizeImportedDirection(translation.textDirection) ?? ctx.sourceTextDirection,
      signal: signal ?? ctx.signal,
    },
    (enqueued, total) => {
      onProgress?.({ phase: "save", cellsEnqueued: enqueued, cellsTotal: total })
      ctx.onCellEnqueued?.(enqueued, total)
    },
  )
}

/**
 * Emit parsed scripture cells as one source file per book (AQU-1187).
 *
 * The web-catalog scripture importers (eBible, Hello AO) parse a whole
 * selection in one pass, so the split happens here rather than in the parser.
 * Books are emitted in parse order — both parsers already produce canonical
 * order — and each file carries its `bookCode`, which is what lets the sidebar
 * group them into OT/NT and order them canonically (AQU-1084). Cells the split
 * cannot attribute to a known book keep the old single-file shape.
 *
 * Progress is reported cumulatively across books so the dialog's bar stays
 * monotonic over a 31k-cell whole-Bible import.
 */
async function emitScriptureBooks(
  strings: TranslatableString[],
  spec: {
    fileType: FileType
    /** Name used when the import is not split (one book, or no book codes). */
    singleFileName: string
    rawSourceFormat: SourceArtifactFormat
    wholeRawSource: string
    /** The raw original for one book, when the import is split per book. */
    bookRawSource: (slice: BookSlice) => string
  },
  ctx: ImportContext,
  onCellsEnqueued: (enqueued: number, total: number) => void,
): Promise<FileReference[]> {
  const slices = splitStringsByBook(strings)
  const total = strings.length

  if (slices === null || slices.length === 1) {
    const { ref } = await emitParsedFile(
      {
        name: spec.singleFileName,
        strings,
        rawSource: spec.wholeRawSource,
        rawSourceFormat: spec.rawSourceFormat,
        // One book still learns its code, so a single-book import groups under
        // its testament instead of landing in "Ungrouped".
        ...(slices?.length === 1 ? { bookCode: slices[0].bookCode } : {}),
      },
      spec.fileType,
      { ...ctx, onCellEnqueued: (count) => onCellsEnqueued(count, total) },
    )
    return [ref]
  }

  const refs = new Array<FileReference>(slices.length)
  const perBookEnqueued = new Array<number>(slices.length).fill(0)
  const reportTotal = () => {
    const sum = perBookEnqueued.reduce((acc, n) => acc + n, 0)
    onCellsEnqueued(sum, total)
  }
  const deferPerBook = !ctx.deferPublication && slices.length > 1
  const CONCURRENCY = Math.min(6, slices.length)
  let nextIdx = 0
  const worker = async (): Promise<void> => {
    while (nextIdx < slices.length) {
      const idx = nextIdx++
      const slice = slices[idx]
      const { ref } = await emitParsedFile(
        {
          name: getBookName(slice.bookCode) ?? slice.bookCode,
          strings: slice.strings,
          rawSource: spec.bookRawSource(slice),
          rawSourceFormat: spec.rawSourceFormat,
          bookCode: slice.bookCode,
          roundTripFidelity: "content-only",
        },
        spec.fileType,
        {
          ...ctx,
          ...(deferPerBook ? { deferPublication: true } : {}),
          onCellEnqueued: (count) => {
            perBookEnqueued[idx] = count
            reportTotal()
          },
        },
      )
      refs[idx] = ref
      perBookEnqueued[idx] = slice.strings.length
      reportTotal()
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()))
  if (deferPerBook) {
    await publishStagedImportBatch({
      projectId: ctx.projectId,
      files: refs.map((ref) => ({ fileId: ref.id })),
      getToken: ctx.getToken,
      signal: ctx.signal,
    })
  }
  return refs
}

// ---------------------------------------------------------------------------
// Open Bible Stories (OBS) → source file
// ---------------------------------------------------------------------------

/** door43 (Gitea) repo coordinates for the English OBS source, mirroring the
 *  codex-editor extension's downloadObsRepository. */
const OBS_REPO = {
  // Same-origin resource proxy when configured (AQU-627); no-op when unset.
  baseUrl: proxyOrigin("https://git.door43.org"),
  owner: "unfoldingWord",
  repo: "en_obs",
  branch: "master",
  contentPath: "content",
} as const

/** One OBS story markdown file (name + raw content). */
export interface ObsStoryFile {
  name: string
  content: string
}

/**
 * List the story `.md` files in the OBS repo's content directory via the Gitea
 * contents API, then fetch each one's raw markdown. Mirrors the editor's
 * fetchRepositoryContents + fetchRawFileContent. Only the numbered story files
 * (`NN.md`) are kept, sorted by story number.
 */
async function downloadObsStoryFiles(
  onProgress?: (received: number, total: number) => void,
  signal?: AbortSignal,
): Promise<ObsStoryFile[]> {
  const apiUrl = `${OBS_REPO.baseUrl}/api/v1/repos/${OBS_REPO.owner}/${OBS_REPO.repo}/contents/${OBS_REPO.contentPath}?ref=${OBS_REPO.branch}`
  const listRes = await fetch(apiUrl, { signal })
  if (!listRes.ok) {
    // HTTP diagnostic — keyed frame; raw status kept on `.cause` for DevTools.
    throw new LocalizedError(t("importExport.errors.obsListFailed"), { cause: `HTTP ${listRes.status} ${listRes.statusText}` })
  }
  const contents = (await listRes.json()) as Array<{ type: string; name: string; path: string }>
  const mdFiles = contents
    .filter((item) => item.type === "file" && /^\d{2}\.md$/.test(item.name))
    .sort((a, b) => parseInt(a.name, 10) - parseInt(b.name, 10))

  const out: ObsStoryFile[] = []
  const failed: string[] = []
  for (let i = 0; i < mdFiles.length; i++) {
    if (signal?.aborted) throw new LocalizedError(t("importExport.errors.importCancelled"))
    const item = mdFiles[i]
    const rawUrl = `${OBS_REPO.baseUrl}/${OBS_REPO.owner}/${OBS_REPO.repo}/raw/branch/${OBS_REPO.branch}/${item.path}`
    const fileRes = await fetch(rawUrl, { signal })
    if (!fileRes.ok) {
      failed.push(`${item.name} (${fileRes.status})`)
      continue
    }
    out.push({ name: item.name, content: await fileRes.text() })
    onProgress?.(i + 1, mdFiles.length)
  }
  if (failed.length > 0) {
    // `failed` entries are "<file> (<status>)" data pairs, interpolated as-is.
    throw new LocalizedError(t("importExport.errors.obsDownloadIncomplete", { files: failed.join(", ") }))
  }
  if (out.length === 0) throw new LocalizedError(t("importExport.errors.obsNoFilesDownloaded"))
  return out
}

/**
 * Import English Open Bible Stories as a single source file.
 *
 * Each OBS frame (image line + following paragraph) becomes ONE cell carrying
 * its reference image in `metadata.attachments` — same model as the
 * codex-editor extension. The cells flow through the SAME bulk path as
 * importEBible (`emitParsedFile` → `bulkUploadSource` → `source.cell.create`
 * with `metadata`), so the frame images persist to `cells.metadata`.
 *
 * IMPLEMENTED: the parse + emit path is complete and identical in shape to
 * importEBible. The door43 fetch is implemented (Gitea contents API +
 * raw-file fetch, mirroring the editor's downloadObsRepository). Callers may
 * also pass pre-fetched story files via `storyFiles` to skip the network entirely
 * (used by tests / offline imports). All 50 stories are concatenated into one
 * file named "Open Bible Stories"; frame refs are `OBS <story>:<frame>`.
 */
export async function importObs(
  ctx: ImportContext,
  opts?: {
    /** Pre-fetched OBS story markdown files. When provided, no network is used. */
    storyFiles?: ObsStoryFile[]
    fileName?: string
  },
  onProgress?: (p: EBibleProgress) => void,
  signal?: AbortSignal,
): Promise<FileReference> {
  onProgress?.({ phase: "download", received: 0, total: 0 })

  const storyFiles =
    opts?.storyFiles ??
    (await downloadObsStoryFiles(
      (received, total) => onProgress?.({ phase: "download", received, total }),
      signal ?? ctx.signal,
    ))

  onProgress?.({ phase: "parse" })

  // One flat cell list across all stories, in story/frame order.
  const strings: TranslatableString[] = []
  for (const story of storyFiles) {
    strings.push(...parseObsStories(story.content, story.name))
  }
  if (strings.length === 0) {
    throw new LocalizedError(t("importExport.errors.obsNoFrames"))
  }

  onProgress?.({ phase: "save", cellsEnqueued: 0, cellsTotal: strings.length })

  const fileName = opts?.fileName ?? "Open Bible Stories"

  const { ref } = await emitParsedFile(
    {
      name: fileName,
      strings,
      rawSource: JSON.stringify(storyFiles),
      rawSourceFormat: "obs-package",
    },
    "obs",
    {
      ...ctx,
      signal: signal ?? ctx.signal,
      onCellEnqueued: (count, total) => {
        onProgress?.({ phase: "save", cellsEnqueued: count, cellsTotal: total })
        ctx.onCellEnqueued?.(count, total)
      },
    },
  )
  return ref
}

/**
 * Import a Hello AO (bible.helloao.org) translation as a source file.
 *
 * Always fetches the whole-translation bulk endpoint (`complete.json`) in a
 * single request — never per-chapter fan-out — and filters to `selectedBooks`
 * (USFM codes; null/empty = whole bible) client-side. Reuses EBibleProgress
 * since the phases are identical.
 */
export async function importHelloao(
  translation: HelloaoTranslation,
  selectedBooks: ReadonlySet<string> | null,
  ctx: ImportContext,
  onProgress?: (p: EBibleProgress) => void,
  signal?: AbortSignal,
): Promise<FileReference[]> {
  onProgress?.({ phase: "download", received: 0, total: 0 })

  let rawComplete = ""
  const complete = await fetchHelloaoComplete(
    translation.id,
    (received, total) => onProgress?.({ phase: "download", received, total }),
    signal,
    (raw) => { rawComplete = raw },
  )

  onProgress?.({ phase: "parse" })
  const strings = parseHelloaoComplete(complete, selectedBooks)
  if (strings.length === 0) {
    throw new LocalizedError(t("importExport.errors.helloaoNoVerses", { title: translation.englishName || translation.name }))
  }

  onProgress?.({ phase: "save", cellsEnqueued: 0, cellsTotal: strings.length })

  const fileName = `${translation.englishName || translation.name} (${translation.id})`

  return emitScriptureBooks(
    strings,
    {
      fileType: "helloao",
      singleFileName: fileName,
      rawSourceFormat: "helloao",
      wholeRawSource: rawComplete || JSON.stringify(complete),
      // Hello AO's payload is already per-book, so a book's original is the
      // same envelope carrying just that book — valid on its own, and it keeps
      // a whole-Bible import from storing the bulk payload 66 times.
      bookRawSource: (slice) => JSON.stringify({
        ...complete,
        books: complete.books.filter((book) => book.id.toUpperCase() === slice.bookCode),
      }),
    },
    {
      ...ctx,
      sourceTextDirection: normalizeImportedDirection(translation.textDirection) ?? ctx.sourceTextDirection,
      signal: signal ?? ctx.signal,
    },
    (enqueued, total) => {
      onProgress?.({ phase: "save", cellsEnqueued: enqueued, cellsTotal: total })
      ctx.onCellEnqueued?.(enqueued, total)
    },
  )
}

/**
 * Import a Macula TSV file (Hebrew or Greek) as a source file.
 *
 * Parses the TSV into verse cells + per-word morphology rows. The cells are
 * uploaded via the normal bulkUploadSource path (import-route.ts), and the
 * morph rows are uploaded separately to /import-morph. On success returns one
 * FileReference (one book per file, per the Macula format).
 *
 * The import carries per-file source_language: 'hbo' for OT books, 'grc' for NT.
 */
export async function importMacula(
  file: File,
  ctx: Pick<ImportContext, "projectId" | "author" | "getToken">,
  onProgress?: (p: MaculaProgress) => void,
): Promise<FileReference[]> {
  onProgress?.({ phase: "parse" })

  assertSourceUploadByteLength(file.size)
  const rawBytes = await file.arrayBuffer()
  const text = decodeImportText(rawBytes, file.name)
  const { strings, morphRows, bookCode, sourceLanguage } = parseMaculaTsv(text)

  if (strings.length === 0) {
    throw new LocalizedError(t("importExport.errors.maculaNoVerses"))
  }

  // Build bulk cells (no speaker pairs needed for Macula).
  const { cells } = buildBulkCellsWithSpeakers(strings, {
    fileName: bookCode,
    fileType: "usfm",
    profileId: "builtin:macula-bible",
    profileVersion: "1",
  })
  const fileId = uuidv7()

  // Derive a display name: bookCode is the USFM book code (e.g. "GEN").
  // Use a human-readable form when possible; fall back to the raw code.
  const displayName = bookCode

  onProgress?.({ phase: "save", cellsEnqueued: 0, cellsTotal: cells.length })

  await bulkUploadSource({
    projectId: ctx.projectId,
    fileId,
    file: {
      id: uuidv7(),
      name: displayName,
      fileType: "usfm",
      role: "source",
      kind: "usfm",
      importFormat: "macula-bible",
      parserVersion: "macula-tsv-v1",
      sourceLanguage,
      bookCode,
      corpusMarker: sourceLanguage === "hbo" ? "OT" : "NT",
    },
    cells,
    rawBytes,
    rawSourceFormat: "macula-tsv",
    ...(REVISION_IMPORT_ENABLED && VIRTUAL_SOURCE_CELLS_ENABLED
      ? {
          revision: {
            stamp: normalizeRevisionStamp("macula-tsv-v1", "macula-tsv"),
            units: revisionUnitsFromCells(cells, { preserveCellIds: true }),
          },
        }
      : {}),
    deferPublication: true,
    getToken: ctx.getToken,
    onProgress: (count, total) => {
      onProgress?.({ phase: "save", cellsEnqueued: count, cellsTotal: total })
    },
  })

  // Build flat morph row list, keyed by cellId (parallel to strings/cells).
  // cells[i].cellId corresponds to strings[i] / morphRows[i].
  const allMorphRows: MorphRow[] = []
  for (let i = 0; i < cells.length; i++) {
    const cellId = cells[i].cellId
    const wordMorphs = morphRows[i] ?? []
    for (const w of wordMorphs) {
      const row: MorphRow = {
        cell_id: cellId,
        word_seq: w.word_seq,
        surface: w.surface,
      }
      if (w.lemma) row.lemma = w.lemma
      if (w.morph_code) row.morph_code = w.morph_code
      if (w.strongs_h) row.strongs_h = w.strongs_h
      if (w.strongs_g) row.strongs_g = w.strongs_g
      allMorphRows.push(row)
    }
  }

  // Morphology is required data for this format. Keep the file staged until
  // every row is durable; a failure remains retryable and never exposes a
  // deceptively complete source file.
  if (allMorphRows.length > 0) {
    onProgress?.({ phase: "morph", morphEnqueued: 0, morphTotal: allMorphRows.length })
    await bulkUploadMorphRows({
      projectId: ctx.projectId,
      fileId,
      rows: allMorphRows,
      getToken: ctx.getToken,
      onProgress: (count, total) => {
        onProgress?.({ phase: "morph", morphEnqueued: count, morphTotal: total })
      },
    })
  }

  await publishStagedImport({ projectId: ctx.projectId, fileId, getToken: ctx.getToken })

  return [
    {
      id: fileId,
      name: displayName,
      type: "usfm",
      createdAt: new Date().toISOString(),
      cellCount: cells.length,
      corpusMarker: sourceLanguage === "hbo" ? "OT" : "NT",
    },
  ]
}

/**
 * Import a Translation Notes TSV file as a `translation-notes` file.
 *
 * Each TSV row (with a valid book/chapter/verse) becomes one cell whose
 * `canonicalRef` is set to "<book> <chapter>:<verse>". The TN sidebar in the
 * cell editor looks up cells by canonicalRef across all TN files in the project.
 *
 * Persistence choice: client-side parse + standard bulkUploadSource (same path
 * as every other text import). No server-side migration is needed because the
 * `canonical_ref` column is already present on the cells projection. The TN
 * sidebar reads cells from the server's existing cells-read route, filtered
 * client-side by `canonicalRef`. This avoids a new DB table or migration number.
 */
export async function importTranslationNotes(
  file: File,
  ctx: Pick<ImportContext, "projectId" | "author" | "getToken">,
  onProgress?: (p: TnProgress) => void,
): Promise<FileReference> {
  onProgress?.({ phase: "parse" })

  assertSourceUploadByteLength(file.size)
  const rawBytes = await file.arrayBuffer()
  const text = decodeImportText(rawBytes, file.name)
  const { strings, skippedCount, fileNameBooks } = parseTnTsv(text, file.name)

  if (strings.length === 0) {
    // AQU-2487 (browser pass, Nov 12): when the file name is why the rows have
    // no book, say so; the columns sentence sent people to the wrong place.
    throw new LocalizedError(
      fileNameBooks
        ? fileNameBooks.length > 1
          ? t("importExport.errors.tnFileNameHoldsBooks", {
              books: fileNameBooks.join(", "),
              example: `tn_${fileNameBooks[0]}.tsv`,
            })
          : t("importExport.errors.tnFileNameNoBook")
        : skippedCount > 0
          ? t("importExport.errors.tnNoValidRowsWithSkipped", { count: skippedCount })
          : t("importExport.errors.tnNoValidRows"),
    )
  }

  const { cells } = buildBulkCellsWithSpeakers(strings, {
    fileName: file.name,
    fileType: "tsv",
    profileId: "builtin:translation-notes",
    profileVersion: "1",
  })
  const fileId = uuidv7()

  onProgress?.({ phase: "save", cellsEnqueued: 0, cellsTotal: cells.length, skippedCount })

  await bulkUploadSource({
    projectId: ctx.projectId,
    fileId,
    file: {
      id: uuidv7(),
      name: file.name,
      fileType: "tsv",
      role: "source",
      kind: TRANSLATION_NOTES_FILE_KIND,
      importFormat: "tn-tsv",
      parserVersion: "tn-tsv-v1",
    },
    cells,
    rawBytes,
    rawSourceFormat: "tn-tsv",
    ...(REVISION_IMPORT_ENABLED && VIRTUAL_SOURCE_CELLS_ENABLED
      ? {
          revision: {
            stamp: normalizeRevisionStamp("tn-tsv-v1", "tn-tsv"),
            units: revisionUnitsFromCells(cells),
          },
        }
      : {}),
    getToken: ctx.getToken,
    onProgress: (count, total) => {
      onProgress?.({ phase: "save", cellsEnqueued: count, cellsTotal: total, skippedCount })
    },
  })

  return {
    id: fileId,
    name: file.name,
    type: "tsv",
    createdAt: new Date().toISOString(),
    cellCount: cells.length,
  }
}

/**
 * Import the note/prose cells from a partner's IDML package (AQU-1286).
 *
 * This is the generic half of the old publisher-specific notes importer. Which
 * template the package is, what counts as a note in it, and what to say when it
 * yields nothing are all the partner's business and travel in the `edition`
 * descriptor — see `src/lib/partners/types.ts` and
 * `docs/PARTNER-INTEGRATIONS.md`. Nothing here names a publisher, so deleting the
 * partner folders leaves this function compiling with no caller, which is
 * exactly the intended stripped state.
 *
 * The package parses through the same shared v2 engine as a plain IDML import,
 * so cells keep their protected anchors, exact locators, and preserved source
 * bytes — strict IDML export still works.
 */
export interface PartnerNotesImportOptions {
  /** Which of the partner's templates to read the package with. */
  edition: PartnerImportEdition
  /**
   * When true, cut long note lines into one cell per sentence.
   * When false, each line stays a single cell (lists still split per line).
   */
  splitSentences?: boolean
}

export interface PreparedPartnerNotes {
  name: string
  strings: TranslatableString[]
  bookCodes: string[]
  skippedScriptureCount: number
  frontBackMatter: boolean
}

/**
 * Parse a partner IDML package without writing it. Re-import uses this to
 * count added and updated cells before the user picks a choice; the commit
 * path parses again so a changed edition or sentence split cannot save a
 * stale read.
 */
export async function readPartnerNoteStrings(
  file: File,
  options: PartnerNotesImportOptions,
  extras?: {
    signal?: AbortSignal
    onProgress?: (p: PartnerImportProgress) => void
  },
): Promise<PreparedPartnerNotes> {
  const { edition } = options
  assertSourceUploadByteLength(file.size)
  extras?.onProgress?.({ phase: "parse" })

  // The worker transfers (detaches) its input, so the preserved source artifact
  // is read from the File a second time rather than shared with the parse buffer.
  const parseBuffer = await file.arrayBuffer()
  assertIdmlPackageBytes(parseBuffer, file.name)
  const parsed = await edition.parse(parseBuffer, {
    ...(extras?.signal ? { signal: extras.signal } : {}),
    onProgress: (idml: IdmlProgress) => extras?.onProgress?.({ phase: "parse", idml }),
    ...(options.splitSentences !== undefined
      ? { splitSentences: options.splitSentences }
      : {}),
  })

  // A volume that yields nothing was almost certainly read with the wrong
  // edition. A front/back matter volume that yields nothing is simply artwork —
  // the maps and plates hold no text — and still imports, so the file stays part
  // of the project and exports back unchanged.
  if (parsed.strings.length === 0 && !parsed.frontBackMatter) {
    throw new Error(edition.emptyImportMessage(file.name))
  }

  const name = file.name.replace(/\.idml$/i, "").replace(/[-_]?notes$/i, "").trim() || file.name
  return {
    name,
    strings: parsed.strings,
    bookCodes: parsed.bookCodes,
    skippedScriptureCount: parsed.skippedScriptureCount,
    frontBackMatter: parsed.frontBackMatter,
  }
}

export async function importPartnerNotes(
  file: File,
  ctx: ImportContext,
  onProgress: ((p: PartnerImportProgress) => void) | undefined,
  options: PartnerNotesImportOptions,
): Promise<FileReference> {
  const prepared = await readPartnerNoteStrings(file, options, {
    ...(ctx.signal ? { signal: ctx.signal } : {}),
    onProgress,
  })
  const { edition } = options
  const { name, strings, bookCodes, skippedScriptureCount } = prepared
  const normalized = normalizeTranslatableStrings(strings, {
    fileName: name,
    fileType: "idml",
    profileId: edition.profileId,
    profileVersion: "1",
    fidelity: "content-only",
  })

  onProgress?.({
    phase: "save",
    cellsEnqueued: 0,
    cellsTotal: strings.length,
    verseUnitCount: skippedScriptureCount,
  })

  const { ref } = await emitParsedFile(
    {
      name,
      originalName: file.name,
      strings,
      rawBytes: await file.arrayBuffer(),
      rawSourceFormat: "idml",
      roundTripFidelity: "content-only",
      corpusMarker: edition.corpusMarker,
      ...(bookCodes.length === 1 ? { bookCode: bookCodes[0] } : {}),
    },
    "idml",
    {
      ...ctx,
      onCellEnqueued: (uploaded, total) => {
        ctx.onCellEnqueued?.(uploaded, total)
        onProgress?.({
          phase: "save",
          cellsEnqueued: uploaded,
          cellsTotal: total,
          verseUnitCount: skippedScriptureCount,
        })
      },
    },
    normalized,
  )
  return ref
}


/** IDML is a UCF/ZIP package — reject anything that is not one before parsing. */
function assertIdmlPackageBytes(bytes: ArrayBuffer, fileName: string): void {
  const header = new Uint8Array(bytes.slice(0, 4))
  if (header[0] !== 0x50 || header[1] !== 0x4b || header[2] !== 0x03 || header[3] !== 0x04) {
    throw new LocalizedError(t("importExport.errors.invalidIdmlPackage", { fileName }))
  }
}

/**
 * Map parsed `TranslatableString[]` to `BulkImportCell[]` + speaker pairs (one
 * per cell). Chaining cells via `anchorCellId` and threading timecodes when
 * present. The speaker pairs share the same `cellId` as their cell so callers
 * can pass them straight to `buildCastAdditions`. Exported for testing.
 */
export function buildBulkCellsWithSpeakers(strings: TranslatableString[]): {
  cells: BulkImportCell[]
  speakerPairs: SpeakerAssignment[]
}
export function buildBulkCellsWithSpeakers(
  strings: TranslatableString[],
  options: {
    fileName?: string
    fileType?: FileType
    profileId?: string
    profileVersion?: string
    normalizedFile?: NormalizedImportFile
    speakerAsCastName?: boolean
  },
): {
  cells: BulkImportCell[]
  speakerPairs: SpeakerAssignment[]
}
export function buildBulkCellsWithSpeakers(
  strings: TranslatableString[],
  options: {
    fileName?: string
    fileType?: FileType
    profileId?: string
    profileVersion?: string
    normalizedFile?: NormalizedImportFile
    /**
     * AQU-2125: write each string's speaker onto its line as the line's
     * character (`metadata.cast_name`), so the import can cast the character
     * once instead of every line. Only for a fresh import: on a re-import the
     * incoming metadata wins the reconcile merge, so sending a name would
     * overwrite a character someone has since corrected.
     */
    speakerAsCastName?: boolean
  } = {},
): {
  cells: BulkImportCell[]
  speakerPairs: SpeakerAssignment[]
} {
  const normalizedFile = options.normalizedFile ?? normalizeTranslatableStrings(strings, {
    fileName: options.fileName ?? "import",
    fileType: options.fileType ?? "txt",
    profileId: options.profileId,
    profileVersion: options.profileVersion,
  })
  if (normalizedFile.units.length !== strings.length) {
    // Dev invariant — normalizer/parser desync indicates a bug in this
    // pipeline, not a user mistake; deliberately not translated.
    throw new Error("Normalized import unit count does not match parsed string count")
  }
  const cells: BulkImportCell[] = []
  const speakerPairs: SpeakerAssignment[] = []
  let prevCellId: string | null = null
  for (let seq = 0; seq < strings.length; seq++) {
    const str = strings[seq]
    const unit = normalizedFile.units[seq]
    const cellId = str.id || uuidv7()
    const speaker = str.speaker?.trim()
    const castNamed = Boolean(options.speakerAsCastName && speaker)
    const metadata = {
      ...(str.metadata ?? {}),
      ...(castNamed ? { cast_name: speaker } : {}),
      aquillaImport: aquillaImportMetadata(normalizedFile, unit),
      ...(str.paragraphStart ? { paragraphStart: true } : {}),
      // AQU-2184: the paragraph's own USFM marker, so the HTML export can
      // tell a \q2 poetry line from a \p paragraph. Deliberately NOT inside
      // `aquillaImport` — re-import replaces that envelope wholesale.
      ...(str.paragraphMarker ? { paragraphMarker: str.paragraphMarker } : {}),
    }
    cells.push({
      id: uuidv7(),
      cellId,
      anchorCellId: prevCellId,
      value: unit.sourceText,
      ...(unit.sourceHtml ? { valueHtml: unit.sourceHtml } : {}),
      ...(str.type !== undefined ? { type: str.type } : {}),
      ...(unit.canonicalRef ? { canonicalRef: unit.canonicalRef } : {}),
      ...(unit.startMs !== undefined && unit.endMs !== undefined ? { startMs: unit.startMs, endMs: unit.endMs } : {}),
      // Timeline-segment-model: intrinsic order key (import order). For
      // time-ordered files it is the tiebreak / home for untimed rows; for
      // sequence-ordered files it IS the order. `medium` defaults to 'text'
      // (absent), so only an explicit media import needs to set it.
      sequenceIndex: unit.physicalOrder,
      ...(str.medium ? { medium: str.medium } : {}),
      ...(str.paragraphStart ? { paragraphStart: true } : {}),
      // Extensible per-cell metadata (OBS frame attachments today). Threaded
      // into the bulk POST body verbatim → cells.metadata JSONB on the server.
      metadata,
    })
    speakerPairs.push({ cellId, speaker: str.speaker, ...(castNamed ? { castNamed: true } : {}) })
    prevCellId = cellId
  }
  return { cells, speakerPairs }
}

/**
 * Map parsed `TranslatableString[]` to `BulkImportCell[]`, chaining cells via
 * `anchorCellId` and threading timecodes when present. Exported so tests can
 * exercise the mapping in isolation.
 */
export function buildBulkCells(
  strings: TranslatableString[],
  options: {
    fileName?: string
    fileType?: FileType
    profileId?: string
    profileVersion?: string
    normalizedFile?: NormalizedImportFile
  } = {},
): BulkImportCell[] {
  return buildBulkCellsWithSpeakers(strings, options).cells
}

/**
 * How one parsed source file is recognised again across import attempts
 * (`resolveImportSession`). Deliberately the same shape of identity
 * `reimportKeysFor` uses — format, book, name — so retrying "Jonah.usfm" into
 * a project resolves the session the failed attempt left, while a different
 * file in the same project gets its own.
 */
export function importSessionKeyFor(
  fileType: FileType,
  result: { name: string; originalName?: string; bookCode?: string },
): string {
  const name = (result.originalName ?? result.name).trim().toLowerCase()
  return `${fileType}:${result.bookCode?.trim().toUpperCase() ?? ""}:${name}`
}

export interface EmitParsedFileResult {
  ref: FileReference
  /** (cellId, speaker) pairs from the same `buildBulkCellsWithSpeakers` call
   *  that produced the uploaded cells — cellIds are guaranteed to match. */
  speakerPairs: SpeakerAssignment[]
}

/**
 * Build `file.create` + N chained `source.cell.create` and stream them to the
 * server's bulk-import endpoint. Returns a `FileReference` plus the
 * `speakerPairs` from the single `buildBulkCellsWithSpeakers` call, so callers
 * can build cast assignments keyed to the real uploaded cellIds. Throws (with a
 * human-readable message) if the upload fails.
 */
export async function emitParsedFile(
  result: ImportResult,
  fileType: FileType,
  ctx: ImportContext,
  normalizedFile?: NormalizedImportFile,
): Promise<EmitParsedFileResult> {
  const sidebar = ctx.sidebarReimport
    ? planSidebarReimport({
      mode: ctx.sidebarReimport.mode,
      targetFileId: ctx.sidebarReimport.targetFileId,
      uploadName: result.name,
      existingNames: ctx.sidebarReimport.existingNames,
      suffix: ctx.sidebarReimport.suffix,
      forkFileId: uuidv7(),
    })
    : null
  const existingFileId = sidebar
    ? sidebar.reconcileFileId
    : reimportKeysFor(result)
      .map((key) => ctx.reimportFileIds?.get(key))
      .find((id): id is string => Boolean(id))

  const normalized = normalizedFile ?? normalizeTranslatableStrings(result.strings, {
    fileName: result.name,
    fileType,
    profileId: fileType === "usfm"
      ? "builtin:usfm-lossless"
      : fileType === "idml"
        ? "builtin:idml-roundtrip"
        : `builtin:${fileType}`,
    profileVersion: fileType === "idml" ? "2" : "1",
    ...(result.roundTripFidelity ? { fidelity: result.roundTripFidelity } : {}),
  })

  // Chain cells via anchorCellId: the first cell's anchor is null (genesis —
  // first in file); each subsequent cell anchors on the prior cell's id.
  // Use buildBulkCellsWithSpeakers so we capture speakerPairs from the SAME
  // call that mints the cellIds — avoids the double-parse cellId mismatch.
  const { cells, speakerPairs } = buildBulkCellsWithSpeakers(result.strings, {
    normalizedFile: normalized,
    speakerAsCastName: !existingFileId,
  })

  // AQU-1859: a fresh import runs inside a resumable session, so a chunk that
  // fails half-way through a Bible can be retried into the same file instead
  // of leaving a hidden partial file behind and starting a second one. A
  // re-import of an EXISTING file already has its own identity and goes
  // through the reconcile path, which is not chunked.
  const session = existingFileId
    ? undefined
    : await resolveImportSession({
      projectId: ctx.projectId,
      importKey: importSessionKeyFor(fileType, result),
      fileName: sidebar?.displayName ?? result.name,
      cellKeys: cells.map((cell) => cell.cellId),
      chunkSize: BULK_IMPORT_CHUNK,
    })
  const fileId = existingFileId ?? session?.fileId ?? uuidv7()

  // Inside a session the event ids are derived from the file id rather than
  // minted per parse, so re-parsing the file to retry produces byte-identical
  // chunks and the already-landed ones replay as no-ops. Mutated in place
  // because `speakerPairs` is keyed to these same cell objects' `cellId`.
  if (session) {
    cells.forEach((cell, index) => {
      cell.id = importCellEventId(fileId, index, cell.cellId)
    })
  }

  const displayName = sidebar?.displayName ?? result.name
  const targets: TargetCommit[] = sidebar?.stripTargets ? [] : cells.flatMap((cell, index) => {
    const value = result.strings[index]?.translated
    const valueHtml = result.strings[index]?.translatedHtml
    return value || valueHtml
      ? [{
          id: session ? importCellEventId(fileId, index, cell.cellId, "target") : uuidv7(),
          cellId: cell.cellId,
          parentId: cell.id,
          value: value ?? "",
          ...(valueHtml !== undefined ? { valueHtml } : {}),
        }]
      : []
  })

  // Timeline-segment-model: subtitle imports are time-true (their cues carry
  // timecodes and the timeline is the spine); every text/document format is
  // sequence-true. Absent ⇒ the client treats a file as 'sequence', so we only
  // need to mark the time-ordered case explicitly.
  const orderedBy: OrderedBy = orderedByForFileType(fileType)

  // AQU-990: the bulk-import route rejects an oversized cell with a bare 413
  // after the whole payload has been chunked and uploaded. Check the same
  // ceiling here so an unsplittable section fails immediately, naming itself.
  try {
    assertImportCellsWithinSizeLimit(result.name, cells, targets)
  } catch (error) {
    // Nothing was uploaded, so hand the session key back here rather than
    // leaving this file un-resumable for the rest of the tab's life;
    // `bulkUploadSource` owns the release once the upload has started.
    if (session) releaseImportSession(session.key)
    throw error
  }

  const shared = {
    projectId: ctx.projectId,
    fileId,
    ...(session ? { session } : {}),
    file: {
      id: session?.fileEventId ?? uuidv7(),
      name: displayName,
      fileType,
      role: "source" as const,
      kind: importedFileKind(fileType),
      importFormat: fileType,
      parserVersion: `${normalized.profileId}@${normalized.profileVersion}`,
      importManifest: manifestWithOrigin(summarizeNormalizedImport(normalized), ctx.origins, result.name),
      sourceLanguage: ctx.sourceLanguage,
      targetLanguage: ctx.targetLanguage,
      sourceTextDirection: ctx.sourceTextDirection,
      targetTextDirection: ctx.targetTextDirection,
      orderedBy,
      ...(result.bookCode ? { bookCode: result.bookCode } : {}),
      ...(result.corpusMarker ? { corpusMarker: result.corpusMarker } : {}),
    },
    cells,
    rawSource: result.rawSource,
    rawSourceFormat: result.rawSourceFormat,
    rawBytes: result.rawBytes,
    artifactFidelity: normalized.fidelity,
    targets,
    targetLang: ctx.targetLang,
    validateTargets: resolveValidateOnImport(ctx),
    getToken: ctx.getToken,
    onProgress: ctx.onCellEnqueued,
    signal: ctx.signal,
  }
  // AQU-2459: a fresh import of a filter-backed format travels as one
  // revision; everything else keeps the N-row path until its format is
  // wrapped onto the contract.
  const reimport = !existingFileId
    ? false
    : sidebar?.fork && sidebar.sourceFileId
      ? "fork" as const
      : sidebar?.reviewChangedSource
        ? "review" as const
        : "update" as const
  const revision = canImportAsRevision({
    fileType,
    reimport,
    hasTargets: targets.length > 0,
    hasOriginalBytes: result.rawBytes !== undefined || result.rawSource !== undefined,
    cells,
  })
    ? {
        stamp: normalizeRevisionStamp(shared.file.parserVersion, fileType),
        units: revisionUnitsFromCells(cells, {
          preserveCellIds: targets.length > 0 || speakerPairs.length > 0,
        }),
      }
    : undefined

  if (existingFileId && revision) {
    // AQU-2459: "Update existing" aligns by content as one revision.
    await reviseSourceImport({ ...shared, revision })
  } else if (existingFileId) {
    await reconcileSourceImport({
      ...shared,
      ...(sidebar?.reviewChangedSource ? { reviewChangedSource: true as const } : {}),
      ...(sidebar?.fork && sidebar.sourceFileId
        ? { fork: true as const, sourceFileId: sidebar.sourceFileId }
        : {}),
    })
  } else {
    await bulkUploadSource({
      ...shared,
      ...(revision ? { revision } : {}),
      ...(!existingFileId && ctx.deferPublication ? { deferPublication: true } : {}),
    })
  }

  // Update and "Make updated copy" both keep the translations. A blank copy
  // has no existing file here, so it does not try to place styles.
  if (existingFileId && fileType === "idml" && ctx.alignReimportedIdml) {
    try {
      await alignReimportedIdmlFile({
        projectId: ctx.projectId,
        fileId,
        lane: ctx.targetLang,
        getToken: ctx.getToken,
        host: ctx.alignReimportedIdml,
        sourceLanguage: ctx.sourceLanguage ?? "",
        targetLanguage: ctx.targetLanguage ?? "",
        signal: ctx.signal,
        onProgress: (done, total) => {
          ctx.onPhase?.(t("importExport.upload.aligningIdmlStyles", {
            fileName: result.name,
            count: formatCount(done, activeLocale()),
            total: formatCount(total, activeLocale()),
          }))
          ctx.onAlignProgress?.(done, total)
        },
      })
    } catch (error) {
      console.warn("[idml-reimport] style alignment failed", error)
    }
  }

  const ref: FileReference = {
    id: fileId,
    name: displayName,
    type: fileType,
    createdAt: new Date().toISOString(),
    cellCount: cells.length,
    orderedBy,
    ...(normalized.units.some((unit) => (
      unit.address?.scheme === "scripture" || unit.address?.scheme === "scripture-structure"
    ))
      ? { hasScriptureContent: true }
      : {}),
    ...(ctx.sourceLanguage ? { sourceLanguage: ctx.sourceLanguage } : {}),
    ...(ctx.targetLanguage ? { targetLanguage: ctx.targetLanguage } : {}),
    ...(ctx.sourceTextDirection ? { sourceTextDirection: ctx.sourceTextDirection } : {}),
    ...(ctx.targetTextDirection ? { targetTextDirection: ctx.targetTextDirection } : {}),
    ...(result.corpusMarker ? { corpusMarker: result.corpusMarker } : {}),
    ...(normalized.profileId ? { importProfile: normalized.profileId } : {}),
    ...(result.originalName ? { originalName: result.originalName } : {}),
    ...(result.bookCode ? { bookCode: result.bookCode } : {}),
    ...(result.rawBytes || result.rawSource ? { hasOriginalSource: true as const } : {}),
  }
  if (ref.bookCode && !resolveValidateOnImport(ctx) && targets.some(target => target.value.trim())) {
    importedWithTargetText.add(ref)
  }
  return { ref, speakerPairs }
}

/** Subtitle + media formats are time-ordered (the timeline is the spine);
 *  every text/document format is sequence-ordered. */
export function orderedByForFileType(fileType: FileType): OrderedBy {
  return fileType === "vtt" || fileType === "srt" || fileType === "sbv" || isMediaFileType(fileType)
    ? "time"
    : "sequence"
}

export interface MediaSegmentSpec {
  cellId: string
  startMs?: number
  endMs?: number
  /** Playback window into the shared clip — the bytes are uploaded once, not N times. */
  trimStartMs?: number
  trimEndMs?: number
  transcription?: string
  metadata?: Record<string, unknown>
}

/**
 * AQU-2837: what an import's upload is part of, kept with its resume record:
 * the lines it makes (their times and words). A pick of the same file that
 * would make different lines (another subtitle file) doesn't carry on into the
 * earlier project file, whose staged lines are those of the earlier pick.
 */
export function mediaResumeTag(specs: readonly MediaSegmentSpec[], withText: boolean): string {
  return `media:${withText ? "text" : "whole"}:` + importCellFingerprint(specs.map((s) =>
    [s.startMs, s.endMs, s.trimStartMs, s.trimEndMs, s.transcription ?? ""].join(",")))
}

/**
 * Decode a media file and split it into per-line segment specs at detected
 * silences (Part B). Falls back to a single whole-file spec when decode fails
 * (e.g. a video container we can't decode here) or the split yields ≤1 region.
 * Never synthesizes timing — a fallback spec uses the real probed duration, or
 * is left untimed (editor flags it) if even that fails. Shared by the importer
 * (new file) and the media-lens attach flow (existing file).
 *
 * AQU-646 timing/trim split: cell TIMING (startMs/endMs) is TILED so the
 * segments partition the whole clip — playback can never skip the audio
 * between detected speech regions ("cuts, not deletions"). Attachment TRIMS
 * (trimStartMs/trimEndMs) stay at the tight detected boundaries — they feed
 * Whisper transcription and voice-reference extraction, which must not absorb
 * silence or neighboring speech.
 */
export async function computeMediaSegmentSpecs(
  file: File,
): Promise<{ durationMs: number | undefined; specs: MediaSegmentSpec[] }> {
  // AQU-1857: the analysis decode is sized to the recording — a 100-minute MP3
  // is decoded a minute at a time instead of as one multi-gigabyte PCM buffer.
  // `null` (platform can't decode) and an empty `segments` (too long to
  // analyse at all) both land on the single whole-file fallback below.
  const analysis = await analyseSpeechInFile(file, {
    probeDurationMs: (blob) => probeMediaDurationMs(blob).catch(() => undefined),
  }).catch(() => null)
  const durationMs = analysis?.durationMs ?? (await probeMediaDurationMs(file).catch(() => undefined))
  const segments = analysis?.segments ?? []
  return { durationMs, specs: mediaSegmentSpecsFromSpeech(segments, durationMs) }
}

/**
 * Detected speech → segment specs: tiled cell timing, tight trims, and the
 * single whole-clip spec when there is nothing to split. Split out of
 * `computeMediaSegmentSpecs` (AQU-1681) for a caller that found the speech
 * itself — a linked video's sound is analysed while it streams in, so
 * decoding it again here would only repeat the work.
 */
export function mediaSegmentSpecsFromSpeech(
  segments: readonly { startMs: number; endMs: number }[],
  durationMs: number | undefined,
): MediaSegmentSpec[] {
  const timings = tileSegments(segments, durationMs)
  return segments.length >= 2
    ? segments.map((s, i) => ({
        cellId: uuidv7(),
        startMs: timings[i].startMs,
        endMs: timings[i].endMs,
        trimStartMs: s.startMs,
        trimEndMs: s.endMs,
      }))
    : [{ cellId: uuidv7(), ...(durationMs !== undefined ? { startMs: 0, endMs: Math.round(durationMs) } : {}) }]
}

/**
 * AQU-2426: a recording brought in whole — one line over its measured length
 * (untimed if even that can't be read; the editor flags it). The line's
 * attachment plays the whole clip, so it has no trim.
 */
export async function wholeRecordingSpecs(
  file: Blob,
): Promise<{ durationMs: number | undefined; specs: MediaSegmentSpec[] }> {
  // AQU-2426 (review, Nov 9): what a browser records has no duration header,
  // so the probe alone left it a line with no length — nothing offered to
  // split it. Its length is measured by decoding instead.
  const durationMs = await probeMediaDurationMs(file).catch(() => measureByDecodingMs(file))
  return { durationMs, specs: mediaSegmentSpecsFromSpeech([], durationMs) }
}

/** Import source media as timed segments, preserving the uploaded clip once. */
export async function emitMediaFile(
  file: File,
  fileType: FileType,
  ctx: ImportContext,
): Promise<FileReference> {
  return createMediaFileCommit(file, fileType, ctx)()
}

/** Keep staging and blob identity through publication retries for one preview. */
export function createMediaFileCommit(
  file: File,
  fileType: FileType,
  ctx: ImportContext,
): () => Promise<FileReference> {
  let fileId = uuidv7()
  const publishEventId = uuidv7()
  const videoEventId = uuidv7()
  const videoId = ctx.mediaPictureUrl ? youTubeVideoId(ctx.mediaPictureUrl) : null
  const pictureUrl = videoId ? `https://www.youtube.com/watch?v=${videoId}` : undefined
  let storedType: FileType = fileType
  // AQU-2837: picking a file whose upload stopped (the tab closed, the
  // laptop slept) carries on into the project file that upload was going
  // into, sending only the parts still missing. `resumedFrom` is that file;
  // `mayResume` turns false once carrying on has failed for a reason other
  // than the connection (its file is gone), so the import starts over.
  const picked = pickedFileIdentity(file)
  let mayResume = true
  let resumedFrom: string | null = null
  const startOverIfStale = async (error: unknown) => {
    if (!resumedFrom || ctx.signal?.aborted || isNetworkFailure(error)) return false
    mayResume = false
    resumedFrom = null
    if (picked) await forgetUploadResume(ctx.projectId, picked).catch(() => {})
    return true
  }
  const prepare = async () => {
    if (ctx.mediaPictureUrl && !videoId) throw new LocalizedError(t("importExport.errors.youTubeLinkNeeded"))
    if (file.size === 0) throw new LocalizedError(t("importExport.errors.emptyFile", { fileName: file.name }))
    // AQU-1853: large media rides the multipart upload path, so the gate is
    // the whole-object ceiling, not the single-request one.
    if (file.size > MAX_AUDIO_OBJECT_BYTES) throw new LocalizedError(mediaFileTooLargeMessage(file.name))
    // A file named like a video but holding no picture (a browser recording
    // is a sound-only .webm) comes in as audio, with no film (import map D#2).
    storedType = await importedMediaType(file, fileType)
    ctx.signal?.throwIfAborted()
    const suppliedDuration = ctx.mediaTextSource
      ? await probeMediaDurationMs(file).catch(() => undefined) : undefined
    // AQU-2426: with no wording the recording comes in whole, one line over
    // its full length; nothing decodes it to look for pauses.
    const { durationMs, specs: timedSpecs } = ctx.mediaTextSource
      ? { durationMs: suppliedDuration, specs: createMediaCueSpecs(ctx.mediaTextSource.cues, suppliedDuration) }
      : await wholeRecordingSpecs(file)
    const ext = (file.name.split(".").pop() || "bin").toLowerCase()

    // AQU-2837: an earlier pick of this file that stopped mid-upload, with
    // the same lines: carry on into its project file.
    const resumeTag = mediaResumeTag(timedSpecs, Boolean(ctx.mediaTextSource))
    if (mayResume && picked) {
      const earlier = await findUploadResume(ctx.projectId, picked, ext, { tag: resumeTag }).catch(() => null)
      if (earlier) {
        fileId = earlier.fileId
        resumedFrom = earlier.fileId
      }
    }
    // Every id is made from the project file's id, so carrying on sends the
    // very same import again (the server keeps one of each) instead of a
    // second set of lines.
    const specs = timedSpecs.map((s, i) => ({ ...s, cellId: uuidv5(`media-line:${i}`, fileId) }))

    const cells: BulkImportCell[] = specs.map((s, i) => ({
      id: importCellEventId(fileId, i, s.cellId),
      cellId: s.cellId,
      anchorCellId: i === 0 ? null : specs[i - 1].cellId,
      value: file.name,
      medium: "media",
      sequenceIndex: i,
      ...(s.transcription ? { transcription: s.transcription } : {}),
      ...(s.metadata ? { metadata: s.metadata } : {}),
      ...(s.startMs !== undefined && s.endMs !== undefined ? { startMs: s.startMs, endMs: s.endMs } : {}),
    }))

    await bulkUploadSource({
      projectId: ctx.projectId,
      fileId,
      file: {
        id: uuidv5("media-file.create", fileId),
        name: file.name,
        fileType: storedType,
        role: "source",
        kind: importedFileKind(storedType),
        importFormat: storedType,
        parserVersion: "workspace-import-v1",
        sourceLanguage: ctx.sourceLanguage,
        targetLanguage: ctx.targetLanguage,
        sourceTextDirection: ctx.sourceTextDirection,
        targetTextDirection: ctx.targetTextDirection,
        orderedBy: "time",
      },
      cells,
      revision: buildSyntheticRevision({
        stamp: "workspace-import-v1",
        fileType,
        cells,
        preserveCellIds: true,
      }),
      deferPublication: true,
      getToken: ctx.getToken,
      onProgress: ctx.onCellEnqueued,
      signal: ctx.signal,
    })

    // Upload the media bytes ONCE, then attach the shared clip to each segment
    // cell with its trim window. Slot 'recording' is reused for the source clip;
    // a dedicated source-media slot is a later refinement.
    const textArtifact = ctx.mediaTextSource?.artifact
    if (textArtifact) {
      await uploadSourceOriginal({
        projectId: ctx.projectId, fileId, artifactId: uuidv5("media-text-original", fileId),
        bytes: textArtifact.bytes, format: textArtifact.format,
        artifactName: textArtifact.name, memberPath: textArtifact.name,
        bindingRole: "source", profileId: `builtin:media-cues-${textArtifact.format}`,
        profileVersion: "1", fidelity: "preserved-only", updateSourceSidecar: false,
        getToken: ctx.getToken, signal: ctx.signal,
      })
    }
    const audioId = buildAudioId(fileId)
    const artifactId = uuidv7()
    const upload = await uploadCellAudio({
      projectId: ctx.projectId,
      fileId,
      audioId,
      ext,
      blob: file,
      artifactId,
      artifactName: file.name,
      getSyncToken: (_p, f) => ctx.getToken(f),
      signal: ctx.signal,
      ...(ctx.onMediaUpload ? { onProgress: ctx.onMediaUpload } : {}),
      request: weakNetworkPartRequest,
      resumeTag,
    })
    // AQU-2837: Import and transcribe… reads the recording straight back to
    // find its lines. It is on this device already: kept in the audio cache
    // under its stored name, so it is never downloaded again (a film's
    // gigabyte on a hotspot). Only what this device can decode is kept.
    if (!ctx.mediaTextSource && ctx.mediaMode === "transcribe") await keepForTranscription(file, upload, durationMs)
    return { durationMs, specs, cells, upload }
  }
  let staged: ReturnType<typeof prepare> | null = null
  let inFlight: Promise<FileReference> | null = null
  let result: FileReference | null = null
  /** A failed run: the next one stages afresh under a new project file. */
  const reset = () => {
    staged = null
    fileId = uuidv7()
    resumedFrom = null
  }
  const run = async (): Promise<FileReference> => {
    ctx.signal?.throwIfAborted()
    if (!staged) staged = prepare()
    try {
      const { durationMs, specs, cells, upload } = await staged
      // Persist every attachment and reveal the staged file in one worker
      // transaction. If the response is lost after commit, publishStagedImport
      // retries the same event ids; never delete the clip on an ambiguous publish
      // failure because the server may already have made it live.
      await publishStagedImport({
        projectId: ctx.projectId,
        fileId,
        ...(pictureUrl || storedType === "video"
          ? { coreMediaUrl: pictureUrl ?? upload.url } : {}),
        publishEventId, videoEventId,
        attachments: specs.map((s) => ({
          cellId: s.cellId,
          audioId: `${upload.audioId}.${upload.ext}`,
          url: upload.url,
          slot: "recording",
          // AQU-1565 follow-up: the imported recording is the file's shared
          // programme audio, not a dub of each row (see attach-media.ts).
          role: "source",
          ...(s.transcription !== undefined ? { transcription: s.transcription } : {}),
          ...(file.type ? { mimeType: file.type } : {}),
          ...(durationMs !== undefined ? { durationMs: Math.round(durationMs) } : {}),
          ...(s.trimStartMs !== undefined && s.trimEndMs !== undefined
            ? { trimStartMs: s.trimStartMs, trimEndMs: s.trimEndMs }
            : {}),
        })),
        getToken: ctx.getToken,
        signal: ctx.signal,
      })

      // AQU-2426: only when the person chose Import and transcribe…, seed the
      // run that finds the lines from the words — the workspace's
      // import-completion handler consumes this (the cell store won't have
      // these cells, let alone their attachments, until an unawaitable
      // revalidate). A recording imported whole is left as it is.
      if (!ctx.mediaTextSource && ctx.mediaMode === "transcribe") recordMediaImportSeed({
        fileId,
        cells: buildMediaSeedCells({
          fileId,
          fileName: file.name,
          specs,
          audioId: `${upload.audioId}.${upload.ext}`,
          url: upload.url,
          ...(durationMs !== undefined ? { durationMs } : {}),
        }),
      })
      result = {
        id: fileId,
        name: file.name,
        type: storedType,
        createdAt: new Date().toISOString(),
        cellCount: cells.length,
        orderedBy: "time",
        hasOriginalSource: true,
        ...(pictureUrl || storedType === "video"
          ? { coreMediaUrl: pictureUrl ?? upload.url } : {}),
      }
      return result
    } catch (error) {
      // AQU-2837: carrying on into an earlier pick's project file failed for
      // a reason other than the connection: that file is gone (the server
      // refuses its lines). Start over cleanly, once, as a new file.
      if (await startOverIfStale(error)) {
        reset()
        return run()
      }
      // A failed stage starts afresh next time; a failed publish keeps its
      // staging and ids, and is sent again as it was.
      if (!(await staged!.then(() => true, () => false))) reset()
      throw error
    }
  }
  return () => {
    if (result) return Promise.resolve(result)
    if (inFlight) return inFlight
    inFlight = run().finally(() => { inFlight = null })
    return inFlight
  }
}

/**
 * Probe a media file's duration (ms) by loading it into a media element.
 * Rejects on failure; callers treat that as "unknown timing" (the segment is
 * flagged untimed, never given synthetic timecodes).
 */
export function probeMediaDurationMs(file: Blob): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const isVideo = file.type.startsWith("video/")
    const el = document.createElement(isVideo ? "video" : "audio")
    const cleanup = () => URL.revokeObjectURL(url)
    el.preload = "metadata"
    el.onloadedmetadata = () => {
      const sec = el.duration
      cleanup()
      if (Number.isFinite(sec) && sec > 0) resolve(sec * 1000)
      else reject(new Error("media duration unavailable"))
    }
    el.onerror = () => {
      cleanup()
      reject(new Error("failed to load media metadata"))
    }
    el.src = url
  })
}

/**
 * Round 6: best-effort duration probe for attach-time metadata. Races the
 * probe against a timeout (happy-dom never fires loadedmetadata; a corrupt
 * blob must not block the attach) and degrades to undefined — the attachment
 * simply carries no durationMs, exactly today's behavior.
 */
export async function probeDurationMsSafe(blob: Blob, timeoutMs = 15_000): Promise<number | undefined> {
  try {
    return await Promise.race([
      // MediaRecorder webm blobs carry NO duration header (Chrome writes no
      // Cues element), so the metadata probe sees Infinity and rejects — every
      // mic take then attached without a length and its chip fell back to
      // section width. Decoding the samples is authoritative; takes are short
      // so the cost is negligible.
      probeMediaDurationMs(blob).catch(() => decodeDurationMs(blob)),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), timeoutMs)),
    ])
  } catch {
    return undefined
  }
}

/** The most a recording may weigh to be decoded only to measure it: the whole
 *  file is held in memory, decoded. A long film never is. */
export const DECODE_TO_MEASURE_LIMIT_BYTES = 16 * 1024 * 1024

/**
 * AQU-2426 (review, Nov 9): a recording's length when its header has none
 * (what a browser records: a MediaRecorder .webm), by decoding it. For the
 * import's own measuring, after `probeMediaDurationMs` has failed. Undefined
 * when it is too big to decode whole or can't be decoded: the recording then
 * comes in unmeasured, as before.
 */
export async function measureByDecodingMs(file: Blob): Promise<number | undefined> {
  if (file.size > DECODE_TO_MEASURE_LIMIT_BYTES) return undefined
  return decodeDurationMs(file).catch(() => undefined)
}

/** Exact duration by decoding the samples. Throws when the platform can't. */
async function decodeDurationMs(blob: Blob): Promise<number> {
  const AC: typeof AudioContext | undefined =
    typeof window !== "undefined"
      ? window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined
  // Internal control-flow signals only — the caller (probeMediaDurationMs's
  // fallback chain) always catches these and falls back to `undefined`
  // duration; never surfaced to a user. Deliberately not translated.
  if (!AC) throw new Error("no AudioContext")
  const ctx = new AC()
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer())
    if (!(audio.duration > 0)) throw new Error("empty decode")
    return audio.duration * 1000
  } finally {
    void ctx.close?.()
  }
}

export interface ParatextImportProgress {
  phase: "parse" | "save"
  /** Localized name of the book currently being imported. */
  book?: string
  booksDone: number
  booksTotal: number
  /** Cells uploaded so far / total across the whole import (per-chunk
   *  granularity from the bulk uploader) — drives a smooth progress bar
   *  instead of one tick per book. Absent during the parse phase. */
  cellsDone?: number
  cellsTotal?: number
}

/** One book parsed and ready to commit — preview metadata plus the exact
 *  strings the commit phase will upload (parsed once, client-side). */
export interface ParatextBookPlan {
  book: ParatextBook
  strings: TranslatableString[]
  /** Verse refs that appear more than once in the book (surfaced in preview). */
  duplicateRefs: string[]
  /** Paratext-parity chapter/verse + marker findings for this book (AQU-1731),
   *  surfaced in preview next to the duplicate-ref count. */
  structureFindings: UsfmStructureFinding[]
  cellCount: number
}

/** A fully client-side-parsed Paratext project: everything the preview screen
 *  needs, and everything the commit phase uploads. Nothing has touched the
 *  network when this exists (AQU-310 preview-before-confirm). */
export interface ParatextPlan {
  project: ParatextProject
  books: ParatextBookPlan[]
  /** Whole ZIP/folder package, including Settings, BookNames, support files,
   * and any media members. One immutable artifact binds to every book file. */
  sourceArtifact?: ProjectSourceArtifact
  /** Support members the archive reader could not read and left out (AQU-1406).
   *  They still travel inside the preserved package; the commit phase reports
   *  them so a consultant sees what was passed over. */
  skippedEntries?: SkippedProjectEntry[]
}

/**
 * Parse a Paratext project entirely client-side — no uploads. Fast (pure
 * parsing), so the dialog can show a preview of every book's cells before the
 * user confirms the import.
 */
export async function prepareParatextProject(
  entries: ProjectEntryCollection,
  opts?: { excludeFrontMatter?: boolean },
): Promise<ParatextPlan> {
  const project = await assembleParatextProject(entries)
  if (!project) {
    throw new LocalizedError(t("importExport.errors.notAParatextProject"))
  }
  const books: ParatextBookPlan[] = project.books.map((book) => {
    const { strings, duplicateRefs, structureFindings } = usfmSectionToStrings(book.rawSource, {
      excludeFrontMatter: opts?.excludeFrontMatter,
    })
    return { book, strings, duplicateRefs, structureFindings, cellCount: strings.length }
  })
  // Materialize and validate the complete package during preview. Commit then
  // uploads these exact immutable bytes; a large folder-derived ZIP cannot
  // fail only after book files have already been staged.
  let sourceArtifact: ProjectSourceArtifact | undefined
  if (entries.sourceArtifact) {
    const bytes = await entries.sourceArtifact.bytes()
    assertSourceUploadSize(bytes)
    sourceArtifact = { ...entries.sourceArtifact, bytes: async () => bytes }
  }
  return {
    project,
    books,
    ...(sourceArtifact ? { sourceArtifact } : {}),
    ...(entries.skippedEntries?.length ? { skippedEntries: entries.skippedEntries } : {}),
  }
}

async function preserveParatextPackage(
  plan: ParatextPlan,
  bindings: Array<{ fileId: string; memberPath: string }>,
  ctx: Pick<ImportContext, "projectId" | "getToken" | "signal">,
  options: { bindingRole?: "support" | "target"; targetLang?: string } = {},
): Promise<void> {
  if (!plan.sourceArtifact || bindings.length === 0) return
  const artifactId = uuidv7()
  const bytes = await plan.sourceArtifact.bytes()
  await uploadSourceOriginal({
    projectId: ctx.projectId,
    fileId: bindings[0].fileId,
    artifactId,
    artifactName: plan.sourceArtifact.name,
    bytes,
    format: plan.sourceArtifact.format,
    bindingRole: options.bindingRole ?? "support",
    targetLang: options.targetLang,
    memberPath: bindings[0].memberPath,
    profileId: "builtin:paratext-project",
    profileVersion: "1",
    fidelity: "preserved-only",
    updateSourceSidecar: false,
    getToken: ctx.getToken,
    signal: ctx.signal,
  })
  const remainingBindings = bindings.slice(1)
  if (remainingBindings.length > 0) {
    await bindSourceArtifactBatch({
      projectId: ctx.projectId,
      artifactId,
      bindings: remainingBindings,
      profileId: "builtin:paratext-project",
      profileVersion: "1",
      fidelity: "preserved-only",
      bindingRole: options.bindingRole,
      targetLang: options.targetLang,
      getToken: ctx.getToken,
      signal: ctx.signal,
    })
  }
}

/** Bounded concurrency for multi-book Paratext imports so 66 books overlap
 *  network + R2 + revision latency instead of paying 66× serial round-trips. */
const PARATEXT_BOOK_CONCURRENCY = 6

export interface ParatextImportResult {
  refs: FileReference[]
  settings: ParatextSettings
  /** Books whose import failed, with the reason — surfaced so a consultant
   *  knows exactly what didn't come across (rather than a silent drop). */
  skipped: { book: string; reason: string }[]
}

/**
 * Import a whole Paratext project (a set of entries: Settings.xml, BookNames.xml,
 * and the SFM book files — from a folder selection or an unzipped archive).
 *
 * Each book becomes one Aquilla File, named in the project's own language
 * (BookNames), ordered canonically, tagged OT/NT, with the original bytes kept
 * as the round-trip side-car and the original filename retained. The project's
 * language/ISO/direction come back in `settings` so the caller can stamp them
 * on the Aquilla project.
 */
export async function importParatextProject(
  entries: ProjectEntry[],
  ctx: ImportContext,
  onProgress?: (p: ParatextImportProgress) => void,
): Promise<ParatextImportResult> {
  onProgress?.({ phase: "parse", booksDone: 0, booksTotal: 0 })
  const plan = await prepareParatextProject(entries)
  return commitParatextProject(plan, ctx, onProgress)
}

/** Members the archive reader left out before parsing, in the shape the import
 *  summary lists — so an unreadable support file is accounted for next to any
 *  book-level skips instead of vanishing (AQU-1406). */
function archiveSkips(plan: ParatextPlan): { book: string; reason: string }[] {
  return (plan.skippedEntries ?? []).map((entry) => ({ book: entry.name, reason: entry.reason }))
}

/**
 * Upload a prepared (client-side-parsed, user-confirmed) Paratext plan: each
 * book becomes one Aquilla File via the bulk endpoint. Progress fires per
 * upload chunk (cellsDone/cellsTotal across the whole plan), not just per
 * book, so the dialog bar moves every couple of seconds even on big books.
 */
export async function commitParatextProject(
  plan: ParatextPlan,
  ctx: ImportContext,
  onProgress?: (p: ParatextImportProgress) => void,
): Promise<ParatextImportResult> {
  const refs: FileReference[] = []
  const skipped = archiveSkips(plan)
  const total = plan.books.length
  // Source language defaults to the project's ISO code so the Aquilla project
  // inherits it (caller may override per source/target choice).
  const baseCtx: ImportContext = {
    ...ctx,
    deferPublication: true,
    sourceLanguage: plan.project.settings.languageIsoCode || ctx.sourceLanguage,
    sourceTextDirection: plan.project.settings.rightToLeft ? "rtl" : ctx.sourceTextDirection,
  }
  const isSkipped = (bookId: string) => ctx.skipKeys?.has(bookId.toUpperCase()) ?? false
  const cellsTotal = plan.books.reduce(
    (n, b) => n + (isSkipped(b.book.bookId) ? 0 : b.cellCount),
    0,
  )

  let done = 0
  const existingFileIds = new Set(ctx.reimportFileIds?.values() ?? [])
  const perBookUploaded = new Array<number>(plan.books.length).fill(0)
  const bookResults = new Array<{ ref: FileReference; binding: { fileId: string; memberPath: string } } | null>(
    plan.books.length,
  ).fill(null)
  const totalUploadedNow = () => perBookUploaded.reduce((sum, n) => sum + n, 0)

  let nextIdx = 0
  const runBookWorker = async (): Promise<void> => {
    while (nextIdx < plan.books.length) {
      const idx = nextIdx++
      const bookPlan = plan.books[idx]
      const book = bookPlan.book
      onProgress?.({
        phase: "save", book: book.displayName, booksDone: done, booksTotal: total,
        cellsDone: totalUploadedNow(), cellsTotal,
      })
      // AQU-287 / preview toggles: honour skip decisions.
      if (isSkipped(book.bookId)) {
        skipped.push({ book: book.displayName, reason: "skipped by user" })
        done++
        onProgress?.({ phase: "save", booksDone: done, booksTotal: total, cellsDone: totalUploadedNow(), cellsTotal })
        continue
      }
      try {
        const bookCtx: ImportContext = {
          ...baseCtx,
          onCellEnqueued: (uploaded, totalForBook) => {
            perBookUploaded[idx] = uploaded
            onProgress?.({
              phase: "save", book: book.displayName, booksDone: done, booksTotal: total,
              cellsDone: totalUploadedNow(), cellsTotal,
            })
            ctx.onCellEnqueued?.(uploaded, totalForBook)
          },
        }
        // USFM books have no speaker tags — ignore speakerPairs.
        const { ref } = await emitParsedFile(
          {
            name: book.displayName,
            strings: bookPlan.strings,
            rawSource: book.rawSource,
            rawSourceFormat: "usfm",
            bookCode: book.bookId,
            corpusMarker: book.corpusMarker,
            originalName: book.fileName,
          },
          "usfm",
          bookCtx,
        )
        bookResults[idx] = { ref, binding: { fileId: ref.id, memberPath: book.fileName } }
        perBookUploaded[idx] = bookPlan.cellCount
      } catch (err) {
        skipped.push({ book: book.displayName, reason: err instanceof Error ? err.message : String(err) })
      }
      done++
      onProgress?.({ phase: "save", book: book.displayName, booksDone: done, booksTotal: total, cellsDone: totalUploadedNow(), cellsTotal })
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(PARATEXT_BOOK_CONCURRENCY, plan.books.length) }, () => runBookWorker()),
  )
  const packageBindings: Array<{ fileId: string; memberPath: string }> = []
  for (const r of bookResults) {
    if (!r) continue
    refs.push(r.ref)
    packageBindings.push(r.binding)
  }

  let packagePreservationError: string | null = null
  try {
    await preserveParatextPackage(plan, packageBindings, baseCtx)
  } catch (error) {
    packagePreservationError = errorDetailForSkipReason(error)
  }
  const visibleRefs: FileReference[] = []
  const freshRefs = refs.filter((ref) => !existingFileIds.has(ref.id))
  if (packagePreservationError && freshRefs.length === 0) {
    skipped.push({
      book: plan.sourceArtifact?.name ?? "Paratext package",
      reason: `package preservation failed: ${packagePreservationError}`,
    })
  }
  for (const ref of refs) {
    if (existingFileIds.has(ref.id)) {
      visibleRefs.push(ref)
    } else if (packagePreservationError) {
      skipped.push({
        book: ref.name,
        reason: `not published because package preservation failed: ${packagePreservationError}`,
      })
    }
  }
  if (!packagePreservationError && freshRefs.length > 0) {
    try {
      await publishStagedImportBatch({
        projectId: ctx.projectId,
        files: freshRefs.map((ref) => ({ fileId: ref.id })),
        getToken: ctx.getToken,
        signal: ctx.signal,
      })
      visibleRefs.push(...freshRefs)
    } catch (error) {
      const reason = `publication failed: ${error instanceof Error ? error.message : String(error)}`
      for (const ref of freshRefs) {
        skipped.push({ book: ref.name, reason })
      }
    }
  }

  return { refs: visibleRefs, settings: plan.project.settings, skipped }
}

/**
 * Import a Paratext project as a TARGET (the consultant's in-progress
 * translation) paired against a chosen SOURCE Bible (eBible). Each book
 * becomes one bilingual file: source cells carry the reference text, target
 * cells carry the translation, paired by verse ref (shared cellId). The
 * target Paratext bytes are kept as the round-trip export side-car.
 *
 * "Close, not precise": verses present on only one side just leave the other
 * blank, so a low-resource target imports cleanly against an approximate
 * source.
 */
export async function importParatextAsTarget(
  plan: ParatextPlan,
  sourceVerses: SourceVerse[],
  ctx: ImportContext,
  onProgress?: (p: ParatextImportProgress) => void,
): Promise<ParatextImportResult> {
  const project = plan.project
  const plans = buildBilingualPlan(project.books, sourceVerses, project.bookNames)
  const refs: FileReference[] = []
  const skipped = archiveSkips(plan)
  const total = plans.length
  const isSkipped = (bookId: string) => ctx.skipKeys?.has(bookId.toUpperCase()) ?? false
  // Overall cell budget: source cells + target commits per non-skipped book.
  const cellsTotal = plans.reduce(
    (n, p) =>
      n + (isSkipped(p.bookId) ? 0 : p.cells.length + p.cells.filter((c) => c.targetText).length),
    0,
  )
  let done = 0
  const existingFileIds = new Set(ctx.reimportFileIds?.values() ?? [])
  const perBookUploaded = new Array<number>(plans.length).fill(0)
  const bookResults = new Array<{ ref: FileReference; binding: { fileId: string; memberPath: string } } | null>(
    plans.length,
  ).fill(null)
  const totalUploadedNow = () => perBookUploaded.reduce((sum, n) => sum + n, 0)

  let nextIdx = 0
  const runBilingualBookWorker = async (): Promise<void> => {
    while (nextIdx < plans.length) {
      const idx = nextIdx++
      const bookPlan = plans[idx]
      onProgress?.({
        phase: "save", book: bookPlan.displayName, booksDone: done, booksTotal: total,
        cellsDone: totalUploadedNow(), cellsTotal,
      })
      // AQU-287 / preview toggles: honour skip decisions.
      if (isSkipped(bookPlan.bookId)) {
        skipped.push({ book: bookPlan.displayName, reason: "skipped by user" })
        done++
        onProgress?.({ phase: "save", booksDone: done, booksTotal: total, cellsDone: totalUploadedNow(), cellsTotal })
        continue
      }
      try {
        const existingFileId = ctx.reimportFileIds?.get(bookPlan.bookId.toUpperCase())
        const fileId = existingFileId ?? uuidv7()
        const strings: TranslatableString[] = bookPlan.cells.map((cell) => ({
          id: cell.cellId,
          original: cell.sourceText,
          translated: cell.targetText,
          context: cell.ref,
          group: cell.ref,
          globalReferences: [cell.ref],
          type: cell.type,
          ...(cell.paragraphStart
            ? {
                paragraphStart: true,
                metadata: {
                  paragraphStart: true,
                  // AQU-2184: poetry level for the HTML export's page.
                  ...(cell.paragraphMarker ? { paragraphMarker: cell.paragraphMarker } : {}),
                },
              }
            : {}),
        }))
        const normalized = normalizeTranslatableStrings(strings, {
          fileName: bookPlan.displayName,
          fileType: "usfm",
          profileId: "builtin:paratext-bilingual",
          profileVersion: "1",
        })
        // Compile source and target from one normalized unit list. Headings stay
        // structural/unnumbered and both sides share the same semantic unit key.
        const { cells } = buildBulkCellsWithSpeakers(strings, { normalizedFile: normalized })
        const targets: TargetCommit[] = cells.flatMap((cell, index) => {
          const value = bookPlan.cells[index].targetText
          return value
            ? [{ id: uuidv7(), cellId: cell.cellId, parentId: cell.id, value }]
            : []
        })

        const bookProgress = (uploaded: number) => {
          perBookUploaded[idx] = uploaded
          onProgress?.({
            phase: "save", book: bookPlan.displayName, booksDone: done, booksTotal: total,
            cellsDone: totalUploadedNow(), cellsTotal,
          })
        }

        const upload = existingFileId ? reconcileSourceImport : bulkUploadSource
        await upload({
          projectId: ctx.projectId,
          fileId,
          file: {
            id: uuidv7(),
            name: bookPlan.displayName,
            fileType: "usfm",
            role: "target",
            kind: "usfm",
            importFormat: "usfm",
            parserVersion: `${normalized.profileId}@${normalized.profileVersion}`,
            importManifest: manifestWithOrigin(summarizeNormalizedImport(normalized), ctx.origins, bookPlan.displayName),
            sourceLanguage: ctx.sourceLanguage,
            targetLanguage: ctx.targetLanguage,
            targetTextDirection: plan.project.settings.rightToLeft ? "rtl" : ctx.targetTextDirection,
            bookCode: bookPlan.bookId,
            ...(bookPlan.corpusMarker ? { corpusMarker: bookPlan.corpusMarker } : {}),
          },
          cells,
          rawSource: bookPlan.rawSource,
          rawSourceFormat: "usfm",
          artifactBindingRole: "target",
          artifactTargetLang: ctx.targetLang,
          updateSourceSidecar: true,
          artifactFidelity: "native",
          targets,
          targetLang: ctx.targetLang,
          validateTargets: resolveValidateOnImport(ctx),
          ...(!existingFileId && REVISION_IMPORT_ENABLED && VIRTUAL_SOURCE_CELLS_ENABLED
            ? {
                revision: {
                  stamp: normalizeRevisionStamp(`${normalized.profileId}@${normalized.profileVersion}`, "usfm"),
                  units: revisionUnitsFromCells(cells, { preserveCellIds: true }),
                },
              }
            : {}),
          ...(!existingFileId ? { deferPublication: true } : {}),
          getToken: ctx.getToken,
          onProgress: (uploaded) => bookProgress(uploaded),
          signal: ctx.signal,
        })

        const ref: FileReference = {
          id: fileId,
          name: bookPlan.displayName,
          type: "usfm",
          createdAt: new Date().toISOString(),
          cellCount: cells.length,
          ...(ctx.sourceLanguage ? { sourceLanguage: ctx.sourceLanguage } : {}),
          ...(ctx.targetLanguage ? { targetLanguage: ctx.targetLanguage } : {}),
          ...(plan.project.settings.rightToLeft ? { targetTextDirection: "rtl" as const } : {}),
          ...(bookPlan.corpusMarker ? { corpusMarker: bookPlan.corpusMarker } : {}),
          bookCode: bookPlan.bookId,
        }
        if (!resolveValidateOnImport(ctx) && targets.some(target => target.value.trim())) {
          importedWithTargetText.add(ref)
        }
        bookResults[idx] = {
          ref,
          binding: {
            fileId,
            memberPath: plan.project.books.find((book) => book.bookId === bookPlan.bookId)?.fileName ?? `${bookPlan.bookId}.SFM`,
          },
        }
        perBookUploaded[idx] = cells.length + targets.length
      } catch (err) {
        skipped.push({ book: bookPlan.displayName, reason: err instanceof Error ? err.message : String(err) })
      }
      done++
      onProgress?.({ phase: "save", book: bookPlan.displayName, booksDone: done, booksTotal: total, cellsDone: totalUploadedNow(), cellsTotal })
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(PARATEXT_BOOK_CONCURRENCY, plans.length) }, () => runBilingualBookWorker()),
  )
  const packageBindings: Array<{ fileId: string; memberPath: string }> = []
  for (const r of bookResults) {
    if (!r) continue
    refs.push(r.ref)
    packageBindings.push(r.binding)
  }

  let packagePreservationError: string | null = null
  try {
    await preserveParatextPackage(plan, packageBindings, ctx, {
      bindingRole: "target",
      targetLang: ctx.targetLang,
    })
  } catch (error) {
    packagePreservationError = errorDetailForSkipReason(error)
  }

  const visibleRefs: FileReference[] = []
  const freshRefs = refs.filter((ref) => !existingFileIds.has(ref.id))
  if (packagePreservationError && freshRefs.length === 0) {
    skipped.push({
      book: plan.sourceArtifact?.name ?? "Paratext package",
      reason: `package preservation failed: ${packagePreservationError}`,
    })
  }
  for (const ref of refs) {
    if (existingFileIds.has(ref.id)) {
      visibleRefs.push(ref)
    } else if (packagePreservationError) {
      skipped.push({
        book: ref.name,
        reason: `not published because package preservation failed: ${packagePreservationError}`,
      })
    }
  }
  if (!packagePreservationError && freshRefs.length > 0) {
    try {
      await publishStagedImportBatch({
        projectId: ctx.projectId,
        files: freshRefs.map((ref) => ({ fileId: ref.id })),
        getToken: ctx.getToken,
        signal: ctx.signal,
      })
      visibleRefs.push(...freshRefs)
    } catch (error) {
      const reason = `publication failed: ${error instanceof Error ? error.message : String(error)}`
      for (const ref of freshRefs) {
        skipped.push({ book: ref.name, reason })
      }
    }
  }

  return { refs: visibleRefs, settings: project.settings, skipped }
}

function withExactSourceArtifact(
  result: ImportResult,
  bytes: ArrayBuffer,
  format: SourceArtifactFormat,
): ImportResult {
  // A single-member import has one authoritative original: the exact uploaded
  // bytes. The USFM parser also returns a decoded/converted rawSource skeleton,
  // but retaining both makes provenance ambiguous (and for USX they are
  // different formats). Multi-book imports intentionally keep per-book text
  // skeletons and preserve their exact shared container through the separate
  // sharedSourceArtifact path below.
  const normalized = { ...result, rawBytes: bytes, rawSourceFormat: format }
  delete normalized.rawSource
  return normalized
}

export interface ParseFileOptions {
  signal?: AbortSignal
  onIdmlProgress?: (progress: IdmlProgress) => void
  /** AQU-2838: a PDF's reading progress, page by page. */
  onPdfProgress?: (page: number, pages: number) => void
  /** USFM only: per-project opt-out that excludes book-name/title/TOC +
   *  intro-block front matter from the imported cells (AQU-634). Default:
   *  false (import front matter). */
  excludeFrontMatter?: boolean
  /** docx/txt/md: what one imported cell is (AQU-1720). `paragraph` emits one
   *  cell per non-empty paragraph — no sentence split, no length cap — which is
   *  the unit a dubbing project generates one voice clip for. Formats whose
   *  cell identity is fixed by the format (USFM verses, subtitle cues,
   *  key/value resources) ignore it. Default: `sentence`. */
  cellUnit?: CellUnit
}

export async function parseFile(
  file: File,
  fileType: FileType,
  options?: ParseFileOptions,
): Promise<ImportResult[]> {
  switch (fileType) {
    case "txt":
    case "md":
    case "json":
    case "po":
    case "properties":
    case "obs":
    case "vtt":
    case "srt":
    case "sbv":
    case "csv":
    case "tsv": {
      // DOM-free text formats parse off the main thread so a large import never
      // freezes the UI. The worker client falls back to inline parsing when a
      // worker can't be created (SSR / tests). Per-format logic + the multi-book
      // USFM split live in parse-text-formats.ts (worker-safe core).
      const bytes = await file.arrayBuffer()
      const text = decodeImportText(bytes, file.name)
      const parsed = await parseTextFormatOffMainThread({
        fileType,
        text,
        name: file.name,
        cellUnit: options?.cellUnit,
      })
      return parsed.map((result) => ({
        ...result,
        rawBytes: bytes,
        rawSourceFormat: fileType,
      }))
    }
    case "usfm": {
      const bytes = await file.arrayBuffer()
      const raw = decodeImportText(bytes, file.name)
      // USX (Paratext's XML export) → USFM conversion uses the Window-only
      // DOMParser, so it runs HERE on the main thread; the heavy lossless parse
      // (verse extraction, \id book split, side-car capture) then happens in the
      // worker via parse-text-formats.ts.
      const isUsx = looksLikeUsx(raw)
      const text = isUsx ? usxToUsfm(raw) : raw
      const results = await parseTextFormatOffMainThread({
        fileType: "usfm",
        text,
        name: file.name,
        excludeFrontMatter: options?.excludeFrontMatter,
      })
      if (results.length > 1) {
        return results.map((result, index) => ({
          ...result,
          // Each Aquilla book needs its own valid export skeleton. The exact
          // original bundle is retained separately and bound to every book.
          rawSourceFormat: "usfm",
          roundTripFidelity: "content-only" as const,
          ...(index === 0 ? {
            sharedSourceArtifact: {
              name: file.name,
              bytes,
              format: isUsx ? "usx" : "usfm",
            },
          } : {}),
        }))
      }
      return results.map((result) => withExactSourceArtifact(
        result,
        bytes,
        isUsx ? "usx" : "usfm",
      ))
    }
    case "docx": {
      const buffer = await file.arrayBuffer()
      const strings = await extractDocxStrings(buffer, { cellUnit: options?.cellUnit })
      // Upload raw bytes to R2 via PUT …/files/{fileId}/source (no 512 KB cap).
      return [{ name: file.name, strings, rawBytes: buffer, rawSourceFormat: "docx" }]
    }
    case "pdf": {
      // AQU-2551: pdf.js loads only now, and parses in its own worker.
      const buffer = await file.arrayBuffer()
      const { readPdfImport } = await import("./import/pdf-import")
      const read = await readPdfImport(buffer, { cellUnit: options?.cellUnit, onProgress: options?.onPdfProgress })
      return [{
        name: file.name,
        strings: read.strings,
        rawBytes: buffer,
        rawSourceFormat: "pdf",
        roundTripFidelity: "preserved-only",
        ...(read.importNotices.length ? { importNotices: read.importNotices } : {}),
      }]
    }
    case "pptx": {
      const buffer = await file.arrayBuffer()
      const strings = await extractPptxStrings(buffer)
      // Upload raw bytes to R2 via PUT …/files/{fileId}/source (no 512 KB cap).
      return [{ name: file.name, strings, rawBytes: buffer, rawSourceFormat: "pptx" }]
    }
    case "idml": {
      // The strict worker client transfers (detaches) its input without a
      // hidden copy. Re-read the File after parsing so the preserved recovery
      // artifact never shares/detaches the worker's parse buffer.
      const parseBuffer = await file.arrayBuffer()
      const strings = await extractIdmlStrings(
        parseBuffer,
        undefined,
        "generic",
        {
          signal: options?.signal,
          onProgress: options?.onIdmlProgress,
        },
      )
      const sourceBuffer = await file.arrayBuffer()
      // Upload raw bytes to R2 via PUT …/files/{fileId}/source (no 512 KB cap).
      return [{
        name: file.name,
        strings,
        rawBytes: sourceBuffer,
        rawSourceFormat: "idml",
        roundTripFidelity: "content-only",
      }]
    }
    // The six cases below are internal routing guards: parseFile() is never
    // called with these fileTypes by any correct call site (each has its own
    // dedicated import* entry point, or is intercepted earlier in
    // prepareImportFile). Reaching one means a caller bug, not a user
    // mistake — deliberately not translated.
    case "xlsx":
      throw new Error("XLSX files import through spreadsheet column mapping")
    case "html": {
      const bytes = await file.arrayBuffer()
      const text = decodeImportText(bytes, file.name)
      return [{ name: file.name, strings: extractHtmlStrings(text), rawBytes: bytes, rawSourceFormat: "html" }]
    }
    case "epub": {
      const buffer = await file.arrayBuffer()
      const extracted = await extractEpubImport(buffer)
      return [{
        name: file.name,
        strings: extracted.strings,
        rawBytes: buffer,
        rawSourceFormat: "epub",
        roundTripFidelity: "content-only",
        epubMembers: extracted.members,
      }]
    }
    case "xliff": {
      const bytes = await file.arrayBuffer()
      const text = decodeImportText(bytes, file.name)
      return [{ name: file.name, strings: parseXliff(text), rawBytes: bytes, rawSourceFormat: "xliff" }]
    }
    case "tmx": {
      const bytes = await file.arrayBuffer()
      const text = decodeImportText(bytes, file.name)
      return [{ name: file.name, strings: parseTmx(text), rawBytes: bytes, rawSourceFormat: "tmx" }]
    }
    case "ebible":
      throw new Error("eBible translations import via importEBible(), not importFile()")
    case "helloao":
      throw new Error("Hello AO translations import via importHelloao(), not importFile()")
    case "sdbh":
      throw new Error("SDBH lexicon editions import via importSdbh(), not importFile()")
    case "custom":
      throw new Error("Custom formats must be prepared by the AI-assisted recipe service")
    case "codex":
    case "source":
      // AQU-997: server-side file KINDS, not upload formats. They only ever
      // arrive already-parsed — a migrated Codex notebook's cells come in as
      // events (lib/migrate/map.ts), and "source" is the role fallback for a
      // row carrying no kind at all. `detectFileType` returns neither, so
      // nothing routes an upload here; this is the same defensive guard the
      // media arms below are.
      throw new Error("codex/source are server-side file kinds, not import formats")
    case "audio":
    case "video":
      // Media files have no text parser; importFile() routes them to
      // emitMediaFile() before reaching here. Defensive guard.
      throw new Error("media files import via emitMediaFile(), not parseFile()")
  }
}
