/**
 * High-level helpers for producing AD-2-shape events and enqueuing them
 * into the outbox. Surface for Phase 2c-α writers — the editor commit path,
 * the importer (2c-β), and cell action helpers.
 *
 * Why this lives separately from `outbox.ts`: `outbox.ts` is the
 * persistence + listener layer (pure IDB plumbing). This module is the
 * "give me a typed event for this user action" layer. Tests use the
 * outbox API directly; UI hooks/components use these helpers.
 *
 * The legacy `cqrs-bridge.ts` is the Y.Doc-coupled equivalent. It still
 * works during 2c-α (Y.Doc remains the load path for cells); 2c-β will
 * delete it once the editor is rewritten to read from the cells projection
 * directly.
 */

import type { GainPoint } from "@/lib/audio/volume-line"
import { v7 as uuidv7 } from "uuid"
import { enqueueOutboxEvent, enqueueOutboxEvents, type EnqueueBatchOptions } from "./outbox"
import { getCqrsOutboxBridge } from "./cqrs-bridge"
import { injectOptimisticAudioVote } from "@/lib/audio/audio-attachments-bus"
import { noteLocalTakeChange } from "@/lib/audio/local-take-changes"
import { canAttachSourceAudio, canImportSourceFiles, canPerform, floorKindFor, importDenialFloor, requiredRoleFor, ROLE, SOURCE_AUDIO_ATTACH_FLOOR } from "./role-policy"
import type { ConceptExternalIds, ConceptPronunciation, TermRendering, TermMatchOptions } from "@/lib/terminology/types"
import { hasPronunciation } from "@/lib/terminology/pronunciation"
import {
  OUTBOX_SCHEMA_VERSION,
  type OutboxEventKind,
  type OutboxPayloadFor,
  type OutboxRawEvent,
  type VersionChanges,
  isGenesisKind,
} from "./outbox-types"
import {
  isValidMilestoneId,
  normalizeMilestoneName,
} from "../../../db/shared/file-milestones"
import { DEFAULT_SOURCE_TEXT_FLOOR } from "../../../db/shared/source-text-floor"
import posthog from "@/lib/posthog"
import { FIRST_CELL_COMMIT, FIRST_CELL_VALIDATE } from "@/lib/event-names"
// AQU-1572: per-gesture validation / audio telemetry. Instrumented here, at
// the one seam every such gesture already passes through.
import { captureAudioAction, captureCellValidation } from "@/lib/cell-telemetry"
import type { AudioOrigin, TelemetrySource, TelemetrySurface } from "@/lib/cell-telemetry"
import { noteAbDraftText, reportAbOutcome } from "@/lib/ab/feedback"
import type { TrackKind } from "@/lib/timeline/tracks"
import type { CameraState } from "@/lib/sync/cells-read-types"
import {
  resolveTargetLaneRef,
  targetLanePayload,
  type TargetLaneUnresolved,
} from "@/lib/lanes/target-lane-ref"
import { getProjectLaneHint, getProjectTargetLanes } from "./project-target-lanes"

// Session-scoped flags — reset on page reload (true "first in session" semantics).
let _firstCommitFired = false
let _firstValidateFired = false

/**
 * AQU-1462: a non-empty lane tag rides on the event so an archived lane can
 * refuse it. The default lane is omitted. An absent tag is a shared write.
 *
 * AQU-1612: the lane row's id rides along with it when the caller has one.
 * Both forms name the same lane and the server refuses an event where they
 * disagree, so a caller passes the pair it read off one lane row — never a tag
 * from one lane and an id from another. The tag stays mandatory for a named
 * lane: it is the frozen event key replay and the chain slot are built from.
 */
function targetLaneFields(lane: {
  targetLang?: string
  laneId?: string
}): { targetLang?: string; laneId?: string } {
  return {
    ...(lane.targetLang ? { targetLang: lane.targetLang } : {}),
    ...(lane.laneId ? { laneId: lane.laneId } : {}),
  }
}

// ── Envelope construction ─────────────────────────────────────────────────

export interface BuildEventInput<K extends OutboxEventKind> {
  kind: K
  projectId: string
  fileId?: string
  cellId?: string
  /** Required for chain-mutating non-genesis kinds. Pass `null` for genesis. */
  parentId?: string | null
  author: string
  payload: OutboxPayloadFor<K>
  clientTs?: number
  /** Pre-generated UUIDv7. Defaults to a fresh one. Exposed for tests + idempotency. */
  id?: string
  /** Envelope version, for the kinds whose projection requires another than
   *  OUTBOX_SCHEMA_VERSION (`source.cell.metadata.patch` is version 2). */
  schemaVersion?: number
}

/**
 * Build a raw event envelope. Validates that genesis kinds have a null
 * `parentId` — that's a hard rule on the client side (the server's projection
 * UPSERT guard reads parentId, and a non-null parent on a `*.create` is a
 * programmer error).
 *
 * Non-genesis chain-mutating kinds *should* carry a parentId in practice,
 * but we don't enforce it client-side — there are valid transient states
 * (the very first target.cell.commit on a cell whose target row hasn't been
 * projected locally yet, the importer's chained commits within a single
 * transaction before any have round-tripped to Postgres, etc.). The server's
 * parent-chain guard is authoritative; a wrong client-side parentId
 * surfaces as a stale-sibling broadcast and the outbox dead-letters.
 */
export function buildRawEvent<K extends OutboxEventKind>(
  input: BuildEventInput<K>,
): OutboxRawEvent<K> {
  const id = input.id ?? uuidv7()
  const clientTs = input.clientTs ?? Date.now()
  const parentId = input.parentId ?? null

  if (isGenesisKind(input.kind) && parentId !== null) {
    throw new Error(
      `buildRawEvent: kind "${input.kind}" is genesis; parentId must be null`,
    )
  }

  const envelope: OutboxRawEvent<K> = {
    id,
    schemaVersion: input.schemaVersion ?? OUTBOX_SCHEMA_VERSION,
    kind: input.kind,
    projectId: input.projectId,
    ...(input.fileId ? { fileId: input.fileId } : {}),
    ...(input.cellId ? { cellId: input.cellId } : {}),
    parentId,
    author: input.author,
    payload: input.payload,
    clientTs,
  }
  return envelope
}

/**
 * Build the envelope, enqueue it, and return the event id. The id is the
 * caller's handle for chaining (subsequent events on the same cell pass
 * this id as `parentId`).
 *
 * Optimistic projection updates (the "advance local useCells row before the
 * server acks") are the responsibility of the caller — they need to know
 * which row to update and how. See the editor's commit handler.
 */
/** Thrown by enqueueEvent when the signed-in user's known role is below the
 *  server's requirement for this event kind. Caught by the emit helpers'
 *  existing `.catch` handlers, which surface it to the user. Failing here (at
 *  the source) prevents a guaranteed-403 from entering the durable outbox and
 *  head-of-line blocking the queue. */
export class InsufficientRoleError extends Error {
  kind: string
  roleLevel: number
  required: number
  // Explicit field assignment (not constructor parameter properties) — the
  // app tsconfig sets `erasableSyntaxOnly`, which forbids `public x` params.
  constructor(kind: string, roleLevel: number, required: number) {
    super(`role ${roleLevel} below required ${required} for ${kind}`)
    this.kind = kind
    this.roleLevel = roleLevel
    this.required = required
    this.name = "InsufficientRoleError"
  }
}

/**
 * AQU-927: coerce a millisecond value to an integer at the emit boundary.
 *
 * Every ms field below is projected into a Postgres **BIGINT** column
 * (`cells.start_ms/end_ms`, `cell_audio.duration_ms/trim_start_ms/trim_end_ms`).
 * Postgres rejects a fractional literal outright, and because a flush is
 * applied as one batch, a single stray float fails *every* event in it — which
 * is how whole groups of cells silently lost their audio. Producers should
 * still round at the source (a rounded value is the correct value); this is the
 * last line of defence so one un-rounded producer can never poison a batch.
 *
 * Non-finite input (NaN/Infinity) is passed through untouched so the existing
 * validation/`Number.isFinite` guards downstream keep reporting it, rather than
 * being silently rewritten to 0.
 */
export function intMs(value: number): number
export function intMs(value: number | null): number | null
export function intMs(value: number | undefined): number | undefined
export function intMs(value: number | null | undefined): number | null | undefined
export function intMs(value: number | null | undefined): number | null | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return value
  return Math.round(value)
}

/**
 * AQU-1902: thrown by enqueueEvent when a lane-addressed write cannot be
 * resolved to one of the project's lane rows — the lanes have not loaded yet,
 * or the write names no lane on a project whose lanes all carry a real tag.
 * The server would refuse it and the outbox would drop it: a lost edit. Failing
 * at the source keeps the user's text in the editor and surfaces the error
 * through the emitter's existing `.catch`.
 */
export class TargetLaneUnresolvedError extends Error {
  kind: string
  reason: TargetLaneUnresolved
  constructor(kind: string, reason: TargetLaneUnresolved) {
    super(
      reason === "lanes-loading"
        ? `${kind}: the project's languages have not loaded yet`
        : `${kind}: names no lane of this project`,
    )
    this.kind = kind
    this.reason = reason
    this.name = "TargetLaneUnresolvedError"
  }
}

/** Kinds whose projection writes a row keyed by lane (mirrors the server's
 *  `writesLaneRow`, src/lib/lanes/archived-lane.ts). */
const LANE_ADDRESSED_KINDS = new Set<string>([
  "target.cell.create",
  "target.cell.commit",
  "target.cell.delete",
  "target.cell.reorder",
  "target.cell.repin",
  "cell.validate",
  "cell.unvalidate",
])

/**
 * AQU-1902: stamp a lane-addressed write with its lane row — `laneId` plus the
 * row's own tag — so it can never reach the server naming no lane. Every typed
 * emitter, the agent apply path and the importers pass through here.
 *
 * Projects whose lane rows were never registered in this tab (no useProject
 * mounted for them) pass through unchanged; the server stays authoritative.
 */
function withResolvedTargetLane<K extends OutboxEventKind>(
  input: BuildEventInput<K>,
): BuildEventInput<K> {
  if (!LANE_ADDRESSED_KINDS.has(input.kind)) return input
  const rows = getProjectTargetLanes(input.projectId)
  if (rows === undefined) return input
  const payload = input.payload as { targetLang?: unknown; laneId?: unknown }
  const resolved = resolveTargetLaneRef(
    rows,
    {
      targetLang: typeof payload.targetLang === "string" ? payload.targetLang : "",
      laneId: typeof payload.laneId === "string" ? payload.laneId : null,
    },
    getProjectLaneHint(input.projectId),
  )
  if (!resolved.ok) throw new TargetLaneUnresolvedError(input.kind, resolved.reason)
  const { targetLang: _tag, laneId: _id, ...rest } = payload
  void _tag
  void _id
  return {
    ...input,
    payload: { ...rest, ...targetLanePayload(resolved.lane) } as OutboxPayloadFor<K>,
  }
}

/**
 * Pre-enqueue role gate (client mirror of the server's authorize() check).
 * Only throws when the role is KNOWN and provably insufficient — otherwise it
 * returns and lets the server stay authoritative.
 *
 * AQU-2304: `file.create` carries a SECOND, org-configurable floor on top of
 * the static table — `importMinRole`, which an org raises to reserve source
 * imports for maintainers. It lives on the bridge rather than in
 * `REQUIRED_ROLE` because that table is static and this floor is per-org. An
 * absent floor means "unknown", not "Project lead": the gate then applies the
 * static bar alone, so a stale bridge can only make the client more
 * permissive, never wrongly closed.
 */
const SOURCE_TEXT_EDIT_KINDS = new Set(["source.cell.commit", "source.cell.visibility.set"])

/**
 * AQU-2647: a lane grant counts for a source edit. The project role is what
 * every other kind is judged on, and a grant must not lower it.
 */
function authorityForKind(kind: string, roleLevel: number | null): number | null {
  if (roleLevel == null) return null
  if (!SOURCE_TEXT_EDIT_KINDS.has(kind)) return roleLevel
  const elevated = getCqrsOutboxBridge()?.sourceTextAuthority
  return typeof elevated === "number" ? Math.max(roleLevel, elevated) : roleLevel
}

function refuseEventBelowFloor(kind: string, roleLevel: number | null, sourceTextExempt = false, payload?: unknown): void {
  const authority = authorityForKind(kind, roleLevel)
  if (authority == null) return
  const floorKind = floorKindFor(kind, payload)
  if (!canPerform(floorKind, authority)) {
    throw new InsufficientRoleError(kind, authority, requiredRoleFor(floorKind) ?? 0)
  }
  // An extension data file is not the source text translators work from.
  // The server exempts that commit; the client must not refuse it first.
  if (sourceTextExempt) return
  if (SOURCE_TEXT_EDIT_KINDS.has(kind)) {
    const configured = getCqrsOutboxBridge()?.sourceTextFloor
    const floor = typeof configured === "number" ? configured : DEFAULT_SOURCE_TEXT_FLOOR
    if (authority < floor) throw new InsufficientRoleError(kind, authority, floor)
    return
  }
  if (kind !== "file.create") return
  const importMinRole = getCqrsOutboxBridge()?.importMinRole
  if (importMinRole == null) return
  if (!canImportSourceFiles(roleLevel!, importMinRole)) {
    throw new InsufficientRoleError(kind, roleLevel!, importDenialFloor(importMinRole))
  }
}

export async function enqueueEvent<K extends OutboxEventKind>(
  rawInput: BuildEventInput<K>,
  opts?: { sourceTextExempt?: boolean },
): Promise<{ event: OutboxRawEvent<K>; eventId: string }> {
  const roleLevel = getCqrsOutboxBridge()?.roleLevel ?? null
  refuseEventBelowFloor(rawInput.kind, roleLevel, opts?.sourceTextExempt === true, rawInput.payload)
  const input = withResolvedTargetLane(rawInput)
  const event = buildRawEvent(input)
  // The legacy outbox accepts CqrsRawEvent; our OutboxRawEvent is a superset
  // (added parentId, prefixed kinds). The IDB serialization keeps unknown
  // fields, so write through with a structural cast.
  await enqueueOutboxEvent(
    event as unknown as Parameters<typeof enqueueOutboxEvent>[0],
  )
  return { event, eventId: event.id }
}

/** Build + bulk-enqueue many typed events in one outbox transaction.
 *  Mirrors enqueueEvent's role gate per input, then writes the whole batch at
 *  once via enqueueOutboxEvents (one notify → one overlay rebuild). */
export async function enqueueEvents<K extends OutboxEventKind>(
  inputs: BuildEventInput<K>[],
  options?: EnqueueBatchOptions,
): Promise<{ event: OutboxRawEvent<K>; eventId: string }[]> {
  if (inputs.length === 0) return []
  const roleLevel = getCqrsOutboxBridge()?.roleLevel ?? null
  const events = inputs.map((input) => {
    refuseEventBelowFloor(input.kind, roleLevel, false, input.payload)
    // AQU-1902: resolved before anything is written, so one unresolvable
    // event refuses the whole batch rather than half-queuing it.
    return buildRawEvent(withResolvedTargetLane(input))
  })
  await enqueueOutboxEvents(
    events as unknown as Parameters<typeof enqueueOutboxEvents>[0],
    options,
  )
  return events.map((event) => ({ event, eventId: event.id }))
}

// ── Convenience builders for common writer flows ──────────────────────────

export interface CellCommitInput {
  /**
   * AQU-1578: caller-minted event id (UUIDv7). The editor mints it so it can
   * record the commit as the cell's pending head BEFORE the asynchronous
   * outbox write — a second commit inside that window must chain on it.
   * Omit to have the envelope builder mint one.
   */
  id?: string
  projectId: string
  fileId: string
  cellId: string
  /** Current chain-head event_id for this cell row (from `cells.event_id`). */
  parentId: string | null
  /** AD-9 staleness pin: source row's `event_id`. Null for target-owned cells. */
  sourceEventId?: string | null
  /** AQU-2459 Phase B: 122-bit source content hash observed at commit time. */
  sourceContentHash?: string | null
  /**
   * AQU-538 / AQU-1902: the target lane this commit addresses — REQUIRED. `''`
   * names only a legacy project's default lane row (or a project with no target
   * lane at all, where the server mints the bridge); on a project whose lanes
   * all carry a real tag it addresses nothing. The emit layer resolves the
   * lane row and stamps `laneId` (see `withResolvedTargetLane`).
   */
  targetLang: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  value: string
  valueHtml?: string
  author: string
  clientTs?: number
  /** When true, tags the payload with `ai_suggestion: true` to record
   *  `cell.commit.llm-accept` provenance. Normal (human-typed) commits
   *  omit this field entirely — the generic commit path is unaffected. */
  aiSuggestion?: boolean
  /** Required context for research-aligned machine-draft telemetry. */
  aiDraft?: import("./outbox-types").AiDraftProvenance
  /**
   * AQU-177: audit metadata for replace-all operations. Records the find and
   * replace strings so the per-cell history drawer can show the replace context.
   */
  searchQuery?: string
  replaceString?: string
  /**
   * AQU-1391: the cell whose validation propagated this text to a repeated
   * source segment. Provenance only — it makes the history drawer able to say
   * "copied from a repetition" rather than showing an authorless edit, and it
   * lets the toast's Undo be told apart from the propagation it reverses (the
   * undo commits carry no such tag).
   */
  propagatedFromCellId?: string
  /**
   * COMEANDSEE slice 2 (board 80 I): a Dub pull's provenance — the Subtitles
   * file and the exact text pulled (`pulled_from` on the wire; see outbox-types).
   */
  pulledFrom?: { fileId: string; text: string }
  /** Aquilla Tools: the tool that made this write (provenance, see outbox-types). */
  toolOrigin?: OutboxPayloadFor<"target.cell.commit">["tool_origin"]
  /** Aquilla Tools: this commit compensates a tool's write ("revert since T"). */
  revertOfTool?: OutboxPayloadFor<"target.cell.commit">["revert_of_tool"]
}

function noteTargetCellCommit(input: CellCommitInput): void {
  // AQU-267: once-per-session first-commit funnel event.
  if (!_firstCommitFired) {
    _firstCommitFired = true
    posthog.scope(undefined, input.author).capture(FIRST_CELL_COMMIT, {
      project_id: input.projectId,
      file_id: input.fileId,
      ai_suggestion: input.aiSuggestion ?? false,
    })
  }
  // Model A/B: the AI auto-commit carries the draft's actual per-cell text —
  // attach it to the pending assignment so later gestures can measure edit
  // distance against it. A human commit on such a cell is the "edited"
  // outcome. No-op for cells without a pending assignment.
  if (input.aiSuggestion) {
    noteAbDraftText(input.fileId, input.cellId, input.value)
  } else {
    reportAbOutcome(input.fileId, input.cellId, "edited", input.value)
  }
}

function targetCellCommitEventInput(
  input: CellCommitInput,
): BuildEventInput<"target.cell.commit"> {
  return {
    ...(input.id ? { id: input.id } : {}),
    kind: "target.cell.commit",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: input.parentId ?? null,
    author: input.author,
    payload: {
      value: input.value,
      ...(input.valueHtml !== undefined ? { valueHtml: input.valueHtml } : {}),
      ...(input.sourceEventId !== undefined
        ? { sourceEventId: input.sourceEventId }
        : {}),
      ...(input.sourceContentHash !== undefined
        ? { sourceContentHash: input.sourceContentHash }
        : {}),
      ...targetLaneFields(input),
      ...(input.aiSuggestion ? { ai_suggestion: true } : {}),
      ...(input.aiSuggestion && input.aiDraft ? { ai_draft: input.aiDraft } : {}),
      ...(input.searchQuery !== undefined ? { search_query: input.searchQuery } : {}),
      ...(input.replaceString !== undefined ? { replace_string: input.replaceString } : {}),
      ...(input.propagatedFromCellId !== undefined
        ? { propagated_from_cell_id: input.propagatedFromCellId }
        : {}),
      ...(input.pulledFrom ? { pulled_from: { fileId: input.pulledFrom.fileId, text: input.pulledFrom.text } } : {}),
      ...(input.toolOrigin ? { tool_origin: input.toolOrigin } : {}),
      ...(input.revertOfTool ? { revert_of_tool: input.revertOfTool } : {}),
    },
    clientTs: input.clientTs,
  }
}

/**
 * Emit a `target.cell.commit` event — translator-side commit on blur, idle,
 * or lock release. The caller supplies the current chain head; the returned
 * eventId becomes the next parent for follow-up commits.
 */
export async function emitTargetCellCommit(
  input: CellCommitInput,
): Promise<string> {
  noteTargetCellCommit(input)
  // A first-time commit on a cell that has never been written before is a
  // genesis target write — but in our model, the cell came from the source
  // side first, so even the first target.cell.commit has a chain head (the
  // source.cell.create or the most recent source.cell.commit). If parentId
  // is null here, it means the local read-model row has never been written
  // to; we fall back to genesis semantics rather than failing — the server
  // will reject with a 409 if it disagrees, and the outbox will dead-letter.
  //
  // Once we wire useCells against `cells.event_id` (2c-β), parentId is
  // always concrete here.
  const { eventId } = await enqueueEvent(targetCellCommitEventInput(input))
  return eventId
}

/**
 * Enqueue a model response's cell commits atomically. Each cell retains its
 * own event id and chain parent, while IndexedDB performs one transaction and
 * the outbox overlay receives one notification for the complete burst.
 */
export async function emitTargetCellCommits(
  inputs: CellCommitInput[],
): Promise<string[]> {
  for (const input of inputs) noteTargetCellCommit(input)
  const events = await enqueueEvents(inputs.map(targetCellCommitEventInput))
  return events.map(({ eventId }) => eventId)
}

export interface IdmlTargetMarkupInput {
  projectId: string
  fileId: string
  cellId: string
  /** The translation's words inside the source's protected style runs. */
  targetHtml: string
  author: string
  clientTs?: number
}

/** `source.cell.metadata.patch` is projected only at envelope version 2. */
const METADATA_PATCH_SCHEMA_VERSION = 2

/**
 * Replace the HTML of translations on the project's DEFAULT lane without
 * committing them: the words, the history, the chain head and every validation
 * stay as they were. For one job — an IDML translation typed as plain text
 * whose words are being placed, unchanged, into the paragraph's style runs
 * (`alignReimportedIdmlFile`, `keepValidated`). A `target.cell.commit` would
 * save the same HTML and reset the line to unvalidated, which is right when
 * the words changed and a pure loss when they did not.
 *
 * Project lead and above (the role gate throws below that), and the default
 * lane only: the projection addresses the lane whose tag is `''`.
 */
export async function emitIdmlTargetMarkup(inputs: IdmlTargetMarkupInput[]): Promise<string[]> {
  const events = await enqueueEvents(inputs.map((input) => ({
    kind: "source.cell.metadata.patch" as const,
    schemaVersion: METADATA_PATCH_SCHEMA_VERSION,
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: { version: 1 as const, metadata: {}, targetHtml: input.targetHtml },
    ...(input.clientTs !== undefined ? { clientTs: input.clientTs } : {}),
  })))
  return events.map(({ eventId }) => eventId)
}

export interface PinnedIdmlTargetMarkupInput extends IdmlTargetMarkupInput {
  /** The translation the markup was built from. The server drops the write
   *  when a newer edit is the target's head by the time it arrives. */
  editEventId: string
  /** The lane the translation is in. `''` is omitted from the wire. */
  targetLang: string
  laneId?: string
}

/**
 * `emitIdmlTargetMarkup` for any lane, pinned to the edit it was built from.
 * For markup nobody asked for — a repair written because a file was opened —
 * where a commit would put the reader's name on another person's translation
 * and on its validation. Project lead and above, like the unpinned form.
 */
export async function emitPinnedIdmlTargetMarkup(
  inputs: PinnedIdmlTargetMarkupInput[],
): Promise<string[]> {
  const events = await enqueueEvents(inputs.map((input) => ({
    kind: "source.cell.metadata.patch" as const,
    schemaVersion: METADATA_PATCH_SCHEMA_VERSION,
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      version: 1 as const,
      metadata: {},
      targetMarkup: { html: input.targetHtml, editEventId: input.editEventId },
      ...targetLaneFields(input),
    },
    ...(input.clientTs !== undefined ? { clientTs: input.clientTs } : {}),
  })))
  return events.map(({ eventId }) => eventId)
}

export interface CellValidateInput {
  projectId: string
  fileId: string
  cellId: string
  /** The target.cell.commit (or target.cell.create) event being validated. */
  editEventId: string
  /**
   * AQU-538 / AQU-1902: the target LANE being validated — REQUIRED, same
   * contract as `CellCommitInput.targetLang`. `''` is omitted from the wire.
   */
  targetLang: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  /**
   * AQU-1572: who performed the gesture — telemetry only, never written to the
   * wire payload. Defaults to a person in the UI.
   */
  source?: TelemetrySource
  /**
   * AQU-1572: this validation was added BY the app, not asked for: the vote
   * your own edit casts for itself (`shouldAutoValidateHumanEdit`). Telemetry
   * only, never on the wire. Reported as `auto: true` so a dashboard can
   * count deliberate reviews apart from it; everything else reports `false`.
   */
  auto?: boolean
  /** AQU-1572: where in the app it was done ("cell", "selection", "batch"…). Telemetry only, never on the wire. */
  surface?: TelemetrySurface
  author: string
  clientTs?: number
  /** Aquilla Tools: the tool that made this validation (provenance). */
  toolOrigin?: OutboxPayloadFor<"cell.validate">["tool_origin"]
}

/**
 * Emit a `cell.validate` event. Validation events don't compete for the
 * chain head — the server's projection treats them as additive (write to
 * `cell_validators`), so parentId is omitted.
 */
export async function emitCellValidate(input: CellValidateInput): Promise<string> {
  const analytics = noteCellValidate(input)
  const { eventId } = await enqueueEvent(cellValidateEventInput(input))
  reportCellValidation(input, analytics)
  return eventId
}

/** The milestones a validate gesture reports before its write. */
function noteCellValidate(input: CellValidateInput): ReturnType<typeof posthog.scope> {
  const analytics = posthog.scope(undefined, input.author)
  // AQU-267: once-per-session first-validate funnel event.
  if (!_firstValidateFired) {
    _firstValidateFired = true
    analytics.capture(FIRST_CELL_VALIDATE, {
      project_id: input.projectId,
      file_id: input.fileId,
    })
  }
  // Model A/B: validating a cell whose content is an unreported AI draft is
  // the "accepted" gesture. No-op when the cell has no pending assignment.
  reportAbOutcome(input.fileId, input.cellId, "accepted")
  return analytics
}

function cellValidateEventInput(input: CellValidateInput): BuildEventInput<"cell.validate"> {
  return {
    kind: "cell.validate",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      editEventId: input.editEventId,
      // AQU-538: '' (default lane) is omitted from the wire.
      ...targetLaneFields(input),
      ...(input.toolOrigin ? { tool_origin: input.toolOrigin } : {}),
    },
    clientTs: input.clientTs,
  }
}

/** The per-gesture validation event, sent once the write is queued. */
function reportCellValidation(input: CellValidateInput, analytics: ReturnType<typeof posthog.scope>): void {
  // AQU-1572: the per-gesture event, which the milestone above cannot stand in
  // for — that one fires once per session, so it can say somebody validated
  // and never how much. Counted after the enqueue, so a write that threw is
  // not reported as a validation that happened.
  captureCellValidation(true, {
    medium: "text",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    lane: input.targetLang,
    source: input.source,
    auto: input.auto,
    surface: input.surface,
  }, analytics)
}

/** What became of the validation `emitTargetCellCommitAndValidate` asked for. */
export type SelfValidationResult =
  | { ok: true; eventId: string }
  | { ok: false; error: unknown }

/**
 * AQU-2655: an edit and the validation it casts for itself, queued in ONE
 * outbox write — one IndexedDB transaction, one reload-recovery journal entry
 * and one change notification. Subscribers never see the half-way state (edit
 * pending, approvals cleared), and a crash cannot keep the edit and lose its
 * validation.
 *
 * Same contract as `emitTargetCellCommit` followed by `emitCellValidate` on
 * the returned id: the commit's failure throws and queues nothing. A
 * validation the client refuses before writing (role floor, unresolvable
 * lane) does not cost the edit — the commit is queued alone and the refusal
 * comes back as `validation`, as a rejected `emitCellValidate` did.
 */
export async function emitTargetCellCommitAndValidate(
  commit: CellCommitInput,
  validate: Omit<CellValidateInput, "editEventId">,
): Promise<{ eventId: string; validation: SelfValidationResult }> {
  noteTargetCellCommit(commit)
  const roleLevel = getCqrsOutboxBridge()?.roleLevel ?? null
  refuseEventBelowFloor("target.cell.commit", roleLevel)
  const commitEvent = buildRawEvent(withResolvedTargetLane(targetCellCommitEventInput(commit)))
  const validateInput: CellValidateInput = { ...validate, editEventId: commitEvent.id }
  let validateEvent: OutboxRawEvent<"cell.validate"> | null = null
  let validation: SelfValidationResult
  try {
    refuseEventBelowFloor("cell.validate", roleLevel)
    validateEvent = buildRawEvent(withResolvedTargetLane(cellValidateEventInput(validateInput)))
    validation = { ok: true, eventId: validateEvent.id }
  } catch (error) {
    validation = { ok: false, error }
  }
  if (validateEvent) {
    await enqueueOutboxEvents([commitEvent, validateEvent] as unknown as Parameters<typeof enqueueOutboxEvents>[0])
  } else {
    await enqueueOutboxEvent(commitEvent as unknown as Parameters<typeof enqueueOutboxEvent>[0])
  }
  // Reported once the edit is queued, as the two-call sequence did: a commit
  // that threw never reached its validation.
  const analytics = noteCellValidate(validateInput)
  if (validateEvent) reportCellValidation(validateInput, analytics)
  return { eventId: commitEvent.id, validation }
}

/** Mirror of `emitCellValidate` for the un-validate gesture. */
export async function emitCellUnvalidate(input: CellValidateInput): Promise<string> {
  const analytics = posthog.scope(undefined, input.author)
  const { eventId } = await enqueueEvent({
    kind: "cell.unvalidate",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      editEventId: input.editEventId,
      // AQU-538: '' (default lane) is omitted from the wire.
      ...targetLaneFields(input),
      ...(input.toolOrigin ? { tool_origin: input.toolOrigin } : {}),
    },
    clientTs: input.clientTs,
  })
  captureCellValidation(false, { // AQU-1572
    medium: "text",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    lane: input.targetLang,
    source: input.source,
    auto: input.auto,
    surface: input.surface,
  }, analytics)
  return eventId
}

// ── Cell waiver helpers ───────────────────────────────────────────────────
// Non-chain-mutating (parentId omitted), like validation. A waiver dismisses
// one QA rule finding on a cell; the projection keys on
// (cell, ruleId, matchHash).

export interface CellWaiveInput {
  projectId: string
  fileId: string
  cellId: string
  /** Stable id of the QA rule whose infraction is being dismissed. */
  ruleId: string
  /**
   * AQU-1740: hash of the matched text, narrowing the waiver to ONE finding of
   * this rule on this cell (`spanMatchHash`, src/lib/rules/match-hash.ts).
   * Omit to waive the rule across the whole cell.
   */
  matchHash?: string
  /** Optional human-entered justification. */
  reason?: string
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/** Emit a `cell.waive` event — dismiss a QA rule infraction on a cell. */
export async function emitCellWaive(input: CellWaiveInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.waive",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      ruleId: input.ruleId,
      ...(input.matchHash ? { matchHash: input.matchHash } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface CellUnwaiveInput {
  projectId: string
  fileId: string
  cellId: string
  ruleId: string
  /** AQU-1740: the waived finding's hash. Must name the waiver being lifted —
   *  omitting it lifts the rule-wide waiver, not the per-finding ones. */
  matchHash?: string
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/** Mirror of `emitCellWaive` for the un-waive gesture. */
export async function emitCellUnwaive(input: CellUnwaiveInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.unwaive",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      ruleId: input.ruleId,
      ...(input.matchHash ? { matchHash: input.matchHash } : {}),
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

// ── Cell audio helpers ────────────────────────────────────────────────────
// Non-chain-mutating (parentId omitted), like validation. Bytes are uploaded
// to R2 first (uploadCellAudio / the voice-convert worker), then the attach
// event records the metadata + selects the clip in its slot.

export interface CellAudioAttachInput {
  projectId: string
  fileId: string
  cellId: string
  audioId: string
  url: string
  /** Open string (AQU-646): a track id addresses an extra target track. */
  slot: string
  mimeType?: string
  voiceId?: string
  /** AQU-2698: the model that made this take's audio (an ElevenLabs model id).
   *  Sent when the take is made; a re-attach leaves it out and the stored one stays. */
  voiceModel?: string
  referenceAudioId?: string
  durationMs?: number
  /** AQU-646 round 8: the take's PERMANENT display name ("Take 3"). Omitted
   *  on re-attaches (trim persists) — the projection keeps the existing one. */
  label?: string
  /** Non-destructive playback trim window into the clip, in ms. */
  trimStartMs?: number
  trimEndMs?: number
  timings?: { word: string; t0: number; t1: number; start: number; end: number; clip?: string }[]
  /**
   * AQU-646: ASR transcript of this clip's trim window. Only pass for
   * `medium:"media"` source segments — the server writes it to the SOURCE
   * cell's `transcription` (translatable source text). Never pass for
   * recorded takes on target cells.
   */
  transcription?: string
  /**
   * AQU-2426 (review, Nov 9): this re-attach only carries a line's words to a
   * clip already on it. The server then chooses nothing: every language's
   * chosen take on the line stays chosen. Sent without `role` (the clip keeps
   * the one it has), so a server that does not know the flag yet claims the
   * slot in one lane at most, not all of them.
   */
  wordsOnly?: boolean
  /** Re-check S2: don't tell auto-even about this take (bulk upload: its
   *  finish offers "Even out the track to match" instead). */
  skipAutoEven?: boolean
  /** AQU-1462: lane the member is working in. Omitted for a shared clip. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  /** AQU-1767: born a PIECE of this take (the group's root). Fill-only on the
   *  server — a re-attach can never move a take into or out of a group. */
  pieceOf?: string
  /** Two-step transcription: what ASR heard (before learned corrections).
   *  Only the transcription path sends it; the server keeps it through corrections. */
  asr?: { text: string; model: string }
  /** Provenance of an AI cleanup. New timings without it clear the server's mark. */
  /** AQU-2733: these timings are a person's own words (a transcript save). */
  byPerson?: boolean
  transcriptAi?: { model: string; at: number; changes: number }
  /** AQU-2327: a Station version's changes and lines, for its History row. */
  versionChanges?: VersionChanges
  /**
   * AQU-1572: which gesture produced this clip — telemetry only, never on the
   * wire. ONLY the originating gesture passes one (an upload or LinkMedia
   * attach, a synthesis, a recorder save). The derived re-attaches — denoise,
   * the transcription's timings write-back, diarization, the recorder's heal
   * path — deliberately leave it undefined and emit nothing, because they all
   * re-attach a clip that was already counted once.
   */
  audioOrigin?: AudioOrigin
  /** AQU-1572: synthesis backend, for `audioOrigin: "generate"`. Telemetry only. */
  ttsProvider?: string
  /** AQU-1572: who performed the gesture. Telemetry only, never on the wire. */
  source?: TelemetrySource
  /** AQU-1572: where in the app it was done ("cell", "selection", "batch"…). Telemetry only, never on the wire. */
  surface?: TelemetrySurface
  /**
   * AQU-1565 follow-up: `"source"` marks the shared programme audio (an
   * uploaded or linked recording cut into media rows), so it is never read as
   * somebody's dub: no mic on every row, no "recorded 100%". Omitted for a
   * take, which the server stores as a dub. Project Lead and above only.
   */
  role?: "dub" | "source"
  author: string
  clientTs?: number
}

/** Emit a `cell.audio.attach` — records a clip and selects it in its slot. */
/**
 * AQU-1572: the length that will PLAY, for telemetry. A recorder take is
 * attached with its trim window (the pre-roll and tail it keeps but does not
 * play), and the file's own length would overstate every take by that much.
 * Nothing known, nothing sent.
 */
function playedDuration(input: CellAudioAttachInput): { durationMs?: number } {
  const start = input.trimStartMs ?? 0
  const end = input.trimEndMs ?? input.durationMs
  if (end === undefined || !Number.isFinite(end) || end - start <= 0) return {}
  return { durationMs: end - start }
}

/**
 * AQU-2837: the event `emitCellAudioAttach` writes, for a caller that queues
 * several in one batch (`enqueueEvents`, all or nothing). Refuses a source
 * clip below Project Lead, as the emitter does. The caller then runs
 * `afterCellAudioAttach` for each, once the batch is queued.
 */
export function cellAudioAttachEvent(input: CellAudioAttachInput): BuildEventInput<"cell.audio.attach"> {
  // AQU-1565 follow-up: the server refuses `role: "source"` below Project Lead
  // (authorize.ts). Refuse it here too, before the outbox, so a certain 403
  // never sits in the durable queue.
  const roleLevel = getCqrsOutboxBridge()?.roleLevel ?? null
  if (input.role === "source" && !canAttachSourceAudio(roleLevel)) {
    throw new InsufficientRoleError("cell.audio.attach", roleLevel ?? 0, SOURCE_AUDIO_ATTACH_FLOOR)
  }
  return {
    kind: "cell.audio.attach",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      audioId: input.audioId,
      url: input.url,
      slot: input.slot,
      ...(input.mimeType !== undefined ? { mimeType: input.mimeType } : {}),
      ...(input.voiceId !== undefined ? { voiceId: input.voiceId } : {}),
      ...(input.voiceModel ? { voiceModel: input.voiceModel } : {}),
      ...(input.referenceAudioId !== undefined ? { referenceAudioId: input.referenceAudioId } : {}),
      ...(input.durationMs !== undefined ? { durationMs: intMs(input.durationMs) } : {}),
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.trimStartMs !== undefined ? { trimStartMs: intMs(input.trimStartMs) } : {}),
      ...(input.trimEndMs !== undefined ? { trimEndMs: intMs(input.trimEndMs) } : {}),
      ...(input.timings !== undefined ? { timings: input.timings } : {}),
      ...(input.transcription !== undefined ? { transcription: input.transcription } : {}),
      ...(input.wordsOnly ? { wordsOnly: true } : {}),
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.pieceOf !== undefined ? { pieceOf: input.pieceOf } : {}),
      ...(input.asr !== undefined ? { asr: input.asr } : {}),
      ...(input.transcriptAi !== undefined ? { transcriptAi: input.transcriptAi } : {}),
      ...(input.byPerson ? { byPerson: true } : {}),
      ...(input.versionChanges !== undefined ? { versionChanges: input.versionChanges } : {}),
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  }
}

export async function emitCellAudioAttach(input: CellAudioAttachInput): Promise<string> {
  const analytics = posthog.scope(undefined, input.author)
  const { eventId } = await enqueueEvent(cellAudioAttachEvent(input))
  afterCellAudioAttach(input, analytics)
  return eventId
}

/** What an attach does once it is queued: its telemetry, and auto-even's note. */
export function afterCellAudioAttach(input: CellAudioAttachInput, analytics = posthog.scope(undefined, input.author)): void {
  // AQU-1572: only the ORIGINATING gesture reports; a derived re-attach passes
  // no origin and so cannot double-count a clip. After the enqueue, because a
  // throw here aborts the attach (attach-file deletes the orphaned R2 object).
  if (input.audioOrigin) {
    captureAudioAction({
      origin: input.audioOrigin,
      projectId: input.projectId,
      fileId: input.fileId,
      cellId: input.cellId,
      slot: input.slot,
      lane: input.targetLang,
      source: input.source,
      surface: input.surface,
      ...(input.voiceId !== undefined ? { voiceId: input.voiceId } : {}),
      ...(input.ttsProvider !== undefined ? { provider: input.ttsProvider } : {}),
      ...playedDuration(input),
    }, analytics)
  }
  // Review M1: this tab made or attached the take (a recording, an upload,
  // a Station version, Remove noise…); auto-even may even it. Re-check M1a:
  // not a words-only attach (transcribe, Transcribe all, a transcript save
  // or clear), which changes no audio; nor an attach that asks to stay quiet
  // (bulk upload, whose finish says how to even the track instead).
  if (!input.wordsOnly && !input.skipAutoEven) noteLocalTakeChange([{ cellId: input.cellId, audioId: input.audioId }], "new")
}

export interface CellAudioRenameInput {
  projectId: string
  fileId: string
  cellId: string
  audioId: string
  /** The take's new permanent name; null clears back to unnamed. */
  label: string | null
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/** Emit a `cell.audio.rename` — label only; never touches selection/trims. */
export async function emitCellAudioRename(input: CellAudioRenameInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.audio.rename",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: { audioId: input.audioId, label: input.label, ...targetLaneFields(input) },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface CellAudioTrimInput {
  projectId: string
  fileId: string
  cellId: string
  audioId: string
  /** The COMPLETE window. null on either end = back to the clip's own edge. */
  trimStartMs: number | null
  trimEndMs: number | null
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/**
 * Emit a `cell.audio.trim` — the playback window ONLY; never selection, slot,
 * url, duration or timings.
 *
 * This is deliberately not a re-attach. Trims used to ride `cell.audio.attach`,
 * where "clear this window" and "I'm not here about the window" were both
 * spelled as an absent field — so the transcription's word-timings re-attach,
 * landing ~800ms after a take was saved, wiped the window that take had just
 * been given and left it playing a few hundred ms early. Stating both ends,
 * always, is what makes a clear expressible without making silence dangerous.
 */
export async function emitCellAudioTrim(input: CellAudioTrimInput): Promise<string> {
  const { eventId } = await enqueueEvent(cellAudioTrimEvent(input))
  afterCellAudioTrim(input)
  return eventId
}

/** AQU-2837: the event `emitCellAudioTrim` writes, for a batch. */
export function cellAudioTrimEvent(input: CellAudioTrimInput): BuildEventInput<"cell.audio.trim"> {
  return {
    kind: "cell.audio.trim",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      audioId: input.audioId,
      trimStartMs: input.trimStartMs,
      trimEndMs: input.trimEndMs,
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  }
}

/** Once a trim is queued: auto-even may measure the take again (review M1). */
export function afterCellAudioTrim(input: Pick<CellAudioTrimInput, "cellId" | "audioId">): void {
  noteLocalTakeChange([{ cellId: input.cellId, audioId: input.audioId }], "changed")
}

export interface CellAudioGainInput {
  projectId: string
  fileId: string
  cellId: string
  audioId: string
  /** Volume in dB; null = as recorded. */
  gainDb: number | null
  /** Fade lengths in ms; null = none. */
  fadeInMs: number | null
  fadeOutMs: number | null
  /** AQU-2668: the volume line; null/[] clears it, undefined keeps it (sent
   *  absent). With points, pass their average as `gainDb` (older copies). */
  gainPoints?: GainPoint[] | null
  /** AQU-1462: lane the member was working in. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/**
 * Emit a `cell.audio.gain` (AQU-2327) — the clip's volume and fades ONLY,
 * all three stated (null clears). Never selection, trims or the recording.
 */
export async function emitCellAudioGain(input: CellAudioGainInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.audio.gain",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      audioId: input.audioId,
      gainDb: input.gainDb,
      fadeInMs: input.fadeInMs,
      fadeOutMs: input.fadeOutMs,
      ...(input.gainPoints !== undefined ? { gainPoints: input.gainPoints && input.gainPoints.length > 0 ? input.gainPoints : null } : {}),
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface CellAudioPlaceInput {
  projectId: string
  fileId: string
  cellId: string
  audioId: string
  /** Offset in ms from the LINE's own start. Negative is legal (a take that
   *  leads its line), `0` is a real placement, and `null` clears it back to the
   *  line's start. Its place FOLLOWING THE SOURCE. */
  targetOffsetMs: number | null
  /**
   * AQU-2267: its place FOLLOWING THE RECORDINGS, measured the same way from
   * its line's start in that layout. Required, so every writer states it: a
   * move adds the same distance to both places. `null` = no place of its own
   * there, and that timing reads `targetOffsetMs`.
   */
  recordingsOffsetMs: number | null
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/**
 * Emit a `cell.audio.place` — where ONE take sits against the line it performs,
 * and nothing else. (AQU-646 stage 3)
 *
 * The sibling of `emitCellAudioTrim` above, and it exists for the same reason
 * that one does: a placement had to become expressible on the TAKE rather than
 * on the cell. It used to ride `cell.lane.retime`, which writes the anchor into
 * the CELL's metadata — exact while a line could hold one dub, and wrong the
 * moment extra target tracks let two takes share a line, because dragging one
 * chip would move the other.
 *
 * ITS OWN KIND, never a field on attach: absence has to keep meaning exactly
 * one thing ("never placed by hand"), and on an attach it would also mean "this
 * attach had no opinion" — the ambiguity that cost every take its trim window
 * once already.
 */
export async function emitCellAudioPlace(input: CellAudioPlaceInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.audio.place",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      audioId: input.audioId,
      targetOffsetMs: input.targetOffsetMs,
      recordingsOffsetMs: input.recordingsOffsetMs,
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface CellAudioCutInput {
  projectId: string
  fileId: string
  cellId: string
  /** The piece being cut. */
  audioId: string
  /** Where, in the clip's OWN audio (ms) — the trim window's domain. */
  atMs: number
  /** The second piece's id, minted by the caller so the step can be undone. */
  newAudioId: string
  newLabel?: string
  firstLabel?: string
  /** AQU-2668: the piece's volume line split at the cut (`splitLineAt`). */
  firstGainPoints?: GainPoint[] | null
  secondGainPoints?: GainPoint[] | null
  /** Review N2: the line the halves were split from (sent with them). */
  splitFromGainPoints?: readonly GainPoint[] | null
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/**
 * Emit a `cell.audio.cut` — one dub piece becomes two over the same bytes.
 * (AQU-1767 phase 1)
 *
 * Not a pair of trims plus an attach: the server makes the new row from the
 * stored one in a single projection, so it can never disagree with itself
 * about the url, slot, lane, role or placement the two pieces share, and a
 * cut it refuses changes nothing at all.
 */
export async function emitCellAudioCut(input: CellAudioCutInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.audio.cut",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      audioId: input.audioId,
      atMs: Math.round(input.atMs),
      newAudioId: input.newAudioId,
      ...(input.newLabel ? { newLabel: input.newLabel } : {}),
      ...(input.firstLabel ? { firstLabel: input.firstLabel } : {}),
      ...(input.firstGainPoints ? { firstGainPoints: input.firstGainPoints } : {}),
      ...(input.secondGainPoints ? { secondGainPoints: input.secondGainPoints } : {}),
      ...(input.splitFromGainPoints ? { splitFromGainPoints: input.splitFromGainPoints } : {}),
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  // Review M1: this tab cut the take; auto-even may even its pieces.
  noteLocalTakeChange([{ cellId: input.cellId, audioId: input.audioId }, { cellId: input.cellId, audioId: input.newAudioId }], "changed")
  return eventId
}

export interface CellLinkSetInput {
  projectId: string
  /** The SUBTITLE side — rides the envelope, so per-file auth works. */
  fileId: string
  cellId: string
  /** The AUDIO CUE side, in the hidden `role: "audio-cues"` sibling file. */
  toFileId: string
  toCellId: string
  linked: boolean
  origin: "auto" | "manual"
  /** The linker's score; null for a hand edit. Diagnostic only. */
  confidence?: number | null
  author: string
  clientTs?: number
}

/**
 * Emit a `cell.link.set` — one edge between a subtitle cell and an audio cue.
 *
 * `linked` is ALWAYS stated. An unlink is `linked: false`, never an omitted
 * field: the server keys the row on the two endpoints and plain-assigns the
 * flag, so a missing value could only ever mean "leave it alone", which is
 * exactly the ambiguity that cost every take its trim window in stage 4.5.
 *
 * The import-time linker emits several hundred of these in one pass. They are
 * ordinary outbox events — no bulk path — because that is what makes a later
 * hand correction, an undo, and cross-device sync all work the same way.
 */
export async function emitCellLinkSet(input: CellLinkSetInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.link.set",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      kind: "text-audio",
      toFileId: input.toFileId,
      toCellId: input.toCellId,
      linked: input.linked,
      origin: input.origin,
      confidence: input.confidence ?? null,
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface CellAudioEvenInput {
  projectId: string
  fileId: string
  cellId: string
  audioId: string
  /** The loudness (LUFS) to even the take out to; null = clear. */
  evenTargetLufs: number | null
  /** AQU-1462: lane the member was working in. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/**
 * Emit a `cell.audio.even` (AQU-2664) — the loudness a take is evened out to,
 * ONLY: never its volume, fades or the recording (they are a later stage).
 */
export async function emitCellAudioEven(input: CellAudioEvenInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.audio.even",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: { audioId: input.audioId, evenTargetLufs: input.evenTargetLufs, ...targetLaneFields(input) },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface CellAudioMeasureInput {
  projectId: string
  fileId: string
  cellId: string
  audioId: string
  /** The clip's decoded length. The server fills only a NULL duration.
   *  AQU-2664: left out when not known (null, 0) — never stored as 0. */
  durationMs?: number | null
  /** AQU-2664: the recording's loudness (LUFS) and true peak (dBTP), both or
   *  neither; the server fills them only when NULL. */
  loudness?: { loudnessLufs: number; truePeakDb: number; loudnessFromMs?: number | null; loudnessToMs?: number | null }
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/**
 * Emit a `cell.audio.measure` — duration backfill only; never touches
 * selection/url/slot/trims, so it is safe for non-selected takes (a
 * re-attach would promote them).
 */
export async function emitCellAudioMeasure(input: CellAudioMeasureInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.audio.measure",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      audioId: input.audioId,
      ...(input.durationMs != null && input.durationMs > 0 ? { durationMs: intMs(input.durationMs) } : {}),
      ...(input.loudness
        ? {
            loudnessLufs: input.loudness.loudnessLufs,
            truePeakDb: input.loudness.truePeakDb,
            ...(input.loudness.loudnessFromMs !== undefined ? { loudnessFromMs: input.loudness.loudnessFromMs == null ? null : intMs(input.loudness.loudnessFromMs) } : {}),
            ...(input.loudness.loudnessToMs !== undefined ? { loudnessToMs: input.loudness.loudnessToMs == null ? null : intMs(input.loudness.loudnessToMs) } : {}),
          }
        : {}),
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface CellAudioSelectInput {
  projectId: string
  fileId: string
  cellId: string
  /** null empties the slot — see emitCellAudioDeselect. */
  audioId: string | null
  /** Open string (AQU-646): a track id addresses an extra target track. */
  slot: string
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/** Emit a `cell.audio.select` — switch the active clip within a slot. */
export async function emitCellAudioSelect(input: CellAudioSelectInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.audio.select",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: { audioId: input.audioId, slot: input.slot, ...targetLaneFields(input) },
    clientTs: input.clientTs,
  })
  return eventId
}

/**
 * Leave a slot with NOTHING selected. (2026-09-28)
 *
 * A line plays its recording-slot take whenever there is one, so switching it
 * to its generated voice has to empty that slot. A line with an imported source
 * clip parks the slot on the clip instead; everything else — every text file —
 * has nothing to park it on, and picking the generated take used to change
 * nothing at all (Sam, Mark 1:3).
 */
export function emitCellAudioDeselect(
  input: Omit<CellAudioSelectInput, "audioId">,
): Promise<string> {
  return emitCellAudioSelect({ ...input, audioId: null })
}

export interface CellRetimeInput {
  projectId: string
  fileId: string
  cellId: string
  /** New segment bounds in milliseconds. */
  startMs: number
  endMs: number
  author: string
  clientTs?: number
}

/** Emit a `cell.retime` — move/stretch a timeline cell. Non-chain-mutating;
 *  the projection updates start_ms/end_ms on both the source and target rows. */
export async function emitCellRetime(input: CellRetimeInput): Promise<string> {
  const { eventId } = await enqueueEvent(cellRetimeEvent(input))
  return eventId
}

/** AQU-2837: the event `emitCellRetime` writes, for a batch. */
export function cellRetimeEvent(input: CellRetimeInput): BuildEventInput<"cell.retime"> {
  return {
    kind: "cell.retime",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: { startMs: intMs(input.startMs), endMs: intMs(input.endMs) },
    clientTs: input.clientTs,
  }
}

export interface CellLaneRetimeInput {
  projectId: string
  fileId: string
  cellId: string
  /** Subtitle span, absolute file ms. null clears (back to the source split). */
  subtitleStartMs?: number | null
  subtitleEndMs?: number | null
  /** Target-audio (dub) start RELATIVE to the cell's own start, in ms. May be
   *  negative (a take that leads its line). null clears (section start). */
  targetOffsetMs?: number | null
  /** Legacy absolute dub start. Nothing writes this any more — it exists so
   *  historical events keep projecting. See lane-timing.ts for why the read
   *  fallback is permanent rather than a migration. */
  targetStartMs?: number | null
  /** AQU-2432 (Sam, Nov 9): an unrecorded line's ROOM following the
   *  recordings, in ms, for the language `targetLang` names. null clears it
   *  (back to its natural length). See lib/timeline/line-room. */
  recordingsRoomMs?: number | null
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/** Emit a `cell.lane.retime` — per-lane presentation timing (AQU-646 round 6).
 *  The frozen source split (start_ms/end_ms) is never touched; provided keys
 *  merge into the source-side cell's metadata (null deletes a key). Throws
 *  when called with no timing key at all. */
export async function emitCellLaneRetime(input: CellLaneRetimeInput): Promise<string> {
  if (
    input.subtitleStartMs === undefined &&
    input.subtitleEndMs === undefined &&
    input.targetOffsetMs === undefined &&
    input.targetStartMs === undefined &&
    input.recordingsRoomMs === undefined
  ) {
    throw new Error("emitCellLaneRetime: at least one timing key is required")
  }
  const { eventId } = await enqueueEvent({
    kind: "cell.lane.retime",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      ...(input.subtitleStartMs !== undefined ? { subtitleStartMs: intMs(input.subtitleStartMs) } : {}),
      ...(input.subtitleEndMs !== undefined ? { subtitleEndMs: intMs(input.subtitleEndMs) } : {}),
      ...(input.targetOffsetMs !== undefined ? { targetOffsetMs: intMs(input.targetOffsetMs) } : {}),
      ...(input.targetStartMs !== undefined ? { targetStartMs: intMs(input.targetStartMs) } : {}),
      ...(input.recordingsRoomMs !== undefined ? { recordingsRoomMs: intMs(input.recordingsRoomMs) } : {}),
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileVideoSetInput {
  projectId: string
  fileId: string
  /** Core video URL for the timeline preview; null clears it. */
  coreMediaUrl: string | null
  author: string
  clientTs?: number
}

/** Emit a `file.video.set` — set/clear the file's core video URL (timeline
 *  preview master clock). Stored in files.meta JSON. */
export async function emitFileVideoSet(input: FileVideoSetInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.video.set",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: { coreMediaUrl: input.coreMediaUrl },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileDeliversSetInput {
  projectId: string
  fileId: string
  /** The file's own Delivers; null clears it (the file follows its language). */
  delivers: "text" | "audio" | "text_and_audio" | null
  author: string
  clientTs?: number
}

/** Emit a `file.delivers.set`: a file's own Delivers over its language's
 *  (question 276, Sam, Dec 10). Project lead floor: the server rejects lower roles. */
export async function emitFileDeliversSet(input: FileDeliversSetInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.delivers.set",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: { delivers: input.delivers },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileTimebaseSetInput {
  projectId: string
  fileId: string
  /** The correction the file's line times now carry; null removes it. */
  timebase: { fromFps?: string; toFps?: string; scale: number } | null
  author: string
  clientTs?: number
}

/** Emit a `file.timebase.set`: record (or remove) the timebase correction a
 *  file's line times carry (Sam, Dec 11). Floor of a line retime. */
export async function emitFileTimebaseSet(input: FileTimebaseSetInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.timebase.set",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: { timebase: input.timebase },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileReferencesSetInput {
  projectId: string
  fileId: string
  /** The file's added references, the whole list (ids of other files of the
   *  same project); [] removes them all. */
  references: readonly string[]
  author: string
  clientTs?: number
}

/** Emit a `file.references.set`: the other files this file shows beside its
 *  own lines as read-only rows. Project lead floor. */
export async function emitFileReferencesSet(input: FileReferencesSetInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.references.set",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: { references: [...input.references] },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileTimingSetInput {
  projectId: string
  fileId: string
  /** The file's audio timing mode; null clears back to the project default. */
  timingMode: "dubbing" | "audioFirst" | null
  author: string
  clientTs?: number
}

/** Emit a `file.timing.set` — the file's audio timing mode (Original vs
 *  Free). Stored in files.meta JSON, like the video link it interacts with.
 *  Maintainer floor: the server rejects lower roles. */
export async function emitFileTimingSet(input: FileTimingSetInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.timing.set",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: { timingMode: input.timingMode },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileTrackSetInput {
  projectId: string
  fileId: string
  /** The track this delta is about. Default tracks use their kind as the id
   *  ("source-subtitles" / "source-audio" / "target-subtitles" /
   *  "target-audio"); user-added tracks carry a generated one. An id is
   *  forever once written — it is the meta key. */
  trackId: string
  /**
   * The delta to merge, or null to DELETE the whole entry (drop a user-added
   * track, reset a default back to pure defaults). Within a patch, null on a
   * field clears just that override and an absent field leaves it alone —
   * so a rename by one collaborator and a reorder by another both survive.
   * `kind` has no null form: a track's kind is its identity.
   */
  patch: {
    kind?: TrackKind
    name?: string | null
    order?: number | null
    groupId?: string | null
    /** A palette id from track-colors.ts; null clears back to the default
     *  pair. Never colour values — see PersistedTrackPatch.color. */
    color?: string | null
    /** Which track's cells an added track's chips line up with. Set once, at
     *  creation; the server refuses it on a reserved (derived) track id. */
    sourceTrackId?: string | null
    contentFileId?: string | null
    /** AQU-2252 (Sam, Oct 29): false makes an added track a LAYER — its takes
     *  set no line's length while the file follows its recordings; null clears
     *  it back to the default (every track sets them). The server refuses it
     *  on a reserved (derived) track id. */
    setsLineLengths?: boolean | null
    /** AQU-2664: the track's volume, dB (−150…+6), or "-inf" for silence;
     *  null clears it to 0 dB. */
    volumeDb?: number | "-inf" | null
  } | null
  author: string
  clientTs?: number
}

/** Emit a `file.track.set` — one track's presentation overrides, stored in
 *  files.meta under `trackOverrides`. Maintainer floor: the server rejects
 *  lower roles.
 *
 *  DORMANT in stage 1 — nothing calls this yet. It stays one generic helper
 *  on purpose: stage 3's UI wraps it in intent-named functions (renameTrack,
 *  addTargetTrack, …) so components never assemble raw patches, which is what
 *  keeps the allow-listed payload shape in one place when it grows. */
export async function emitFileTrackSet(input: FileTrackSetInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.track.set",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: { trackId: input.trackId, patch: input.patch },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface CellAudioRemoveInput {
  projectId: string
  fileId: string
  cellId: string
  audioId: string
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/** Emit a `cell.audio.remove` — soft-delete + deselect a clip. */
export async function emitCellAudioRemove(input: CellAudioRemoveInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.audio.remove",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: { audioId: input.audioId, ...targetLaneFields(input) },
    clientTs: input.clientTs,
  })
  return eventId
}

/**
 * AQU-1767: undo a cut — remove the new piece, give the first piece its old
 * end back, and (when the cut renamed it) its old name — as ONE outbox write.
 * Queued one at a time, a tab closed in between kept the removal and lost the
 * trim, leaving the take's tail missing.
 *
 * AQU-2492 (review, Nov 9): as ONE event, `cell.audio.uncut`, so the server
 * can also give the take back the approvals it had before the cut and keep
 * the pieces' approvals for a Redo. Returns its event id.
 */
export async function emitCellAudioUncut(input: {
  projectId: string
  fileId: string
  cellId: string
  /** The piece the cut made. */
  removeAudioId: string
  /** The piece that was cut, and its whole window back. */
  audioId: string
  trimStartMs: number | null
  trimEndMs: number | null
  /** Set when the cut renamed the first piece ("Take 1" → "Take 1 · 1"). */
  rename?: { label: string | null }
  targetLang?: string
  laneId?: string
  author: string
}): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.audio.uncut",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      audioId: input.audioId,
      pieceAudioId: input.removeAudioId,
      trimStartMs: input.trimStartMs,
      trimEndMs: input.trimEndMs,
      ...(input.rename ? { rename: { label: input.rename.label } } : {}),
      ...targetLaneFields(input),
    },
  })
  return eventId
}

// ── Audio validation (AQU-490) ────────────────────────────────────────────
// A vote is on a TAKE, so these carry an audioId where the text pair carries
// an editEventId. Non-chain-mutating like the text pair, for the same reason:
// the projection treats them as additive writes to cell_audio_validators
// rather than as a new head, so parentId is omitted.
//
// These kinds have existed server-side since AQU-508 and no client has ever
// emitted them — which is why every audio-validated number in the product is
// zero, and why the plan board measures audio on "recorded" instead.

export interface CellAudioValidateInput {
  projectId: string
  fileId: string
  cellId: string
  audioId: string
  /** AQU-1462: lane the member is working in. The vote itself stays shared. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  /** AQU-1572: who performed the gesture. Telemetry only, never on the wire. */
  source?: TelemetrySource
  /**
   * AQU-1572: the recorder's own vote for a fresh take
   * (`shouldAutoValidateFreshRecording`), not a listener's review. Reported
   * as `auto: true` in telemetry, and (AQU-2733) sent on the vote itself so
   * the transcript check does not count it as a person's approval.
   */
  auto?: boolean
  /** AQU-1572: where in the app it was done ("cell", "selection", "batch"…). Telemetry only, never on the wire. */
  surface?: TelemetrySurface
  author: string
  clientTs?: number
}

/** Emit a `cell.audio.validate` — one person's vote on one take. */
export async function emitCellAudioValidate(input: CellAudioValidateInput): Promise<string> {
  const analytics = posthog.scope(undefined, input.author)
  const sent = enqueueEvent({
    kind: "cell.audio.validate",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: { audioId: input.audioId, ...targetLaneFields(input), ...(input.auto ? { auto: true } : {}) },
    clientTs: input.clientTs,
  })
  // AQU-2733: on the take at once, offline too — "N words differ" reads it.
  injectOptimisticAudioVote(input.fileId, input.cellId, input.audioId, input.author, input.auto ? "auto" : "mine", sent.then((r) => r.eventId))
  const { eventId } = await sent
  captureCellValidation(true, { // AQU-1572
    medium: "audio",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    lane: input.targetLang,
    source: input.source,
    auto: input.auto,
    surface: input.surface,
  }, analytics)
  return eventId
}

export interface CellAudioUnvalidateInput extends CellAudioValidateInput {
  /**
   * Whose vote to remove. Omit for your own — which is what every caller but
   * the maintainer's "remove this person's validation" does. Naming somebody
   * else is gated on MAINTAINER at the route; sending it as your own username
   * is allowed and means the same as omitting it.
   */
  targetUsername?: string
}

/** Mirror of `emitCellAudioValidate` for withdrawing a vote. */
export async function emitCellAudioUnvalidate(input: CellAudioUnvalidateInput): Promise<string> {
  const analytics = posthog.scope(undefined, input.author)
  const sent = enqueueEvent({
    kind: "cell.audio.unvalidate",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      audioId: input.audioId,
      ...(input.targetUsername ? { targetUsername: input.targetUsername } : {}),
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  injectOptimisticAudioVote(input.fileId, input.cellId, input.audioId, input.targetUsername || input.author, "none", sent.then((r) => r.eventId))
  const { eventId } = await sent
  captureCellValidation(false, { // AQU-1572
    medium: "audio",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    lane: input.targetLang,
    source: input.source,
    auto: input.auto,
    surface: input.surface,
  }, analytics)
  return eventId
}

// ── Back-translation helper ───────────────────────────────────────────────

export interface CellBacktranslationSetInput {
  projectId: string
  fileId: string
  cellId: string
  btText: string
  btHtml?: string
  /** The target.cell.commit event_id this BT describes. */
  targetEventId: string
  polished: boolean
  /** AQU-1462: lane whose translation this back-translation describes. */
  targetLang?: string
  /** AQU-1612: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/**
 * Emit a `cell.backtranslation.set` event — non-chain-mutating (parentId
 * omitted). The payload pins the BT to a specific `targetEventId` so the
 * client can detect staleness when the target cell is later edited.
 */
export async function emitCellBacktranslationSet(
  input: CellBacktranslationSetInput,
): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.backtranslation.set",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      btText: input.btText,
      ...(input.btHtml !== undefined ? { btHtml: input.btHtml } : {}),
      targetEventId: input.targetEventId,
      polished: input.polished,
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface CellGlossSetInput {
  projectId: string
  fileId: string
  cellId: string
  /** The corrected gloss. Empty withdraws the correction. */
  glossText: string
  /** Current projected head of the target cell this gloss reads. */
  targetEventId: string
  /** Lane whose translation this gloss reads. */
  targetLang?: string
  /** The lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/**
 * AQU-1408 §1: emit a `cell.gloss.set` event — non-chain-mutating (parentId
 * omitted), like `cell.backtranslation.set`. The payload pins the correction to
 * the target commit it reads, so a later edit of that cell falls the UI back to
 * the freshly computed gloss instead of showing a reading of words that are
 * gone.
 */
export async function emitCellGlossSet(
  input: CellGlossSetInput,
): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.gloss.set",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      glossText: input.glossText,
      targetEventId: input.targetEventId,
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

// ── Harmonize helper (AQU-186) ────────────────────────────────────────────
// Emits a `target.cell.commit` with a `harmonize_origin` payload field —
// the `cell.commit.harmonize` variant per AD-2. Using a payload field (not
// a new event kind) mirrors how `ai_suggestion` tags the llm-accept variant
// and how `search_query` tags the replace-all variant
// (AQU-177). The server reads `harmonize_origin` to trigger the AD-14
// endorsement-revocation cascade; the projector otherwise treats the commit
// identically to a human commit (chain-mutating, advances cells.event_id).

export interface CellHarmonizeInput {
  projectId: string
  fileId: string
  cellId: string
  /** Current chain-head event_id for this cell row. */
  parentId: string | null
  /** AD-9 staleness pin. */
  sourceEventId?: string | null
  /**
   * AQU-1805: the target lane this sweep addresses — same contract as
   * `CellCommitInput.targetLang`. A rule fix is proposed against the lane the
   * reader is looking at, so it must commit to that lane's own row; omitting
   * it landed every fix on the default lane. AQU-1902: required.
   */
  targetLang: string
  /** AQU-1805: the lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  value: string
  valueHtml?: string
  author: string
  /** Stable id of the check or rule that drove the sweep. */
  ruleOrCheckId: string
  /** How the replacement was computed. */
  proposalKind: "cached-regex" | "batch-regex" | "per-cell"
  /** Optional sweep-session linkage. */
  parentProposalId?: string
  clientTs?: number
}

/**
 * Client-side harmonize role gate. Returns true iff the current user's known
 * role meets the effective harmonize floor (PROJECT_LEAD 500 by default,
 * configurable up via harmonize_min_role project setting).
 *
 * Fails open when role is unknown (bridge unset) — server is authoritative.
 */
export function canHarmonize(
  harmonizeMinRole?: "project_lead" | "maintainer",
): boolean {
  const roleLevel = getCqrsOutboxBridge()?.roleLevel ?? null
  if (roleLevel == null) return true
  const floorMap: Record<string, number> = {
    project_lead: ROLE.PROJECT_LEAD,
    maintainer: ROLE.MAINTAINER,
  }
  const floor = floorMap[harmonizeMinRole ?? "project_lead"] ?? ROLE.PROJECT_LEAD
  return roleLevel >= floor
}

/**
 * Emit a `target.cell.commit` tagged as a harmonize sweep (`harmonize_origin`
 * payload field = the `cell.commit.harmonize` variant per AD-2).
 * The server enforces `harmonize_min_role` (project_lead 500 floor) before
 * accepting. Client-side gate: PROJECT_LEAD minimum (configurable up).
 */
export async function emitCellHarmonize(
  input: CellHarmonizeInput,
  harmonizeMinRole?: "project_lead" | "maintainer",
): Promise<string> {
  // Client-side harmonize role gate (mirrors server enforcement).
  const roleLevel = getCqrsOutboxBridge()?.roleLevel ?? null
  if (roleLevel != null) {
    const floorMap: Record<string, number> = {
      project_lead: ROLE.PROJECT_LEAD,
      maintainer: ROLE.MAINTAINER,
    }
    const floor = floorMap[harmonizeMinRole ?? "project_lead"] ?? ROLE.PROJECT_LEAD
    if (roleLevel < floor) {
      throw new InsufficientRoleError("target.cell.commit[harmonize]", roleLevel, floor)
    }
  }

  const { eventId } = await enqueueEvent({
    kind: "target.cell.commit",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: input.parentId ?? null,
    author: input.author,
    payload: {
      value: input.value,
      ...(input.valueHtml !== undefined ? { valueHtml: input.valueHtml } : {}),
      ...(input.sourceEventId !== undefined ? { sourceEventId: input.sourceEventId } : {}),
      ...targetLaneFields(input),
      harmonize_origin: {
        rule_or_check_id: input.ruleOrCheckId,
        proposal_kind: input.proposalKind,
        ...(input.parentProposalId !== undefined ? { parent_proposal_id: input.parentProposalId } : {}),
      },
    },
    clientTs: input.clientTs,
  })
  return eventId
}

// ── Importer helpers (consumed by Phase 2c-β `import.ts` rewrite) ─────────

export interface SourceCellCreateInput {
  projectId: string
  fileId: string
  cellId: string
  anchorCellId: string | null
  value: string
  valueHtml?: string
  type?: string
  canonicalRef?: string
  metadata?: Record<string, unknown>
  startMs?: number
  endMs?: number
  // Timeline-segment-model (Scope A) — segment metadata, set at create.
  medium?: string
  sequenceIndex?: number
  transcription?: string
  cameraState?: string
  /** Authorship — the admin/importer-bot user. */
  author: string
  clientTs?: number
  /** Smart Extensions apiRev 7: the extension making this file write. */
  toolOrigin?: OutboxPayloadFor<"source.cell.create">["tool_origin"]
  /** Deterministic event id (idempotent re-runs). */
  id?: string
}

/**
 * Emit a `source.cell.create` event. Always genesis (`parentId = null`).
 * The importer chains cells by passing the previous cell's `cellId` as
 * `anchorCellId`; the projection walks the anchor chain to reconstruct
 * file-internal order (AD-2 anchor-pointer ordering).
 */
export async function emitSourceCellCreate(
  input: SourceCellCreateInput,
): Promise<string> {
  const { eventId } = await enqueueEvent(sourceCellCreateEvent(input))
  return eventId
}

/** AQU-2837: the event `emitSourceCellCreate` writes, for a batch. */
export function sourceCellCreateEvent(input: SourceCellCreateInput): BuildEventInput<"source.cell.create"> {
  return {
    kind: "source.cell.create",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      cellId: input.cellId,
      anchorCellId: input.anchorCellId,
      value: input.value,
      ...(input.valueHtml !== undefined ? { valueHtml: input.valueHtml } : {}),
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(input.canonicalRef !== undefined ? { canonicalRef: input.canonicalRef } : {}),
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      ...(input.startMs !== undefined ? { startMs: intMs(input.startMs) } : {}),
      ...(input.endMs !== undefined ? { endMs: intMs(input.endMs) } : {}),
      ...(input.medium !== undefined ? { medium: input.medium } : {}),
      ...(input.sequenceIndex !== undefined ? { sequenceIndex: input.sequenceIndex } : {}),
      ...(input.transcription !== undefined ? { transcription: input.transcription } : {}),
      ...(input.cameraState !== undefined ? { cameraState: input.cameraState } : {}),
      ...(input.toolOrigin ? { tool_origin: input.toolOrigin } : {}),
    },
    ...(input.id !== undefined ? { id: input.id } : {}),
    clientTs: input.clientTs,
  }
}

export interface SourceCellReorderInput {
  projectId: string
  fileId: string
  /** The cell being re-pointed (NOT the one being removed). */
  cellId: string
  /** Its current source-side chain head — reorder is chain-mutating. */
  parentId: string | null
  /** Its new predecessor; null makes it the head of the file. */
  anchorCellId: string | null
  author: string
  clientTs?: number
}

/**
 * Emit a `source.cell.reorder` — re-point one cell's place in the anchor chain.
 * (AQU-646: the first client emitter for this kind.)
 *
 * Removing a line has to re-point whatever pointed AT it, or that row becomes
 * unreachable and `walkAnchorChain` appends it at the TAIL of the file — a
 * delete would silently reorder the document.
 */
export async function emitSourceCellReorder(input: SourceCellReorderInput): Promise<string> {
  const { eventId } = await enqueueEvent(sourceCellReorderEvent(input))
  return eventId
}

/** AQU-2837: the event `emitSourceCellReorder` writes, for a batch. */
export function sourceCellReorderEvent(input: SourceCellReorderInput): BuildEventInput<"source.cell.reorder"> {
  return {
    kind: "source.cell.reorder",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: input.parentId ?? null,
    author: input.author,
    payload: { anchorCellId: input.anchorCellId },
    clientTs: input.clientTs,
  }
}

export interface SourceCellDeleteInput {
  projectId: string
  fileId: string
  cellId: string
  /** AQU-646: `source.cell.delete` is CHAIN-MUTATING, so it needs the row's
   *  current head. It used to be hardcoded null here, which the server's
   *  parent-chain guard reads as a stale write — the delete simply never
   *  applied. Optional only so the existing callers (diarization, DCS) keep
   *  their previous behaviour until they are looked at. */
  parentId?: string | null
  author: string
  clientTs?: number
  /** Smart Extensions apiRev 7: the extension making this file write. */
  toolOrigin?: OutboxPayloadFor<"source.cell.delete">["tool_origin"]
}

/**
 * Emit a `source.cell.delete` — removes the source-side cell row from the
 * projection (events stay queryable). Used by diarization to replace a media
 * file's existing segments with freshly diarized ones.
 */
export async function emitSourceCellDelete(input: SourceCellDeleteInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "source.cell.delete",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: input.parentId ?? null,
    author: input.author,
    payload: input.toolOrigin ? { tool_origin: input.toolOrigin } : {},
    clientTs: input.clientTs,
  })
  return eventId
}

export interface SourceCellRestoreInput {
  projectId: string
  fileId: string
  cellId: string
  /** The removal to undo. Omit to undo the cell's newest removal — the outbox
   *  may have re-sent a stale removal under a new id. */
  deleteEventId?: string
  author: string
  clientTs?: number
}

/**
 * AQU-1767 phase 2: undo a removal — `source.cell.restore` puts the cell back
 * as the removal found it (rows, translations, votes, takes, links, comments),
 * from the archive the removal's projection wrote. Not chain-mutating: the row
 * is gone, so there is no head to name. The server refuses it unless the
 * sender removed the cell themselves or is a maintainer.
 */
export async function emitSourceCellRestore(input: SourceCellRestoreInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "source.cell.restore",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: input.deleteEventId ? { deleteEventId: input.deleteEventId } : {},
    clientTs: input.clientTs,
  })
  return eventId
}

export interface SourceCellVisibilityInput {
  projectId: string
  fileId: string
  cellId: string
  /** true parks the cell, false brings it back. */
  hidden: boolean
  author: string
  clientTs?: number
}

/**
 * AQU-1422: park (or un-park) one cell — the three-dot menu's "Hide cell" /
 * "Show cell".
 *
 * NO `parentId`, and that is the point: this kind is NOT chain-mutating. It
 * moves only `cells.hidden_at` on the shared source row, so
 *
 *   - nothing is deleted (unlike `source.cell.delete`, which drops the
 *     projection row) — the source text, every lane's translation, recordings,
 *     comments and validations survive and come back on show; and
 *   - `cells.event_id` does not advance, so no lane's translation goes stale.
 *     Hiding a cell says nothing about whether its text changed, and AD-9
 *     compares a target's pin against the source head.
 *
 * One event covers every language: hiding is per CELL, not per lane.
 */
export async function emitSourceCellVisibilitySet(
  input: SourceCellVisibilityInput,
): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "source.cell.visibility.set",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: { hidden: input.hidden },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface SourceCellCommitInput {
  projectId: string
  fileId: string
  cellId: string
  /** Current chain-head event_id for this source cell row (the parent this
   *  commit chains on — from `cells.event_id`). */
  parentId: string | null
  value?: string
  valueHtml?: string
  /**
   * AQU-847 / AQU-646: corrected source text for a MEDIA section. An imported
   * media cell's `value` holds the import FILENAME (provenance) and must stay
   * put, so a source edit on such a cell sends its text here instead. Omitted
   * for ordinary text cells, which keep writing `value`/`valueHtml`.
   *
   * The projection leaves value/value_html/word_count untouched when this is
   * present, and still advances the chain head — which is what correctly flags
   * downstream targets stale, since the text translators work from changed.
   */
  transcription?: string
  /** Pre-generated event id (deterministic uuidv5 for the DCS delta path so a
   *  re-run dedupes idempotently). Defaults to a fresh UUIDv7. */
  id?: string
  author: string
  clientTs?: number
  /** Aquilla Tools: provenance when an extension makes the edit. */
  toolOrigin?: OutboxPayloadFor<"source.cell.commit">["tool_origin"]
  /**
   * AQU-2647: an extension data-file commit is not the project's source text.
   * The server exempts it from the source-text floor; this keeps the outbox
   * from refusing it first.
   */
  sourceTextExempt?: boolean
}

/**
 * Emit a `source.cell.commit` — advances the SOURCE-side chain head with new
 * upstream content, chained on the cell's current head (`parentId`). Symmetric
 * with `emitSourceCellDelete`; the mirror of `emitTargetCellCommit` on the
 * source lane.
 *
 * The DCS delta importer (Slice C) is the primary caller: when an adapter
 * project is re-pinned to a newer Door43 release, each content-changed source
 * cell emits one of these so `cells.source event_id` advances — which is what
 * flags downstream linked targets stale (AD-9 / linked-projects invalidation
 * is inherited, not rebuilt here).
 */
export async function emitSourceCellCommit(input: SourceCellCommitInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "source.cell.commit",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: input.parentId ?? null,
    author: input.author,
    payload: {
      value: input.value,
      ...(input.valueHtml !== undefined ? { valueHtml: input.valueHtml } : {}),
      ...(input.transcription !== undefined ? { transcription: input.transcription } : {}),
      ...(input.toolOrigin ? { tool_origin: input.toolOrigin } : {}),
    },
    ...(input.id !== undefined ? { id: input.id } : {}),
    clientTs: input.clientTs,
  }, input.sourceTextExempt ? { sourceTextExempt: true } : undefined)
  return eventId
}

export interface FileCreateInput {
  projectId: string
  fileId: string
  name: string
  fileType: string
  sourceLanguage?: string
  targetLanguage?: string
  sourceTextDirection?: "ltr" | "rtl"
  targetTextDirection?: "ltr" | "rtl"
  /** Timeline-segment-model order lens: 'time' | 'sequence'. */
  orderedBy?: string
  corpusMarker?: string
  author: string
  clientTs?: number
}

/**
 * Emit a `file.create` event. Project-level event — not part of any cell
 * chain (`parentId = null`).
 */
export async function emitFileCreate(input: FileCreateInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.create",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: {
      name: input.name,
      fileType: input.fileType,
      ...(input.sourceLanguage !== undefined ? { sourceLanguage: input.sourceLanguage } : {}),
      ...(input.targetLanguage !== undefined ? { targetLanguage: input.targetLanguage } : {}),
      ...(input.sourceTextDirection !== undefined ? { sourceTextDirection: input.sourceTextDirection } : {}),
      ...(input.targetTextDirection !== undefined ? { targetTextDirection: input.targetTextDirection } : {}),
      ...(input.orderedBy !== undefined ? { orderedBy: input.orderedBy } : {}),
      ...(input.corpusMarker !== undefined ? { corpusMarker: input.corpusMarker } : {}),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileDeleteInput {
  projectId: string
  fileId: string
  author: string
  clientTs?: number
}

/**
 * Emit a `file.delete` event — soft-deletes the file by stamping `files.deleted_at`.
 * Cells and audio are retained; the R2 wipe is deferred to an explicit
 * "Delete forever" action (which calls the hard-delete REST endpoint).
 * File-scoped and non-chain-mutating (`parentId = null`).
 */
export async function emitFileDelete(input: FileDeleteInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.delete",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: {},
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileRestoreInput {
  projectId: string
  fileId: string
  author: string
  clientTs?: number
}

/**
 * Emit a `file.restore` event — clears the soft-delete tombstone so the file
 * reappears in normal listings. All cells and audio remain intact.
 * File-scoped and non-chain-mutating (`parentId = null`).
 */
export async function emitFileRestore(input: FileRestoreInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.restore",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: {},
    clientTs: input.clientTs,
  })
  return eventId
}

// ── Cast/label helper (AQU-438) ───────────────────────────────────────────
// Non-chain-mutating (parentId omitted), like cell.waive/cell.backtranslation.set.
// Writes cast_name into the source-side cell's metadata JSONB bucket without
// touching target text or cells.event_id.

export interface CastAssignInput {
  projectId: string
  fileId: string
  cellId: string
  /** The cast/character name to assign. Null clears the label. */
  castName: string | null
  /**
   * AQU-439: Optional camera-angle for the cell. When provided, the projection
   * also updates cells.camera_state so angle-embedded label strings (e.g.
   * "Mary Magdalene   (on)") can be fully split on import.
   */
  cameraState?: CameraState | null
  /**
   * AQU-646: the client's own line number for this row, when her character
   * sheet carried one. Stored beside `cast_name` in the cell's metadata so a
   * corrected sheet can go back in HER numbering rather than a fresh 1..n
   * count. A string because it identifies rather than counts.
   */
  lineNumber?: string | null
  author: string
  clientTs?: number
}

/**
 * Emit a `cast.assign` event — sets the cast/character name on a cell's
 * metadata WITHOUT writing to target text. Non-chain-mutating (parentId = null).
 * AQU-439: also accepts an optional cameraState to set camera_state in the
 * same atomic event.
 */
export async function emitCastAssign(input: CastAssignInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cast.assign",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      castName: input.castName,
      ...(input.cameraState !== undefined ? { cameraState: input.cameraState } : {}),
      ...(input.lineNumber !== undefined ? { lineNumber: input.lineNumber } : {}),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

// ── Cell label (AQU-2408) ────────────────────────────────────────────────
// Non-chain-mutating (parentId omitted), exactly like cast.assign: writes one
// metadata key on the source-side row and never touches text or cells.event_id.
// A label is a note on a line — metadata, never a character and never a voice
// (docs/decisions/0007-cell-labels-are-metadata-never-cast.md).

export interface CellLabelSetInput {
  projectId: string
  fileId: string
  cellId: string
  /** The label to show on the cell. Null clears it. Trimmed before it leaves. */
  label: string | null
  author: string
  clientTs?: number
}

/**
 * Emit a `cell.label.set` event — sets or clears the cell's own label in
 * `metadata.cellLabel` WITHOUT writing to text. A blank label clears.
 */
export async function emitCellLabelSet(input: CellLabelSetInput): Promise<string> {
  const trimmed = input.label?.trim() ?? ""
  const { eventId } = await enqueueEvent({
    kind: "cell.label.set",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: { label: trimmed === "" ? null : trimmed },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileRenameInput {
  projectId: string
  fileId: string
  /** New display label for the file in the project sidebar. */
  name: string
  author: string
  clientTs?: number
}

/**
 * Emit a `file.rename` event — persists a file's new display label to the
 * server projection so it surfaces for every collaborator, not just the
 * device that applied it. File-scoped and non-chain-mutating (`parentId =
 * null`), like `cell.audio.attach`; the server projects it as a `files`
 * UPDATE keyed on fileId.
 */
export interface FileCorpusSetInput {
  projectId: string
  fileId: string
  /** Sidebar folder label; null / blank clears the file back to Ungrouped. */
  corpusMarker: string | null
  author: string
  clientTs?: number
}

/** Persist a file's sidebar group so it survives reload and other devices. */
export async function emitFileCorpusSet(input: FileCorpusSetInput): Promise<string> {
  const trimmed = input.corpusMarker?.trim() ?? ""
  const { eventId } = await enqueueEvent({
    kind: "file.corpus.set",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: { corpusMarker: trimmed || null },
    clientTs: input.clientTs,
  })
  return eventId
}

/**
 * AQU-2308: set (or re-set) one hand-set milestone on a file.
 *
 * Upsert by `milestoneId`: the same id with a new name or new anchors is an
 * edit, a fresh id is a new division. The covered cells are not sent — the
 * navigator walks the file's live cell order between the anchors — so moving
 * an edge is one event, not a re-write of a span.
 *
 * `parentId: null` and no `cellId`: this is file-scoped and
 * non-chain-mutating, which is what keeps setting a division from marking any
 * lane's translation stale.
 *
 * The name is normalized (and refused if blank) by the SHARED rule in
 * db/shared/file-milestones.ts — the same module the server's handler calls,
 * so the dialog and the perimeter cannot disagree about what is storable.
 */
export interface FileMilestoneSetInput {
  projectId: string
  fileId: string
  /** Stable id; re-using one edits that milestone in place. */
  milestoneId: string
  /** Shown exactly as typed. Blank or whitespace-only throws. */
  name: string
  startCellId: string
  endCellId: string
  author: string
  clientTs?: number
}

export async function emitFileMilestoneSet(input: FileMilestoneSetInput): Promise<string> {
  if (!isValidMilestoneId(input.milestoneId)) {
    throw new Error(`file.milestone.set: unusable milestoneId ${JSON.stringify(input.milestoneId)}`)
  }
  const name = normalizeMilestoneName(input.name)
  if (name === null) {
    throw new Error("file.milestone.set: a milestone name cannot be blank")
  }
  if (!input.startCellId || !input.endCellId) {
    throw new Error("file.milestone.set: both a start cell and an end cell are required")
  }
  const { eventId } = await enqueueEvent({
    kind: "file.milestone.set",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: {
      milestoneId: input.milestoneId,
      name,
      startCellId: input.startCellId,
      endCellId: input.endCellId,
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileMilestoneRemoveInput {
  projectId: string
  fileId: string
  milestoneId: string
  author: string
  clientTs?: number
}

/** AQU-2308: drop one hand-set milestone. Idempotent on the server. */
export async function emitFileMilestoneRemove(input: FileMilestoneRemoveInput): Promise<string> {
  if (!isValidMilestoneId(input.milestoneId)) {
    throw new Error(`file.milestone.remove: unusable milestoneId ${JSON.stringify(input.milestoneId)}`)
  }
  const { eventId } = await enqueueEvent({
    kind: "file.milestone.remove",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: { milestoneId: input.milestoneId },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileExtensionSetInput {
  projectId: string
  fileId: string
  /** The whole files.meta.extension (shared/tools/file-extension.ts); null clears it. */
  extension: Record<string, unknown> | null
  author: string
  toolOrigin?: OutboxPayloadFor<"file.extension.set">["tool_origin"]
  clientTs?: number
}

/** Smart Extensions apiRev 7: replace a file's extension metadata (kind, tags, group, meta). */
export async function emitFileExtensionSet(input: FileExtensionSetInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.extension.set",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: { extension: input.extension, ...(input.toolOrigin ? { tool_origin: input.toolOrigin } : {}) },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface FileReorderInput {
  projectId: string
  fileId: string
  /** Hand-placed position within the file's corpus group; null clears it back
   *  to the automatic name-derived order. See `src/lib/sidebar/file-sort-index.ts`
   *  for the arithmetic that produces the value. */
  sortIndex: number | null
  author: string
  clientTs?: number
}

/**
 * AQU-1569: persist a file's hand-placed position so it survives reload and
 * reaches every other member — the order is part of the project, not a
 * per-browser preference. File-scoped and non-chain-mutating (`parentId =
 * null`), like `file.corpus.set`; the server projects it as a `files` UPDATE
 * merging `sortIndex` into files.meta.
 *
 * A non-finite index is sent as `null` (a clear) rather than written: the
 * value is arithmetic on floats, and persisting a NaN would give the file a
 * position no comparator can order it by.
 */
export async function emitFileReorder(input: FileReorderInput): Promise<string> {
  const usable =
    typeof input.sortIndex === "number" && Number.isFinite(input.sortIndex)
      ? input.sortIndex
      : null
  const { eventId } = await enqueueEvent({
    kind: "file.reorder",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: { sortIndex: usable },
    clientTs: input.clientTs,
  })
  return eventId
}

export async function emitFileRename(input: FileRenameInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "file.rename",
    projectId: input.projectId,
    fileId: input.fileId,
    parentId: null,
    author: input.author,
    payload: {
      name: input.name,
    },
    clientTs: input.clientTs,
  })
  return eventId
}

// ── AQU-478: repin ("accept upstream change as-is") ────────────────────────

export interface TargetCellRepinInput {
  projectId: string
  fileId: string
  cellId: string
  /** The (now-current) source row's event_id to pin the target to. */
  sourceEventId: string
  /** AQU-2459 Phase B: the (now-current) source unit's 122-bit content hash. */
  sourceContentHash?: string | null
  /** The target row's event_id as observed when the reviewer opened the
   *  review panel. The server no-ops the update if the head has since
   *  moved (a translator re-committed) — the fresher pin wins. */
  expectedTargetEventId: string
  /**
   * AQU-1902: the lane of the target row being repinned — REQUIRED. A repin
   * updates one lane's row; with no lane it addressed the default lane, which
   * a project created today does not have, and was refused.
   */
  targetLang: string
  /** The lane row's id, when the caller has it. Must match `targetLang`. */
  laneId?: string
  author: string
  clientTs?: number
}

/**
 * Emit a `target.cell.repin` — "translation still correct against the new
 * source." Non-chain-mutating (`parentId: null`, like `cell.validate`):
 * updates only `cells.source_event_id` on the target row, never `value`,
 * `event_id`, `validated`, or `endorsement_count`. Guarded server-side by
 * `expectedTargetEventId` — see `sync-worker/src/events/event-projection.ts`.
 * Reviewer (300)+ for a single cell; the Upstream-changes review panel gates
 * its bulk action higher (project_lead 500) before calling this per cell.
 */
export async function emitTargetCellRepin(input: TargetCellRepinInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "target.cell.repin",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      sourceEventId: input.sourceEventId,
      ...(input.sourceContentHash !== undefined ? { sourceContentHash: input.sourceContentHash } : {}),
      expectedTargetEventId: input.expectedTargetEventId,
      ...targetLaneFields(input),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

// ── Terminology concepts (AQU-1006 follow-up) ────────────────────────────
//
// Project-scoped, so every term event rides the `__project__` sentinel fileId
// and carries no cellId. `parentId` is always null: these are non-chain-
// mutating, they move no cell head, and the projection is keyed on the
// concept id rather than a parent chain.
//
// WHY THESE EXIST AT ALL, because "we could just PATCH the settings" is the
// obvious objection and it is what broke: concepts used to live in the
// project_settings JSON blob under one `terminology` key, so every add wrote
// the WHOLE array from the writer's stale snapshot and silently destroyed
// entries added by anyone else in the meantime. Each emitter below names ONE
// concept. Do not add a bulk emitter that writes a whole termbase.

/** Must match PROJECT_SENTINEL_FILE_ID in sync-worker/src/events/authorize.ts. */
const PROJECT_SENTINEL_FILE_ID = "__project__"

export interface TermCreateInput {
  projectId: string
  conceptId: string
  sourceTerm: string
  renderings: TermRendering[]
  /**
   * 'draft' is a SUGGESTION — it compiles to no rules, so it changes nothing
   * for anyone else, and any contributor may write one. 'active' means the
   * term is enforced immediately, which needs the org's termbase floor; the
   * server refuses it at lower clearance rather than silently downgrading.
   */
  status: "active" | "draft" | "deprecated"
  notes?: string
  caseSensitive?: boolean
  match?: TermMatchOptions
  /** AQU-1693: the Bible entity the concept names. */
  externalIds?: ConceptExternalIds
  /** How to say the source term. */
  pronunciation?: ConceptPronunciation
  author: string
  clientTs?: number
}

export async function emitTermCreate(input: TermCreateInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "term.create",
    projectId: input.projectId,
    fileId: PROJECT_SENTINEL_FILE_ID,
    parentId: null,
    author: input.author,
    payload: {
      conceptId: input.conceptId,
      sourceTerm: input.sourceTerm,
      renderings: input.renderings,
      status: input.status,
      ...(input.notes ? { notes: input.notes } : {}),
      ...(input.caseSensitive ? { caseSensitive: true } : {}),
      ...(input.match ? { match: input.match } : {}),
      ...(input.externalIds?.acai ? { externalIds: input.externalIds } : {}),
      ...(hasPronunciation(input.pronunciation) ? { pronunciation: input.pronunciation } : {}),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface TermUpdateInput {
  projectId: string
  conceptId: string
  /** Only the fields you pass are written; the rest keep their projected value. */
  sourceTerm?: string
  renderings?: TermRendering[]
  notes?: string
  caseSensitive?: boolean
  match?: TermMatchOptions
  /** AQU-1693: replaces the links; `{}` unlinks (an absent key leaves them alone). */
  externalIds?: ConceptExternalIds
  /** Replaces the pronunciation; `{}` clears it (an absent key leaves it alone). */
  pronunciation?: ConceptPronunciation
  author: string
  clientTs?: number
}

export async function emitTermUpdate(input: TermUpdateInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "term.update",
    projectId: input.projectId,
    fileId: PROJECT_SENTINEL_FILE_ID,
    parentId: null,
    author: input.author,
    payload: {
      conceptId: input.conceptId,
      // Spread-if-defined, NOT `?? null`: an absent key is what tells the
      // projector to leave that column alone. Sending an explicit null would
      // ask COALESCE to keep the old value too, but only by accident — and it
      // would make "clear the notes" indistinguishable from "don't touch the
      // notes" if the projector ever stopped using COALESCE.
      ...(input.sourceTerm !== undefined ? { sourceTerm: input.sourceTerm } : {}),
      ...(input.renderings !== undefined ? { renderings: input.renderings } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.caseSensitive !== undefined ? { caseSensitive: input.caseSensitive } : {}),
      ...(input.match !== undefined ? { match: input.match } : {}),
      ...(input.externalIds !== undefined ? { externalIds: input.externalIds } : {}),
      ...(input.pronunciation !== undefined ? { pronunciation: input.pronunciation } : {}),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface TermConceptRefInput {
  projectId: string
  conceptId: string
  author: string
  clientTs?: number
}

export async function emitTermDelete(input: TermConceptRefInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "term.delete",
    projectId: input.projectId,
    fileId: PROJECT_SENTINEL_FILE_ID,
    parentId: null,
    author: input.author,
    payload: { conceptId: input.conceptId },
    clientTs: input.clientTs,
  })
  return eventId
}

/** Promote a suggested (draft) concept to enforced (active). */
export async function emitTermApprove(input: TermConceptRefInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "term.approve",
    projectId: input.projectId,
    fileId: PROJECT_SENTINEL_FILE_ID,
    parentId: null,
    author: input.author,
    payload: { conceptId: input.conceptId },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface TermRejectInput extends TermConceptRefInput {
  /** 'deprecate' keeps the row visible in archives; 'delete' tombstones it. */
  mode: "delete" | "deprecate"
}

export async function emitTermReject(input: TermRejectInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "term.reject",
    projectId: input.projectId,
    fileId: PROJECT_SENTINEL_FILE_ID,
    parentId: null,
    author: input.author,
    payload: { conceptId: input.conceptId, mode: input.mode },
    clientTs: input.clientTs,
  })
  return eventId
}

// ── Cell attachments (AQU-777) ────────────────────────────────────────────

export interface CellAttachmentAddInput {
  projectId: string
  fileId: string
  cellId: string
  /** Client-generated uuidv7 — the projection's key within the project. */
  attachmentId: string
  /** R2 object name inside the cell's file scope ("<attachmentId>.<ext>"). */
  objectName: string
  /** The user-visible file name, as picked. */
  name: string
  mimeType?: string
  sizeBytes?: number
  author: string
  clientTs?: number
}

/**
 * Emit a `cell.attachment.add`. The bytes must already be in R2 — the caller
 * (src/lib/attachments/attach-file.ts) PUTs first and cleans the object up if
 * this emit throws, so a projected row never points at nothing.
 */
export async function emitCellAttachmentAdd(input: CellAttachmentAddInput): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.attachment.add",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: {
      attachmentId: input.attachmentId,
      objectName: input.objectName,
      name: input.name,
      ...(input.mimeType !== undefined ? { mimeType: input.mimeType } : {}),
      ...(input.sizeBytes !== undefined ? { sizeBytes: input.sizeBytes } : {}),
    },
    clientTs: input.clientTs,
  })
  return eventId
}

export interface CellAttachmentRemoveInput {
  projectId: string
  fileId: string
  cellId: string
  attachmentId: string
  author: string
  clientTs?: number
}

/** Emit a `cell.attachment.remove` — soft-deletes the projection row. */
export async function emitCellAttachmentRemove(
  input: CellAttachmentRemoveInput,
): Promise<string> {
  const { eventId } = await enqueueEvent({
    kind: "cell.attachment.remove",
    projectId: input.projectId,
    fileId: input.fileId,
    cellId: input.cellId,
    parentId: null,
    author: input.author,
    payload: { attachmentId: input.attachmentId },
    clientTs: input.clientTs,
  })
  return eventId
}
