// Builds SQL statements that advance the `cells` / `cell_validators`
// projections in response to one persisted event.
//
// AD-2 first-child-of-parent rule:
//   Before applying any cell-mutating event, the caller (route.ts /
//   rebuild.ts) checks that no other event already exists with the same
//   `(project_id, file_id, cell_id, parent_id)` and an earlier server_seq.
//   If a sibling has already won, the new event is a stale branch — its
//   row stays in `events` (so history can surface it) but does NOT update
//   the projection. The route/rebuild loop's `applyEventProjection`
//   wrapper is the single place that runs the guard.
//
// AD-9 source pin:
//   `target.cell.commit` carries an optional `sourceEventId`. When set,
//   the projection writes it to `cells.source_event_id` so the stale-
//   source query is a direct pointer comparison.
//
// Hash function: djb2 (32-bit), unchanged. Kept as a cheap FTS-skipping
// fingerprint on `content_hash`.

import { parseFileExtension } from '../../../shared/tools/file-extension'
import type { AquillaDb, AquillaStatement } from '../../../db/shim/postgres'
import { buildImportValidationStmts, isValidatedOnImport } from './import-validation'
import type { EventKind, EventPayloads, CommentScope } from './types'
import type { ChainSlot } from './chain-claims'
import { eventQualifiedParentKey } from './chain-claims'
import { ROLE } from './role-policy'
import { trackPatchRequiresExisting } from './track-editing-authority'
import { usableCorpusMarker } from './corpus-marker'
import { sameFileSql } from '../../../db/shared/cell-lookup-sql'
import { assignDeclaredLanguages } from '../../../db/shared/file-declared-languages'
import { cellMetadataMergeBaseSql } from '../../../db/shared/cell-metadata-sql'
import { usableSortIndex } from './sort-index'
import { lineRoomToStore } from './line-room-authority'
import { commentAuthorLabel } from './comment-authorship'
import {
  audioLaneDualReadBinds,
  audioLaneDualReadSql,
  audioLaneResolveBinds,
  audioLaneResolveSql,
  audioSelectScopeBinds,
  audioSelectScopeSql,
  backtranslationLaneMatchBinds,
  backtranslationLaneMatchSql,
  laneIdResolveBinds,
  laneIdResolveSql,
  targetLaneDualReadBinds,
  targetLaneDualReadSql,
} from './lane-id-sql'
import { eventLaneTag } from '../../../src/lib/lanes/event-lane'
import { visibleCellIdSql, visibleSourceSql } from './hidden-cells-scope'
import { liveCellIdSql, liveSourceSql } from './tombstoned-cells-scope'
import { coerceExternalIds } from '../../../src/lib/terminology/external-ids'
import { coercePronunciation, hasPronunciation } from '../../../src/lib/terminology/pronunciation'
import { buildRemovedCellArchiveStmt, buildRemovedCellRestoreStmts } from './removed-cell-archive'
import {
  CUT_LEVEL_UNCHANGED_SQL,
  cutLevelRestoreStmt,
  cutLevelUnchangedBinds,
  cutVoteArchiveStmt,
  cutVoteRestoreStmt,
  RECORDED_CUT_PAIR_SQL,
  recordedCutPairBinds,
} from './cut-vote-archive'

export { laneIdResolveBinds, laneIdResolveSql } from './lane-id-sql'
import { buildFileRevisionIndexStmts } from './file-revision-sql'
import { lineEndMs, storedLine } from './volume-line'

// AQU-1693: a concept's Bible entity link. Nothing upstream validates an
// app-pushed term.* payload, so the projector coerces it: a malformed value
// must never become a link that names someone.

/** term.create: the link as JSON, or NULL (absent, malformed or empty). */
function createExternalIdsJson(raw: unknown): string | null {
  const ids = raw === undefined ? undefined : coerceExternalIds(raw)
  return ids?.acai ? JSON.stringify(ids) : null
}

/** term.update, for COALESCE: NULL leaves the column alone (absent or malformed); `{}` unlinks. */
function updateExternalIdsJson(raw: unknown): string | null {
  const ids = raw === undefined ? undefined : coerceExternalIds(raw)
  return ids === undefined ? null : JSON.stringify(ids)
}

// A concept's pronunciation, coerced for the same reason as the link above.

/** term.create: the pronunciation as JSON, or NULL (absent, malformed or empty). */
function createPronunciationJson(raw: unknown): string | null {
  const value = raw === undefined ? undefined : coercePronunciation(raw)
  return hasPronunciation(value) ? JSON.stringify(value) : null
}

/** term.update, for COALESCE: NULL leaves the column alone (absent or malformed); `{}` clears. */
function updatePronunciationJson(raw: unknown): string | null {
  const value = raw === undefined ? undefined : coercePronunciation(raw)
  return value === undefined ? null : JSON.stringify(value)
}

// A single event row as it lives in Postgres. JSON.parse on `payload` is the
// caller's responsibility — `payload` here is already an object.
export interface PersistedEvent<K extends EventKind = EventKind> {
  id: string
  schemaVersion: number
  projectId: string
  fileId: string | null
  cellId: string | null
  /** AD-2: prior winning event on the cell's chain. */
  parentId: string | null
  kind: K
  author: string
  payload: unknown      // narrowed via kind in the switch below
  clientTs: number
  serverTs: number
  /** AD-2: per-project monotonic. Set only on rows that have been read back
   *  from Postgres (read-side paths); write paths leave it undefined because the
   *  value is derived atomically inside the events INSERT, not in JS. */
  serverSeq?: number
  /**
   * Caller's resolved project role level (numeric). Populated by the route
   * from EventClaims.roleLevel so the projection can apply foreign-vs-self
   * enforcement without a separate DB read.
   */
  callerRole?: number
}

/**
 * djb2, 32-bit. Cheap change-detection marker — not a cryptographic hash.
 */
export function contentHash(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function countWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

/**
 * COMEANDSEE slice 2 (board 80 I): the `cells.pulled_text` a target commit
 * writes (migration 0221). The rule, the same in all three target-commit
 * paths:
 *   - the payload carries `pulled_from` (a pull, its Redo, "Pull again") →
 *     its `text`;
 *   - the committed value is empty after trim (the pull's Undo, a cleared
 *     line) → NULL;
 *   - otherwise (a person's edit) → unchanged, so the app can tell "you edited
 *     it" (line ≠ record) from "the subtitle changed" (record ≠ subtitle now).
 * This returns the value to INSERT; the conflict UPDATE keeps the old record
 * when it is NULL and the value has words, and clears it when the value has
 * none. `word_count = 0` is exactly "empty after trim" (`countWords`), so SQL
 * reads the JS rule from a column it already has.
 */
function pulledTextOf(payload: EventPayloads['target.cell.commit'], value: string): string | null {
  const pulled = payload.pulled_from
  if (!pulled || typeof pulled.text !== 'string') return null
  return value.trim() === '' ? null : pulled.text
}

/** The ON CONFLICT half of {@link pulledTextOf}, for the two upserts. */
const PULLED_TEXT_ON_CONFLICT_SQL = `pulled_text = CASE WHEN excluded.pulled_text IS NOT NULL THEN excluded.pulled_text
                                 WHEN excluded.word_count = 0 THEN NULL
                                 ELSE cells.pulled_text END`

/** Set-based projection for bilingual genesis imports. These events are
 * created alongside their source parents by POST /import, so no pre-existing
 * target branch can exist. The event log still retains the parent/source pin;
 * this helper only avoids thousands of one-row projection statements. */
export function buildBulkTargetCellCommitStmt(
  db: AquillaDb,
  events: PersistedEvent<'target.cell.commit'>[],
): AquillaStatement {
  if (events.length === 0) throw new Error('buildBulkTargetCellCommitStmt: empty events')
  const byCellLane = new Map<string, PersistedEvent<'target.cell.commit'>>()
  for (const event of events) {
    if (!event.fileId || !event.cellId) {
      throw new Error(`target.cell.commit event ${event.id} is missing fileId or cellId`)
    }
    const payload = event.payload as EventPayloads['target.cell.commit']
    byCellLane.set(`${event.cellId}\u0000${laneOfEvent(event.kind, payload)}`, event)
  }

  const rows = [...byCellLane.values()]
  const binds: unknown[] = []
  for (const event of rows) {
    const payload = event.payload as EventPayloads['target.cell.commit']
    const value = payload.value ?? ''
    const lane = laneOfEvent(event.kind, payload)
    binds.push(
      event.projectId,
      event.fileId,
      event.cellId,
      value,
      payload.valueHtml ?? null,
      event.id,
      payload.sourceEventId ?? null,
      payload.sourceContentHash ?? null,
      event.author,
      event.serverTs,
      countWords(value),
      contentHash(value),
      payload.ai_suggestion ? 1 : 0,
      pulledTextOf(payload, value),
      // Lane identity is lane_id. The projection target_lang column is not filled.
      ...laneIdResolveBinds('target', event.projectId, lane),
    )
  }
  const placeholders = Array(rows.length)
    .fill(`(?, ?, ?, 'target', ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ${laneIdResolveSql('target')})`)
    .join(',\n')
  return db.prepare(
    `INSERT INTO cells (
      project_id, file_id, cell_id, side, value, value_html, type,
      canonical_ref, anchor_cell_id, event_id, source_event_id, source_content_hash,
      last_editor, last_edit_at, validated, word_count, content_hash, ai_drafted, pulled_text, lane_id
    ) VALUES ${placeholders}
    ON CONFLICT(project_id, file_id, cell_id, lane_id) DO UPDATE SET
      value = excluded.value,
      value_html = excluded.value_html,
      event_id = excluded.event_id,
      source_event_id = excluded.source_event_id,
      source_content_hash = excluded.source_content_hash,
      last_editor = excluded.last_editor,
      last_edit_at = excluded.last_edit_at,
      word_count = excluded.word_count,
      content_hash = excluded.content_hash,
      validated = 0,
      endorsement_count = 0,
      ai_drafted = excluded.ai_drafted,
      ${PULLED_TEXT_ON_CONFLICT_SQL},
      lane_id = COALESCE(excluded.lane_id, cells.lane_id)`,
  ).bind(...binds)
}

export interface BulkGatedTargetCellCommitItem {
  event: PersistedEvent<'target.cell.commit'>
  chainGate: ChainSlot
}

/**
 * Multi-row gated projection for `target.cell.commit` batches in `POST /events`.
 * Preserves AD-2 `chain_claims` + head-CAS (`cells.event_id = parent_id`) arbitration
 * and returns the `event_id` of every row that actually advanced `cells`.
 */
export function buildBulkGatedTargetCellCommitStmt(
  db: AquillaDb,
  items: readonly BulkGatedTargetCellCommitItem[],
): AquillaStatement {
  if (items.length === 0) throw new Error('buildBulkGatedTargetCellCommitStmt: empty items')
  const placeholders = Array(items.length)
    .fill('(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .join(',\n')
  const binds: unknown[] = []
  for (const { event, chainGate } of items) {
    if (!event.fileId || !event.cellId) {
      throw new Error(`target.cell.commit event ${event.id} is missing fileId or cellId`)
    }
    const tp = event.payload as EventPayloads['target.cell.commit']
    const value = tp.value ?? ''
    const valueHtml = tp.valueHtml ?? null
    const sourceEventId = tp.sourceEventId ?? null
    const sourceContentHash = tp.sourceContentHash ?? null
    const aiDrafted = tp.ai_suggestion ? 1 : 0
    const aiDraft = aiDrafted ? JSON.stringify(tp.ai_draft ?? null) : null
    const laneTag = laneOfEvent(event.kind, tp)
    const wordCount = countWords(value)
    const hash = contentHash(value)
    binds.push(
      event.projectId,
      event.fileId,
      event.cellId,
      laneTag,
      value,
      valueHtml,
      event.id,
      event.parentId ?? null,
      chainGate.parentKey,
      sourceEventId,
      sourceContentHash,
      event.author,
      event.serverTs,
      wordCount,
      hash,
      aiDrafted,
      aiDraft,
      pulledTextOf(tp, value),
    )
  }
  return db
    .prepare(
      `WITH input(
  project_id, file_id, cell_id, lane_tag, value, value_html,
  event_id, parent_id, parent_key, source_event_id, source_content_hash,
  author, server_ts, word_count, content_hash, ai_drafted, ai_draft, pulled_text
) AS (
  VALUES ${placeholders}
),
resolved AS (
  SELECT
    i.project_id,
    i.file_id,
    i.cell_id,
    (SELECT id FROM public.lanes
      WHERE project_id = i.project_id AND role = 'target' AND legacy_tag = i.lane_tag) AS lane_id,
    i.value,
    i.value_html::text AS value_html,
    i.event_id,
    i.parent_id::text AS parent_id,
    i.parent_key,
    i.source_event_id::text AS source_event_id,
    i.source_content_hash::text AS source_content_hash,
    i.author,
    i.server_ts::bigint AS server_ts,
    i.word_count::integer AS word_count,
    i.content_hash,
    i.ai_drafted::integer AS ai_drafted,
    i.ai_draft::text::jsonb AS ai_draft,
    i.pulled_text::text AS pulled_text
  FROM input i
  WHERE EXISTS (
    SELECT 1 FROM chain_claims cc
     WHERE cc.project_id = i.project_id
       AND cc.file_id = i.file_id
       AND cc.cell_id = i.cell_id
       AND cc.parent_key = i.parent_key
       AND cc.event_id = i.event_id
  )
),
updated AS (
  UPDATE cells c
     SET value               = r.value,
         value_html          = r.value_html,
         event_id            = r.event_id,
         source_event_id     = r.source_event_id,
         source_content_hash = r.source_content_hash,
         last_editor         = r.author,
         last_edit_at        = r.server_ts,
         word_count          = r.word_count,
         content_hash        = r.content_hash,
         validated           = 0,
         endorsement_count   = 0,
         ai_drafted          = r.ai_drafted,
         ai_draft            = r.ai_draft,
         -- 80 I: see pulledTextOf (set by a pull, cleared when emptied, else kept).
         pulled_text         = CASE WHEN r.pulled_text IS NOT NULL THEN r.pulled_text
                                    WHEN r.word_count = 0 THEN NULL
                                    ELSE c.pulled_text END,
         lane_id             = COALESCE(r.lane_id, c.lane_id)
    FROM resolved r
   WHERE c.project_id = r.project_id
     AND c.file_id    = r.file_id
     AND c.cell_id    = r.cell_id
     AND c.lane_id    = r.lane_id
     AND c.event_id   = r.parent_id
  RETURNING c.event_id
),
inserted AS (
  INSERT INTO cells (
    project_id, file_id, cell_id, side, value, value_html, type,
    canonical_ref, anchor_cell_id, event_id, source_event_id,
    source_content_hash,
    last_editor, last_edit_at, validated, word_count, content_hash,
    ai_drafted, ai_draft, pulled_text, lane_id
  )
  SELECT
    r.project_id, r.file_id, r.cell_id, 'target', r.value, r.value_html, NULL,
    NULL, NULL, r.event_id, r.source_event_id,
    r.source_content_hash,
    r.author, r.server_ts, 0, r.word_count, r.content_hash,
    r.ai_drafted, r.ai_draft, r.pulled_text, r.lane_id
  FROM resolved r
  WHERE NOT EXISTS (SELECT 1 FROM updated u WHERE u.event_id = r.event_id)
  ON CONFLICT (project_id, file_id, cell_id, lane_id) DO NOTHING
  RETURNING event_id
)
SELECT event_id FROM updated
UNION ALL
SELECT event_id FROM inserted`,
    )
    .bind(...binds)
}

/**
 * Multi-row Autopilot draft reconciliation for `target.cell.commit` batches.
 * Mirrors the single-row `contextual_drafts` + `contextual_run_events` statement
 * in `buildEventProjectionStmts` (AQU-826 / AQU-1610).
 */
export function buildBulkContextualDraftReconcileStmt(
  db: AquillaDb,
  events: readonly PersistedEvent<'target.cell.commit'>[],
): AquillaStatement {
  if (events.length === 0) throw new Error('buildBulkContextualDraftReconcileStmt: empty events')
  const placeholders = Array(events.length).fill('(?, ?, ?, ?, ?, ?, ?, ?)').join(',\n')
  const binds: unknown[] = []
  for (const event of events) {
    if (!event.fileId || !event.cellId) {
      throw new Error(`target.cell.commit event ${event.id} is missing fileId or cellId`)
    }
    const tp = event.payload as EventPayloads['target.cell.commit']
    const value = tp.value ?? ''
    const laneTag = laneOfEvent(event.kind, tp)
    binds.push(
      event.projectId,
      event.fileId,
      event.cellId,
      laneTag,
      value,
      event.id,
      event.author,
      event.serverTs,
    )
  }
  return db
    .prepare(
      `WITH input(
  project_id, file_id, cell_id, lane_tag, value, event_id, author, server_ts
) AS (
  VALUES ${placeholders}
),
reconciled AS (
  UPDATE contextual_drafts AS draft
     SET status = CASE WHEN draft.text = i.value THEN 'applied' ELSE 'superseded' END,
         reviewed_at = to_timestamp(i.server_ts::double precision / 1000.0),
         reviewed_by = i.author
    FROM input i
   WHERE draft.project_id = i.project_id
     AND draft.file_id    = i.file_id
     AND draft.cell_id    = i.cell_id
     AND draft.created_at <= to_timestamp(i.server_ts::double precision / 1000.0)
     AND draft.status     = 'proposed'
     AND draft.lane_id    = (
           SELECT id FROM public.lanes
            WHERE project_id = i.project_id AND role = 'target' AND legacy_tag = i.lane_tag
         )
     AND EXISTS (
           SELECT 1
             FROM cells AS projected
            WHERE projected.project_id = i.project_id
              AND projected.file_id    = i.file_id
              AND projected.cell_id    = i.cell_id
              AND projected.side       = 'target'
              AND projected.lane_id    = draft.lane_id
              AND projected.event_id   = i.event_id
         )
  RETURNING draft.id, draft.run_id, draft.project_id,
            draft.file_id, draft.cell_id, draft.status,
            i.event_id AS commit_event_id,
            i.server_ts::double precision AS commit_server_ts
)
INSERT INTO contextual_run_events
  (id, run_id, project_id, file_id, kind, span_id, span_label,
   status, phase, summary, details, created_at)
SELECT commit_event_id, run_id, project_id, file_id, 'draft_reviewed', NULL, NULL,
       status,
       NULL,
       CASE WHEN status = 'applied' THEN 'Draft applied' ELSE 'Draft superseded' END,
       jsonb_build_object(
         'draftId', left(id, 256),
         'cellId', left(cell_id, 256),
         'outcome', status
       ),
       to_timestamp(commit_server_ts / 1000.0)
  FROM reconciled
 WHERE octet_length(run_id) <= 512
   AND octet_length(project_id) <= 512
   AND octet_length(file_id) <= 512
   AND commit_event_id ~ '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-7[0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}$'
ON CONFLICT (id) DO NOTHING`,
    )
    .bind(...binds)
}

/**
 * AQU-538: the target-language lane a target-side cell event addresses.
 * Absent or '' `targetLang` resolves to the lane whose legacy_tag is ''
 * (every pre-lane event), and non-target kinds always resolve to ''
 * (source rows are shared by all lanes and never carry a lane). Part of
 * the cells row key and, for non-default lanes, of the AD-2 chain slot
 * (chain-claims.ts laneQualifiedParentKey).
 *
 * AQU-1612: the tag-only arm of the one lane resolver
 * (src/lib/lanes/event-lane.ts). An event may also carry `laneId`; the
 * perimeter resolves that to this tag before the event is stored, and
 * replay prefers the id where it has the lane rows to resolve it with
 * (chain-head-replay.ts). Every key keeps its historical tag shape.
 */
export function laneOfEvent(kind: string, payload: unknown): string {
  return eventLaneTag(kind, payload)
}

/**
 * AQU-1591: the lane tag a `cell.audio.*` event names.
 *
 * Its own function rather than a `kind` added to {@link laneOfEvent}, because
 * the two answer different questions. `laneOfEvent` keys the AD-2 parent chain
 * and the write authorization, where a non-`target.cell.*` kind deliberately
 * has no lane; this one says which lane a TAKE lands in, and the answer for an
 * audio event that names no lane is the default lane's tag — the `''` the
 * backfill (AQU-1616) uses for exactly the same rows.
 *
 * Deliberately no `projectDefaultLane` resolver argument. `cell_audio.lane_id`
 * is written through `public.lanes` by legacy tag, so `''` resolves to the same
 * lane ROW the resolver would have named, and a second spelling of "the default
 * lane" is one more thing that can disagree.
 */
/**
 * AQU-1767: the shortest piece a cut may leave on either side, in ms. Mirrored
 * by the client's `CUT_MIN_PIECE_MS` (src/lib/audio/cut-take.ts) so the blade
 * is never offered where the server would refuse it.
 */
export const CUT_MIN_PIECE_MS = 100

/** AQU-1767: a take's piece GROUP — the take it was cut from, or itself. */
const PIECE_GROUP_SQL = 'COALESCE(piece_of, audio_id)'

/**
 * AQU-1767: the group of one named take, as a scalar subquery. A take that does
 * not exist yet (a fresh attach) is its own group, which is what the outer
 * COALESCE says.
 */
function pieceGroupOfSql(): string {
  return `COALESCE((SELECT g.piece_of FROM cell_audio g
                     WHERE g.project_id = ? AND g.file_id = ? AND g.cell_id = ? AND g.audio_id = ?), ?)`
}

/**
 * AQU-1767: the group an ATTACH lands in, as a scalar subquery. An existing
 * take's own (its root, or itself); otherwise the last bind — the payload's
 * `pieceOf` for a piece being born, else the attached id. Binds: the first four
 * of {@link pieceGroupOfBinds}, then that fallback.
 */
function attachGroupOfSql(): string {
  return `COALESCE((SELECT COALESCE(g.piece_of, g.audio_id) FROM cell_audio g
                     WHERE g.project_id = ? AND g.file_id = ? AND g.cell_id = ? AND g.audio_id = ?), ?)`
}

/** Binds for {@link pieceGroupOfSql}. */
function pieceGroupOfBinds(projectId: string, fileId: string, cellId: string, audioId: string): unknown[] {
  return [projectId, fileId, cellId, audioId, audioId]
}

/**
 * AQU-1767: the lane a piece BORN through an attach (`pieceOf`) lands in — the
 * lane of the take it is a piece of, when that take has a row, copied as
 * `cell.audio.cut` copies its parent's `lane_id` (NULL included). A split take
 * is one take, so its pieces never span two languages, whatever lane the event
 * names; the payload's `targetLang` decides only while the root has no row.
 * Binds: {@link attachPieceLaneBinds}.
 */
function attachPieceLaneSql(): string {
  const root = `FROM cell_audio r WHERE r.project_id = ? AND r.file_id = ? AND r.cell_id = ? AND r.audio_id = ?`
  return `CASE WHEN EXISTS (SELECT 1 ${root}) THEN (SELECT r.lane_id ${root}) ELSE ${audioLaneResolveSql()} END`
}

/** Binds for {@link attachPieceLaneSql}: the root's key twice, then {@link audioLaneResolveBinds}. */
function attachPieceLaneBinds(
  projectId: string,
  fileId: string,
  cellId: string,
  pieceOf: string,
  role: string,
  targetLang: string,
): unknown[] {
  const root = [projectId, fileId, cellId, pieceOf]
  return [...root, ...root, ...audioLaneResolveBinds(projectId, role, targetLang)]
}

export function laneOfAudioEvent(payload: unknown): string {
  const lang = (payload as { targetLang?: unknown } | null | undefined)?.targetLang
  return typeof lang === 'string' ? lang : ''
}

/**
 * AQU-2432 (Sam, Nov 9): the `cells.metadata` key an unrecorded line's room is
 * stored under for a language — `recordings_room_ms` for the project's default
 * one (tag `''`), `recordings_room_ms:<tag>` for any other. The client reads
 * the same key (src/lib/timeline/line-room.ts, `lineRoomKey`); the two must
 * agree.
 */
export function lineRoomMetadataKey(laneTag: string): string {
  return laneTag ? `recordings_room_ms:${laneTag}` : 'recordings_room_ms'
}

/**
 * AQU-1589: the lane tag a `cell.backtranslation.set` event names.
 *
 * Its own function for the same reason as {@link laneOfAudioEvent}: a
 * back-translation is not a cells row and takes no part in the AD-2 chain, so
 * it stays out of {@link laneOfEvent}. Its `lane_id` is resolved from this tag
 * — `legacy_tag`, never the lane's name. Absent or '' is the lane whose
 * `legacy_tag` is ''.
 */
export function laneOfBacktranslationEvent(payload: unknown): string {
  const lang = (payload as { targetLang?: unknown } | null | undefined)?.targetLang
  return typeof lang === 'string' ? lang : ''
}

/**
 * AQU-1408: the lane tag a `cell.gloss.set` event names.
 *
 * Same rule as {@link laneOfBacktranslationEvent} — a gloss is not a cells row
 * and takes no part in the AD-2 chain, so it stays out of {@link laneOfEvent}
 * too. Separate function rather than a shared one because the two kinds can
 * diverge (a gloss has no `polished` dimension) and a shared helper would hide
 * that the day one of them grows a second lane field.
 */
export function laneOfGlossEvent(payload: unknown): string {
  const lang = (payload as { targetLang?: unknown } | null | undefined)?.targetLang
  return typeof lang === 'string' ? lang : ''
}

// Full-text index maintenance: none. Postgres auto-maintains the
// cells.value_tsv generated column + its GIN index on every cells write, so the
// projection emits no index statements of its own.

/**
 * Recompute the denormalized `files` rollup counters from the live `cells`
 * rows for one file. Pushed AFTER the cells DML so the correlated subqueries
 * observe the post-mutation state.
 *
 * Self-healing by design: every cell-mutating event re-derives the counters
 * from scratch, so they converge to the truth regardless of AD-2 chain races,
 * out-of-order delivery, or a replayed event log. Incremental +1/-1 deltas
 * would drift the moment two events raced — the v3 projection is meant to be a
 * pure function of the `cells` table, so we recompute rather than increment.
 *
 * Definitions:
 *   cell_count     — distinct cell positions (paired source/target share an id)
 *   approved_count — validated cells with content (only target rows ever carry
 *                    validated=1; a vote on an empty line validates no text)
 *   filled_count   — target cells with content (TRIM(value) != ''); the
 *                    "translated / has a draft" signal the chapter dots encode
 *   word_count     — total target-side words (translation output)
 *   last_edit_at   — most recent cell edit on the file (also drives file sort)
 *
 * None of them counts a hidden cell (AQU-1424) or a cell the upstream deleted
 * from a live link (its tombstoned source row and any orphaned translation).
 *
 * AQU-1083 adds the structural_* trio: the same cell/filled/approved counts
 * restricted to cells whose SOURCE row is a heading or paratext. Membership is
 * a property of the source row, but filled and approved count TARGET rows whose
 * own type is null, so every row resolves its type through the paired source
 * via idx_cells_pair_lookup. They are maintained unconditionally — no counter
 * here knows anything about the setting — so a reader that excludes structural
 * cells subtracts, and the policy can be toggled without reprojecting.
 *
 * Driven FROM `files` rather than from `cells` so a file whose cells have all
 * been deleted is still reset to zero. The per-project form relied on that.
 *
 * cell_count deliberately avoids COUNT(DISTINCT cell_id): that sorts the whole
 * row set (value included, ~170 B/row) and spilled to disk on every
 * 30K+-cell file under prod's 4 MB work_mem (4.6 GB temp over 8.6 days).
 * GROUP BY cell_id over cells_pkey (project_id, file_id, cell_id, …) is an
 * ordered Index Only Scan + Group — no sort at any work_mem. Guarded by
 * __tests__/hot-query-plans.test.ts. The structural cell count needs no
 * DISTINCT at all: a cell has exactly one source row, so counting structural
 * SOURCE rows is the distinct count.
 *
 * NOTE: this is what was always meant by file-create's "counters are
 * maintained by the cell commit projection path" comment — that maintenance
 * never actually existed before, so every `files` row sat at cell_count=0.
 */
/** Which files the CTE gathers: one, every file in the project, or (AQU-557,
 *  POST /migrate/finalize) the project narrowed to an `IN (…)` list of that
 *  many ids. Bind order follows the SQL: projectId, the id(s), serverTs,
 *  projectId. */
type FileCountersScope = 'file' | 'project' | { fileIds: number }

function fileCountersSql(scope: FileCountersScope): string {
  const narrow =
    scope === 'file'
      ? ' AND f.id = ?'
      : scope === 'project'
        ? ''
        : ` AND f.id IN (${Array.from({ length: scope.fileIds }, () => '?').join(', ')})`
  return `WITH counters AS (
         SELECT f.id AS file_id,
                (SELECT COUNT(*) FROM (
                   SELECT 1 FROM cells
                    WHERE project_id = f.project_id AND file_id = f.id
                      -- AQU-1424: a cell parked with Hide cell is not work, so it
                      -- leaves the file's denominator. It reads the SHARED SOURCE ROW's
                      -- flag rather than each row's own: the flag lives only there
                      -- (hiding is per cell, not per lane), and a target row created
                      -- after the hide carries none of its own.
                      --
                      -- The SET form, not a correlated NOT EXISTS, and the difference is
                      -- load-bearing: this GROUP BY is under the plan-shape guardrail in
                      -- hot-query-plans.test.ts and must stay Sort-free. NOT EXISTS makes
                      -- the planner sort the inner side. See visibleCellIdSql.
                      -- Unqualified cell_id, like the two predicates above it: this
                      -- subquery's only FROM relation is cells, so it resolves there
                      -- unambiguously. A cells-qualified column would be equally valid
                      -- SQL, but it trips the guard in event-projection.test.ts that
                      -- catches a cells column pasted into a statement whose own FROM has
                      -- no cells — a real bug (AQU-1068, it broke removal outright) worth
                      -- keeping a blunt check for.
                      AND ${visibleCellIdSql('cell_id', 'f.project_id', 'f.id')}
                      -- A cell the upstream deleted (a live link's tombstone) leaves it
                      -- too, by the same set form and for the same plan reason. See
                      -- tombstoned-cells-scope.ts.
                      AND ${liveCellIdSql('cell_id', 'f.project_id', 'f.id')}
                    GROUP BY cell_id
                 ) AS distinct_cells)::integer AS cell_count,
                COUNT(*) FILTER (WHERE c.validated = 1 AND TRIM(c.value) != '')::integer AS approved_count,
                COUNT(*) FILTER (
                  WHERE c.side = 'target' AND TRIM(c.value) != ''
                )::integer AS filled_count,
                COALESCE(SUM(c.word_count) FILTER (WHERE c.side = 'target'), 0)::integer AS word_count,
                MAX(c.last_edit_at) AS last_edit_at,
                COUNT(*) FILTER (
                  WHERE c.side = 'target' AND c.ai_drafted = 1
                )::integer AS ai_drafted_count,
                COUNT(*) FILTER (
                  WHERE c.side = 'source' AND c.type IN ('heading', 'paratext')
                )::integer AS structural_cell_count,
                COUNT(*) FILTER (
                  WHERE s.type IN ('heading', 'paratext')
                    AND c.side = 'target' AND TRIM(c.value) != ''
                )::integer AS structural_filled_count,
                COUNT(*) FILTER (
                  WHERE s.type IN ('heading', 'paratext')
                    AND c.validated = 1 AND TRIM(c.value) != ''
                )::integer AS structural_approved_count,
                COUNT(*) FILTER (
                  WHERE s.type IN ('heading', 'paratext')
                    AND c.side = 'target' AND c.ai_drafted = 1
                )::integer AS structural_ai_drafted_count
           FROM files f
           LEFT JOIN cells c
             ON c.project_id = f.project_id
            AND c.file_id = f.id
           LEFT JOIN cells s
             ON s.project_id = c.project_id
            AND ${sameFileSql('s', 'c')}
            AND s.cell_id = c.cell_id
            AND s.side = 'source'
          WHERE f.project_id = ?${narrow}
            -- AQU-2459 Phase B: virtual source files have zero source rows in
            -- cells and maintain their counters from the R2 manifest via
            -- virtual-progress.ts. Never let a SQL counter sweep zero them out.
            AND f.source_virtual = FALSE
            -- AQU-1424: every FILTERed counter above is gated here once rather than
            -- one by one. Alias s IS the shared source row, so its hidden_at answers for
            -- the whole cell; c.hidden_at would let every target row of a parked cell
            -- through, since the flag never lands on a target row.
            --
            -- IS NULL is doing double duty on purpose, and the LEFT JOINs need it to: an
            -- absent s reads as VISIBLE, which keeps both the source-less rows AQU-1068
            -- creates and the all-null row of an empty file. That empty row is what
            -- drives the counters to 0 instead of leaving them stale.
            AND ${visibleSourceSql('s')}
            -- The same gate for a cell the upstream deleted: its tombstoned source row
            -- and any translation orphaned on it stay in cells for the review panel,
            -- but they are not the file's work. Same LEFT JOIN null-safety as above.
            AND ${liveSourceSql('s')}
          GROUP BY f.id
       )
       UPDATE files SET cell_count = counters.cell_count,
         approved_count = counters.approved_count,
         filled_count = counters.filled_count,
         word_count = counters.word_count,
         last_edit_at = counters.last_edit_at,
         ai_drafted_count = counters.ai_drafted_count,
         structural_cell_count = counters.structural_cell_count,
         structural_filled_count = counters.structural_filled_count,
         structural_approved_count = counters.structural_approved_count,
         structural_ai_drafted_count = counters.structural_ai_drafted_count,
         updated_at = ?
        FROM counters
       WHERE files.id = counters.file_id AND files.project_id = ?`
}

export function fileCountersRecomputeStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  serverTs: number,
): AquillaStatement {
  return db.prepare(fileCountersSql('file')).bind(projectId, fileId, serverTs, projectId)
}

/**
 * AQU-490: re-derive one take's vote count from `cell_audio_validators`.
 *
 * A COUNT rather than an increment, so replaying the log twice cannot drift it
 * — the same property that makes `cells.endorsement_count` safe where a stamped
 * `cells.validated` is not. Every writer of a validator row runs this
 * afterwards, which is now exactly two: validate and unvalidate. Trim used to
 * be the third and no longer touches votes at all.
 */
export function audioValidatorCountRecomputeStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  cellId: string,
  audioId: string,
): AquillaStatement {
  return db
    .prepare(
      `UPDATE cell_audio
          SET validator_count = (
            SELECT COUNT(*) FROM cell_audio_validators v
             WHERE v.project_id = cell_audio.project_id
               AND v.file_id    = cell_audio.file_id
               AND v.cell_id    = cell_audio.cell_id
               AND v.audio_id   = cell_audio.audio_id
          )
        WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?`,
    )
    .bind(projectId, fileId, cellId, audioId)
}

/**
 * The same counters for every file in a project, in one statement — or, with
 * `fileIds`, for just those files (AQU-557: POST /migrate/finalize names the
 * files a push touched so a wide project is not rescanned on every chunk).
 *
 * Used by the rebuild and by POST /migrate/finalize, which both replay a whole
 * project and defer per-event counter maintenance. Both used to carry their own
 * hand-written copy of the SQL above — and one of them had already drifted,
 * silently leaving `ai_drafted_count` behind. AQU-1083 would have made that
 * worse in a way nobody would notice: a rebuild would have quietly restored
 * headings to the totals a project had chosen to exclude. One builder, three
 * scopes.
 *
 * An empty `fileIds` list means the whole project, never "no files": a caller
 * that computed an empty scope must not silently skip the repair, and the
 * unscoped recompute is a superset of any scope.
 */
export function projectFileCountersRecomputeStmt(
  db: AquillaDb,
  projectId: string,
  serverTs: number,
  fileIds?: readonly string[] | null,
): AquillaStatement {
  if (!fileIds?.length) {
    return db.prepare(fileCountersSql('project')).bind(projectId, serverTs, projectId)
  }
  return db
    .prepare(fileCountersSql({ fileIds: fileIds.length }))
    .bind(projectId, ...fileIds, serverTs, projectId)
}

/**
 * Bulk variant of the `source.cell.create` cells upsert (POST /import fast
 * path) — one multi-row INSERT instead of one statement per cell, because the
 * Postgres shim executes batch statements as sequential round trips. MUST stay
 * column-for-column identical to the single-row insert in
 * buildEventProjectionStmts' source.cell.create case (no chain gate: bulk
 * import is genesis-only, the same ungated shape the route used before).
 *
 * Rows are deduped by (cell_id) keeping the LAST occurrence — Postgres errors
 * on a multi-row ON CONFLICT DO UPDATE touching the same row twice, and
 * last-wins matches what the sequential per-row upserts did.
 */
export function buildBulkSourceCellCreateStmt(
  db: AquillaDb,
  events: PersistedEvent[],
): AquillaStatement {
  if (events.length === 0) throw new Error('buildBulkSourceCellCreateStmt: empty events')
  const byCell = new Map<string, PersistedEvent>()
  for (const event of events) {
    const p = event.payload as EventPayloads['source.cell.create']
    const cellId = p.cellId ?? event.cellId
    if (!event.fileId) throw new Error(`source.cell.create event ${event.id} is missing fileId`)
    if (!cellId) throw new Error(`source.cell.create event ${event.id} is missing cellId`)
    byCell.set(cellId, event)
  }
  const rows = [...byCell.values()]
  const binds: unknown[] = []
  for (const event of rows) {
    const p = event.payload as EventPayloads['source.cell.create']
    const value = p.value ?? ''
    binds.push(
      event.projectId,
      event.fileId,
      p.cellId ?? event.cellId,
      'source',
      value,
      p.valueHtml ?? null,
      p.type ?? null,
      p.canonicalRef ?? null,
      p.anchorCellId ?? null,
      event.id,
      event.author,
      event.serverTs,
      countWords(value),
      contentHash(value),
      p.startMs ?? null,
      p.endMs ?? null,
      p.medium ?? null,
      p.sequenceIndex ?? null,
      p.transcription ?? null,
      p.cameraState ?? null,
      // OBS parity: extensible per-cell metadata bucket, JSON-encoded for JSONB.
      p.metadata != null ? JSON.stringify(p.metadata) : null,
      // AQU-1240 slice 5: resolve this source row's opaque lane_id.
      ...laneIdResolveBinds('source', event.projectId, ''),
    )
  }
  // Bulk import is source-only. The row's lane_id is the project's source
  // lane. The projection target_lang column is left at its default.
  const placeholders = Array(rows.length)
    .fill(`(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ${laneIdResolveSql('source')})`)
    .join(',\n')
  return db
    .prepare(
      `INSERT INTO cells (
        project_id, file_id, cell_id, side, value, value_html, type,
        canonical_ref, anchor_cell_id, event_id, source_event_id,
        last_editor, last_edit_at, validated, word_count, content_hash,
        start_ms, end_ms,
        medium, sequence_index, transcription, camera_state, metadata,
        lane_id
      ) VALUES ${placeholders}
      ON CONFLICT(project_id, file_id, cell_id, lane_id) DO UPDATE SET
        side           = excluded.side,
        value          = excluded.value,
        value_html     = excluded.value_html,
        type           = excluded.type,
        canonical_ref  = excluded.canonical_ref,
        anchor_cell_id = excluded.anchor_cell_id,
        event_id       = excluded.event_id,
        source_event_id = NULL,
        last_editor    = excluded.last_editor,
        last_edit_at   = excluded.last_edit_at,
        word_count     = excluded.word_count,
        content_hash   = excluded.content_hash,
        start_ms       = excluded.start_ms,
        end_ms         = excluded.end_ms,
        medium         = excluded.medium,
        sequence_index = excluded.sequence_index,
        transcription  = excluded.transcription,
        camera_state   = excluded.camera_state,
        metadata       = excluded.metadata,
        tombstoned_at  = NULL,
        lane_id        = COALESCE(excluded.lane_id, cells.lane_id)`,
    )
    .bind(...binds)
}

/** Max rows per multi-row `source.cell.mirror` projection INSERT. Each row
 *  binds 24–26 parameters, so 500 rows (~13k binds) stays well below
 *  postgres.js's 65,534-bind limit while turning hundreds of single-row
 *  statements into one statement. */
const MIRROR_BULK_CELL_ROWS = 500

/**
 * Multi-row projection for `source.cell.mirror` events (mirrorSync fast path).
 *
 * Preserves byte-identical semantics to `buildEventProjectionStmts`'s
 * `source.cell.mirror` case:
 *   - Only touches `side = 'source'` rows (via `laneIdResolveSql('source')`);
 *     target rows and validations are never touched.
 *   - Preserves the monotonic guard
 *     `WHERE cells.upstream_seq IS NULL OR cells.upstream_seq < excluded.upstream_seq`.
 *   - Groups non-deleted, non-adopt rows by `(hiddenProvided, standsInFor)` so
 *     absent `hidden` leaves existing `hidden_at` untouched and `upstream_cell_id`
 *     is only written for adopted stand-ins (pre-0140 schema compatibility).
 *   - Delegates rare `deleted` and `adopt` rows to `buildEventProjectionStmts`
 *     with `deferFileCounters: true`.
 */
export function buildBulkSourceCellMirrorStmts(
  db: AquillaDb,
  events: readonly PersistedEvent[],
): AquillaStatement[] {
  if (events.length === 0) return []
  const stmts: AquillaStatement[] = []
  const buckets = new Map<string, { hiddenProvided: boolean; standsInFor: boolean; rows: PersistedEvent[] }>()

  for (const event of events) {
    if (event.kind !== 'source.cell.mirror') {
      buildEventProjectionStmts(db, event, stmts, { deferFileCounters: true })
      continue
    }
    const p = event.payload as EventPayloads['source.cell.mirror']
    if (!event.fileId || !event.cellId) {
      throw new Error(`source.cell.mirror event ${event.id} is missing fileId or cellId`)
    }
    if (p.deleted || p.adopt === true) {
      buildEventProjectionStmts(db, event, stmts, { deferFileCounters: true })
      continue
    }
    const hiddenProvided = typeof p.hidden === 'boolean'
    const standsInFor = p.upstream.cellId !== event.cellId
    const key = `${hiddenProvided ? 1 : 0}:${standsInFor ? 1 : 0}`
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { hiddenProvided, standsInFor, rows: [] }
      buckets.set(key, bucket)
    }
    bucket.rows.push(event)
  }

  for (const { hiddenProvided, standsInFor, rows } of buckets.values()) {
    // Postgres rejects ON CONFLICT DO UPDATE touching the same key twice in
    // one statement; last-wins matches sequential per-row upserts.
    const byCell = new Map<string, PersistedEvent>()
    for (const event of rows) {
      byCell.set(`${event.projectId}\0${event.fileId}\0${event.cellId}`, event)
    }
    const deduped = [...byCell.values()]
    const upstreamCellCol = standsInFor ? ', upstream_cell_id' : ''
    const upstreamCellVal = standsInFor ? ', ?' : ''
    const upstreamCellAssign = standsInFor ? 'upstream_cell_id  = excluded.upstream_cell_id,' : ''
    const hiddenAtAssign = hiddenProvided ? 'hidden_at         = excluded.hidden_at,' : ''
    const rowPlaceholder =
      `(?, ?, ?, 'source', ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, ?, ?, ` +
      `?, ?, ?, ?, ?, ?, ?::text::jsonb, ?, ?, NULL, ?${upstreamCellVal}, ${laneIdResolveSql('source')})`

    for (let i = 0; i < deduped.length; i += MIRROR_BULK_CELL_ROWS) {
      const chunk = deduped.slice(i, i + MIRROR_BULK_CELL_ROWS)
      const binds: unknown[] = []
      for (const event of chunk) {
        const p = event.payload as EventPayloads['source.cell.mirror']
        const value = p.value ?? ''
        const valueHtml = p.valueHtml ?? null
        const hiddenAt = hiddenProvided && p.hidden ? event.serverTs : null
        binds.push(
          event.projectId,
          event.fileId,
          event.cellId,
          value,
          valueHtml,
          p.type ?? null,
          p.canonicalRef ?? null,
          p.anchorCellId ?? null,
          event.id,
          event.author,
          event.serverTs,
          countWords(value),
          contentHash(value),
          p.startMs ?? null,
          p.endMs ?? null,
          p.medium ?? null,
          p.sequenceIndex ?? null,
          p.transcription ?? null,
          p.cameraState ?? null,
          p.metadata != null ? JSON.stringify(p.metadata) : null,
          p.upstream.eventId,
          p.upstream.seq,
          hiddenAt,
          ...(standsInFor ? [p.upstream.cellId] : []),
          ...laneIdResolveBinds('source', event.projectId, ''),
        )
      }
      const placeholders = Array(chunk.length).fill(rowPlaceholder).join(',\n')
      stmts.push(
        db
          .prepare(
            `INSERT INTO cells (
              project_id, file_id, cell_id, side, value, value_html, type,
              canonical_ref, anchor_cell_id, event_id, source_event_id,
              last_editor, last_edit_at, validated, word_count, content_hash,
              start_ms, end_ms, medium, sequence_index, transcription, camera_state, metadata,
              upstream_event_id, upstream_seq, tombstoned_at, hidden_at${upstreamCellCol}, lane_id
            ) VALUES ${placeholders}
            ON CONFLICT (project_id, file_id, cell_id, lane_id) DO UPDATE SET
              ${hiddenAtAssign}
              ${upstreamCellAssign}
              value             = excluded.value,
              value_html        = excluded.value_html,
              type              = COALESCE(excluded.type, cells.type),
              canonical_ref     = COALESCE(excluded.canonical_ref, cells.canonical_ref),
              anchor_cell_id    = COALESCE(excluded.anchor_cell_id, cells.anchor_cell_id),
              event_id          = excluded.event_id,
              last_editor       = excluded.last_editor,
              last_edit_at      = excluded.last_edit_at,
              word_count        = excluded.word_count,
              content_hash      = excluded.content_hash,
              start_ms          = COALESCE(excluded.start_ms, cells.start_ms),
              end_ms            = COALESCE(excluded.end_ms, cells.end_ms),
              medium            = COALESCE(excluded.medium, cells.medium),
              sequence_index    = COALESCE(excluded.sequence_index, cells.sequence_index),
              transcription     = COALESCE(excluded.transcription, cells.transcription),
              camera_state      = COALESCE(excluded.camera_state, cells.camera_state),
              metadata          = COALESCE(excluded.metadata, cells.metadata),
              upstream_event_id = excluded.upstream_event_id,
              upstream_seq      = excluded.upstream_seq,
              tombstoned_at     = NULL,
              lane_id           = COALESCE(excluded.lane_id, cells.lane_id)
            WHERE cells.upstream_seq IS NULL OR cells.upstream_seq < excluded.upstream_seq`,
          )
          .bind(...binds),
      )
    }
  }

  return stmts
}

/** Caller hint: which projection tables this event will touch. */
export type ProjectionTouches = 'cells' | 'cell_validators' | 'cell_waivers' | 'files' | 'cell_audio' | 'cell_audio_validators' | 'cell_attachments' | 'comments' | 'cell_backtranslations' | 'cell_glosses' | 'cell_links' | 'cell_word_morph' | 'concepts' | 'file_milestones'

/**
 * Apply one event to the projection (without the AD-2 sibling guard — the
 * caller is responsible for that). Adds D1PreparedStatements to `stmts`
 * so the caller can batch many events into one db.batch() call.
 *
 * The returned `touches` list lets the route layer compute the
 * `projection.dirty` broadcast payload.
 */
/**
 * AQU-927: payload keys that are projected into a Postgres **BIGINT** column
 * (`cells.start_ms/end_ms`, `cell_audio.duration_ms/trim_start_ms/trim_end_ms`)
 * or into a ms-valued metadata key compared against them.
 */
const INTEGER_MS_PAYLOAD_KEYS = [
  'durationMs',
  'startMs',
  'endMs',
  'trimStartMs',
  'trimEndMs',
  'subtitleStartMs',
  'subtitleEndMs',
  'targetStartMs',
  // AQU-2432 (review, Nov 9): an unrecorded line's room.
  'recordingsRoomMs',
] as const

/**
 * AQU-927: round fractional millisecond payload values before they are bound
 * into a BIGINT column.
 *
 * Postgres rejects a fractional bigint literal, and a `/events` flush is
 * applied as ONE batch — so a single stray float (e.g. a duration of `2403.5`
 * from an un-rounded client producer) failed *every* event in that flush, which
 * is how whole groups of cells silently lost their audio on refresh. Clients
 * now round at the source and again at the emit boundary; this is the server's
 * last line of defence, and it also covers clients already deployed with the
 * old code.
 *
 * Returns the event unchanged (same object identity) when nothing needed
 * rounding, which is the overwhelmingly common case. Non-finite values are left
 * alone so the existing `Number.isFinite` guards still reject them.
 */
export function coerceIntegerMsPayload(event: PersistedEvent): PersistedEvent {
  const payload = event.payload
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return event
  let fixed: Record<string, unknown> | null = null
  for (const key of INTEGER_MS_PAYLOAD_KEYS) {
    const value = (payload as Record<string, unknown>)[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || Number.isInteger(value)) continue
    fixed ??= { ...(payload as Record<string, unknown>) }
    fixed[key] = Math.round(value)
  }
  return fixed === null ? event : { ...event, payload: fixed }
}

/**
 * Stamp a missing rendering `laneId` with the project's target lane whose
 * `legacy_tag` is `''`. Same rule as `renderingLaneId` in
 * src/lib/terminology/rendering-lane.ts: a non-empty laneId is kept, and
 * when that lane row does not exist yet the rendering is stored unchanged.
 *
 * Two binds, in order: the renderings JSON text, then `project_id`.
 * `jsonb_agg` of an empty array is NULL, so the COALESCE keeps `[]`.
 */
const STAMP_RENDERINGS_SQL = `(SELECT COALESCE(jsonb_agg(
    CASE
      WHEN COALESCE(elem->>'laneId', '') <> '' THEN elem
      WHEN empty_lane.id IS NULL THEN elem
      ELSE jsonb_set(elem, '{laneId}', to_jsonb(empty_lane.id), true)
    END
    ORDER BY ord
  ), '[]'::jsonb)
  FROM jsonb_array_elements(?::text::jsonb) WITH ORDINALITY AS rendering_elem(elem, ord)
  LEFT JOIN LATERAL (
    SELECT id FROM lanes
    WHERE project_id = ? AND role = 'target' AND legacy_tag = ''
    LIMIT 1
  ) empty_lane ON TRUE)`

export function buildEventProjectionStmts(
  db: AquillaDb,
  rawEvent: PersistedEvent,
  stmts: AquillaStatement[],
  opts?: {
    deferFileCounters?: boolean
    /** Picture/reveal publication projects only events inserted at this sequence.
     * A duplicate request must not overwrite subsequent user edits. */
    importPublicationSeq?: number
    /**
     * AD-2 atomic arbitration (RACE-2): when set, every chain-advancing
     * `cells` write is gated on this event holding the chain_claims row for
     * `chainGate` (see chain-claims.ts). The live route passes the slot it
     * claimed; rebuild/import arbitrate winners themselves and leave this
     * unset (ungated writes, identical to the previous behavior).
     */
    chainGate?: ChainSlot
    /**
     * AQU-279: project-level threshold for cells.validated.
     * `cells.validated` flips to 1 when the cell has at least this many
     * current-head validators. Default 1 (N=1 projects: byte-identical behavior).
     */
    validationCount?: number
    /**
     * AQU-2492 (review, Nov 9), finding 12: this is a projection rebuild's
     * replay (rebuild.ts) — the event happened live already, over the rows as
     * they were then. What only its live write may keep (a cut's vote archive,
     * cut-vote-archive.ts) is not written again from today's rows.
     */
    rebuild?: boolean
    /**
     * AQU-2459 Phase B: when deleting a source cell belonging to a virtual
     * source file (`files.source_virtual = TRUE`), mark `tombstoned_at` on the
     * sparse Postgres overlay instead of hard-deleting the row — otherwise
     * reading the file would fall back to the immutable R2 manifest and
     * resurrect the deleted cell.
     */
    virtualSourceTombstone?: boolean
  },
): ProjectionTouches[] {
  // AQU-927: one un-rounded ms value would otherwise reject the whole batch.
  const event = coerceIntegerMsPayload(rawEvent)
  // Gate fragments for chain-advancing cells writes. `gateWhere` suffixes an
  // INSERT…SELECT row source; `gateAnd` extends an UPDATE/DELETE WHERE;
  // `gateConflictWhere` suffixes an UPSERT's ON CONFLICT DO UPDATE.
  //
  // AQU-1154 (invariant I1): besides holding the chain claim, the write is a
  // compare-and-swap on the cell's CURRENT head — an existing row is only
  // advanced when `cells.event_id` still equals this event's parentId. The
  // claim alone is first-child-of-parent, which let a stale branch climb back
  // onto the head (B1 loses to A1, then B2 chained on B1 found the (cell, B1)
  // slot free and overwrote A1). A row that does not exist yet has no head to
  // compare, so the INSERT path is claim-gated only (a cell's first target
  // commit legitimately chains on the SOURCE head). The route reads each
  // gated statement's row count back: 0 rows == lost the CAS == stale.
  const gate = opts?.chainGate
  const GATE_EXISTS =
    'EXISTS (SELECT 1 FROM chain_claims WHERE project_id = ? AND file_id = ? AND cell_id = ? AND parent_key = ? AND event_id = ?)'
  const HEAD_CAS = 'cells.event_id = ?'
  const gateWhere = gate ? ` WHERE ${GATE_EXISTS}` : ''
  const gateConflictWhere = gate ? ` WHERE ${HEAD_CAS}` : ''
  const gateAnd = gate ? ` AND ${GATE_EXISTS} AND ${HEAD_CAS}` : ''
  const gateBinds: unknown[] = gate
    ? [gate.projectId, gate.fileId, gate.cellId, gate.parentKey, event.id, event.parentId]
    : []

  // The same gate, for a statement that is NOT against `cells`.
  //
  // `HEAD_CAS` names a `cells` column, so it is only legal in a statement whose
  // own target is that table. AQU-1068's dependent cleanup (validators, takes,
  // pairings, comments, waivers, back-translations, morph rows) is not, and
  // pasting `gateAnd` onto it produced `missing FROM-clause entry for table
  // "cells"` — a hard Postgres error that failed the whole transaction, so a
  // parented `source.cell.delete` 500'd and the removal was lost. Every in-app
  // removal sends a parent, so this broke the feature outright; it survived
  // 1,700 green tests because every cascade test builds a parent-less event,
  // where `gate` is undefined and both fragments are empty strings.
  //
  // The head check is preserved as a SUBQUERY instead: same predicate, legal
  // anywhere. It has to be, or a delete that lost the CAS would still strip a
  // surviving cell of everything hanging off it. That is why these statements
  // are emitted BEFORE the `cells` DELETE — they run in batch order, so the row
  // whose head they are testing is still there when they ask.
  const HEAD_EXISTS =
    `EXISTS (SELECT 1 FROM cells WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = ? AND event_id = ?
       AND (side = 'source' OR ${targetLaneDualReadSql()}))`
  const dependentGateAnd = gate ? ` AND ${GATE_EXISTS} AND ${HEAD_EXISTS}` : ''
  /** Binds for `dependentGateAnd`. Source rows match on `side` alone. A target
   *  row matches the lane whose legacy_tag is the event's tag. */
  const dependentGateBindsFor = (side: string, lane: string): unknown[] =>
    gate
      ? [
          gate.projectId, gate.fileId, gate.cellId, gate.parentKey, event.id,
          gate.projectId, gate.fileId, gate.cellId, side, event.parentId,
          ...targetLaneDualReadBinds(gate.projectId, lane),
        ]
      : []

  switch (event.kind) {
    case 'source.cell.create':
    case 'target.cell.create': {
      const p = event.payload as EventPayloads['source.cell.create'] | EventPayloads['target.cell.create']
      if (!event.fileId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId`)
      }
      // payload.cellId is canonical for create events; fall back to envelope cellId
      const cellId = p.cellId ?? event.cellId
      if (!cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing cellId`)
      }
      const side: 'source' | 'target' =
        event.kind === 'source.cell.create' ? 'source' : 'target'
      const value = p.value ?? ''
      const valueHtml = p.valueHtml ?? null
      const type = p.type ?? null
      const canonicalRef =
        event.kind === 'source.cell.create'
          ? ((p as EventPayloads['source.cell.create']).canonicalRef ?? null)
          : null
      const anchorCellId = p.anchorCellId ?? null
      const hash = contentHash(value)
      const wordCount = countWords(value)
      const startMs = p.startMs ?? null
      const endMs = p.endMs ?? null
      // Timeline-segment-model (Scope A): segment metadata is set at create
      // time (by import or a media-segment add) and, like start_ms/end_ms, is
      // not overwritten by later target commits.
      const medium = p.medium ?? null
      const sequenceIndex = p.sequenceIndex ?? null
      const transcription = p.transcription ?? null
      const cameraState = p.cameraState ?? null
      // OBS parity: extensible per-cell metadata bucket. JSON-encode for the
      // JSONB column (the driver binds a text param; Postgres casts it into
      // JSONB). NULL when the create event carries no metadata.
      const metadata =
        'metadata' in p && p.metadata != null ? JSON.stringify(p.metadata) : null

      // Both create kinds are genesis events on the cell's chain — their
      // event_id IS the new row's chain head. source_event_id is null on
      // both sides at create time; target commits set it later.
      //
      // NOTE: buildBulkSourceCellCreateStmt (above) mirrors this insert for
      // the bulk-import path — change them together.

      // The lane is part of the row key via lane_id. '' for source creates and
      // default-lane target creates; a non-'' target lane creates that lane's
      // own row beside its siblings. The projection target_lang column is not filled.
      const lane = laneOfEvent(event.kind, p)
      stmts.push(
        db
          .prepare(
            `INSERT INTO cells (
              project_id, file_id, cell_id, side, value, value_html, type,
              canonical_ref, anchor_cell_id, event_id, source_event_id,
              last_editor, last_edit_at, validated, word_count, content_hash,
              start_ms, end_ms,
              medium, sequence_index, transcription, camera_state, metadata,
              lane_id
            ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ${laneIdResolveSql(side)}${gateWhere}
            ON CONFLICT(project_id, file_id, cell_id, lane_id) DO UPDATE SET
              side           = excluded.side,
              value          = excluded.value,
              value_html     = excluded.value_html,
              type           = excluded.type,
              canonical_ref  = excluded.canonical_ref,
              anchor_cell_id = excluded.anchor_cell_id,
              event_id       = excluded.event_id,
              source_event_id = NULL,
              last_editor    = excluded.last_editor,
              last_edit_at   = excluded.last_edit_at,
              word_count     = excluded.word_count,
              content_hash   = excluded.content_hash,
              start_ms       = excluded.start_ms,
              end_ms         = excluded.end_ms,
              medium         = excluded.medium,
              sequence_index = excluded.sequence_index,
              transcription  = excluded.transcription,
              camera_state   = excluded.camera_state,
              metadata       = excluded.metadata,
              tombstoned_at  = NULL,
              lane_id        = COALESCE(excluded.lane_id, cells.lane_id)${gateConflictWhere}`,
          )
          .bind(
            event.projectId,
            event.fileId,
            cellId,
            side,
            value,
            valueHtml,
            type,
            canonicalRef,
            anchorCellId,
            event.id,
            event.author,
            event.serverTs,
            wordCount,
            hash,
            startMs,
            endMs,
            medium,
            sequenceIndex,
            transcription,
            cameraState,
            metadata,
            ...laneIdResolveBinds(side, event.projectId, lane),
            ...gateBinds,
          ),
      )

      if (!opts?.deferFileCounters)
        stmts.push(fileCountersRecomputeStmt(db, event.projectId, event.fileId, event.serverTs))
      return ['cells', 'files']
    }

    case 'source.cell.metadata.patch': {
      const p = event.payload as EventPayloads['source.cell.metadata.patch']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      if (event.schemaVersion !== 2 || p.version !== 1) {
        throw new Error(
          `${event.kind} event ${event.id} requires event schemaVersion 2 and payload version 1`,
        )
      }
      if (!p.metadata || typeof p.metadata !== 'object' || Array.isArray(p.metadata)) {
        throw new Error(`${event.kind} event ${event.id} has invalid metadata`)
      }
      // The source row is written only for what the patch carries.
      //
      // A patch with no keys changes none, so the row's metadata is not
      // assigned at all: whatever shape it is stored in, it stays byte for
      // byte what it was. That is the "markup only" save of an IDML
      // translation (`emitIdmlTargetMarkup`), which sends `{}` beside the
      // target HTML. It used to run the merge anyway, and on a row a source
      // link mirrored — whose envelope is stored as a JSON string — `||`
      // answered with the array `["<envelope>", {}]`. Each line placed that
      // way lost its IDML locator, and the export it was placed for stopped
      // on "has no supported IDML v2 locator".
      //
      // A patch that does carry keys merges onto the stored value read as an
      // object (`cellMetadataMergeBaseSql`), for the same reason.
      if (Object.keys(p.metadata).length > 0) {
        stmts.push(
          db
            .prepare(
              `UPDATE cells SET
                 metadata = (${cellMetadataMergeBaseSql()} || ?::text::jsonb),
                 value_html = CASE WHEN ?::text IS NULL THEN value_html ELSE ?::text END
               WHERE project_id = ? AND file_id = ? AND cell_id = ?
                 AND side = 'source'`,
            )
            .bind(
              JSON.stringify(p.metadata),
              p.valueHtml ?? null,
              p.valueHtml ?? null,
              event.projectId,
              event.fileId,
              event.cellId,
            ),
        )
      } else if (p.valueHtml != null) {
        stmts.push(
          db
            .prepare(
              `UPDATE cells SET value_html = ?
               WHERE project_id = ? AND file_id = ? AND cell_id = ?
                 AND side = 'source'`,
            )
            .bind(p.valueHtml, event.projectId, event.fileId, event.cellId),
        )
      }
      if (p.targetHtml !== undefined) {
        stmts.push(
          db
            .prepare(
              `UPDATE cells SET value_html = ?
               WHERE project_id = ? AND file_id = ? AND cell_id = ?
                 AND side = 'target' AND ${targetLaneDualReadSql()}`,
            )
            .bind(
              p.targetHtml,
              event.projectId,
              event.fileId,
              event.cellId,
              ...targetLaneDualReadBinds(event.projectId, ''),
            ),
        )
      }
      if (p.targetMarkup !== undefined) {
        const { html, editEventId } = p.targetMarkup
        if (typeof html !== 'string' || typeof editEventId !== 'string' || !editEventId) {
          throw new Error(`${event.kind} event ${event.id} has invalid targetMarkup`)
        }
        // Pinned to the head it was built from. The write moves no head, so the
        // chain cannot arbitrate it: without the pin, markup worked out from an
        // older reading would put the old words' HTML under a newer edit.
        stmts.push(
          db
            .prepare(
              `UPDATE cells SET value_html = ?
               WHERE project_id = ? AND file_id = ? AND cell_id = ?
                 AND side = 'target' AND event_id = ? AND ${targetLaneDualReadSql()}`,
            )
            .bind(
              html,
              event.projectId,
              event.fileId,
              event.cellId,
              editEventId,
              ...targetLaneDualReadBinds(event.projectId, p.targetLang ?? ''),
            ),
        )
      }
      return ['cells']
    }

    case 'source.cell.reanchor': {
      const p = event.payload as EventPayloads['source.cell.reanchor']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      // Anchor-ONLY repair (AQU-931): re-point the source row's anchor without
      // advancing the chain head. `event_id` moves only when content changes —
      // the AD-9 staleness comparison (target pin vs source head) depends on
      // that — and validation, counters, and FTS are untouched. Non-chain-
      // mutating by design: rebuild replays it unconditionally in seq order
      // (a chain-mutating event with a null parent would lose first-child
      // arbitration to the genesis create and the repair would evaporate on
      // every rebuild).
      stmts.push(
        db
          .prepare(
            `UPDATE cells SET anchor_cell_id = ?
             WHERE project_id = ? AND file_id = ? AND cell_id = ?
               AND side = 'source'`,
          )
          .bind(p.anchorCellId ?? null, event.projectId, event.fileId, event.cellId),
      )
      return ['cells']
    }

    case 'source.cell.visibility.set': {
      const p = event.payload as EventPayloads['source.cell.visibility.set']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      if (typeof p.hidden !== 'boolean') {
        throw new Error(`${event.kind} event ${event.id} requires a boolean payload.hidden`)
      }
      // AQU-1422: park (or un-park) ONE cell. Like source.cell.reanchor this is
      // non-chain-mutating by design — it moves only `hidden_at` and never
      // advances `cells.event_id`, because hiding a cell changes nothing about
      // its text and must NOT make every lane's translation go stale (AD-9
      // compares the target's pin against the source head). It also replays
      // unconditionally on rebuild in seq order, so the last hide/show wins.
      //
      // Written to the SHARED SOURCE ROW ONLY. Hiding is per cell, not per lane:
      // every consumer resolves a cell's visibility from this one row. Writing
      // it per row would leave a target row created AFTER the hide — the
      // collaborator's in-flight translation the AC insists must survive — with
      // the flag unset, and that is exactly the row that must not reappear.
      stmts.push(
        db
          .prepare(
            `UPDATE cells SET hidden_at = ?
             WHERE project_id = ? AND file_id = ? AND cell_id = ?
               AND side = 'source'`,
          )
          .bind(
            p.hidden ? event.serverTs : null,
            event.projectId,
            event.fileId,
            event.cellId,
          ),
      )
      // A hidden cell stops being work (AQU-1424 builds on this), so the file's
      // counters have to recompute even though no text changed. Reported as a
      // `files` touch so the caller's coalesced recompute picks the file up.
      if (!opts?.deferFileCounters)
        stmts.push(fileCountersRecomputeStmt(db, event.projectId, event.fileId, event.serverTs))
      return ['cells', 'files']
    }

    case 'source.cell.commit':
    case 'target.cell.commit': {
      const p = event.payload as EventPayloads['source.cell.commit'] | EventPayloads['target.cell.commit']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      const value = p.value ?? ''
      const valueHtml = p.valueHtml ?? null
      const hash = contentHash(value)
      const wordCount = countWords(value)

      if (event.kind === 'target.cell.commit') {
        const tp = p as EventPayloads['target.cell.commit']
        const sourceEventId = tp.sourceEventId ?? null
        const sourceContentHash = tp.sourceContentHash ?? null
        // AQU-292: set ai_drafted=1 when the commit carries ai_suggestion, clear to 0
        // on any human commit (ai_suggestion absent). Human edit reclassifies the cell.
        const aiDrafted = tp.ai_suggestion ? 1 : 0
        // AQU-538: the lane this commit addresses ('' = default lane). Part of
        // the row key — each lane's first commit INSERTs that lane's row.
        const lane = laneOfEvent(event.kind, tp)

        // NOTE: start_ms/end_ms are intentionally NOT written here — they are set once at
        // *.cell.create time and never overwritten by target commits.
        //
        // UPSERT, not UPDATE: the client never emits `target.cell.create` —
        // the first translation of a cell arrives straight as a
        // `target.cell.commit`, and import only seeds source-side rows. A
        // plain UPDATE ... WHERE side='target' would match zero rows and the
        // translation would be silently lost (the event still 200-accepts but
        // never projects). So the first commit INSERTs the target row;
        // subsequent commits hit ON CONFLICT and UPDATE it. `side` is the
        // literal 'target'; type/canonical_ref/anchor have no source on a
        // target row created this way (null). `event_id` is the chain head;
        // `validated` resets to 0 because the chain head moved — a later
        // cell.validate against this new event_id flips it back on. Columns
        // mirror the create-path INSERT so the NOT NULL set is satisfied.
        stmts.push(
          db
            .prepare(
              `INSERT INTO cells (
                project_id, file_id, cell_id, side, value, value_html, type,
                canonical_ref, anchor_cell_id, event_id, source_event_id,
                source_content_hash,
                last_editor, last_edit_at, validated, word_count, content_hash,
                ai_drafted, ai_draft, pulled_text, lane_id
              ) SELECT ?, ?, ?, 'target', ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ${laneIdResolveSql('target')}${gateWhere}
              ON CONFLICT(project_id, file_id, cell_id, lane_id) DO UPDATE SET
                value               = excluded.value,
                value_html          = excluded.value_html,
                event_id            = excluded.event_id,
                source_event_id     = excluded.source_event_id,
                source_content_hash = excluded.source_content_hash,
                last_editor         = excluded.last_editor,
                last_edit_at        = excluded.last_edit_at,
                word_count          = excluded.word_count,
                content_hash        = excluded.content_hash,
                validated           = 0,
                endorsement_count   = 0,
                ai_drafted          = excluded.ai_drafted,
                ai_draft            = excluded.ai_draft,
                ${PULLED_TEXT_ON_CONFLICT_SQL},
                lane_id             = COALESCE(excluded.lane_id, cells.lane_id)${gateConflictWhere}`,
            )
            .bind(
              event.projectId,
              event.fileId,
              event.cellId,
              value,
              valueHtml,
              event.id,
              sourceEventId,
              sourceContentHash,
              event.author,
              event.serverTs,
              wordCount,
              hash,
              aiDrafted,
              aiDrafted ? JSON.stringify(tp.ai_draft ?? null) : null,
              pulledTextOf(tp, value),
              ...laneIdResolveBinds('target', event.projectId, lane),
              ...gateBinds,
            ),
        )

        // AQU-826: the winning human target commit is the durable review
        // boundary for Autopilot drafts. Accepted cards intentionally do not
        // call the review route: an IDB enqueue is not proof that this event
        // won projection. Resolve every still-live proposal for this exact
        // project/file/cell/lane in the same transaction as the cell write.
        //
        // `cells.event_id = event.id` is deliberately the final authority:
        // an AD-2 sibling that lost `chainGate` did not advance the cell, so it
        // must not resolve a proposal either. `draft.created_at <= serverTs`
        // is the rebuild causality boundary: replaying a historical commit may
        // rebuild the cell head, but it can never review a proposal staged
        // later. Drafts carry their own lane (copied from the owning run at
        // insert) so a French commit cannot apply a Spanish proposal — matched
        // on `lane_id`, not on the tag (AQU-1610): two lanes agree on the tag
        // whenever one has no `legacy_tag` or was retagged since, and then one
        // lane's commit resolved the other lane's proposal.
        // Text equality is exact; normalizing whitespace here would claim a
        // proposal was applied when the committed artifact differs byte-for-
        // byte. The partial live-draft index permits at most one reconciled row
        // for this cell+lane, so its activity fact reuses the winning commit's
        // UUIDv7: stable on replay, with no invented ID shape. A malformed
        // legacy envelope skips only the evidence INSERT via the UUIDv7
        // predicate; it must never roll back the cell/draft projection.
        stmts.push(
          db
            .prepare(
              `WITH reconciled AS (
                 UPDATE contextual_drafts AS draft
                    SET status = CASE WHEN draft.text = ? THEN 'applied' ELSE 'superseded' END,
                        reviewed_at = to_timestamp(?::double precision / 1000.0),
                        reviewed_by = ?
                  WHERE draft.project_id = ?
                    AND draft.file_id = ?
                    AND draft.cell_id = ?
                    AND draft.created_at <= to_timestamp(?::double precision / 1000.0)
                    AND draft.status = 'proposed'
                    AND ${targetLaneDualReadSql('draft')}
                    AND EXISTS (
                      SELECT 1
                        FROM cells AS projected
                       WHERE projected.project_id = ?
                         AND projected.file_id = ?
                         AND projected.cell_id = ?
                         AND projected.side = 'target'
                         AND ${targetLaneDualReadSql('projected')}
                         AND projected.event_id = ?
                    )
                 RETURNING draft.id, draft.run_id, draft.project_id,
                           draft.file_id, draft.cell_id, draft.status
               )
               INSERT INTO contextual_run_events
                 (id, run_id, project_id, file_id, kind, span_id, span_label,
                  status, phase, summary, details, created_at)
               SELECT ?, run_id, project_id, file_id, 'draft_reviewed', NULL, NULL,
                      status,
                      NULL,
                      CASE WHEN status = 'applied' THEN 'Draft applied' ELSE 'Draft superseded' END,
                      jsonb_build_object(
                        'draftId', left(id, 256),
                        'cellId', left(cell_id, 256),
                        'outcome', status
                      ),
                      to_timestamp(?::double precision / 1000.0)
                 FROM reconciled
                WHERE octet_length(run_id) <= 512
                  AND octet_length(project_id) <= 512
                  AND octet_length(file_id) <= 512
                  AND ? ~ '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-7[0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}$'
               ON CONFLICT (id) DO NOTHING`,
            )
            .bind(
              value,
              event.serverTs,
              event.author,
              event.projectId,
              event.fileId,
              event.cellId,
              event.serverTs,
              ...targetLaneDualReadBinds(event.projectId, lane),
              event.projectId,
              event.fileId,
              event.cellId,
              ...targetLaneDualReadBinds(event.projectId, lane),
              event.id,
              event.id,
              event.serverTs,
              event.id,
            ),
        )
      } else {
        // source.cell.commit — same as target but no source_event_id pin
        // (it's null on source-side rows by definition). Source-side
        // validations aren't a v1 concept, so `validated` is left alone
        // here — for source-side rows it stays at its initial 0 forever.
        // A TRANSCRIPT-ONLY COMMIT MUST NOT BLANK THE FILENAME. The editor
        // resends `value` unchanged on a media correction, so normally this
        // writes the filename back over itself — but a payload carrying only
        // `transcription` (an older client, or any other caller) would
        // otherwise land `value = ''` through the `?? ''` above and destroy
        // the import record the correction was written to protect. The chain
        // head still advances either way, which is what flags downstream
        // targets stale (AD-9): the text translators work from has changed.
        const spCommit = p as EventPayloads['source.cell.commit']
        const transcriptOnly = p.value === undefined && typeof spCommit.transcription === 'string'
        stmts.push(
          db
            .prepare(
              transcriptOnly
                ? `UPDATE cells SET
                    event_id      = ?,
                    last_editor   = ?,
                    last_edit_at  = ?
                  WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'${gateAnd}`
                : `UPDATE cells SET
                    value         = ?,
                    value_html    = ?,
                    event_id      = ?,
                    last_editor   = ?,
                    last_edit_at  = ?,
                    word_count    = ?,
                    content_hash  = ?
                  WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'${gateAnd}`,
            )
            .bind(
              ...(transcriptOnly
                ? [event.id, event.author, event.serverTs]
                : [value, valueHtml, event.id, event.author, event.serverTs, wordCount, hash]),
              event.projectId,
              event.fileId,
              event.cellId,
              ...gateBinds,
            ),
        )

        // AQU-847: a source edit on an imported MEDIA section corrects its
        // TRANSCRIPT, not its `value` — `value` holds the import filename and
        // stays put as provenance. Conditional (only when supplied) so every
        // ordinary text-cell source commit projects exactly as before, and
        // scoped to side='source' like the `cell.audio.attach` transcript
        // write it mirrors. Without this the correction was accepted, chained,
        // and then silently discarded.
        const sp = p as EventPayloads['source.cell.commit']
        if (typeof sp.transcription === 'string') {
          stmts.push(
            db
              .prepare(
                `UPDATE cells SET transcription = ?
                  WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
              )
              .bind(sp.transcription, event.projectId, event.fileId, event.cellId),
          )
          // 0186: a hand edit of the transcript makes it the editor's, so the
          // segment's AI-cleanup mark goes (the attach path clears it the same
          // way when new timings arrive without one).
          stmts.push(
            db
              .prepare(
                `UPDATE cell_audio SET transcript_ai = NULL
                  WHERE project_id = ? AND file_id = ? AND cell_id = ? AND role = 'source'
                    AND transcript_ai IS NOT NULL`,
              )
              .bind(event.projectId, event.fileId, event.cellId),
          )
          // AQU-2733: and the transcript's words are now a person's, so
          // Transcribe again asks before replacing them.
          stmts.push(
            db
              .prepare(
                `UPDATE cell_audio SET transcript_by_person = true
                  WHERE project_id = ? AND file_id = ? AND cell_id = ? AND role = 'source'`,
              )
              .bind(event.projectId, event.fileId, event.cellId),
          )
          if (!opts?.deferFileCounters)
            stmts.push(fileCountersRecomputeStmt(db, event.projectId, event.fileId, event.serverTs))
          return ['cells', 'files', 'cell_audio']
        }
      }

      // AQU-2997: an import's commit that carries the flag is validated by the
      // importer in this same transaction. Last, so it reads the head the
      // statements above just wrote; a commit that lost its slot matches no row.
      const importValidated = event.kind === 'target.cell.commit' && isValidatedOnImport(p)
      if (importValidated) {
        stmts.push(...buildImportValidationStmts(db, [event as PersistedEvent<'target.cell.commit'>]))
      }

      if (!opts?.deferFileCounters)
        stmts.push(fileCountersRecomputeStmt(db, event.projectId, event.fileId, event.serverTs))
      return importValidated ? ['cells', 'files', 'cell_validators'] : ['cells', 'files']
    }

    case 'source.cell.delete':
    case 'target.cell.delete': {
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      // Cell row leaves the projection; events stay queryable.
      // Only the side this event targets — the opposite side stays put.
      // AQU-538: and only the LANE this event targets — a target delete on
      // lane 'fr' leaves the default lane and every sibling lane intact.
      // Source deletes bind lane '' (source rows always live on '').
      const side = event.kind === 'target.cell.delete' ? 'target' : 'source'
      const lane = laneOfEvent(event.kind, event.payload)
      const dependentGateBinds = dependentGateBindsFor(side, lane)

      // AQU-1068: TAKE THE CELL'S DEPENDENTS WITH IT.
      //
      // Nothing in the schema references `cells`, so nothing cascades — and
      // until this feature only an EMPTY line a person had added by hand could
      // be removed, which is precisely why that restriction existed. Removing
      // an imported cell is the new capability, and an imported cell is exactly
      // the one likely to carry validations, takes, pairings and comments.
      // Left behind, every one of them points at a row that no longer exists.
      //
      // THIS BELONGS IN THE PROJECTION, not in the route. Projection tables are
      // rebuilt by replaying the event log (rebuild.ts), and a rebuild wipes
      // only `cells`, `cell_validators` and `file_section_progress` — so
      // cleanup done anywhere else would simply never be re-applied, and the
      // orphans would come back the first time somebody rebuilt. Replaying
      // these is safe: deleting what is already gone is a no-op.
      //
      // Gated exactly as the `cells` DELETE below is — a delete that LOST its
      // chain slot must not strip the surviving cell of its dependents — but
      // through `dependentGateAnd`, which expresses the head check as a
      // subquery because these statements do not target `cells` (see the
      // fragment's own note). They are emitted BEFORE that DELETE so the row
      // they are testing still exists when they run.
      const dependentBinds = [event.projectId, event.fileId, event.cellId]
      if (event.kind === 'source.cell.delete') {
        // AQU-1767 phase 2: FIRST, copy what the cascade below is about to take,
        // so `source.cell.restore` can put it back (removed-cell-archive.ts).
        // Same gate as the cascade: a delete that lost its slot archives nothing.
        stmts.push(
          buildRemovedCellArchiveStmt(
            db,
            {
              id: event.id,
              projectId: event.projectId,
              fileId: event.fileId,
              cellId: event.cellId,
              author: event.author,
              serverTs: event.serverTs,
            },
            dependentGateAnd,
            dependentGateBinds,
          ),
        )
        // THE TRANSLATIONS GO WITH THE SOURCE, in every lane.
        //
        // The client used to batch one `target.cell.delete` per lane beside
        // this event, and that was wrong twice over.
        //
        // Correctness: those deletes are parent-less tombstones, so they apply
        // unconditionally — while THIS event still has to win its chain slot.
        // A source delete that went stale therefore left the cell in place and
        // took its translations anyway.
        //
        // Permissions: `target.cell.delete` floors at CONTRIBUTOR and is not
        // governed by `cellEditingFloor`, so once the tier list grew Commenter
        // and Reviewer rungs (AQU-1068 review), a person the project had
        // explicitly admitted could add a cell and then not remove one —
        // `enqueueEvents` threw before writing anything, so the row left the
        // screen with no request sent and no rollback. Making the removal a
        // source-side act throughout puts the whole cascade under the one
        // gate that is supposed to govern it.
        //
        // Bound by cell only: every lane's row goes, which is what deleting
        // the cell means. A single lane is still removed on its own by its own
        // `target.cell.delete`, and that path is untouched.
        stmts.push(
          db
            .prepare(
              `DELETE FROM cells
               WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'target'${dependentGateAnd}`,
            )
            .bind(...dependentBinds, ...dependentGateBinds),
        )
        // The whole cell is going, so every lane's validators go with it —
        // they are keyed on the cell and would outlive the rows above.
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_validators
               WHERE project_id = ? AND file_id = ? AND cell_id = ?${dependentGateAnd}`,
            )
            .bind(...dependentBinds, ...dependentGateBinds),
        )
        // Takes: SOFT-deleted, the same shape `cell.audio.remove` uses (a
        // `deleted` flag, not a DELETE). The R2 bytes outlive the row either
        // way — an orphan sweep is separate work — and keeping the row keeps
        // the object key discoverable for it.
        // `deleted_ts` is when (slice 0): the sweep keeps a removed take's
        // audio for REMOVED_AUDIO_KEEP_MS after it. A take removed before
        // keeps its own, earlier time.
        stmts.push(
          db
            .prepare(
              `UPDATE cell_audio SET deleted = 1, selected = 0, deleted_ts = CASE WHEN deleted = 1 THEN deleted_ts ELSE ? END
               WHERE project_id = ? AND file_id = ? AND cell_id = ?${dependentGateAnd}`,
            )
            .bind(event.serverTs, ...dependentBinds, ...dependentGateBinds),
        )
        // Pairings: TOMBSTONED (`linked = 0`), not deleted, because that is
        // what unlinking means here — the schema comment on cell_links spells
        // out why a hard delete would let a replayed import-time linker
        // resurrect an edge. The cell can sit at either end of the pair.
        stmts.push(
          db
            .prepare(
              `UPDATE cell_links SET linked = 0
               WHERE project_id = ?
                 AND ((from_file_id = ? AND from_cell_id = ?)
                   OR (to_file_id = ? AND to_cell_id = ?))${dependentGateAnd}`,
            )
            .bind(
              event.projectId,
              event.fileId,
              event.cellId,
              event.fileId,
              event.cellId,
              ...dependentGateBinds,
            ),
        )
        // Comments: soft-deleted exactly as `comment.delete` does it, so a
        // thread on a removed cell reads as deleted rather than as a thread
        // pointing nowhere. Replies carry the same cell scope as their root.
        stmts.push(
          db
            .prepare(
              `UPDATE comments SET body = '', deleted_at = ?, updated_at = ?
               WHERE project_id = ? AND file_id = ? AND cell_id = ?
                 AND scope_kind = 'cell' AND deleted_at IS NULL${dependentGateAnd}`,
            )
            .bind(event.serverTs, event.serverTs, ...dependentBinds, ...dependentGateBinds),
        )
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_waivers
               WHERE project_id = ? AND file_id = ? AND cell_id = ?${dependentGateAnd}`,
            )
            .bind(...dependentBinds, ...dependentGateBinds),
        )
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_backtranslations
               WHERE project_id = ? AND file_id = ? AND cell_id = ?${dependentGateAnd}`,
            )
            .bind(...dependentBinds, ...dependentGateBinds),
        )
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_glosses
               WHERE project_id = ? AND file_id = ? AND cell_id = ?${dependentGateAnd}`,
            )
            .bind(...dependentBinds, ...dependentGateBinds),
        )
        // Morph analysis is written by the /import-morph route, never by an
        // event — so this DELETE is its only cleanup path anywhere. Harmless
        // on replay for the same reason as the rest.
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_word_morph
               WHERE project_id = ? AND file_id = ? AND cell_id = ?${dependentGateAnd}`,
            )
            .bind(...dependentBinds, ...dependentGateBinds),
        )
      } else {
        // A target delete removes ONE lane. Only that lane's validators and
        // back-translations go; the cell and every sibling lane stay.
        // NULL lane_id is the pre-backfill default lane, so those rows go
        // only when this delete addresses legacy_tag ''.
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_validators
               WHERE project_id = ? AND file_id = ? AND cell_id = ?
                 AND ${targetLaneDualReadSql()}${dependentGateAnd}`,
            )
            .bind(
              ...dependentBinds,
              ...targetLaneDualReadBinds(event.projectId, lane),
              ...dependentGateBinds,
            ),
        )
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_backtranslations
               WHERE project_id = ? AND file_id = ? AND cell_id = ?
                 AND ${backtranslationLaneMatchSql()}${dependentGateAnd}`,
            )
            .bind(
              ...dependentBinds,
              ...backtranslationLaneMatchBinds(event.projectId, lane),
              ...dependentGateBinds,
            ),
        )
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_glosses
               WHERE project_id = ? AND file_id = ? AND cell_id = ?
                 AND ${backtranslationLaneMatchSql()}${dependentGateAnd}`,
            )
            .bind(
              ...dependentBinds,
              ...backtranslationLaneMatchBinds(event.projectId, lane),
              ...dependentGateBinds,
            ),
        )
      }

      // LAST, deliberately: every statement above tests this row's head with
      // `HEAD_EXISTS`, and they run in batch order.
      if (opts?.virtualSourceTombstone && side === 'source') {
        stmts.push(
          db
            .prepare(
              `UPDATE cells
                  SET tombstoned_at = ?,
                      event_id = ?,
                      last_editor = ?,
                      last_edit_at = ?
                WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'${gateAnd}`,
            )
            .bind(
              event.serverTs,
              event.id,
              event.author,
              event.serverTs,
              event.projectId,
              event.fileId,
              event.cellId,
              ...gateBinds,
            ),
        )
      } else {
        stmts.push(
          db
            .prepare(
              `DELETE FROM cells
               WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = ?
                 AND (side = 'source' OR ${targetLaneDualReadSql()})${gateAnd}`,
            )
            .bind(
              event.projectId,
              event.fileId,
              event.cellId,
              side,
              ...targetLaneDualReadBinds(event.projectId, lane),
              ...gateBinds,
            ),
        )
      }

      if (!opts?.deferFileCounters)
        stmts.push(fileCountersRecomputeStmt(db, event.projectId, event.fileId, event.serverTs))
      return event.kind === 'source.cell.delete'
        ? [
            'cells',
            'files',
            'cell_validators',
            'cell_audio',
            'cell_links',
            'comments',
            'cell_waivers',
            'cell_backtranslations',
            'cell_glosses',
            'cell_word_morph',
          ]
        : ['cells', 'files', 'cell_validators', 'cell_backtranslations', 'cell_glosses']
    }

    case 'source.cell.restore': {
      const p = event.payload as EventPayloads['source.cell.restore']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      // AQU-1767 phase 2: undo a removal from its archive. Non-chain-mutating:
      // the row is gone, so there is no head to extend; the restored source row
      // keeps the head it had, and the removal's claim is released so the next
      // edit chained on that head can take its slot (removed-cell-archive.ts).
      stmts.push(
        ...buildRemovedCellRestoreStmts(
          db,
          {
            id: event.id,
            projectId: event.projectId,
            fileId: event.fileId,
            cellId: event.cellId,
            serverTs: event.serverTs,
          },
          typeof p?.deleteEventId === 'string' && p.deleteEventId !== '' ? p.deleteEventId : null,
        ),
      )
      if (!opts?.deferFileCounters)
        stmts.push(fileCountersRecomputeStmt(db, event.projectId, event.fileId, event.serverTs))
      return [
        'cells',
        'files',
        'cell_validators',
        'cell_audio',
        'cell_links',
        'comments',
        'cell_waivers',
        'cell_backtranslations',
        'cell_glosses',
        'cell_word_morph',
      ]
    }

    case 'source.cell.reorder':
    case 'target.cell.reorder': {
      const p = event.payload as EventPayloads['source.cell.reorder'] | EventPayloads['target.cell.reorder']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      const side = event.kind === 'target.cell.reorder' ? 'target' : 'source'
      // AQU-538: reorder advances one lane's chain head; source reorders bind
      // lane '' (source rows always live on '').
      const lane = laneOfEvent(event.kind, p)
      stmts.push(
        db
          .prepare(
            `UPDATE cells SET
              anchor_cell_id = ?,
              event_id       = ?,
              last_editor    = ?,
              last_edit_at   = ?
            WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = ?
              AND (side = 'source' OR ${targetLaneDualReadSql()})${gateAnd}`,
          )
          .bind(
            p.anchorCellId ?? null,
            event.id,
            event.author,
            event.serverTs,
            event.projectId,
            event.fileId,
            event.cellId,
            side,
            ...targetLaneDualReadBinds(event.projectId, lane),
            ...gateBinds,
          ),
      )
      if (!opts?.deferFileCounters)
        stmts.push(fileCountersRecomputeStmt(db, event.projectId, event.fileId, event.serverTs))
      return ['cells', 'files']
    }

    case 'cell.validate':
    case 'cell.unvalidate': {
      const p = event.payload as EventPayloads['cell.validate']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }

      // AQU-538 / AQU-1420: the lane this validation addresses. Absent/'' is the
      // default lane's legacy tag. A user's standing validation is per lane —
      // the cell_validators primary key is lane_id — so validating a cell in
      // lane A leaves lane B's validators (and validated flag) untouched.
      const lane =
        typeof (p as { targetLang?: unknown }).targetLang === 'string'
          ? (p as { targetLang?: string }).targetLang!
          : ''

      // DELETE-on-unvalidate (spec §"Validator record"): a row exists iff
      // the validator currently endorses the cell. `cell.validate` upserts
      // one row per (cell, lane, validator) carrying the validated commit's
      // `event_id`; `cell.unvalidate` deletes it. The decided_ts guard keeps
      // out-of-order replays from clobbering a newer decision.
      if (event.kind === 'cell.validate') {
        stmts.push(
          db
            .prepare(
              `INSERT INTO cell_validators (
                project_id, file_id, cell_id, lane_id, event_id, username, decided_ts
              ) VALUES (?, ?, ?, ${laneIdResolveSql('target')}, ?, ?, ?)
              ON CONFLICT(project_id, file_id, cell_id, lane_id, username)
              DO UPDATE SET
                event_id   = excluded.event_id,
                decided_ts = excluded.decided_ts,
                lane_id    = COALESCE(excluded.lane_id, cell_validators.lane_id)
              WHERE excluded.decided_ts > cell_validators.decided_ts`,
            )
            .bind(
              event.projectId,
              event.fileId,
              event.cellId,
              ...laneIdResolveBinds('target', event.projectId, lane),
              p.editEventId,
              event.author,
              event.serverTs,
            ),
        )
      } else {
        // cell.unvalidate: delete the validator row.
        //
        // Self path: caller removes their own validation — reviewer(300)+ is
        //   sufficient (already gated by REQUIRED_ROLE in role-policy.ts).
        // Foreign path: payload.targetUsername is set to a different user —
        //   caller MUST be maintainer(600)+.  The route layer rejects the
        //   event before it reaches here if the role is insufficient, so by
        //   the time we land in the projection we can trust the role check
        //   has passed and just use targetUsername as the deletion key.
        const up = event.payload as EventPayloads['cell.unvalidate']
        const targetUsername =
          up.targetUsername && up.targetUsername !== event.author
            ? up.targetUsername
            : event.author
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_validators
                WHERE project_id = ? AND file_id = ? AND cell_id = ?
                  AND ${targetLaneDualReadSql()} AND username = ?`,
            )
            .bind(
              event.projectId,
              event.fileId,
              event.cellId,
              ...targetLaneDualReadBinds(event.projectId, lane),
              targetUsername,
            ),
        )
      }

      // AQU-292: validation supersedes AI-drafted status. Once a reviewer
      // validates a cell, it moves to "Validated" — the "AI-drafted awaiting
      // review" label no longer applies regardless of the commit provenance.
      // Clear ai_drafted = 0 on cell.validate so the file counter reflects
      // that the cell is no longer in the "awaiting review" bucket.
      if (event.kind === 'cell.validate') {
        stmts.push(
          db
            .prepare(
              `UPDATE cells SET ai_drafted = 0, ai_draft = NULL
               WHERE project_id = ? AND file_id = ? AND cell_id = ?
                 AND side = 'target' AND ${targetLaneDualReadSql()}`,
            )
            .bind(
              event.projectId,
              event.fileId,
              event.cellId,
              ...targetLaneDualReadBinds(event.projectId, lane),
            ),
        )
      }

      // Recompute the denormalized `cells.validated` flag against the
      // CURRENT chain head (`cells.event_id`). A cell is "validated" when
      // the number of current-head validators meets the project threshold.
      //
      // AQU-279: threshold is `opts.validationCount` (default 1). N=1
      // projects are byte-identical to the old COUNT(*) > 0 behavior.
      // The threshold is bound as a parameter so no SQL string interpolation.
      const validationThreshold = Math.max(1, opts?.validationCount ?? 1)
      stmts.push(
        db
          .prepare(
            `UPDATE cells
            SET validated = (
              SELECT CASE WHEN COUNT(*) >= ? THEN 1 ELSE 0 END
              FROM cell_validators
              WHERE project_id  = ?
                AND file_id     = ?
                AND cell_id     = ?
                AND ${targetLaneDualReadSql()}
                AND event_id    = cells.event_id
            )
            WHERE project_id = ? AND file_id = ? AND cell_id = ?
              AND side = 'target' AND ${targetLaneDualReadSql()}`,
          )
          .bind(
            validationThreshold,
            event.projectId,
            event.fileId,
            event.cellId,
            ...targetLaneDualReadBinds(event.projectId, lane),
            event.projectId,
            event.fileId,
            event.cellId,
            ...targetLaneDualReadBinds(event.projectId, lane),
          ),
      )

      if (event.kind === 'cell.validate') {
        // A sidebar re-import flags the lane until it is validated again.
        // The vote above has to have reached the project's count first;
        // a partial endorsement leaves the outline in place.
        const laneTag = lane
        stmts.push(
          db.prepare(
            `UPDATE cells AS source
                SET metadata = CASE
                  WHEN next_lanes.lanes = '[]'::jsonb
                    THEN source.metadata #- '{aquillaImport,reviewLanes}'
                  ELSE jsonb_set(source.metadata, '{aquillaImport,reviewLanes}', next_lanes.lanes, true)
                END
               FROM (
                 SELECT COALESCE((
                   SELECT jsonb_agg(to_jsonb(flagged))
                     FROM jsonb_array_elements_text(
                       COALESCE(src.metadata #> '{aquillaImport,reviewLanes}', '[]'::jsonb)
                     ) AS flagged
                    WHERE flagged IS DISTINCT FROM (
                      SELECT id FROM lanes
                       WHERE project_id = ? AND role = 'target' AND legacy_tag = ?
                       LIMIT 1
                    )
                 ), '[]'::jsonb) AS lanes
                   FROM cells src
                  WHERE src.project_id = ? AND src.file_id = ? AND src.cell_id = ?
                    AND src.side = 'source'
               ) AS next_lanes
              WHERE source.project_id = ? AND source.file_id = ? AND source.cell_id = ?
                AND source.side = 'source'
                AND source.metadata #> '{aquillaImport,reviewLanes}' IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM cells t
                   WHERE t.project_id = source.project_id AND t.file_id = source.file_id
                     AND t.cell_id = source.cell_id AND t.side = 'target' AND t.validated = 1
                     AND t.lane_id = (
                       SELECT id FROM lanes
                        WHERE project_id = ? AND role = 'target' AND legacy_tag = ?
                        LIMIT 1
                     )
                )`,
          ).bind(
            event.projectId, laneTag,
            event.projectId, event.fileId, event.cellId,
            event.projectId, event.fileId, event.cellId,
            event.projectId, laneTag,
          ),
        )
      }

      // AD-14 pass 1: endorsement_count = number of validators on the CURRENT
      // chain head. Idempotent under replay (derives from the validators
      // table, not an increment). Resets to 0 on cell.commit because that
      // moves the chain head.
      //
      // TODO(AD-13/14): propagate endorsement to the validated cell's
      // branching-search neighborhood. Today only the directly-validated
      // cell gains health; nearby cells stay at 0 even though the spec says
      // they should pick up partial endorsement. That's the loop that also
      // makes retrieval examples appear for neighbors once a few cells in
      // the region are validated.
      //
      // TODO(realtime): once the neighborhood loop lands it'll dirty many
      // cells per validate. Move from "broadcast event.applied + client
      // re-fetches the changed cell" to "broadcast the row payload itself
      // on the WS frame" (Supabase-realtime style) so the client patches
      // in place with zero round-trip and N-cell-per-event isn't N HTTP
      // requests. The pieces exist — `projection.dirty` is already a
      // defined variant in events/realtime.ts; the coalescer in
      // events/coalescer.ts is the right hook for batching the row reads.
      // This is an app-shaped change (protocol bump on the WS frame,
      // post-commit row read on every projected event, coalescer wiring)
      // so it's deferred behind the immediate single-cell refetch path
      // in src/hooks/useCells.ts → revalidateCell().
      stmts.push(
        db
          .prepare(
            `UPDATE cells
            SET endorsement_count = (
              SELECT COUNT(*)
              FROM cell_validators
              WHERE project_id  = ?
                AND file_id     = ?
                AND cell_id     = ?
                AND ${targetLaneDualReadSql()}
                AND event_id    = cells.event_id
            )
            WHERE project_id = ? AND file_id = ? AND cell_id = ?
              AND side = 'target' AND ${targetLaneDualReadSql()}`,
          )
          .bind(
            event.projectId,
            event.fileId,
            event.cellId,
            ...targetLaneDualReadBinds(event.projectId, lane),
            event.projectId,
            event.fileId,
            event.cellId,
            ...targetLaneDualReadBinds(event.projectId, lane),
          ),
      )
      if (!opts?.deferFileCounters)
        stmts.push(fileCountersRecomputeStmt(db, event.projectId, event.fileId, event.serverTs))
      return ['cell_validators', 'cells', 'files']
    }

    case 'cell.waive':
    case 'cell.unwaive': {
      const p = event.payload as EventPayloads['cell.waive']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }

      // DELETE-on-unwaive (mirrors cell_validators): a row exists iff that
      // finding is currently waived on this cell. `cell.waive` upserts one row
      // per (cell, rule, matchHash); `cell.unwaive` deletes it. The waived_ts
      // guard keeps an out-of-order replay from clobbering a newer decision.
      // Waivers do not touch cells.event_id or the file counters — they only
      // suppress a QA blot in the client, so no `cells` / `files` recompute.
      //
      // AQU-1740: an absent `matchHash` stores as `''` — "no finding named",
      // i.e. the rule is waived across the whole cell. That is both the
      // pre-AQU-1740 meaning of every stored row and what an un-updated client
      // still emits, so old events replay to the same state they always did.
      const matchHash = p.matchHash ?? ''
      if (event.kind === 'cell.waive') {
        stmts.push(
          db
            .prepare(
              `INSERT INTO cell_waivers (
                project_id, file_id, cell_id, rule_id, match_hash, reason, waived_by, waived_ts
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(project_id, file_id, cell_id, rule_id, match_hash)
              DO UPDATE SET
                reason     = excluded.reason,
                waived_by  = excluded.waived_by,
                waived_ts  = excluded.waived_ts
              WHERE excluded.waived_ts > cell_waivers.waived_ts`,
            )
            .bind(
              event.projectId,
              event.fileId,
              event.cellId,
              p.ruleId,
              matchHash,
              p.reason ?? null,
              event.author,
              event.serverTs,
            ),
        )
      } else {
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_waivers
                WHERE project_id = ? AND file_id = ? AND cell_id = ? AND rule_id = ? AND match_hash = ?`,
            )
            .bind(event.projectId, event.fileId, event.cellId, p.ruleId, matchHash),
        )
      }

      return ['cell_waivers']
    }

case 'cell.audio.attach': {
      const p = event.payload as EventPayloads['cell.audio.attach']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      // AQU-1591: the lane this take belongs to. A `role = 'source'` attach is
      // the shared programme audio an import declares — it has no lane of its
      // own and occupies the slot in every lane; anything else is a dub in the
      // lane the event names (`targetLang`, carried since AQU-1462).
      const audioRole = p.role === 'source' ? 'source' : 'dub'
      const audioLane = laneOfAudioEvent(event.payload)
      const restoreProjection = p.restoreProjectionOf !== undefined
      if ((p.historyOnly || restoreProjection) && (p.pieceOf || p.transcription != null
        || p.asr != null || p.transcriptAi != null || p.voiceId != null || p.referenceAudioId != null
        || p.label != null || p.trimStartMs != null || p.trimEndMs != null || p.timings != null)) {
        throw new Error('Historical audio recovery only supports original legacy recordings')
      }
      if (restoreProjection && (typeof p.restoreProjectionOf !== 'string' || !p.restoreProjectionOf
        || p.restoreProjectionOf === event.id || p.historyOnly || audioRole !== 'dub' || audioLane)) throw new Error('Invalid audio projection repair')
      if (restoreProjection) {
        // Repair a missing legacy projection from its ORIGINAL logged event.
        // A new repair ID gets past replay filtering, but the reconstructed row
        // keeps its original provenance, timestamp and surviving votes. Never
        // overwrite a live/deleted row or deselect a concurrent app recording.
        stmts.push(db.prepare(`INSERT INTO cell_audio (
          project_id, file_id, cell_id, audio_id, slot, url, mime_type, duration_ms,
          selected, deleted, event_id, created_ts, role, created_by, lane_id, validator_count
        ) SELECT original.project_id, original.file_id, original.cell_id, ?, ?, ?, ?, ?,
          CASE WHEN EXISTS (SELECT 1 FROM cell_audio a WHERE a.project_id = original.project_id
            AND a.file_id = original.file_id AND a.cell_id = original.cell_id
            AND a.slot = ? AND a.selected = 1 AND a.deleted = 0)
            OR EXISTS (SELECT 1 FROM (SELECT choice.payload FROM events choice
              WHERE choice.project_id = original.project_id AND choice.file_id = original.file_id
                AND choice.cell_id = original.cell_id AND choice.kind = 'cell.audio.select'
                AND choice.payload::jsonb->>'slot' = ?
              ORDER BY choice.server_seq DESC LIMIT 1) latest
              WHERE latest.payload::jsonb->>'audioId' IS DISTINCT FROM ?) THEN 0 ELSE 1 END,
          0, original.id, original.server_ts, ?, original.author, ${audioLaneResolveSql()},
          (SELECT COUNT(*) FROM cell_audio_validators v WHERE v.project_id = original.project_id
            AND v.file_id = original.file_id AND v.cell_id = original.cell_id AND v.audio_id = ?)
        FROM events original
        WHERE original.id = ? AND original.project_id = ? AND original.file_id = ? AND original.cell_id = ?
          AND original.kind = 'cell.audio.attach'
          AND original.payload::jsonb->>'audioId' = ? AND original.payload::jsonb->>'url' = ?
          AND original.payload::jsonb->>'slot' = ?
          AND (original.payload::jsonb->>'mimeType') IS NOT DISTINCT FROM ?
          AND (original.payload::jsonb->>'durationMs')::bigint IS NOT DISTINCT FROM ?::bigint
          AND original.payload::jsonb - ARRAY['audioId','url','slot','mimeType','durationMs'] = '{}'::jsonb
          AND NOT EXISTS (SELECT 1 FROM events removed WHERE removed.project_id = original.project_id
            AND removed.file_id = original.file_id AND removed.cell_id = original.cell_id
            AND removed.kind = 'cell.audio.remove' AND removed.payload::jsonb->>'audioId' = ?)
        ON CONFLICT(project_id, file_id, cell_id, audio_id) DO NOTHING`).bind(
          p.audioId, p.slot, p.url, p.mimeType ?? null, p.durationMs ?? null, p.slot, p.slot, p.audioId,
          audioRole, ...audioLaneResolveBinds(event.projectId, audioRole, audioLane), p.audioId,
          p.restoreProjectionOf, event.projectId, event.fileId, event.cellId, p.audioId, p.url,
          p.slot, p.mimeType ?? null, p.durationMs ?? null, p.audioId,
        ))
        return ['cell_audio']
      }
      // AQU-2218: recovering an old take must not select it, undo an app
      // deletion, replace its bytes, or disturb another lane. Persist this
      // behavior in the event payload so projection rebuilds agree with ingest.
      // ON CONFLICT also protects an app write that races this import.
      if (p.historyOnly === true) {
        stmts.push(db.prepare(
          `INSERT INTO cell_audio (
            project_id, file_id, cell_id, audio_id, slot, url, mime_type,
            duration_ms, selected, deleted, event_id, created_ts, role, created_by, lane_id
          ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ${audioLaneResolveSql()}
          WHERE NOT EXISTS (SELECT 1 FROM events removed
            WHERE removed.project_id = ? AND removed.file_id = ? AND removed.cell_id = ?
              AND removed.kind = 'cell.audio.remove' AND removed.payload::jsonb->>'audioId' = ?
              AND removed.server_seq < (SELECT server_seq FROM events WHERE id = ? AND project_id = ?))
          ON CONFLICT(project_id, file_id, cell_id, audio_id) DO NOTHING`,
        ).bind(
          event.projectId, event.fileId, event.cellId, p.audioId, p.slot, p.url,
          p.mimeType ?? null, p.durationMs ?? null, event.id, event.clientTs,
          audioRole, event.author, ...audioLaneResolveBinds(event.projectId, audioRole, audioLane),
          event.projectId, event.fileId, event.cellId, p.audioId, event.id, event.projectId,
        ))
        return ['cell_audio']
      }
      // Deselect any other clip in the same slot, then upsert this one as the
      // selected, live clip. `audio_id != ?` so the deselect never touches the
      // row we're about to (re)insert as selected.
      //
      // AQU-1591: and only in THIS take's lane. Selection is per (cell, slot,
      // LANE) now — recording over your own take must not silently deselect the
      // take somebody else recorded in another language, which is exactly what
      // an unscoped deselect did. The shared source clip stays in the predicate
      // (`audioLaneDualReadSql` always matches `role = 'source'`) because a dub
      // landing in the recording slot is still what takes that slot over from
      // the programme audio; that is how `resolveTargetAudio` has always
      // decided what sounds. A SOURCE attach keeps the unscoped form: the clip
      // it declares is shared, so it genuinely does claim the slot in every
      // lane.
      //
      // AQU-1978: a RE-attach of a dub already on file deselects within that
      // dub's own stored lane, not the event's tag. Re-attaches are routine and
      // many name no lane (the word-timings write did not), and an absent tag
      // reads as the `''` lane — another language's chosen take on this line.
      // A brand-new take still has only the event's tag to go on, as before.
      const attachDeselectLaneSql = audioRole === 'source' ? '' : ` AND ${audioSelectScopeSql()}`
      const attachDeselectLaneBinds =
        audioRole === 'source' ? [] : audioSelectScopeBinds(event.projectId, p.audioId, audioLane)
      //
      // AQU-1767: and never the attached take's own PIECES. A take cut in two is
      // one group (`piece_of`), and a group is selected or not as a whole; a
      // routine re-attach of either piece must not deselect the other. A piece
      // being BORN (`pieceOf` in the payload) names its group itself, since
      // there is no row yet to read it from.
      // An existing take keeps the group it has: the payload's only counts for
      // a take with no row yet (see the fill-only `piece_of` below).
      const attachPieceOf = typeof p.pieceOf === 'string' && p.pieceOf !== '' && p.pieceOf !== p.audioId
        ? p.pieceOf
        : null
      // AQU-2426 (review, Nov 9): a WORDS-ONLY re-attach chooses nothing. It
      // adds what is known about a clip already on the line (a line's words
      // after Split into lines… or Import and transcribe…) and leaves every
      // lane's chosen take, and this clip's own selected and removed marks,
      // exactly as they are. Sent as an ordinary source re-attach it claimed
      // the slot in every lane, so each language's take on the line was
      // un-chosen; with no role it still claimed the '' lane's. Stated in the
      // payload so a projection rebuild agrees with ingest.
      const wordsOnly = p.wordsOnly === true
      if (!wordsOnly) stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET selected = 0
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND slot = ? AND audio_id != ?
                AND ${PIECE_GROUP_SQL} <> ${attachGroupOfSql()}${attachDeselectLaneSql}`,
          )
          .bind(
            event.projectId,
            event.fileId,
            event.cellId,
            p.slot,
            p.audioId,
            ...pieceGroupOfBinds(event.projectId, event.fileId, event.cellId, p.audioId).slice(0, 4),
            attachPieceOf ?? p.audioId,
            ...attachDeselectLaneBinds,
          ),
      )
      // AQU-1571: a re-attach that changes the take's `url` puts DIFFERENT
      // audio under the same take id. Every routine re-attach (transcription,
      // timings, a duration heal, a transcript correction) sends the stored url
      // back unchanged, so only a swap reaches this. The votes on the take were
      // cast on the audio it used to play, so they go — otherwise a reviewer
      // could put their own recording under somebody else's take and inherit
      // its votes — and the upsert below credits the new audio to whoever
      // attached it. Runs before the upsert, which is what changes the url.
      stmts.push(
        db
          .prepare(
            `DELETE FROM cell_audio_validators v
              WHERE v.project_id = ? AND v.file_id = ? AND v.cell_id = ? AND v.audio_id = ?
                AND EXISTS (
                  SELECT 1 FROM cell_audio a
                   WHERE a.project_id = v.project_id AND a.file_id = v.file_id
                     AND a.cell_id = v.cell_id AND a.audio_id = v.audio_id
                     AND a.url IS DISTINCT FROM ?
                )`,
          )
          .bind(event.projectId, event.fileId, event.cellId, p.audioId, p.url),
      )
      // SUB-49: a re-attach may only ADD to what is known about a clip. The
      // COALESCE'd columns describe the clip ITSELF, and producers routinely
      // send a partial payload — transcription re-attaches carrying only its
      // timings, a trim carrying only trims. Plain `excluded.x` read "field
      // absent" as "erase it", so finishing a transcription silently nulled a
      // recording's duration (its chip lost its length), its mime type and its
      // voice; a later trim then nulled the timings straight back. `label` was
      // the only protected column, which is why names survived and everything
      // else didn't.
      //
      // 2026-08-14: the trim columns joined them, and the exemption they used
      // to carry ("dragging an edge back to the clip boundary CLEARS them") was
      // the last instance of the same bug. Clearing and having-no-opinion were
      // both spelled "field absent", so the transcription's word-timings attach
      // — which lands ~800ms after a take is saved — wiped the window every
      // recorded take had just been given, leaving it anchored a few hundred ms
      // early with nothing to undo the shift. An attach may now SET a window
      // (a clip's birth values) and never clear one; clearing belongs to
      // cell.audio.trim, which states both ends and can therefore mean NULL.
      stmts.push(
        db
          .prepare(
            `INSERT INTO cell_audio (
              project_id, file_id, cell_id, audio_id, slot, url, mime_type,
              voice_id, reference_audio_id, duration_ms, label, trim_start_ms, trim_end_ms,
              timings_json, asr_text, asr_model, transcript_ai, transcript_by_person, voice_model,
              selected, deleted, event_id, created_ts, role, created_by, lane_id, piece_of
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${wordsOnly ? 0 : 1}, 0, ?, ?, ?, ?,
                      ${attachPieceOf ? attachPieceLaneSql() : audioLaneResolveSql()}, ?)
            ON CONFLICT(project_id, file_id, cell_id, audio_id) DO UPDATE SET
              slot               = excluded.slot,
              url                = excluded.url,
              -- AQU-2664: a re-attach that swaps the audio is a new recording,
              -- so the old one's reading goes (the evened-out target stays
              -- and waits for the next measure: an unmeasured take plays at
              -- its own volume). The same url keeps it.
              loudness_lufs      = CASE WHEN cell_audio.url IS DISTINCT FROM excluded.url THEN NULL ELSE cell_audio.loudness_lufs END,
              true_peak_db       = CASE WHEN cell_audio.url IS DISTINCT FROM excluded.url THEN NULL ELSE cell_audio.true_peak_db END,
              loudness_from_ms   = CASE WHEN cell_audio.url IS DISTINCT FROM excluded.url THEN NULL ELSE cell_audio.loudness_from_ms END,
              loudness_to_ms     = CASE WHEN cell_audio.url IS DISTINCT FROM excluded.url THEN NULL ELSE cell_audio.loudness_to_ms END,
              mime_type          = COALESCE(excluded.mime_type, cell_audio.mime_type),
              voice_id           = COALESCE(excluded.voice_id, cell_audio.voice_id),
              reference_audio_id = COALESCE(excluded.reference_audio_id, cell_audio.reference_audio_id),
              duration_ms        = COALESCE(excluded.duration_ms, cell_audio.duration_ms),
              label              = COALESCE(excluded.label, cell_audio.label),
              trim_start_ms      = COALESCE(excluded.trim_start_ms, cell_audio.trim_start_ms),
              trim_end_ms        = COALESCE(excluded.trim_end_ms, cell_audio.trim_end_ms),
              timings_json       = COALESCE(excluded.timings_json, cell_audio.timings_json),
              -- 0186: what ASR heard survives every correction — only an attach
              -- that carries an asr field (a new ASR run) replaces it.
              asr_text           = COALESCE(excluded.asr_text, cell_audio.asr_text),
              asr_model          = COALESCE(excluded.asr_model, cell_audio.asr_model),
              -- 0186: the AI-cleanup mark is the transcript's, not the clip's.
              -- New timings without it mean someone else's transcript now
              -- (a human correction, or fresh ASR), so it goes; an attach with
              -- no timings (a trim, a duration heal) leaves it alone.
              transcript_ai      = CASE WHEN excluded.transcript_ai IS NOT NULL THEN excluded.transcript_ai
                                        WHEN excluded.timings_json IS NOT NULL THEN NULL
                                        ELSE cell_audio.transcript_ai END,
              -- AQU-2733: whose words these are. Decided by every attach that
              -- writes words (bound NULL when it writes none), kept by the rest.
              transcript_by_person = CASE WHEN excluded.timings_json IS NOT NULL THEN excluded.transcript_by_person
                                          ELSE cell_audio.transcript_by_person END,
              -- AQU-2698: what made the audio. A re-attach of the same audio
              -- (words, a trim) keeps it; one that swaps the audio takes what
              -- it states, which is nothing for a recording.
              voice_model        = CASE WHEN cell_audio.url IS DISTINCT FROM excluded.url THEN excluded.voice_model
                                        ELSE COALESCE(cell_audio.voice_model, excluded.voice_model) END,
              selected           = ${wordsOnly ? 'cell_audio.selected' : '1'},
              deleted            = ${wordsOnly ? 'cell_audio.deleted' : '0'},
              event_id           = excluded.event_id,
              -- AQU-490: created_by is FILL-ONLY, and deliberately so. A
              -- re-attach is routine — the transcription lands ~800ms after
              -- every recording, trims persist, timings refresh — and each
              -- carries the author of whoever triggered it. Assigning it here
              -- would hand a take's authorship to the last person who touched
              -- it, which on a project with self-validation off would then
              -- refuse the real recorder permission to validate their own take.
              -- AQU-1571: except when the re-attach swaps the audio itself (a
              -- different url): that is a new recording, and it is credited
              -- to whoever attached it (see the vote reset above).
              created_by         = CASE WHEN cell_audio.url IS DISTINCT FROM excluded.url
                                        THEN excluded.created_by
                                        ELSE COALESCE(cell_audio.created_by, excluded.created_by) END,
              -- role is NOT NULL (pre-0096 rows defaulted to 'dub'), so it
              -- cannot be COALESCEd into place. It may only ever be PROMOTED to
              -- 'source': a re-import is authoritative and repairs a row the
              -- rollout's filename heuristic missed, while a routine re-attach
              -- — which always binds 'dub' because it says nothing about role —
              -- must never demote the shared programme audio to a dub and gate
              -- every cell of that file on somebody validating it.
              role               = CASE WHEN excluded.role = 'source' THEN 'source'
                                        ELSE cell_audio.role END,
              -- AQU-1591: FILL-ONLY, for the reason created_by is. A re-attach
              -- is routine (the transcription lands ~800ms after every
              -- recording, trims and timings refresh) and need not name a lane;
              -- an absent targetLang resolves to the '' lane, so assigning it
              -- here would quietly drag a take recorded in another language
              -- into the default one. A take's lane is decided when it is born.
              lane_id            = COALESCE(cell_audio.lane_id, excluded.lane_id)
              -- AQU-1767: piece_of is deliberately NOT updated. A take joins a
              -- group when its row is born; no re-attach moves it into or out
              -- of one.`,
          )
          .bind(
            event.projectId,
            event.fileId,
            event.cellId,
            p.audioId,
            p.slot,
            p.url,
            p.mimeType ?? null,
            p.voiceId ?? null,
            p.referenceAudioId ?? null,
            p.durationMs ?? null,
            // AQU-646 round 8: a take's permanent name. Re-attaches without a
            // label (trim persists) keep the existing one (COALESCE above).
            p.label ?? null,
            p.trimStartMs ?? null,
            p.trimEndMs ?? null,
            p.timings ? JSON.stringify(p.timings) : null,
            p.asr && typeof p.asr.text === 'string' ? p.asr.text : null,
            p.asr && typeof p.asr.model === 'string' ? p.asr.model : null,
            p.transcriptAi ? JSON.stringify(p.transcriptAi) : null,
            // AQU-2733: a person's save says so; any other words are the
            // machine's (an AI cleanup never counts as a person's, even if a
            // client sent both). No words, no opinion.
            p.timings ? (p.byPerson === true && !p.transcriptAi) : null,
            // AQU-2698: a model id is short and plain; anything else is not kept.
            typeof p.voiceModel === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(p.voiceModel) ? p.voiceModel : null,
            event.id,
            event.serverTs,
            // AQU-490: 'source' only when the attach says so — an import
            // declaring the shared programme audio. Everything else is a dub,
            // which is what the default and every historical row mean.
            audioRole,
            event.author,
            // AQU-1591: the lane_id subquery's binds, at the column's position.
            // AQU-1767: a piece being born takes its root's lane when it can.
            ...(attachPieceOf
              ? attachPieceLaneBinds(event.projectId, event.fileId, event.cellId, attachPieceOf, audioRole, audioLane)
              : audioLaneResolveBinds(event.projectId, audioRole, audioLane)),
            attachPieceOf,
          ),
      )
      // AQU-646: an attach may carry the ASR transcript of a media segment.
      // Land it on the SOURCE cell row so imported audio surfaces translatable
      // source text. Conditional (only when supplied) so ordinary re-attaches
      // (timings refresh, trims) never clobber an existing transcription, and
      // scoped to side='source' so a recorded take on a target cell can never
      // overwrite source text.
      if (typeof p.transcription === 'string') {
        stmts.push(
          db
            .prepare(
              `UPDATE cells SET transcription = ?
                WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
            )
            .bind(p.transcription, event.projectId, event.fileId, event.cellId),
        )
        stmts.push(audioValidatorCountRecomputeStmt(db, event.projectId, event.fileId, event.cellId, p.audioId))
        return ['cell_audio', 'cell_audio_validators', 'cells']
      }
      // AQU-1571: the take's count follows the vote reset above (a no-op
      // unless the audio was swapped).
      stmts.push(audioValidatorCountRecomputeStmt(db, event.projectId, event.fileId, event.cellId, p.audioId))
      return ['cell_audio', 'cell_audio_validators']
    }

    case 'cell.audio.select': {
      const p = event.payload as EventPayloads['cell.audio.select']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      // AQU-1591: a selection belongs to ONE lane. Switching the active take in
      // your own language must leave every other lane's selection exactly where
      // it was — unscoped, these two statements emptied the slot for all of
      // them. The shared source clip is still in range (`audioLaneDualReadSql`
      // always matches `role = 'source'`): handing the recording slot to a dub,
      // or back to the programme audio, is the switch this event exists for.
      const selectLaneSql = ` AND ${audioLaneDualReadSql()}`
      const selectLaneBinds = audioLaneDualReadBinds(event.projectId, laneOfAudioEvent(event.payload))
      // null: empty the slot, select nothing in its place (2026-09-28).
      if (p.audioId == null) {
        stmts.push(
          db
            .prepare(
              `UPDATE cell_audio SET selected = 0
                WHERE project_id = ? AND file_id = ? AND cell_id = ? AND slot = ?${selectLaneSql}`,
            )
            .bind(event.projectId, event.fileId, event.cellId, p.slot, ...selectLaneBinds),
        )
        return ['cell_audio']
      }
      // AQU-1767: selection is per GROUP. Picking any piece of a cut take picks
      // the whole take — every live piece sounds — and deselects other groups,
      // never the named take's own pieces.
      // AQU-1978: selecting a dub already on file clears its siblings in THAT
      // dub's stored lane, whatever tag the event carries — the same rule as a
      // re-attach above. Handing the slot back to the shared source clip is a
      // choice made in one lane, so that keeps the event's tag.
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET selected = 0
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND slot = ? AND audio_id != ?
                AND ${PIECE_GROUP_SQL} <> ${pieceGroupOfSql()} AND ${audioSelectScopeSql()}`,
          )
          .bind(
            event.projectId,
            event.fileId,
            event.cellId,
            p.slot,
            p.audioId,
            ...pieceGroupOfBinds(event.projectId, event.fileId, event.cellId, p.audioId),
            ...audioSelectScopeBinds(event.projectId, p.audioId, laneOfAudioEvent(event.payload)),
          ),
      )
      // The named piece is un-deleted as before (re-selecting a removed take
      // brings it back); its LIVE siblings are selected with it. A removed
      // sibling stays removed — re-picking one piece is not an undelete of the
      // others.
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio
                SET selected = 1,
                    deleted = CASE WHEN audio_id = ? THEN 0 ELSE deleted END
              WHERE project_id = ? AND file_id = ? AND cell_id = ?
                AND (audio_id = ?
                     OR (deleted = 0 AND ${PIECE_GROUP_SQL} = ${pieceGroupOfSql()}))`,
          )
          .bind(
            p.audioId,
            event.projectId,
            event.fileId,
            event.cellId,
            p.audioId,
            ...pieceGroupOfBinds(event.projectId, event.fileId, event.cellId, p.audioId),
          ),
      )
      return ['cell_audio']
    }

    case 'cell.audio.rename': {
      // AQU-646 round 8: label-only rename — deliberately NOT a re-attach
      // (which would also re-select the clip). Selection, trims, timings,
      // everything else untouched. null clears back to unnamed.
      const p = event.payload as EventPayloads['cell.audio.rename']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.audio.rename event ${event.id} is missing fileId or cellId`)
      }
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET label = ?
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?`,
          )
          .bind(p.label, event.projectId, event.fileId, event.cellId, p.audioId),
      )
      return ['cell_audio']
    }

    case 'cell.audio.trim': {
      // The clip's playback trim window, and nothing else — no selection, no
      // slot, no url, no duration. Both ends are always stated (null = the clip
      // edge), so unlike the attach UPSERT above this one CAN clear, which is
      // the whole reason it exists: absence had to stop meaning two things.
      const p = event.payload as EventPayloads['cell.audio.trim']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.audio.trim event ${event.id} is missing fileId or cellId`)
      }
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET trim_start_ms = ?, trim_end_ms = ?
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?`,
          )
          .bind(
            p.trimStartMs ?? null,
            p.trimEndMs ?? null,
            event.projectId,
            event.fileId,
            event.cellId,
            p.audioId,
          ),
      )
      // A TRIM KEEPS ITS VOTES (Sam, 2026-09-21, reversing his earlier call).
      // This used to delete the take's validator rows on the reasoning that
      // trimming changes what a validator heard. It is the same take: no new
      // audio_id is minted, the samples are untouched, and only the playback
      // window moves — usually by a fraction of a second, to clip a breath.
      // Making a reviewer re-listen to a whole line for that is not a rule
      // anyone would defend out loud. Denoise is the genuinely derived case
      // and is unaffected: it mints a `dn-` id and attaches it, so its take
      // starts unvalidated for free.
      //
      // Dropping the delete also makes this handler honest with the rollup
      // set below it. `cell.audio.trim` is deliberately absent from
      // AUDIO_ROLLUP_KINDS because trim "changes no count" — yet it has been
      // zeroing validator_count with no progress recompute behind it, so the
      // board went on reporting a trimmed line as validated. Now that is true
      // rather than merely unnoticed.
      return ['cell_audio']
    }

    case 'cell.audio.gain': {
      // AQU-2327: the clip's volume and fades, and nothing else — the trim's
      // sibling and the same discipline: all three always stated, null meaning
      // none. Like a trim it keeps the take's votes: the same take, the
      // samples untouched; only how this clip plays changes.
      const p = event.payload as EventPayloads['cell.audio.gain']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.audio.gain event ${event.id} is missing fileId or cellId`)
      }
      // AQU-2668: and its volume LINE (events/volume-line.ts). Stated (a list,
      // or null/[] for none) it is written with the rest; ABSENT it is kept,
      // so an older client's volume or fade edit never wipes a line it can't
      // see. Review S4: a line past the end of the take's recording is dropped
      // ALONE (the stored line stays) — the volume and fades still land, so a
      // bad line never wipes the take's other settings.
      const statesLine = Object.prototype.hasOwnProperty.call(p, 'gainPoints')
      const lineJson = statesLine ? storedLine(p.gainPoints, `cell.audio.gain event ${event.id}`) : null
      const endMs = lineEndMs(lineJson)
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET gain_db = ?, fade_in_ms = ?, fade_out_ms = ?,
                    gain_points_json = CASE
                      WHEN ? AND (?::double precision IS NULL OR duration_ms IS NULL OR ?::double precision <= duration_ms)
                      THEN ? ELSE gain_points_json END
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?`,
          )
          .bind(
            p.gainDb ?? null,
            p.fadeInMs ?? null,
            p.fadeOutMs ?? null,
            statesLine,
            endMs,
            endMs,
            lineJson,
            event.projectId,
            event.fileId,
            event.cellId,
            p.audioId,
          ),
      )
      return ['cell_audio']
    }

    case 'cell.audio.even': {
      // AQU-2664: the loudness this take is evened out to, and nothing else —
      // its own stage before the take's volume and fades, which it never
      // writes (nor the votes). Always stated; null clears it.
      const p = event.payload as EventPayloads['cell.audio.even']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.audio.even event ${event.id} is missing fileId or cellId`)
      }
      const t = p.evenTargetLufs
      if (typeof p.audioId !== 'string' || (t !== null && (typeof t !== 'number' || !Number.isFinite(t)))) {
        throw new Error(`cell.audio.even event ${event.id} has a malformed payload`)
      }
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET even_target_lufs = ?
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?`,
          )
          .bind(t, event.projectId, event.fileId, event.cellId, p.audioId),
      )
      return ['cell_audio']
    }

    case 'cell.audio.place': {
      // WHERE THIS TAKE SITS, and nothing else. (AQU-646 stage 3)
      //
      // The sibling of cell.audio.trim above, and the same discipline: one
      // column, always stated, `null` meaning "clear it". It is a separate kind
      // from the attach for the reason spelled out on the payload type —
      // absence must go on meaning exactly one thing.
      //
      // NOT SCOPED BY SLOT, on purpose. `audio_id` is unique within a cell (it
      // is part of the primary key), so naming the take is naming the row; a
      // slot term could only ever disagree with itself.
      const p = event.payload as EventPayloads['cell.audio.place']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.audio.place event ${event.id} is missing fileId or cellId`)
      }
      // AQU-2267: its place FOLLOWING THE RECORDINGS, beside its place
      // following the source — both from this one event, so a move is one
      // write. Absent (an older client, which knows one place) and null both
      // store NULL: the recordings timing then reads target_offset_ms, as it
      // did before the column existed. Anything else must be a finite number
      // of ms; a bad value refuses the event here, before a statement exists,
      // rather than failing the batch on a bigint cast.
      const rec = p.recordingsOffsetMs
      if (rec != null && (typeof rec !== 'number' || !Number.isFinite(rec))) {
        throw new Error(`cell.audio.place event ${event.id} has a malformed recordingsOffsetMs`)
      }
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET target_offset_ms = ?, recordings_offset_ms = ?
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?`,
          )
          .bind(
            // `?? null` and NOT `|| null`: 0 is a legal, common offset — a take
            // placed exactly at its line's start — and `||` would turn it back
            // into "never placed".
            p.targetOffsetMs ?? null,
            rec == null ? null : Math.round(rec),
            event.projectId,
            event.fileId,
            event.cellId,
            p.audioId,
          ),
      )
      return ['cell_audio']
    }

    case 'cell.audio.cut': {
      // AQU-1767 phase 1: one dub piece becomes two over the SAME bytes. See
      // the payload doc in types.ts for the rules; the statements are:
      //   1. copy the piece into `newAudioId`, windowed [atMs, old end] —
      //      only when the cut is legal (live dub, known end, atMs at least
      //      CUT_MIN_PIECE_MS inside the window). ON CONFLICT DO NOTHING, so a
      //      replay lands on the same row.
      //   2-4. ONLY IF step 1's row exists with THIS event's id: shorten the
      //      original to [old start, atMs], drop its votes, recount them.
      //      Gating on the new row means a refused cut changes nothing at all.
      // AQU-2492 (review, Nov 9): the votes are ARCHIVED, not thrown away
      // (cut-vote-archive.ts), and a cut naming the piece an undo of it
      // removed is that cut's Redo: the piece comes back (step 0) and the
      // first piece gets back the votes it had when the cut was undone.
      // AQU-2494 (review, Nov 9): the take's volume and fades (AQU-2327) go
      // with the cut. Both pieces keep the volume; the fade-in stays on the
      // piece that holds the take's start and the fade-out moves to the piece
      // that holds its end, each no longer than its piece. Before, the copy
      // left all three on the first piece: the second played at the recorded
      // volume and the fade-out landed at the cut. A replay of the same cut is
      // safe: step 1 does nothing on its conflict, and step 2 clears a
      // fade-out already cleared and re-clamps a fade-in to the same length.
      const p = event.payload as EventPayloads['cell.audio.cut']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.audio.cut event ${event.id} is missing fileId or cellId`)
      }
      if (
        typeof p.audioId !== 'string' ||
        typeof p.newAudioId !== 'string' ||
        p.newAudioId === '' ||
        p.newAudioId === p.audioId ||
        typeof p.atMs !== 'number' ||
        !Number.isFinite(p.atMs)
      ) {
        throw new Error(`cell.audio.cut event ${event.id} has a malformed payload`)
      }
      const atMs = Math.round(p.atMs)
      // AQU-2668: the take's volume line, split at the cut by the client (each
      // half with a point at the cut). Absent: the first piece keeps its line
      // and the new piece gets the same one — on the recording's clock it
      // plays the same.
      const firstLine = p.firstGainPoints != null ? storedLine(p.firstGainPoints, `cell.audio.cut event ${event.id}`) : null
      const secondLine = p.secondGainPoints != null ? storedLine(p.secondGainPoints, `cell.audio.cut event ${event.id}`) : null
      // Review N2: the halves name the line they were split from, and land
      // only while the take still has it. A colleague's newer line, landed in
      // between, is never overwritten: both pieces keep it whole.
      if ((firstLine != null || secondLine != null) && p.splitFromGainPoints == null) {
        throw new Error(`cell.audio.cut event ${event.id} has a malformed payload (volume line halves without splitFromGainPoints)`)
      }
      const splitFrom = p.splitFromGainPoints != null ? storedLine(p.splitFromGainPoints, `cell.audio.cut event ${event.id}`) : null
      const cutEvent = { id: event.id, projectId: event.projectId, fileId: event.fileId, cellId: event.cellId, serverTs: event.serverTs, serverSeq: event.serverSeq }
      // 0. AQU-2492: the Redo. The piece is a removed piece of this take,
      //    over the same bytes, starting at the cut and running to the take's
      //    end — exactly as the undo left it — and the cut is one this take
      //    can take now. It comes back as it was (name, places, level, its
      //    own votes), chosen as the take is, and owned by this event, so
      //    the gate below reads it as landed.
      //    Finding 7 (review, Nov 9): and the take still has the volume and
      //    fades the Undo gave it back. A level changed on the joined take
      //    since is work the Redo would split wrongly (the second piece would
      //    come back at the old level), so the Redo changes nothing.
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio b SET deleted = 0, selected = a.selected, event_id = ?
               FROM cell_audio a
              WHERE b.project_id = ? AND b.file_id = ? AND b.cell_id = ? AND b.audio_id = ?
                AND b.deleted = 1
                AND a.project_id = b.project_id AND a.file_id = b.file_id AND a.cell_id = b.cell_id
                AND a.audio_id = ? AND a.deleted = 0 AND a.role = 'dub'
                AND b.piece_of = COALESCE(a.piece_of, a.audio_id)
                AND b.url = a.url
                AND b.trim_start_ms = ?
                AND b.trim_end_ms IS NOT DISTINCT FROM a.trim_end_ms
                AND ? >= COALESCE(a.trim_start_ms, 0) + ${CUT_MIN_PIECE_MS}
                AND ? <= COALESCE(a.trim_end_ms, a.duration_ms) - ${CUT_MIN_PIECE_MS}
                AND ${CUT_LEVEL_UNCHANGED_SQL}`,
          )
          .bind(event.id, event.projectId, event.fileId, event.cellId, p.newAudioId, p.audioId, atMs, atMs, atMs, ...cutLevelUnchangedBinds(cutEvent)),
      )
      stmts.push(
        db
          .prepare(
            `INSERT INTO cell_audio (
              project_id, file_id, cell_id, audio_id, slot, url, mime_type, voice_id,
              reference_audio_id, duration_ms, timings_json, asr_text, asr_model, transcript_ai, transcript_by_person, voice_model,
              selected, deleted, event_id,
              created_ts, lane_id, trim_start_ms, trim_end_ms, label, validator_count,
              created_by, role, target_offset_ms, recordings_offset_ms, piece_of,
              gain_db, fade_in_ms, fade_out_ms,
              loudness_lufs, true_peak_db, loudness_from_ms, loudness_to_ms, even_target_lufs,
              gain_points_json
            )
            -- AQU-2733 review: the words' provenance travels with them, so a
            -- piece whose transcript a person corrected still reads corrected.
            SELECT a.project_id, a.file_id, a.cell_id, ?, a.slot, a.url, a.mime_type, a.voice_id,
                   a.reference_audio_id, a.duration_ms, a.timings_json, a.asr_text, a.asr_model, a.transcript_ai, a.transcript_by_person, a.voice_model,
                   a.selected, 0, ?,
                   ?, a.lane_id, ?, a.trim_end_ms, COALESCE(?, a.label), 0,
                   a.created_by, a.role, a.target_offset_ms, a.recordings_offset_ms,
                   COALESCE(a.piece_of, a.audio_id),
                   a.gain_db, NULL,
                   CASE WHEN a.fade_out_ms IS NULL THEN NULL
                        ELSE LEAST(a.fade_out_ms, COALESCE(a.trim_end_ms, a.duration_ms) - ?) END,
                   a.loudness_lufs, a.true_peak_db, a.loudness_from_ms, a.loudness_to_ms, a.even_target_lufs,
                   CASE WHEN a.gain_points_json IS NOT DISTINCT FROM ? THEN COALESCE(?, a.gain_points_json) ELSE a.gain_points_json END
              FROM cell_audio a
             WHERE a.project_id = ? AND a.file_id = ? AND a.cell_id = ? AND a.audio_id = ?
               AND a.deleted = 0 AND a.role = 'dub'
               AND ? >= COALESCE(a.trim_start_ms, 0) + ${CUT_MIN_PIECE_MS}
               AND ? <= COALESCE(a.trim_end_ms, a.duration_ms) - ${CUT_MIN_PIECE_MS}
            ON CONFLICT (project_id, file_id, cell_id, audio_id) DO NOTHING`,
          )
          .bind(
            p.newAudioId,
            event.id,
            event.serverTs,
            atMs,
            p.newLabel ?? null,
            atMs,
            splitFrom,
            secondLine,
            event.projectId,
            event.fileId,
            event.cellId,
            p.audioId,
            atMs,
            atMs,
          ),
      )
      const cutLanded = `EXISTS (SELECT 1 FROM cell_audio n
                          WHERE n.project_id = ? AND n.file_id = ? AND n.cell_id = ?
                            AND n.audio_id = ? AND n.event_id = ?)`
      const cutLandedBinds = [event.projectId, event.fileId, event.cellId, p.newAudioId, event.id]
      // AQU-2492: the take's votes are kept with the cut, for its Undo, and
      // (finding 7) its volume and fades with them — read here, before any
      // statement below changes the take (AQU-2494 moves its fade-out to the
      // second piece in the next one).
      // Finding 12 (same review): never on a rebuild. A cut the live write
      // archived has its row already; a cut made before this worker archived
      // nothing, and archiving it now would keep TODAY's votes on the first
      // piece (its first half's among them) as the take's from before the
      // cut. Its Undo then gives back nothing, which is what was kept.
      if (!opts?.rebuild) {
        stmts.push(cutVoteArchiveStmt(db, cutEvent, { pieceId: p.newAudioId, audioId: p.audioId, kind: 'whole', gate: cutLanded, gateBinds: cutLandedBinds }))
      }
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET trim_end_ms = ?, label = COALESCE(?, label),
                    fade_out_ms = NULL,
                    fade_in_ms = CASE WHEN fade_in_ms IS NULL THEN NULL
                                      ELSE LEAST(fade_in_ms, ? - COALESCE(trim_start_ms, 0)) END,
                    gain_points_json = CASE WHEN gain_points_json IS NOT DISTINCT FROM ? THEN COALESCE(?, gain_points_json) ELSE gain_points_json END
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?
                AND ${cutLanded}`,
          )
          .bind(
            atMs,
            p.firstLabel ?? null,
            atMs,
            splitFrom,
            firstLine,
            event.projectId,
            event.fileId,
            event.cellId,
            p.audioId,
            ...cutLandedBinds,
          ),
      )
      // Both halves start unvalidated (Sam, 2026-10-12): what a reviewer
      // approved was the whole take, and neither half is that any more.
      // AQU-2492: kept with the cut (above), for its Undo — then taken off.
      stmts.push(
        db
          .prepare(
            `DELETE FROM cell_audio_validators
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?
                AND ${cutLanded}`,
          )
          .bind(event.projectId, event.fileId, event.cellId, p.audioId, ...cutLandedBinds),
      )
      // AQU-2492: a Redo gives the first piece the votes it had when the cut
      // was undone. A new cut has no such archive, so its halves start bare.
      stmts.push(cutVoteRestoreStmt(db, cutEvent, { pieceId: p.newAudioId, audioId: p.audioId, kind: 'first', gate: cutLanded, gateBinds: cutLandedBinds }))
      stmts.push(audioValidatorCountRecomputeStmt(db, event.projectId, event.fileId, event.cellId, p.audioId))
      return ['cell_audio', 'cell_audio_validators']
    }

    case 'cell.audio.uncut': {
      // AQU-2492 (review, Nov 9; Sam's call the same day): undo a cut, as ONE
      // event. See the payload doc in types.ts and cut-vote-archive.ts.
      //   1-3. Keep the first piece's votes with this undo (for a Redo), take
      //        them off, and give the take back the votes the cut archived.
      //   4.   Remove the piece (soft: its votes stay on it, for a Redo).
      //   5-6. Give the first piece its whole window (and name) back.
      // AQU-2492 (review, Nov 9), finding 16: all of it only when the two are
      // the halves of one recorded cut of this take (RECORDED_CUT_PAIR_SQL);
      // any other pair changes nothing.
      const p = event.payload as EventPayloads['cell.audio.uncut']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.audio.uncut event ${event.id} is missing fileId or cellId`)
      }
      if (
        typeof p.audioId !== 'string' ||
        typeof p.pieceAudioId !== 'string' ||
        p.pieceAudioId === '' ||
        p.pieceAudioId === p.audioId
      ) {
        throw new Error(`cell.audio.uncut event ${event.id} has a malformed payload`)
      }
      const uncutEvent = { id: event.id, projectId: event.projectId, fileId: event.fileId, cellId: event.cellId, serverTs: event.serverTs, serverSeq: event.serverSeq }
      // AQU-2492 (review, Nov 9), finding 16: every statement below runs only
      // when the two are the halves of one recorded cut of this take. Checked
      // afresh by each statement; none of them changes what it reads (the
      // piece may be removed, and the take stays live).
      // Finding 3: and the approvals move whenever the window does. They used
      // to move only while the piece was live, so a colleague's delete of it
      // just before the Undo landed joined the take with its FIRST HALF's
      // approval on it and none of its own back. The joined take is the audio
      // the whole take's reviewers heard: it gets their approvals back, and
      // the first half's are kept with this undo, for a Redo.
      const cutPair = RECORDED_CUT_PAIR_SQL
      const cutPairBinds = recordedCutPairBinds(uncutEvent, p.audioId, p.pieceAudioId)
      const votesGate = cutPair
      const votesGateBinds = cutPairBinds
      // Finding 12: the live write's archive only, never a rebuild's (see the cut).
      if (!opts?.rebuild) {
        stmts.push(cutVoteArchiveStmt(db, uncutEvent, { pieceId: p.pieceAudioId, audioId: p.audioId, kind: 'first', gate: votesGate, gateBinds: votesGateBinds }))
      }
      stmts.push(
        db
          .prepare(
            `DELETE FROM cell_audio_validators
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?
                AND ${votesGate}`,
          )
          .bind(event.projectId, event.fileId, event.cellId, p.audioId, ...votesGateBinds),
      )
      stmts.push(cutVoteRestoreStmt(db, uncutEvent, { pieceId: p.pieceAudioId, audioId: p.audioId, kind: 'whole', gate: votesGate, gateBinds: votesGateBinds }))
      // Finding 7 (same review): and the volume and fades it had before the
      // cut, kept with the same archive (AQU-2494 moves the fade-out to the
      // second piece, so the first piece's level is not the take's). A cut
      // that kept none leaves the level as it is.
      stmts.push(cutLevelRestoreStmt(db, uncutEvent, { pieceId: p.pieceAudioId, audioId: p.audioId, kind: 'whole', gate: cutPair, gateBinds: cutPairBinds }))
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET deleted = 1, selected = 0, deleted_ts = CASE WHEN deleted = 1 THEN deleted_ts ELSE ? END
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?
                AND ${cutPair}`,
          )
          .bind(event.serverTs, event.projectId, event.fileId, event.cellId, p.pieceAudioId, ...cutPairBinds),
      )
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET trim_start_ms = ?, trim_end_ms = ?
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?
                AND ${cutPair}`,
          )
          .bind(p.trimStartMs ?? null, p.trimEndMs ?? null, event.projectId, event.fileId, event.cellId, p.audioId, ...cutPairBinds),
      )
      if (p.rename) {
        stmts.push(
          db
            .prepare(
              `UPDATE cell_audio SET label = ?
                WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?
                  AND ${cutPair}`,
            )
            .bind(p.rename.label ?? null, event.projectId, event.fileId, event.cellId, p.audioId, ...cutPairBinds),
        )
      }
      stmts.push(audioValidatorCountRecomputeStmt(db, event.projectId, event.fileId, event.cellId, p.audioId))
      return ['cell_audio', 'cell_audio_validators']
    }

    case 'cell.link.set': {
      // One edge between a subtitle cell (the envelope) and an audio cue (the
      // payload). The ENDPOINTS are the primary key, so this is idempotent by
      // construction: re-delivering an event, or replaying the whole log,
      // lands on the same row rather than accumulating duplicates.
      //
      // `linked` is PLAIN-ASSIGNED, and that is correct here precisely because
      // the payload always states it — do not "fix" this to COALESCE. An
      // unlink is a tombstone (linked = 0) rather than a deleted row so that a
      // later replay of the auto-linker's own event cannot resurrect an edge a
      // person deliberately removed.
      //
      // `created_ts` is NOT overwritten: it records when the edge first
      // appeared, which survives every later toggle of the same pair.
      const p = event.payload as EventPayloads['cell.link.set']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.link.set event ${event.id} is missing fileId or cellId`)
      }
      stmts.push(
        db
          .prepare(
            `INSERT INTO cell_links (
              project_id, kind, from_file_id, from_cell_id, to_file_id, to_cell_id,
              linked, origin, confidence, event_id, created_ts
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(project_id, kind, from_file_id, from_cell_id, to_file_id, to_cell_id)
            DO UPDATE SET
              linked     = excluded.linked,
              origin     = excluded.origin,
              confidence = excluded.confidence,
              event_id   = excluded.event_id`,
          )
          .bind(
            event.projectId,
            p.kind,
            event.fileId,
            event.cellId,
            p.toFileId,
            p.toCellId,
            p.linked ? 1 : 0,
            p.origin,
            p.confidence ?? null,
            event.id,
            event.serverTs,
          ),
      )
      return ['cell_links']
    }

    case 'cell.audio.measure': {
      // Duration backfill for takes that predate duration capture. COALESCE
      // makes it fill-only: a row that already knows its length keeps it, so
      // replays and races with a genuine re-attach are no-ops. Selection,
      // url, slot, trims, timings: untouched by design (the attach UPSERT
      // re-selects and plain-assigns trims — exactly what a backfill of an
      // arbitrary, possibly non-selected take must never do).
      const p = event.payload as EventPayloads['cell.audio.measure']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.audio.measure event ${event.id} is missing fileId or cellId`)
      }
      // AQU-2664: a reading may come without a known length; a missing or
      // zero duration stores nothing (fill-only, a 0 would stay for good).
      if (typeof p.durationMs === 'number' && p.durationMs > 0) {
        stmts.push(
          db
            .prepare(
              `UPDATE cell_audio SET duration_ms = COALESCE(duration_ms, ?)
                WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?`,
            )
            .bind(p.durationMs, event.projectId, event.fileId, event.cellId, p.audioId),
        )
      }
      // AQU-2664: the loudness and true peak of the take's WINDOW of the
      // recording, both or neither, with the window they measured. The same
      // window again is a no-op (a replay, a second device); another window
      // (the take was cut or trimmed since) replaces the old reading.
      if (p.loudnessLufs !== undefined || p.truePeakDb !== undefined) {
        const ok = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
        const okMs = (v: unknown) => v == null || ok(v)
        if (!ok(p.loudnessLufs) || !ok(p.truePeakDb) || !okMs(p.loudnessFromMs) || !okMs(p.loudnessToMs)) {
          throw new Error(`cell.audio.measure event ${event.id} has a malformed loudness reading`)
        }
        const from = p.loudnessFromMs == null ? null : Math.round(p.loudnessFromMs)
        const to = p.loudnessToMs == null ? null : Math.round(p.loudnessToMs)
        stmts.push(
          db
            .prepare(
              `UPDATE cell_audio SET loudness_lufs = ?, true_peak_db = ?, loudness_from_ms = ?, loudness_to_ms = ?
                WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?
                  AND (loudness_lufs IS NULL
                       OR loudness_from_ms IS DISTINCT FROM ?::bigint
                       OR loudness_to_ms IS DISTINCT FROM ?::bigint)`,
            )
            .bind(p.loudnessLufs, p.truePeakDb, from, to, event.projectId, event.fileId, event.cellId, p.audioId, from, to),
        )
      }
      return ['cell_audio']
    }

    case 'cell.audio.remove': {
      const p = event.payload as EventPayloads['cell.audio.remove']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      // Soft-delete + deselect. The next live clip is NOT auto-promoted; the
      // client emits an explicit cell.audio.select to switch.
      // `deleted_ts` (slice 0): when it was removed, so the R2 sweep keeps its
      // audio for REMOVED_AUDIO_KEEP_MS and Undo (a select, which un-deletes)
      // brings back a take that still plays. Removing it again keeps the
      // first time. The event's server time, so a rebuild writes the same.
      stmts.push(
        db
          .prepare(
            `UPDATE cell_audio SET deleted = 1, selected = 0, deleted_ts = CASE WHEN deleted = 1 THEN deleted_ts ELSE ? END
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?`,
          )
          .bind(event.serverTs, event.projectId, event.fileId, event.cellId, p.audioId),
      )
      return ['cell_audio']
    }

    case 'cell.attachment.add': {
      // AQU-777. The R2 object is already written by the time this lands (the
      // client PUTs the bytes, then emits), so the row it inserts always points
      // at something readable.
      const p = event.payload as EventPayloads['cell.attachment.add']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      stmts.push(
        db
          .prepare(
            // PROJECT-SCOPED conflict target, per the AQU-1296 lesson on
            // `comments`: a per-project id conflicted on globally means the
            // first project to claim it owns the only row that can exist.
            // Same-project replay stays a no-op, which is what makes a
            // re-delivered outbox event harmless.
            `INSERT INTO cell_attachments (
              project_id, attachment_id, file_id, cell_id, object_name, name,
              mime_type, size_bytes, author_id, author_label, created_at,
              deleted_at, event_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
            ON CONFLICT(project_id, attachment_id) DO NOTHING`,
          )
          .bind(
            event.projectId,
            p.attachmentId,
            event.fileId,
            event.cellId,
            p.objectName,
            p.name,
            p.mimeType ?? null,
            p.sizeBytes ?? null,
            event.author,
            event.author,
            event.serverTs,
            event.id,
          ),
      )
      return ['cell_attachments']
    }

    case 'cell.attachment.remove': {
      // Soft-delete, matching `comment.delete` and `cell.audio.remove`: the row
      // survives so the removal replays from the log and the R2 key stays
      // discoverable for a later orphan sweep.
      //
      // NO author gate, deliberately — unlike comment.delete, which pairs a
      // self floor with a higher foreign one. An attachment is shared working
      // context for the cell, not someone's utterance: AQU-777 asks for it to
      // be removable by "a user with edit access to the project", and a
      // contributor who cannot clear a teammate's wrong screenshot off a cell
      // is stuck. CONTRIBUTOR (role-policy.ts) is the whole bar.
      const p = event.payload as EventPayloads['cell.attachment.remove']
      stmts.push(
        db
          .prepare(
            `UPDATE cell_attachments SET deleted_at = ?
              WHERE project_id = ? AND attachment_id = ? AND deleted_at IS NULL`,
          )
          .bind(event.serverTs, event.projectId, p.attachmentId),
      )
      return ['cell_attachments']
    }

    case 'cell.audio.validate':
    case 'cell.audio.unvalidate': {
      // AQU-490: one vote per person per TAKE, counted against the project's
      // threshold when somebody reads — the same shape as the text-side
      // cell.validate, and for the same reason: a boolean could not say "this
      // project needs two reviewers", and a stamped boolean goes stale the
      // moment the threshold moves or the projection is rebuilt.
      //
      // The vote is keyed by audio_id, so re-recording (which attaches and
      // selects a NEW take) leaves the old take's votes intact but no longer
      // counted — every rollup reads the cell's SELECTED takes, so the cell
      // drops back to needing validation until the new one earns its own.
      const p = event.payload as EventPayloads['cell.audio.validate']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      if (event.kind === 'cell.audio.validate') {
        // Presence IS the vote (no is_active column), so a repeat validate is
        // an upsert that only moves the timestamp forward. The decided_ts
        // guard keeps an out-of-order replay from winding it back.
        stmts.push(
          db
            .prepare(
              // AQU-1591: `lane_id` is read off the TAKE, never off the voter.
              // A take lives in one lane, so its votes do too — and taking it
              // from the event's own `targetLang` would put a maintainer's vote
              // in whichever lane they happened to be looking at, which is not
              // a fact about the take. NULL while the take itself is
              // un-backfilled (AQU-1616); the SET below fills it on the next
              // vote once the take has one.
              //
              // AQU-2733: `auto` is the vote's own marker, true only when the
              // recorder's app cast it for a fresh take. A newer vote replaces
              // it, so a clicked approval (no marker) clears it. Older clients
              // never send it, so their votes count as a person's.
              `INSERT INTO cell_audio_validators (
                 project_id, file_id, cell_id, audio_id, username, decided_ts, lane_id, auto
               ) VALUES (?, ?, ?, ?, ?, ?, (
                 SELECT lane_id FROM cell_audio
                  WHERE project_id = ? AND file_id = ? AND cell_id = ? AND audio_id = ?
               ), ?)
               ON CONFLICT(project_id, file_id, cell_id, audio_id, username)
               DO UPDATE SET decided_ts = excluded.decided_ts,
                             lane_id = COALESCE(excluded.lane_id, cell_audio_validators.lane_id),
                             auto = excluded.auto
                 WHERE excluded.decided_ts > cell_audio_validators.decided_ts`,
            )
            .bind(
              event.projectId,
              event.fileId,
              event.cellId,
              p.audioId,
              event.author,
              event.serverTs,
              event.projectId,
              event.fileId,
              event.cellId,
              p.audioId,
              p.auto === true,
            ),
        )
      } else {
        // A maintainer may strip somebody else's vote by naming them; anyone
        // else removes their own. The role gate lives in route.ts — by the
        // time an event reaches the projection the question is settled.
        const up = event.payload as EventPayloads['cell.audio.unvalidate']
        const targetUsername =
          typeof up.targetUsername === 'string' && up.targetUsername.trim()
            ? up.targetUsername.trim()
            : event.author
        stmts.push(
          db
            .prepare(
              `DELETE FROM cell_audio_validators
                WHERE project_id = ? AND file_id = ? AND cell_id = ?
                  AND audio_id = ? AND username = ?`,
            )
            .bind(event.projectId, event.fileId, event.cellId, p.audioId, targetUsername),
        )
      }
      // Re-derive the take's count from the table rather than incrementing it,
      // so a replay is idempotent — the same reason cells.endorsement_count is
      // a COUNT and not a running total.
      stmts.push(audioValidatorCountRecomputeStmt(db, event.projectId, event.fileId, event.cellId, p.audioId))
      return ['cell_audio', 'cell_audio_validators']
    }
    case 'file.create': {
      const p = event.payload as EventPayloads['file.create']
      if (!event.fileId) {
        throw new Error(`file.create event ${event.id} is missing fileId`)
      }
      // Counters left at zero on first insert and untouched on conflict —
      // cell commit projections maintain those. Post-0012 schema: file_type
      // collapsed into role/kind; languages live in meta (JSON); event_id is
      // this file.create's id (NOT NULL AD-2 chain head).
      const langMeta: Record<string, unknown> = p.projectionMeta
        ? { ...p.projectionMeta }
        : {}
      // AQU-1596: stored as the file's *declared* languages (import
      // information), not as the lane's language. Payload names are history.
      assignDeclaredLanguages(langMeta, p.sourceLanguage, p.targetLanguage)
      if (p.sourceTextDirection) langMeta.sourceTextDirection = p.sourceTextDirection
      if (p.targetTextDirection) langMeta.targetTextDirection = p.targetTextDirection
      // Timeline-segment-model: the file's order lens lives in meta (JSON),
      // alongside languages — no files-table column needed.
      if (p.orderedBy) langMeta.orderedBy = p.orderedBy
      if (p.importManifest) langMeta.aquillaImport = p.importManifest
      if (p.r2Key) langMeta.r2Key = p.r2Key
      if (p.importFormat) langMeta.importFormat = p.importFormat
      if (p.parserVersion) langMeta.parserVersion = p.parserVersion
      const corpusMarker = usableCorpusMarker(p.corpusMarker)
      if (corpusMarker) langMeta.corpusMarker = corpusMarker
      // Smart Extensions apiRev 7: an invalid blob is dropped, never stored.
      if (p.extension !== undefined && p.extension !== null) {
        const ext = parseFileExtension(p.extension)
        if (ext.ok) langMeta.extension = ext.value
      }
      stmts.push(
        db
          .prepare(
            `INSERT INTO files (
              id, project_id, name,
              role, kind, book_code, source_file_id, anchor_file_id,
              event_id,
              cell_count, approved_count, word_count, last_edit_at,
              created_by, created_at, updated_at,
              meta
            ) VALUES (
              ?, ?, ?,
              ?, ?, ?, ?, ?,
              ?,
              0, 0, 0, NULL,
              ?, (extract(epoch from now()) * 1000)::bigint, (extract(epoch from now()) * 1000)::bigint,
              ?
            )
            ON CONFLICT(id) DO UPDATE SET
              name = excluded.name,
              role = excluded.role,
              kind = excluded.kind,
              book_code = excluded.book_code,
              source_file_id = excluded.source_file_id,
              anchor_file_id = excluded.anchor_file_id,
              event_id = excluded.event_id,
              meta = excluded.meta,
              updated_at = (extract(epoch from now()) * 1000)::bigint
            WHERE files.project_id = excluded.project_id`,
          )
          .bind(
            event.fileId,
            event.projectId,
            p.name,
            p.role ?? null,
            p.kind ?? p.fileType ?? null,
            p.bookCode ?? null,
            p.sourceFileId ?? null,
            p.anchorFileId ?? null,
            event.id,
            event.author,
            JSON.stringify(langMeta),
          ),
      )
      return ['files']
    }

    case 'file.rename': {
      const p = event.payload as EventPayloads['file.rename']
      if (!event.fileId) {
        throw new Error(`file.rename event ${event.id} is missing fileId`)
      }
      // Replay-safe label update: new name + AD-2 chain head. Mirrors
      // handlers/file-rename.ts (the live dispatch path). Structural columns,
      // language meta, and counters are intentionally left untouched.
      stmts.push(
        db
          .prepare(
            `UPDATE files
                SET name = ?, event_id = ?, updated_at = (extract(epoch from now()) * 1000)::bigint
              WHERE id = ? AND project_id = ?`,
          )
          .bind(p.name, event.id, event.fileId, event.projectId),
      )
      return ['files']
    }

    case 'file.delete': {
      // AQU-272: replay-safe soft-delete tombstone. Mirrors handlers/file-delete-restore.ts.
      // Idempotent on double-delete (WHERE deleted_at IS NULL).
      if (!event.fileId) {
        throw new Error(`file.delete event ${event.id} is missing fileId`)
      }
      stmts.push(
        db
          .prepare(
            `UPDATE files
                SET deleted_at = ?, updated_at = (extract(epoch from now()) * 1000)::bigint
              WHERE id = ? AND project_id = ? AND deleted_at IS NULL`,
          )
          .bind(event.serverTs, event.fileId, event.projectId),
      )
      return ['files']
    }

    case 'file.restore': {
      // AQU-272: replay-safe restore. Mirrors handlers/file-delete-restore.ts.
      // Idempotent on double-restore (WHERE deleted_at IS NOT NULL).
      if (!event.fileId) {
        throw new Error(`file.restore event ${event.id} is missing fileId`)
      }
      const insertedSeq = opts?.importPublicationSeq
      const guard = insertedSeq === undefined ? '' : ` AND EXISTS (
        SELECT 1 FROM events WHERE id = ? AND project_id = ? AND file_id = ?
          AND kind = 'file.restore' AND server_seq = ?
      )`
      const guardBinds = insertedSeq === undefined
        ? [] : [event.id, event.projectId, event.fileId, insertedSeq]
      stmts.push(
        db
          .prepare(
            `UPDATE files
                SET deleted_at = NULL, updated_at = (extract(epoch from now()) * 1000)::bigint
              WHERE id = ? AND project_id = ? AND deleted_at IS NOT NULL${guard}`,
          )
          .bind(event.fileId, event.projectId, ...guardBinds),
      )
      return ['files']
    }

    // ── Terminology concepts (AQU-1006 follow-up) ───────────────────────
    //
    // Every case here writes ONE concept, named by `conceptId` in the payload.
    // That is the whole reason these events exist: the settings blob they
    // replace could only express "here is the entire termbase", so a writer
    // working from a stale array silently deleted everyone else's entries.
    // No statement below may ever widen to `WHERE project_id = ?` alone.
    case 'term.create': {
      const p = event.payload as EventPayloads['term.create']
      stmts.push(
        db
          .prepare(
            // ON CONFLICT DO NOTHING, matching comment.create: the concept id
            // is client-minted, so a retried outbox flush or a rebuild replay
            // is an idempotent no-op rather than a duplicate concept.
            `INSERT INTO concepts (
              concept_id, project_id, source_term, renderings, notes,
              status, case_sensitive, match_options, external_ids, pronunciation, created_by, created_at, updated_at, deleted_at
            ) VALUES (?, ?, ?, ${STAMP_RENDERINGS_SQL}, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?, ?, ?, NULL)
            ON CONFLICT(concept_id) DO NOTHING`,
          )
          .bind(
            p.conceptId,
            event.projectId,
            p.sourceTerm,
            JSON.stringify(p.renderings ?? []),
            event.projectId,
            p.notes ?? null,
            p.status,
            p.caseSensitive ? 1 : 0,
            p.match === undefined ? null : JSON.stringify(p.match),
            createExternalIdsJson(p.externalIds),
            createPronunciationJson(p.pronunciation),
            event.author,
            event.serverTs,
            event.serverTs,
          ),
      )
      return ['concepts']
    }

    case 'term.update': {
      const p = event.payload as EventPayloads['term.update']
      // COALESCE-per-column, not a whole-row UPDATE. An absent payload key
      // leaves that column alone, so two people editing different fields of
      // the same concept both survive — the per-field analogue of why this
      // table exists at all. `renderings` is the deliberate exception: a
      // rendering list has no per-item identity to merge on, so it replaces
      // wholesale when present and is left untouched when absent.
      // Absent renderings bind a single NULL into COALESCE so the column is
      // left alone. Present renderings are stamped; that expression is never
      // NULL (an empty list becomes '[]'), so it replaces the column.
      const renderingsSql = p.renderings === undefined
        ? 'COALESCE(?::text::jsonb, renderings)'
        : STAMP_RENDERINGS_SQL
      const renderingBinds = p.renderings === undefined
        ? [null]
        : [JSON.stringify(p.renderings), event.projectId]
      stmts.push(
        db
          .prepare(
            `UPDATE concepts SET
               source_term    = COALESCE(?, source_term),
               renderings     = ${renderingsSql},
               notes          = COALESCE(?, notes),
               case_sensitive = COALESCE(?, case_sensitive),
               match_options  = COALESCE(?::text::jsonb, match_options),
               external_ids   = COALESCE(?::text::jsonb, external_ids),
               pronunciation  = COALESCE(?::text::jsonb, pronunciation),
               updated_at     = ?
             WHERE concept_id = ? AND project_id = ? AND deleted_at IS NULL`,
          )
          .bind(
            p.sourceTerm ?? null,
            ...renderingBinds,
            p.notes ?? null,
            p.caseSensitive === undefined ? null : p.caseSensitive ? 1 : 0,
            p.match === undefined ? null : JSON.stringify(p.match),
            updateExternalIdsJson(p.externalIds),
            updatePronunciationJson(p.pronunciation),
            event.serverTs,
            p.conceptId,
            event.projectId,
          ),
      )
      return ['concepts']
    }

    case 'term.delete': {
      const p = event.payload as EventPayloads['term.delete']
      // Soft-delete. The concept stays for the audit trail; the read route and
      // the partial index both filter on deleted_at IS NULL.
      stmts.push(
        db
          .prepare(
            `UPDATE concepts SET deleted_at = ?, updated_at = ?
             WHERE concept_id = ? AND project_id = ? AND deleted_at IS NULL`,
          )
          .bind(event.serverTs, event.serverTs, p.conceptId, event.projectId),
      )
      return ['concepts']
    }

    case 'term.approve': {
      const p = event.payload as EventPayloads['term.approve']
      // Only a draft is promotable. Guarding on status here (rather than
      // setting 'active' unconditionally) means an approve that races a
      // reject cannot resurrect a deprecated concept.
      stmts.push(
        db
          .prepare(
            `UPDATE concepts SET status = 'active', updated_at = ?
             WHERE concept_id = ? AND project_id = ?
               AND status IN ('draft', 'deprecated') AND deleted_at IS NULL`,
          )
          .bind(event.serverTs, p.conceptId, event.projectId),
      )
      return ['concepts']
    }

    case 'term.reject': {
      const p = event.payload as EventPayloads['term.reject']
      if (p.mode === 'deprecate') {
        stmts.push(
          db
            .prepare(
              `UPDATE concepts SET status = 'deprecated', updated_at = ?
               WHERE concept_id = ? AND project_id = ? AND deleted_at IS NULL`,
            )
            .bind(event.serverTs, p.conceptId, event.projectId),
        )
      } else {
        stmts.push(
          db
            .prepare(
              `UPDATE concepts SET deleted_at = ?, updated_at = ?
               WHERE concept_id = ? AND project_id = ? AND deleted_at IS NULL`,
            )
            .bind(event.serverTs, event.serverTs, p.conceptId, event.projectId),
        )
      }
      return ['concepts']
    }

    case 'comment.create': {
      const p = event.payload as EventPayloads['comment.create']
      const scope: CommentScope = p.scope
      const scopeKind = scope.kind
      const fileId = scopeKind === 'cell' ? scope.fileId : scopeKind === 'file' ? scope.fileId : null
      const cellId = scopeKind === 'cell' ? scope.cellId : null
      // AQU-1233: author_id is always the human the credential was minted by —
      // permissions, foreign-comment floors and "my comments" filters all key
      // on it. The agent marker rides author_label, which is what the comments
      // UI renders (`authorLabel ?? authorId`), so a reviewer sees who is
      // answering AND that a tool typed it.
      const authorLabel = commentAuthorLabel(event.author, p.viaAgent)
      stmts.push(
        db
          .prepare(
            // AQU-692: created_for_translated stores the target-text snapshot
            // captured on the client at thread-creation time. Null for replies,
            // non-cell scopes, and legacy events that predate the field.
            //
            // AQU-1296: the conflict target is the PROJECT-SCOPED key. Comment
            // ids collide across projects (the importer leaves
            // `payload.commentId` as the raw legacy id), and conflicting on
            // `comment_id` alone meant the first project to claim an id owned
            // the only row that could exist — every later project's insert was
            // dropped in silence. Same-project replay is still a no-op, which
            // is what the deterministic commentCreateEventId design relies on.
            `INSERT INTO comments (
              comment_id, project_id, scope_kind, file_id, cell_id,
              parent_comment_id, body, resolved, author_id, author_label,
              created_at, updated_at, deleted_at, created_for_translated
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, ?)
            ON CONFLICT(project_id, comment_id) DO NOTHING`,
          )
          .bind(
            p.commentId,
            event.projectId,
            scopeKind,
            fileId,
            cellId,
            p.parentCommentId,
            p.body,
            event.author,
            authorLabel,
            event.serverTs,
            event.serverTs,
            p.createdForTranslated ?? null,
          ),
      )
      return ['comments']
    }

    case 'comment.edit': {
      const p = event.payload as EventPayloads['comment.edit']
      // Self path: author_id check restricts edit to own comment.
      // Maintainer+ foreign path: author_id check dropped so they can edit
      //   any comment. The route layer has already rejected the event if the
      //   caller is not the author AND does not have maintainer(600)+ role.
      //
      // AQU-1296: `project_id` is part of the match on BOTH paths. Comment ids
      // are only unique within a project, so matching on `comment_id` alone let
      // an edit in project A rewrite project B's same-id row.
      const isMaintainer = (event.callerRole ?? 0) >= ROLE.MAINTAINER
      if (isMaintainer) {
        stmts.push(
          db
            .prepare(
              `UPDATE comments SET body = ?, updated_at = ?
               WHERE project_id = ? AND comment_id = ? AND deleted_at IS NULL`,
            )
            .bind(p.body, event.serverTs, event.projectId, p.commentId),
        )
      } else {
        stmts.push(
          db
            .prepare(
              `UPDATE comments SET body = ?, updated_at = ?
               WHERE project_id = ? AND comment_id = ? AND author_id = ? AND deleted_at IS NULL`,
            )
            .bind(p.body, event.serverTs, event.projectId, p.commentId, event.author),
        )
      }
      return ['comments']
    }

    case 'comment.delete': {
      const p = event.payload as EventPayloads['comment.delete']
      // Soft-delete: preserve the row so threads remain navigable.
      // Body cleared; deleted_at set. UI renders "[deleted]".
      // Maintainer+ foreign path: author_id check dropped (same logic as edit).
      // AQU-1296: project-scoped on both paths, as comment.edit above.
      const isMaintainer = (event.callerRole ?? 0) >= ROLE.MAINTAINER
      if (isMaintainer) {
        stmts.push(
          db
            .prepare(
              `UPDATE comments SET body = '', deleted_at = ?, updated_at = ?
               WHERE project_id = ? AND comment_id = ? AND deleted_at IS NULL`,
            )
            .bind(event.serverTs, event.serverTs, event.projectId, p.commentId),
        )
      } else {
        stmts.push(
          db
            .prepare(
              `UPDATE comments SET body = '', deleted_at = ?, updated_at = ?
               WHERE project_id = ? AND comment_id = ? AND author_id = ? AND deleted_at IS NULL`,
            )
            .bind(event.serverTs, event.serverTs, event.projectId, p.commentId, event.author),
        )
      }
      return ['comments']
    }

    case 'comment.resolve': {
      const p = event.payload as EventPayloads['comment.resolve']
      // Only resolve top-level comments (parent_comment_id IS NULL).
      // Server noops on a reply id per spec.
      //
      // Self path: comment author resolves their own thread — commenter(200)+.
      // Foreign path: resolving someone else's thread — contributor(400)+
      //   (AQU-999; edit/delete stay at maintainer(600)).
      //   The route layer rejects the event before it reaches here when the
      //   caller is not the comment author and is below that floor. The
      //   projection logic is the same either way (no author filter on resolve
      //   — ownership was already enforced upstream).
      //
      // AQU-1296: project-scoped — resolving a thread in project A must not
      // flip project B's same-id thread.
      stmts.push(
        db
          .prepare(
            `UPDATE comments SET resolved = ?, updated_at = ?
             WHERE project_id = ? AND comment_id = ?
               AND parent_comment_id IS NULL AND deleted_at IS NULL`,
          )
          .bind(p.resolved ? 1 : 0, event.serverTs, event.projectId, p.commentId),
      )
      return ['comments']
    }

    case 'cell.backtranslation.set': {
      // Non-chain-mutating: does NOT move cells.event_id, does NOT touch
      // cell_validators or endorsement_count. Upserts into cell_backtranslations,
      // keying the latest BT per (project_id, file_id, cell_id). Historical BTs
      // are queryable via the target_event_id key.
      //
      // AQU-1589: lane_id is the event's lane (laneOfBacktranslationEvent).
      // Absent/'' resolves to legacy_tag ''. COALESCE so a later write that
      // cannot see the lane does not wipe an id already stored.
      const p = event.payload as EventPayloads['cell.backtranslation.set']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      const lane = laneOfBacktranslationEvent(p)
      stmts.push(
        db
          .prepare(
            `INSERT INTO cell_backtranslations (
              project_id, file_id, cell_id, target_event_id,
              bt_text, bt_html, polished, author, event_id, server_seq, created_at,
              lane_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${laneIdResolveSql('target')})
            ON CONFLICT(project_id, file_id, cell_id, target_event_id) DO UPDATE SET
              bt_text     = excluded.bt_text,
              bt_html     = excluded.bt_html,
              polished    = excluded.polished,
              author      = excluded.author,
              event_id    = excluded.event_id,
              server_seq  = excluded.server_seq,
              created_at  = excluded.created_at,
              lane_id     = COALESCE(excluded.lane_id, cell_backtranslations.lane_id)`,
          )
          .bind(
            event.projectId,
            event.fileId,
            event.cellId,
            p.targetEventId,
            p.btText,
            p.btHtml ?? null,
            p.polished ? 1 : 0,
            event.author,
            event.id,
            event.serverSeq ?? null,
            event.serverTs,
            ...laneIdResolveBinds('target', event.projectId, lane),
          ),
      )
      return ['cell_backtranslations']
    }

    case 'cell.gloss.set': {
      // AQU-1408 §1. Non-chain-mutating, exactly like the back-translation
      // above: does NOT move cells.event_id, does NOT touch cell_validators or
      // endorsement_count. Keyed by the target commit the gloss reads, so a
      // later edit of that cell leaves this row addressable as the reading of
      // the commit it actually described rather than silently re-pointing.
      //
      // An empty `glossText` is a real write, not a no-op: it is how a
      // contributor withdraws a correction and asks for the computed gloss
      // back. The read route returns it and the client treats "" as absent, so
      // deleting the row here would make an un-correction invisible to every
      // other member until they reloaded.
      const p = event.payload as EventPayloads['cell.gloss.set']
      if (!event.fileId || !event.cellId) {
        throw new Error(`${event.kind} event ${event.id} is missing fileId or cellId`)
      }
      const lane = laneOfGlossEvent(p)
      stmts.push(
        db
          .prepare(
            `INSERT INTO cell_glosses (
              project_id, file_id, cell_id, target_event_id,
              gloss_text, author, event_id, server_seq, created_at, lane_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${laneIdResolveSql('target')})
            ON CONFLICT(project_id, file_id, cell_id, target_event_id) DO UPDATE SET
              gloss_text  = excluded.gloss_text,
              author      = excluded.author,
              event_id    = excluded.event_id,
              server_seq  = excluded.server_seq,
              created_at  = excluded.created_at,
              lane_id     = COALESCE(excluded.lane_id, cell_glosses.lane_id)`,
          )
          .bind(
            event.projectId,
            event.fileId,
            event.cellId,
            p.targetEventId,
            p.glossText,
            event.author,
            event.id,
            event.serverSeq ?? null,
            event.serverTs,
            ...laneIdResolveBinds('target', event.projectId, lane),
          ),
      )
      return ['cell_glosses']
    }

    case 'assignment.create':
    case 'assignment.reassign':
    case 'assignment.unassign': {
      // Assignment projection is built directly in handlers/assignment-events.ts
      // because it needs claims.userId for `created_by` (an INTEGER matching
      // assignee_user_id), which PersistedEvent does not carry — it only has
      // `author` (username). These kinds route to handleAssignmentEvent and
      // never reach this projector; this case exists only for exhaustiveness.
      throw new Error(
        `buildEventProjectionStmts: ${event.kind} is projected by handleAssignmentEvent, not here (event id: ${event.id})`,
      )
    }

    case 'project.link-source': {
      // AD-9: no sync-worker projection needed — projects.source_project_id
      // is owned by auth-worker. dispatch.ts handles this kind directly and
      // never calls buildEventProjectionStmts for it; this case is here for
      // TypeScript exhaustiveness only.
      throw new Error(
        `buildEventProjectionStmts: project.link-source is handled by dispatch.ts, not here (event id: ${event.id})`,
      )
    }

    case 'cast.assign': {
      // AQU-438: non-chain-mutating label assignment. Merges cast_name into
      // cells.metadata JSONB without touching value, event_id, or validated.
      // Applies to the SOURCE-side row (the cell's canonical reference lives
      // on the source side); the same cell_id lookup works for both sides.
      // AQU-439: also updates camera_state column when cameraState is present
      // in the payload, so angle-embedded labels are split cleanly on import.
      const p = event.payload as EventPayloads['cast.assign']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cast.assign event ${event.id} is missing fileId or cellId`)
      }
      if (p.castName !== null && p.castName !== undefined) {
        // Merge into existing JSONB, preserving other metadata keys.
        stmts.push(
          db
            .prepare(
              `UPDATE cells
               SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('cast_name', ?::text)
               WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
            )
            .bind(p.castName, event.projectId, event.fileId, event.cellId),
        )
      } else {
        // Null castName = clear the label.
        stmts.push(
          db
            .prepare(
              `UPDATE cells
               SET metadata = CASE
                 WHEN metadata IS NULL THEN NULL
                 ELSE metadata - 'cast_name'
               END
               WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
            )
            .bind(event.projectId, event.fileId, event.cellId),
        )
      }
      // AQU-646: the client's own line number for this row, merged into the
      // same JSONB bucket as cast_name. A SEPARATE statement rather than one
      // combined jsonb_build_object, because the two fields arrive
      // independently — an import that has a name but no line number must not
      // write a null over an existing one, and per-key merges commute, so a
      // concurrent cast.assign cannot clobber this either.
      if (p.lineNumber !== undefined && p.lineNumber !== null) {
        stmts.push(
          db
            .prepare(
              `UPDATE cells
               SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('line_number', ?::text)
               WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
            )
            .bind(p.lineNumber, event.projectId, event.fileId, event.cellId),
        )
      } else if (p.lineNumber === null) {
        stmts.push(
          db
            .prepare(
              `UPDATE cells
               SET metadata = CASE
                 WHEN metadata IS NULL THEN NULL
                 ELSE metadata - 'line_number'
               END
               WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
            )
            .bind(event.projectId, event.fileId, event.cellId),
        )
      }
      // AQU-439: optionally update camera_state when the payload carries it.
      // Null clears the column; undefined = not provided = no-op.
      if (p.cameraState !== undefined) {
        stmts.push(
          db
            .prepare(
              `UPDATE cells
               SET camera_state = ?
               WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
            )
            .bind(p.cameraState, event.projectId, event.fileId, event.cellId),
        )
      }
      return ['cells']
    }

    case 'cell.label.set': {
      // AQU-2408: a hand-typed label on a cell — docs/decisions/0007. The same
      // per-key JSONB merge discipline as cast.assign: writes ONE key
      // (`cellLabel`) on the SOURCE row, touches neither value nor event_id nor
      // validated, and commutes with every other metadata write. Null or a
      // blank string removes the key. The key is the one legacy Codex
      // notebooks already carry, so the editor's corner label and scoped
      // search read a typed label and a migrated one the same way.
      const p = event.payload as EventPayloads['cell.label.set']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.label.set event ${event.id} is missing fileId or cellId`)
      }
      const label = typeof p.label === 'string' ? p.label.trim() : ''
      if (label !== '') {
        stmts.push(
          db
            .prepare(
              `UPDATE cells
               SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('cellLabel', ?::text)
               WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
            )
            .bind(label, event.projectId, event.fileId, event.cellId),
        )
      } else {
        stmts.push(
          db
            .prepare(
              `UPDATE cells
               SET metadata = CASE
                 WHEN metadata IS NULL THEN NULL
                 ELSE metadata - 'cellLabel'
               END
               WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
            )
            .bind(event.projectId, event.fileId, event.cellId),
        )
      }
      return ['cells']
    }

    case 'cell.lane.retime': {
      // AQU-646 round 6: per-LANE presentation timing, stored as metadata keys
      // on the source-side row (same JSONB merge discipline as cast.assign —
      // per-key merges commute, so concurrent cast/lane writes can't clobber
      // each other). The cell's start_ms/end_ms (the frozen source split) is
      // NEVER touched here. Per key: number sets, null clears (reset to the
      // default = follow the source split / section start), undefined no-ops.
      const p = event.payload as EventPayloads['cell.lane.retime']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.lane.retime event ${event.id} is missing fileId or cellId`)
      }
      const laneKeys: Array<[key: string, value: number | null | undefined]> = [
        ['subtitle_start_ms', p.subtitleStartMs],
        ['subtitle_end_ms', p.subtitleEndMs],
        ['target_offset_ms', p.targetOffsetMs],
        ['target_start_ms', p.targetStartMs],
      ]
      for (const [key, value] of laneKeys) {
        if (value === undefined) continue
        if (typeof value === 'number' && Number.isFinite(value)) {
          stmts.push(
            db
              .prepare(
                `UPDATE cells
                 SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('${key}', ?::bigint)
                 WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
              )
              .bind(Math.round(value), event.projectId, event.fileId, event.cellId),
          )
        } else if (value === null) {
          stmts.push(
            db
              .prepare(
                `UPDATE cells
                 SET metadata = CASE
                   WHEN metadata IS NULL THEN NULL
                   ELSE metadata - '${key}'
                 END
                 WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
              )
              .bind(event.projectId, event.fileId, event.cellId),
          )
        }
        // Non-number, non-null values (corrupt replay data) are skipped.
      }
      // AQU-2432 (Sam, Nov 9): an unrecorded line's ROOM following the
      // recordings — how long the line lasts while it has no take, made
      // smaller than its natural length by dragging the next take earlier
      // against it. It is the LINE's (nothing is stored on the dragged take),
      // and it is PER LANGUAGE, because whether a line is recorded is: so the
      // key carries the language the event names — plain for the default one,
      // `recordings_room_ms:<tag>` for any other. The same per-key merge as
      // the keys above, so two people closing two lines' rooms, or a room and
      // a subtitle span, never clobber each other. The key is BOUND, never
      // written into the SQL: a language tag is a string someone chose.
      // Number (≥ 0, 0 included: "no room" is not "no room stored") sets;
      // null clears, back to the natural length; anything else is skipped.
      // AQU-2432 (review, Nov 9): refused for that field only — negative, not
      // a number, or above a day (which failed the bigint cast, and with it the
      // whole batch) is skipped, and the keys above still land
      // (line-room-authority.ts).
      const room = lineRoomToStore(p.recordingsRoomMs)
      if (room !== undefined) {
        const roomKey = lineRoomMetadataKey(laneOfAudioEvent(event.payload))
        if (room !== null) {
          stmts.push(
            db
              .prepare(
                `UPDATE cells
                 SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(?::text, ?::bigint)
                 WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
              )
              .bind(roomKey, room, event.projectId, event.fileId, event.cellId),
          )
        } else {
          stmts.push(
            db
              .prepare(
                `UPDATE cells
                 SET metadata = CASE
                   WHEN metadata IS NULL THEN NULL
                   ELSE metadata - ?::text
                 END
                 WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'source'`,
              )
              .bind(roomKey, event.projectId, event.fileId, event.cellId),
          )
        }
      }
      return ['cells']
    }

    case 'cell.retime': {
      // Timeline editor: move/stretch. Updates start_ms/end_ms on BOTH sides
      // (timing is a property of the segment, shared by source + target rows).
      // cellId rides on the envelope. Non-chain-mutating (not in CHAIN_MUTATING_KINDS).
      const p = event.payload as EventPayloads['cell.retime']
      if (!event.fileId || !event.cellId) {
        throw new Error(`cell.retime event ${event.id} is missing fileId or cellId`)
      }
      stmts.push(
        db
          .prepare(
            `UPDATE cells
                SET start_ms = ?, end_ms = ?
              WHERE project_id = ? AND file_id = ? AND cell_id = ?`,
          )
          .bind(p.startMs, p.endMs, event.projectId, event.fileId, event.cellId),
      )
      return ['cells']
    }

    case 'file.video.set': {
      // Timeline editor: replay-safe core video URL update. Mirrors the live
      // dispatch path (handlers/file-video-set.ts) via the shared SQL builder,
      // merging/removing coreMediaUrl in files.meta JSON and advancing the
      // file's AD-2 chain head like file.rename.
      const p = event.payload as EventPayloads['file.video.set']
      if (!event.fileId) {
        throw new Error(`file.video.set event ${event.id} is missing fileId`)
      }
      stmts.push(buildFileVideoSetStmt(
        db, event.projectId, event.fileId, event.id, p.coreMediaUrl,
        opts?.importPublicationSeq,
      ))
      return ['files']
    }

    case 'file.timing.set': {
      // File-level timing mode — rebuild path; the dispatch path
      // (handlers/file-timing-set.ts) uses the same shared SQL builder.
      const p = event.payload as EventPayloads['file.timing.set']
      if (!event.fileId) {
        throw new Error(`file.timing.set event ${event.id} is missing fileId`)
      }
      stmts.push(buildFileTimingSetStmt(db, event.projectId, event.fileId, event.id, p.timingMode))
      return ['files']
    }

    case 'file.delivers.set': {
      // COMEANDSEE slice 2 — rebuild path; the dispatch path
      // (handlers/file-delivers-set.ts) uses the same shared SQL builder.
      const p = event.payload as EventPayloads['file.delivers.set']
      if (!event.fileId) {
        throw new Error(`file.delivers.set event ${event.id} is missing fileId`)
      }
      stmts.push(buildFileDeliversSetStmt(db, event.projectId, event.fileId, event.id, p.delivers))
      return ['files']
    }

    case 'file.references.set': {
      // Rebuild path; the dispatch path (handlers/file-references-set.ts)
      // uses the same shared SQL builder.
      const p = event.payload as EventPayloads['file.references.set']
      if (!event.fileId) {
        throw new Error(`file.references.set event ${event.id} is missing fileId`)
      }
      stmts.push(buildFileReferencesSetStmt(db, event.projectId, event.fileId, event.id, p.references))
      return ['files']
    }

    case 'file.timebase.set': {
      // Rebuild path; the dispatch path (handlers/file-timebase-set.ts) uses
      // the same shared SQL builder.
      const p = event.payload as EventPayloads['file.timebase.set']
      if (!event.fileId) {
        throw new Error(`file.timebase.set event ${event.id} is missing fileId`)
      }
      stmts.push(buildFileTimebaseSetStmt(db, event.projectId, event.fileId, event.id, p?.timebase ?? null))
      return ['files']
    }

    case 'file.corpus.set': {
      const p = event.payload as EventPayloads['file.corpus.set']
      if (!event.fileId) {
        throw new Error(`file.corpus.set event ${event.id} is missing fileId`)
      }
      stmts.push(buildFileCorpusSetStmt(db, event.projectId, event.fileId, event.id, p.corpusMarker))
      return ['files']
    }

    case 'file.extension.set': {
      const p = event.payload as EventPayloads['file.extension.set']
      if (!event.fileId) {
        throw new Error(`file.extension.set event ${event.id} is missing fileId`)
      }
      stmts.push(buildFileExtensionSetStmt(db, event.projectId, event.fileId, event.id, p.extension))
      return ['files']
    }

    case 'file.reorder': {
      // AQU-1569: hand-placed sidebar position — rebuild path; the dispatch
      // path (handlers/file-reorder.ts) uses the same shared SQL builder, so
      // replaying the log reproduces the order the live writes produced.
      const p = event.payload as EventPayloads['file.reorder']
      if (!event.fileId) {
        throw new Error(`file.reorder event ${event.id} is missing fileId`)
      }
      stmts.push(buildFileSortIndexSetStmt(db, event.projectId, event.fileId, event.id, p.sortIndex))
      return ['files']
    }

    case 'file.track.set': {
      // Per-track presentation overrides — rebuild path; the dispatch path
      // (handlers/file-track-set.ts) uses the same shared SQL builder.
      //
      // This case is a deliberately PERMISSIVE pass-through: rebuild.ts
      // replays already-accepted history through this very function, so
      // history that the live handler once accepted must never start being
      // rejected here. All shape validation lives in the handler, which only
      // ever sees new writes.
      const p = event.payload as EventPayloads['file.track.set']
      if (!event.fileId) {
        throw new Error(`file.track.set event ${event.id} is missing fileId`)
      }
      stmts.push(
        // Same rule on replay as on the live path, or a rebuild would
        // resurrect the kind-less junk the live path now refuses.
        buildFileTrackSetStmt(
          db, event.projectId, event.fileId, event.id, p.trackId, p.patch,
          trackPatchRequiresExisting(p.trackId, p.patch),
        ),
      )
      return ['files']
    }

    case 'file.milestone.set': {
      // AQU-2308 — rebuild path; the dispatch path
      // (handlers/file-milestone-events.ts) calls the same shared builder.
      //
      // PERMISSIVE, like the file.track.set case above and for the same
      // reason: rebuild.ts replays already-accepted history through here, so
      // history the live handler once accepted must never start being
      // rejected. The name rule lives in the handler, which only ever sees
      // new writes; here a stored name is taken as given and only a
      // structurally impossible row is skipped.
      const p = event.payload as EventPayloads['file.milestone.set']
      if (!event.fileId) {
        throw new Error(`file.milestone.set event ${event.id} is missing fileId`)
      }
      stmts.push(
        buildFileMilestoneSetStmt(db, event.projectId, event.fileId, event.id, {
          milestoneId: p.milestoneId,
          name: p.name,
          startCellId: p.startCellId,
          endCellId: p.endCellId,
          author: event.author,
          serverTs: event.serverTs,
          serverSeq: event.serverSeq ?? 0,
        }),
      )
      return ['file_milestones']
    }

    case 'file.revision': {
      // AQU-2459: the index row + the file head. Replay-safe (upsert). The
      // cells projection for a revision is set-based from the R2 manifest in
      // revisions-route.ts / file-revision-sql.ts and is NOT reproduced here:
      // rebuild.ts has no manifest in hand (see decision 0008, not covered).
      const p = event.payload as EventPayloads['file.revision']
      if (!event.fileId) {
        throw new Error(`file.revision event ${event.id} is missing fileId`)
      }
      stmts.push(...buildFileRevisionIndexStmts(db, event.projectId, event.fileId, event.id, event.author, event.serverTs, p))
      return ['files']
    }

    case 'file.milestone.remove': {
      const p = event.payload as EventPayloads['file.milestone.remove']
      if (!event.fileId) {
        throw new Error(`file.milestone.remove event ${event.id} is missing fileId`)
      }
      stmts.push(
        buildFileMilestoneRemoveStmt(db, event.projectId, event.fileId, p.milestoneId),
      )
      return ['file_milestones']
    }

    case 'source.cell.mirror': {
      // AQU-476: advance a downstream source cell to match the upstream.
      // `upstream.laneId` names the UPSTREAM lane the text came from. The row
      // written here is this project's source lane (`laneIdResolveSql('source')`);
      // filing it under the payload's lane id would attach the mirror to a lane
      // that belongs to the other project.
      // UPSERT (the target.cell.commit INSERT…ON CONFLICT shape), NOT the
      // UPDATE-only source.cell.commit shape — mirrors routinely hit cells
      // with no local row yet (new upstream cells post-seed, first-ever
      // translations in target-consumption mode). Applied only when
      // payload.upstream.seq > cells.upstream_seq (monotonic, order-
      // insensitive, replay-safe) — this IS the arbitration; mirror events
      // are exempt from CHAIN_MUTATING_KINDS/chain-claims (see the const
      // below and its doc comment).
      const p = event.payload as EventPayloads['source.cell.mirror']
      if (!event.fileId || !event.cellId) {
        throw new Error(`source.cell.mirror event ${event.id} is missing fileId or cellId`)
      }
      const upstreamSeq = p.upstream.seq
      // The monotonic guard on INSERT…ON CONFLICT: Postgres always executes
      // the INSERT's SELECT source first, so a WHERE clause on the source
      // rows only gates whether a NEW row would be created; it does nothing
      // against an EXISTING row on conflict. We gate the UPSERT the same way
      // buildBulkSourceCellCreateStmt/create-case do it for chain claims:
      // append the guard as an EXISTS-style condition folded into the ON
      // CONFLICT's DO UPDATE ... WHERE clause (Postgres supports a WHERE on
      // the DO UPDATE action), so a stale/out-of-order mirror silently no-ops
      // against a row that's already ahead.
      if (p.deleted) {
        // Tombstone: never delete the row (so it stays visible + joinable
        // for the orphaned-target case) — stamp tombstoned_at instead.
        // Still monotonic-guarded: an older delete arriving after a newer
        // mirror already advanced the row must not stomp it.
        stmts.push(
          db
            .prepare(
              `INSERT INTO cells (
                project_id, file_id, cell_id, side, value, value_html, type,
                canonical_ref, anchor_cell_id, event_id, source_event_id,
                last_editor, last_edit_at, validated, word_count, content_hash,
                upstream_event_id, upstream_seq, tombstoned_at, lane_id
              ) VALUES (?, ?, ?, 'source', ?, NULL, NULL, NULL, NULL, ?, NULL, ?, ?, 0, 0, ?, ?, ?, ?, ${laneIdResolveSql('source')})
              ON CONFLICT (project_id, file_id, cell_id, lane_id) DO UPDATE SET
                event_id          = excluded.event_id,
                last_editor       = excluded.last_editor,
                last_edit_at      = excluded.last_edit_at,
                upstream_event_id = excluded.upstream_event_id,
                upstream_seq      = excluded.upstream_seq,
                tombstoned_at     = excluded.tombstoned_at,
                lane_id           = COALESCE(excluded.lane_id, cells.lane_id)
              WHERE cells.upstream_seq IS NULL OR cells.upstream_seq < excluded.upstream_seq`,
            )
            .bind(
              event.projectId,
              event.fileId,
              event.cellId,
              '', // tombstoned rows carry no live text; value stays as last-known on conflict (not overwritten — see WHERE)
              event.id,
              event.author,
              event.serverTs,
              contentHash(''),
              p.upstream.eventId,
              upstreamSeq,
              event.serverTs,
              ...laneIdResolveBinds('source', event.projectId, ''),
            ),
        )
        if (!opts?.deferFileCounters)
          stmts.push(fileCountersRecomputeStmt(db, event.projectId, event.fileId, event.serverTs))
        return ['cells', 'files']
      }

      const value = p.value ?? ''
      const valueHtml = p.valueHtml ?? null
      const hash = contentHash(value)
      const wordCount = countWords(value)
      // AQU-1453: mirror the upstream's visibility, but only when the mirror
      // event actually carries it. An absent `hidden` must leave the downstream
      // row's own `hidden_at` alone — every text mirror would otherwise un-park
      // the cell it touched, and every mirror event written before this field
      // existed would do the same on a projection rebuild. That is why the ON
      // CONFLICT assignment below is composed rather than unconditional: there
      // is no single value for `excluded.hidden_at` that means "don't change
      // this", since NULL is itself the "visible" state.
      const hiddenProvided = typeof p.hidden === 'boolean'
      const hiddenAt = hiddenProvided && p.hidden ? event.serverTs : null
      const hiddenAtAssign = hiddenProvided ? 'hidden_at         = excluded.hidden_at,' : ''
      // AQU-1679: on a file the project already had, the row keeps its own
      // cell_id and stands in for a DIFFERENT upstream cell, which is recorded
      // so the mirror can find the row again. Composed in, like `hidden_at`
      // above, and only for such a mirror: an ordinary one never names the
      // column, so a database that predates migration 0140 keeps mirroring.
      const standsInFor = p.upstream.cellId !== event.cellId ? p.upstream.cellId : null
      const upstreamCellCol = standsInFor ? ', upstream_cell_id' : ''
      const upstreamCellVal = standsInFor ? ', ?' : ''
      const upstreamCellAssign = standsInFor ? 'upstream_cell_id  = excluded.upstream_cell_id,' : ''
      // The join itself is not subject to the monotonic guard — see `adopt` on
      // the payload type.
      const applyGuard = p.adopt === true
        ? ''
        : 'WHERE cells.upstream_seq IS NULL OR cells.upstream_seq < excluded.upstream_seq'
      // AQU-2549: the join keeps an unchanged line's event id, as a re-import
      // keeps an `equal` unit's (file-revision-apply.ts). A target is pinned to
      // that id, and a file imported in one step pins every line to its
      // `file.revision`, which carries no per-line text — so a moved id read as
      // "source changed" on every translated line. A line whose text the join
      // changes takes the mirror's id and is flagged, as any upstream edit is.
      const eventIdAssign = p.adopt === true
        ? 'CASE WHEN cells.value IS NOT DISTINCT FROM excluded.value THEN cells.event_id ELSE excluded.event_id END'
        : 'excluded.event_id'
      stmts.push(
        db
          .prepare(
            `INSERT INTO cells (
              project_id, file_id, cell_id, side, value, value_html, type,
              canonical_ref, anchor_cell_id, event_id, source_event_id,
              last_editor, last_edit_at, validated, word_count, content_hash,
              start_ms, end_ms, medium, sequence_index, transcription, camera_state, metadata,
              upstream_event_id, upstream_seq, tombstoned_at, hidden_at${upstreamCellCol}, lane_id
            ) VALUES (
              ?, ?, ?, 'source', ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, ?, ?,
              ?, ?, ?, ?, ?, ?, ?,
              ?, ?, NULL, ?${upstreamCellVal}, ${laneIdResolveSql('source')}
            )
            ON CONFLICT (project_id, file_id, cell_id, lane_id) DO UPDATE SET
              ${hiddenAtAssign}
              ${upstreamCellAssign}
              value             = excluded.value,
              value_html        = excluded.value_html,
              type              = COALESCE(excluded.type, cells.type),
              canonical_ref     = COALESCE(excluded.canonical_ref, cells.canonical_ref),
              anchor_cell_id    = COALESCE(excluded.anchor_cell_id, cells.anchor_cell_id),
              event_id          = ${eventIdAssign},
              last_editor       = excluded.last_editor,
              last_edit_at      = excluded.last_edit_at,
              word_count        = excluded.word_count,
              content_hash      = excluded.content_hash,
              start_ms          = COALESCE(excluded.start_ms, cells.start_ms),
              end_ms            = COALESCE(excluded.end_ms, cells.end_ms),
              medium            = COALESCE(excluded.medium, cells.medium),
              sequence_index    = COALESCE(excluded.sequence_index, cells.sequence_index),
              transcription     = COALESCE(excluded.transcription, cells.transcription),
              camera_state      = COALESCE(excluded.camera_state, cells.camera_state),
              metadata          = COALESCE(excluded.metadata, cells.metadata),
              upstream_event_id = excluded.upstream_event_id,
              upstream_seq      = excluded.upstream_seq,
              tombstoned_at     = NULL,
              lane_id           = COALESCE(excluded.lane_id, cells.lane_id)
            ${applyGuard}`,
          )
          .bind(
            event.projectId,
            event.fileId,
            event.cellId,
            value,
            valueHtml,
            p.type ?? null,
            p.canonicalRef ?? null,
            p.anchorCellId ?? null,
            event.id,
            event.author,
            event.serverTs,
            wordCount,
            hash,
            p.startMs ?? null,
            p.endMs ?? null,
            p.medium ?? null,
            p.sequenceIndex ?? null,
            p.transcription ?? null,
            p.cameraState ?? null,
            p.metadata != null ? JSON.stringify(p.metadata) : null,
            p.upstream.eventId,
            upstreamSeq,
            hiddenAt,
            ...(standsInFor ? [standsInFor] : []),
            ...laneIdResolveBinds('source', event.projectId, ''),
          ),
      )
      if (!opts?.deferFileCounters)
        stmts.push(fileCountersRecomputeStmt(db, event.projectId, event.fileId, event.serverTs))
      return ['cells', 'files']
    }

    case 'file.mirror': {
      // AQU-476: downstream `files` row for an upstream file created
      // post-seed. Idempotent upsert — no per-cell fold can conjure the file
      // row, so the mirror sync emits this explicitly for any new upstream
      // file id it hasn't seen. Not chain-mutating; no monotonic guard needed
      // (file rows have no competing writers other than the mirror itself
      // and the owning downstream's own file.rename/file.video.set, which
      // this does not touch).
      const p = event.payload as EventPayloads['file.mirror']
      if (!event.fileId) {
        throw new Error(`file.mirror event ${event.id} is missing fileId`)
      }
      // AQU-2345: the copy is the upstream file's material, so it carries the
      // upstream's `role`/`kind`/`book_code` — the read side derives
      // `fileType` from them, and a NULL `kind` read every mirrored file as
      // `codex`, which hid the IDML/DOCX/PPTX export for it. On conflict (a
      // rename, or a replay over a row mirrored before this slice) a NULL
      // column is filled and a set one is kept: the mirror names a file's
      // type once and never argues with a row that already has one.
      stmts.push(
        db
          .prepare(
            `INSERT INTO files (
              id, project_id, name,
              role, kind, book_code, source_file_id, anchor_file_id,
              event_id,
              cell_count, approved_count, word_count, last_edit_at,
              created_by, created_at, updated_at,
              meta
            ) VALUES (
              ?, ?, ?,
              ?, ?, ?, NULL, NULL,
              ?,
              0, 0, 0, NULL,
              ?, (extract(epoch from now()) * 1000)::bigint, (extract(epoch from now()) * 1000)::bigint,
              ?
            )
            ON CONFLICT (id) DO UPDATE SET
              name = excluded.name,
              role = COALESCE(files.role, excluded.role),
              kind = COALESCE(files.kind, excluded.kind),
              book_code = COALESCE(files.book_code, excluded.book_code),
              event_id = excluded.event_id,
              updated_at = (extract(epoch from now()) * 1000)::bigint
            -- Same guard as file.create: a file id that already belongs to
            -- another project is never rewritten from this one.
            WHERE files.project_id = excluded.project_id`,
          )
          .bind(
            event.fileId,
            event.projectId,
            p.name,
            p.role ?? null,
            p.kind ?? null,
            p.bookCode ?? null,
            event.id,
            event.author,
            JSON.stringify(p.meta ?? {}),
          ),
      )
      return ['files']
    }

    case 'link.cursor.advance': {
      // AQU-476: pure audit-trail record — no cells/files projection. The
      // events row itself (already inserted by the caller) IS the record;
      // this case exists only so the exhaustiveness check + dispatch table
      // stay complete. Nothing to add to `stmts`.
      return []
    }

    case 'target.cell.repin': {
      // AQU-478: "accept upstream change as-is." Updates ONLY the target
      // row's source_event_id — value, event_id (chain head), validated,
      // and endorsement_count are all deliberately untouched (spec §7:
      // "validators are the scarce bilingual experts; a stale flag plus an
      // oversight count is the honest signal"). Non-chain-mutating (not in
      // CHAIN_MUTATING_KINDS): repin doesn't compete for the chain slot.
      //
      // Guarded by expectedTargetEventId: the WHERE clause requires the
      // target row's CURRENT event_id to still equal the head the reviewer
      // observed when they opened the review panel. If a translator
      // re-committed in the meantime, cells.event_id has already moved past
      // expectedTargetEventId and this UPDATE matches zero rows — a silent,
      // safe no-op (the route/UI layer detects zero-rows-affected and
      // reports the cell as skipped for bulk repin).
      const p = event.payload as EventPayloads['target.cell.repin']
      if (!event.fileId || !event.cellId) {
        throw new Error(`target.cell.repin event ${event.id} is missing fileId or cellId`)
      }
      stmts.push(
        db
          .prepare(
            `UPDATE cells
                SET source_event_id = ?,
                    source_content_hash = COALESCE(?, source_content_hash)
              WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'target'
                AND event_id = ?`,
          )
          .bind(
            p.sourceEventId,
            p.sourceContentHash ?? null,
            event.projectId,
            event.fileId,
            event.cellId,
            p.expectedTargetEventId,
          ),
      )
      return ['cells']
    }

    default: {
      // Defensive exhaustiveness check. If a new EventKind is added without
      // a case here this triggers a TS compile error.
      const exhaustiveCheck: never = event.kind
      throw new Error(
        `buildEventProjectionStmts: unknown event kind "${exhaustiveCheck}" (event id: ${event.id})`,
      )
    }
  }
}

/**
 * Smart Extensions apiRev 7: replace (or clear) `files.meta.extension`. Shared
 * by the dispatch handler and the rebuild projection. An unparseable payload
 * leaves the row alone (the handler refuses it before it is ever logged).
 */
export function buildFileExtensionSetStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  eventId: string,
  extension: unknown,
): AquillaStatement {
  const NOW = "(extract(epoch from now()) * 1000)::bigint"
  if (extension === null || extension === undefined) {
    return db
      .prepare(
        `UPDATE files
            SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb - 'extension')::text,
                event_id = ?, updated_at = ${NOW}
          WHERE id = ? AND project_id = ?`,
      )
      .bind(eventId, fileId, projectId)
  }
  const parsed = parseFileExtension(extension)
  if (!parsed.ok) {
    return db.prepare(`UPDATE files SET updated_at = updated_at WHERE id = ? AND project_id = ?`).bind(fileId, projectId)
  }
  return db
    .prepare(
      `UPDATE files
          SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb || jsonb_build_object('extension', ?::text::jsonb))::text,
              event_id = ?, updated_at = ${NOW}
        WHERE id = ? AND project_id = ?`,
    )
    .bind(JSON.stringify(parsed.value), eventId, fileId, projectId)
}

/**
 * Shared meta-merge for the file's sidebar corpus group. Same shape as
 * buildFileTimingSetStmt (one files.meta JSON key, merged or removed).
 * Null / blank clears the key — the file lands in Ungrouped.
 */
export function buildFileCorpusSetStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  eventId: string,
  corpusMarker: string | null,
): AquillaStatement {
  const NOW = "(extract(epoch from now()) * 1000)::bigint"
  const usable = usableCorpusMarker(corpusMarker)
  if (usable == null) {
    return db
      .prepare(
        `UPDATE files
            SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb - 'corpusMarker')::text,
                event_id = ?, updated_at = ${NOW}
          WHERE id = ? AND project_id = ?`,
      )
      .bind(eventId, fileId, projectId)
  }
  return db
    .prepare(
      `UPDATE files
          SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb || jsonb_build_object('corpusMarker', ?::text))::text,
              event_id = ?, updated_at = ${NOW}
        WHERE id = ? AND project_id = ?`,
    )
    .bind(usable, eventId, fileId, projectId)
}

/**
 * AQU-2308: upsert one hand-set milestone.
 *
 * Shared by the live handler and the rebuild/replay arm below, so replaying
 * the log reproduces exactly the rows the live writes produced.
 *
 * Upsert on the record's own id, so re-setting a milestone (a rename, or an
 * edge moved) is one event rather than a delete and a re-create — the
 * navigator keeps the same row and nothing flickers. `created_at` is
 * preserved on conflict: the record's identity does not restart because
 * someone fixed a typo in its name.
 *
 * `server_seq` is the ordering guard. Replay walks the log in order, but two
 * writers racing on one id can reach here out of order, and the LAST writer
 * must win rather than whoever's statement lands second. Postgres evaluates
 * the WHERE on the conflicting row, so an older event is simply dropped.
 */
export function buildFileMilestoneSetStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  eventId: string,
  record: {
    milestoneId: string
    name: string
    startCellId: string
    endCellId: string
    author: string
    serverTs: number
    serverSeq: number
  },
): AquillaStatement {
  return db
    .prepare(
      `INSERT INTO file_milestones (
          project_id, file_id, milestone_id, name, start_cell_id, end_cell_id,
          author, event_id, server_seq, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, file_id, milestone_id) DO UPDATE SET
          name          = EXCLUDED.name,
          start_cell_id = EXCLUDED.start_cell_id,
          end_cell_id   = EXCLUDED.end_cell_id,
          author        = EXCLUDED.author,
          event_id      = EXCLUDED.event_id,
          server_seq    = EXCLUDED.server_seq,
          updated_at    = EXCLUDED.updated_at
        WHERE COALESCE(file_milestones.server_seq, 0) <= COALESCE(EXCLUDED.server_seq, 0)`,
    )
    .bind(
      projectId,
      fileId,
      record.milestoneId,
      record.name,
      record.startCellId,
      record.endCellId,
      record.author,
      eventId,
      record.serverSeq,
      record.serverTs,
      record.serverTs,
    )
}

/**
 * AQU-2308: drop one hand-set milestone by id.
 *
 * A plain DELETE rather than a tombstone: a removed division leaves nothing a
 * reader could want, and the event log is already the history. A no-op when
 * the row has gone, which is what makes a retried outbox entry harmless.
 */
export function buildFileMilestoneRemoveStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  milestoneId: string,
): AquillaStatement {
  return db
    .prepare(
      `DELETE FROM file_milestones
        WHERE project_id = ? AND file_id = ? AND milestone_id = ?`,
    )
    .bind(projectId, fileId, milestoneId)
}

/**
 * AQU-1569: shared meta-merge for the file's hand-placed sidebar position.
 * Same shape as buildFileCorpusSetStmt (one files.meta JSON key, merged or
 * removed) — null, or anything that is not a finite number, REMOVES the key
 * and puts the file back under the automatic name-derived order.
 *
 * The unusable-value case is a clear rather than a throw on purpose: rebuild.ts
 * replays already-accepted history through this builder, so a value some older
 * build once let through must still project to something orderable instead of
 * failing the whole rebuild. New writes are refused up front by the live
 * handler, which is the only path that ever sees one.
 */
export function buildFileSortIndexSetStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  eventId: string,
  sortIndex: number | null,
): AquillaStatement {
  const NOW = "(extract(epoch from now()) * 1000)::bigint"
  const usable = usableSortIndex(sortIndex)
  if (usable === undefined) {
    return db
      .prepare(
        `UPDATE files
            SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb - 'sortIndex')::text,
                event_id = ?, updated_at = ${NOW}
          WHERE id = ? AND project_id = ?`,
      )
      .bind(eventId, fileId, projectId)
  }
  return db
    .prepare(
      `UPDATE files
          SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb || jsonb_build_object('sortIndex', ?::double precision))::text,
              event_id = ?, updated_at = ${NOW}
        WHERE id = ? AND project_id = ?`,
    )
    .bind(usable, eventId, fileId, projectId)
}

/**
 * COMEANDSEE slice 2: one files.meta key, `delivers`, merged or removed — the
 * same shape as buildFileTimingSetStmt. Shared by the live handler and the
 * rebuild projection.
 */
export function buildFileDeliversSetStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  eventId: string,
  delivers: 'text' | 'audio' | 'text_and_audio' | null,
): AquillaStatement {
  const NOW = "(extract(epoch from now()) * 1000)::bigint"
  if (delivers == null) {
    return db
      .prepare(
        `UPDATE files
            SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb - 'delivers')::text,
                event_id = ?, updated_at = ${NOW}
          WHERE id = ? AND project_id = ?`,
      )
      .bind(eventId, fileId, projectId)
  }
  return db
    .prepare(
      `UPDATE files
          SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb || jsonb_build_object('delivers', ?::text))::text,
              event_id = ?, updated_at = ${NOW}
        WHERE id = ? AND project_id = ?`,
    )
    .bind(delivers, eventId, fileId, projectId)
}

/**
 * A file's added references: the stored list, `files.meta.references`, set
 * whole (or removed when empty) — the same shape as buildFileDeliversSetStmt.
 * Total, for the rebuild: anything that is not a file id string, a repeat, or
 * the file itself is dropped, never thrown on. Shared by the live handler and
 * the rebuild projection.
 */
export function cleanFileReferences(fileId: string, references: unknown): string[] {
  if (!Array.isArray(references)) return []
  const out: string[] = []
  for (const id of references) {
    if (typeof id === 'string' && id && id !== fileId && !out.includes(id)) out.push(id)
  }
  return out
}

export function buildFileReferencesSetStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  eventId: string,
  references: unknown,
): AquillaStatement {
  const NOW = "(extract(epoch from now()) * 1000)::bigint"
  const list = cleanFileReferences(fileId, references)
  if (list.length === 0) {
    return db
      .prepare(
        `UPDATE files
            SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb - 'references')::text,
                event_id = ?, updated_at = ${NOW}
          WHERE id = ? AND project_id = ?`,
      )
      .bind(eventId, fileId, projectId)
  }
  return db
    .prepare(
      `UPDATE files
          SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb || jsonb_build_object('references', ?::text::jsonb))::text,
              event_id = ?, updated_at = ${NOW}
        WHERE id = ? AND project_id = ?`,
    )
    .bind(JSON.stringify(list), eventId, fileId, projectId)
}

/** A recorded timebase correction, shape-checked: a finite positive scale and
 *  the two rates only when they are strings. Anything else reads as none. */
export function cleanFileTimebase(raw: unknown): { fromFps?: string; toFps?: string; scale: number } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const t = raw as { fromFps?: unknown; toFps?: unknown; scale?: unknown }
  if (typeof t.scale !== 'number' || !Number.isFinite(t.scale) || t.scale <= 0) return null
  return {
    ...(typeof t.fromFps === 'string' ? { fromFps: t.fromFps } : {}),
    ...(typeof t.toFps === 'string' ? { toFps: t.toFps } : {}),
    scale: t.scale,
  }
}

/**
 * Sam, Dec 11: a file's timebase correction, at
 * files.meta.aquillaImport.audioVtt.timebase (where "Import an audio VTT"
 * records it). The rest of the import record is kept; a level that is not an
 * object is started afresh. Null removes the correction only.
 */
export function buildFileTimebaseSetStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  eventId: string,
  timebase: unknown,
): AquillaStatement {
  const NOW = "(extract(epoch from now()) * 1000)::bigint"
  const clean = cleanFileTimebase(timebase)
  // meta that is valid JSON but not an object (null, a list) starts afresh.
  const RAW = "COALESCE(NULLIF(meta, ''), '{}')::jsonb"
  const META = `(CASE WHEN jsonb_typeof(${RAW}) = 'object' THEN ${RAW} ELSE '{}'::jsonb END)`
  if (clean == null) {
    return db
      .prepare(
        `UPDATE files
            SET meta = (${META} #- '{aquillaImport,audioVtt,timebase}')::text,
                event_id = ?, updated_at = ${NOW}
          WHERE id = ? AND project_id = ?`,
      )
      .bind(eventId, fileId, projectId)
  }
  const OBJ = (path: string) =>
    `(CASE WHEN jsonb_typeof(${META} #> '${path}') = 'object' THEN ${META} #> '${path}' ELSE '{}'::jsonb END)`
  return db
    .prepare(
      `UPDATE files
          SET meta = (${META} || jsonb_build_object('aquillaImport',
                ${OBJ('{aquillaImport}')} || jsonb_build_object('audioVtt',
                  ${OBJ('{aquillaImport,audioVtt}')} || jsonb_build_object('timebase', ?::text::jsonb))))::text,
              event_id = ?, updated_at = ${NOW}
        WHERE id = ? AND project_id = ?`,
    )
    .bind(JSON.stringify(clean), eventId, fileId, projectId)
}

export function buildFileTimingSetStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  eventId: string,
  timingMode: 'dubbing' | 'audioFirst' | null,
): AquillaStatement {
  const NOW = "(extract(epoch from now()) * 1000)::bigint"
  if (timingMode == null) {
    return db
      .prepare(
        `UPDATE files
            SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb - 'timingMode')::text,
                event_id = ?, updated_at = ${NOW}
          WHERE id = ? AND project_id = ?`,
      )
      .bind(eventId, fileId, projectId)
  }
  return db
    .prepare(
      `UPDATE files
          SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb || jsonb_build_object('timingMode', ?::text))::text,
              event_id = ?, updated_at = ${NOW}
        WHERE id = ? AND project_id = ?`,
    )
    .bind(timingMode, eventId, fileId, projectId)
}

/**
 * Shared meta-merge for ONE timeline track's presentation overrides, kept in
 * files.meta under `trackOverrides` keyed by track id. Used by both the live
 * handler (handlers/file-track-set.ts) and the rebuild projection case above.
 * A null patch removes the whole entry — a user-added track disappears, a
 * default track falls back to pure defaults.
 *
 * The upsert merges per FIELD, not per entry: A renaming a track while B
 * reorders the same track leaves BOTH changes standing, because each `||`
 * only replaces the keys it actually carries (last-write-wins per field
 * instead of per track). jsonb_set is deliberately not used — it silently
 * no-ops when the parent key ('trackOverrides') does not exist yet, which is
 * precisely the first-override case.
 *
 * WARNING: jsonb_strip_nulls is RECURSIVE. It is what turns `{"name": null}`
 * into "drop the name override", so patches MUST stay FLAT — a nested,
 * object-valued field would have its own nulls silently eaten too. The
 * handler's key allow-list is what enforces flatness today; anyone adding an
 * object-valued patch field later has to revisit this builder first.
 */
export function buildFileTrackSetStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  eventId: string,
  trackId: string,
  patch: EventPayloads['file.track.set']['patch'],
  /**
   * Must the track already be in `trackOverrides` for this write to apply?
   * (2026-08-27)
   *
   * True for any patch that cannot bring a track into being — one carrying no
   * `kind`. Without it, `{order: 1}` for an id that does not exist merged a
   * kind-less entry into `files.meta`, which `mergeTrackOverrides` then skips
   * when rendering (`isTrackKind(patch.kind)` fails): invisible in the UI,
   * untargetable by any control, and unremovable, because removal is
   * `patch: null` and THAT is gated. Creation ungated, deletion gated — junk
   * that only re-enabling the setting could clear, on a blob read on every
   * file listing.
   *
   * Enforced in SQL because the handler is synchronous and never loads the
   * file's meta. A failing condition is a no-op rather than an error, which is
   * also the right answer for the race it incidentally fixes: a reorder that
   * arrives after someone else's delete no longer resurrects the track as junk.
   */
  requireExisting = false,
): AquillaStatement {
  const NOW = "(extract(epoch from now()) * 1000)::bigint"
  const META = "COALESCE(NULLIF(meta, ''), '{}')::jsonb"
  if (patch == null) {
    return db
      .prepare(
        `UPDATE files
            SET meta = (${META} #- ARRAY['trackOverrides', ?::text])::text,
                event_id = ?, updated_at = ${NOW}
          WHERE id = ? AND project_id = ?`,
      )
      .bind(trackId, eventId, fileId, projectId)
  }
  // The patch binds through ::text::jsonb: postgres.js re-encodes an
  // already-serialized string when the parameter is typed jsonb directly, so
  // the entry would land as a JSON string instead of an object (the
  // json-bind-contract test greps the tree for exactly that mistake). trackId
  // binds twice — once as the key written, once to read the entry it merges
  // onto.
  // `jsonb_exists(...)` rather than the `?` key-exists OPERATOR: `?` is also
  // this driver's bind placeholder, and the two cannot share a statement.
  const existsTerm = requireExisting
    ? ` AND jsonb_exists(COALESCE(${META} -> 'trackOverrides', '{}'::jsonb), ?::text)`
    : ''
  const stmt = db.prepare(
    `UPDATE files
        SET meta = (${META} || jsonb_build_object('trackOverrides',
              COALESCE(${META} -> 'trackOverrides', '{}'::jsonb) || jsonb_build_object(?::text,
                jsonb_strip_nulls(COALESCE(${META} -> 'trackOverrides' -> ?::text, '{}'::jsonb) || ?::text::jsonb))))::text,
            event_id = ?, updated_at = ${NOW}
      WHERE id = ? AND project_id = ?${existsTerm}`,
  )
  return requireExisting
    ? stmt.bind(trackId, trackId, JSON.stringify(patch), eventId, fileId, projectId, trackId)
    : stmt.bind(trackId, trackId, JSON.stringify(patch), eventId, fileId, projectId)
}

/**
 * Shared meta-merge for the file's core video URL (timeline preview). Used by
 * both the live handler (handlers/file-video-set.ts) and the rebuild projection
 * case above, so the SQL stays identical. `meta` is TEXT holding JSON; we cast
 * to jsonb to merge/remove the key, then back to text. Null clears the key.
 * Advances the file's AD-2 chain head (`event_id`) like file.rename.
 */
export function buildFileVideoSetStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  eventId: string,
  coreMediaUrl: string | null,
  insertedSeq?: number,
): AquillaStatement {
  const NOW = "(extract(epoch from now()) * 1000)::bigint"
  const guard = insertedSeq === undefined ? '' : ` AND EXISTS (
    SELECT 1 FROM events WHERE id = ? AND project_id = ? AND file_id = ?
      AND kind = 'file.video.set' AND server_seq = ?
  )`
  const guardBinds = insertedSeq === undefined
    ? [] : [eventId, projectId, fileId, insertedSeq]
  if (coreMediaUrl == null) {
    return db
      .prepare(
        `UPDATE files
            SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb - 'coreMediaUrl')::text,
                event_id = ?, updated_at = ${NOW}
          WHERE id = ? AND project_id = ?${guard}`,
      )
      .bind(eventId, fileId, projectId, ...guardBinds)
  }
  return db
    .prepare(
      `UPDATE files
          SET meta = (COALESCE(NULLIF(meta, ''), '{}')::jsonb || jsonb_build_object('coreMediaUrl', ?::text))::text,
              event_id = ?, updated_at = ${NOW}
        WHERE id = ? AND project_id = ?${guard}`,
    )
    .bind(coreMediaUrl, eventId, fileId, projectId, ...guardBinds)
}

/**
 * Set of event kinds that compete for the cell's chain head (advance
 * `cells.event_id`). Validation and file-level events don't move the
 * chain pointer, so they're excluded from the AD-2 guard.
 *
 * AQU-476: `source.cell.mirror` is deliberately NOT in this set. A mirror
 * replicates an ordering the UPSTREAM already arbitrated — running it
 * through the downstream's first-child claims would let an older sync's
 * fold win the chain slot over a newer one's, stranding a cell on stale
 * content behind an advanced cursor. Mirror events carry parentId: null
 * and apply under their own monotonic `upstream_seq` guard instead (see
 * the 'source.cell.mirror' case above).
 */
export const CHAIN_MUTATING_KINDS = new Set<string>([
  'source.cell.create',
  'source.cell.commit',
  'source.cell.delete',
  'source.cell.reorder',
  'target.cell.create',
  'target.cell.commit',
  'target.cell.delete',
  'target.cell.reorder',
])

/**
 * THE single chain-mutating predicate (audit ARCH-4). route.ts previously
 * kept a parallel 17-kind deny-list; for every kind in the EventKind union
 * the two classifications were verified identical (8 chain-mutating kinds +
 * 17 excluded = the full 25-kind union), so collapsing to this allow-list
 * preserves current behavior exactly. A future kind is non-chain-mutating
 * unless added here — it projects unconditionally instead of being silently
 * dropped as a "stale sibling" (the deny-list's default-unsafe failure mode).
 */
export function isChainMutatingKind(kind: string): boolean {
  return CHAIN_MUTATING_KINDS.has(kind)
}

/**
 * AQU-931: whether an event COMPETES for its AD-2 chain slot. Chain-mutating
 * kinds arbitrate first-child-of-parent — EXCEPT a parent-null cell delete.
 * That shape is the trusted tombstone (the AQU-747 mapper retraction and the
 * AQU-910 deletion-by-absence pass both mint deletes with parentId null): it
 * extends no chain, and arbitrating it at the genesis slot makes it LOSE to
 * the cell's own `source.cell.create` on replay — so a projection rebuild
 * silently resurrected every retracted cell. All three arbitration sites
 * (the live claim in handlers/cell-events.ts, rebuild.ts's in-memory
 * childKey, and isWinningChild's sibling filter) must use this predicate —
 * or replay diverges from live.
 */
export function isChainArbitrated(kind: string, parentId: string | null | undefined): boolean {
  if (!CHAIN_MUTATING_KINDS.has(kind)) return false
  if (parentId == null && (kind === 'source.cell.delete' || kind === 'target.cell.delete')) {
    return false
  }
  return true
}

/**
 * AQU-1767: a removal that was later undone (`source.cell.restore` stamps its
 * archive `restored_by`) holds no slot any more. The restore releases its
 * `chain_claims` row, but the winner rules read the `events` log, where the
 * old removal stays the parent's first child forever — so without this every
 * later remove (or reorder) of the restored row lost as a "stale sibling".
 * Kept in step with `prefetchChainWinners` in route.ts.
 */
export const RESTORED_REMOVAL_SQL = `EXISTS (SELECT 1 FROM removed_cell_archive a
            WHERE a.delete_event_id = events.id AND a.restored_by IS NOT NULL)`

/**
 * AD-2 first-child-of-parent guard. Returns true if this event is the
 * winning child for its `(project_id, file_id, cell_id, parent_id)` — that
 * is, no other CHAIN-MUTATING event with the same key has been accepted
 * yet.
 *
 * On `false`, the caller MUST skip the projection update; the event row
 * itself still lands in `events` so per-cell history can surface it.
 *
 * The check is naturally idempotent: replaying the winning event sees
 * its own row as the existing one and still returns true.
 *
 * Genesis events (`parent_id IS NULL`) follow the same rule — the first
 * `*.cell.create` for a (project, file, cell) wins.
 *
 * Validation events (cell.validate / cell.unvalidate) and file-level
 * events bypass the guard entirely (they're caller-skipped).
 */
export async function isWinningChild(
  db: AquillaDb,
  candidate: PersistedEvent,
): Promise<boolean> {
  if (!candidate.fileId || !candidate.cellId) {
    // File-level events have no chain — always "winning".
    return true
  }
  // A non-arbitrated event (parent-null delete tombstone) never competes —
  // and never blocks a competitor (see the sibling loop below). AQU-931.
  if (!isChainArbitrated(candidate.kind, candidate.parentId)) return true

  // Build the SQL with a NULL-aware parent_id predicate. We also filter
  // to chain-mutating kinds so a sibling validation event doesn't block a
  // legitimate commit from advancing the projection.
  //
  // Siblings only compete within the same side/lane namespace: source edits,
  // the default target lane, and every named target lane advance separately.
  // `payload` is TEXT, so qualification runs in JS (dialect-portable; no
  // jsonb cast). The LIMIT bounds the scan; a truncated scan can only produce
  // a false "winner", while the atomic chain_claims gate remains authoritative
  // for in-flight races.
  const parentIsNull = candidate.parentId === null || candidate.parentId === undefined
  const kindList = [...CHAIN_MUTATING_KINDS].map((k) => `'${k}'`).join(', ')
  const sql = parentIsNull
    ? `SELECT id, server_seq, kind, payload FROM events
       WHERE project_id = ? AND file_id = ? AND cell_id = ?
         AND parent_id IS NULL
         AND kind IN (${kindList})
         AND (id = ? OR NOT ${RESTORED_REMOVAL_SQL})
       ORDER BY server_seq ASC, id ASC
       LIMIT 100`
    : `SELECT id, server_seq, kind, payload FROM events
       WHERE project_id = ? AND file_id = ? AND cell_id = ? AND parent_id = ?
         AND kind IN (${kindList})
         AND (id = ? OR NOT ${RESTORED_REMOVAL_SQL})
       ORDER BY server_seq ASC, id ASC
       LIMIT 100`

  const stmt = parentIsNull
    ? db.prepare(sql).bind(candidate.projectId, candidate.fileId, candidate.cellId, candidate.id)
    : db.prepare(sql).bind(candidate.projectId, candidate.fileId, candidate.cellId, candidate.parentId, candidate.id)

  const { results } = await stmt.all<{ id: string; server_seq: number; kind: string; payload: string }>()

  const candidateParentKey = eventQualifiedParentKey(
    candidate.parentId,
    candidate.kind,
    candidate.payload,
  )
  for (const row of results ?? []) {
    // Non-arbitrated siblings (parent-null delete tombstones) hold no slot —
    // they must not beat a later genesis create to it (AQU-931).
    if (parentIsNull && !isChainArbitrated(row.kind, null)) continue
    let rowPayload: unknown = null
    try {
      rowPayload = JSON.parse(row.payload)
    } catch {
      // Invalid historical payloads cannot qualify a named target lane, but
      // still arbitrate deterministically in their side/default namespace.
    }
    const rowParentKey = eventQualifiedParentKey(candidate.parentId, row.kind, rowPayload)
    if (rowParentKey !== candidateParentKey) continue

    // The earliest same-namespace sibling is this candidate → first child (or an
    // idempotent replay of the winner); anything else beat us to the slot.
    return row.id === candidate.id
  }

  // No same-namespace sibling yet → this one is the first child, wins.
  return true
}
