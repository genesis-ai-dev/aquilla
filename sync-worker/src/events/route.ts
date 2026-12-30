// HTTP fetch handler for POST /events — the AD-2 event ingestion endpoint.
//
// For each event in the request body:
//   1. authorize() — JWT scope + role gate.
//   2. Idempotency: if an event with this id already exists, accept and skip.
//   3. Assign server_ts (Date.now()) and server_seq (per-project monotonic).
//   4. Evaluate the AD-2 first-child-of-parent guard. The event always
//      lands in `events` (so history can surface it); only the projection
//      writes are skipped for stale siblings.
//   5. Dispatch to the kind-specific handler to build SQL statements.
//   6. Batch-commit in BATCH_LIMIT chunks.
//   7. Broadcast realtime frames + projection.dirty messages.
//
// Auth: Authorization: Bearer <sync-token JWT> (same token used for WS upgrades).
//       Each event is authorized independently so a single bad event doesn't
//       tank the whole batch.
//
// Idempotent: event.id is a client-generated UUIDv7. The events INSERT uses
//   INSERT OR IGNORE, so replaying a batch with the same IDs is safe. The
//   parent-chain guard is naturally idempotent — replaying the winning
//   event sees its own row as the existing one and continues to win.

import type { RawEvent } from './types'
import type { RealtimeMessage, ProjectionTable } from './realtime'
import { authorize, type AuthorizedEvent } from './authorize'
import { stampToolProvenance } from './tool-provenance'
import { dispatchEvent, type DispatchOutcome } from './dispatch'
import { allocateSeqRange, buildBulkEventInsertStmt, buildSettleSeqRangeStmt, provenanceStmt } from './event-insert'
import {
  CELL_ROW_COLUMNS,
  mapCellRow,
  mapVirtualSourceRowToOut,
  type CellRowOut,
  type CellRowRaw,
} from './cell-row-serialize'
import {
  buildBulkContextualDraftReconcileStmt,
  buildBulkGatedTargetCellCommitStmt,
  buildBulkSourceCellCreateStmt,
  CHAIN_MUTATING_KINDS,
  fileCountersRecomputeStmt,
  isChainArbitrated,
  isChainMutatingKind,
  laneOfEvent,
  RESTORED_REMOVAL_SQL,
  type PersistedEvent,
} from './event-projection'
import {
  getVirtualFileHead,
  loadProjectVirtualSourceFiles,
  loadVirtualSourceCellHeads,
  loadVirtualSourceFile,
  type LoadedVirtualFile,
  type ManifestR2Bucket,
} from '../../../db/shared/virtual-source-store'
import { buildVirtualFileProgressStmts } from './virtual-progress'
import {
  buildBulkChainClaimStmt,
  GENESIS_PARENT_KEY,
  eventQualifiedParentKey,
  qualifyParentKeyBase,
  slotKey,
  type ChainSlot,
} from './chain-claims'
import { handleCellEvent } from './handlers/cell-events'
import { ensureBlankTargetBridgeStmt } from '../../../db/shared/lanes'
import { firstTargetLaneStmts } from '../../../db/shared/lane-grants'
import { buildFileProgressPushFrames } from './progress-push'
import { visibleLanesForRead } from './lane-read-wall'
import type { FileProgressPushFrame, RecomputedFile } from './progress-push'
import { broadcastRealtime } from './broadcast'
import type { BroadcastEnv } from './broadcast'
import { deferBestEffort } from './defer-best-effort'
import { checkProjectMembershipDetailed, type MembershipDetail } from './membership'
import { ROLE, isForeignCommentKind, requiredRoleForForeignComment, roleLabel } from './role-policy'
import { createCommentFloorsCache } from './comment-floors'
import { type EmailService } from '../notification-email'
import { dispatchCommentNotification } from '../side-effects/queue'
import type { SideEffectMessage } from '../side-effects/types'
import { collectLaneTouches, notifyLiveDownstreamsOfUpstreamChanges } from './link-notify'
import { loadJoinedCopies, joinedCopyRestoreReason, type JoinedInto } from './joined-copies'
import {
  coalesceFileCounterRecompute,
  type CounterImpact,
} from './counter-recompute-coalescer'
import {
  fileProgressRecomputeStmt,
  fullProgressRecomputeStmts,
  sectionsProgressRecomputeStmt,
} from './progress-projection'
import { effectiveMediaSettings } from './media-settings'
import { makeRequestCache } from './request-cache'
import type { WritePathSettings } from './write-path-settings'
import {
  buildImportValidationStmts,
  importValidationRefusal,
  isAiMarkedCommit,
  isValidatedOnImport,
  withoutImportValidation,
} from './import-validation'
import { dbFailureInfo, reportServerRejections } from './rejection-telemetry'
import { reportStaleSiblings } from './stale-sibling-telemetry'
import { loadOrgValidationDefaults, type OrgValidationDefaults } from '../../../db/shared/validation-threshold'
import { milestoneFloorLevel } from '../../../db/shared/milestone-floor'

// Max statements per batch() transaction — a conservative self-imposed cap (Postgres has no hard limit; keeps any single transaction bounded).
const BATCH_LIMIT = 100

// Max events accepted in a single request. The outbox flusher caps its own
// batches at 100 (src/lib/sync/outbox-flush.ts MAX_BATCH) — this is 5x
// headroom for legitimate traffic while stopping an oversized/malicious body
// from fanning out into an unbounded number of prefetch reads and Postgres
// batch() calls within one request/transaction against the shared Neon
// primary (via Hyperdrive) — long-running or connection-pool-exhausting
// transactions degrade every other project sharing it, not just this one.
const MAX_EVENTS_PER_REQUEST = 500

/**
 * Cell-content kinds whose `event.applied` frame carries `serverSeq` + the
 * cell's current projected `rows`: the chain-mutating kinds (create / commit /
 * delete / reorder on either side) plus the validation pair, which flips
 * `cells.validated` without advancing the chain head.
 */
function isEventAppliedRowsKind(kind: string): boolean {
  return (
    isChainMutatingKind(kind) ||
    kind === 'cell.validate' ||
    kind === 'cell.unvalidate' ||
    // AQU-1422: a hide/show changes the cell's projected rows without being
    // chain-mutating, so it has to be named here. Left out, the frame carries no
    // `rows` and every collaborator's client falls back to a by-ids refetch to
    // learn a row left the file — correct, but a round trip for a one-column
    // change we already have in hand.
    kind === 'source.cell.visibility.set' ||
    // AQU-1767 phase 2: a restore brings a cell's rows back, so collaborators
    // get them in the frame rather than a refetch.
    kind === 'source.cell.restore'
  )
}

/** Above this many distinct cells in one request, `rows` is omitted from every
 * frame (clients fall back to the by-ids refetch) — bounds the DO payload. */
export const EVENT_APPLIED_ROWS_MAX_CELLS = 200

function cellRowsKey(project: string, file: string, cell: string): string {
  return `${project}|${file}|${cell}`
}

/**
 * ONE query for the current projected rows of every cell touched by the
 * committed cell-content events. Returns null when nothing qualifies (no
 * SELECT runs) or when the request exceeded EVENT_APPLIED_ROWS_MAX_CELLS.
 * Rows for an event that lost its chain slot are still the cell's CURRENT
 * head — that is what the client should converge on.
 */
async function readEventAppliedRows(
  db: AquillaDb,
  entries: ReadonlyArray<{ eventFrame: { kind: string; project: string; file?: string; cell?: string } }>,
  r2?: ManifestR2Bucket,
): Promise<Map<string, CellRowOut[]> | null> {
  const slots = new Map<string, [string, string, string]>()
  for (const { eventFrame: f } of entries) {
    if (!f.file || !f.cell || !isEventAppliedRowsKind(f.kind)) continue
    slots.set(cellRowsKey(f.project, f.file, f.cell), [f.project, f.file, f.cell])
  }
  if (slots.size === 0) return null
  if (slots.size > EVENT_APPLIED_ROWS_MAX_CELLS) {
    console.warn(
      `[events/route] event.applied rows omitted: ${slots.size} cells > ${EVENT_APPLIED_ROWS_MAX_CELLS} cap`,
    )
    return null
  }
  const tuples = [...slots.values()]
  const placeholders = tuples.map(() => '(?, ?, ?)').join(', ')
  const out = new Map<string, CellRowOut[]>()
  try {
    const result = await db
      .prepare(
        `SELECT ${CELL_ROW_COLUMNS}, project_id, file_id FROM cells WHERE (project_id, file_id, cell_id) IN (${placeholders}) AND tombstoned_at IS NULL`,
      )
      .bind(...tuples.flat())
      .all<CellRowRaw & { project_id: string; file_id: string }>()
    for (const raw of result.results) {
      const key = cellRowsKey(raw.project_id, raw.file_id, raw.cell_id)
      const bucket = out.get(key)
      const mapped = mapCellRow(raw)
      if (bucket) bucket.push(mapped)
      else out.set(key, [mapped])
    }
    // AQU-2459 Phase B: a virtual source file has no `side = 'source'` row in
    // Postgres `cells` (unless manually edited). Without including the live
    // virtual source row here, `applied[].rows` would carry only the target
    // row and the client would drop the cell from the editor immediately on
    // commit!
    if (r2) {
      const missingSourceByFile = new Map<string, { projectId: string; fileId: string; cellIds: string[] }>()
      for (const [key, [projectId, fileId, cellId]] of slots) {
        const bucket = out.get(key)
        if (bucket?.some((r) => r.side === 'source')) continue
        const fk = `${projectId}\0${fileId}`
        let group = missingSourceByFile.get(fk)
        if (!group) {
          group = { projectId, fileId, cellIds: [] }
          missingSourceByFile.set(fk, group)
        }
        group.cellIds.push(cellId)
      }
      for (const { projectId, fileId, cellIds } of missingSourceByFile.values()) {
        const head = await getVirtualFileHead(db, projectId, fileId)
        if (!head) continue
        const vf = await loadVirtualSourceFile(db, r2, projectId, fileId, { head })
        if (!vf) continue
        for (const cellId of cellIds) {
          const vrow = vf.byCellId.get(cellId)
          if (!vrow) continue
          const key = cellRowsKey(projectId, fileId, cellId)
          const bucket = out.get(key)
          const mapped = mapVirtualSourceRowToOut(vrow)
          if (bucket) bucket.unshift(mapped)
          else out.set(key, [mapped])
        }
      }
    }
  } catch (err) {
    // Best-effort: without rows the client refetches exactly as before.
    console.warn('[events/route] event.applied rows read failed:', err)
    return null
  }
  return out
}

/** One `event.applied` frame — the DO broadcast body and the `applied[]`
 *  entry in the POST /events response share this exact shape. */
export interface AppliedFrame {
  t: 'event.applied'
  id: string
  kind: string
  project: string
  file?: string
  cell?: string
  by: string
  via?: 'external'
  serverSeq?: number
  rows?: CellRowOut[]
  /**
   * AQU-1832: this request also broadcast a `file.progress.pushed` frame for
   * this event's file, later in the same batch. Clients that understand it
   * skip the `/progress` refetch this frame used to trigger and wait the few
   * milliseconds for the numbers themselves. Absent from an older worker, and
   * absent whenever no fan-out happened at all, so absent always means
   * "refetch as before".
   */
  progressPushed?: boolean
}

function buildAppliedFrame(
  entry: {
    eventFrame: { id: string; kind: string; project: string; file?: string; cell?: string }
    author: string
    viaExternal?: boolean
    serverSeq: number
  },
  rowsByCell: Map<string, CellRowOut[]> | null,
  progressPushedFiles: ReadonlySet<string>,
): AppliedFrame {
  const frame = entry.eventFrame
  const carriesRows =
    frame.file !== undefined && frame.cell !== undefined && isEventAppliedRowsKind(frame.kind)
  return {
    t: 'event.applied',
    id: frame.id,
    kind: frame.kind,
    project: frame.project,
    ...(frame.file ? { file: frame.file } : {}),
    ...(frame.cell ? { cell: frame.cell } : {}),
    // Verified author — lets the author's own client skip the
    // "changed elsewhere" banner when its write bounces back.
    by: entry.author,
    // Agent-API channel marker — forces the credential owner's own
    // browser to treat the frame as remote (no local outbox write
    // exists to have already refetched). See PendingEntry.viaExternal.
    ...(entry.viaExternal ? { via: 'external' as const } : {}),
    // Additive: server_seq + current rows for cell-content events.
    // `rows` is omitted (not empty) when the request exceeded the
    // per-request cell cap — clients then refetch as before.
    ...(carriesRows ? { serverSeq: entry.serverSeq } : {}),
    ...(carriesRows && rowsByCell
      ? { rows: rowsByCell.get(cellRowsKey(frame.project, frame.file!, frame.cell!)) ?? [] }
      : {}),
    // AQU-1832: built into the SHARED frame so the author's `applied[]` and
    // the peers' broadcast stay byte-identical. The author is a peer of its
    // own write — the DO echoes every winning event back to its origin — so
    // the flag is as true on the HTTP copy as on the WS one.
    ...(frame.file && progressPushedFiles.has(`${frame.project}|${frame.file}`)
      ? { progressPushed: true as const }
      : {}),
  }
}

export interface EventsRouteEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  /** Optional — when present, successful DB commits broadcast Realtime frames. */
  FileSync?: DurableObjectNamespace
  /** Optional — when present, successful DB commits fan-out event.applied frames
   * to connected WebSocket clients via the per-project ProjectSync DO. */
  ProjectSync?: DurableObjectNamespace
  /** Optional — when present (deployed envs), outbound notification emails are
   * sent on comment.create via the Cloudflare Email Service `send_email` binding. */
  EMAIL?: EmailService
  EMAIL_FROM?: string
  /** AQU-1824 — when present (deployed envs), comment notifications are handed
   * to the side-effect queue instead of being sent inside this invocation.
   * Absent locally/e2e, where `dispatchCommentNotification` sends inline. */
  SIDE_EFFECTS?: Queue<SideEffectMessage>
  /** Base URL for deep links in notification emails (e.g. https://aquilla.app). */
  BASE_URL?: string
  /** AQU-1415: "1" turns the lane write wall on. Unset keeps additive scopes. */
  LANE_READ_WALL?: string
  /** AQU-2459 Phase B: R2 bucket holding revision manifests for virtual source files. */
  SNAPSHOTS?: R2Bucket
  /** PostHog Logs project token; unset (local dev, e2e) makes telemetry a no-op. */
  POSTHOG_KEY?: string
  POSTHOG_HOST?: string
}

interface AcceptedEntry {
  id: string
}

interface RejectedEntry {
  id: string
  status: number
  reason: string
}

interface StaleSourceEntry {
  id: string
  currentSourceEventId: string
}

/**
 * Stale-sibling response entry. Carries `fileId` and `cellId` (when known —
 * always set for chain-mutating cell events, which are the only events that
 * can be flagged stale) so the client can navigate the user from the
 * stale-sibling banner directly to the cell's history drawer.
 */
interface StaleEntry {
  id: string
  fileId: string | null
  cellId: string | null
}

// ── Request-scoped prefetches (PERF-2) ─────────────────────────────────────
// The per-event loop used to issue 1–3 serial SELECTs per event (idempotency,
// AD-2 chain pre-check, F5 source pin, foreign-comment ownership,
// self-validation last-editor) — ~2N+ Hyperdrive round-trips per flush. All
// of these reads see only state committed BEFORE this request (pending
// statements commit after the loop), so hoisting them into one batched
// SELECT per concern is semantics-preserving. The only window that moves is
// against concurrent EXTERNAL writers, which the pre-checks never arbitrated
// anyway — the in-transaction chain claim (chain-claims.ts) does.

/** Which of `ids` already exist in `events` — one SELECT per request. */
async function readExistingEventIds(
  db: AquillaDb,
  ids: ReadonlySet<string>,
): Promise<Set<string>> {
  const found = new Set<string>()
  if (ids.size === 0) return found
  const list = [...ids]
  const placeholders = list.map(() => '?').join(', ')
  const { results } = await db
    .prepare(`SELECT id FROM events WHERE id IN (${placeholders})`)
    .bind(...list)
    .all<{ id: string }>()
  for (const r of results) found.add(r.id)
  return found
}

/** A (project, file, cell) triple for the batched prefetches. */
interface CellKey {
  projectId: string
  fileId: string
  cellId: string
}

/**
 * AQU-2459 Phase B: the kinds whose projection UPDATEs the cell's
 * `side = 'source'` row, so on a virtual source file (no source rows until
 * one is touched) the row must be seeded from the manifest first. A character
 * (`cast.assign`, from a character sheet, a Dub taking its subtitles'
 * characters, or the cast picker) and a typed label (`cell.label.set`) write
 * that row too; without the seed they were accepted and then lost.
 */
export function seedsVirtualSourceRow(kind: string): boolean {
  if (kind.startsWith('source.cell.')) return kind !== 'source.cell.create'
  return (
    kind === 'cell.audio.attach' ||
    kind === 'cast.assign' ||
    kind === 'cell.label.set' ||
    // Timing edits write the source-side row too: without it a moved line
    // (or one lane's timing) on a freshly imported file is lost on reload.
    kind === 'cell.retime' ||
    kind === 'cell.lane.retime'
  )
}

function cellKeyOf(projectId: string, fileId: string, cellId: string): string {
  return `${projectId}\0${fileId}\0${cellId}`
}

/**
 * A (project, comment) pair for the batched author prefetch. AQU-1296: comment
 * ids are unique per project only, so the project is part of the identity.
 */
interface CommentKey {
  projectId: string
  commentId: string
}

/**
 * Batched equivalent of `isWinningChild` (event-projection.ts): the earliest
 * committed chain-mutating sibling per AD-2 slot, for every cell touched by
 * this request, in ONE SELECT. Keyed by `slotKey()` with the SAME side/lane-
 * qualified parent key the claim insert and isWinningChild use; a candidate
 * wins its slot iff the slot is absent or maps to the candidate's own id
 * (idempotent replay).
 *
 * Qualification runs in JS (payload is TEXT — no portable jsonb cast), so the
 * SQL window ranks within the UNQUALIFIED (cell, parent) slot and returns the
 * first 100 rows per slot for JS to split by side/lane — mirroring the
 * per-event isWinningChild's LIMIT 100. A truncated scan can only produce a
 * false "winner"; the atomic chain_claims gate remains authoritative for
 * in-flight races.
 *
 * Regression note: this prefetch originally kept the SQL's unqualified rn=1
 * winner, silently re-introducing the pre-AQU-538 arbitration for the whole
 * route — the second lane's first commit (or a source correction after a
 * target commit) shares its parent with an earlier sibling in another
 * namespace, lost the slot, and was dead-lettered as stale.
 */
async function prefetchChainWinners(
  db: AquillaDb,
  cells: readonly CellKey[],
): Promise<Map<string, string>> {
  const winners = new Map<string, string>()
  if (cells.length === 0) return winners

  const kindList = [...CHAIN_MUTATING_KINDS].map((k) => `'${k}'`).join(', ')
  const placeholders = cells.map(() => '(?, ?, ?)').join(', ')
  const binds: unknown[] = []
  for (const c of cells) binds.push(c.projectId, c.fileId, c.cellId)

  const { results } = await db
    .prepare(
      `SELECT id, project_id, file_id, cell_id, parent_key, kind, payload, server_seq FROM (
         SELECT id, project_id, file_id, cell_id, kind, payload, server_seq,
                COALESCE(parent_id, '${GENESIS_PARENT_KEY}') AS parent_key,
                ROW_NUMBER() OVER (
                  PARTITION BY project_id, file_id, cell_id,
                               COALESCE(parent_id, '${GENESIS_PARENT_KEY}')
                  ORDER BY server_seq ASC, id ASC
                ) AS rn
         FROM events
         WHERE kind IN (${kindList})
           AND (project_id, file_id, cell_id) IN (${placeholders})
           AND NOT ${RESTORED_REMOVAL_SQL}
       ) ranked
       WHERE rn <= 100`,
    )
    .bind(...binds)
    .all<{
      id: string
      project_id: string
      file_id: string
      cell_id: string
      parent_key: string
      kind: string
      payload: string
      server_seq: number
    }>()

  // Reduce to the earliest (server_seq, id) row per QUALIFIED slot. Rows
  // arrive grouped per unqualified slot but interleaved across slots, so the
  // min is tracked explicitly rather than relying on scan order.
  const best = new Map<string, { id: string; serverSeq: number }>()
  for (const r of results) {
    let payload: unknown = null
    try {
      payload = JSON.parse(r.payload)
    } catch {
      // Invalid historical payloads cannot qualify a named target lane, but
      // still arbitrate deterministically in their side/default namespace
      // (same policy as isWinningChild).
    }
    const key = slotKey({
      projectId: r.project_id,
      fileId: r.file_id,
      cellId: r.cell_id,
      parentKey: qualifyParentKeyBase(r.parent_key, r.kind, payload),
    })
    const prev = best.get(key)
    if (!prev || r.server_seq < prev.serverSeq || (r.server_seq === prev.serverSeq && r.id < prev.id)) {
      best.set(key, { id: r.id, serverSeq: r.server_seq })
    }
  }
  for (const [key, row] of best) winners.set(key, row.id)
  return winners
}

/** Key of one `cells` row's chain head: (project, file, cell, side, lane). */
function headKeyOf(
  projectId: string,
  fileId: string,
  cellId: string,
  kind: string,
  payload: unknown,
): string {
  const side = kind.startsWith('source.') ? 'source' : 'target'
  return `${cellKeyOf(projectId, fileId, cellId)}\0${side}\0${laneOfEvent(kind, payload)}`
}

/**
 * Current `cells.event_id` per (project, file, cell, side, lane) for every
 * cell touched by a chain-mutating event in this request, in ONE SELECT.
 * Keyed by `headKeyOf()`. Drives (a) the AQU-1154 head compare-and-swap
 * pre-check and (b) the two source-side checks a pinned target commit answers
 * (source side, lane ''): the F5 stale-source flag is advisory only — the
 * commit is accepted + projected regardless, the flag just drives the client's
 * "source changed" banner — but a pin whose source row is ABSENT is refused
 * outright (AQU-1068; see the per-event loop).
 */
async function prefetchCellHeads(
  db: AquillaDb,
  cells: readonly CellKey[],
): Promise<Map<string, string>> {
  const heads = new Map<string, string>()
  if (cells.length === 0) return heads

  const placeholders = cells.map(() => '(?, ?, ?)').join(', ')
  const binds: unknown[] = []
  for (const c of cells) binds.push(c.projectId, c.fileId, c.cellId)

  const { results } = await db
    .prepare(
      `SELECT project_id, file_id, cell_id, side, COALESCE((SELECT l.legacy_tag FROM public.lanes l WHERE l.project_id = cells.project_id AND l.id = cells.lane_id), '') AS target_lang, event_id FROM cells
       WHERE (project_id, file_id, cell_id) IN (${placeholders})`,
    )
    .bind(...binds)
    .all<{
      project_id: string
      file_id: string
      cell_id: string
      side: string
      target_lang: string
      event_id: string
    }>()

  for (const r of results) {
    heads.set(
      `${cellKeyOf(r.project_id, r.file_id, r.cell_id)}\0${r.side}\0${r.target_lang}`,
      r.event_id,
    )
  }
  return heads
}

/**
 * FRO-476 live-mode lock: which of `cells` are mirrored source rows
 * (`upstream_event_id IS NOT NULL`) in a project whose link is `live` —
 * these are read-only locally (edits belong upstream); `source.cell.commit`
 * on them is rejected below. Downstream-added cells (no upstream_event_id)
 * stay editable. One batched SELECT per request, joined to `projects` so a
 * clone-mode or unlinked project's cells are never locked even if they
 * happen to carry a stale upstream_event_id from a prior live link.
 */
async function prefetchLiveMirrorLocks(
  db: AquillaDb,
  cells: readonly CellKey[],
): Promise<Set<string>> {
  const locked = new Set<string>()
  if (cells.length === 0) return locked

  const placeholders = cells.map(() => '(?, ?, ?)').join(', ')
  const binds: unknown[] = []
  for (const c of cells) binds.push(c.projectId, c.fileId, c.cellId)

  const { results } = await db
    .prepare(
      `SELECT c.project_id, c.file_id, c.cell_id FROM cells c
       JOIN projects p ON p.id = c.project_id
       WHERE c.side = 'source'
         AND c.upstream_event_id IS NOT NULL
         AND p.source_link_mode = 'live'
         AND (c.project_id, c.file_id, c.cell_id) IN (${placeholders})`,
    )
    .bind(...binds)
    .all<{ project_id: string; file_id: string; cell_id: string }>()

  for (const r of results) {
    locked.add(cellKeyOf(r.project_id, r.file_id, r.cell_id))
  }
  return locked
}

/** Key for the comment-author map: comment ids are unique per project only. */
function commentKeyOf(projectId: string, commentId: string): string {
  return `${projectId}\0${commentId}`
}

/**
 * Author of each `comments` row named by `comments`, in ONE SELECT. Backs
 * the foreign-comment-ownership check (comment.edit/delete/resolve,
 * cell.unvalidate with targetUsername) that previously issued one SELECT
 * per event.
 *
 * AQU-1296: keyed and matched on (project_id, comment_id), never comment_id
 * alone. Comment ids collide across projects, so the old global lookup could
 * answer "who owns this comment?" with ANOTHER project's `author_id` — an
 * authorization decision made against a row the caller's event never touches.
 * It cut both ways: a stranger read as the author (mutation wrongly allowed at
 * commenter level) or the real author read as a stranger (their own edit
 * wrongly held to the maintainer floor).
 */
async function prefetchCommentAuthors(
  db: AquillaDb,
  comments: ReadonlyMap<string, CommentKey>,
): Promise<Map<string, string>> {
  const authors = new Map<string, string>()
  if (comments.size === 0) return authors
  const list = [...comments.values()]
  const placeholders = list.map(() => '(?, ?)').join(', ')
  const binds: unknown[] = []
  for (const c of list) binds.push(c.projectId, c.commentId)
  const { results } = await db
    .prepare(
      `SELECT project_id, comment_id, author_id FROM comments
       WHERE (project_id, comment_id) IN (${placeholders})`,
    )
    .bind(...binds)
    .all<{ project_id: string; comment_id: string; author_id: string }>()
  for (const r of results) authors.set(commentKeyOf(r.project_id, r.comment_id), r.author_id)
  return authors
}

/** A target cell in one lane — `cellKeyOf` plus the lane's tag ('' = default). */
function laneCellKeyOf(projectId: string, fileId: string, cellId: string, lane: string): string {
  return `${cellKeyOf(projectId, fileId, cellId)}\0${lane}`
}

/**
 * `last_editor` of each target cell in `cells`, in ONE SELECT. Backs the
 * FRO-189 self-validation check (cell.validate with allowSelfValidation
 * disabled) that previously issued one SELECT per event. Fetched for every
 * cell.validate candidate regardless of the project's allowSelfValidation
 * setting — a superset read is cheap and the setting isn't known until the
 * per-event loop reads readProjectSettings (memoized separately).
 *
 * AQU-1571: keyed per LANE. Every lane is its own target row, and keying by
 * cell alone kept whichever row the database returned last — so on a cell
 * translated in two lanes, validating one lane was judged against the other
 * lane's editor: a reviewer refused for somebody else's work, or let through
 * on their own, depending on row order. `heads` is every target head of these
 * cells, which the check treats as an edit the server knows.
 */
async function prefetchLastEditors(
  db: AquillaDb,
  cells: readonly CellKey[],
): Promise<{ editors: Map<string, string | null>; heads: Set<string> }> {
  const editors = new Map<string, string | null>()
  const heads = new Set<string>()
  if (cells.length === 0) return { editors, heads }

  const placeholders = cells.map(() => '(?, ?, ?)').join(', ')
  const binds: unknown[] = []
  for (const c of cells) binds.push(c.projectId, c.fileId, c.cellId)

  const { results } = await db
    .prepare(
      `SELECT project_id, file_id, cell_id, COALESCE((SELECT l.legacy_tag FROM public.lanes l WHERE l.project_id = cells.project_id AND l.id = cells.lane_id), '') AS target_lang, event_id, last_editor FROM cells
       WHERE side = 'target' AND (project_id, file_id, cell_id) IN (${placeholders})`,
    )
    .bind(...binds)
    .all<{
      project_id: string; file_id: string; cell_id: string
      target_lang: string | null; event_id: string | null; last_editor: string | null
    }>()

  for (const r of results) {
    editors.set(laneCellKeyOf(r.project_id, r.file_id, r.cell_id, r.target_lang ?? ''), r.last_editor)
    if (r.event_id) heads.add(r.event_id)
  }
  return { editors, heads }
}

interface TakeKey extends CellKey {
  audioId: string
}

// The separator is the `\0` ESCAPE, never a literal NUL character. A literal one
// here made grep treat this whole file as binary, which is how an AQU-1571
// audit concluded the validation gates below did not exist (they do).
const takeKeyOf = (projectId: string, fileId: string, cellId: string, audioId: string) =>
  `${projectId}\0${fileId}\0${cellId}\0${audioId}`

/**
 * AQU-490: who RECORDED each take a batch is about to validate, for the audio
 * self-validation check.
 *
 * The text twin above asks `cells.last_editor`, which a take has no equivalent
 * of. `cell_audio.event_id` cannot stand in either: the transcription re-attach
 * lands about 800ms after every recording and overwrites it, so a take would
 * name whoever last touched it — meaning a reviewer who trimmed somebody's
 * recording would become its recorder, and on a project with self-validation
 * off would then be refused permission to validate it. Hence the dedicated
 * `created_by` column, written fill-only and backfilled from the EARLIEST
 * attach event.
 *
 * A NULL recorder — a take whose attach event is gone, or one on a project the
 * rollout has not reached — is "unknown", never a match. It must not silently
 * equal the caller.
 *
 * AQU-1571: the take's stored `url` comes along, so a re-attach in the same
 * request that SWAPS the audio can be told from one that only refreshes it.
 */
interface StoredTake {
  createdBy: string | null
  url: string | null
}

async function prefetchTakeRecorders(
  db: AquillaDb,
  takes: readonly TakeKey[],
): Promise<Map<string, StoredTake>> {
  const recorders = new Map<string, StoredTake>()
  if (takes.length === 0) return recorders

  const placeholders = takes.map(() => '(?, ?, ?, ?)').join(', ')
  const binds: unknown[] = []
  for (const t of takes) binds.push(t.projectId, t.fileId, t.cellId, t.audioId)

  const { results } = await db
    .prepare(
      `SELECT project_id, file_id, cell_id, audio_id, created_by, url FROM cell_audio
       WHERE (project_id, file_id, cell_id, audio_id) IN (${placeholders})`,
    )
    .bind(...binds)
    .all<{
      project_id: string; file_id: string; cell_id: string
      audio_id: string; created_by: string | null; url: string | null
    }>()

  for (const r of results) {
    recorders.set(takeKeyOf(r.project_id, r.file_id, r.cell_id, r.audio_id), {
      createdBy: r.created_by,
      url: r.url,
    })
  }
  return recorders
}

export interface EventsWriteInternalOpts {
  /** Internal caller (commit.ts) skips post-commit counter/progress recompute
   *  on non-final chunks of a multi-chunk file apply so full-file progress is
   *  recomputed once per file instead of once per chunk. Never read from HTTP. */
  deferFileRecompute?: boolean
  /** Extra files that must be included in the post-commit recompute pass
   *  (e.g. final chunk after earlier deferred chunks, even if the final chunk
   *  had 0 accepted events). */
  extraRecomputeFiles?: ReadonlyArray<{ projectId: string; fileId: string }>
  /** Envelope written to `events.provenance` in the SAME transaction as the
   *  events, so a changeset's event is never readable without its origin. */
  provenance?: Record<string, unknown>
  /** Test seam: override delay (ms) between Postgres 40P01 deadlock retries. */
  deadlockRetryDelayMs?: number
}

/** Postgres SQLSTATE for `deadlock_detected`. */
const PG_DEADLOCK_CODE = '40P01'
/** Max retries per chunk on Postgres 40P01 (4 total attempts). */
const DEADLOCK_MAX_RETRIES = 3

async function buildFileCounterRecomputeStmts(
  db: AquillaDb,
  r2: ManifestR2Bucket | undefined,
  f: CounterImpact,
  recomputeTs: number,
): Promise<AquillaStatement[]> {
  const virtualStmts = await buildVirtualFileProgressStmts(db, r2, {
    projectId: f.projectId,
    fileId: f.fileId,
    updatedAt: recomputeTs,
  })
  if (virtualStmts) return virtualStmts
  const stmts: AquillaStatement[] = []
  stmts.push(fileCountersRecomputeStmt(db, f.projectId, f.fileId, recomputeTs))
  if (f.fullSections) {
    // A full rebuild supersedes any per-cell section recompute for the
    // same file, so the touched cell ids are deliberately dropped here.
    stmts.push(...fullProgressRecomputeStmts(db, f.projectId, f.fileId, recomputeTs))
  } else {
    stmts.push(fileProgressRecomputeStmt(db, f.projectId, f.fileId, recomputeTs))
    if (f.cellIds.size > 0) {
      stmts.push(
        sectionsProgressRecomputeStmt(db, f.projectId, f.fileId, recomputeTs, [...f.cellIds]),
      )
    }
  }
  return stmts
}

async function runFileCounterRecomputePass(
  db: AquillaDb,
  env: EventsRouteEnv,
  impacts: readonly CounterImpact[],
  committedCountForLog: number,
): Promise<Array<{ file: RecomputedFile; recomputeTs: number }>> {
  const runBatch = (stmts: AquillaStatement[]) =>
    db.batchPipelined ? db.batchPipelined(stmts) : db.batch(stmts)
  const recomputedFiles: Array<{ file: RecomputedFile; recomputeTs: number }> = []
  // Sequential, as the single all-files batch it replaced was: a wide
  // request must not open one transaction per file at once.
  for (const impact of impacts) {
    try {
      // AQU-1826: coalesced per file across requests. The pass that answers
      // us always starts after this impact was merged, so the counters are
      // still correct by the time the request responds.
      const pass = await coalesceFileCounterRecompute(impact, async (drained) => {
        const recomputeTs = Date.now()
        const stmts = await buildFileCounterRecomputeStmts(db, env.SNAPSHOTS, drained, recomputeTs)
        if (stmts.length === 0) return null
        await runBatch(stmts)
        return { recomputeTs, fullSections: drained.fullSections }
      })
      // AQU-1832: the pass may have drained other requests' cells along
      // with ours; the rows it stamped are fresher for them, not wrong,
      // and the client's revision guard orders them. `fullSections` is the
      // drained pass's — if any sharer moved section membership, every
      // section row was rewritten and the frame must say so (`complete`).
      if (pass) {
        recomputedFiles.push({
          file: { projectId: impact.projectId, fileId: impact.fileId, fullSections: pass.fullSections },
          recomputeTs: pass.recomputeTs,
        })
      }
    } catch (recomputeErr) {
      // AQU-1832: nothing was rewritten for this file, so nothing is
      // pushed for it — it was never added to `recomputedFiles`. A frame
      // built now would publish the PREVIOUS pass's numbers as this
      // commit's answer, and the client would stop asking for the right
      // ones. Clients fall back to the read, which is where the self-heal
      // below becomes visible.
      //
      // The events are committed; only the derived counters are behind.
      // Loud, because a silent miss here is a counter drift nobody can
      // trace back — but not fatal, and NOT reported as a rejection.
      console.error(
        `[events] file counter recompute failed after commit (${committedCountForLog} events accepted; counters self-heal on the next commit):`,
        recomputeErr,
      )
    }
  }
  return recomputedFiles
}

async function buildProgressPushFramesMap(
  db: AquillaDb,
  env: EventsRouteEnv,
  recomputedFiles: ReadonlyArray<{ file: RecomputedFile; recomputeTs: number }>,
): Promise<Map<string, FileProgressPushFrame[]>> {
  const pushFramesByFile = new Map<string, FileProgressPushFrame[]>()
  if (env.ProjectSync && env.SYNC_SECRET_KEY && recomputedFiles.length > 0) {
    const built = await Promise.all(
      recomputedFiles.map(({ file, recomputeTs }) =>
        buildFileProgressPushFrames(db, file, recomputeTs).catch((err) => {
          // Non-fatal by construction: without a frame the client refetches,
          // which is exactly the behaviour this replaces.
          console.warn('[events/route] progress push build failed:', err)
          return [] as FileProgressPushFrame[]
        }),
      ),
    )
    for (const frames of built) {
      if (frames.length === 0) continue
      pushFramesByFile.set(`${frames[0].project}|${frames[0].file}`, frames)
    }
  }
  return pushFramesByFile
}

async function fanOutProjectSyncMessages(
  env: EventsRouteEnv,
  byProject: ReadonlyMap<string, Array<AppliedFrame | FileProgressPushFrame>>,
  ctx: Pick<ExecutionContext, 'waitUntil'> | undefined,
): Promise<void> {
  if (!env.ProjectSync || !env.SYNC_SECRET_KEY || byProject.size === 0) return
  const doFanOut: Promise<void>[] = []
  for (const [project, messages] of byProject) {
    const id = env.ProjectSync.idFromName(project)
    const stub = env.ProjectSync.get(id)
    // PERF-8: ONE __broadcast subrequest per (project, request) — the
    // per-event fan-out burned ~1 subrequest per committed event against
    // the 1000/invocation cap. Single events keep the legacy one-message
    // body (an old DO instance mid-rolling-deploy still understands it);
    // larger batches use the additive broadcast.batch envelope, which the
    // DO unpacks into the same per-event WS frames clients already parse.
    const body = JSON.stringify(
      messages.length === 1 ? messages[0] : { t: 'broadcast.batch', messages },
    )
    doFanOut.push(
      stub.fetch('http://do.internal/__broadcast', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.SYNC_SECRET_KEY}`,
          'Content-Type': 'application/json',
        },
        body,
      }).then(async (res) => {
        if (!res.ok) console.warn(`[events/route] ProjectSync broadcast failed for ${project}: HTTP ${res.status}`)
      }).catch((err) => {
        console.warn('[events/route] ProjectSync broadcast error:', err)
      }),
    )
  }
  // AQU-1837: the subrequests above are ALREADY in flight (stub.fetch is
  // eager) — awaiting them is what used to cost the author. A busy project
  // DO queues this __broadcast behind its own work, and every save in the
  // project inherited that delay. The author's own result is complete at
  // this point (`applied[]` rides the HTTP response below) and a missed
  // peer broadcast is non-fatal by design, so let the fan-out settle after
  // the response instead of in front of it.
  await deferBestEffort(Promise.all(doFanOut), ctx, 'events/route ProjectSync fan-out')
}

/** Recompute file counters and push progress frames after an internal caller
 *  deferred recomputes on earlier chunks and then aborted partway. */
export async function recomputeFileCountersAfterPartialCommit(
  env: EventsRouteEnv,
  projectId: string,
  fileId: string,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<void> {
  if (!env.AQUILLA_PG) return
  const db = env.AQUILLA_PG
  const recomputedFiles = await runFileCounterRecomputePass(
    db,
    env,
    [{ projectId, fileId, fullSections: false, cellIds: new Set() }],
    0,
  )
  const pushFramesByFile = await buildProgressPushFramesMap(db, env, recomputedFiles)
  if (pushFramesByFile.size === 0) return
  const byProject = new Map<string, Array<AppliedFrame | FileProgressPushFrame>>()
  for (const frames of pushFramesByFile.values()) {
    for (const frame of frames) {
      const list = byProject.get(frame.project)
      if (list) list.push(frame)
      else byProject.set(frame.project, [frame])
    }
  }
  await fanOutProjectSyncMessages(env, byProject, ctx)
}

/**
 * POST /events
 *
 * Body: { events: RawEvent[] }
 *
 * Returns:
 *   {
 *     accepted: [{ id: string }],
 *     rejected: [{ id: string, status: number, reason: string }]
 *   }
 *
 * Returns null if the URL doesn't match (chainable in the fetch dispatcher).
 *
 * `ctx` is optional — when provided, notification emails for comment.create
 * events are fired via ctx.waitUntil so they never block the response.
 */
export async function handleEventsWriteRequest(
  request: Request,
  env: EventsRouteEnv,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
  internalOpts?: EventsWriteInternalOpts,
): Promise<Response | null> {
  // 1. URL match.
  const url = new URL(request.url)
  if (url.pathname !== '/events') return null

  // 2. Method must be POST.
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405 })
  }

  // 3. Env binding validation.
  if (!env.SYNC_SECRET_KEY) {
    return new Response('SYNC_SECRET_KEY not configured', { status: 500 })
  }
  if (!env.AQUILLA_PG) {
    return new Response('AQUILLA_PG binding not configured', { status: 500 })
  }

  const db = env.AQUILLA_PG

  // 4. Parse body.
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return new Response('invalid JSON body', { status: 400 })
  }

  if (
    typeof body !== 'object' ||
    body === null ||
    !('events' in body)
  ) {
    return new Response('body must be an object with an "events" key', { status: 400 })
  }

  const rawBody = body as Record<string, unknown>
  if (!Array.isArray(rawBody.events)) {
    return new Response('"events" must be an array', { status: 400 })
  }

  const rawEvents = rawBody.events as RawEvent[]

  if (rawEvents.length === 0) {
    return Response.json({ accepted: [], rejected: [] })
  }
  if (rawEvents.length > MAX_EVENTS_PER_REQUEST) {
    return Response.json(
      {
        error: `too many events in one request (${rawEvents.length} > ${MAX_EVENTS_PER_REQUEST})`,
      },
      { status: 413 },
    )
  }

  // 5. Token extraction.
  const authHeader = request.headers.get('Authorization') ?? ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null

  // Server time base — Date.now() incremented monotonically so two commits
  // in the same request can't share a server_ts. Server_seq is the
  // canonical ordering key, but human-readable timestamps still benefit
  // from monotonicity within a batch.
  let nextServerTs = Date.now()

  // AQU-1005: allocate every server_seq this request could need in ONE
  // autocommit statement, BEFORE any write transaction opens. The per-project
  // counter row lock is therefore held for microseconds instead of for the
  // whole event batch (the lock convoy), and the `seq_allocations` ledger row
  // fences readers' advertised `?since=` cursor below this block until it is
  // settled (or expires after PENDING_ALLOC_TTL_MS).
  //
  // Count comes from the RAW event list, deliberately: allocation must happen
  // before the async authorize/validate loop, so the block is an upper bound.
  // Events rejected or skipped as idempotent replays still consume their seq —
  // a gap, harmless by design (server_seq is an ordering key, not a count).
  //
  // Project: POST /events is SINGLE-PROJECT per request, and the guard in the
  // dispatch loop below is what makes that true. The project is taken from
  // the TOKEN CLAIMS of the first event that AUTHORIZES — never from the
  // request body — so a body naming someone else's project can neither bump
  // that tenant's counter nor plant a fence row in their ledger. Any later
  // event naming a different project is rejected before dispatch, so no event
  // is ever stamped with a seq from a foreign range.
  //
  // Allocation is therefore lazy: `requestProjectId` pins the single-project
  // guard on the first authorized event, while `allocateSeqRange` waits until
  // the first event that is not already a replay (AQU-3033), still before any
  // write transaction opens. Pure-replay requests allocate zero seqs.
  let requestProjectId: string | null = null
  let allocProjectId: string | null = null
  let seqBase = 0
  let seqOffset = 0

  const accepted: AcceptedEntry[] = []
  /** `event.applied`-shaped frames for every committed entry — built once,
   *  broadcast to peers AND returned to the author as `applied[]`. */
  const appliedFrames: AppliedFrame[] = []
  // AQU-730: a frame's `rows` is the cell's text in every lane. Peers get the
  // full frame through the DO, which drops `rows` per walled socket; the
  // author's own copy in this response drops it here. The author then
  // refetches by ids through the cells route, as it does when `rows` is
  // omitted for a large batch.
  let appliedRowsWalled = false
  const rejected: RejectedEntry[] = []
  // AQU-2549: read once per request, on the first file.restore.
  let joinedCopies: Map<string, JoinedInto> | undefined
  // Chain-mutating events that were accepted (logged) but did NOT advance
  // the projection — stale siblings. Keyed by event id so we can `has`-check
  // when assembling the response; the value carries enough context for the
  // client to navigate the user to the affected cell's history drawer.
  const staleEntries = new Map<string, StaleEntry>()
  const replayedCellEventIds = new Set<string>()
  // F5: target.cell.commit events whose sourceEventId pin is stale (source
  // has advanced since the translator last fetched). Accepted + projected
  // (LWW) but flagged so the client can surface a "source changed" banner.
  const staleSourceEntries: StaleSourceEntry[] = []

  // ── Per-event accumulation ─────────────────────────────────────────────

  interface BulkTargetCommitSpec {
    event: PersistedEvent<'target.cell.commit'>
    authed: AuthorizedEvent<'target.cell.commit'>
    payloadJson: string
    laneTag: string
    updateProjection: boolean
    chainSlot?: ChainSlot
  }

  interface PendingEntry {
    id: string
    stmtStart: number
    stmtCount: number
    eventInsertStmtIndex?: number
    eventFrame: Extract<RealtimeMessage, { t: 'event' }>
    /** `events.server_seq` assigned to this event (seqBase + slot). */
    serverSeq: number
    dirtyEntry?: { project: string; file: string; tables: Set<ProjectionTable> }
    /** Verified author (JWT claims, not the client-supplied event field) —
     * broadcast as `by` so clients can suppress own-write banners. */
    author: string
    /** True when the write arrived on the external Agent API channel
     * (token-bridge minted token, claims.src === 'external'). Broadcast as
     * `via: 'external'` so the credential owner's OWN browser does NOT
     * suppress the frame as an own-write echo — no outbox write happened
     * client-side, so skipping the refetch would hide the agent's commit
     * until a manual reload. Browser sync-tokens carry role-resolution
     * paths in `src` ('override' | 'group' | 'org' | 'creator' |
     * 'platform'), never 'external', so this is server-verified. */
    viaExternal: boolean
    /** AD-2 chain slot claimed by this event (chain-mutating winners of the
     * pre-check only) — read back after commit to flag in-flight losers. */
    chainSlot?: ChainSlot
    /** Index (relative to stmtStart) of the claim + head-CAS gated cells
     * write; 0 rows after commit means the event lost and is stale. */
    headStmtIndex?: number
    /** File whose counter recompute was deferred (QW-10) — coalesced to one
     * recompute per (file, chunk). */
    counterFile?: { projectId: string; fileId: string }
    /** Deferred bulk-coalescable `target.cell.commit` payload (assembled at
     * chunking time so multi-row writes collapse to ~3–4 statements). */
    bulkTargetCommit?: BulkTargetCommitSpec
  }

  const pendingStmts: AquillaStatement[] = []
  const pendingEntries: PendingEntry[] = []
  const seenEventIds = new Set<string>()

  // AQU-2143: files whose counter / progress recompute is owed by a REPLAY.
  //
  // An event whose id already exists takes the fast path below and produces no
  // pending entry, so it contributed nothing to the post-commit recompute. That
  // is exactly wrong for the batch this is a retry OF: the client aborts a slow
  // POST at its 15 s timeout, the worker's chunks commit anyway but its
  // recompute never runs, and every retry from then on is a pure replay. The
  // file's progress rows then keep their pre-burst values until some unrelated
  // single event lands on it — which on a finished bulk validate never happens.
  //
  // Recorded per file, like the committed impacts, and drained by the same
  // coalesced pass. The pass is a full-file aggregate scan, so re-running it
  // for a replay is idempotent: it cannot write a wrong answer, only a redundant
  // one. That is why no attempt is made to work out what the original event
  // projected — unknowable from the replay, and the alternative (doing nothing)
  // is the bug.
  const replayedCounterFiles = new Map<string, CounterImpact>()

  const recordReplayCounterImpact = (projectId: string, replayed: RawEvent): void => {
    if (!replayed.fileId) return
    const key = `${projectId}|${replayed.fileId}`
    let impact = replayedCounterFiles.get(key)
    if (!impact) {
      impact = { projectId, fileId: replayed.fileId, fullSections: false, cellIds: new Set() }
      replayedCounterFiles.set(key, impact)
    }
    if (typeof replayed.kind === 'string' && replayed.kind.startsWith('source.cell.')) {
      impact.fullSections = true
    } else if (replayed.cellId) {
      impact.cellIds.add(replayed.cellId)
    }
  }

  // PERF-2: collect the ids/cells the per-event pre-checks need and fetch
  // each concern in one batched SELECT up front (see the helpers above for
  // why this is semantics-preserving). Collection runs over raw, not-yet-
  // authorized events — a superset; prefetching for an event that authorize()
  // later rejects is a harmless read.
  const candidateIds = new Set<string>()
  const chainCells = new Map<string, CellKey>()
  const virtualSeedCells = new Map<string, CellKey>()
  const sourceCommitCells = new Map<string, CellKey>()
  const validateCells = new Map<string, CellKey>()
  // Replay checks and validation pins both need existence in the same event log.
  const eventIdsToRead = new Set<string>()
  const validateTakes = new Map<string, TakeKey>()
  /** Takes this request attaches, with the urls it attaches them under (see
   *  the cell.audio.attach note below). */
  const batchAttachedTakes = new Map<string, Set<string>>()
  // AQU-1296: keyed by (project, comment) — the same comment id in two
  // projects names two different rows, and the ownership check must read the
  // one belonging to the event's own project.
  const foreignComments = new Map<string, CommentKey>()
  for (const e of rawEvents) {
    if (typeof e.id === 'string') candidateIds.add(e.id)
    if (isForeignCommentKind(e.kind) && typeof e.projectId === 'string') {
      const p = e.payload as { commentId?: string } | undefined
      if (typeof p?.commentId === 'string') {
        foreignComments.set(commentKeyOf(e.projectId, p.commentId), {
          projectId: e.projectId,
          commentId: p.commentId,
        })
      }
    }
    if (
      typeof e.projectId !== 'string' ||
      typeof e.fileId !== 'string' ||
      typeof e.cellId !== 'string'
    ) {
      continue
    }
    const key = cellKeyOf(e.projectId, e.fileId, e.cellId)
    // target.cell.commit (the F5 source-pin check's kind) is chain-mutating,
    // so the head prefetch below also covers it.
    if (isChainMutatingKind(e.kind)) {
      chainCells.set(key, { projectId: e.projectId, fileId: e.fileId, cellId: e.cellId })
    }
    // AQU-2459 Phase B: non-chained source mutations (e.g. source.cell.visibility.set,
    // source.cell.metadata.patch, source.cell.reanchor, cell.audio.attach) still
    // UPDATE cells WHERE side = 'source' and must materialize a sparse overlay
    // row when the file is virtual.
    if (typeof e.kind === 'string' && seedsVirtualSourceRow(e.kind)) {
      virtualSeedCells.set(key, { projectId: e.projectId, fileId: e.fileId, cellId: e.cellId })
    }
    // FRO-476: local source.cell.commit is the kind the live-mode lock
    // rejects (see prefetchLiveMirrorLocks). source.cell.mirror is exempt —
    // it's how the lock's own content gets updated.
    if (e.kind === 'source.cell.commit') {
      sourceCommitCells.set(key, { projectId: e.projectId, fileId: e.fileId, cellId: e.cellId })
    }
    // FRO-189 self-validation check (see prefetchLastEditors) — fetched for
    // every candidate regardless of the project's allowSelfValidation
    // setting, which isn't known until the per-event loop below.
    if (e.kind === 'cell.validate') {
      validateCells.set(key, { projectId: e.projectId, fileId: e.fileId, cellId: e.cellId })
      const editEventId = (e.payload as { editEventId?: unknown } | undefined)?.editEventId
      if (typeof editEventId === 'string' && editEventId) eventIdsToRead.add(editEventId)
    }
    // AQU-490: the audio twin (see prefetchTakeRecorders), gathered on the
    // same terms — before the project's allowSelfValidationAudio setting is
    // known, because it is not known until the per-event loop below.
    if (e.kind === 'cell.audio.validate') {
      const audioId = (e.payload as { audioId?: unknown } | undefined)?.audioId
      if (typeof audioId === 'string' && audioId) {
        validateTakes.set(`${key}\u0000${audioId}`, {
          projectId: e.projectId, fileId: e.fileId, cellId: e.cellId, audioId,
        })
      }
    }
    // AQU-490: which takes this request ATTACHES. The prefetch below reads
    // cell_audio, which cannot know about a row this same request is about to
    // create — and that is exactly the recorder's own save: the modal enqueues
    // the attach and its auto-validation back to back with no server ack
    // between them, and the flusher posts them together. So the self-
    // validation gate was a no-op on the one path it exists to guard.
    // (Adversarial review, 2026-09-22.)
    //
    // AQU-1571: only WHICH takes, never `e.author`. That field is the client's
    // claim; the stored author (and so cell_audio.created_by) is the token's
    // username. Trusting it let a request attach its own take as "someone
    // else" and validate it in the same breath. Every event in one request is
    // authorized against the same bearer token, so a take attached here was
    // recorded by the caller — the self-validation check below reads it that
    // way. Collected before authorization and regardless of order, so a vote
    // placed AHEAD of its attach in the batch is caught too.
    if (e.kind === 'cell.audio.attach') {
      const p = e.payload as { audioId?: unknown; url?: unknown } | undefined
      if (typeof p?.audioId === 'string' && p.audioId) {
        const takeKey = `${key}\u0000${p.audioId}`
        const urls = batchAttachedTakes.get(takeKey) ?? new Set<string>()
        if (typeof p.url === 'string') urls.add(p.url)
        batchAttachedTakes.set(takeKey, urls)
      }
    }
  }
  for (const id of candidateIds) eventIdsToRead.add(id)
  const headLookupCells =
    virtualSeedCells.size === 0
      ? [...chainCells.values()]
      : [...new Map([...chainCells, ...virtualSeedCells]).values()]
  const [
    existingIds, chainWinners, cellHeads, virtualCellHeads, liveMirrorLocks, commentAuthors, validateTargets,
    takeRecorders,
  ] = await Promise.all([
      readExistingEventIds(db, eventIdsToRead),
      prefetchChainWinners(db, [...chainCells.values()]),
      prefetchCellHeads(db, headLookupCells),
      env.SNAPSHOTS
        ? loadVirtualSourceCellHeads(db, env.SNAPSHOTS, headLookupCells)
        : Promise.resolve(new Map()),
      prefetchLiveMirrorLocks(db, [...sourceCommitCells.values()]),
      prefetchCommentAuthors(db, foreignComments),
      prefetchLastEditors(db, [...validateCells.values()]),
      prefetchTakeRecorders(db, [...validateTakes.values()]),
    ])

  // AQU-2459 Phase B: supplement `cellHeads` with virtual source cell heads
  // from R2 manifests when no sparse Postgres `side = 'source'` overlay row
  // exists yet, so pinned target commits and sparse source edits pass head
  // validation without materializing N source rows at import time.
  const unmaterializedVirtualSources = new Set<string>()
  for (const [cellKey, vhead] of virtualCellHeads) {
    const sourceHeadKey = `${cellKey}\0source\0`
    if (!cellHeads.has(sourceHeadKey)) {
      cellHeads.set(sourceHeadKey, vhead.eventId)
      unmaterializedVirtualSources.add(cellKey)
    }
  }

  // PERF-2: project_settings is read at most once per (request, project) —
  // and, since perf/events-write-path, that ONE memo is shared with the
  // authority carve-outs inside authorize() (request-cache.ts), which used to
  // re-read the same row per event. No event kind mutates project_settings /
  // org_settings / projects.org_id (their only writers are the
  // migrate-settings route and auth-worker), so the memo cannot serve a stale
  // read to any event in this batch. Read/parse failures read as null — the
  // same per-event fallback as before (validate: skip enforcement;
  // harmonize: hard floor).
  const requestCache = makeRequestCache(db)
  const readProjectSettings = async (
    projectId: string,
  ): Promise<WritePathSettings | null> => {
    try {
      return await requestCache.writePathSettings(projectId)
    } catch {
      // Settings load failure is non-fatal — callers fall back to their
      // defaults rather than blocking the batch.
      return null
    }
  }

  // AQU-1771: the org's approvals defaults, read at most once per (request,
  // project) like project_settings above. Read per event, a batch's query
  // count grew with its size, which is what the PERF-2 guard exists to stop.
  // A failed read stays failed for the batch; the caller logs it and keeps
  // the projection's default of 1, as it does for a failed settings read.
  const orgValidationDefaultsCache = new Map<string, Promise<OrgValidationDefaults>>()
  const readOrgValidationDefaults = (projectId: string): Promise<OrgValidationDefaults> => {
    let pending = orgValidationDefaultsCache.get(projectId)
    if (!pending) {
      pending = loadOrgValidationDefaults(db, projectId)
      orgValidationDefaultsCache.set(projectId, pending)
    }
    return pending
  }

  // AQU-1768: the audio validation gates read the project's settings with the
  // org's media defaults filled in. An org read failure falls back to the
  // project's own settings — the same non-fatal stance as the read above.
  const readMediaSettings = async (
    projectId: string,
  ): Promise<WritePathSettings | null> => {
    try {
      return await effectiveMediaSettings(requestCache, projectId)
    } catch {
      return readProjectSettings(projectId)
    }
  }

  // FRO-346: live membership re-check, once per (project, user) per request.
  // authorize() proves the token was valid at MINT time; this proves the
  // author still has a grant path NOW, so removing a member terminates their
  // write access on the very next flush instead of at token expiry (15 min).
  // `src: "platform"` tokens (ADMIN_EMAILS operators) are exempt — they have
  // no membership rows to re-check. See events/membership.ts for the full
  // enforcement contract.
  //
  // AQU-2504 adds the second, narrower exemption: a connector SUPPORT-ACCESS
  // write token (`support: true`, still `src: "external"`). A platform admin
  // doing support work in a customer's project deliberately has no membership
  // rows there, so this check's "revoked" is the right answer to the wrong
  // question. The grant it should be judged against is the support window, and
  // that IS re-checked live on every call — `validateApiCredential` recomputes
  // all three of the grant, the window and the `platform_admins` row before
  // token-bridge.ts will mint this token at all, so the revocation story the
  // check exists to enforce is preserved, not dropped: revoking the row or
  // letting the window close stops the next write just as deleting a
  // membership row does.
  const membershipCache = new Map<string, Promise<MembershipDetail>>()
  const membershipFor = (projectId: string, userId: number): Promise<MembershipDetail> => {
    const key = `${projectId}\0${userId}`
    let pending = membershipCache.get(key)
    if (!pending) {
      pending = checkProjectMembershipDetailed(db, projectId, userId)
      membershipCache.set(key, pending)
    }
    return pending
  }

  // AQU-1002: the org's configurable comment floors, resolved at most once per
  // project per request. A batch of comment mutations would otherwise repeat
  // the same two reads for every entry; non-comment batches never touch it.
  const commentFloorsFor = createCommentFloorsCache(db)

  for (const [eventIndex, rawEvent] of rawEvents.entries()) {
    // Authorize.
    const authResult = await authorize(token, rawEvent, env.SYNC_SECRET_KEY, db, requestCache, env.LANE_READ_WALL)
    if (!authResult.ok) {
      rejected.push({
        id: rawEvent.id ?? '(unknown)',
        status: authResult.status,
        reason: authResult.reason,
      })
      continue
    }

    // Single-project guard + lazy allocation (see the allocation note above).
    // claims.projectId is token-verified: authorize() already proved the token
    // is scoped to this event's project, so it can never name a tenant the
    // caller has no access to.
    const eventProjectId = authResult.event.claims.projectId
    if (
      visibleLanesForRead(env.LANE_READ_WALL, {
        role: authResult.event.claims.roleLevel,
        src: authResult.event.claims.src,
      }) !== null
    ) {
      appliedRowsWalled = true
    }
    if (requestProjectId === null) {
      requestProjectId = eventProjectId
    } else if (eventProjectId !== requestProjectId) {
      rejected.push({
        id: rawEvent.id ?? '(unknown)',
        status: 400,
        reason: 'all events in one request must belong to the same project',
      })
      continue
    }

    // FRO-346: revoked-membership gate (see membershipFor above).
    // AQU-2504: `support: true` is the second exemption, scoped to this gate.
    if (authResult.event.claims.src !== 'platform' && authResult.event.claims.support !== true) {
      const membership = await membershipFor(
        authResult.event.claims.projectId,
        authResult.event.claims.userId,
      )
      if (membership.status === 'revoked') {
        rejected.push({
          id: rawEvent.id ?? '(unknown)',
          status: 403,
          reason: 'membership revoked',
        })
        continue
      }
      // [Pen test 2026-09-21] Downgrade gate: authorize() above already
      // passed using the ROLE BAKED INTO THE TOKEN AT MINT TIME (up to 15
      // minutes stale). The revoked-membership check just above only catches
      // full removal — a role_level lowered (not deleted) still has_grant,
      // so it reports "ok" too. If the live-resolved role is now lower than
      // what the token claims, the token's role can no longer be trusted for
      // this write: reject and let the client's normal re-mint/reconnect
      // path (same one "membership revoked" already relies on) pick up the
      // corrected role. roleLevel is null when there's nothing to compare
      // (no grant to resolve, or the query failed open) — never block on that.
      if (
        membership.roleLevel !== null &&
        membership.roleLevel < authResult.event.claims.roleLevel
      ) {
        rejected.push({
          id: rawEvent.id ?? '(unknown)',
          status: 403,
          reason: 'role downgraded since token was issued',
        })
        continue
      }
    }

    // FRO-476 live-mode lock: reject local source.cell.commit on cells the
    // mirror sync owns (live link + upstream_event_id set). Downstream-added
    // cells (no upstream_event_id) and clone-mode/unlinked projects are
    // unaffected — see prefetchLiveMirrorLocks.
    if (
      rawEvent.kind === 'source.cell.commit' &&
      rawEvent.fileId &&
      rawEvent.cellId &&
      liveMirrorLocks.has(cellKeyOf(rawEvent.projectId, rawEvent.fileId, rawEvent.cellId))
    ) {
      rejected.push({
        id: rawEvent.id ?? '(unknown)',
        status: 409,
        reason: 'cell is mirrored from a live-linked upstream source; edits must be made upstream',
      })
      continue
    }

    // Idempotency: same id within batch → accept silently.
    if (seenEventIds.has(rawEvent.id)) {
      accepted.push({ id: rawEvent.id })
      continue
    }
    seenEventIds.add(rawEvent.id)

    // Idempotency: same id across requests → accept silently (batched
    // pre-fetch; one SELECT per request, not per event).
    if (existingIds.has(rawEvent.id)) {
      accepted.push({ id: rawEvent.id })
      // AQU-2143: silently, but not for free — the commit this replays may have
      // left its counters behind. `eventProjectId` is the token-verified one.
      recordReplayCounterImpact(eventProjectId, rawEvent)
      continue
    }

    // AQU-3033: allocate only once we have an authorized, non-replay event to
    // write, sizing the block to the remaining entries in this request. Pure
    // replays (e.g. retries) never touch `project_seq_counters`/`seq_allocations`.
    if (allocProjectId === null) {
      allocProjectId = requestProjectId
      seqBase = await allocateSeqRange(db, allocProjectId, rawEvents.length - eventIndex)
    }

    // Assign server_ts (monotone within request) and the pre-allocated
    // server_seq for this event's slot in the request's block.
    const serverTs = nextServerTs++
    const serverSeq = seqBase + seqOffset++

    // AD-2 parent-chain decision. The candidate hasn't been INSERTed yet,
    // so `isWinningChild` looks for a prior sibling with the same
    // (project_id, file_id, cell_id, parent_id). If none exists, this
    // candidate wins. The events INSERT below will land it as the chain
    // head and any future sibling with the same parent will see this row
    // as the existing winner.
    //
    // The guard applies only to events that advance `cells.event_id`
    // (the chain-mutating cell.* kinds). Validation kinds and file.create
    // do not compete for the chain head, so they always project.
    const candidate: PersistedEvent = {
      id: rawEvent.id,
      schemaVersion: rawEvent.schemaVersion,
      projectId: rawEvent.projectId,
      fileId: rawEvent.fileId ?? null,
      cellId: rawEvent.cellId ?? null,
      parentId: rawEvent.parentId ?? null,
      kind: rawEvent.kind,
      author: authResult.event.claims.username,
      // AQU-1612: the AUTHORIZED payload, not the one off the wire. authorize()
      // resolves an event that named its lane by `laneId` into the lane's frozen
      // `targetLang` tag, and the chain slot + head key below are built from that
      // tag. Reading the raw payload here would key an id-only commit on the
      // default lane while the claim insert (handlers/cell-events.ts, which uses
      // the authorized payload) keyed it on the real one — two slots for one
      // lane, and two commits on a cell both winning.
      payload: authResult.event.event.payload,
      clientTs: rawEvent.clientTs,
      serverTs,
    }
    // ARCH-4: single source of truth for chain-mutating classification —
    // shared with the projection guard and rebuild (event-projection.ts).
    // (The previous 17-kind deny-list here was verified equivalent for every
    // existing EventKind before collapsing.)
    const isChainMutating = isChainMutatingKind(rawEvent.kind)
    // Chain-mutating events are a compare-and-swap on the cell's head
    // (AQU-1154, invariant I1): the event advances the projection iff its
    // parentId IS the current `cells.event_id` for its side/lane — or the
    // row does not exist yet (a cell's first target commit chains on the
    // SOURCE head). Everything else — a sibling that lost, AND anything
    // chained on a loser — lands in `events` but does NOT advance the
    // projection, and is reported via `stale` so the client outbox can
    // surface "your edit was bumped" and revalidate, rather than silently
    // overwriting the newer winner.
    //
    // First-child-of-parent (the chain_claims slot) is kept as well: it is
    // what arbitrates two in-flight siblings of one parent, and it keeps a
    // claim-less "ghost" event's slot blocked until a rebuild surfaces it.
    // But first-child alone let a stale branch climb back onto the head —
    // B1 loses to A1, B's client keeps chaining on B1, and B2 found the
    // (cell, B1) slot free and overwrote A1 — so the head check is the rule.
    //
    // NOTE (RACE-2): this is only the PRE-check against the committed state
    // (winners + heads prefetched in one SELECT each — prefetchChainWinners /
    // prefetchCellHeads). Two IN-FLIGHT requests can both pass it; the real
    // arbiter is the transaction: the atomic chain_claims row plus the
    // `cells.event_id = parentId` CAS on the projection write itself
    // (event-projection.ts), and the row count of that write is read back
    // after commit to flag the loser as stale.
    let updateProjection = true
    let headKey: string | undefined
    if (isChainMutating && candidate.fileId && candidate.cellId) {
      // Side/lane-qualified slot — MUST match the qualification the claim
      // insert (handlers/cell-events.ts) and isWinningChild use, or a second
      // lane's first commit / a source correction sharing a target commit's
      // parent is judged a sibling of the other namespace and dead-lettered.
      const winner = chainWinners.get(
        slotKey({
          projectId: candidate.projectId,
          fileId: candidate.fileId,
          cellId: candidate.cellId,
          parentKey: eventQualifiedParentKey(candidate.parentId, candidate.kind, candidate.payload),
        }),
      )
      updateProjection = winner === undefined || winner === candidate.id

      headKey = headKeyOf(
        candidate.projectId,
        candidate.fileId,
        candidate.cellId,
        candidate.kind,
        candidate.payload,
      )
      // A parent-null delete is a tombstone (AQU-931): it extends no chain
      // and applies regardless of the head.
      if (isChainArbitrated(candidate.kind, candidate.parentId)) {
        const head = cellHeads.get(headKey)
        if (head !== undefined && head !== candidate.parentId) updateProjection = false
      }
    }
    // A chain-mutating event that does NOT advance the projection is a stale
    // sibling: it's still logged + 200-accepted, but the caller's change had
    // no visible effect. Report it so the client surfaces it instead of
    // treating "accepted" as "saved" (the old silent-loss bug).
    if (isChainMutating && !updateProjection) {
      staleEntries.set(rawEvent.id, {
        id: rawEvent.id,
        fileId: rawEvent.fileId ?? null,
        cellId: rawEvent.cellId ?? null,
      })
    } else if (headKey !== undefined) {
      // Track the head THIS request will have advanced to, so a same-batch
      // chain C1 (parent H) → C2 (parent C1) passes: C1 moves the head
      // earlier in the same transaction (statement order). A delete removes
      // the row, so the next event on that key applies regardless of parent.
      if (candidate.kind.endsWith('.delete')) cellHeads.delete(headKey)
      else cellHeads.set(headKey, candidate.id)
    }

    // Both checks a PINNED target.cell.commit answers against the source row it
    // names: has that row been REMOVED (AQU-1068, refuse), or merely MOVED ON
    // (F5/AD-9, accept and flag)? One `cellHeads` read serves both.
    if (rawEvent.kind === 'target.cell.commit' && rawEvent.fileId && rawEvent.cellId) {
      const tp = rawEvent.payload as { sourceEventId?: string | null }
      if (tp.sourceEventId) {
        const currentSourceEventId = cellHeads.get(
          `${cellKeyOf(rawEvent.projectId, rawEvent.fileId, rawEvent.cellId)}\0source\0`,
        )
        // AQU-1068: the source row is GONE. Refuse, do not project.
        //
        // The chain this closes: a translator asks the AI to draft a cell on a
        // slow connection, somebody deletes that cell while the draft is still
        // generating, and the draft POSTs after the delete has landed. The
        // projection's target commit is an `INSERT ... SELECT ... ON CONFLICT`
        // that never asks whether a source row exists (event-projection.ts,
        // the 'target.cell.commit' case), so the late draft RE-CREATES the cell
        // as a target-only row — and the client appends target-only cells to
        // the END of the file (joinSourceAndTarget, hooks/useCells.ts). That is
        // Matthew's report: the translation "jumped to the second last cell",
        // with nothing to undo it.
        //
        // THE PIN IS WHAT MAKES THIS SAFE TO REFUSE — do not widen the
        // predicate to "no source row". A target-only row is a SUPPORTED shape
        // in this codebase (progress-projection.ts counts them;
        // cells-read-route.ts serves them), and a legitimate target-only commit
        // carries NO pin. A pin is the client asserting "I composed this
        // against source event X, which I read off a row that was there", so a
        // pin with no row left means precisely one thing: that row has since
        // been deleted. Drop `tp.sourceEventId` from the condition and every
        // legitimate target-only commit dies alongside the orphans.
        //
        // Free: `prefetchCellHeads` above already loaded every `cells` row for
        // every cell this request touches, and target.cell.commit is
        // chain-mutating, so its cell is always in that set. A same-batch
        // delete is caught too — the head-tracking block just above has already
        // dropped the key for any earlier `source.cell.delete` in this loop, so
        // a delete and a late draft arriving in ONE flush lands here as well.
        //
        // 409 (not 403): the client reads a 4xx that is neither 401 nor 403 as
        // permanent, fires `onRejected` so the optimistic draft is rolled back
        // with an explanation, and drops the event rather than retrying it
        // forever (lib/sync/outbox-flush.ts).
        if (currentSourceEventId === undefined) {
          rejected.push({
            id: rawEvent.id ?? '(unknown)',
            status: 409,
            // States only what the server knows. The usual cause is a
            // removal, but the same shape arises when the cell's own
            // `source.cell.create` was refused earlier in this very batch —
            // a project that has not opted into cell editing, say — and the
            // client shows this reason to the operator verbatim. Telling them
            // a cell was removed when it never existed sends them looking in
            // the wrong place.
            reason: 'no source cell for this translation',
          })
          continue
        }
        // F5: AD-9 sourceEventId staleness validation. The source row is still
        // there but has advanced beyond the pin — flag it so the client can
        // surface a "source changed — please re-confirm" hint. The event is
        // still accepted and projected (LWW) so the translator's work is not
        // lost.
        if (currentSourceEventId && currentSourceEventId !== tp.sourceEventId) {
          staleSourceEntries.push({
            id: rawEvent.id,
            currentSourceEventId,
          })
        }
      }
    }

    // ── Foreign ownership check ────────────────────────────────────────────
    // For mutations that may target another user's row (comment.edit,
    // comment.delete, comment.resolve, cell.unvalidate with targetUsername),
    // verify the caller is the row's owner OR has maintainer(600)+ role.
    // This runs after the base role gate (authorize) and before dispatch.
    const callerRole = authResult.event.claims.roleLevel
    const callerUsername = authResult.event.claims.username

    // AQU-1002: org-configurable floor to OPEN a thread or post a reply.
    // authorize() has already applied the static COMMENTER floor; this only
    // ever RAISES it, for an org that wants discussion reserved to reviewers
    // and above. A configured floor below COMMENTER is a no-op — VIEWER is the
    // only rung underneath and viewers have no write path at all.
    if (rawEvent.kind === 'comment.create') {
      const { createMinRole } = await commentFloorsFor(rawEvent.projectId)
      if (callerRole < createMinRole) {
        rejected.push({
          id: rawEvent.id ?? '(unknown)',
          status: 403,
          reason: `role too low to create a comment (requires ${roleLabel(createMinRole)})`,
        })
        continue
      }
    }

    if (isForeignCommentKind(rawEvent.kind)) {
      const p = rawEvent.payload as { commentId?: string }
      if (p.commentId) {
        // AQU-1296: scoped lookup — a same-id comment in another project must
        // never answer this project's ownership question.
        const authorId = commentAuthors.get(commentKeyOf(rawEvent.projectId, p.commentId))

        if (authorId !== undefined && authorId !== callerUsername) {
          // Foreign comment mutation. edit/delete keep the static
          // FOREIGN_COMMENT_ROLE maintainer floor — rewriting or removing
          // another person's words is not a policy orgs asked to tune.
          // AQU-1002: resolve/reopen instead reads the org's configurable
          // floor, defaulting to AQU-999's CONTRIBUTOR.
          const foreignFloor =
            rawEvent.kind === 'comment.resolve'
              ? (await commentFloorsFor(rawEvent.projectId)).resolveMinRole
              : requiredRoleForForeignComment(rawEvent.kind)
          if (callerRole < foreignFloor) {
            const verb = rawEvent.kind === 'comment.resolve' ? 'resolve' : 'mutate'
            rejected.push({
              id: rawEvent.id ?? '(unknown)',
              status: 403,
              reason: `role too low to ${verb} another user's comment (requires ${roleLabel(foreignFloor)})`,
            })
            continue
          }
        }
        // If authorId is undefined the comment doesn't exist; projection will
        // no-op, which is the correct behaviour (idempotent delete of a
        // missing row).
      }
    }

    if (rawEvent.kind === 'cell.unvalidate') {
      const p = rawEvent.payload as { targetUsername?: string }
      if (p.targetUsername && p.targetUsername !== callerUsername) {
        // Foreign unvalidate — requires maintainer+.
        if (callerRole < ROLE.MAINTAINER) {
          rejected.push({
            id: rawEvent.id ?? '(unknown)',
            status: 403,
            reason: `role too low to remove another user's validation (requires maintainer)`,
          })
          continue
        }
      }
    }

    // ── Validation config enforcement (FRO-189) + threshold (FRO-279) ───────
    // For cell.validate events:
    //   1. validationRoleFloor — reject if caller's role < configured floor
    //   2. validationNamedUsers — reject if caller is not in the allowlist
    //   3. allowSelfValidation=false — reject if caller is the cell's last editor
    //      in the validated lane, or made the edit in this same request; and
    //      reject a vote on an edit the server has never seen (AQU-1571)
    //   4. (FRO-279) validationCount — read for the projection's threshold recompute
    // For cell.unvalidate events:
    //   The FRO-189 role/named/self checks do NOT apply (unvalidation is always
    //   allowed by the authorized caller). But the projection still needs the
    //   threshold so the validated flag re-derives correctly after the removal.
    //
    // `validationCountForDispatch` is populated here and forwarded to dispatchEvent.
    // Settings are read via readProjectSettings (memoized once per request per
    // project — failure is non-fatal: skip enforcement rather than blocking all
    // validates when settings are unavailable).
    let validationCountForDispatch: number | undefined
    if (rawEvent.kind === 'cell.validate' || rawEvent.kind === 'cell.unvalidate') {
      const parsed = await readProjectSettings(rawEvent.projectId)
      if (parsed && typeof parsed.validationCount === 'number' && parsed.validationCount >= 1) {
        validationCountForDispatch = parsed.validationCount as number
      } else {
        // AQU-1771: no value of the project's own means the org's default.
        // Non-fatal like the settings read above: on failure the projection
        // keeps its old default of 1.
        try {
          const orgDefaults = await readOrgValidationDefaults(rawEvent.projectId)
          if (orgDefaults.validationCount != null) validationCountForDispatch = orgDefaults.validationCount
        } catch (err) {
          console.error('[route] org validation default read failed:', err)
        }
      }
      // FRO-189 checks are only for cell.validate.
      if (rawEvent.kind === 'cell.validate') {
        let validationRoleFloor: string | undefined
        let validationNamedUsers: string[] | undefined
        let allowSelfValidation: boolean | undefined
        if (parsed) {
          if (typeof parsed.validationRoleFloor === 'string') {
            validationRoleFloor = parsed.validationRoleFloor as string
          }
          if (Array.isArray(parsed.validationNamedUsers)) {
            validationNamedUsers = parsed.validationNamedUsers as string[]
          }
          if (typeof parsed.allowSelfValidation === 'boolean') {
            allowSelfValidation = parsed.allowSelfValidation
          }
        }

        // 1. Role floor check.
        if (validationRoleFloor != null) {
          const FLOOR_MAP: Record<string, number> = {
            reviewer: ROLE.REVIEWER,
            project_lead: ROLE.PROJECT_LEAD,
            maintainer: ROLE.MAINTAINER,
          }
          const floorLevel = FLOOR_MAP[validationRoleFloor]
          if (floorLevel != null && callerRole < floorLevel) {
            rejected.push({
              id: rawEvent.id ?? '(unknown)',
              status: 403,
              reason: `role too low to validate (project requires ${validationRoleFloor} or above)`,
            })
            continue
          }
        }

        // 2. Named-user allowlist check.
        if (validationNamedUsers != null && validationNamedUsers.length > 0) {
          if (!validationNamedUsers.includes(callerUsername)) {
            rejected.push({
              id: rawEvent.id ?? '(unknown)',
              status: 403,
              reason: `user '${callerUsername}' is not in the project's validator allowlist`,
            })
            continue
          }
        }

        // 3. Self-validation check.
        if (allowSelfValidation === false && rawEvent.fileId && rawEvent.cellId) {
          // The AUTHORIZED payload: an event may name its lane by `laneId`
          // alone (AQU-1612), and authorize() fills in the tag. Off the wire
          // such a vote read as a default-lane vote and was judged by that
          // lane's editor instead of its own.
          const p = authResult.event.event.payload as
            | { editEventId?: unknown; targetLang?: unknown }
            | undefined
          const lane = typeof p?.targetLang === 'string' ? p.targetLang : ''
          const editEventId = typeof p?.editEventId === 'string' ? p.editEventId : undefined
          // AQU-1571: the last editor was read BEFORE this request, so an edit
          // made in the same request as its own vote went unseen — commit and
          // validate in one post and the gate compared against the previous
          // editor. Every event in one request is authorized against the same
          // bearer token, so an edit this request introduces is the caller's.
          // (An id already stored is a retry, and its row says who made it.)
          const editedHere =
            editEventId !== undefined && candidateIds.has(editEventId) && !existingIds.has(editEventId)
          // AQU-1571: and a vote is stored pinned to its edit id whether or
          // not that edit exists, while event ids are the client's to choose.
          // Voting on an id first and committing under it afterwards made the
          // vote count for its own author. The edit must be one the server has
          // seen — any stored event, or a target head the projection holds
          // (data older than the event log has heads without rows) — or one
          // this request makes. A malformed payload is left to the handler.
          if (
            editEventId !== undefined &&
            !editedHere &&
            !existingIds.has(editEventId) &&
            !validateTargets.heads.has(editEventId)
          ) {
            rejected.push({
              id: rawEvent.id ?? '(unknown)',
              status: 403,
              reason: `validating an edit before it is saved is not allowed on this project`,
            })
            continue
          }
          const lastEditor = validateTargets.editors.get(
            laneCellKeyOf(rawEvent.projectId, rawEvent.fileId, rawEvent.cellId, lane),
          )
          if (editedHere || lastEditor === callerUsername) {
            rejected.push({
              id: rawEvent.id ?? '(unknown)',
              status: 403,
              reason: `self-validation is not allowed on this project`,
            })
            continue
          }
        }
      }
    }

    // ── Audio validation config enforcement (AQU-490) ──────────────────────
    // The same three gates as FRO-189 above, read from the project's SEPARATE
    // audio keys: a project can want two ears on a recording and one on a
    // translation, or trust a different set of people with each. The audio
    // keys are never read as fallbacks for the text ones and vice versa —
    // absent means unrestricted on both sides.
    //
    // Settings failure stays non-fatal here exactly as it is above: skip
    // enforcement rather than block every validate in the project.
    if (rawEvent.kind === 'cell.audio.validate' || rawEvent.kind === 'cell.audio.unvalidate') {
      const parsed = await readMediaSettings(rawEvent.projectId)

      // Stripping SOMEBODY ELSE'S vote is a maintainer act, and the only place
      // it can be gated: by the time the event reaches the projection the
      // question is settled, and the projection honours the field as written.
      // A payload with no targetUsername means "remove my own", which anyone
      // who could cast it may do.
      if (rawEvent.kind === 'cell.audio.unvalidate') {
        const target = (rawEvent.payload as { targetUsername?: unknown } | undefined)?.targetUsername
        if (typeof target === 'string' && target.trim() && target.trim() !== callerUsername) {
          if (callerRole < ROLE.MAINTAINER) {
            rejected.push({
              id: rawEvent.id ?? '(unknown)',
              status: 403,
              reason: `only a maintainer can remove another user's audio validation`,
            })
            continue
          }
        }
      }

      if (rawEvent.kind === 'cell.audio.validate') {
        let roleFloor: string | undefined
        let namedUsers: string[] | undefined
        let allowSelf: boolean | undefined
        if (parsed) {
          if (typeof parsed.validationRoleFloorAudio === 'string') {
            roleFloor = parsed.validationRoleFloorAudio as string
          }
          if (Array.isArray(parsed.validationNamedUsersAudio)) {
            namedUsers = parsed.validationNamedUsersAudio as string[]
          }
          if (typeof parsed.allowSelfValidationAudio === 'boolean') {
            allowSelf = parsed.allowSelfValidationAudio
          }
        }

        // 1. Role floor.
        if (roleFloor != null) {
          const FLOOR_MAP: Record<string, number> = {
            reviewer: ROLE.REVIEWER,
            project_lead: ROLE.PROJECT_LEAD,
            maintainer: ROLE.MAINTAINER,
          }
          const floorLevel = FLOOR_MAP[roleFloor]
          if (floorLevel != null && callerRole < floorLevel) {
            rejected.push({
              id: rawEvent.id ?? '(unknown)',
              status: 403,
              reason: `role too low to validate audio (project requires ${roleFloor} or above)`,
            })
            continue
          }
        }

        // 2. Named-user allowlist.
        if (namedUsers != null && namedUsers.length > 0 && !namedUsers.includes(callerUsername)) {
          rejected.push({
            id: rawEvent.id ?? '(unknown)',
            status: 403,
            reason: `user '${callerUsername}' is not in the project's audio validator allowlist`,
          })
          continue
        }

        // 3. Self-validation, against the take's RECORDER. A NULL recorder is
        // unknown, not a match: a take whose attach event has been pruned must
        // not become unvalidatable-by-everyone or validatable-by-anyone by
        // accident. The strict === on two strings gives that for free, and it
        // is the reason this reads the column rather than the event author.
        if (allowSelf === false && rawEvent.fileId && rawEvent.cellId) {
          const audioId = (rawEvent.payload as { audioId?: unknown } | undefined)?.audioId
          if (typeof audioId === 'string' && audioId) {
            const takeKey = takeKeyOf(rawEvent.projectId, rawEvent.fileId, rawEvent.cellId, audioId)
            const attachedHere = batchAttachedTakes.has(takeKey)
            // AQU-1571: a take the server has never seen is NOT an unknown
            // recorder. The vote is stored keyed by audio id whether or not the
            // take exists, and audio ids are the client's to choose, so a vote
            // cast first and the take recorded afterwards made the recorder's
            // own vote count — the first time anyone else's vote recounted the
            // take. Nothing the app draws can be voted on before it is saved,
            // so refusing costs no real flow. (Only while self-validation is
            // off: elsewhere there is no recorder to protect against.)
            if (!takeRecorders.has(takeKey) && !attachedHere) {
              rejected.push({
                id: rawEvent.id ?? '(unknown)',
                status: 403,
                reason: `validating a recording before it is saved is not allowed on this project`,
              })
              continue
            }
            // The stored recorder, or — for a take this very request is
            // attaching — the caller (see batchAttachedTakes). Without the
            // fallback the check silently passes for every fresh recording,
            // which is the only case that reliably reaches it. A stored
            // recorder wins over the fallback: re-attaching somebody else's
            // take (the transcription re-attach) leaves created_by alone.
            //
            // AQU-1571: unless this request swaps the take's AUDIO. Putting
            // your own recording under somebody else's take id is a new
            // recording, and the projection now credits it to whoever attached
            // it (cell.audio.attach); this is the same rule for a vote cast in
            // the same request, before that projection has run.
            const stored = takeRecorders.get(takeKey)
            const attachedUrls = batchAttachedTakes.get(takeKey)
            const swappedHere =
              stored !== undefined &&
              attachedUrls !== undefined &&
              [...attachedUrls].some((url) => url !== stored.url)
            const recorder = swappedHere
              ? callerUsername
              : (stored?.createdBy ?? (attachedHere ? callerUsername : null))
            if (recorder != null && recorder === callerUsername) {
              rejected.push({
                id: rawEvent.id ?? '(unknown)',
                status: 403,
                reason: `validating your own recording is not allowed on this project`,
              })
              continue
            }
          }
        }
      }
    }

    // AQU-2549: a copy that was joined into one of the project's own files
    // stays in Recently deleted. Restored, it would be a second file that no
    // longer follows the source and cannot be joined again.
    if (rawEvent.kind === 'file.restore' && rawEvent.fileId) {
      joinedCopies ??= await loadJoinedCopies(db, rawEvent.projectId)
      const into = joinedCopies.get(rawEvent.fileId)
      if (into) {
        rejected.push({ id: rawEvent.id ?? '(unknown)', status: 409, reason: joinedCopyRestoreReason(into) })
        continue
      }
    }

    // AQU-2309: the project's milestone floor, on top of the static
    // PROJECT_LEAD floor authorize() already applied. Absent, and any tier
    // this build does not recognise, reads as maintainer — never looser
    // than the default — so a project lead's event from a page that has not
    // picked up a raised floor is refused here and the milestone is not
    // written. A settings read that fails reads the same way.
    if (rawEvent.kind === 'file.milestone.set' || rawEvent.kind === 'file.milestone.remove') {
      const parsed = await readProjectSettings(rawEvent.projectId)
      const floor = milestoneFloorLevel(parsed?.milestoneFloor)
      if (callerRole < floor) {
        rejected.push({
          id: rawEvent.id ?? '(unknown)',
          status: 403,
          reason: 'role too low to set milestones (project requires maintainer or above)',
        })
        continue
      }
    }

    // ── Harmonize config enforcement (FRO-186) ────────────────────────────
    // Enforce project-level harmonize_min_role for target.cell.commit events
    // that carry a harmonize_origin payload (the cell.commit.harmonize variant
    // per AD-2). The base role gate (authorize) already confirmed the caller
    // is CONTRIBUTOR+; this additive check raises the floor to project_lead(500)
    // by default, configurable up to maintainer(600) via harmonize_min_role.
    // Lowering below project_lead is not allowed (hard floor per spec).
    if (rawEvent.kind === 'target.cell.commit') {
      const p = rawEvent.payload as { harmonize_origin?: unknown }
      if (p.harmonize_origin != null) {
        // Load harmonize_min_role from project settings (memoized once per
        // request per project — failure is non-fatal: apply the hard floor
        // rather than blocking all harmonize events when settings are
        // unavailable).
        const parsed = await readProjectSettings(rawEvent.projectId)
        const harmonizeMinRole =
          typeof parsed?.harmonize_min_role === 'string'
            ? parsed.harmonize_min_role
            : undefined
        const HARMONIZE_FLOOR_MAP: Record<string, number> = {
          project_lead: ROLE.PROJECT_LEAD,
          maintainer: ROLE.MAINTAINER,
        }
        // Default floor: project_lead(500). Configured floor may only raise it.
        const configuredFloor = harmonizeMinRole != null
          ? (HARMONIZE_FLOOR_MAP[harmonizeMinRole] ?? ROLE.PROJECT_LEAD)
          : ROLE.PROJECT_LEAD
        // Hard floor: never allow below project_lead(500).
        const effectiveFloor = Math.max(configuredFloor, ROLE.PROJECT_LEAD)
        if (callerRole < effectiveFloor) {
          const requiredName = effectiveFloor >= ROLE.MAINTAINER ? 'maintainer' : 'project_lead'
          rejected.push({
            id: rawEvent.id ?? '(unknown)',
            status: 403,
            reason: `role too low to harmonize (project requires ${requiredName} or above)`,
          })
          continue
        }
      }
    }

    // Dispatch. deferFileCounters: the O(file) counter recompute is appended
    // once per (file, chunk) at commit time instead of once per event (QW-10).
    //
    // The try/catch is a net under the whole dispatcher: an unexpected throw in
    // ONE handler used to propagate out of the route and 500 the entire POST,
    // taking every other event in the batch down with it and — because the
    // client reads 5xx as transient and retries without burning its attempt
    // budget — wedging the outbox on that one event forever.
    //
    // 500, deliberately NOT 400: the client's permanent-rejection filter is
    // 4xx-only, so labelling a genuine server bug (null deref, shim failure) a
    // client error would make it silently DELETE the user's event. A 500 in
    // `rejected` instead falls through to markOutboxAttempt, burns the retry
    // budget, terminates as `failed` and stays visible in the inspector —
    // no client change, and no reclassification for the other 40+ kinds.
    const isVirtualSourceDelete =
      rawEvent.kind === 'source.cell.delete' &&
      rawEvent.fileId != null &&
      rawEvent.cellId != null &&
      virtualCellHeads.has(cellKeyOf(rawEvent.projectId, rawEvent.fileId, rawEvent.cellId))

    let assignmentVirtualFiles: Map<string, LoadedVirtualFile> | undefined
    if (rawEvent.kind === 'assignment.create' && env.SNAPSHOTS) {
      const scope = (authResult.event.event.payload as { scope?: Array<{ fileId?: string }> })?.scope
      const scopeFileIds = [...new Set((scope ?? []).map((e) => e.fileId).filter((id): id is string => Boolean(id)))]
      if (scopeFileIds.length > 0) {
        const loaded = await loadProjectVirtualSourceFiles(db, env.SNAPSHOTS, rawEvent.projectId, {
          fileIds: scopeFileIds,
        })
        if (loaded.length > 0) {
          assignmentVirtualFiles = new Map(loaded.map((vf) => [vf.head.fileId, vf]))
        }
      }
    }

    if (rawEvent.kind === 'target.cell.commit' && candidate.fileId && candidate.cellId) {
      // AQU-2997: an import's commit may ask to be validated as it lands. The
      // validation role floor and the named-validator list decide that here;
      // a refused flag is removed before the event is stored, so the commit
      // still saves and simply arrives unvalidated. Self-validation is not
      // consulted (see events/import-validation.ts for why).
      let importValidated = isValidatedOnImport(candidate.payload)
      if (importValidated) {
        // An AI proposal is never an import (isAiMarkedCommit): refused before
        // the settings are read, whatever the caller's role.
        const refused =
          isAiMarkedCommit(candidate.payload) ||
          importValidationRefusal(await readProjectSettings(rawEvent.projectId), callerRole, callerUsername) !== null
        if (refused) {
          importValidated = false
          const stripped = withoutImportValidation(authResult.event.event.payload)
          candidate.payload = stripped
          authResult.event.event.payload = stripped
        }
      }
      const targetEvent = candidate as PersistedEvent<'target.cell.commit'>
      const laneTag = laneOfEvent(targetEvent.kind, targetEvent.payload)
      const chainSlot =
        updateProjection && isChainArbitrated(targetEvent.kind, targetEvent.parentId ?? null)
          ? {
              projectId: targetEvent.projectId,
              fileId: targetEvent.fileId!,
              cellId: targetEvent.cellId!,
              parentKey: eventQualifiedParentKey(targetEvent.parentId, targetEvent.kind, targetEvent.payload),
            }
          : undefined
      const eventFrame: Extract<RealtimeMessage, { t: 'event' }> = {
        v: 1,
        t: 'event',
        id: targetEvent.id,
        kind: targetEvent.kind,
        project: targetEvent.projectId,
        file: targetEvent.fileId!,
        cell: targetEvent.cellId!,
        ts: serverTs,
      }
      pendingEntries.push({
        id: rawEvent.id,
        stmtStart: pendingStmts.length,
        stmtCount: 0,
        eventFrame,
        serverSeq,
        dirtyEntry: {
          project: targetEvent.projectId,
          file: targetEvent.fileId!,
          tables: new Set<ProjectionTable>(
            !updateProjection
              ? ['events']
              : importValidated
                ? ['events', 'cells', 'files', 'cell_validators']
                : ['events', 'cells', 'files'],
          ),
        },
        author: authResult.event.claims.username,
        viaExternal: authResult.event.claims.src === 'external',
        chainSlot,
        counterFile: updateProjection
          ? { projectId: targetEvent.projectId, fileId: targetEvent.fileId! }
          : undefined,
        bulkTargetCommit: {
          event: targetEvent,
          authed: authResult.event as AuthorizedEvent<'target.cell.commit'>,
          payloadJson: JSON.stringify(targetEvent.payload),
          laneTag,
          updateProjection,
          chainSlot,
        },
      })
      continue
    }

    let outcome: DispatchOutcome
    try {
      outcome = dispatchEvent(db, authResult.event, serverTs, {
        serverSeq,
        updateProjection,
        deferFileCounters: true,
        validationCount: validationCountForDispatch,
        virtualSourceTombstone: isVirtualSourceDelete,
        virtualFiles: assignmentVirtualFiles,
      })
    } catch (err) {
      console.error(`[events] handler for ${rawEvent.kind} failed:`, err)
      rejected.push({
        id: rawEvent.id ?? '(unknown)',
        status: 500,
        reason: `handler for ${rawEvent.kind} failed`,
      })
      continue
    }
    if (!outcome.ok) {
      rejected.push({
        id: rawEvent.id ?? '(unknown)',
        status: outcome.status,
        reason: outcome.reason,
      })
      continue
    }

    const stmtsBefore = pendingStmts.length
    let seedOffset = 0
    // AQU-2459 Phase B: if a manual source mutation (or source audio transcript)
    // touches a virtual source cell that has no sparse row in Postgres `cells`
    // yet, seed that ONE row from the manifest right before the event's UPDATE
    // so every existing `UPDATE cells SET ... WHERE side = 'source'` handler
    // lands cleanly as a sparse overlay.
    if (
      updateProjection &&
      rawEvent.fileId &&
      rawEvent.cellId &&
      seedsVirtualSourceRow(rawEvent.kind)
    ) {
      const ck = cellKeyOf(rawEvent.projectId, rawEvent.fileId, rawEvent.cellId)
      if (unmaterializedVirtualSources.has(ck)) {
        const vhead = virtualCellHeads.get(ck)
        if (vhead) {
          const u = vhead.unit
          const seedEvent: PersistedEvent<'source.cell.create'> = {
            id: u.eventId,
            schemaVersion: 1,
            projectId: rawEvent.projectId,
            fileId: rawEvent.fileId,
            cellId: u.cellId,
            parentId: null,
            kind: 'source.cell.create',
            author: vhead.head.author,
            payload: {
              cellId: u.cellId,
              anchorCellId: vhead.anchorCellId,
              value: u.text,
              ...(u.html !== undefined ? { valueHtml: u.html } : {}),
              ...(u.type !== undefined ? { type: u.type } : {}),
              ...(u.canonicalRef !== undefined ? { canonicalRef: u.canonicalRef } : {}),
              ...(u.medium !== undefined ? { medium: u.medium } : {}),
              ...(u.startMs !== undefined ? { startMs: u.startMs } : {}),
              ...(u.endMs !== undefined ? { endMs: u.endMs } : {}),
              ...(u.paragraphStart !== undefined ? { paragraphStart: u.paragraphStart } : {}),
              sequenceIndex: u.sequenceIndex,
              ...(u.metadata !== undefined ? { metadata: u.metadata } : {}),
            },
            clientTs: vhead.head.createdAt,
            serverTs: vhead.head.createdAt,
          }
          pendingStmts.push(buildBulkSourceCellCreateStmt(db, [seedEvent]))
          unmaterializedVirtualSources.delete(ck)
          seedOffset = 1
        }
      }
    }
    for (const stmt of outcome.result.stmts) {
      pendingStmts.push(stmt)
    }

    const frame = outcome.result.eventFrame
    let dirtyEntry: PendingEntry['dirtyEntry']
    if (frame.file) {
      dirtyEntry = {
        project: frame.project,
        file: frame.file,
        tables: new Set(outcome.result.dirtyTables),
      }
    }

    pendingEntries.push({
      id: rawEvent.id,
      stmtStart: stmtsBefore,
      stmtCount: pendingStmts.length - stmtsBefore,
      eventInsertStmtIndex:
        outcome.result.eventInsertStmtIndex !== undefined
          ? outcome.result.eventInsertStmtIndex + seedOffset
          : undefined,
      eventFrame: outcome.result.eventFrame,
      serverSeq,
      dirtyEntry,
      author: authResult.event.claims.username,
      viaExternal: authResult.event.claims.src === 'external',
      chainSlot: outcome.result.chainSlot,
      headStmtIndex:
        outcome.result.headStmtIndex !== undefined
          ? outcome.result.headStmtIndex + seedOffset
          : undefined,
      counterFile: outcome.result.counterFile,
    })
  }

  // ── Commit accumulated statements in batch-limit-sized chunks ──────────
  //
  // AQU-2143: entered for a batch that is ENTIRELY a replay too (no statements,
  // but a recompute owed — see `replayedCounterFiles`). The chunk loop below is
  // then a no-op and `recomputeCommitted` runs over the replayed impacts alone,
  // which is the whole point: the batch this retries may have committed its
  // events and died before its own recompute, and a burst that ends on such a
  // retry has no later event to heal the file.
  if (
    pendingStmts.length > 0 ||
    pendingEntries.length > 0 ||
    replayedCounterFiles.size > 0 ||
    (internalOpts?.extraRecomputeFiles?.length ?? 0) > 0
  ) {
    interface PendingChunk {
      entries: PendingEntry[]
      stmts: AquillaStatement[]
      bulkMeta?: {
        eventsStmtIndex: number
        cellsStmtIndex?: number
      }
    }

    const chunks: PendingChunk[] = []
    let currentChunk: PendingChunk = { entries: [], stmts: [] }

    // QW-10 / AQU-1261: the deferred file-counter recompute runs once per FILE
    // per request — built from the entries that actually committed, after the
    // last chunk commits — rather than once per (file, chunk).
    //
    // The recompute is a full-file aggregate scan, so its cost is a function of
    // the file, not of how many events touched it. Rebuilding it per chunk made
    // a 400-event bulk write over a 10k-cell file scan that file four times for
    // one identical answer; only the last pass survived. Coalescing to one pass
    // keeps the same end state and drops the redundant scans — which is what
    // concurrent writers on the same file were queueing behind.
    //
    // perf/events-write-path: it runs in its OWN transaction, immediately
    // after the write transactions commit (same request, awaited before the
    // broadcast — never waitUntil), rather than inside them. The recompute is a
    // full-file aggregate scan over `cells`; carrying it inside the write
    // transaction meant the events/cells row locks stayed held for the whole
    // scan, which on prod showed up as 200ms+ lock waits and deadlocks on
    // single-row commits. The contract is therefore: counters are consistent by
    // the time this request RESPONDS (and broadcasts), not by the time the
    // events commit. The window between the two is only observable to a
    // concurrent reader, who would see counters behind by at most this
    // request — and that reader's own next commit recomputes them again.
    // A recompute failure is logged loudly and does not un-accept the events
    // (they are durably committed); the next commit on the file self-heals.
    //
    // AQU-1261: this is built from COMMITTED entries only, so a request whose
    // later chunk fails still recomputes over its durable prefix — the totals
    // match the events that actually landed rather than the ones we hoped to
    // write.
    //
    // AQU-1826: and once per FILE across concurrent requests, not just within
    // one request — see counter-recompute-coalescer.ts. The impact is collected
    // per file here and the pass itself is coalesced, so ten editors saving one
    // cell each in the same file no longer scan it ten times.
    const collectCounterImpacts = (entries: readonly PendingEntry[]): CounterImpact[] => {
      const counterFiles = new Map<string, CounterImpact>()
      // AQU-2143: the replays first, so a batch that is ENTIRELY a retry still
      // recomputes (it has no committed entries at all). Copied, so a second
      // call over the same request cannot consume them.
      for (const [key, replayed] of replayedCounterFiles) {
        counterFiles.set(key, { ...replayed, cellIds: new Set(replayed.cellIds) })
      }
      for (const entry of entries) {
        if (entry.counterFile) {
          const key = `${entry.counterFile.projectId}|${entry.counterFile.fileId}`
          let impact = counterFiles.get(key)
          if (!impact) {
            impact = { ...entry.counterFile, fullSections: false, cellIds: new Set() }
            counterFiles.set(key, impact)
          }
          if (entry.eventFrame.kind.startsWith('source.cell.')) {
            impact.fullSections = true
          } else if (entry.eventFrame.cell) {
            impact.cellIds.add(entry.eventFrame.cell)
          }
        }
      }
      for (const extra of internalOpts?.extraRecomputeFiles ?? []) {
        const key = `${extra.projectId}|${extra.fileId}`
        if (!counterFiles.has(key)) {
          counterFiles.set(key, {
            projectId: extra.projectId,
            fileId: extra.fileId,
            fullSections: false,
            cellIds: new Set(),
          })
        }
      }
      return [...counterFiles.values()]
    }

    let entryIdx = 0
    while (entryIdx < pendingEntries.length) {
      const entry = pendingEntries[entryIdx]!
      if (!entry.bulkTargetCommit) {
        const eventStmts = pendingStmts.slice(
          entry.stmtStart,
          entry.stmtStart + entry.stmtCount,
        )

        if (eventStmts.length > BATCH_LIMIT) {
          rejected.push({
            id: entry.id,
            status: 500,
            reason: `event produced ${eventStmts.length} SQL statements, exceeding batch limit ${BATCH_LIMIT}`,
          })
          entryIdx += 1
          continue
        }

        if (
          currentChunk.stmts.length > 0 &&
          currentChunk.stmts.length + eventStmts.length > BATCH_LIMIT
        ) {
          chunks.push(currentChunk)
          currentChunk = { entries: [], stmts: [] }
        }

        currentChunk.entries.push(entry)
        currentChunk.stmts.push(...eventStmts)
        entryIdx += 1
        continue
      }

      // Collect contiguous `target.cell.commit` entries into one multi-row bulk
      // chunk, splitting only if the same `(project, file, cell, lane)` would
      // update twice in one SQL statement (e.g. a same-batch C1 -> C2 chain).
      const group: PendingEntry[] = []
      const seenProjectedKeys = new Set<string>()
      while (entryIdx < pendingEntries.length && group.length < MAX_EVENTS_PER_REQUEST) {
        const candidateEntry = pendingEntries[entryIdx]!
        const spec = candidateEntry.bulkTargetCommit
        if (!spec) break
        if (spec.updateProjection) {
          const projKey = `${spec.event.projectId}\0${spec.event.fileId}\0${spec.event.cellId}\0${spec.laneTag}`
          if (seenProjectedKeys.has(projKey)) break
          seenProjectedKeys.add(projKey)
        }
        group.push(candidateEntry)
        entryIdx += 1
      }

      if (group.length === 1) {
        const single = group[0]!
        const spec = single.bulkTargetCommit!
        const singleOutcome = handleCellEvent(db, spec.authed, spec.event.serverTs, {
          serverSeq: single.serverSeq,
          updateProjection: spec.updateProjection,
          deferFileCounters: true,
        })
        single.bulkTargetCommit = undefined
        single.eventInsertStmtIndex = singleOutcome.eventInsertStmtIndex
        single.headStmtIndex = singleOutcome.headStmtIndex
        single.chainSlot = singleOutcome.chainSlot
        const eventStmts = singleOutcome.stmts
        single.stmtCount = eventStmts.length

        if (eventStmts.length > BATCH_LIMIT) {
          rejected.push({
            id: single.id,
            status: 500,
            reason: `event produced ${eventStmts.length} SQL statements, exceeding batch limit ${BATCH_LIMIT}`,
          })
          continue
        }

        if (
          currentChunk.stmts.length > 0 &&
          currentChunk.stmts.length + eventStmts.length > BATCH_LIMIT
        ) {
          chunks.push(currentChunk)
          currentChunk = { entries: [], stmts: [] }
        }

        currentChunk.entries.push(single)
        currentChunk.stmts.push(...eventStmts)
        continue
      }

      if (currentChunk.stmts.length > 0) {
        chunks.push(currentChunk)
        currentChunk = { entries: [], stmts: [] }
      }

      const bulkStmts: AquillaStatement[] = []
      const eventsStmtIndex = 0
      bulkStmts.push(
        buildBulkEventInsertStmt(
          db,
          group.map((g) => {
            const spec = g.bulkTargetCommit!
            return {
              id: spec.event.id,
              schemaVersion: spec.event.schemaVersion,
              projectId: spec.event.projectId,
              fileId: spec.event.fileId,
              cellId: spec.event.cellId,
              parentId: spec.event.parentId,
              kind: spec.event.kind,
              author: spec.event.author,
              payloadJson: spec.payloadJson,
              clientTs: spec.event.clientTs,
              serverTs: spec.event.serverTs,
              serverSeq: g.serverSeq,
            }
          }),
          { returningId: true },
        ),
      )

      const projected = group.filter((g) => g.bulkTargetCommit!.updateProjection)
      let cellsStmtIndex: number | undefined
      if (projected.length > 0) {
        if (projected.some((g) => g.bulkTargetCommit!.laneTag === '')) {
          const bridgeProjectId = projected[0]!.bulkTargetCommit!.event.projectId
          bulkStmts.push(ensureBlankTargetBridgeStmt(db, bridgeProjectId))
          bulkStmts.push(...firstTargetLaneStmts(db, bridgeProjectId, { legacyTag: '' }, null))
        }
        const claimItems = projected
          .filter((g) => g.bulkTargetCommit!.chainSlot !== undefined)
          .map((g) => ({ slot: g.bulkTargetCommit!.chainSlot!, eventId: g.id }))
        if (claimItems.length > 0) {
          bulkStmts.push(buildBulkChainClaimStmt(db, claimItems))
        }
        const gatedItems = projected
          .filter((g) => g.bulkTargetCommit!.chainSlot !== undefined)
          .map((g) => ({
            event: g.bulkTargetCommit!.event,
            chainGate: g.bulkTargetCommit!.chainSlot!,
          }))
        if (gatedItems.length > 0) {
          cellsStmtIndex = bulkStmts.length
          bulkStmts.push(buildBulkGatedTargetCellCommitStmt(db, gatedItems))
        }
        bulkStmts.push(
          buildBulkContextualDraftReconcileStmt(
            db,
            projected.map((g) => g.bulkTargetCommit!.event),
          ),
        )
        // AQU-2997: validate the import's commits in this same transaction.
        // Appended last so `bulkMeta`'s statement indexes above stay true.
        bulkStmts.push(
          ...buildImportValidationStmts(db, projected.map((g) => g.bulkTargetCommit!.event)),
        )
      }

      chunks.push({
        entries: group,
        stmts: bulkStmts,
        bulkMeta: { eventsStmtIndex, cellsStmtIndex },
      })
    }

    if (currentChunk.stmts.length > 0) {
      chunks.push(currentChunk)
    }

    const committedEntries: PendingEntry[] = []

    // M1-2 / AQU-1154: after each chunk commits, flag any event that lost
    // an IN-FLIGHT race (it passed the pre-check, but inside the transaction
    // another event took its chain claim or moved the head first). Its event
    // row is committed to the log but its gated cells write was a no-op —
    // the batch result's row count for that statement is 0. Without this the
    // client would treat "accepted" as "saved" (the old silent-loss bug).
    // Reading the row count back from the same transaction is race-free:
    // no later request can change what THIS write did. (The recompute
    // statements are NOT in this batch — see buildRecomputeStmts — so
    // `results` indexes line up with `chunk.stmts` exactly as the per-entry
    // offsets assume.)
    const flagChainLosers = (
      chunk: PendingChunk,
      results: ReadonlyArray<{ results?: ReadonlyArray<Record<string, unknown>>; meta: { changes: number } }>,
    ): void => {
      if (chunk.bulkMeta) {
        const insertedIds = new Set(
          (results[chunk.bulkMeta.eventsStmtIndex]?.results ?? []).map((r) => String(r.id)),
        )
        const wonHeadIds =
          chunk.bulkMeta.cellsStmtIndex !== undefined
            ? new Set(
                (results[chunk.bulkMeta.cellsStmtIndex]?.results ?? []).map((r) => String(r.event_id)),
              )
            : new Set<string>()
        for (const e of chunk.entries) {
          if (!insertedIds.has(e.id)) {
            replayedCellEventIds.add(e.id)
            staleEntries.delete(e.id)
          } else if (e.bulkTargetCommit?.updateProjection && !wonHeadIds.has(e.id) && !staleEntries.has(e.id)) {
            staleEntries.set(e.id, {
              id: e.id,
              fileId: e.eventFrame.file ?? null,
              cellId: e.eventFrame.cell ?? null,
            })
          }
        }
        return
      }
      let offset = 0
      for (const e of chunk.entries) {
        if (
          e.eventInsertStmtIndex !== undefined &&
          results[offset + e.eventInsertStmtIndex]?.meta.changes === 0
        ) {
          // AQU-1309: overlapping attempts can both miss the ID prefetch.
          // The INSERT decides idempotency atomically. A retry of an event
          // already in the log is not a competing edit, even if its head
          // write is now a no-op or a newer head failed the pre-check.
          replayedCellEventIds.add(e.id)
          staleEntries.delete(e.id)
        } else if (e.headStmtIndex !== undefined && !staleEntries.has(e.id)) {
          if (results[offset + e.headStmtIndex]?.meta.changes === 0) {
            staleEntries.set(e.id, {
              id: e.id,
              fileId: e.eventFrame.file ?? null,
              cellId: e.eventFrame.cell ?? null,
            })
          }
        }
        offset += e.stmtCount
      }
    }

    // Pipelined when the shim offers it (postgres.js over Hyperdrive): the
    // chunk's statements stream in waves instead of one round-trip each, and
    // the transaction — and the row locks it holds — is open for a fraction of
    // the time. Same atomicity and result order/shape as batch() (see
    // db/shim/postgres.ts batchPipelined), which flagChainLosers relies on.
    const runBatch = (stmts: AquillaStatement[]) =>
      db.batchPipelined ? db.batchPipelined(stmts) : db.batch(stmts)

    // AQU-3033: retry a rolled-back chunk on transient Postgres 40P01 deadlock
    // (e.g. concurrent writers hitting the same cell/event rows). Postgres
    // rolls back the whole transaction on 40P01 and `PgStatement`s are
    // immutable, so re-running the same chunk is safe and idempotent: if a
    // twin committed meanwhile, `ON CONFLICT (id) DO NOTHING` + `flagChainLosers`
    // classifies it cleanly as a replay; if a competing edit won the head,
    // `chain_claims` + `flagChainLosers` reports `stale[]`.
    const runBatchWithDeadlockRetry = async (stmts: AquillaStatement[]) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await runBatch(stmts)
        } catch (err) {
          if (dbFailureInfo(err).code !== PG_DEADLOCK_CODE || attempt >= DEADLOCK_MAX_RETRIES) {
            throw err
          }
          const delayMs =
            internalOpts?.deadlockRetryDelayMs !== undefined
              ? internalOpts.deadlockRetryDelayMs
              : 25 * (attempt + 1) + Math.floor(Math.random() * 25)
          console.warn(
            `[events] Postgres deadlock (40P01) on chunk commit (attempt ${attempt + 1}/${DEADLOCK_MAX_RETRIES + 1}); retrying in ${delayMs}ms`,
          )
          if (delayMs > 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, delayMs))
          }
        }
      }
    }

    // AQU-1832: what each coalesced pass rewrote for this request, and when.
    // Filled from the pass's RETURN VALUE, which the coalescer hands to every
    // request that pass answers — under AQU-1826 the pass answering us may have
    // been started by another request's callback, so anything that callback
    // merely closed over would be invisible here and this request would
    // silently push nothing.
    const recomputedFiles: Array<{ file: RecomputedFile; recomputeTs: number }> = []

    /**
     * One recompute pass over everything that committed, in its own
     * transaction. Called exactly once per request — on the success path after
     * the last chunk, and on the failure path over the durable prefix.
     */
    const recomputeCommitted = async (): Promise<void> => {
      const done = await runFileCounterRecomputePass(
        db,
        env,
        collectCounterImpacts(committedEntries),
        committedEntries.length,
      )
      recomputedFiles.push(...done)
    }

    try {
      for (const chunk of chunks) {
        // Appended last so the per-entry offsets into `results` stay true.
        const results = await runBatchWithDeadlockRetry(
          internalOpts?.provenance
            ? [...chunk.stmts, provenanceStmt(db, internalOpts.provenance, chunk.entries.map((e) => e.id))]
            : chunk.stmts,
        )
        flagChainLosers(chunk, results)
        committedEntries.push(...chunk.entries)
      }
      if (!internalOpts?.deferFileRecompute) {
        await recomputeCommitted()
      }
    } catch (err) {
      console.error("[events] DB batch failed:", err)
      const batchFailure = dbFailureInfo(err)
      // The chunks that did commit are durable, so their counters must still
      // be brought up to date (AQU-1261) before we report the partial result.
      await recomputeCommitted()
      const committed = new Set(committedEntries.map((entry) => entry.id))
      for (const entry of pendingEntries) {
        if (committed.has(entry.id)) {
          accepted.push({ id: entry.id })
        } else if (!rejected.some((r) => r.id === entry.id)) {
          rejected.push({
            id: entry.id,
            status: 500,
            reason: "DB batch failed",
          })
        }
      }

      // These 5xx results ride inside a 200, which the request wrapper in
      // index.ts never ships — report them here (grouped, throttled).
      reportServerRejections(env, ctx, rawEvents, rejected, batchFailure)
      const staleOnPartialCommit = accepted
        .filter((a) => staleEntries.has(a.id))
        .map((a) => staleEntries.get(a.id)!)
      // AQU-1965: an accepted-but-not-applied event ships too — a 200 with a
      // dropped write is otherwise invisible to operations.
      reportStaleSiblings(env, ctx, rawEvents, staleOnPartialCommit)
      return Response.json(
        {
          accepted,
          rejected,
          stale: staleOnPartialCommit,
          staleSource: staleSourceEntries.filter((entry) => !replayedCellEventIds.has(entry.id)),
        },
        { status: 200 },
      )
    }

    for (const entry of committedEntries) {
      accepted.push({ id: entry.id })
    }

    // Replays follow the existing-ID fast path: acknowledge them without
    // inventing another applied frame or broadcasting an unpersisted seq.
    const newEntries = committedEntries.filter(
      (entry) => !replayedCellEventIds.has(entry.id),
    )

    // Aquilla Tools (prototype): verify `payload.tool_origin` claims against
    // project_tool_versions and stamp events.provenance. Best-effort — a
    // failure leaves provenance NULL like any in-app edit, never fails the write.
    try {
      const rawById = new Map(rawEvents.map((e) => [e.id, e]))
      await stampToolProvenance(
        db,
        newEntries.flatMap((entry) => {
          const raw = rawById.get(entry.id)
          return raw ? [{ id: entry.id, projectId: raw.projectId, author: entry.author, payload: raw.payload }] : []
        }),
        env.SYNC_SECRET_KEY,
      )
    } catch (err) {
      console.warn('[events/route] tool provenance stamp failed:', err)
    }

    // Comment notifications — handed to the side-effect queue (AQU-1824) via
    // ctx.waitUntil so they never delay the response. The waitUntil now covers
    // a single `queue.send()`; recipient resolution and the sends themselves
    // happen in the queue consumer, where they are retryable and
    // dead-letterable. Without a queue binding (local dev, e2e)
    // `dispatchCommentNotification` falls back to the old inline send. Only
    // fires for comment.create events.
    if (ctx && env.AQUILLA_PG) {
      const baseUrl = env.BASE_URL ?? 'https://aquilla.app'
      for (const entry of newEntries) {
        if (entry.eventFrame.kind === 'comment.create') {
          // Retrieve the original raw event payload by matching event id.
          const rawEvent = rawEvents.find((e) => e.id === entry.id)
          if (rawEvent) {
            const p = rawEvent.payload as {
              commentId?: string
              body?: string
              parentCommentId?: string | null
            }
            const body = p.body ?? ''
            const parentCommentId = p.parentCommentId ?? null
            ctx.waitUntil(
              dispatchCommentNotification(env, {
                baseUrl,
                projectId: rawEvent.projectId,
                author: entry.author,
                body,
                parentCommentId,
                commentId: p.commentId,
              }),
            )
          }
        }
      }
    }

    // Broadcast — non-fatal.
    if (env.FileSync && env.SYNC_SECRET_KEY) {
      const broadcastEnv: BroadcastEnv = {
        FileSync: env.FileSync,
        SYNC_SECRET_KEY: env.SYNC_SECRET_KEY,
      }

      // Coalesce dirty tables per (project, file) before broadcast.
      const dirtyByScope = new Map<string, { project: string; file: string; tables: Set<ProjectionTable> }>()
      for (const entry of newEntries) {
        if (!entry.dirtyEntry) continue
        const dirty = entry.dirtyEntry
        const key = `${dirty.project}|${dirty.file}`
        const existing = dirtyByScope.get(key)
        if (existing) {
          for (const t of dirty.tables) existing.tables.add(t)
        } else {
          dirtyByScope.set(key, { project: dirty.project, file: dirty.file, tables: new Set(dirty.tables) })
        }
      }

      const broadcasts: Promise<void>[] = []
      for (const entry of newEntries) {
        broadcasts.push(broadcastRealtime(broadcastEnv, entry.eventFrame))
      }
      for (const { project, file, tables } of dirtyByScope.values()) {
        broadcasts.push(broadcastRealtime(broadcastEnv, {
          v: 1,
          t: 'projection.dirty',
          project,
          file,
          tables: [...tables],
        }))
      }

      await Promise.all(broadcasts)
    }

    // AQU-1832: read back the progress rows this request's recompute just
    // wrote and broadcast them, so a peer's client applies the new numbers
    // instead of firing the `/progress` GET its `event.applied` handler used
    // to. One read per file here replaces one read per file PER VIEWER there.
    //
    // Built before the applied frames because it decides their
    // `progressPushed` flag, and only when there is a DO to broadcast
    // through: with no fan-out there is no push for a client to wait for, so
    // the flag would be a promise nothing keeps.
    const pushFramesByFile = await buildProgressPushFramesMap(db, env, recomputedFiles)

    // Inline each committed cell's CURRENT projected rows (post-commit) so
    // clients apply the head directly instead of a GET …/cells?cellIds=
    // round-trip per event. ONE SELECT for every cell this request touched;
    // skipped when none qualify. The same frames go to two places: the
    // ProjectSync DO broadcast (peers) and the HTTP response `applied[]`
    // (the author's own client, which would otherwise refetch after its
    // outbox flush — see src/lib/sync/outbox-flush.ts onApplied).
    const rowsByCell = await readEventAppliedRows(db, newEntries, env.SNAPSHOTS)
    const progressPushedFiles = new Set(pushFramesByFile.keys())
    for (const entry of newEntries) {
      appliedFrames.push(buildAppliedFrame(entry, rowsByCell, progressPushedFiles))
    }

    // Fan-out event.applied frames to ProjectSync DO so UI clients receive
    // real-time updates via the per-project WebSocket. Non-fatal — a missed
    // broadcast means the client will reconcile on its next poll/revalidate.
    if (env.ProjectSync && env.SYNC_SECRET_KEY) {
      // Group by project — one DO stub per project.
      const byProject = new Map<string, Array<AppliedFrame | FileProgressPushFrame>>()
      for (const frame of appliedFrames) {
        const list = byProject.get(frame.project)
        if (list) list.push(frame)
        else byProject.set(frame.project, [frame])
      }
      // AQU-1832: appended after the applied frames they belong to. A client
      // reads `progressPushed` and holds its refetch, so the numbers it is
      // holding out for must follow rather than lead. One `__broadcast` body
      // per project, fanned out to each socket in order, is what makes that
      // an ordering and not a hope.
      for (const frames of pushFramesByFile.values()) {
        for (const frame of frames) {
          const list = byProject.get(frame.project)
          if (list) list.push(frame)
          else byProject.set(frame.project, [frame])
        }
      }
      await fanOutProjectSyncMessages(env, byProject, ctx)
    }

    // FRO-479 push accelerator — see link-notify.ts for the full contract.
    // Group the lane-relevant events that just committed by upstream project,
    // and fire the notify fire-and-forget via ctx.waitUntil so it can NEVER
    // delay this response (the acceptance criterion is "upstream commit
    // latency is not measurably regressed by having many downstreams").
    // Skipped entirely when ProjectSync/ctx aren't bound (dev/test envs
    // without the DO) — the lazy-pull mirror sync remains the deterministic
    // floor either way.
    if (ctx && env.ProjectSync && env.SYNC_SECRET_KEY) {
      const touchesByProject = collectLaneTouches(newEntries.map((entry) => entry.eventFrame))
      if (touchesByProject.size > 0) {
        const projectSync = env.ProjectSync
        const secretKey = env.SYNC_SECRET_KEY
        ctx.waitUntil(
          notifyLiveDownstreamsOfUpstreamChanges(db, projectSync, secretKey, touchesByProject).catch(
            (err) => {
              console.warn('[events/route] link-notify hook failed:', err)
            },
          ),
        )
      }
    }
  }

  // Settle the allocation. Only reached when EVERY chunk committed (the
  // batch-failure path returns above) or when there was nothing to commit at
  // all — in both cases no writer is still in flight for this block, so the
  // reader fence can drop. On partial failure we deliberately skip this: the
  // ledger row expires via PENDING_ALLOC_TTL_MS and holds the advertised
  // cursor down meanwhile (conservative, correct).
  if (allocProjectId) {
    try {
      const settled = await buildSettleSeqRangeStmt(db, allocProjectId, seqBase).run()
      if ((settled.results?.length ?? 0) === 0) {
        console.warn(
          `[seq-ledger] settle found no allocation row (project=${allocProjectId}, firstSeq=${seqBase}) — ` +
            'batch outlived PENDING_ALLOC_TTL_MS; readers may have advanced past these seqs',
        )
      }
    } catch (err) {
      // Non-fatal: the events are committed. An unsettled row only fences the
      // advertised cursor until the TTL expires.
      console.warn('[events/route] seq allocation settle failed:', err)
    }
  }

  // A handler / auth 5xx inside this 200 (the batch itself committed).
  reportServerRejections(env, ctx, rawEvents, rejected)
  const stale = accepted
    .filter((a) => staleEntries.has(a.id))
    .map((a) => staleEntries.get(a.id)!)
  // AQU-1965: and the dead-letters that rode this same 200 — grouped per cell,
  // so a chain that keeps losing is countable instead of partner-reported.
  reportStaleSiblings(env, ctx, rawEvents, stale)
  return Response.json({
    accepted,
    rejected,
    stale,
    staleSource: staleSourceEntries.filter((entry) => !replayedCellEventIds.has(entry.id)),
    // Same shape as the `event.applied` WS frame, one per committed event.
    // Lets the author's client land its own write's projected rows straight
    // from the POST (no by-ids GET after the outbox flush). Omitted on the
    // partial-commit (batch-failure) path above — clients refetch as before.
    applied: appliedRowsWalled ? appliedFrames.map(({ rows: _rows, ...frame }) => frame) : appliedFrames,
  })
}
