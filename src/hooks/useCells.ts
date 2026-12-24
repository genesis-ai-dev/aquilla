// Phase 2c-β: useCells reads from the sync-worker `cells` projection (Postgres)
// via HTTP and surfaces AD-2 chain pointers (`event_id`, `source_event_id`)
// on each cell so the editor's commit path can pin `parentId` + `sourceEventId`
// at emit time. Writes flow through the outbox via `events-emit.ts`;
// `revalidate()` is called after a known write or on a remote
// `event.applied` WS broadcast.
//
// The public return type (`CellData`) is preserved so existing consumers
// keep compiling. Fields whose event grammars are deferred to v1.x — threads,
// validation edit history, attachments, audio timings, waivers — come back
// as defaults; the residual Y.Doc-coupled feature surfaces that read them
// are scheduled for rip in Phase 2c-γ.

import { useCallback, useEffect, useRef, useState } from "react"
import type { CellHistoryEntry, SourceLocation, CommentThread, CellTtsSettings } from "@/lib/parsers/types"
import type { CodexCellAttachment, EditTypeValue, ValidationEntry, WordTiming } from "@/lib/codex-editor/types"
import type { CellAuditStats } from "./useCellsAuditStats"
import { streamFileCells, fetchCellsByIds, fetchCellsDelta } from "@/lib/sync/cells-read"
import { effectiveSourceContentHash } from "../../db/shared/file-revision"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { grantsVersionFromSyncToken, readCellsCache, writeCellsCache, mergeCellsDelta } from "@/lib/sync/cells-cache"
import { peekOutboxShared, subscribeToOutbox } from "@/lib/sync/outbox"
import { formatVttTime } from "@/lib/video/vtt-generator"
import { decodeHtmlEntities } from "@/lib/html-entities"
import type { AiDraftProvenance } from "@/lib/sync/outbox-types"
import { subscribeWindowRegainedFocus } from "@/lib/sync/window-focus-revalidate"
import { useOfflineStore } from "@/context/OfflineStoreContext"
import { readOfflineFileCells, resolveOfflineStore, subscribeToOfflineFileCells } from "@/lib/offline/offline-reads"

// AQU-538 (slice 2): one source, N target lanes; `''` is the default lane.
// SWARM-TODO(AQU-538): slice 1 adds `targetLang` to `CellRow` in
// `cells-read-types.ts`; until that lands in this worktree we read it through
// this local widening so the lane filter compiles under `no-any`. Once
// `CellRow.targetLang` exists, drop `LaneCellRow` and read `r.targetLang`.
type LaneCellRow = CellRow & { targetLang?: string }

/** Minimum gap between progressive complete-row repaints. */
export const PAINT_COALESCE_MS = 200
/** The lane a row belongs to. Source rows and default-lane targets → `''`. */
function laneOf(r: CellRow): string {
  return (r as LaneCellRow).targetLang ?? ""
}

/**
 * Per-edit summary used by the validation popover timeline. Was previously
 * exported from `@/lib/codex-editor/edits/types`; inlined here when the
 * `cell.edits` Y.Doc grammar went away. The shape is preserved so the
 * timeline UI keeps compiling; the read path that populates it is deferred
 * to v1.x — `validationHistory` is empty in this build.
 */
export interface EditValidationSummary {
  authors: string[]
  timestamp: number
  type: EditTypeValue
  editMap: string[]
  value: unknown
  validatorsActive: string[]
  validatorsAll: ValidationEntry[]
}

export type ValidationStatus = "empty" | "none" | "others" | "self" | "full" | "full-self" | "full-others"

export interface CellData {
  id: string
  fileId: string
  /** True iff a `target.cell.commit` / `target.cell.create` for this cell is
   *  still sitting in the IndexedDB outbox (offline, retrying, or just enqueued).
   *  When set, `translated` / `translatedHtml` reflect the *pending* value, not
   *  the server projection. UI can render a subtle "queued" indicator. */
  hasPendingEdit?: boolean
  /** Current target head is machine-generated and has not been human-edited or approved. */
  aiDrafted?: boolean
  /** Provenance for the current untouched AI draft; absent on human-owned text. */
  aiDraft?: AiDraftProvenance
  cellLabel?: string
  original: string
  originalHtml?: string
  translated: string
  /** Rich-text variant of the target value, populated from `cells.value_html`.
   *  Hydrates the plain TipTap editor on mount. */
  translatedHtml?: string
  /** AD-2 chain head for the target row (most recent winning event_id). Used
   *  as `parentId` on the next `target.cell.commit` emit. Undefined when no
   *  target row has been projected yet (genesis target write). */
  targetEventId?: string
  /** The unsent commit whose text `translated` shows, when there is one.
   *  `targetEventId` stays the synced head until the server has it. */
  pendingTargetEventId?: string
  /** AD-9 staleness pin observed at the last target commit. */
  targetSourceEventId?: string | null
  /** Source row's `event_id` — pinned into `target.cell.commit.payload.sourceEventId`. */
  sourceEventId?: string
  /** AQU-2459 Phase B: 122-bit normalized source content hash — pinned into
   *  `target.cell.commit.payload.sourceContentHash` for hash-based staleness. */
  sourceContentHash?: string
  context: string
  group: string
  /** Optional section label for navigation/progress. */
  section?: string
  globalReferences?: string[]
  type: string
  status: "empty" | "unvalidated" | "validated"
  validationStatus: ValidationStatus
  endorsementCount?: number
  activeValidators: string[]
  /** AQU-2296: username → when that validator signed off the current head
   *  (server clock, ms). Feeds the date under each name in the
   *  "Text validated by" popover; a name with no entry gets no date line. */
  validatorDecidedTs?: Record<string, number>
  /** Empty in Phase 2a — useCellEditHistory will own this in Phase 2b. */
  validationHistory: EditValidationSummary[]
  /** Empty in Phase 2a — useCellHistory will own this in Phase 2b. */
  history: CellHistoryEntry[]
  /** Empty in Phase 2a — useComments will own this in Phase 2b. */
  threads: CommentThread[]
  sourceLocation?: SourceLocation
  backtranslation?: string
  backtranslationUpdatedAt?: string
  backtranslationForText?: string
  backtranslationTargetEventId?: string
  backtranslationPolished?: boolean
  backtranslationAuthor?: string
  attachments?: Record<string, CodexCellAttachment>
  selectedAudioId?: string
  /**
   * AQU-646: this line carries a recording of its OWN (not the shared imported
   * source clip). Set by the cell store from the workspace's attachment map;
   * absent everywhere audio is not loaded. Consumers that must distinguish
   * "silent on purpose" from "not done yet" read this rather than re-deriving
   * it — notably the empty-target check.
   */
  hasOwnTake?: boolean
  /**
   * Media redesign slice 2: in a language that counts its recordings (Audio,
   * or Text and audio), this line's recording has the project's required
   * audio validators. Absent in a Text language and wherever audio is not
   * loaded.
   */
  audioApproved?: boolean
  /**
   * Media redesign slice 2: the line's PROGRESS status by what its language
   * delivers (src/lib/lanes/lane-delivers.ts `laneLineStatus`) — recorded and
   * approved in an Audio language, both halves in Text and audio. Set only in
   * a language that counts its recordings; in a Text language progress reads
   * `status`, exactly as before. `status` itself always stays the text's.
   */
  laneStatus?: "empty" | "unvalidated" | "validated"
  selectedGeneratedVoiceAudioId?: string
  /**
   * AQU-646 stage 3: the active clip in EVERY slot, keyed by slot.
   *
   * The two fields above are its `recording` and `generatedVoice` entries, kept
   * because most of the app reads them. An extra target-audio track addresses
   * its takes by its own track id, and only this map can say which of them is
   * selected. Absent wherever audio has not been merged in.
   */
  selectedBySlot?: Record<string, string>
  audioTimings?: Record<string, WordTiming[]>
  ttsSettings?: CellTtsSettings
  startTime?: number
  endTime?: number
  /**
   * AQU-2432 (Sam, Nov 9): the ROOM this line is given, in ms, while it has no
   * recording and its file follows its recordings — made smaller than its
   * natural length by dragging the next take earlier against it. For the
   * language being worked in; stamped by the cell store from the source row's
   * metadata (lib/timeline/line-room). Absent: its natural length.
   */
  recordingsRoomMs?: number
  /** Timeline-segment-model (Scope A). Intrinsic order key; fractional ranks
   *  allow inserts between neighbors. Falls back to array index on read. */
  sequenceIndex?: number
  /** Primary content kind. Defaults to `'text'`. */
  medium?: import("@/lib/sync/cells-read-types").SegmentMedium
  /** ASR / corrected source text for a media segment (diverges from target). */
  transcription?: string
  /** Lip-sync camera constraint for a media segment. */
  cameraState?: import("@/lib/sync/cells-read-types").CameraState
  /**
   * Extensible per-cell metadata bucket forwarded from the CellRow projection
   * (e.g. `{ attachments: [{ type:"image", url, alt }] }` for OBS frames). The
   * bucket is side-independent for our use — OBS image attachments live on the
   * source row — so `buildCellData` prefers the source row's metadata and falls
   * back to the target's. Undefined on legacy/plain cells. */
  metadata?: Record<string, unknown> | null
  /** D1: true on the first cell of a paragraph block, sourced from the SOURCE
   *  row's `metadata.paragraphStart`. Absent/undefined on legacy imports and
   *  continuation cells — drives paragraph grouping (`deriveParagraphs`) and
   *  the paragraph-draft UI affordance. Never derived from the target row. */
  paragraphStart?: boolean
  /** AQU-2184: the USFM marker that opened this cell's paragraph — "p", "m",
   *  "q1", "pi2", … — from the SOURCE row's `metadata.paragraphMarker`.
   *  Present only where `paragraphStart` is, and only on USFM/Paratext
   *  imports made since AQU-2184; absent everywhere else, where a consumer
   *  must fall back to plain prose. Source-only for the same reason
   *  `paragraphStart` is: the book's structure is the source's, and a
   *  translation that carries no markers still reads in the source's
   *  paragraphs and poetry lines. */
  paragraphMarker?: string
  /** AQU-1422: true while this cell is parked with "Hide cell". Read from the
   *  SOURCE row's `hidden` flag and NEVER from the target row — hiding is per
   *  cell, not per lane, and a target row created after the hide carries no flag
   *  of its own. Absent on a visible cell. */
  hidden?: boolean
  waivers?: import("@/lib/parsers/types").RuleWaiver[]
  /** Most-recent edit timestamp on the target row (ms epoch). Forwarded from
   *  the CellRow projection so consumers like useLivingMemory can sort by
   *  recency without re-fetching. Undefined for source-only cells or cells
   *  that have never been edited. */
  lastEditAt?: number
  /** Who wrote the current target text in THIS lane: the active lane's target
   *  row's `cells.last_editor`, never the source row's.
   *  - AQU-1630: the server's self-validation refusal compares this against
   *    the caller, so a client that wants to answer "may I validate this
   *    line?" before enqueuing a `cell.validate` needs the same value.
   *  - AQU-1571: the live store stamps the viewer while an unsynced edit of
   *    theirs is shown. Display and validation policy only (`isOwnTextEdit`);
   *    never sent anywhere.
   *  Null when unknown (no target row projected yet; imported rows carry
   *  none); undefined on a cell read without one. */
  lastEditor?: string | null
}

const EMPTY_STATS: ReadonlyMap<string, CellAuditStats> = new Map()
const EMPTY_VALIDATION_HISTORY: EditValidationSummary[] = []
const EMPTY_HISTORY: CellHistoryEntry[] = []
const EMPTY_THREADS: CommentThread[] = []
const EMPTY_WAIVERS: import("@/lib/parsers/types").RuleWaiver[] = []

function stringArraysEqual(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return !a?.length && !b?.length
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function waiversEqual(
  a: readonly import("@/lib/parsers/types").RuleWaiver[] | undefined,
  b: readonly import("@/lib/parsers/types").RuleWaiver[] | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b) return !a?.length && !b?.length
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].ruleId !== b[i].ruleId) return false
    // AQU-1740: two waivers can now share a ruleId and differ only in the
    // finding they name, so the hash has to be part of the comparison or a
    // re-fetch that swapped one for the other would read as "unchanged".
    if (a[i].matchHash !== b[i].matchHash) return false
    if (a[i].reason !== b[i].reason) return false
    if (a[i].waivedAt !== b[i].waivedAt) return false
    if (a[i].waivedBy !== b[i].waivedBy) return false
  }
  return true
}

function cellsEqual(a: CellData, b: CellData): boolean {
  return (
    a.id === b.id &&
    a.fileId === b.fileId &&
    a.hasPendingEdit === b.hasPendingEdit &&
    a.aiDrafted === b.aiDrafted &&
    a.aiDraft?.generatedAt === b.aiDraft?.generatedAt &&
    a.cellLabel === b.cellLabel &&
    a.original === b.original &&
    a.originalHtml === b.originalHtml &&
    a.translated === b.translated &&
    a.translatedHtml === b.translatedHtml &&
    a.targetEventId === b.targetEventId &&
    a.targetSourceEventId === b.targetSourceEventId &&
    a.sourceEventId === b.sourceEventId &&
    a.sourceContentHash === b.sourceContentHash &&
    a.context === b.context &&
    a.group === b.group &&
    a.section === b.section &&
    a.type === b.type &&
    a.status === b.status &&
    a.validationStatus === b.validationStatus &&
    a.endorsementCount === b.endorsementCount &&
    a.lastEditAt === b.lastEditAt &&
    a.lastEditor === b.lastEditor &&
    a.startTime === b.startTime &&
    a.endTime === b.endTime &&
    a.sequenceIndex === b.sequenceIndex &&
    a.medium === b.medium &&
    a.transcription === b.transcription &&
    a.cameraState === b.cameraState &&
    a.metadata === b.metadata &&
    stringArraysEqual(a.activeValidators, b.activeValidators) &&
    sameStampRecord(a.validatorDecidedTs, b.validatorDecidedTs) &&
    stringArraysEqual(a.globalReferences, b.globalReferences) &&
    waiversEqual(a.waivers, b.waivers)
  )
}

/** AQU-2296: two `username -> timestamp` records, compared by value. */
function sameStampRecord(
  a: Record<string, number> | undefined,
  b: Record<string, number> | undefined,
): boolean {
  if (a === b) return true
  const left = a ?? {}
  const right = b ?? {}
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => left[key] === right[key])
}

function cellArraysEqual(a: readonly CellData[], b: readonly CellData[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!cellsEqual(a[i], b[i])) return false
  }
  return true
}

function pendingOverlayMapsEqual(
  a: ReadonlyMap<string, { value: string; valueHtml?: string; aiDrafted?: boolean }>,
  b: ReadonlyMap<string, { value: string; valueHtml?: string; aiDrafted?: boolean }>,
): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const [cellId, av] of a) {
    const bv = b.get(cellId)
    if (!bv) return false
    if (av.value !== bv.value || av.valueHtml !== bv.valueHtml || av.aiDrafted !== bv.aiDrafted) return false
  }
  return true
}

function classifyValidators(
  active: string[],
  currentUsername: string,
  requiredValidations: number,
): ValidationStatus {
  if (active.length === 0) return "none"
  if (active.length >= requiredValidations) {
    return active.includes(currentUsername) ? "full-self" : "full-others"
  }
  if (active.includes(currentUsername)) return "self"
  return "others"
}

function deriveStatus(
  translated: string,
  validated: boolean,
): "empty" | "unvalidated" | "validated" {
  if (!translated || !translated.trim()) return "empty"
  return validated ? "validated" : "unvalidated"
}


/**
 * Build one CellData from a (source row, target row) pair. Either may be
 * undefined — source-only cells produce a CellData with empty `translated`;
 * target-only cells produce one with empty `original`.
 */
/**
 * Whether the approvals in `stats` make the line validated. When other people's
 * are unknown, the reader's own queued vote adds to what the row already says
 * instead of replacing it, provided both are about the same edit.
 */
export function statsMeetThreshold(stats: CellAuditStats, target: CellRow | undefined, required: number): boolean {
  if (stats.activeValidators.length >= required) return true
  return Boolean(stats.othersUnknown && stats.activeValidators.length > 0
    && target?.validated && target.eventId === stats.lastEditEventId)
}

export function buildCellData(
  cellId: string,
  source: CellRow | undefined,
  target: CellRow | undefined,
  fileId: string,
  username: string,
  requiredValidations: number,
  stats: CellAuditStats | undefined,
): CellData {
  // Plain-text `value` is a tags-stripped projection of the HTML. Historically
  // (pre-AQU-674) the migration stripped tags without decoding entities, so
  // migrated cells carry literal `&nbsp;`/`&amp;`/etc. in `value` — which then
  // renders verbatim in any non-HTML text surface (e.g. the target read view's
  // plain fallback). Decode at the read boundary so existing migrated data
  // displays clean without a data backfill. Decoding clean text is a no-op.
  const translated = decodeHtmlEntities(target?.value ?? "")
  const original = decodeHtmlEntities(source?.value ?? "")

  const activeValidators = stats?.activeValidators ?? []

  // AQU-1364: when audit stats are loaded for a cell they are the
  // authoritative validator list for its CURRENT head. They carry the
  // optimistic outbox overlay (`lib/sync/audit-stats-overlay.ts`), and
  // `cell.validate`/`cell.unvalidate` always refetch them
  // (`isStatsDerivableKind` excludes the validation pair), so an unvalidate
  // shows up there at once. The denormalized `cells.validated` /
  // `cells.endorsement_count` columns on the target row only refresh when the
  // ROW itself is refetched, which a validation event does not trigger.
  // Preferring the row therefore left a just-unvalidated cell reading
  // "validated" with a full endorsement count — pinning its health bar at
  // 100% long after the validation was removed.
  //
  // Resolve the precedence exactly once here, mirroring
  // `validationContribution` in useActiveCellStore.ts, which already resolves
  // progress this way: audit stats win when present, the row's denormalized
  // columns are the fallback (no stats loaded yet, local projects,
  // mid-migration states). Postgres encodes the same
  // "validators-meet-threshold" gate at the projection layer (AQU-279 made it
  // threshold-aware; AQU-280 aligned the client progress surfaces onto it), so
  // the two agree at rest and differ only while the row is stale.
  const endorsementCount = stats
    ? activeValidators.length
    : Math.max(0, target?.endorsementCount ?? source?.endorsementCount ?? 0)
  const validatedForStatus = stats
    ? statsMeetThreshold(stats, target, requiredValidations)
    : (target?.validated ?? activeValidators.length >= requiredValidations)

  const validationStatus: ValidationStatus =
    !translated.trim()
      ? "empty"
      : activeValidators.length > 0
        ? classifyValidators(activeValidators, username, validatedForStatus ? 1 : requiredValidations)
        : stats
          ? "none"
          : target?.validated
            ? "full-others"
            : "none"

  const startMs = source?.startMs ?? target?.startMs ?? null
  const endMs = source?.endMs ?? target?.endMs ?? null
  const startTime = startMs != null ? startMs / 1000 : undefined
  const endTime = endMs != null ? endMs / 1000 : undefined
  const cueContext =
    startMs != null && endMs != null ? `${formatVttTime(startMs / 1000)} --> ${formatVttTime(endMs / 1000)}` : ""

  // Timeline-segment-model (Scope A): prefer target, fall back to source.
  const sequenceIndex = target?.sequenceIndex ?? source?.sequenceIndex ?? undefined
  const medium = (target?.medium ?? source?.medium ?? "text") as CellData["medium"]
  const transcription = target?.transcription ?? source?.transcription ?? undefined
  const cameraState = (target?.cameraState ?? source?.cameraState ?? undefined) as CellData["cameraState"]

  // Extensible per-cell metadata: OBS image attachments live on the source
  // row, so prefer it; fall back to the target row when only it carries the
  // bucket. Undefined when neither side has metadata.
  const metadata = source?.metadata ?? target?.metadata ?? undefined

  // D1 paragraph grouping flag: source-only, strict boolean (metadata is
  // Record<string, unknown> — non-boolean junk must not leak through as truthy).
  const paragraphStart = source?.metadata?.paragraphStart === true
  // AQU-2184: same strict read — a non-string value in the JSONB bucket must
  // not reach consumers as a marker name.
  const rawParagraphMarker = source?.metadata?.paragraphMarker
  const paragraphMarker = typeof rawParagraphMarker === "string" && rawParagraphMarker !== "" ? rawParagraphMarker : undefined
  // AQU-2408: the cell's own label — typed through `cell.label.set`, or the
  // one a legacy Codex notebook carried in this very key. Source row only,
  // strict non-empty string; a blank or non-string value is no label at all.
  const rawCellLabel = source?.metadata?.cellLabel
  const trimmedCellLabel = typeof rawCellLabel === "string" ? rawCellLabel.trim() : ""
  const cellLabel = trimmedCellLabel !== "" ? trimmedCellLabel : undefined

  return {
    id: cellId,
    fileId,
    original,
    originalHtml: source?.valueHtml ?? undefined,
    translated,
    translatedHtml: target?.valueHtml ?? undefined,
    aiDrafted: target?.aiDrafted ?? false,
    aiDraft: target?.aiDraft ?? undefined,
    sourceEventId: source?.eventId,
    sourceContentHash:
      source?.sourceContentHash ??
      (source ? effectiveSourceContentHash(source.value, source.transcription) : undefined),
    targetEventId: target?.eventId,
    targetSourceEventId: target?.sourceEventId ?? null,
    context: cueContext,
    group: target?.canonicalRef ?? source?.canonicalRef ?? "",
    type: target?.type ?? source?.type ?? "text",
    status: deriveStatus(translated, validatedForStatus),
    validationStatus,
    endorsementCount,
    activeValidators,
    validatorDecidedTs: stats?.validatorDecidedTs,
    validationHistory: EMPTY_VALIDATION_HISTORY,
    history: EMPTY_HISTORY,
    threads: EMPTY_THREADS,
    globalReferences: source?.canonicalRef ? [source.canonicalRef] : undefined,
    waivers: stats?.waivers ?? EMPTY_WAIVERS,
    lastEditAt: target?.lastEditAt ?? source?.lastEditAt,
    // AQU-1571: the TARGET row only. The source row's editor wrote the source,
    // and a line with no target yet has no text anyone could validate.
    lastEditor: target?.lastEditor ?? null,
    startTime,
    endTime,
    sequenceIndex,
    medium,
    transcription,
    cameraState,
    metadata,
    paragraphStart: paragraphStart || undefined,
    ...(cellLabel !== undefined ? { cellLabel } : {}),
    paragraphMarker: paragraphStart ? paragraphMarker : undefined,
    // AQU-1422: source row only, deliberately — see the field's doc comment.
    hidden: source?.hidden === true ? true : undefined,
  }
}

/**
 * Pair source + target rows by `cellId` (AD-9). The server returns source
 * rows in anchor-chain order, then target rows in anchor-chain order;
 * iterating once over each side preserves the source chain for paired
 * cells, then appends any target-only cells at the tail.
 */
function joinSourceAndTarget(rows: CellRow[], lane: string): {
  ordered: string[]
  sources: Map<string, CellRow>
  targets: Map<string, CellRow>
} {
  const sources = new Map<string, CellRow>()
  const targets = new Map<string, CellRow>()
  const sourceOrder: string[] = []
  const targetOrder: string[] = []
  for (const r of rows) {
    if (r.side === "source") {
      if (!sources.has(r.cellId)) {
        sources.set(r.cellId, r)
        sourceOrder.push(r.cellId)
      }
    } else if (r.side === "target") {
      // AQU-538: only the active lane's target row participates in the pair, so
      // every downstream one-target-per-cell assumption holds per view. Rows
      // from other lanes stay in `rowsRef` (for optimistic/merge bookkeeping)
      // but never render in this lane's list. For `''` (default lane) with no
      // non-default rows present, this filter keeps everything — N=1 identical.
      if (laneOf(r) !== lane) continue
      if (!targets.has(r.cellId)) {
        targets.set(r.cellId, r)
        targetOrder.push(r.cellId)
      }
    }
  }
  const seen = new Set(sourceOrder)
  const ordered = [...sourceOrder]
  for (const id of targetOrder) {
    if (!seen.has(id)) ordered.push(id)
  }
  return { ordered, sources, targets }
}

export interface UseCellsOptions {
  projectId: string | null
  fileId: string | null
  username?: string
  requiredValidations?: number
  /** Optional audit stats overlay. When present, `activeValidators` /
   *  `validationStatus` come from here. */
  auditStats?: ReadonlyMap<string, CellAuditStats>
  /** Mints a sync-token JWT for the (projectId, fileId) the hook reads.
   *  Without a fetcher the hook returns `isError: true` and an empty array. */
  getToken?: (fileId: string) => Promise<string | null>
  /** Disable the fetch (e.g. before identity loads). */
  enabled?: boolean
  /**
   * AQU-538: the active target LANE to render. `''` (default) shows the
   * default-lane target row for each cell — byte-identical to the pre-lane
   * behaviour when no non-default lanes exist. Switching lane re-fetches and
   * re-derives the view against that lane's target rows.
   */
  lane?: string
}

export interface UseCellsResult {
  cells: CellData[]
  /** Manual refetch — call after a known write so the UI reflects it. */
  revalidate: () => void
  /** Targeted refetch for a single cell. Used by the WS-triggered
   *  `event.applied` handler so a remote validate/commit only pulls the
   *  one changed cell instead of re-streaming every cell in the file.
   *  Coalesces concurrent calls for the same id; falls back to a full
   *  revalidate if the targeted fetch fails. */
  revalidateCell: (cellId: string) => void
  /** Optimistically patch a target-side cell's value in the local cache.
   *  Used by the editor commit path so rule infractions + per-cell UI
   *  re-derive instantly (no round-trip wait). The follow-up server fetch
   *  (`revalidate()`) overwrites this with the authoritative projection. */
  applyOptimisticTargetEdit: (cellId: string, patch: { value: string; valueHtml?: string; aiDrafted?: boolean }) => void
  /** Bulk version of applyOptimisticTargetEdit. Stamps optimistic shadows for
   *  every cell in the batch and calls rebuildFromCache ONCE at the end,
   *  instead of once per cell (O(N) not O(N²)). Used by the bulk-import path
   *  so imported cells don't flicker on flush-before-refetch. */
  applyOptimisticTargetEdits: (patches: { cellId: string; value: string; valueHtml?: string }[]) => void
  isLoading: boolean
  isError: boolean
}

/**
 * Phase 2a primary entry point. Fetches cells from the sync-worker's
 * `cells` projection on mount, on focus, and on `revalidate()`.
 *
 * No subscription; the Postgres projection is the load path (AD-3 v1 thin client). Refetch on
 * focus is the cheap drift mitigation while we're still on Y.Doc for writes
 * — once Phase 2c lands an outbox-driven invalidation, this becomes
 * smarter.
 */
export function useCells(opts: UseCellsOptions): UseCellsResult {
  const {
    projectId,
    fileId,
    username = "local",
    requiredValidations = 1,
    auditStats = EMPTY_STATS,
    getToken,
    enabled = true,
    lane = "",
  } = opts

  const [cells, setCells] = useState<CellData[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [isError, setIsError] = useState(false)

  // Refs let revalidate() / focus handlers run without retriggering the
  // load effect; that effect only re-runs when (projectId, fileId, enabled)
  // change. Stats/username/threshold updates rebuild from cached rows.
  const rowsRef = useRef<CellRow[]>([])
  // Pending outbox overlay: per-cell pending value/valueHtml from
  // target.cell.commit / target.cell.create events still in IndexedDB. Applied
  // on top of the server projection in rebuildFromCache so refreshes (and
  // initial loads) reflect locally-queued edits before sync lands. Cleared
  // entries roll off automatically as the flusher removes them from IDB.
  const pendingOverlayRef = useRef<Map<string, { value: string; valueHtml?: string; aiDrafted?: boolean }>>(new Map())
  // Optimistic-edit shadow: a local commit (AI predict, hand edit, promote) that
  // must stay visible even after its outbox event flushes — until a server read
  // actually shows the new value. The outbox overlay above clears the instant
  // the event leaves IDB (flush success), but the server projection is only
  // *visible* once a refetch that POSTDATES the commit lands. On a Bible a full
  // refetch is often already in flight when the commit happens; it snapshotted
  // the target side before the commit, so its atomic buffer swap (doFetch) would
  // otherwise clobber the value with stale-empty data — the disappearing
  // prediction. This shadow bridges that window and self-clears in
  // rebuildFromCache once the projection catches up (value matches).
  //
  // `seq` is the local-mutation clock value at which the shadow was recorded
  // (AQU-247): a fetch may only confirm-and-clear a shadow it provably
  // postdates (fetch startSeq >= shadow seq), so a stale snapshot that
  // coincidentally carries the same value can never clear it.
  const optimisticEditsRef = useRef<Map<string, { value: string; valueHtml?: string; aiDrafted?: boolean; seq: number }>>(new Map())
  // Local-mutation clock (AQU-247). Bumped on every local rowsRef mutation:
  // an optimistic edit, or a targeted revalidateCell write-back. Fetches
  // record the clock when their server snapshot begins; any cell mutated
  // AFTER that point (cellFreshnessRef floor > fetch startSeq) is fresher
  // than the fetch's data, and the fetch must not clobber it. This closes
  // the hole left by the shadow alone: a targeted refetch could confirm and
  // clear the shadow, after which an OLDER still-in-flight full refetch's
  // buffer swap wiped the value/row with pre-commit data (the demo-day
  // "edited cell vanishes until refresh").
  const writeSeqRef = useRef(0)
  const cellFreshnessRef = useRef<Map<string, number>>(new Map())
  // M2-1 delta cursor: MAX(server_seq) over the file's events as of the last
  // confirmed server snapshot (full stream or delta). Non-null ⇒ refetches go
  // through ONE `?since=` request and merge the answer instead of re-streaming
  // the whole file. Null ⇒ full stream (cache miss, pre-M2-1 server/cache
  // entry, or explicit resync). Keyed to the current file — reset on switch.
  const maxServerSeqRef = useRef<number | null>(null)
  // AQU-943 incarnation of `maxServerSeqRef`: which "life" of the project the
  // cursor was minted against. A project wiped and re-migrated under the same
  // deterministic ids restarts the seq allocator, so a cursor from the old
  // incarnation sits above the whole new history and every delta answers
  // "nothing newer" — pinning the pre-wipe cache forever. Echoed as `?epoch=`
  // so the server can spot that; null ⇒ the cursor is unverifiable and the
  // delta path is skipped in favour of one full stream.
  const projectEpochRef = useRef<number | null>(null)
  const statsRef = useRef<ReadonlyMap<string, CellAuditStats>>(auditStats)
  // AQU-538: the active lane, read inside rebuild/merge/shadow paths (which run
  // off refs, not props) so lane changes take effect without recreating them.
  const laneRef = useRef(lane)
  const usernameRef = useRef(username)
  const requiredRef = useRef(requiredValidations)
  const tokenFetcherRef = useRef(getToken)
  const projectRef = useRef(projectId)
  const fileRef = useRef(fileId)
  const enabledRef = useRef(enabled)
  // Race fence: bumped on every fetch start; ignore responses whose
  // generation < current. Prevents an in-flight slow fetch from clobbering
  // state after the caller switched files.
  const generationRef = useRef(0)
  // True while a fetch is streaming. A soft refetch (revalidate) must NOT
  // interrupt an in-flight fetch: doing so aborts it via the gen fence,
  // strands `isLoading` at true (the `setIsLoading(false)` is gated behind a
  // gen check that now fails), and — under the burst of `event.applied`
  // broadcasts that arrive on connect — starves the stream so cells never
  // arrive. Hard fetches (file switch / first load) still take over.
  const inFlightRef = useRef(false)
  // Backoff state for token-null retries. Auth races (JWT arrives a tick
  // after `enabled` flips true) and transient /sync-token failures resolve
  // on their own; we keep the skeleton up and retry rather than dropping to
  // the empty-state UI as if the file genuinely has no cells.
  const tokenRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tokenAttemptsRef = useRef(0)
  const grantsVersionRef = useRef("")
  // Tauri offline read branch (see resolveOfflineStore above). `store` is
  // null outside Tauri, before boot completes, or on boot failure — every
  // one of those falls straight through to the unchanged HTTP path below.
  const { store: offlineStore } = useOfflineStore()
  const offlineStoreRef = useRef(offlineStore)
  // `doFetch` re-enters itself from its own token-retry timer. It reaches the
  // callback through this ref (kept pointed at the latest closure just below)
  // rather than by name, so the retry always runs the current callback instead
  // of the one captured when the timer was scheduled (react-hooks/immutability).
  const doFetchRef = useRef<(soft?: boolean) => Promise<void>>(async () => {})

  statsRef.current = auditStats
  laneRef.current = lane
  usernameRef.current = username
  requiredRef.current = requiredValidations
  tokenFetcherRef.current = getToken
  projectRef.current = projectId
  fileRef.current = fileId
  enabledRef.current = enabled
  offlineStoreRef.current = offlineStore

  const rebuildFromCache = useCallback(() => {
    // AD-3 v1 thin client: the view is exactly the Postgres projection. Pending
    // local writes live in the outbox and surface only after the reconciler
    // delivers them and `revalidate()` refetches — never as a client-side
    // read overlay (that's the v2 progressive-caching tier).
    const rows = rowsRef.current
    const overlay = pendingOverlayRef.current
    if (rows.length === 0 && overlay.size === 0) {
      setCells((prev) => prev.length === 0 ? prev : [])
      return
    }
    const { ordered, sources, targets } = joinSourceAndTarget(rows, laneRef.current)
    const fid = fileRef.current ?? ""
    const out: CellData[] = ordered.map((cellId) =>
      buildCellData(
        cellId,
        sources.get(cellId),
        targets.get(cellId),
        fid,
        usernameRef.current,
        requiredRef.current,
        statsRef.current.get(cellId),
      ),
    )
    if (overlay.size > 0) {
      for (const cell of out) {
        const o = overlay.get(cell.id)
        if (!o) continue
        cell.translated = o.value
        if (o.valueHtml !== undefined) cell.translatedHtml = o.valueHtml
        cell.aiDrafted = o.aiDrafted ?? false
        // Pending edits are by definition unvalidated until they replay
        // through the server projection.
        cell.status = deriveStatus(o.value, false)
        cell.hasPendingEdit = true
      }
    }
    // Optimistic-edit shadow (see optimisticEditsRef). Applied last so it wins
    // over a stale server row. It is NOT pruned here — `rowsRef` is the local
    // cache and is itself mutated to the optimistic value, so it can't tell us
    // the projection caught up. Entries are cleared only by an actual server
    // fetch confirming the value (see clearConfirmedShadows, called from the
    // soft buffer swap and revalidateCell).
    const optimistic = optimisticEditsRef.current
    if (optimistic.size > 0) {
      for (const cell of out) {
        const o = optimistic.get(cell.id)
        if (!o) continue
        cell.translated = o.value
        if (o.valueHtml !== undefined) cell.translatedHtml = o.valueHtml
        cell.aiDrafted = o.aiDrafted ?? false
        cell.status = deriveStatus(o.value, false)
        cell.hasPendingEdit = true
      }
    }
    setCells((prev) => cellArraysEqual(prev, out) ? prev : out)
  }, [])

  // Drop optimistic-edit shadows that a server fetch has confirmed: if the
  // freshly-fetched target row for a shadowed cell already carries the shadow's
  // value, the projection has caught up and the authoritative row should drive
  // the cell. Only real server rows are passed here (never the optimistically
  // mutated rowsRef), so a confirm means the value genuinely round-tripped.
  // `fetchStartSeq` gates confirmation to fetches that postdate the shadow's
  // write — a snapshot taken before the write can't confirm it (AQU-247).
  const clearConfirmedShadows = useCallback((serverRows: CellRow[], fetchStartSeq: number) => {
    const shadows = optimisticEditsRef.current
    if (shadows.size === 0) return
    for (const r of serverRows) {
      if (r.side !== "target") continue
      // AQU-538: a shadow belongs to the active-lane view; only a server row in
      // that same lane may confirm it (a same-cellId row in another lane must
      // not clear it). No-op for N=1 where every row is the default lane.
      if (laneOf(r) !== laneRef.current) continue
      const o = shadows.get(r.cellId)
      if (o && o.seq <= fetchStartSeq && (r.value ?? "") === o.value) shadows.delete(r.cellId)
    }
  }, [])

  // AQU-247: merge a completed soft-fetch buffer with the rows of any cell
  // mutated locally AFTER the fetch's snapshot began. The buffer predates
  // those mutations, so for each protected cell the current rowsRef rows
  // (optimistic edit or fresher targeted write-back) replace the buffer's —
  // in place, to preserve the anchor-chain order — and sides the stale
  // buffer lacks entirely (first-commit target rows, just-created cells)
  // are appended so the row can't vanish from the table. Cells with a live
  // (unconfirmed) shadow are protected too: an unconfirmed buffer is by
  // definition not fresher than the shadowed write.
  //
  // `discardedCellIds` reports every protected cell whose INCOMING server
  // rows were discarded by the merge (B1). The merged result is then not a
  // faithful image of the server at the fetch's watermark — those rows may
  // carry peer commits the merge dropped — so callers must not advance the
  // `?since=` cursor past them (the next trigger re-delivers the range and
  // merges cleanly once the local floor/shadow clears).
  const mergeProtectedRows = useCallback((
    buffer: CellRow[],
    fetchStartSeq: number,
  ): { rows: CellRow[]; discardedCellIds: Set<string> } => {
    const floors = cellFreshnessRef.current
    const shadows = optimisticEditsRef.current
    const discardedCellIds = new Set<string>()
    if (floors.size === 0 && shadows.size === 0) return { rows: buffer, discardedCellIds }
    const protectedIds = new Set<string>()
    for (const [id, seq] of floors) if (seq > fetchStartSeq) protectedIds.add(id)
    for (const id of shadows.keys()) protectedIds.add(id)
    if (protectedIds.size === 0) return { rows: buffer, discardedCellIds }
    // AQU-538: qualify the target-side key by lane so a protected cell's rows in
    // different lanes don't collide (source rows carry no lane → `''`). For N=1
    // this is `${cellId}|target|` vs the old `${cellId}|target`; since the key
    // is internal and symmetric across the keep-map + lookup, behaviour is
    // identical.
    const keyOf = (r: CellRow): string =>
      r.side === "target" ? `${r.cellId}|target|${laneOf(r)}` : `${r.cellId}|source`
    // Current (fresher) rows for protected cells, keyed by cellId|side|lane.
    const keep = new Map<string, CellRow>()
    for (const r of rowsRef.current) {
      if (protectedIds.has(r.cellId)) keep.set(keyOf(r), r)
    }
    const out: CellRow[] = []
    for (const r of buffer) {
      if (!protectedIds.has(r.cellId)) {
        out.push(r)
        continue
      }
      // The incoming server row is discarded either way below (replaced by
      // the fresher local row, or dropped) — record it so the caller holds
      // the watermark back (B1).
      discardedCellIds.add(r.cellId)
      const k = keyOf(r)
      const cur = keep.get(k)
      // No current row for this side means a fresher read said it doesn't
      // exist — drop the stale buffer row rather than resurrecting it.
      if (cur) {
        out.push(cur)
        keep.delete(k)
      }
    }
    // Protected rows the stale snapshot never had. Target rows don't drive
    // cell ordering (joinSourceAndTarget orders by source chain), and a
    // missing source row means the cell postdates the snapshot — tail is
    // the best position available until the next fresh fetch.
    for (const r of keep.values()) out.push(r)
    return { rows: out, discardedCellIds }
  }, [])

  // `soft`: a same-file refetch (revalidate after a commit, focus/visibility
  // drift check). It must NOT blank the view — otherwise leaving a cell or
  // returning to the tab flashes the whole list to a skeleton and back. Soft
  // mode streams into a buffer and swaps it in atomically once complete,
  // leaving the current rows (already optimistically patched) visible
  // throughout. A hard fetch (file switch / first load) blanks + shows the
  // skeleton so we never paint the previous file's rows.
  //
  // Cache: a hard fetch first checks the IDB cache for `${projectId}:${fileId}`.
  // A hit paints the cached rows immediately and promotes the refresh to soft
  // mode so the user sees content in <50ms while the network fetch streams in
  // and atomically replaces the snapshot. A miss falls through to the original
  // skeleton-then-stream behavior.
  const doFetch = useCallback(async (soft = false) => {
    const projectId = projectRef.current
    const fileId = fileRef.current
    const enabled = enabledRef.current
    const getToken = tokenFetcherRef.current
    if (!enabled || !projectId || !fileId) {
      setCells([])
      setIsLoading(false)
      setIsError(false)
      rowsRef.current = []
      if (tokenRetryRef.current) {
        clearTimeout(tokenRetryRef.current)
        tokenRetryRef.current = null
      }
      tokenAttemptsRef.current = 0
      return
    }
    // A soft refetch never interrupts an in-flight fetch — it would abort the
    // load and strand the loading state (see inFlightRef). Drop it; the
    // in-flight fetch already pulls the latest state, and the next revalidate
    // after it settles will pick up anything newer.
    if (soft && inFlightRef.current) return
    const gen = ++generationRef.current
    inFlightRef.current = true

    // Tauri offline branch: an offline-ready project's cells live in the
    // local LiveStore `cells` table (kept live-synced by the Phase 3 sync
    // adapter), so a read is a synchronous local SQLite query — none of the
    // IDB cache / `?since=` delta / paginated-stream machinery below applies
    // (there is no network latency to hide behind a cache, and no server
    // watermark to track). `resolveOfflineStore` returns null for every web
    // request and for a Tauri request whose project isn't fully downloaded,
    // so this is a pure no-op for the unchanged HTTP path.
    //
    // Still routes through `clearConfirmedShadows` / `mergeProtectedRows` —
    // the same guards the online soft-refetch path uses — because a local
    // optimistic edit (applyOptimisticTargetEdit) can still be ahead of
    // whatever's currently materialized in the `cells` table (e.g. its
    // outbox event hasn't flushed into LiveStore yet), and a plain overwrite
    // here would reproduce the "disappearing prediction" bug those guards
    // exist to prevent.
    const offlineStore = resolveOfflineStore(offlineStoreRef.current, projectId)
    if (offlineStore) {
      try {
        const startSeq = writeSeqRef.current
        const rows = readOfflineFileCells(offlineStore, projectId, fileId)
        if (generationRef.current !== gen) return
        clearConfirmedShadows(rows, startSeq)
        const { rows: kept } = mergeProtectedRows(rows, startSeq)
        rowsRef.current = kept
        maxServerSeqRef.current = null
        projectEpochRef.current = null
        rebuildFromCache()
        setIsError(false)
        setIsLoading(false)
      } finally {
        if (generationRef.current === gen) inFlightRef.current = false
      }
      return
    }

    let token: string | null = null
    try {
      token = getToken ? await getToken(fileId) : null
    } catch {
      token = null
    }
    if (generationRef.current !== gen) return
    if (!token) {
      const attempt = ++tokenAttemptsRef.current
      inFlightRef.current = false
      if (attempt >= 6) {
        setIsError(true)
        setIsLoading(false)
        return
      }
      const delay = Math.min(4000, 250 * 2 ** (attempt - 1))
      if (tokenRetryRef.current) clearTimeout(tokenRetryRef.current)
      tokenRetryRef.current = setTimeout(() => {
        tokenRetryRef.current = null
        if (generationRef.current === gen) void doFetchRef.current(soft)
      }, delay)
      return
    }
    tokenAttemptsRef.current = 0
    const grantsVersion = grantsVersionFromSyncToken(token)
    grantsVersionRef.current = grantsVersion

    let usedCache = false
    if (!soft) {
      // The token is resolved first so a grant change does not paint the
      // previous snapshot. A warm token is already in memory; a cold mint
      // shows the skeleton until the key is known.
      const cached = await readCellsCache(projectId, fileId, grantsVersion)
      if (generationRef.current !== gen) return
      if (cached && cached.rows.length > 0) {
        rowsRef.current = cached.rows
        maxServerSeqRef.current = cached.maxServerSeq ?? null
        projectEpochRef.current = cached.projectEpoch ?? null
        rebuildFromCache()
        setIsLoading(false)
        usedCache = true
      } else {
        // CellAreaState drops to `syncing-empty` (skeleton) until the first
        // page lands. No cache ⇒ no delta base — force the full stream.
        rowsRef.current = []
        maxServerSeqRef.current = null
        projectEpochRef.current = null
        setCells([])
        setIsLoading(true)
      }
    }
    // If we hydrated from cache, the rest of this fetch behaves like a soft
    // refetch: accumulate into a buffer and swap once at the end.
    const effectiveSoft = soft || usedCache
    setIsError(false)
    let paintTimer: ReturnType<typeof setTimeout> | undefined
    try {
      // M2-1 delta path: with a confirmed watermark, ONE `?since=` request
      // replaces the ~60-page full re-stream for every soft revalidate
      // (window focus, visibilitychange, post-commit) and for warm reopens.
      // The merge is in-place via the lib chain-walk, so row order matches a
      // full read — and post-commit rows still flow through rebuildFromCache
      // with their new targetEventId, which is what confirms pending writes
      // in EditorTable. Errors fall to the outer catch: the cached view
      // stays up and the next trigger retries (RES-6).
      //
      // AQU-943: a cursor whose incarnation is unknown (cache entry written
      // before the epoch existed) cannot be validated against a wipe + re-
      // create, so it is not trusted — one full stream re-mints both.
      const since = maxServerSeqRef.current
      const epoch = projectEpochRef.current
      if (since !== null && epoch !== null) {
        // Local-mutation clock at snapshot start (AQU-247): rows for any cell
        // mutated after this point outrank the delta's and must survive it.
        const deltaStartSeq = writeSeqRef.current
        const result = await fetchCellsDelta(projectId, fileId, since, token, undefined, epoch)
        if (generationRef.current !== gen) return
        if (result.kind === "delta") {
          // B1: if the protected-row merge discarded any of the delta's rows
          // (a local write is fresher), the cursor must NOT advance past them
          // — those rows can carry a peer commit the merge dropped, and a
          // cursor beyond it would skip that commit on every future ?since=
          // (split-brain that the IDB cache then persists across reloads).
          // Holding the cursor at `since` costs one re-delivered delta per
          // trigger, only while local edits are actively in flight.
          let nextWatermark = result.maxServerSeq
          // The server confirmed the cursor's incarnation by answering with a
          // delta rather than a resync; keep the epoch it reports (pre-AQU-943
          // servers report none — hold the one we already had).
          const nextEpoch = result.projectEpoch ?? epoch
          if (result.changedCellIds.length > 0) {
            // Confirm shadows against the raw server rows BEFORE the merge,
            // mirroring the full-stream path: only a fetch that postdates a
            // shadow's write may clear it.
            clearConfirmedShadows(result.cells, deltaStartSeq)
            const merged = mergeCellsDelta(rowsRef.current, result.changedCellIds, result.cells)
            const { rows: kept, discardedCellIds } = mergeProtectedRows(merged, deltaStartSeq)
            rowsRef.current = kept
            rebuildFromCache()
            if (discardedCellIds.size > 0) nextWatermark = since
            void writeCellsCache(projectId, fileId, rowsRef.current, nextWatermark, nextEpoch ?? undefined, grantsVersion)
          } else if (result.maxServerSeq !== since) {
            // Watermark moved on row-less events (file.rename etc.) — advance
            // the cursor so those events aren't re-scanned forever.
            void writeCellsCache(
              projectId,
              fileId,
              rowsRef.current,
              result.maxServerSeq,
              nextEpoch ?? undefined,
              grantsVersion,
            )
          }
          maxServerSeqRef.current = nextWatermark
          projectEpochRef.current = nextEpoch
          setIsLoading(false)
          return
        }
        // kind === "resync": the changed set outgrew the delta budget, or the
        // server predates ?since=. Fall through to the full stream below.
      }
      // Publish complete row groups progressively. Soft refetches stay atomic
      // so already-visible rows never shrink while a replacement loads.
      const buffer: CellRow[] = []
      let paintedFirstPage = false
      let lastPaintAt = 0
      const paintRows = () => {
        if (paintTimer) clearTimeout(paintTimer)
        paintTimer = undefined
        if (generationRef.current !== gen) return
        paintedFirstPage = true
        lastPaintAt = Date.now()
        rebuildFromCache()
      }
      const pushRows = (rows: CellRow[]): boolean | void => {
        if (generationRef.current !== gen) return false
        if (rows.length === 0) return
        if (effectiveSoft) {
          for (const r of rows) buffer.push(r)
          return
        }
        // Append in place. The old `concat` minted a fresh array every page,
        // which is O(N^2) across the stream. On the hard path rowsRef.current
        // is always the owned `[]` seeded above (cache hits and resyncs take
        // the effectiveSoft buffer path), so mutating it in place is safe.
        for (const r of rows) rowsRef.current.push(r)
        const remaining = PAINT_COALESCE_MS - (Date.now() - lastPaintAt)
        if (!paintedFirstPage || remaining <= 0) paintRows()
        else paintTimer ??= setTimeout(paintRows, remaining)
      }
      // AQU-247: the local-mutation clock at the moment the server snapshot
      // begins. Any cell mutated after this point is fresher than this
      // fetch's data — it can neither confirm that cell's shadow nor replace
      // its rows at the swap below.
      const startSeq = writeSeqRef.current
      // The first page supplies the earliest safe watermark. If it changes
      // during offset pagination, discard the cursor so a full refetch heals
      // any row that moved across a page boundary.
      let streamMaxSeq: number | null = null
      // AQU-943: incarnation of `streamMaxSeq`, taken from the same first page
      // so cursor and epoch always describe the same snapshot.
      let streamEpoch: number | null = null
      let streamTorn = false
      let cursorSeen = false
      const trackStreamMeta = () => {
        let sideFirst: number | null = null
        let sideSeen = false
        return (meta: { maxServerSeq?: number | null; projectEpoch?: number | null }) => {
          const v = typeof meta.maxServerSeq === "number" ? meta.maxServerSeq : null
          if (!cursorSeen) {
            cursorSeen = true
            streamMaxSeq = v
            streamEpoch = typeof meta.projectEpoch === "number" ? meta.projectEpoch : null
          }
          if (!sideSeen) {
            sideSeen = true
            sideFirst = v
          } else if (v !== sideFirst) {
            streamTorn = true
          }
        }
      }
      await streamFileCells(
        projectId, fileId, token, pushRows, undefined, trackStreamMeta(), undefined, true,
      )
      if (generationRef.current !== gen) return
      let discardedProtected = false
      if (effectiveSoft) {
        // Confirm shadows against the SERVER buffer before it becomes rowsRef,
        // so a stale buffer (target snapshotted pre-commit) does NOT confirm
        // (and thus does not clear) an optimistic edit it predates.
        clearConfirmedShadows(buffer, startSeq)
        // Swap in the buffer, retaining rows for any cell mutated locally
        // after this fetch's snapshot began (AQU-247).
        const { rows: kept, discardedCellIds } = mergeProtectedRows(buffer, startSeq)
        rowsRef.current = kept
        discardedProtected = discardedCellIds.size > 0
      }
      // Flush any complete pages coalesced since the last paint.
      rebuildFromCache()
      // Persist the freshly-loaded snapshot (+ its delta cursor). Best-effort;
      // failures are swallowed inside writeCellsCache so a hostile IDB never
      // breaks the load path.
      //
      // B1/B2: a torn stream, or a swap that discarded protected rows, is not
      // a faithful server image at any single seq — store NO cursor so the
      // next trigger full-streams once and self-heals.
      const watermark = streamTorn || discardedProtected ? null : streamMaxSeq
      const watermarkEpoch = watermark === null ? null : streamEpoch
      maxServerSeqRef.current = watermark
      projectEpochRef.current = watermarkEpoch
      void writeCellsCache(
        projectId,
        fileId,
        rowsRef.current,
        watermark ?? undefined,
        watermarkEpoch ?? undefined,
        grantsVersion,
      )
      // Always clear loading on completion — including when a soft refetch
      // finishes after a hard load that got superseded — so the skeleton can
      // never get stuck on.
      setIsLoading(false)
    } catch (err) {
      if (generationRef.current !== gen) return
      console.warn("[useCells] fetch failed:", err)
      setIsError(true)
      setIsLoading(false)
    } finally {
      if (paintTimer) clearTimeout(paintTimer)
      // Only the current-generation fetch owns the in-flight flag; a
      // superseded fetch must not clear it out from under its successor.
      if (generationRef.current === gen) inFlightRef.current = false
    }
  }, [rebuildFromCache, clearConfirmedShadows, mergeProtectedRows])
  doFetchRef.current = doFetch

  // Reload on (projectId, fileId, enabled, lane) change. The optimistic-edit
  // shadow and freshness floors are per-file/per-lane local state — drop them
  // so edits from the previous file/lane can't bleed onto a same-id cell in the
  // next one. AQU-538: switching lane re-fetches and clears these shadows so a
  // pending edit in the old lane never paints on the new lane's same-id cell.
  useEffect(() => {
    optimisticEditsRef.current.clear()
    cellFreshnessRef.current.clear()
    // The delta cursor (and the incarnation it was minted against) belongs to
    // the previous file's event log.
    maxServerSeqRef.current = null
    projectEpochRef.current = null
    void doFetch()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, fileId, enabled, lane])

  // Tauri offline reactivity: doFetch()/revalidate() only re-read the local
  // `cells` table when something calls them (mount, focus regain, a known
  // local write). The Phase 3 sync adapter can also write into that table on
  // its own — an incoming remote commit, or this device's own queued write
  // finally materializing — with nothing else in this hook to notice. This
  // subscription is what closes that gap for an offline-ready project:
  // resolveOfflineStore is re-checked on every relevant dep change (a project
  // is not offline-ready until Phase 5's download flow marks it so, and
  // there's no reachable UI for that yet, so mid-session ready flips aren't
  // covered here).
  useEffect(() => {
    const readyStore = resolveOfflineStore(offlineStore, projectId)
    if (!enabled || !readyStore || !projectId || !fileId) return
    return subscribeToOfflineFileCells(readyStore, projectId, fileId, () => { void doFetch(true) })
  }, [projectId, fileId, enabled, offlineStore, doFetch])

  // Re-derive when stats / username / threshold change without refetching.
  useEffect(() => {
    rebuildFromCache()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auditStats, username, requiredValidations])

  // Pending-outbox overlay: rebuild the per-cell map whenever the outbox
  // changes (enqueue, attempt, removal-on-success), and also reload it when
  // the active file changes. peekOutboxBatch returns rows in enqueuedAt asc
  // order, so iterating once and writing into a Map yields last-write-wins
  // per cellId — matching the order the server will eventually apply them in.
  //
  // AQU-274: `failed` (quarantined) records are EXCLUDED from the overlay so a
  // 403-rejected commit no longer pins the rejected text as live cell content.
  // They remain visible in the outbox inspector (usePendingOutboxRecords keeps
  // all statuses for that purpose). When a record transitions to `failed`, we
  // also clear its optimistic shadow so the cell reverts to the server value
  // instead of showing the rejected text indefinitely. The write-clock is
  // respected: we only clear the shadow for the specific cellId whose event
  // failed — other cells' shadows are unaffected.
  useEffect(() => {
    if (!enabled || !fileId) {
      pendingOverlayRef.current = new Map()
      return
    }
    let cancelled = false
    async function refresh() {
      const all = await peekOutboxShared(2000)
      if (cancelled) return
      const fid = fileRef.current
      const next = new Map<string, { value: string; valueHtml?: string; aiDrafted?: boolean }>()
      let shadowChanged = false
      for (const r of all) {
        if (fid && r.event.fileId !== fid) continue
        const k = r.event.kind
        if (k !== "target.cell.commit" && k !== "target.cell.create") continue
        const cellId = r.event.cellId
        if (!cellId) continue
        // AQU-538: a queued edit belongs to a specific lane ('' when omitted).
        // Only overlay it onto the active-lane view — a pending commit in
        // another lane must not paint on this lane's same-id cell. N=1 no-op.
        const evLane = (r.event.payload as { targetLang?: string }).targetLang ?? ""
        if (evLane !== laneRef.current) continue
        // AQU-274: skip quarantined (failed) records — they must not drive cell
        // content in the overlay; the inspector still shows them.
        if ((r.status ?? "pending") === "failed") {
          // Clear the optimistic shadow for this cell so it reverts to the
          // server projection. Respect the write-clock: only clear if no
          // NEWER own-write for this cell has been recorded after the
          // quarantined event — if a newer write exists, its shadow should
          // stay authoritative until confirmed by a postdating server read.
          const shadow = optimisticEditsRef.current.get(cellId)
          const p = r.event.payload as { value?: string }
          if (shadow && typeof p.value === "string" && shadow.value === p.value) {
            // The shadow still holds the same rejected value — clear it so the
            // cell reverts to the server projection. A different value means
            // the user already made a superseding edit; leave that shadow alone.
            optimisticEditsRef.current.delete(cellId)
            shadowChanged = true
          }
          continue
        }
        const p = r.event.payload as { value?: string; valueHtml?: string; ai_suggestion?: true }
        if (typeof p.value !== "string") continue
        next.set(cellId, { value: p.value, valueHtml: p.valueHtml, aiDrafted: p.ai_suggestion === true })
      }
      const overlayChanged = !pendingOverlayMapsEqual(pendingOverlayRef.current, next)
      if (overlayChanged) pendingOverlayRef.current = next
      if (overlayChanged || shadowChanged) rebuildFromCache()
    }
    let refreshTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleRefresh = () => {
      // Use a trailing debounce, not a leading throttle. IndexedDB enqueues are
      // asynchronous, so a large logical burst can take longer than 50 ms on a
      // busy device. Resetting the timer ensures the whole burst produces one
      // overlay read instead of one read per 50 ms slice.
      if (refreshTimer !== null) clearTimeout(refreshTimer)
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        void refresh()
      }, 50) // coalesce a drain burst into one read+rebuild
    }
    void refresh() // immediate first paint on mount / file change
    const unsub = subscribeToOutbox(scheduleRefresh)
    return () => {
      cancelled = true
      if (refreshTimer !== null) clearTimeout(refreshTimer)
      unsub()
    }
    // AQU-538: `lane` recomputes the overlay so a queued edit in the previous
    // lane stops painting when the user switches lane (and the new lane's
    // queued edits appear).
  }, [enabled, fileId, lane, rebuildFromCache])

  // Cancel any pending token-retry on unmount.
  useEffect(() => () => {
    if (tokenRetryRef.current) {
      clearTimeout(tokenRetryRef.current)
      tokenRetryRef.current = null
    }
  }, [])

  // Revalidate on focus / visibility return so a peer's commit becomes
  // visible without a manual reload. Since M2-1 this is NOT a full re-stream:
  // doFetch(true) goes through the `?since=` delta path whenever a watermark
  // exists, so alt-tabbing back to a Bible-sized book costs one tiny request
  // instead of ~60 full pages (PERF-4).
  // The WHEN is shared across every read hook (one wave per focus return,
  // rate-limited) — see window-focus-revalidate.ts.
  useEffect(() => {
    if (typeof window === "undefined") return
    return subscribeWindowRegainedFocus(() => { void doFetch(true) })
  }, [doFetch])

  const revalidate = useCallback(() => {
    void doFetch(true)
  }, [doFetch])

  const refreshCellsCacheFromRows = useCallback(() => {
    const projectId = projectRef.current
    const fileId = fileRef.current
    if (!projectId || !fileId) return
    void writeCellsCache(
      projectId,
      fileId,
      rowsRef.current,
      maxServerSeqRef.current ?? undefined,
      projectEpochRef.current ?? undefined,
      grantsVersionRef.current,
    )
  }, [])

  // Targeted single-cell refetch. WS `event.applied` calls this with the
  // changed cellId so a remote validate/commit only pulls one row instead
  // of re-streaming the entire file (which is ~thousands of cells for a
  // Bible book and was the dominant cause of slow remote-change feedback).
  //
  // Coalesces concurrent in-flight fetches per cellId, drops the patch if
  // the file/project changed mid-flight, and falls back to a full
  // revalidate on any error so we never end up with stale local state on a
  // transient network blip.
  //
  // This is now the FALLBACK only: `event.applied` WS frames and the
  // `POST /events` response (`applied[]`) both carry the cell's projected
  // rows, which land through src/lib/sync/live-apply.ts (peers) and
  // src/lib/sync/flush-applied.ts (own writes) without a GET. The GET
  // remains for frames without rows (older worker, >cap batch, partial
  // commit) and for the error/discard paths above.
  const cellFetchInFlightRef = useRef<Set<string>>(new Set())
  // Self-reference so the discard-exhaustion path below can re-kick a fresh
  // targeted fetch after the in-flight marker clears (a useCallback can't
  // name itself). Assigned right after the declaration, render-time, same as
  // the other refs above.
  const revalidateCellRef = useRef<(cellId: string) => void>(() => {})
  const revalidateCell = useCallback((cellId: string) => {
    const projectId = projectRef.current
    const fileId = fileRef.current
    const enabled = enabledRef.current
    if (!enabled || !projectId || !fileId) return

    // Tauri offline branch: no server round-trip to coalesce (see doFetch's
    // offline branch above for why) — a LiveStore read for this one cellId
    // is synchronous, so this skips fetchCellsByIds and the in-flight/retry
    // bookkeeping built around its async network call entirely.
    const offlineStore = resolveOfflineStore(offlineStoreRef.current, projectId)
    if (offlineStore) {
      const startSeq = writeSeqRef.current
      const rows = readOfflineFileCells(offlineStore, projectId, fileId).filter((r) => r.cellId === cellId)
      clearConfirmedShadows(rows, startSeq)
      // Replace this cellId's rows in place — mirrors the online write-back
      // below (see its comment) so a targeted refetch can't teleport the row
      // to the tail of the file.
      const keyOf = (r: CellRow): string => (r.side === "target" ? `target|${laneOf(r)}` : "source")
      const byKey = new Map(rows.map((r) => [keyOf(r), r]))
      const next: CellRow[] = []
      for (const r of rowsRef.current) {
        if (r.cellId !== cellId) {
          next.push(r)
          continue
        }
        const k = keyOf(r)
        const repl = byKey.get(k)
        if (repl) {
          next.push(repl)
          byKey.delete(k)
        }
      }
      for (const r of byKey.values()) next.push(r)
      rowsRef.current = next
      rebuildFromCache()
      return
    }

    const getToken = tokenFetcherRef.current
    if (!getToken) return
    if (cellFetchInFlightRef.current.has(cellId)) return
    cellFetchInFlightRef.current.add(cellId)
    const gen = generationRef.current
    // True when the loop's final attempt was discarded because a local
    // mutation outpaced it — the finally block then re-kicks a fresh call
    // (new startSeq) so the cell can't sit unconfirmed until the next WS
    // poke. Each re-kick needs yet another mid-flight mutation to be
    // discarded again, so this converges as soon as edits pause.
    let exhaustedByDiscard = false
    void (async () => {
      try {
        const token = await getToken(fileId)
        if (!token) return
        // Bounded retry (AQU-247): if a local mutation lands while the fetch
        // is in flight, the response predates it and is discarded — try once
        // more against the newer state rather than stranding the cell until
        // the next WS poke / focus refetch.
        for (let attempt = 0; attempt < 2; attempt++) {
          if (generationRef.current !== gen) return
          const startSeq = writeSeqRef.current
          const rows = await fetchCellsByIds(projectId, fileId, [cellId], token)
          if (generationRef.current !== gen) return
          if (projectRef.current !== projectId || fileRef.current !== fileId) return
          const floor = cellFreshnessRef.current.get(cellId)
          if (floor !== undefined && floor > startSeq) {
            exhaustedByDiscard = true
            continue
          }
          exhaustedByDiscard = false
          // A targeted server read — clear the shadow if it confirms the value.
          clearConfirmedShadows(rows, startSeq)
          // The write-back is itself a local mutation: any full fetch whose
          // snapshot began before now must not overwrite it at its swap.
          cellFreshnessRef.current.set(cellId, ++writeSeqRef.current)
          // Replace this cellId's rows IN PLACE — rows arrive as one source +
          // one target (either may be absent). The cell list renders in row
          // order, so filter-and-append would teleport the edited row to the
          // bottom of the file (AQU-247's "row disappears"). A side the
          // server no longer returns is dropped; a side the cache never had
          // (first commit's target row) appends at the tail, which doesn't
          // affect ordering (cells order by their source rows).
          // AQU-538: key by side AND lane so a targeted refetch that returns
          // this cell's rows across multiple lanes replaces each lane's row in
          // place (rather than one target lane clobbering another). For N=1
          // every target row is lane `''`, so this is the old `side`-only map.
          const keyOf = (r: CellRow): string =>
            r.side === "target" ? `target|${laneOf(r)}` : "source"
          const byKey = new Map(rows.map((r) => [keyOf(r), r]))
          const next: CellRow[] = []
          for (const r of rowsRef.current) {
            if (r.cellId !== cellId) {
              next.push(r)
              continue
            }
            const k = keyOf(r)
            const repl = byKey.get(k)
            if (repl) {
              next.push(repl)
              byKey.delete(k)
            }
          }
          for (const r of byKey.values()) next.push(r)
          rowsRef.current = next
          rebuildFromCache()
          refreshCellsCacheFromRows()
          return
        }
      } catch {
        // Targeted fetch failed — fall back to the full file refetch so
        // we never strand stale local state on a transient network blip.
        exhaustedByDiscard = false
        if (generationRef.current === gen) void doFetch(true)
      } finally {
        cellFetchInFlightRef.current.delete(cellId)
        if (
          exhaustedByDiscard &&
          generationRef.current === gen &&
          projectRef.current === projectId &&
          fileRef.current === fileId
        ) {
          revalidateCellRef.current(cellId)
        }
      }
    })()
  }, [doFetch, rebuildFromCache, clearConfirmedShadows, refreshCellsCacheFromRows])
  revalidateCellRef.current = revalidateCell

  // Optimistic local patch for the target row of a single cell. We mutate
  // the cached `rowsRef` entry in place (creating one if no target row yet
  // exists — first-time commits on source-only pairs) and rebuild the
  // paired view. `useHealth` keys its per-cell cache on
  // `${status} ${original} ${translated}`, so the changed cell's signature
  // shifts and rules re-run for that one cell on the next render; every
  // other cell's cache entry remains valid.
  //
  // The next `revalidate()` (called by the parent after outbox flush) will
  // overwrite this with the authoritative server projection.
  const applyOptimisticTargetEdit = useCallback(
    (cellId: string, patch: { value: string; valueHtml?: string; aiDrafted?: boolean }) => {
      // Record the shadow so a stale in-flight refetch's buffer swap can't wipe
      // this value before the projection catches up (see optimisticEditsRef).
      // The seq stamps this write on the local-mutation clock: only a fetch
      // whose snapshot began at-or-after it may confirm the shadow, and any
      // fetch that began before it must keep this cell's rows at its swap.
      const seq = ++writeSeqRef.current
      optimisticEditsRef.current.set(cellId, { value: patch.value, valueHtml: patch.valueHtml, aiDrafted: patch.aiDrafted ?? false, seq })
      cellFreshnessRef.current.set(cellId, seq)
      // AQU-538: the edit lands on the ACTIVE lane's target row. Match on
      // (cellId, side, lane) so an edit in lane "es" never mutates the
      // default-lane row that shares the cellId — and mint the synthetic row
      // tagged with the active lane. N=1 (lane `''`) behaves identically.
      const activeLane = laneRef.current
      const rows = rowsRef.current
      let touched = false
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]
        if (r.cellId !== cellId || r.side !== "target" || laneOf(r) !== activeLane) continue
        rows[i] = { ...r, value: patch.value, valueHtml: patch.valueHtml ?? null, aiDrafted: patch.aiDrafted ?? false }
        touched = true
        break
      }
      if (!touched) {
        // No target row yet for this lane — first commit against a source-only
        // (or other-lane-only) pair. Mint a synthetic target row by cloning the
        // source row's anchor/cellId and replacing the value-bearing fields.
        // event_id stays null until the server projection lands; useHealth
        // doesn't care about event_id.
        const src = rows.find((r) => r.cellId === cellId && r.side === "source")
        if (!src) return // unknown cellId — nothing to optimise
        const synthetic: LaneCellRow = {
          ...src,
          side: "target",
          value: patch.value,
          valueHtml: patch.valueHtml ?? null,
          // Sentinel until the server projection lands and revalidate() runs.
          eventId: "",
          sourceEventId: src.eventId,
          lastEditor: usernameRef.current,
          lastEditAt: Date.now(),
          validated: false,
          aiDrafted: patch.aiDrafted ?? false,
          wordCount: patch.value.trim() ? patch.value.trim().split(/\s+/).length : 0,
        }
        // Tag the lane only when non-default so `''` rows stay byte-identical
        // to the pre-lane shape.
        if (activeLane) synthetic.targetLang = activeLane
        rows.push(synthetic)
      }
      rebuildFromCache()
    },
    [rebuildFromCache],
  )

  /** Bulk optimistic patch for imported translations. Stamps shadows for every
   *  cellId (so flush-before-refetch can't flicker them back), mutates rowsRef in
   *  place, and rebuilds ONCE. Shadows are cleared by clearConfirmedShadows when
   *  a server fetch confirms the value (see revalidateCells reconciliation). */
  const applyOptimisticTargetEdits = useCallback(
    (patches: { cellId: string; value: string; valueHtml?: string }[]) => {
      if (patches.length === 0) return
      const rows = rowsRef.current
      for (const patch of patches) {
        const seq = ++writeSeqRef.current
        optimisticEditsRef.current.set(patch.cellId, { value: patch.value, valueHtml: patch.valueHtml, seq })
        cellFreshnessRef.current.set(patch.cellId, seq)
        let touched = false
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i]
          if (r.cellId !== patch.cellId || r.side !== "target") continue
          rows[i] = { ...r, value: patch.value, valueHtml: patch.valueHtml ?? null }
          touched = true
          break
        }
        if (!touched) {
          const src = rows.find((r) => r.cellId === patch.cellId && r.side === "source")
          if (!src) continue
          rows.push({
            ...src,
            side: "target",
            value: patch.value,
            valueHtml: patch.valueHtml ?? null,
            eventId: "",
            sourceEventId: src.eventId,
            lastEditor: usernameRef.current,
            lastEditAt: Date.now(),
            validated: false,
            wordCount: patch.value.trim() ? patch.value.trim().split(/\s+/).length : 0,
          })
        }
      }
      rebuildFromCache()
    },
    [rebuildFromCache],
  )

  return { cells, revalidate, revalidateCell, applyOptimisticTargetEdit, applyOptimisticTargetEdits, isLoading, isError }
}
