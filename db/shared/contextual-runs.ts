// Shared contextual-run domain logic (contextual translation pipeline design
// §8, slice D1). Lives in db/shared/ (beside scene-briefs.ts / agent-memory.ts)
// so the auth-worker routes AND the tick executor apply the SAME validation +
// parameterized SQL with no forked logic.
//
// Scope: run rows (create / get / list / guarded status transitions / span
// outcome accounting), the steering inbox (append / read-unconsumed / mark
// consumed), and staged drafts (insert-with-supersede / list / review).
// Identity + authorization stay in the caller; this module never touches HTTP.
//
// Every transition is a GUARDED UPDATE (`WHERE id = ? AND status IN (…)`) so
// two racing writers cannot both win: the loser's UPDATE matches zero rows and
// reports `invalid_state` instead of silently clobbering.

import type { AquillaDb } from "../shim/postgres"
import { targetLaneIdSql, wireLegacyTagSql } from "./lane-sql"
import { MEMORY_MAX_BYTES, detectSecret } from "./agent-memory"
import { laneRef, liveLaneKey, resolveLane, type LaneRef } from "./lane-ref"

export type { LaneRef } from "./lane-ref"

// ──────────────────────────────────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────────────────────────────────

export type ContextualRunStatus =
  | "running"
  | "pausing"
  | "paused"
  | "parked"
  | "waiting"
  | "done"
  | "failed"
  | "terminated"

const ACTIVE_STATUSES: ContextualRunStatus[] = [
  "running",
  "pausing",
  "paused",
  "parked",
  "waiting",
]

/** Serialized span seed — the same shape slice C's `deriveSpanSeeds` emits
 *  (auth-worker/src/lib/contextual/types.ts SpanSeed), stored verbatim so a
 *  resumed tick replays the exact original segmentation. */
export interface StoredSpanSeed {
  id: string
  fileId: string
  anchorCellId: string
  startCellId: string
  endCellId: string
  seedSource: string
}

export interface SpanCursor {
  seeds: StoredSpanSeed[]
  nextIndex: number
}

export interface RoleSnapshot {
  userId: number
  username: string
  level: number
}

/**
 * Why a `parked` run stopped (AQU-1300).
 *
 * `parked` alone cannot answer the only question the user has — is there more?
 * `work_exhausted` means the scope is finished. `awaiting_input` means there IS
 * more work and the run is deliberately holding until a human weighs in, either
 * because its span allowance ran out or because a decision is open. The UI
 * renders these very differently; collapsing them is how "waiting for you"
 * silently reads as "all done".
 */
export type ContextualParkReason = "awaiting_input" | "work_exhausted"

/** Spans a brand-new run may process before it parks and asks. One passage is
 *  the whole point: the user sees what Autopilot does to their text, on their
 *  text, before it does it hundreds of times. */
export const DEFAULT_SPAN_ALLOWANCE = 1

/** Spans granted per unit of human input (a draft reviewed, a decision
 *  answered, a brief reviewed, a direction steered). */
export const INPUT_GRANT_SPANS = 1

/** Ceiling on allowance accumulated from incidental input. Reviewing thirty
 *  drafts is not consent to draft thirty more passages unattended — past this,
 *  the user takes the explicit Continue action. */
export const INPUT_GRANT_CAP = 3

/** Spans granted by an explicit Continue ("keep going"). Deliberately a batch,
 *  not unlimited: enough to feel like progress, small enough to come back. */
export const CONTINUE_BATCH_SPANS = 4

export interface ContextualRun {
  id: string
  projectId: string
  fileId: string
  /** The lane this run drafts into — `lanes.id`, the run's lane identity
   *  (AQU-1610). Every lane-scoped query keys on this. */
  laneId: string
  /** The lane's legacy tag. Carried for the un-dropped `target_lang` column
   *  and for clients that still speak tags; never a key (AQU-1611). */
  targetLang: string
  status: ContextualRunStatus
  initiatedBy: string | null
  roleSnapshot: RoleSnapshot | null
  spanCursor: SpanCursor | null
  doneSpans: number
  totalSpans: number
  failedSpans: number
  unitsSpent: number
  callsSpent: number
  lastError: string | null
  steeringCursor: string | null
  /** Set by `blockRunOnDecision` when the run enters 'waiting' and cleared by
   *  `unblockRun` when it resumes. Deliberately NOT cleared by
   *  `terminateRun`/`failRun` — both go through the shared `transitionRun`,
   *  which only ever writes `status`/`last_error`/`updated_at`, so a
   *  terminated or failed run that was blocked keeps naming the decision it
   *  died waiting on. Consequence for whoever wires this up: terminating or
   *  failing a waiting run leaves that decision `open` with no live run
   *  behind it, so the wiring needs to resolve it too (`dismissDecision` /
   *  `supersedeDecisions` in `./contextual-decisions`). */
  blockedOnDecisionId: string | null
  /** Spans this run may still process before it parks (AQU-1300). `null` is
   *  unlimited — the explicit "translate everything" choice — and is also what
   *  runs created before the allowance shipped carry, so the feature cannot
   *  retroactively truncate work already in flight. */
  spanAllowance: number | null
  /** Set whenever the run enters `parked`; cleared on every return to
   *  `running`. Meaningless in any other status. */
  parkReason: ContextualParkReason | null
  /** Where the user was looking at start — rotates the first wave's seeds. */
  anchorCellId: string | null
  /** Shared across every run one project-wide start created. */
  scopeGroup: string | null
  createdAt: string
  updatedAt: string
}

export type SteeringKind = "direction" | "refresh_span" | "note"

export interface SteeringEntry {
  id: string
  projectId: string
  fileId: string | null
  runId: string | null
  kind: SteeringKind
  body: string
  createdBy: string | null
  createdAt: string
  consumedAt: string | null
}

export type ContextualDraftStatus = "proposed" | "applied" | "rejected" | "superseded"

export interface ContextualDraft {
  id: string
  runId: string
  projectId: string
  fileId: string
  cellId: string
  /** Lane copied from the owning run at insert — `lanes.id` (AQU-1610). */
  laneId: string
  /** The owning lane's legacy tag; never a key (AQU-1611). */
  targetLang: string
  sceneBriefId: string | null
  text: string
  verdicts: Record<string, string> | null
  provenance: Record<string, unknown> | null
  status: ContextualDraftStatus
  createdAt: string
  reviewedAt: string | null
  reviewedBy: string | null
}

export interface ContextualProjectLease {
  id: string
  projectId: string
  /** Billing workspace the project belongs to; 0 for an unowned project.
   *  Carried on the lease so the org ceiling can be summed without joining
   *  back to `projects` inside the acquire statement (AQU-1847). */
  orgId: number
  runId: string
  weight: number
  expiresAt: string
}

/** Durable product-activity vocabulary. This is intentionally much narrower
 * than an execution trace: prompts, draft text, model reasoning, and token
 * deltas have no representable event kind or detail key. */
export type ContextualRunEventKind =
  | "run_created"
  | "run_state"
  | "span_started"
  | "phase"
  | "scene_ready"
  | "drafts_staged"
  | "span_outcome"
  | "steering_queued"
  | "run_command"
  | "draft_reviewed"
  | "memories_proposed"

export type ContextualRunEventPhase = "reading" | "drafting" | "checking" | "staging"

export type ContextualRunEventStatus =
  | ContextualRunStatus
  | "started"
  | "complete"
  | "partial"
  | "queued"
  | "applied"
  | "rejected"
  | "superseded"

/** Categorical reasons only. Raw verifier/model prose is never durable
 * activity; these codes explain the outcome without recording reasoning. */
export type ContextualSpanReason =
  | "scene_construal_incomplete"
  | "draft_failed"
  | "no_draft_returned"
  | "verification_unavailable"
  | "rejected_by_quorum"
  | "target_already_filled"
  | "span_failed"
  // AQU-1690: autopilot uses Bible data, but the pack did not load, so the
  // span ran without it. One code per typed loader failure.
  | "bible_data_offline"
  | "bible_data_not_found"
  | "bible_data_invalid"

/** Union of every ALLOWED details field. `appendContextualRunEvent` applies a
 * per-kind allowlist again at runtime, so excess properties from untyped JS or
 * a compromised caller are dropped rather than serialized. */
export interface ContextualRunEventDetails {
  initiatedBy?: string | null
  scopeGroup?: string | null
  anchorCellId?: string | null
  targetLang?: string
  done?: number
  total?: number
  failed?: number
  sceneBriefId?: string
  ambiguityCount?: number
  count?: number
  cellIds?: string[]
  truncated?: boolean
  staged?: number
  skipped?: number
  reasons?: ContextualSpanReason[]
  calls?: number
  units?: number
  steeringId?: string
  steeringKind?: SteeringKind
  /** Which run control a conversational message asked for (AQU-1299). The
   *  message text itself is never durable — only the control it resolved to. */
  command?: "pause" | "stop"
  draftId?: string
  cellId?: string
  outcome?: "applied" | "rejected" | "superseded"
}

export interface ContextualRunEvent {
  id: string
  runId: string
  projectId: string
  fileId: string
  kind: ContextualRunEventKind
  spanId: string | null
  spanLabel: string | null
  status: ContextualRunEventStatus | null
  phase: ContextualRunEventPhase | null
  summary: string
  details: ContextualRunEventDetails
  createdAt: string
}

export interface AppendContextualRunEventInput {
  runId: string
  projectId: string
  fileId: string
  kind: ContextualRunEventKind
  spanId?: string | null
  spanLabel?: string | null
  status?: ContextualRunEventStatus | null
  phase?: ContextualRunEventPhase | null
  details?: ContextualRunEventDetails
}

/** API/storage bounds. Arrays are capped before JSON serialization; the
 * migration repeats byte-level checks as defence in depth. */
export const CONTEXTUAL_EVENT_LIST_LIMIT = 500
export const CONTEXTUAL_EVENT_DETAILS_MAX_BYTES = 8 * 1024
export const CONTEXTUAL_RUN_LIST_DEFAULT_LIMIT = 50
export const CONTEXTUAL_RUN_LIST_MAX_LIMIT = 100
/** A provider call may be slow, so active ticks renew well before this bound.
 * Expiry is still mandatory: an evicted Worker cannot release in finally. */
export const CONTEXTUAL_PROJECT_LEASE_SECONDS = 300
const CONTEXTUAL_EVENT_SUMMARY_MAX_BYTES = 512
const CONTEXTUAL_EVENT_SPAN_LABEL_MAX_BYTES = 512
const CONTEXTUAL_EVENT_DETAIL_STRING_MAX_CHARS = 256
const CONTEXTUAL_EVENT_CELL_IDS_MAX = 100
const CONTEXTUAL_EVENT_REASONS_MAX = 12

/** Steering body ceiling — same 10KB cap as agent memory / scene briefs. */
export const STEERING_MAX_BYTES = MEMORY_MAX_BYTES

// ──────────────────────────────────────────────────────────────────────────
// UUIDv7 (RFC 9562 §5.7) — time-ordered ids; the client run-store compares
// run ids lexicographically to drop frames from superseded runs.
// ──────────────────────────────────────────────────────────────────────────

function uuidv7(): string {
  const ts = Date.now()
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  bytes[0] = Math.floor(ts / 2 ** 40) & 0xff
  bytes[1] = Math.floor(ts / 2 ** 32) & 0xff
  bytes[2] = Math.floor(ts / 2 ** 24) & 0xff
  bytes[3] = Math.floor(ts / 2 ** 16) & 0xff
  bytes[4] = Math.floor(ts / 2 ** 8) & 0xff
  bytes[5] = ts & 0xff
  bytes[6] = (bytes[6] & 0x0f) | 0x70
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// ──────────────────────────────────────────────────────────────────────────
// Row mapping
// ──────────────────────────────────────────────────────────────────────────

function toIso(v: unknown): string {
  if (v == null) return ""
  if (v instanceof Date) return v.toISOString()
  return new Date(v as string).toISOString()
}

function parseJson(v: unknown): unknown {
  if (v == null) return null
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as unknown
    } catch {
      return null
    }
  }
  return v
}

function parseObject<T>(v: unknown): T | null {
  const parsed = parseJson(v)
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as T) : null
}

interface RunRow {
  id: string
  project_id: string
  file_id: string
  target_lang: string
  lane_id: string
  status: ContextualRunStatus
  initiated_by: string | null
  role_snapshot: unknown
  span_cursor: unknown
  done_spans: number
  total_spans: number
  failed_spans: number
  units_spent: number
  calls_spent: number
  last_error: string | null
  steering_cursor: unknown
  blocked_on_decision_id: string | null
  span_allowance: number | null
  park_reason: string | null
  anchor_cell_id: string | null
  scope_group: string | null
  created_at: unknown
  updated_at: unknown
}

/** Fail closed on an unrecognized reason rather than widening the union — the
 *  column is CHECK-constrained, so anything else is a row written by a newer
 *  deploy and "unknown" is safer for the UI than a bad literal. */
function parseParkReason(v: string | null): ContextualParkReason | null {
  return v === "awaiting_input" || v === "work_exhausted" ? v : null
}

function parseCursor(v: unknown): SpanCursor | null {
  const obj = parseObject<{ seeds?: unknown; nextIndex?: unknown }>(v)
  if (!obj || !Array.isArray(obj.seeds) || typeof obj.nextIndex !== "number") return null
  return { seeds: obj.seeds as StoredSpanSeed[], nextIndex: obj.nextIndex }
}

function rowToRun(r: RunRow): ContextualRun {
  return {
    id: r.id,
    projectId: r.project_id,
    fileId: r.file_id,
    laneId: r.lane_id,
    targetLang: r.target_lang,
    status: r.status,
    initiatedBy: r.initiated_by,
    roleSnapshot: parseObject<RoleSnapshot>(r.role_snapshot),
    spanCursor: parseCursor(r.span_cursor),
    doneSpans: Number(r.done_spans),
    totalSpans: Number(r.total_spans),
    failedSpans: Number(r.failed_spans),
    unitsSpent: Number(r.units_spent),
    callsSpent: Number(r.calls_spent),
    // Apply the same privacy boundary on reads so rows written before the
    // sanitizer shipped cannot leak a provider credential through snapshots.
    lastError: sanitizeRunError(r.last_error),
    steeringCursor: r.steering_cursor == null ? null : toIso(r.steering_cursor),
    blockedOnDecisionId: r.blocked_on_decision_id ?? null,
    spanAllowance: r.span_allowance == null ? null : Number(r.span_allowance),
    parkReason: parseParkReason(r.park_reason ?? null),
    anchorCellId: r.anchor_cell_id ?? null,
    scopeGroup: r.scope_group ?? null,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  }
}

const RUN_COLS = `id, project_id, file_id, ${wireLegacyTagSql("contextual_runs")} AS target_lang, lane_id, status, initiated_by, role_snapshot,
  span_cursor, done_spans, total_spans, failed_spans, units_spent, calls_spent,
  last_error, steering_cursor, blocked_on_decision_id, span_allowance, park_reason,
  anchor_cell_id, scope_group, created_at, updated_at`

interface SteeringRow {
  id: string
  project_id: string
  file_id: string | null
  run_id: string | null
  kind: SteeringKind
  body: string
  created_by: string | null
  created_at: unknown
  consumed_at: unknown
}

function rowToSteering(r: SteeringRow): SteeringEntry {
  return {
    id: r.id,
    projectId: r.project_id,
    fileId: r.file_id,
    runId: r.run_id,
    kind: r.kind,
    body: r.body,
    createdBy: r.created_by,
    createdAt: toIso(r.created_at),
    consumedAt: r.consumed_at == null ? null : toIso(r.consumed_at),
  }
}

const STEERING_COLS = `id, project_id, file_id, run_id, kind, body, created_by, created_at, consumed_at`

interface DraftRow {
  id: string
  run_id: string
  project_id: string
  file_id: string
  cell_id: string
  target_lang: string
  lane_id: string
  scene_brief_id: string | null
  text: string
  verdicts: unknown
  provenance: unknown
  status: ContextualDraftStatus
  created_at: unknown
  reviewed_at: unknown
  reviewed_by: string | null
}

function rowToDraft(r: DraftRow): ContextualDraft {
  return {
    id: r.id,
    runId: r.run_id,
    projectId: r.project_id,
    fileId: r.file_id,
    cellId: r.cell_id,
    laneId: r.lane_id,
    targetLang: r.target_lang,
    sceneBriefId: r.scene_brief_id,
    text: r.text,
    verdicts: parseObject<Record<string, string>>(r.verdicts),
    provenance: parseObject<Record<string, unknown>>(r.provenance),
    status: r.status,
    createdAt: toIso(r.created_at),
    reviewedAt: r.reviewed_at == null ? null : toIso(r.reviewed_at),
    reviewedBy: r.reviewed_by,
  }
}

const DRAFT_COLS = `id, run_id, project_id, file_id, cell_id, ${wireLegacyTagSql("contextual_drafts")} AS target_lang, lane_id, scene_brief_id, text,
  verdicts, provenance, status, created_at, reviewed_at, reviewed_by`

interface RunEventRow {
  id: string
  run_id: string
  project_id: string
  file_id: string
  kind: ContextualRunEventKind
  span_id: string | null
  span_label: string | null
  status: ContextualRunEventStatus | null
  phase: ContextualRunEventPhase | null
  summary: string
  details: unknown
  created_at: unknown
}

function rowToRunEvent(r: RunEventRow): ContextualRunEvent {
  return {
    id: r.id,
    runId: r.run_id,
    projectId: r.project_id,
    fileId: r.file_id,
    kind: r.kind,
    spanId: r.span_id,
    spanLabel: r.span_label,
    status: r.status,
    phase: r.phase,
    summary: r.summary,
    details: parseObject<ContextualRunEventDetails>(r.details) ?? {},
    createdAt: toIso(r.created_at),
  }
}

const RUN_EVENT_COLS = `id, run_id, project_id, file_id, kind, span_id,
  span_label, status, phase, summary, details, created_at`

const EVENT_STATUSES = new Set<ContextualRunEventStatus>([
  "running",
  "pausing",
  "paused",
  "parked",
  "done",
  "failed",
  "terminated",
  "started",
  "complete",
  "partial",
  "queued",
  "applied",
  "rejected",
  "superseded",
])
const EVENT_PHASES = new Set<ContextualRunEventPhase>([
  "reading",
  "drafting",
  "checking",
  "staging",
])
const SPAN_REASONS = new Set<ContextualSpanReason>([
  "scene_construal_incomplete",
  "draft_failed",
  "no_draft_returned",
  "verification_unavailable",
  "rejected_by_quorum",
  "target_already_filled",
  "span_failed",
  "bible_data_offline",
  "bible_data_not_found",
  "bible_data_invalid",
])

function truncateUtf8(value: string, maxBytes: number): string {
  if (new TextEncoder().encode(value).length <= maxBytes) return value
  const suffix = "…"
  const budget = Math.max(0, maxBytes - new TextEncoder().encode(suffix).length)
  let out = ""
  let used = 0
  for (const ch of value) {
    const bytes = new TextEncoder().encode(ch).length
    if (used + bytes > budget) break
    out += ch
    used += bytes
  }
  return `${out}${suffix}`
}

/** Text fields in activity are labels/identifiers only. Collapse controls and
 * secret-shaped values before bounding them; callers never get a generic prose
 * field through which model output could slip. */
function safeEventString(value: unknown, maxChars = CONTEXTUAL_EVENT_DETAIL_STRING_MAX_CHARS): string | null {
  if (typeof value !== "string") return null
  // Control chars (NUL–US, DEL) collapse to spaces so labels stay printable.
  // eslint-disable-next-line no-control-regex -- intentional control-char strip
  const collapsed = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, maxChars)
  if (!collapsed) return null
  return detectSecret(collapsed) ? "[redacted]" : collapsed
}

function safeCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined
  return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.round(value)))
}

function safeStringArray(value: unknown, maxItems: number): string[] {
  if (!Array.isArray(value)) return []
  return value
    .slice(0, maxItems)
    .flatMap((item) => {
      const safe = safeEventString(item)
      return safe ? [safe] : []
    })
}

/** Runtime per-kind allowlist. Never spread caller-provided details here. */
function sanitizeEventDetails(input: AppendContextualRunEventInput): ContextualRunEventDetails {
  const d = input.details ?? {}
  let details: ContextualRunEventDetails
  switch (input.kind) {
    case "run_created": {
      const initiatedBy = safeEventString(d.initiatedBy)
      const scopeGroup = safeEventString(d.scopeGroup)
      const anchorCellId = safeEventString(d.anchorCellId)
      const targetLang = safeEventString(d.targetLang)
      details = {
        ...(initiatedBy ? { initiatedBy } : {}),
        ...(scopeGroup ? { scopeGroup } : {}),
        ...(anchorCellId ? { anchorCellId } : {}),
        ...(targetLang ? { targetLang } : {}),
      }
      break
    }
    case "run_state":
      details = {
        ...(safeCount(d.done) !== undefined ? { done: safeCount(d.done) } : {}),
        ...(safeCount(d.total) !== undefined ? { total: safeCount(d.total) } : {}),
        ...(safeCount(d.failed) !== undefined ? { failed: safeCount(d.failed) } : {}),
      }
      break
    case "span_started":
    case "phase":
      details = {}
      break
    case "scene_ready": {
      const sceneBriefId = safeEventString(d.sceneBriefId)
      details = {
        ...(sceneBriefId ? { sceneBriefId } : {}),
        ...(safeCount(d.ambiguityCount) !== undefined
          ? { ambiguityCount: safeCount(d.ambiguityCount) }
          : {}),
      }
      break
    }
    case "drafts_staged": {
      const cellIds = safeStringArray(d.cellIds, CONTEXTUAL_EVENT_CELL_IDS_MAX)
      details = {
        ...(safeCount(d.count) !== undefined ? { count: safeCount(d.count) } : {}),
        ...(cellIds.length > 0 ? { cellIds } : {}),
        ...(d.truncated === true || (Array.isArray(d.cellIds) && d.cellIds.length > cellIds.length)
          ? { truncated: true }
          : {}),
      }
      break
    }
    case "span_outcome": {
      const reasons = Array.isArray(d.reasons)
        ? d.reasons
            .filter((reason): reason is ContextualSpanReason => SPAN_REASONS.has(reason as ContextualSpanReason))
            .slice(0, CONTEXTUAL_EVENT_REASONS_MAX)
        : []
      details = {
        ...(safeCount(d.staged) !== undefined ? { staged: safeCount(d.staged) } : {}),
        ...(safeCount(d.skipped) !== undefined ? { skipped: safeCount(d.skipped) } : {}),
        ...(reasons.length > 0 ? { reasons: Array.from(new Set(reasons)) } : {}),
        ...(safeCount(d.calls) !== undefined ? { calls: safeCount(d.calls) } : {}),
        ...(safeCount(d.units) !== undefined ? { units: safeCount(d.units) } : {}),
      }
      break
    }
    case "steering_queued": {
      const steeringId = safeEventString(d.steeringId)
      details = {
        ...(steeringId ? { steeringId } : {}),
        ...(["direction", "refresh_span", "note"].includes(d.steeringKind ?? "")
          ? { steeringKind: d.steeringKind }
          : {}),
      }
      break
    }
    case "run_command":
      details = d.command === "pause" || d.command === "stop" ? { command: d.command } : {}
      break
    case "memories_proposed":
      // One line per reflection, never one per note. The note text and its
      // memory path are reviewable rows in the Memory tab, not durable
      // activity — the count is the whole fact this event carries.
      details = {
        ...(safeCount(d.count) !== undefined ? { count: safeCount(d.count) } : {}),
      }
      break
    case "draft_reviewed": {
      const draftId = safeEventString(d.draftId)
      const cellId = safeEventString(d.cellId)
      details = {
        ...(draftId ? { draftId } : {}),
        ...(cellId ? { cellId } : {}),
        ...(d.outcome === "applied" || d.outcome === "rejected" || d.outcome === "superseded"
          ? { outcome: d.outcome }
          : {}),
      }
      break
    }
  }

  // The allowlists above are already far below the database bound. Retain a
  // final serialized-size guard so future fields fail closed if that changes.
  if (new TextEncoder().encode(JSON.stringify(details)).length > CONTEXTUAL_EVENT_DETAILS_MAX_BYTES) {
    return {}
  }
  return details
}

function eventSummary(input: AppendContextualRunEventInput, details: ContextualRunEventDetails): string {
  const label = safeEventString(input.spanLabel, 160)
  let summary: string
  switch (input.kind) {
    case "run_created":
      summary = "Autopilot run started"
      break
    case "run_state": {
      if (input.status === "parked") {
        const processed = (details.done ?? 0) + (details.failed ?? 0)
        if ((details.total ?? 0) > processed) {
          summary = "Autopilot has work queued"
          break
        }
      }
      const byStatus: Partial<Record<ContextualRunEventStatus, string>> = {
        running: "Autopilot is running",
        pausing: "Pause requested",
        paused: "Autopilot paused",
        parked: "Autopilot is idle",
        // AQU-1847: the run holds its place in line for model capacity. It is
        // NOT paused, idle or failed, and saying so is the whole point — a run
        // waiting behind another tenant's work used to look stalled.
        queued: "Autopilot is waiting for model capacity",
        done: "Autopilot completed",
        failed: "Autopilot stopped after an error",
        terminated: "Autopilot terminated",
      }
      summary = (input.status && byStatus[input.status]) || "Autopilot status changed"
      break
    }
    case "span_started":
      summary = label ? `Started ${label}` : "Started a span"
      break
    case "phase": {
      const byPhase: Partial<Record<ContextualRunEventPhase, string>> = {
        reading: "Reading context",
        drafting: "Drafting translations",
        checking: "Checking drafts",
        staging: "Staging reviewable drafts",
      }
      summary = (input.phase && byPhase[input.phase]) || "Span phase changed"
      break
    }
    case "scene_ready":
      summary = "Scene analysis ready"
      break
    case "drafts_staged": {
      const count = details.count ?? 0
      summary = `${count} reviewable draft${count === 1 ? "" : "s"} staged`
      break
    }
    case "span_outcome":
      summary =
        input.status === "failed"
          ? "Span failed"
          : input.status === "partial"
            ? "Span partially completed"
            : "Span completed"
      break
    case "steering_queued":
      summary = details.steeringKind === "direction" ? "Direction queued" : "Steering queued"
      break
    case "run_command":
      summary = details.command === "pause" ? "Pause asked for in chat" : "Stop asked for in chat"
      break
    case "memories_proposed": {
      const count = details.count ?? 0
      summary = `Proposed ${count} note${count === 1 ? "" : "s"} for review`
      break
    }
    case "draft_reviewed":
      summary = details.outcome === "applied"
        ? "Draft applied"
        : details.outcome === "superseded"
          ? "Draft superseded"
          : "Draft rejected"
      break
  }
  return truncateUtf8(summary, CONTEXTUAL_EVENT_SUMMARY_MAX_BYTES)
}

// ──────────────────────────────────────────────────────────────────────────
// Durable activity (append + ordered read only)
// ──────────────────────────────────────────────────────────────────────────

/** Append one sanitized activity fact. There is intentionally no update or
 * delete primitive: corrections are later facts, preserving the audit trail. */
export async function appendContextualRunEvent(
  db: AquillaDb,
  input: AppendContextualRunEventInput,
): Promise<ContextualRunEvent> {
  const details = sanitizeEventDetails(input)
  const status = input.status && EVENT_STATUSES.has(input.status) ? input.status : null
  const phase = input.phase && EVENT_PHASES.has(input.phase) ? input.phase : null
  const spanId = safeEventString(input.spanId)
  const spanLabelRaw = safeEventString(input.spanLabel, 512)
  const spanLabel = spanLabelRaw
    ? truncateUtf8(spanLabelRaw, CONTEXTUAL_EVENT_SPAN_LABEL_MAX_BYTES)
    : null
  const row = await db
    .prepare(
      `INSERT INTO contextual_run_events
          (id, run_id, project_id, file_id, kind, span_id, span_label,
           status, phase, summary, details)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)
       RETURNING ${RUN_EVENT_COLS}`,
    )
    .bind(
      uuidv7(),
      input.runId,
      input.projectId,
      input.fileId,
      input.kind,
      spanId,
      spanLabel,
      status,
      phase,
      eventSummary({ ...input, status, phase, spanLabel }, details),
      // Pass structured JSON across the adapter boundary. postgres.js learns
      // the parameter's jsonb type from `?::jsonb` and applies its JSON
      // serializer. Pre-stringifying here makes that serializer encode the
      // string a second time, producing a jsonb scalar instead of an object.
      details,
    )
    .first<RunEventRow>()
  if (!row) throw new Error("failed to append contextual run event")
  return rowToRunEvent(row)
}

export interface ListContextualRunEventsInput {
  projectId: string
  runId: string
  /** Latest N events, returned in chronological order. Hard-capped at 500. */
  limit?: number
}

export interface ListContextualRunEventsResult {
  events: ContextualRunEvent[]
  truncated: boolean
}

/** Read the latest bounded tail with stable chronological ordering. Fetching
 * limit+1 makes truncation explicit instead of silently pretending the tail is
 * the full history. Project id is part of the predicate for tenant scoping. */
export async function listContextualRunEvents(
  db: AquillaDb,
  input: ListContextualRunEventsInput,
): Promise<ListContextualRunEventsResult> {
  const limit = Math.max(1, Math.min(CONTEXTUAL_EVENT_LIST_LIMIT, Math.floor(input.limit ?? CONTEXTUAL_EVENT_LIST_LIMIT)))
  const { results } = await db
    .prepare(
      `SELECT ${RUN_EVENT_COLS}
         FROM (
           SELECT ${RUN_EVENT_COLS}
             FROM contextual_run_events
            WHERE project_id = ? AND run_id = ?
            ORDER BY created_at DESC, id DESC
            LIMIT ?
         ) recent
        ORDER BY created_at ASC, id ASC`,
    )
    .bind(input.projectId, input.runId, limit + 1)
    .all<RunEventRow>()
  const truncated = results.length > limit
  const tail = truncated ? results.slice(results.length - limit) : results
  return { events: tail.map(rowToRunEvent), truncated }
}

// ──────────────────────────────────────────────────────────────────────────
// Runs
// ──────────────────────────────────────────────────────────────────────────

export interface CreateRunInput extends LaneRef {
  projectId: string
  fileId: string
  initiatedBy?: string | null
  roleSnapshot?: RoleSnapshot | null
  /** Cell the user was looking at — rotates the first wave to start there. */
  anchorCellId?: string | null
  /** Shared across every run one project-wide start created. */
  scopeGroup?: string | null
  /** Spans the run may process before parking (AQU-1300). Omit for the
   *  trust-gated default of one passage; pass `null` for the explicit
   *  "translate the whole file/project" choice. */
  spanAllowance?: number | null
}

export type CreateRunResult =
  | { status: "ok"; run: ContextualRun }
  | { status: "active_exists"; runId: string }

/** Create a run, refusing a second ACTIVE run on the same (project, file,
 *  lane). The pre-check gives a friendly error; the partial UNIQUE index
 *  (contextual_runs_active) closes the check-then-insert race. */
export async function createRun(db: AquillaDb, input: CreateRunInput): Promise<CreateRunResult> {
  const lane = await resolveLane(db, input.projectId, input)
  const activePlaceholders = ACTIVE_STATUSES.map(() => "?").join(",")
  const active = await db
    .prepare(
      `SELECT id FROM contextual_runs
        WHERE project_id = ? AND file_id = ? AND lane_id = ?
          AND status IN (${activePlaceholders})
        LIMIT 1`,
    )
    .bind(input.projectId, input.fileId, lane.laneId, ...ACTIVE_STATUSES)
    .first<{ id: string }>()
  if (active) return { status: "active_exists", runId: active.id }

  try {
    const row = await db
      .prepare(
        // A resolved lane id is bound as itself. A tag with no lane row
        // resolves through the same subquery the cell writers use: NULL in
        // production (the NOT NULL column rejects it), and under the test
        // harness the lane is minted from the tag. The projection column
        // is not filled either way.
        `INSERT INTO contextual_runs
            (id, project_id, file_id, status, initiated_by, role_snapshot,
             anchor_cell_id, scope_group, span_allowance, lane_id)
         VALUES (?, ?, ?, 'running', ?, ?::jsonb, ?, ?, ?, ${lane.laneId ? "?" : targetLaneIdSql("?", "?")})
         RETURNING ${RUN_COLS}`,
      )
      .bind(
        uuidv7(),
        input.projectId,
        input.fileId,
        input.initiatedBy ?? null,
        input.roleSnapshot ?? null,
        input.anchorCellId ?? null,
        input.scopeGroup ?? null,
        // `undefined` means "caller did not choose" → the trust-gated default.
        // An explicit `null` is the unlimited choice and must survive.
        input.spanAllowance === undefined
          ? DEFAULT_SPAN_ALLOWANCE
          : input.spanAllowance === null
            ? null
            : Math.max(0, Math.round(input.spanAllowance)),
        ...(lane.laneId ? [lane.laneId] : [input.projectId, lane.targetLang]),
      )
      .first<RunRow>()
    if (!row) throw new Error("insert returned no row")
    return { status: "ok", run: rowToRun(row) }
  } catch (err) {
    // Unique-index race: someone else created the active run between our
    // check and insert — report theirs.
    // The insert can also be rejected by a PRE-0151 `contextual_runs_active`,
    // which is keyed on the tag: a lane with no legacy tag then collides with
    // the former default lane's run even though their lane ids differ. Look
    // the racing run up by whichever column that index is keyed on, so the
    // caller gets `active_exists` rather than a raw database error.
    const activeKey = await liveLaneKey(db, "contextual_runs_active")
    const racing = await db
      .prepare(
        `SELECT id FROM contextual_runs
          WHERE project_id = ? AND file_id = ? AND ${activeKey} = ?
            AND status IN (${activePlaceholders})
          LIMIT 1`,
      )
      .bind(
        input.projectId,
        input.fileId,
        activeKey === "lane_id" ? lane.laneId : lane.targetLang,
        ...ACTIVE_STATUSES,
      )
      .first<{ id: string }>()
    if (racing) return { status: "active_exists", runId: racing.id }
    throw err
  }
}

export async function getRun(db: AquillaDb, id: string): Promise<ContextualRun | null> {
  const row = await db
    .prepare(`SELECT ${RUN_COLS} FROM contextual_runs WHERE id = ?`)
    .bind(id)
    .first<RunRow>()
  return row ? rowToRun(row) : null
}

export interface ContextualRunListItem extends ContextualRun {
  /** Review backlog attributable to this run only, never a file lifetime. */
  proposedDrafts: number
}

export interface ContextualRunListCursor {
  createdAt: string
  runId: string
}

export interface ListRunsInput extends LaneRef {
  fileId?: string
  limit?: number
  /** Review drill-down: only runs that still own proposed drafts. */
  proposedOnly?: boolean
  /** Keyset cursor from the preceding page. Both fields are required. */
  before?: ContextualRunListCursor
}

export interface ListRunsResult {
  runs: ContextualRunListItem[]
  truncated: boolean
  nextCursor: ContextualRunListCursor | null
}

/** Newest-first, bounded run history with a stable keyset cursor. The draft
 * count is joined by run id. `proposedOnly` without an explicit lane returns
 * every language that still has reviewable proposals. */
export async function listRuns(
  db: AquillaDb,
  projectId: string,
  input: ListRunsInput = {},
): Promise<ListRunsResult> {
  const where = ["project_id = ?"]
  const binds: unknown[] = [projectId]
  if (input.fileId) {
    where.push("file_id = ?")
    binds.push(input.fileId)
  }
  if (input.laneId !== undefined || input.targetLang !== undefined) {
    where.push("lane_id = ?")
    binds.push((await resolveLane(db, projectId, input)).laneId)
  }
  if (input.proposedOnly) {
    where.push(`EXISTS (
      SELECT 1 FROM contextual_drafts proposed
       WHERE proposed.project_id = contextual_runs.project_id
         AND proposed.run_id = contextual_runs.id
         AND proposed.status = 'proposed'
    )`)
  }
  if (input.before) {
    where.push("(created_at, id) < (?::timestamptz, ?)")
    binds.push(input.before.createdAt, input.before.runId)
  }
  const limit = Math.max(
    1,
    Math.min(
      CONTEXTUAL_RUN_LIST_MAX_LIMIT,
      Math.floor(input.limit ?? CONTEXTUAL_RUN_LIST_DEFAULT_LIMIT),
    ),
  )
  const { results } = await db
    .prepare(
      `SELECT ${RUN_COLS},
              (SELECT COUNT(*) FROM contextual_drafts d
                WHERE d.project_id = contextual_runs.project_id
                  AND d.run_id = contextual_runs.id
                  AND d.status = 'proposed') AS proposed_drafts
         FROM contextual_runs
        WHERE ${where.join(" AND ")}
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
    )
    .bind(...binds, limit + 1)
    .all<RunRow & { proposed_drafts: number }>()
  const truncated = results.length > limit
  const page = truncated ? results.slice(0, limit) : results
  const last = page.at(-1)
  return {
    runs: page.map((row) => ({ ...rowToRun(row), proposedDrafts: Number(row.proposed_drafts) })),
    truncated,
    nextCursor: truncated && last
      ? {
          // Production's timestamp parser preserves microseconds as a string;
          // retain that exact value in the keyset cursor instead of rounding.
          createdAt: last.created_at instanceof Date
            ? last.created_at.toISOString()
            : String(last.created_at),
          runId: last.id,
        }
      : null,
  }
}

/** The active (non-terminal) run for a (project, file, lane), if any. */
export async function getActiveRun(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  lane: LaneRef | string = "",
): Promise<ContextualRun | null> {
  const resolved = await resolveLane(db, projectId, laneRef(lane))
  const activePlaceholders = ACTIVE_STATUSES.map(() => "?").join(",")
  const row = await db
    .prepare(
      `SELECT ${RUN_COLS} FROM contextual_runs
        WHERE project_id = ? AND file_id = ? AND lane_id = ?
          AND status IN (${activePlaceholders})
        LIMIT 1`,
    )
    .bind(projectId, fileId, resolved.laneId, ...ACTIVE_STATUSES)
    .first<RunRow>()
  return row ? rowToRun(row) : null
}

export type TransitionResult =
  | { status: "ok"; run: ContextualRun }
  | { status: "not_found" }
  | { status: "invalid_state"; current: ContextualRunStatus }

const RUN_ERROR_MAX_CHARS = 2000
const REDACTED_RUN_ERROR = "Autopilot error details were redacted because they may contain a secret."

/** Raw provider exceptions can contain credentials, headers, or control
 * characters. Keep useful safe text, but never persist a secret-shaped error
 * into snapshots/activity-adjacent state. */
function sanitizeRunError(value: string | null | undefined): string | null {
  if (value == null) return null
  const collapsed = value
    // eslint-disable-next-line no-control-regex -- intentional control-char strip
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!collapsed) return null
  // detectSecret intentionally targets known credential formats. Historic
  // provider bodies can also contain opaque Authorization/Bearer material,
  // so fail closed on the generic HTTP credential shapes the inspector might
  // otherwise surface from rows written before provider-body suppression.
  if (
    detectSecret(collapsed)
    || /\bauthorization\s*:\s*(?:bearer|basic)\b/i.test(collapsed)
    || /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/i.test(collapsed)
  ) return REDACTED_RUN_ERROR
  return collapsed.slice(0, RUN_ERROR_MAX_CHARS)
}

/**
 * Guarded status transition: succeeds only when the run currently sits in one
 * of `from`. The losing side of a race matches zero rows and gets
 * `invalid_state` with the actual current status.
 */
export async function transitionRun(
  db: AquillaDb,
  runId: string,
  from: ContextualRunStatus[],
  to: ContextualRunStatus,
  lastError?: string,
  parkReason?: ContextualParkReason,
): Promise<TransitionResult> {
  if (from.length === 0) return { status: "not_found" }
  const placeholders = from.map(() => "?").join(",")
  const safeLastError = sanitizeRunError(lastError)
  // park_reason is owned by this one write so it can never disagree with
  // `status`: it is stamped on the way into `parked` and cleared on the way
  // back to `running`. Every other transition leaves it alone — a terminated
  // or failed run keeps naming why it was last parked, the same courtesy
  // `blocked_on_decision_id` gets above.
  const parkReasonSql =
    to === "parked" ? "?" : to === "running" ? "NULL" : "park_reason"
  const parkReasonBinding = to === "parked" ? [parkReason ?? "work_exhausted"] : []
  const row = await db
    .prepare(
      `UPDATE contextual_runs
          SET status = ?, last_error = COALESCE(?, last_error),
              park_reason = ${parkReasonSql}, updated_at = now()
        WHERE id = ? AND status IN (${placeholders})
        RETURNING ${RUN_COLS}`,
    )
    .bind(to, safeLastError, ...parkReasonBinding, runId, ...from)
    .first<RunRow>()
  if (row) return { status: "ok", run: rowToRun(row) }
  const current = await getRun(db, runId)
  if (!current) return { status: "not_found" }
  return { status: "invalid_state", current: current.status }
}

/** running → pausing (user asked; the tick loop confirms at the next span edge). */
export const requestPause = (db: AquillaDb, runId: string) =>
  transitionRun(db, runId, ["running"], "pausing")
/** pausing → paused — ONLY from pausing (the tick executor's acknowledgement). */
export const confirmPause = (db: AquillaDb, runId: string) =>
  transitionRun(db, runId, ["pausing"], "paused")
/** paused | parked → running (resume, or steering waking a parked run). */
export const resumeRun = (db: AquillaDb, runId: string) =>
  transitionRun(db, runId, ["paused", "parked"], "running")
/** Any active state → terminated (hard stop; terminal). */
export const terminateRun = (db: AquillaDb, runId: string) =>
  transitionRun(db, runId, [...ACTIVE_STATUSES], "terminated")
/** running → parked. `reason` distinguishes "the scope is finished" from
 *  "there is more, but it needs a human" (AQU-1300); steering can wake either. */
export const parkRun = (
  db: AquillaDb,
  runId: string,
  reason: ContextualParkReason = "work_exhausted",
) => transitionRun(db, runId, ["running"], "parked", undefined, reason)
/** Any active state → failed, recording the error. */
export const failRun = (db: AquillaDb, runId: string, error: string) =>
  transitionRun(db, runId, [...ACTIVE_STATUSES], "failed", error)

/**
 * Reflection bookkeeping (AQU-1302), deliberately kept OFF `RUN_COLS`.
 *
 * `reflected_at` / `reflected_done_spans` arrive with migration `0094`, which
 * this repo applies to Neon BY HAND — so there is always a window where the
 * code is deployed and the columns are not there yet. Every run read goes
 * through `RUN_COLS`, so selecting them there would turn that window into a
 * 500 on the run list and the pill: reflection is a bonus, and a bonus must
 * never be able to break the feature it decorates. Only the reflection step
 * reads them, through these two functions, and both fail soft.
 */
export interface ContextualRunReflection {
  /** When this run last reflected. NULL (never) means the caller falls back to
   *  the run's own `createdAt`, so a first reflection sees the whole run. */
  reflectedAt: string | null
  /** `doneSpans` as of that reflection. The "at least 2 passages since the
   *  last reflection" gate is a difference against this, so one passage that
   *  staged nine cells still counts as one passage. */
  reflectedDoneSpans: number
}

interface ReflectionRow {
  reflected_at: unknown
  reflected_done_spans: number | null
}

/** Read the watermark. `null` means the bookkeeping is unavailable (migration
 *  not applied yet), which the caller treats as "do not reflect this time" —
 *  never as "never reflected", which would re-propose the same notes. */
export async function getRunReflection(
  db: AquillaDb,
  runId: string,
): Promise<ContextualRunReflection | null> {
  try {
    const row = await db
      .prepare(
        `SELECT reflected_at, reflected_done_spans FROM contextual_runs WHERE id = ?`,
      )
      .bind(runId)
      .first<ReflectionRow>()
    if (!row) return null
    return {
      reflectedAt: row.reflected_at == null ? null : toIso(row.reflected_at),
      reflectedDoneSpans: Number(row.reflected_done_spans ?? 0),
    }
  } catch (err) {
    console.warn(`[contextual] reflection bookkeeping unavailable for run ${runId}:`, err)
    return null
  }
}

/**
 * Move the watermark forward. Called once a park's reflection has actually run
 * — whether it proposed notes or (just as validly) proposed none. Leaving it
 * where it was on a FAILED reflection is deliberate: the next park retries over
 * the same evidence rather than losing it.
 *
 * `reflected_done_spans` is written from the row itself, not from a caller's
 * snapshot, so a wave that landed between gathering the evidence and marking
 * cannot be skipped — it is simply counted toward the NEXT reflection.
 * Status is untouched: reflection is bookkeeping about a park, not a transition.
 */
export async function markRunReflected(db: AquillaDb, runId: string): Promise<boolean> {
  try {
    await db
      .prepare(
        `UPDATE contextual_runs
            SET reflected_at = now(), reflected_done_spans = done_spans
          WHERE id = ?`,
      )
      .bind(runId)
      .run()
    return true
  } catch (err) {
    console.warn(`[contextual] reflection watermark not written for run ${runId}:`, err)
    return false
  }
}

/** Block a live run on a decision (§4.5). `waiting` means "something left to
 *  do, but it needs a human" — distinct from `parked`, which means there is
 *  nothing left to do. Conflating them is how a blocked run silently looks
 *  finished. */
export async function blockRunOnDecision(
  db: AquillaDb,
  runId: string,
  decisionId: string,
): Promise<TransitionResult> {
  const row = await db
    .prepare(
      `UPDATE contextual_runs
          SET status = 'waiting', blocked_on_decision_id = ?, updated_at = now()
        WHERE id = ? AND status = 'running'
        RETURNING ${RUN_COLS}`,
    )
    .bind(decisionId, runId)
    .first<RunRow>()
  if (row) return { status: "ok", run: rowToRun(row) }
  const current = await getRun(db, runId)
  if (!current) return { status: "not_found" }
  return { status: "invalid_state", current: current.status }
}

/** Resume a waiting run. Reached two ways (§4.5): the decision was answered,
 *  or the next wake's sweep found it superseded. The second should be the
 *  common one. */
export async function unblockRun(db: AquillaDb, runId: string): Promise<TransitionResult> {
  const row = await db
    .prepare(
      `UPDATE contextual_runs
          SET status = 'running', blocked_on_decision_id = NULL,
              park_reason = NULL, updated_at = now()
        WHERE id = ? AND status = 'waiting'
        RETURNING ${RUN_COLS}`,
    )
    .bind(runId)
    .first<RunRow>()
  if (row) return { status: "ok", run: rowToRun(row) }
  const current = await getRun(db, runId)
  if (!current) return { status: "not_found" }
  return { status: "invalid_state", current: current.status }
}

export interface GrantSpanAllowanceInput {
  /** Spans to add. Ignored when `unlimited` is set. */
  spans: number
  /** Refuse to raise the allowance above this. Omit for no ceiling (the
   *  explicit Continue action, which the user asked for deliberately). */
  cap?: number
  /** Lift the budget entirely — the "translate the whole file/project" choice.
   *  Irreversible for the life of the run, by design: the user said do it all. */
  unlimited?: boolean
}

/**
 * Buy the run more spans (AQU-1300).
 *
 * The grant is a MAX, not a running total: two reviews landing in the same
 * instant must not stack into two extra passages beyond the cap, and a grant
 * that arrives while the run still has budget left is a no-op rather than an
 * accumulation. `cap` is what keeps incidental input (reviewing a backlog of
 * drafts) from silently buying an unattended run; an explicit Continue passes
 * no cap because the user asked for that batch in so many words.
 *
 * An already-unlimited run is never narrowed — `span_allowance IS NULL` stays
 * NULL — so a stray one-span grant cannot cancel "translate everything".
 */
export async function grantSpanAllowance(
  db: AquillaDb,
  runId: string,
  input: GrantSpanAllowanceInput,
): Promise<ContextualRun | null> {
  if (input.unlimited) {
    const row = await db
      .prepare(
        `UPDATE contextual_runs SET span_allowance = NULL, updated_at = now()
          WHERE id = ? RETURNING ${RUN_COLS}`,
      )
      .bind(runId)
      .first<RunRow>()
    return row ? rowToRun(row) : null
  }
  const spans = Math.max(0, Math.round(input.spans))
  if (spans === 0) return getRun(db, runId)
  // COALESCE(cap, granted) makes "no cap" fall through to the raw grant.
  const row = await db
    .prepare(
      `UPDATE contextual_runs
          SET span_allowance = CASE
                WHEN span_allowance IS NULL THEN NULL
                ELSE GREATEST(
                  span_allowance,
                  LEAST(span_allowance + ?, COALESCE(?::integer, span_allowance + ?))
                )
              END,
              updated_at = now()
        WHERE id = ?
        RETURNING ${RUN_COLS}`,
    )
    .bind(
      spans,
      input.cap == null ? null : Math.max(0, Math.round(input.cap)),
      spans,
      runId,
    )
    .first<RunRow>()
  return row ? rowToRun(row) : null
}

/** Persist the derived seed list (first tick). Sets total_spans. */
export async function setSpanCursor(
  db: AquillaDb,
  runId: string,
  cursor: SpanCursor,
): Promise<ContextualRun | null> {
  const row = await db
    .prepare(
      `UPDATE contextual_runs
          SET span_cursor = ?::jsonb, total_spans = ?, updated_at = now()
        WHERE id = ?
        RETURNING ${RUN_COLS}`,
    )
    .bind(cursor, cursor.seeds.length, runId)
    .first<RunRow>()
  return row ? rowToRun(row) : null
}

export interface WaveOutcomeInput {
  cursor: SpanCursor
  /** Spans in the wave that finished with staged work. */
  doneCount: number
  /** Spans in the wave that failed or staged nothing. */
  failedCount: number
  unitsUsed: number
  callsUsed: number
  lastError?: string | null
  steeringCursor?: string
  /** Spans the wave actually processed, debited from `span_allowance`
   *  (AQU-1300). Defaults to done+failed. Blocked spans did no work and must
   *  not be charged — the user paid for a passage, not for a question. */
  spansProcessed?: number
}

/** Record a WAVE's outcome: cursor advance + counters in ONE UPDATE, so a
 *  crash between "spans worked" and "cursor advanced" can only replay a wave,
 *  never skip one. Re-proposing a draft on the same cell is idempotent
 *  (insertDrafts supersedes), so a replay costs tokens, never correctness. */
export async function recordWaveOutcome(
  db: AquillaDb,
  runId: string,
  input: WaveOutcomeInput,
): Promise<ContextualRun | null> {
  const safeLastError = sanitizeRunError(input.lastError)
  const row = await db
    .prepare(
      `UPDATE contextual_runs
          SET span_cursor = ?::jsonb,
              total_spans = ?,
              done_spans = done_spans + ?,
              failed_spans = failed_spans + ?,
              units_spent = units_spent + ?,
              calls_spent = calls_spent + ?,
              last_error = ?,
              steering_cursor = COALESCE(?::timestamptz, steering_cursor),
              -- NULL (unlimited) stays NULL; GREATEST floors the budget at 0 so
              -- a replayed wave can never drive it negative and wrap the gate.
              span_allowance = CASE
                WHEN span_allowance IS NULL THEN NULL
                ELSE GREATEST(0, span_allowance - ?)
              END,
              updated_at = now()
        WHERE id = ?
        RETURNING ${RUN_COLS}`,
    )
    .bind(
      input.cursor,
      input.cursor.seeds.length,
      Math.max(0, Math.round(input.doneCount)),
      Math.max(0, Math.round(input.failedCount)),
      Math.max(0, Math.round(input.unitsUsed)),
      Math.max(0, Math.round(input.callsUsed)),
      safeLastError,
      input.steeringCursor ?? null,
      Math.max(
        0,
        Math.round(
          input.spansProcessed
            ?? Math.max(0, input.doneCount) + Math.max(0, input.failedCount),
        ),
      ),
      runId,
    )
    .first<RunRow>()
  return row ? rowToRun(row) : null
}

export interface SpanOutcomeInput {
  cursor: SpanCursor
  outcome: "done" | "failed"
  unitsUsed: number
  callsUsed: number
  lastError?: string | null
  steeringCursor?: string
}

/** Single-span form of {@link recordWaveOutcome} (a wave of one). */
export async function recordSpanOutcome(
  db: AquillaDb,
  runId: string,
  input: SpanOutcomeInput,
): Promise<ContextualRun | null> {
  const { outcome, ...rest } = input
  return recordWaveOutcome(db, runId, {
    ...rest,
    doneCount: outcome === "done" ? 1 : 0,
    failedCount: outcome === "failed" ? 1 : 0,
  })
}

/**
 * Heartbeat: prove a driver is alive without changing any run state.
 *
 * `updated_at` doubles as the driver lease — {@link claimStrandedRuns} only
 * adopts runs whose heartbeat has gone quiet, so a wave that legitimately
 * takes minutes must touch the row before it starts.
 */
export async function touchRun(db: AquillaDb, runId: string): Promise<void> {
  await db
    .prepare(`UPDATE contextual_runs SET updated_at = now() WHERE id = ? AND status = 'running'`)
    .bind(runId)
    .run()
}

// ──────────────────────────────────────────────────────────────────────────
// Steering
// ──────────────────────────────────────────────────────────────────────────

export interface AppendSteeringInput {
  projectId: string
  fileId?: string | null
  runId?: string | null
  kind: SteeringKind
  body: string
  createdBy?: string | null
}

export type AppendSteeringResult =
  | { status: "ok"; entry: SteeringEntry }
  | { status: "validation_failed"; message: string }

export async function appendSteering(
  db: AquillaDb,
  input: AppendSteeringInput,
): Promise<AppendSteeringResult> {
  const body = input.body.trim()
  if (!body) return { status: "validation_failed", message: "steering body is empty" }
  const bytes = new TextEncoder().encode(body).length
  if (bytes > STEERING_MAX_BYTES) {
    return {
      status: "validation_failed",
      message: `steering body is ${bytes} bytes — exceeds the ${STEERING_MAX_BYTES} byte limit`,
    }
  }
  const secret = detectSecret(body)
  if (secret) {
    return {
      status: "validation_failed",
      message: `steering body matched a forbidden secret pattern (${secret})`,
    }
  }
  const row = await db
    .prepare(
      `INSERT INTO contextual_steering (id, project_id, file_id, run_id, kind, body, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       RETURNING ${STEERING_COLS}`,
    )
    .bind(
      uuidv7(),
      input.projectId,
      input.fileId ?? null,
      input.runId ?? null,
      input.kind,
      body,
      input.createdBy ?? null,
    )
    .first<SteeringRow>()
  if (!row) return { status: "validation_failed", message: "failed to insert steering entry" }
  return { status: "ok", entry: rowToSteering(row) }
}

/** Unconsumed steering visible to a run: project-wide entries plus entries
 *  scoped to this file or this run, oldest first. */
export async function readUnconsumedSteering(
  db: AquillaDb,
  scope: { projectId: string; fileId: string; runId: string },
): Promise<SteeringEntry[]> {
  const { results } = await db
    .prepare(
      `SELECT ${STEERING_COLS} FROM contextual_steering
        WHERE project_id = ? AND consumed_at IS NULL
          AND (file_id IS NULL OR file_id = ?)
          AND (run_id IS NULL OR run_id = ?)
        ORDER BY created_at ASC`,
    )
    .bind(scope.projectId, scope.fileId, scope.runId)
    .all<SteeringRow>()
  return results.map(rowToSteering)
}

export async function markSteeringConsumed(db: AquillaDb, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const placeholders = ids.map(() => "?").join(",")
  await db
    .prepare(
      `UPDATE contextual_steering SET consumed_at = now()
        WHERE id IN (${placeholders}) AND consumed_at IS NULL`,
    )
    .bind(...ids)
    .run()
}

// ──────────────────────────────────────────────────────────────────────────
// Drafts
// ──────────────────────────────────────────────────────────────────────────

export interface InsertDraftsInput {
  runId: string
  projectId: string
  fileId: string
  sceneBriefId?: string | null
  drafts: {
    cellId: string
    text: string
    verdicts?: Record<string, string> | null
    provenance?: Record<string, unknown> | null
  }[]
}

/**
 * Stage span drafts. A new proposal supersedes any existing `proposed` row on
 * the same cell in the same language lane — the supersede UPDATE and the
 * INSERTs run in one atomic batch, so the partial UNIQUE
 * (contextual_drafts_live) never conflicts *within* this call. Sibling lanes
 * keep independent live proposals.
 *
 * Lane identity is copied from the owning run so a caller cannot stage a
 * French draft onto a Spanish run. ON CONFLICT closes the ACROSS-call race
 * that waves introduce: two spans in the same wave can overlap a cell. Last
 * writer wins the live proposal, which matches the supersede rule the serial
 * path already had.
 */
export async function insertDrafts(
  db: AquillaDb,
  input: InsertDraftsInput,
): Promise<ContextualDraft[]> {
  if (input.drafts.length === 0) return []
  const owner = await getRun(db, input.runId)
  if (
    !owner ||
    owner.projectId !== input.projectId ||
    owner.fileId !== input.fileId
  ) return []
  // AQU-1610: lane identity comes off the owning run's lane_id, never its tag.
  const laneId = owner.laneId
  const laneTag = owner.targetLang
  // The live-proposal index is keyed on lane_id after migration 0151 and on
  // the tag before it, and this statement has to name whichever exists.
  const liveKey = await liveLaneKey(db, "contextual_drafts_live")
  const liveValue = liveKey === "lane_id" ? laneId : laneTag
  const cellIds = input.drafts.map((d) => d.cellId)
  const placeholders = cellIds.map(() => "?").join(",")
  const stmts = [
    db
      .prepare(
        `UPDATE contextual_drafts SET status = 'superseded', reviewed_at = now()
          WHERE project_id = ? AND file_id = ? AND ${liveKey} = ?
            AND cell_id IN (${placeholders})
            AND status = 'proposed'`,
      )
      .bind(input.projectId, input.fileId, liveValue, ...cellIds),
    ...input.drafts.map((d) =>
      db
        .prepare(
          // AQU-1610: lane_id is bound from the owning run; the conflict
        // target is whichever column the live-proposal index is keyed on
        // (lane_id after migration 0151, the tag before it). `lane_id` is
        // re-set on conflict so that in the pre-0151 world, where the losing
        // row may belong to a sibling lane, the row ends up owned by the
        // writer whose text it now carries.
        `INSERT INTO contextual_drafts
              (id, run_id, project_id, file_id, cell_id, scene_brief_id, text, verdicts, provenance, lane_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?)
           ON CONFLICT (project_id, file_id, cell_id, ${liveKey}) WHERE status = 'proposed'
           DO UPDATE SET
             id = EXCLUDED.id,
             run_id = EXCLUDED.run_id,
             scene_brief_id = EXCLUDED.scene_brief_id,
             text = EXCLUDED.text,
             verdicts = EXCLUDED.verdicts,
             provenance = EXCLUDED.provenance,
             lane_id = EXCLUDED.lane_id,
             created_at = now()`,
        )
        .bind(
          uuidv7(),
          input.runId,
          input.projectId,
          input.fileId,
          d.cellId,
          input.sceneBriefId ?? null,
          d.text,
          d.verdicts ?? null,
          d.provenance ?? null,
          laneId,
        ),
    ),
  ]
  await db.batch(stmts)
  const { results } = await db
    .prepare(
      `SELECT ${DRAFT_COLS} FROM contextual_drafts
        WHERE project_id = ? AND file_id = ? AND lane_id = ? AND status = 'proposed'
          AND cell_id IN (${placeholders})`,
    )
    .bind(input.projectId, input.fileId, laneId, ...cellIds)
    .all<DraftRow>()
  return results.map(rowToDraft)
}

export async function listDrafts(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  status?: ContextualDraftStatus,
  lane: LaneRef | string = "",
): Promise<ContextualDraft[]> {
  const where = ["project_id = ?", "file_id = ?"]
  const binds: unknown[] = [projectId, fileId]
  if (status) {
    where.push("status = ?")
    binds.push(status)
  }
  where.push("lane_id = ?")
  binds.push((await resolveLane(db, projectId, laneRef(lane))).laneId)
  const { results } = await db
    .prepare(
      `SELECT ${DRAFT_COLS} FROM contextual_drafts
        WHERE ${where.join(" AND ")}
        ORDER BY created_at ASC`,
    )
    .bind(...binds)
    .all<DraftRow>()
  return results.map(rowToDraft)
}

/** Evidence produced by one run, across every draft status. The project
 * predicate is intentional even though run ids are globally unique: callers
 * cannot turn a guessed run id into a cross-tenant read. */
export async function listDraftsByRun(
  db: AquillaDb,
  projectId: string,
  runId: string,
  limit?: number,
): Promise<ContextualDraft[]> {
  const bounded =
    limit === undefined ? null : Math.max(1, Math.min(CONTEXTUAL_EVENT_LIST_LIMIT + 1, Math.floor(limit)))
  const statement =
    bounded === null
      ? db
          .prepare(
            `SELECT ${DRAFT_COLS} FROM contextual_drafts
              WHERE project_id = ? AND run_id = ?
              ORDER BY created_at ASC, id ASC`,
          )
          .bind(projectId, runId)
      : db
          .prepare(
            `SELECT *
               FROM (
                 SELECT ${DRAFT_COLS} FROM contextual_drafts
                  WHERE project_id = ? AND run_id = ?
                  ORDER BY created_at DESC, id DESC
                  LIMIT ?
               ) recent
              ORDER BY created_at ASC, id ASC`,
          )
          .bind(projectId, runId, bounded)
  const { results } = await statement.all<DraftRow>()
  return results.map(rowToDraft)
}

export interface ContextualDraftListCursor {
  createdAt: string
  draftId: string
}

export interface ListDraftPageByRunInput {
  limit?: number
  status?: ContextualDraftStatus
  /** Fetch evidence older than the oldest row on the preceding page. */
  before?: ContextualDraftListCursor
}

export interface ListDraftPageByRunResult {
  /** Latest matching page, returned in chronological order for evidence UI. */
  drafts: ContextualDraft[]
  truncated: boolean
  nextCursor: ContextualDraftListCursor | null
}

/** Bounded, status-aware run evidence. Unlike the compatibility helper above,
 * this always returns an explicit keyset cursor so a run with more than 500
 * review items remains completely reachable. */
export async function listDraftPageByRun(
  db: AquillaDb,
  projectId: string,
  runId: string,
  input: ListDraftPageByRunInput = {},
): Promise<ListDraftPageByRunResult> {
  const where = ["project_id = ?", "run_id = ?"]
  const binds: unknown[] = [projectId, runId]
  if (input.status) {
    where.push("status = ?")
    binds.push(input.status)
  }
  if (input.before) {
    where.push("(created_at, id) < (?::timestamptz, ?)")
    binds.push(input.before.createdAt, input.before.draftId)
  }
  const limit = Math.max(
    1,
    Math.min(CONTEXTUAL_EVENT_LIST_LIMIT, Math.floor(input.limit ?? CONTEXTUAL_EVENT_LIST_LIMIT)),
  )
  const { results } = await db
    .prepare(
      `SELECT *
         FROM (
           SELECT ${DRAFT_COLS} FROM contextual_drafts
            WHERE ${where.join(" AND ")}
            ORDER BY created_at DESC, id DESC
            LIMIT ?
         ) recent
        ORDER BY created_at ASC, id ASC`,
    )
    .bind(...binds, limit + 1)
    .all<DraftRow>()
  const truncated = results.length > limit
  // The inner query selected one extra OLD row; after the outer chronological
  // sort it sits first. Drop it so this page remains the latest N rows.
  const page = truncated ? results.slice(-limit) : results
  const oldest = page[0]
  return {
    drafts: page.map(rowToDraft),
    truncated,
    nextCursor: truncated && oldest
      ? {
          createdAt: oldest.created_at instanceof Date
            ? oldest.created_at.toISOString()
            : String(oldest.created_at),
          draftId: oldest.id,
        }
      : null,
  }
}

export type ReviewDraftResult =
  | { status: "ok"; draft: ContextualDraft }
  | { status: "already"; draft: ContextualDraft }
  | { status: "not_projected" }
  | { status: "not_found" }
  | { status: "invalid_state"; current: ContextualDraftStatus }

/** Review handshake retained for rejection and rolling clients. An `applied`
 * acknowledgement is accepted only after the exact draft text is already
 * authoritative in the owning run's lane; current clients let the winning
 * target projection perform that transition directly. */
export async function reviewDraft(
  db: AquillaDb,
  input: { id: string; action: "applied" | "rejected"; reviewedBy?: string | null },
): Promise<ReviewDraftResult> {
  const appliedProjectionGate = input.action === "applied"
    ? ` AND EXISTS (
          SELECT 1
            FROM cells target
           WHERE target.project_id = contextual_drafts.project_id
             AND target.file_id = contextual_drafts.file_id
             AND target.cell_id = contextual_drafts.cell_id
             AND target.side = 'target'
             AND target.lane_id = contextual_drafts.lane_id
             AND target.value = contextual_drafts.text
        )`
    : ""
  const row = await db
    .prepare(
      `UPDATE contextual_drafts
          SET status = ?, reviewed_at = now(), reviewed_by = ?
        WHERE id = ? AND status = 'proposed'${appliedProjectionGate}
        RETURNING ${DRAFT_COLS}`,
    )
    .bind(input.action, input.reviewedBy ?? null, input.id)
    .first<DraftRow>()
  if (row) return { status: "ok", draft: rowToDraft(row) }
  const current = await db
    .prepare(`SELECT ${DRAFT_COLS} FROM contextual_drafts WHERE id = ?`)
    .bind(input.id)
    .first<DraftRow>()
  if (!current) return { status: "not_found" }
  if (current.status === input.action) {
    // Idempotent retry: the first response may have been lost after the row
    // committed. Returning success lets the client converge without emitting
    // a duplicate review activity event.
    return { status: "already", draft: rowToDraft(current) }
  }
  if (input.action === "applied" && current.status === "proposed") {
    return { status: "not_projected" }
  }
  return { status: "invalid_state", current: current.status }
}

/**
 * Which of these cells already hold human (or previously-applied) target text.
 *
 * Called immediately before staging, as late as possible: the pipeline works
 * from a pairs snapshot taken at wave start, and a translator may well have
 * typed into one of these cells in the minute since. A draft is a proposal and
 * can never overwrite anything — but a proposal stacked on top of someone's
 * fresh work is noise they have to dismiss, and that is how a translator
 * learns to distrust the whole feature.
 */
export async function findOccupiedCells(
  db: AquillaDb,
  scope: { projectId: string; fileId: string; cellIds: string[] } & LaneRef,
): Promise<Set<string>> {
  if (scope.cellIds.length === 0) return new Set()
  const placeholders = scope.cellIds.map(() => "?").join(",")
  const scoped = scope.laneId !== undefined || scope.targetLang !== undefined
  const laneId = scoped ? (await resolveLane(db, scope.projectId, scope)).laneId : null
  const lanePredicate = scoped ? " AND lane_id = ?" : ""
  const { results } = await db
    .prepare(
      `SELECT cell_id FROM cells
        WHERE project_id = ? AND file_id = ? AND side = 'target'
          AND cell_id IN (${placeholders})
          AND COALESCE(value, '') <> ''${lanePredicate}`,
    )
    .bind(
      scope.projectId,
      scope.fileId,
      ...scope.cellIds,
      ...(scoped ? [laneId] : []),
    )
    .all<{ cell_id: string }>()
  return new Set(results.map((r) => r.cell_id))
}

/** Live proposals from an earlier run reserve their cells for human review.
 * A recovery run may fill the missing siblings, but must not silently
 * supersede work the user has not reviewed yet. Proposals owned by the current
 * run are excluded from this reservation so explicit refresh remains valid. */
export async function findProposedCellsFromOtherRuns(
  db: AquillaDb,
  scope: { projectId: string; fileId: string; runId: string } & LaneRef,
): Promise<Set<string>> {
  const { laneId } = await resolveLane(db, scope.projectId, scope)
  const { results } = await db
    .prepare(
      `SELECT cell_id FROM contextual_drafts
        WHERE project_id = ? AND file_id = ? AND status = 'proposed'
          AND run_id <> ?
          AND lane_id = ?`,
    )
    .bind(scope.projectId, scope.fileId, scope.runId, laneId)
    .all<{ cell_id: string }>()
  return new Set(results.map((row) => row.cell_id))
}

// ──────────────────────────────────────────────────────────────────────────
// Per-user start throttle
// ──────────────────────────────────────────────────────────────────────────

/** Window the per-user autopilot start throttle counts over (AQU-1847). */
export const CONTEXTUAL_START_THROTTLE_WINDOW_SECONDS = 300
/** Starts one user may make inside that window, across every project they can
 *  reach. Sized for real use — a translator starting one project, noticing a
 *  brief is wrong, stopping and restarting a few times stays well under it —
 *  while refusing the loop that turns one account into platform-wide load.
 *
 *  This throttles STARTS, not runs: one project-wide start creates up to
 *  MAX_PROJECT_FILES runs and must count once. */
export const CONTEXTUAL_MAX_STARTS_PER_USER = 10

/** Starts this user made in the throttle window. A project-wide start shares
 *  one `scope_group` across its runs and so counts once; a single-file start
 *  has no scope group and is counted by its own run id.
 *
 *  Counted from the durable run rows rather than a side table so a restarted
 *  isolate, a second Worker, or a run started through any other surface is
 *  still visible to the throttle. */
export async function countRecentContextualStarts(
  db: AquillaDb,
  userId: number,
  windowSeconds = CONTEXTUAL_START_THROTTLE_WINDOW_SECONDS,
): Promise<number> {
  const seconds = Math.max(1, Math.min(86_400, Math.floor(windowSeconds)))
  const row = await db
    .prepare(
      `SELECT COUNT(DISTINCT COALESCE(NULLIF(scope_group, ''), id)) AS starts
         FROM contextual_runs
        WHERE role_snapshot->>'userId' = ?
          AND created_at > now() - make_interval(secs => ?)`,
    )
    .bind(String(Math.floor(userId)), seconds)
    .first<{ starts: number | string | null }>()
  return Number(row?.starts ?? 0)
}

// ──────────────────────────────────────────────────────────────────────────
// Cross-isolate project concurrency leases
// ──────────────────────────────────────────────────────────────────────────

interface ProjectLeaseRow {
  id: string
  project_id: string
  org_id: number | string | null
  run_id: string
  weight: number
  expires_at: unknown
}

function rowToProjectLease(row: ProjectLeaseRow): ContextualProjectLease {
  return {
    id: row.id,
    projectId: row.project_id,
    orgId: Number(row.org_id ?? 0),
    runId: row.run_id,
    weight: Number(row.weight),
    expiresAt: toIso(row.expires_at),
  }
}

export interface TryAcquireContextualProjectLeaseInput {
  projectId: string
  runId: string
  /** Billing workspace this project belongs to; 0 when it has none. Every
   *  unowned project shares the org-0 bucket on purpose — nothing should be
   *  able to opt out of the org ceiling by having no billing workspace. */
  orgId: number
  /** Maximum aggregate wave width permitted for this project. */
  limit: number
  /** Maximum aggregate wave width permitted across every project in this org
   *  (AQU-1847). One tenant with ten projects must not be able to consume the
   *  shared provider key by multiplying per-project ceilings. */
  orgLimit: number
  /** Maximum aggregate wave width permitted platform-wide (AQU-1847). Sized
   *  BELOW the provider's real ceiling so interactive, user-facing calls —
   *  which take no lease — always have headroom behind background autopilot. */
  globalLimit: number
  /** Maximum span width this runOneTick call may execute. */
  weight: number
  leaseSeconds?: number
}

/** Serialization point for the capacity decision. A per-project row lock was
 * enough while the only ceiling was per-project; the org and platform ceilings
 * (AQU-1847) sum across projects, so two acquirers in different projects would
 * otherwise both read the same global total and both insert over it. One fixed
 * advisory key is held for a single statement + commit, so it costs no more
 * lock wait than the old project row did — and it is taken in the same round
 * trip as the project existence check, so the statement count is unchanged. */
const CONTEXTUAL_CAPACITY_ADVISORY_KEY = 18470001

/** Autopilot capacity has three ceilings, checked together: this project, this
 * project's billing workspace, and the whole platform. Weight is span width,
 * which is NOT request count — a high-risk span fans its verifier panel out
 * three-wide, so in-flight requests run ~3x these numbers.
 *
 * Atomically reserve all three across Worker isolates: a module-local
 * semaphore cannot protect two Cloudflare isolates, and nothing below the
 * database can see another tenant's in-flight work at all. */
export async function tryAcquireContextualProjectLease(
  db: AquillaDb,
  input: TryAcquireContextualProjectLeaseInput,
): Promise<ContextualProjectLease | null> {
  if (!db.transaction) {
    throw new Error("contextual_project_lease_transaction_unavailable")
  }
  const limit = Math.max(1, Math.min(1000, Math.floor(input.limit)))
  // Each ceiling is at least as wide as the one inside it: a project limit
  // above its org's (or an org's above the platform's) is a misconfiguration
  // that would make the outer ceiling unreachable rather than binding.
  const orgLimit = Math.max(limit, Math.min(100_000, Math.floor(input.orgLimit)))
  const globalLimit = Math.max(orgLimit, Math.min(1_000_000, Math.floor(input.globalLimit)))
  const weight = Math.max(1, Math.min(limit, Math.floor(input.weight)))
  const orgId = Number.isFinite(input.orgId) ? Math.max(0, Math.floor(input.orgId)) : 0
  const leaseSeconds = Math.max(
    30,
    Math.min(3600, Math.floor(input.leaseSeconds ?? CONTEXTUAL_PROJECT_LEASE_SECONDS)),
  )
  return db.transaction(async (tx) => {
    const project = await tx
      .prepare(
        // Cast explicitly: pg_advisory_xact_lock is overloaded (bigint, and
        // int+int), and an untyped bind parameter leaves the resolution to the
        // driver's parameter typing rather than to this statement.
        `SELECT id, pg_advisory_xact_lock(?::bigint) AS capacity_lock
           FROM projects WHERE id = ?`,
      )
      .bind(CONTEXTUAL_CAPACITY_ADVISORY_KEY, input.projectId)
      .first<{ id: string }>()
    if (!project) return null

    // AQU-1005: GC + capacity check + conditional insert in ONE statement, so
    // the lock above spans a single round trip + commit instead of three
    // sequential Hyperdrive round trips (the old span queued lease acquirers
    // for 2.5s mean of pure lock wait). `live` excludes expired rows by
    // predicate — same-snapshot CTEs don't see gc's deletes and don't need to;
    // gc (a data-modifying CTE) always executes, even when the insert arm
    // returns nothing. GC is platform-wide now rather than project-scoped: the
    // global ceiling is only honest if every expired row anywhere is gone
    // before the sums are taken.
    const row = await tx
      .prepare(
        `WITH gc AS (
           DELETE FROM contextual_project_leases
            WHERE expires_at <= now()
         ), live AS (
           SELECT project_id, org_id, weight
             FROM contextual_project_leases
            WHERE expires_at > now()
         ), used AS (
           SELECT
             COALESCE(SUM(weight) FILTER (WHERE project_id = ?), 0) AS project_weight,
             COALESCE(SUM(weight) FILTER (WHERE org_id = ?), 0)     AS org_weight,
             COALESCE(SUM(weight), 0)                               AS global_weight
             FROM live
         )
         INSERT INTO contextual_project_leases
            (id, project_id, org_id, run_id, weight, expires_at)
         SELECT ?, ?, ?, ?, ?, now() + make_interval(secs => ?)
           FROM used
          WHERE used.project_weight + ? <= ?
            AND used.org_weight + ? <= ?
            AND used.global_weight + ? <= ?
         ON CONFLICT (run_id) DO NOTHING
         RETURNING id, project_id, org_id, run_id, weight, expires_at`,
      )
      .bind(
        input.projectId,
        orgId,
        uuidv7(),
        input.projectId,
        orgId,
        input.runId,
        weight,
        leaseSeconds,
        weight,
        limit,
        weight,
        orgLimit,
        weight,
        globalLimit,
      )
      .first<ProjectLeaseRow>()
    return row ? rowToProjectLease(row) : null
  })
}

/** Renew only a still-live lease. Once expiry has made capacity reusable, a
 * late owner may not resurrect its row and overlap the replacement owner. */
export async function renewContextualProjectLease(
  db: AquillaDb,
  lease: Pick<ContextualProjectLease, "id" | "projectId" | "runId">,
  leaseSeconds = CONTEXTUAL_PROJECT_LEASE_SECONDS,
): Promise<boolean> {
  const boundedSeconds = Math.max(30, Math.min(3600, Math.floor(leaseSeconds)))
  const row = await db
    .prepare(
      `UPDATE contextual_project_leases
          SET expires_at = now() + make_interval(secs => ?)
        WHERE id = ? AND project_id = ? AND run_id = ? AND expires_at > now()
        RETURNING id`,
    )
    .bind(boundedSeconds, lease.id, lease.projectId, lease.runId)
    .first<{ id: string }>()
  return row?.id === lease.id
}

export async function releaseContextualProjectLease(
  db: AquillaDb,
  lease: Pick<ContextualProjectLease, "id" | "projectId" | "runId">,
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM contextual_project_leases
        WHERE id = ? AND project_id = ? AND run_id = ?`,
    )
    .bind(lease.id, lease.projectId, lease.runId)
    .run()
}

// ──────────────────────────────────────────────────────────────────────────
// Driver recovery
// ──────────────────────────────────────────────────────────────────────────

/** How long a 'running' run may go without a heartbeat before the sweeper
 *  treats its driver as dead. Comfortably longer than the slowest wave. */
export const DRIVER_STALE_SECONDS = 300

/**
 * Adopt runs whose driver is gone, returning the ones this caller now owns.
 *
 * Two strandings, both previously terminal:
 *   - `running` with a quiet heartbeat — the Worker request that owned the
 *     self-tick loop ended (eviction, deploy, an uncaught throw past the
 *     handler). `resumeRun` refuses a 'running' run, so nothing could restart
 *     it and the pill span forever.
 *   - `parked` with spans still on the cursor — the loop hit its wave cap and
 *     parked deliberately. Waking it is how a file larger than one loop's cap
 *     finishes without the user clicking anything.
 *
 * The UPDATE is the claim: exactly one sweeper can win a given row per pass,
 * because the guard requires the stale heartbeat it then overwrites.
 */
export async function claimStrandedRuns(
  db: AquillaDb,
  limit = 10,
  staleSeconds: number = DRIVER_STALE_SECONDS,
): Promise<ContextualRun[]> {
  const { results } = await db
    .prepare(
      `UPDATE contextual_runs SET status = 'running', updated_at = now()
        WHERE id IN (
          SELECT id FROM contextual_runs
           WHERE updated_at < now() - make_interval(secs => ?)
             AND (
               status = 'running'
               OR (status = 'parked'
                   AND span_cursor IS NOT NULL
                   AND (span_cursor ->> 'nextIndex')::int
                       < jsonb_array_length(span_cursor -> 'seeds'))
             )
           ORDER BY updated_at ASC
           LIMIT ?
        )
        RETURNING ${RUN_COLS}`,
    )
    .bind(staleSeconds, Math.max(1, Math.min(100, limit)))
    .all<RunRow>()
  return results.map(rowToRun)
}

// ──────────────────────────────────────────────────────────────────────────
// Project-wide fan-out
// ──────────────────────────────────────────────────────────────────────────

/** Key/value catalogs have no discourse to construe. IDML is also excluded:
 * its protected-anchor commit contract needs structured HTML that the current
 * contextual draft artifact does not carry. Mirrors the SPA predicate. */
const NON_DISCOURSE_KINDS = ["json", "po", "properties", "idml"]
/** Tabular files qualify only when they carry canonical Scripture refs
 *  (the SPA's `fileHasSections` test, expressed in SQL). */
const TABULAR_KINDS = new Set(["csv", "tsv", "xlsx"])

export interface AutopilotCandidateFile {
  fileId: string
  name: string
  kind: string
  untranslatedCells: number
}

export interface ActiveAutopilotRunFile {
  fileId: string
  runId: string
  status: Extract<ContextualRunStatus, "running" | "pausing" | "paused" | "parked" | "waiting">
  workQueued: boolean
}

/** Active files in THIS lane are still candidates (their staged drafts have
 * not changed target cells), but a project fan-out must not let them consume
 * its bounded batch. The active partial index makes this one row per file.
 *
 * AQU-935: the lane is a parameter rather than a hardcoded `''`. A run in the
 * Burmese lane says nothing about whether the Thai lane is free — conflating
 * them made a second lane's project-wide start report every file as "already
 * running" and start nothing at all. `''` (the project default lane) remains
 * the default argument, so a single-language project is unchanged.
 */
export async function listActiveAutopilotRunFiles(
  db: AquillaDb,
  projectId: string,
  lane: LaneRef | string = "",
): Promise<ActiveAutopilotRunFile[]> {
  const { laneId } = await resolveLane(db, projectId, laneRef(lane))
  const activePlaceholders = ACTIVE_STATUSES.map(() => "?").join(",")
  const { results } = await db
    .prepare(
      `SELECT file_id, id, status,
              (status = 'parked' AND done_spans + failed_spans < total_spans) AS work_queued
         FROM contextual_runs
        WHERE project_id = ? AND lane_id = ?
          AND status IN (${activePlaceholders})
        ORDER BY file_id ASC`,
    )
    .bind(projectId, laneId, ...ACTIVE_STATUSES)
    .all<{
      file_id: string
      id: string
      status: ActiveAutopilotRunFile["status"]
      work_queued: boolean
    }>()
  return results.map((row) => ({
    fileId: row.file_id,
    runId: row.id,
    status: row.status,
    workQueued: row.work_queued === true,
  }))
}

/**
 * Discourse files in this project with work left. Never-started files sort
 * ahead of retryable terminal files; retries then use least-recent attempt
 * first. A repeatedly failing high-volume file therefore cannot monopolize
 * every bounded project batch; work size only orders equal-attempt tiers.
 *
 * This is the unit that makes fan-out worth its overhead: one file is a chain
 * of spans, but a project is dozens of files that share nothing at all — no
 * briefs, no cells, no ordering. Whole books can run at once.
 *
 * AQU-935: "work left" is a question about ONE lane. The source side is always
 * lane `''` — source cells have no target language — but the target side and
 * the least-recent-attempt ordering must both read the lane being started, or
 * a second lane inherits the default lane's progress and Autopilot declares a
 * wholly untranslated language already finished.
 */
export async function listAutopilotCandidateFiles(
  db: AquillaDb,
  projectId: string,
  lane: LaneRef | string = "",
): Promise<AutopilotCandidateFile[]> {
  const { laneId } = await resolveLane(db, projectId, laneRef(lane))
  const placeholders = NON_DISCOURSE_KINDS.map(() => "?").join(",")
  const { results } = await db
    .prepare(
      `WITH work AS (
       SELECT f.id, f.project_id, f.name, COALESCE(f.kind, '') AS kind,
              COUNT(*) FILTER (WHERE COALESCE(t.value, '') = '') AS untranslated,
              BOOL_OR(s.canonical_ref IS NOT NULL) AS has_refs
         FROM files f
         JOIN cells s
           ON s.project_id = f.project_id AND s.file_id = f.id
          AND s.side = 'source'
         LEFT JOIN cells t
           ON t.project_id = s.project_id AND t.file_id = s.file_id
          AND t.cell_id = s.cell_id AND t.side = 'target' AND t.lane_id = ?
        WHERE f.project_id = ? AND f.deleted_at IS NULL AND NOT f.source_virtual
          AND COALESCE(f.kind, '') NOT IN (${placeholders})
        GROUP BY f.id, f.project_id, f.name, f.kind
       UNION ALL
       -- AQU-2459: a virtual file's source text is in R2, so it has at most a
       -- few source rows here. Its counts are already on its progress rows, and
       -- reading them saves loading every file's manifest. A lane added since
       -- the import has no progress row yet: nothing is written in it, so the
       -- whole file is left.
       SELECT f.id, f.project_id, f.name, COALESCE(f.kind, '') AS kind,
              COALESCE(p.total_count - p.filled_count, f.cell_count) AS untranslated,
              EXISTS (SELECT 1 FROM file_section_progress r
                       WHERE r.project_id = f.project_id AND r.file_id = f.id
                         -- 't:' sections are minutes of a recording, not references.
                         AND r.scope = 'section' AND r.section_key NOT LIKE 't:%') AS has_refs
         FROM files f
         LEFT JOIN file_section_progress p
           ON p.project_id = f.project_id AND p.file_id = f.id
          AND p.scope = 'file' AND p.section_key = '' AND p.lane_id = ?
        WHERE f.project_id = ? AND f.deleted_at IS NULL AND f.source_virtual
          AND COALESCE(f.kind, '') NOT IN (${placeholders})
       )
       SELECT w.id, w.name, w.kind, w.untranslated, w.has_refs
         FROM work w
        WHERE w.untranslated > 0
        ORDER BY (
                   SELECT MAX(prior.created_at) FROM contextual_runs prior
                    WHERE prior.project_id = w.project_id
                      AND prior.file_id = w.id
                      AND prior.lane_id = ?
                 ) ASC NULLS FIRST,
                 w.untranslated DESC,
                 w.id ASC`,
    )
    .bind(
      laneId, projectId, ...NON_DISCOURSE_KINDS,
      laneId, projectId, ...NON_DISCOURSE_KINDS,
      laneId,
    )
    .all<{ id: string; name: string; kind: string; untranslated: number; has_refs: boolean | null }>()

  return results
    .filter((r) => !TABULAR_KINDS.has(r.kind) || r.has_refs === true)
    .map((r) => ({
      fileId: r.id,
      name: r.name,
      kind: r.kind,
      untranslatedCells: Number(r.untranslated),
    }))
}

// ──────────────────────────────────────────────────────────────────────────
// Project-level rollup (PM observability)
// ──────────────────────────────────────────────────────────────────────────

export interface ProjectAutopilotFileRow {
  fileId: string
  /** Lane identity (`lanes.id`): the same file may have independent
   *  target-language runs, one row per lane (AQU-1610). */
  laneId: string
  /** The lane's legacy tag; never a key (AQU-1611). */
  targetLang: string
  runId: string
  status: ContextualRunStatus
  doneSpans: number
  totalSpans: number
  failedSpans: number
  unitsSpent: number
  proposedDrafts: number
  appliedDrafts: number
  updatedAt: string
  lastError: string | null
  /** The span of this run's most recently staged proposal — the passage the
   *  run got to before it parked (AQU-1301). Null when nothing is pending. */
  currentSpanId: string | null
  /** Human passage reference for `currentSpanId`, from the run's own event log
   *  (no cell load: the overview is polled project-wide). Null when the run
   *  never logged a label for that span. */
  currentSpanLabel: string | null
  /** Proposed drafts belonging to `currentSpanId`. The rest of
   *  `proposedDrafts` is backlog behind it. */
  currentSpanDrafts: number
  /** Why this file's newest run parked (AQU-1300); null on any other status. */
  parkReason: ContextualParkReason | null
}

export interface ProjectAutopilotSummary {
  files: ProjectAutopilotFileRow[]
  activeRuns: number
  doneSpans: number
  totalSpans: number
  failedSpans: number
  unitsSpent: number
  proposedDrafts: number
  appliedDrafts: number
  /** Drafts sitting in the passage each run parked on, summed across lanes.
   *  The actionable set; `proposedDrafts - currentSpanDrafts` is the backlog
   *  the reviewer opens on purpose rather than is handed (AQU-1301). */
  currentSpanDrafts: number
}

/**
 * One query per project for the overview: the newest run per file/language
 * lane plus draft counts attributable to that exact run. Project-level
 * backlog totals include every language lane so the compact review count and
 * `proposedOnly` drill-down cannot disagree.
 */
export async function getProjectAutopilotSummary(
  db: AquillaDb,
  projectId: string,
): Promise<ProjectAutopilotSummary> {
  const { results } = await db
    .prepare(
      `WITH newest AS (
         SELECT DISTINCT ON (file_id, lane_id)
                id, file_id, ${wireLegacyTagSql("contextual_runs")} AS target_lang, lane_id, status, done_spans, total_spans, failed_spans,
                units_spent, last_error, park_reason, updated_at
          FROM contextual_runs
         WHERE project_id = ?
          ORDER BY file_id, lane_id, created_at DESC, id DESC
       ),
       drafts_by_run AS MATERIALIZED (
         SELECT d.run_id,
                COUNT(*) FILTER (WHERE d.status = 'proposed') AS proposed,
                COUNT(*) FILTER (WHERE d.status = 'applied')  AS applied
           FROM contextual_drafts d
          WHERE d.project_id = ?
          GROUP BY d.run_id
       ),
       project_drafts AS (
         SELECT COALESCE(SUM(proposed), 0) AS proposed,
                COALESCE(SUM(applied), 0) AS applied
           FROM drafts_by_run
       ),
       -- AQU-1301: the passage each run parked on is its most recently staged
       -- proposal. A draft with no span in provenance buckets under '' — one
       -- unlabelled group, never silently merged into a labelled passage.
       parked_span AS MATERIALIZED (
         SELECT DISTINCT ON (d.run_id)
                d.run_id,
                COALESCE(d.provenance ->> 'spanId', '') AS span_id
           FROM contextual_drafts d
          WHERE d.project_id = ? AND d.status = 'proposed'
          ORDER BY d.run_id, d.created_at DESC, d.id DESC
       ),
       parked_counts AS (
         SELECT d.run_id, COUNT(*) AS drafts
           FROM contextual_drafts d
           JOIN parked_span s ON s.run_id = d.run_id
          WHERE d.project_id = ? AND d.status = 'proposed'
            AND COALESCE(d.provenance ->> 'spanId', '') = s.span_id
          GROUP BY d.run_id
       ),
       -- The human passage reference already lives in the run's event log, so
       -- the project-wide poll never loads a file's cells to render one.
       parked_labels AS (
         SELECT DISTINCT ON (e.run_id)
                e.run_id, e.span_label
           FROM contextual_run_events e
           JOIN parked_span s ON s.run_id = e.run_id AND s.span_id = e.span_id
          WHERE e.project_id = ? AND e.span_label IS NOT NULL
          ORDER BY e.run_id, e.created_at DESC, e.id DESC
       )
       SELECT n.*, COALESCE(d.proposed, 0) AS proposed,
              COALESCE(d.applied, 0) AS applied,
              COALESCE(p.proposed, 0) AS project_proposed,
              COALESCE(p.applied, 0) AS project_applied,
              s.span_id AS current_span_id,
              l.span_label AS current_span_label,
              COALESCE(c.drafts, 0) AS current_span_drafts
         FROM newest n
         LEFT JOIN drafts_by_run d ON d.run_id = n.id
         LEFT JOIN parked_span s ON s.run_id = n.id
         LEFT JOIN parked_counts c ON c.run_id = n.id
         LEFT JOIN parked_labels l ON l.run_id = n.id
         CROSS JOIN project_drafts p
        ORDER BY n.updated_at DESC, n.id DESC`,
    )
    .bind(projectId, projectId, projectId, projectId, projectId)
    .all<{
      id: string
      file_id: string
      target_lang: string
      lane_id: string
      status: ContextualRunStatus
      done_spans: number
      total_spans: number
      failed_spans: number
      units_spent: number
      last_error: string | null
      park_reason: string | null
      updated_at: unknown
      proposed: number
      applied: number
      project_proposed: number
      project_applied: number
      current_span_id: string | null
      current_span_label: string | null
      current_span_drafts: number
    }>()

  const files: ProjectAutopilotFileRow[] = results.map((r) => ({
    fileId: r.file_id,
    laneId: r.lane_id,
    targetLang: r.target_lang,
    runId: r.id,
    status: r.status,
    doneSpans: Number(r.done_spans),
    totalSpans: Number(r.total_spans),
    failedSpans: Number(r.failed_spans),
    unitsSpent: Number(r.units_spent),
    proposedDrafts: Number(r.proposed),
    appliedDrafts: Number(r.applied),
    updatedAt: toIso(r.updated_at),
    // Summary rows bypass rowToRun, so keep the same legacy-read privacy
    // boundary here as snapshots/activity.
    lastError: sanitizeRunError(r.last_error),
    // '' is the no-span bucket, not a span id — report it as absent.
    currentSpanId: r.current_span_id ? r.current_span_id : null,
    currentSpanLabel: r.current_span_label ?? null,
    currentSpanDrafts: Number(r.current_span_drafts ?? 0),
    // AQU-1300: a project-wide start fans out one run per file, and the
    // overview is where those are seen. Without the reason every parked file
    // reads "Idle" — including the ones holding for an answer.
    parkReason: parseParkReason(r.park_reason),
  }))

  const sum = (pick: (f: ProjectAutopilotFileRow) => number) =>
    files.reduce((n, f) => n + pick(f), 0)
  return {
    files,
    activeRuns: files.filter((f) => ACTIVE_STATUSES.includes(f.status)).length,
    doneSpans: sum((f) => f.doneSpans),
    totalSpans: sum((f) => f.totalSpans),
    failedSpans: sum((f) => f.failedSpans),
    unitsSpent: sum((f) => f.unitsSpent),
    proposedDrafts: Number(results[0]?.project_proposed ?? 0),
    appliedDrafts: Number(results[0]?.project_applied ?? 0),
    currentSpanDrafts: sum((f) => f.currentSpanDrafts),
  }
}

/** Draft counts by status for the editor pill's lane-scoped snapshot. */
export async function countDrafts(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  lane: LaneRef | string = "",
): Promise<Record<ContextualDraftStatus, number>> {
  const { laneId } = await resolveLane(db, projectId, laneRef(lane))
  const { results } = await db
    .prepare(
      `SELECT status, COUNT(*) AS n FROM contextual_drafts
        WHERE project_id = ? AND file_id = ? AND lane_id = ?
        GROUP BY status`,
    )
    .bind(projectId, fileId, laneId)
    .all<{ status: ContextualDraftStatus; n: number }>()
  const out: Record<ContextualDraftStatus, number> = {
    proposed: 0,
    applied: 0,
    rejected: 0,
    superseded: 0,
  }
  for (const r of results) out[r.status] = Number(r.n)
  return out
}

/** Draft counts attributable to one run. Project id remains in the predicate
 * so a guessed globally unique run id cannot become a cross-tenant oracle. */
export async function countDraftsByRun(
  db: AquillaDb,
  projectId: string,
  runId: string,
): Promise<Record<ContextualDraftStatus, number>> {
  const { results } = await db
    .prepare(
      `SELECT status, COUNT(*) AS n FROM contextual_drafts
        WHERE project_id = ? AND run_id = ?
        GROUP BY status`,
    )
    .bind(projectId, runId)
    .all<{ status: ContextualDraftStatus; n: number }>()
  const out: Record<ContextualDraftStatus, number> = {
    proposed: 0,
    applied: 0,
    rejected: 0,
    superseded: 0,
  }
  for (const r of results) out[r.status] = Number(r.n)
  return out
}
