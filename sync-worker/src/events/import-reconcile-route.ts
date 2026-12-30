// POST /import/reconcile — safe source re-import for an existing file.
//
// Re-import is intentionally a different operation from genesis /import:
// incoming units are matched to the existing source projection, matched units
// retain their cell_id, absent incoming units are retained, and target rows are
// never overwritten. This preserves lane translations, comments, assignments,
// audio, and every other table keyed by the logical cell id.
//
// The route writes one atomic transaction. A synthetic file-level chain claim
// makes concurrent re-imports all-or-nothing; ordinary per-cell claims prevent
// a re-import from overwriting a concurrent source edit. Losing source events
// remain as stale siblings in history, matching the normal AD-2 contract.

import { withLongOperationTimeout, type AquillaDb, type AquillaStatement } from '../../../db/shim/postgres'
import { verifyDocScope, verifySyncToken } from '../auth'
import { withCors } from '../cors'
import { notifyProjectDoFileProgressChanged } from '../project-progress-broadcast'
import {
  buildChainClaimStmt,
  eventQualifiedParentKey,
  parentKeyOf,
  readClaimWinners,
  slotKey,
  type ChainSlot,
} from './chain-claims'
import { allocateSeqRange, buildSettleSeqRangeStmt, type SeqEventInsertRow } from './event-insert'
import {
  classifyMatchBands,
  matchImportContent,
  normalizeForMatch,
  orderSourceCellsByAnchor,
  type ContentMatchCell,
  type MatchBand,
} from './import-content-match'
import { buildBulkSourceCellCreateStmt, buildEventProjectionStmts, contentHash, fileCountersRecomputeStmt, type PersistedEvent } from './event-projection'
import { loadVirtualSourceFile } from '../../../db/shared/virtual-source-store'
import { buildVirtualFileProgressStmts } from './virtual-progress'
import { assignDeclaredLanguages, readDeclaredLanguages } from '../../../db/shared/file-declared-languages'
import { laneIdResolveFromColSql } from './lane-id-sql'
import { wireLegacyTagSql } from '../../../db/shared/lane-sql'
import { fullProgressRecomputeStmts } from './progress-projection'
import { buildForkClone, targetEventKey, type ForkTargetRow, type ForkValidatorRow } from './import-reconcile-fork'
import { buildReviewEvents } from './import-reconcile-review'
import { ROLE } from './role-policy'
import { liveWriteGrantRefusal } from './membership'
import { buildImportValidationStmts, importValidationAllowed, VALIDATED_ON_IMPORT_KEY } from './import-validation'
import type { EventPayloads } from './types'
import { MAX_IMPORT_REQUEST_BODY_BYTES } from '../../../shared/import-contract'
import { readTextBodyWithLimit } from '../../../shared/http-body-limit'

const PATH = '/import/reconcile'
const BULK_ROWS = 750
export const MAX_RECONCILE_CELLS = 50_000
const FILE_CLAIM_CELL_ID = '__aquilla_file_reimport__'

export interface ReconcileRouteEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  ProjectSync?: DurableObjectNamespace
  /** AQU-2459 Phase B: R2 bucket holding revision manifests for virtual source files. */
  SNAPSHOTS?: R2Bucket
}

export interface ReconcileFileMeta {
  id: string
  name: string
  fileType?: string
  role?: string
  kind?: string
  bookCode?: string
  importFormat?: string
  parserVersion?: string
  sourceLanguage?: string
  targetLanguage?: string
  sourceTextDirection?: 'ltr' | 'rtl'
  targetTextDirection?: 'ltr' | 'rtl'
  orderedBy?: string
  importManifest?: Record<string, unknown>
  corpusMarker?: string
}

export interface ReconcileImportCell {
  id: string
  cellId: string
  anchorCellId?: string | null
  value: string
  valueHtml?: string
  type?: string
  canonicalRef?: string
  startMs?: number
  endMs?: number
  sequenceIndex?: number
  medium?: string
  metadata?: Record<string, unknown>
}

interface ReconcileTarget {
  id: string
  cellId: string
  parentId: string
  value: string
  targetLang?: string
}

interface ReconcileBody {
  projectId: string
  fileId: string
  file: ReconcileFileMeta
  cells: ReconcileImportCell[]
  targets?: ReconcileTarget[]
  /** AQU-2997: validate `targets` as they land, when the importer may validate here. */
  validateTargets?: boolean
  artifactId?: string
  rawSourceFormat?: string
  clientTs?: number
  /**
   * Sidebar re-import. Off for the collision dialog's "Update existing",
   * which keeps validation and leaves removed units in place.
   */
  reviewChangedSource?: boolean
  /** Clone `sourceFileId` onto `fileId`, then apply the review pass there. */
  fork?: boolean
  sourceFileId?: string
}

export interface ExistingImportCell {
  cellId: string
  eventId: string
  value: string
  valueHtml: string | null
  type: string | null
  canonicalRef: string | null
  anchorCellId: string | null
  startMs: number | null
  endMs: number | null
  sequenceIndex: number | null
  medium: string | null
  metadata: Record<string, unknown>
}

export interface ReconcilePlannedCell {
  incoming: ReconcileImportCell
  originalCellId: string
  finalCellId: string
  parentId: string | null
  changed: boolean
  matchKind: 'unit-key' | 'cell-id' | 'canonical-ref' | 'content-ice' | 'content-exact' | 'new'
  /** AQU-1394: how this unit's source text compares to the previous version. */
  matchBand: MatchBand
}

export interface ReconciliationPlan {
  cells: ReconcilePlannedCell[]
  retainedMissing: string[]
}

interface ExistingFileRow {
  id: string
  name: string
  role: string | null
  kind: string | null
  book_code: string | null
  source_file_id: string | null
  anchor_file_id: string | null
  event_id: string
  meta: unknown
  deleted_at: number | null
}

function objectRecord(value: unknown): Record<string, unknown> {
  let current = value
  // A bounded loop accepts metadata double-encoded by older postgres.js
  // projections without allowing adversarial nested JSON strings to recurse.
  for (let depth = 0; depth < 3 && typeof current === 'string'; depth += 1) {
    try {
      current = JSON.parse(current) as unknown
    } catch {
      return {}
    }
  }
  return current && typeof current === 'object' && !Array.isArray(current)
    ? current as Record<string, unknown>
    : {}
}

function unitKey(metadata: unknown): string | null {
  const value = objectRecord(metadata).aquillaImport
  const key = objectRecord(value).unitKey
  return typeof key === 'string' && key.trim() ? key.trim() : null
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function nullableString(value: string | undefined): string | null {
  return value === undefined ? null : value
}

function nullableNumber(value: number | undefined): number | null {
  return value === undefined ? null : value
}

function sameProjectedSource(
  incoming: ReconcileImportCell,
  existing: ExistingImportCell,
  mappedAnchor: string | null,
): boolean {
  return existing.value === (incoming.value ?? '')
    && existing.valueHtml === nullableString(incoming.valueHtml)
    && existing.type === nullableString(incoming.type)
    && existing.canonicalRef === nullableString(incoming.canonicalRef)
    && existing.anchorCellId === mappedAnchor
    && existing.startMs === nullableNumber(incoming.startMs)
    && existing.endMs === nullableNumber(incoming.endMs)
    && existing.sequenceIndex === nullableNumber(incoming.sequenceIndex)
    && existing.medium === nullableString(incoming.medium)
    && stableJson(existing.metadata) === stableJson(incoming.metadata ?? {})
}

function uniqueIndex<T>(items: T[], keyOf: (item: T) => string | null): Map<string, T> {
  const result = new Map<string, T>()
  const duplicates = new Set<string>()
  for (const item of items) {
    const key = keyOf(item)
    if (!key) continue
    if (result.has(key)) duplicates.add(key)
    else result.set(key, item)
  }
  for (const duplicate of duplicates) result.delete(duplicate)
  return result
}

/** Pure, deterministic identity reconciliation used by the route and tests. */
export function planImportReconciliation(
  incoming: ReconcileImportCell[],
  existing: ExistingImportCell[],
): ReconciliationPlan {
  const incomingUnitKeys = new Set<string>()
  const incomingCellIds = new Set<string>()
  for (const cell of incoming) {
    const key = unitKey(cell.metadata)
    if (!key) throw new Error('every re-imported cell needs metadata.aquillaImport.unitKey')
    if (key.length > 1024) throw new Error(`unit key is too long: ${key.slice(0, 80)}`)
    if (incomingUnitKeys.has(key)) throw new Error(`duplicate incoming unit key: ${key}`)
    if (!cell.cellId) throw new Error('every re-imported cell needs a cellId')
    if (incomingCellIds.has(cell.cellId)) throw new Error(`duplicate incoming cell id: ${cell.cellId}`)
    incomingUnitKeys.add(key)
    incomingCellIds.add(cell.cellId)
  }

  const existingByUnitKey = uniqueIndex(existing, (cell) => unitKey(cell.metadata))
  const duplicateExistingKeys = new Set<string>()
  for (const cell of existing) {
    const key = unitKey(cell.metadata)
    if (key && !existingByUnitKey.has(key)) duplicateExistingKeys.add(key)
  }
  for (const key of incomingUnitKeys) {
    if (duplicateExistingKeys.has(key)) {
      throw new Error(`existing file has ambiguous duplicate unit key: ${key}`)
    }
  }

  const existingByCellId = new Map(existing.map((cell) => [cell.cellId, cell]))
  const existingByCanonicalRef = uniqueIndex(existing, (cell) => cell.canonicalRef?.trim() || null)
  const usedExisting = new Set<string>()
  interface PreliminaryMatch {
    incoming: ReconcileImportCell
    existing: ExistingImportCell | undefined
    finalCellId: string
    parentId: string | null
    matchKind: ReconcilePlannedCell['matchKind']
  }
  const preliminary: PreliminaryMatch[] = incoming.map((cell) => {
    const key = unitKey(cell.metadata)!
    let matched = existingByUnitKey.get(key)
    let matchKind: ReconcilePlannedCell['matchKind'] = 'unit-key'
    if (!matched) {
      matched = existingByCellId.get(cell.cellId)
      matchKind = 'cell-id'
    }
    if (!matched && cell.canonicalRef?.trim()) {
      matched = existingByCanonicalRef.get(cell.canonicalRef.trim())
      matchKind = 'canonical-ref'
    }
    if (matched && usedExisting.has(matched.cellId)) {
      throw new Error(`multiple incoming units resolve to existing cell ${matched.cellId}`)
    }
    if (matched) usedExisting.add(matched.cellId)
    return {
      incoming: cell,
      existing: matched,
      finalCellId: matched?.cellId ?? (
        existingByCellId.has(cell.cellId) ? crypto.randomUUID() : cell.cellId
      ),
      parentId: matched?.eventId ?? null,
      matchKind: matched ? matchKind : 'new',
    }
  })

  // AQU-1394 — content matching, the second half of the pairing.
  //
  // Identity is authoritative only while the parser's key still means the same
  // unit. A docx unit key is derived from paragraph position, so inserting a
  // paragraph slides every key down one: v2's keys all still resolve, but each
  // now points at the previous paragraph's cell, and every translation would
  // be filed against text it doesn't translate.
  //
  // So a pair is *locked* only when identity matched AND the source text is
  // unchanged. Everything else is offered to content matching, which pairs on
  // the text itself plus its neighbours. Keeping the old cell id is what
  // carries the translation forward — targets, comments, audio and assignments
  // are all keyed by the logical cell and follow it for free, while the old
  // source event stays in the chain as history.
  const contentCells = (cells: readonly { cellId: string; value?: string }[]): ContentMatchCell[] =>
    cells.map((cell) => ({ cellId: cell.cellId, value: cell.value ?? '' }))
  const incomingContent = contentCells(incoming)
  const existingContent = contentCells(orderSourceCellsByAnchor(existing))

  const lockedExistingByIncoming = new Map<string, string>()
  for (const cell of preliminary) {
    if (!cell.existing) continue
    if (normalizeForMatch(cell.existing.value) !== normalizeForMatch(cell.incoming.value ?? '')) continue
    lockedExistingByIncoming.set(cell.incoming.cellId, cell.existing.cellId)
  }
  const { adopted } = matchImportContent(incomingContent, existingContent, lockedExistingByIncoming)

  // Settle every content adoption before any unlocked identity pair is kept —
  // otherwise the first unit in the file keeps a cell that the unit two rows
  // down has an exact-text claim on, and the reshuffle stops one short.
  const claimed = new Set(lockedExistingByIncoming.values())
  for (const cell of preliminary) {
    if (lockedExistingByIncoming.has(cell.incoming.cellId)) continue
    const adoption = adopted.get(cell.incoming.cellId)
    const adoptedCell = adoption ? existingByCellId.get(adoption.cellId) : undefined
    if (!adoption || !adoptedCell || claimed.has(adoptedCell.cellId)) continue
    claimed.add(adoptedCell.cellId)
    cell.existing = adoptedCell
    cell.finalCellId = adoptedCell.cellId
    cell.parentId = adoptedCell.eventId
    cell.matchKind = adoption.quality === 'ice' ? 'content-ice' : 'content-exact'
  }
  for (const cell of preliminary) {
    if (lockedExistingByIncoming.has(cell.incoming.cellId)) continue
    if (adopted.has(cell.incoming.cellId) && cell.existing) continue
    // No content match: keep the identity pair, unless content matching handed
    // that cell to a unit with better evidence.
    if (cell.existing && !claimed.has(cell.existing.cellId)) {
      claimed.add(cell.existing.cellId)
      continue
    }
    if (!cell.existing) continue
    // Displaced — its identity pair went to the unit whose text actually
    // matches, so this one is genuinely new content.
    cell.existing = undefined
    cell.parentId = null
    cell.matchKind = 'new'
    cell.finalCellId = existingByCellId.has(cell.incoming.cellId)
      ? crypto.randomUUID()
      : cell.incoming.cellId
  }

  const bands = classifyMatchBands(
    incomingContent,
    existingContent,
    new Map(preliminary.flatMap((cell) => (
      cell.existing ? [[cell.incoming.cellId, cell.existing.cellId] as const] : []
    ))),
  )

  const finalIdByIncomingId = new Map(preliminary.map((cell) => [cell.incoming.cellId, cell.finalCellId]))
  const cells: ReconcilePlannedCell[] = preliminary.map((cell) => {
    const mappedAnchor = cell.incoming.anchorCellId
      ? finalIdByIncomingId.get(cell.incoming.anchorCellId)
        ?? (existingByCellId.has(cell.incoming.anchorCellId) ? cell.incoming.anchorCellId : null)
      : null
    const normalizedIncoming: ReconcileImportCell = {
      ...cell.incoming,
      cellId: cell.finalCellId,
      anchorCellId: mappedAnchor,
      // Parser-owned keys replace their prior values, while user/workflow
      // metadata (for example cast_name) survives a source re-import.
      metadata: cell.existing
        ? { ...cell.existing.metadata, ...(cell.incoming.metadata ?? {}) }
        : cell.incoming.metadata,
    }
    return {
      incoming: normalizedIncoming,
      originalCellId: cell.incoming.cellId,
      finalCellId: cell.finalCellId,
      parentId: cell.parentId,
      changed: cell.existing
        ? !sameProjectedSource(normalizedIncoming, cell.existing, mappedAnchor)
        : true,
      matchKind: cell.matchKind,
      matchBand: bands.get(cell.incoming.cellId) ?? 'new',
    }
  })

  return {
    cells,
    retainedMissing: existing.filter((cell) => !claimed.has(cell.cellId)).map((cell) => cell.cellId),
  }
}

function isBody(value: unknown): value is ReconcileBody {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const body = value as Record<string, unknown>
  if (typeof body.projectId !== 'string' || !body.projectId.trim()) return false
  if (typeof body.fileId !== 'string' || !body.fileId.trim()) return false
  if (!body.file || typeof body.file !== 'object' || Array.isArray(body.file)) return false
  const file = body.file as Record<string, unknown>
  if (typeof file.id !== 'string' || !file.id.trim()) return false
  if (typeof file.name !== 'string' || !file.name.trim()) return false
  if (!Array.isArray(body.cells)) return false
  if (body.targets !== undefined && !Array.isArray(body.targets)) return false
  if (body.artifactId !== undefined && typeof body.artifactId !== 'string') return false
  if (body.rawSourceFormat !== undefined && typeof body.rawSourceFormat !== 'string') return false
  if (body.clientTs !== undefined && (typeof body.clientTs !== 'number' || !Number.isFinite(body.clientTs))) return false
  if (body.reviewChangedSource !== undefined && typeof body.reviewChangedSource !== 'boolean') return false
  if (body.fork !== undefined && typeof body.fork !== 'boolean') return false
  if (body.fork === true && (typeof body.sourceFileId !== 'string' || !body.sourceFileId.trim() || body.sourceFileId === body.fileId)) {
    return false
  }

  const optionalNumber = (entry: unknown): boolean =>
    entry === undefined || (typeof entry === 'number' && Number.isFinite(entry))
  const optionalString = (entry: unknown): boolean => entry === undefined || typeof entry === 'string'
  const cellsValid = body.cells.every((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
    const cell = entry as Record<string, unknown>
    return typeof cell.id === 'string' && Boolean(cell.id)
      && typeof cell.cellId === 'string' && Boolean(cell.cellId)
      && typeof cell.value === 'string'
      && (cell.anchorCellId === undefined || cell.anchorCellId === null || typeof cell.anchorCellId === 'string')
      && optionalString(cell.valueHtml)
      && optionalString(cell.type)
      && optionalString(cell.canonicalRef)
      && optionalString(cell.medium)
      && optionalNumber(cell.startMs)
      && optionalNumber(cell.endMs)
      && optionalNumber(cell.sequenceIndex)
      && Boolean(cell.metadata && typeof cell.metadata === 'object' && !Array.isArray(cell.metadata))
  })
  if (!cellsValid) return false

  return (body.targets as unknown[] | undefined)?.every((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
    const target = entry as Record<string, unknown>
    return typeof target.id === 'string' && Boolean(target.id)
      && typeof target.cellId === 'string' && Boolean(target.cellId)
      && typeof target.value === 'string'
      && optionalString(target.parentId)
      && optionalString(target.targetLang)
  }) ?? true
}

async function firstExistingEventId(db: AquillaDb, ids: string[]): Promise<string | null> {
  const unique = [...new Set(ids)]
  for (let offset = 0; offset < unique.length; offset += 5_000) {
    const chunk = unique.slice(offset, offset + 5_000)
    if (chunk.length === 0) continue
    const placeholders = chunk.map(() => '?').join(', ')
    const row = await db.prepare(`SELECT id FROM events WHERE id IN (${placeholders}) LIMIT 1`)
      .bind(...chunk).first<{ id: string }>()
    if (row) return row.id
  }
  return null
}

function countWords(text: string): number {
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/).length : 0
}

function sourcePayload(cell: ReconcileImportCell): EventPayloads['source.cell.create'] {
  return {
    cellId: cell.cellId,
    anchorCellId: cell.anchorCellId ?? null,
    value: cell.value ?? '',
    ...(cell.valueHtml !== undefined ? { valueHtml: cell.valueHtml } : {}),
    ...(cell.type !== undefined ? { type: cell.type } : {}),
    ...(cell.canonicalRef !== undefined ? { canonicalRef: cell.canonicalRef } : {}),
    ...(cell.startMs !== undefined ? { startMs: cell.startMs } : {}),
    ...(cell.endMs !== undefined ? { endMs: cell.endMs } : {}),
    ...(cell.sequenceIndex !== undefined ? { sequenceIndex: cell.sequenceIndex } : {}),
    ...(cell.medium !== undefined ? { medium: cell.medium } : {}),
    ...(cell.metadata !== undefined ? { metadata: cell.metadata } : {}),
  }
}

function fileClaimGate(): string {
  return `EXISTS (
    SELECT 1 FROM chain_claims fc
     WHERE fc.project_id = ? AND fc.file_id = ? AND fc.cell_id = ?
       AND fc.parent_key = ? AND fc.event_id = ?
  )`
}

function buildBulkCellClaims(
  db: AquillaDb,
  events: PersistedEvent<'source.cell.create'>[],
  fileClaim: ChainSlot,
  fileEventId: string,
): AquillaStatement {
  const values = events.map(() => '(?, ?, ?, ?, ?)').join(', ')
  const binds: unknown[] = []
  for (const event of events) {
    binds.push(
      event.projectId,
      event.fileId,
      event.cellId,
      eventQualifiedParentKey(event.parentId, event.kind, event.payload),
      event.id,
    )
  }
  binds.push(fileClaim.projectId, fileClaim.fileId, fileClaim.cellId, fileClaim.parentKey, fileEventId)
  return db.prepare(
    `INSERT INTO chain_claims (project_id, file_id, cell_id, parent_key, event_id)
     SELECT v.project_id, v.file_id, v.cell_id, v.parent_key, v.event_id
     FROM (VALUES ${values}) AS v(project_id, file_id, cell_id, parent_key, event_id)
     WHERE ${fileClaimGate()}
     ON CONFLICT (project_id, file_id, cell_id, parent_key) DO NOTHING`,
  ).bind(...binds)
}

function buildCellClaimAssertion(
  db: AquillaDb,
  events: PersistedEvent<'source.cell.create'>[],
): AquillaStatement {
  const values = events.map(() => '(?, ?, ?, ?, ?)').join(', ')
  const binds: unknown[] = []
  for (const event of events) {
    binds.push(
      event.projectId,
      event.fileId,
      event.cellId,
      eventQualifiedParentKey(event.parentId, event.kind, event.payload),
      event.id,
    )
  }
  return db.prepare(
     `SELECT CASE
       WHEN COUNT(*) = ${events.length} THEN 1
       ELSE CAST(COUNT(*)::text || '-re-import-cell-claim-conflict' AS INTEGER)
     END AS all_claims_won
     FROM (VALUES ${values}) AS v(project_id, file_id, cell_id, parent_key, event_id)
     JOIN chain_claims cc
       ON cc.project_id = v.project_id AND cc.file_id = v.file_id
      AND cc.cell_id = v.cell_id AND cc.parent_key = v.parent_key
      AND cc.event_id = v.event_id`,
  ).bind(...binds)
}

function buildGatedEventInsert(
  db: AquillaDb,
  rows: SeqEventInsertRow[],
  fileClaim: ChainSlot,
  fileEventId: string,
): AquillaStatement {
  const cols = 12
  const values = rows.map(() => `(${Array(cols).fill('?').join(', ')})`).join(', ')
  const binds: unknown[] = []
  for (const row of rows) {
    binds.push(
      row.id, row.schemaVersion, row.projectId, row.fileId, row.cellId, row.parentId,
      row.kind, row.author, row.payloadJson, row.clientTs, row.serverTs, row.serverSeq,
    )
  }
  binds.push(fileClaim.projectId, fileClaim.fileId, fileClaim.cellId, fileClaim.parentKey, fileEventId)
  return db.prepare(
    `INSERT INTO events (
       id, schema_version, project_id, file_id, cell_id, parent_id, kind,
       author, payload, client_ts, server_ts, server_seq
     )
     SELECT v.id, v.schema_version::integer, v.project_id, v.file_id, v.cell_id,
       v.parent_id, v.kind, v.author, v.payload::jsonb, v.client_ts::bigint,
       v.server_ts::bigint, v.server_seq::bigint
     FROM (VALUES ${values}) AS v(
       id, schema_version, project_id, file_id, cell_id, parent_id, kind,
       author, payload, client_ts, server_ts, server_seq
     ) WHERE ${fileClaimGate()}
     ON CONFLICT (id) DO NOTHING`,
  ).bind(...binds)
}

function buildUngatedEventInsert(db: AquillaDb, rows: SeqEventInsertRow[]): AquillaStatement {
  const cols = 12
  const values = rows.map(() => `(${Array(cols).fill('?').join(', ')})`).join(', ')
  const binds: unknown[] = []
  for (const row of rows) {
    binds.push(
      row.id, row.schemaVersion, row.projectId, row.fileId, row.cellId, row.parentId,
      row.kind, row.author, row.payloadJson, row.clientTs, row.serverTs, row.serverSeq,
    )
  }
  return db.prepare(
    `INSERT INTO events (
       id, schema_version, project_id, file_id, cell_id, parent_id, kind,
       author, payload, client_ts, server_ts, server_seq
     )
     SELECT v.id, v.schema_version::integer, v.project_id, v.file_id, v.cell_id,
       v.parent_id, v.kind, v.author, v.payload::jsonb, v.client_ts::bigint,
       v.server_ts::bigint, v.server_seq::bigint
     FROM (VALUES ${values}) AS v(
       id, schema_version, project_id, file_id, cell_id, parent_id, kind,
       author, payload, client_ts, server_ts, server_seq
     )
     ON CONFLICT (id) DO NOTHING`,
  ).bind(...binds)
}

function appendProjectedEvents(
  db: AquillaDb,
  statements: AquillaStatement[],
  events: PersistedEvent[],
  seqStart: number,
  opts?: { virtualSourceTombstone?: boolean },
): void {
  if (events.length === 0) return
  const rows: SeqEventInsertRow[] = events.map((event, index) => ({
    id: event.id,
    schemaVersion: event.schemaVersion,
    projectId: event.projectId,
    fileId: event.fileId,
    cellId: event.cellId,
    parentId: event.parentId,
    kind: event.kind,
    author: event.author,
    payloadJson: JSON.stringify(event.payload),
    clientTs: event.clientTs,
    serverTs: event.serverTs,
    serverSeq: seqStart + index,
  }))
  for (let offset = 0; offset < rows.length; offset += BULK_ROWS) {
    statements.push(buildUngatedEventInsert(db, rows.slice(offset, offset + BULK_ROWS)))
  }
  for (const event of events) {
    buildEventProjectionStmts(db, event, statements, {
      deferFileCounters: true,
      virtualSourceTombstone: opts?.virtualSourceTombstone && event.kind === 'source.cell.delete',
    })
  }
}

function buildGatedSourceUpsert(
  db: AquillaDb,
  events: PersistedEvent<'source.cell.create'>[],
  fileClaim: ChainSlot,
  fileEventId: string,
): AquillaStatement {
  const values = events.map(() => `(${Array(24).fill('?').join(', ')})`).join(', ')
  const binds: unknown[] = []
  for (const event of events) {
    const payload = event.payload as EventPayloads['source.cell.create']
    const value = payload.value ?? ''
    binds.push(
      event.projectId, event.fileId, event.cellId, value, payload.valueHtml ?? null,
      payload.type ?? null, payload.canonicalRef ?? null, payload.anchorCellId ?? null,
      event.id, event.author, event.serverTs, countWords(value), contentHash(value),
      payload.startMs ?? null, payload.endMs ?? null, payload.medium ?? null,
      payload.sequenceIndex ?? null, payload.transcription ?? null, payload.cameraState ?? null,
      payload.metadata == null ? null : JSON.stringify(payload.metadata),
      event.projectId, event.fileId, event.cellId,
      eventQualifiedParentKey(event.parentId, event.kind, event.payload),
    )
  }
  binds.push(fileClaim.projectId, fileClaim.fileId, fileClaim.cellId, fileClaim.parentKey, fileEventId)
  return db.prepare(
    `INSERT INTO cells (
       project_id, file_id, cell_id, side, value, value_html, type,
       canonical_ref, anchor_cell_id, event_id, source_event_id,
       last_editor, last_edit_at, validated, word_count, content_hash,
       start_ms, end_ms, medium, sequence_index, transcription, camera_state, metadata,
       lane_id
     )
     SELECT v.project_id, v.file_id, v.cell_id, 'source', v.value, v.value_html, v.type,
       v.canonical_ref, v.anchor_cell_id, v.event_id, NULL,
       v.author, v.server_ts::bigint, 0, v.word_count::integer, v.content_hash,
       v.start_ms::bigint, v.end_ms::bigint, v.medium, v.sequence_index::double precision,
       v.transcription, v.camera_state, v.metadata::jsonb,
       ${laneIdResolveFromColSql('source', 'v.project_id')}
     FROM (VALUES ${values}) AS v(
       project_id, file_id, cell_id, value, value_html, type, canonical_ref, anchor_cell_id,
       event_id, author, server_ts, word_count, content_hash, start_ms, end_ms, medium,
       sequence_index, transcription, camera_state, metadata,
       claim_project_id, claim_file_id, claim_cell_id, claim_parent_key
     )
     WHERE ${fileClaimGate()}
       AND EXISTS (
         SELECT 1 FROM chain_claims cc
          WHERE cc.project_id = v.claim_project_id AND cc.file_id = v.claim_file_id
            AND cc.cell_id = v.claim_cell_id AND cc.parent_key = v.claim_parent_key
            AND cc.event_id = v.event_id
       )
     ON CONFLICT(project_id, file_id, cell_id, lane_id) DO UPDATE SET
       value = excluded.value, value_html = excluded.value_html, type = excluded.type,
       canonical_ref = excluded.canonical_ref, anchor_cell_id = excluded.anchor_cell_id,
       event_id = excluded.event_id, source_event_id = NULL,
       last_editor = excluded.last_editor, last_edit_at = excluded.last_edit_at,
       word_count = excluded.word_count, content_hash = excluded.content_hash,
       start_ms = excluded.start_ms, end_ms = excluded.end_ms, medium = excluded.medium,
       sequence_index = excluded.sequence_index, transcription = excluded.transcription,
       camera_state = excluded.camera_state, metadata = excluded.metadata,
       tombstoned_at = NULL,
       lane_id = COALESCE(excluded.lane_id, cells.lane_id)`,
  ).bind(...binds)
}

function buildTargetEventInsert(
  db: AquillaDb,
  rows: SeqEventInsertRow[],
  laneByEventId: Map<string, string>,
  fileClaim: ChainSlot,
  fileEventId: string,
  skipSourceRowCheck = false,
): AquillaStatement {
  const values = rows.map(() => `(${Array(13).fill('?').join(', ')})`).join(', ')
  const binds: unknown[] = []
  for (const row of rows) {
    binds.push(
      row.id, row.schemaVersion, row.projectId, row.fileId, row.cellId, row.parentId,
      row.kind, row.author, row.payloadJson, row.clientTs, row.serverTs, row.serverSeq,
      laneByEventId.get(row.id) ?? '',
    )
  }
  binds.push(fileClaim.projectId, fileClaim.fileId, fileClaim.cellId, fileClaim.parentKey, fileEventId)
  const sourceExistsClause = skipSourceRowCheck
    ? ''
    : `AND EXISTS (
         SELECT 1 FROM cells source
          WHERE source.project_id = v.project_id AND source.file_id = v.file_id
            AND source.cell_id = v.cell_id AND source.side = 'source'
            AND source.event_id = v.parent_id
       )`
  return db.prepare(
    `INSERT INTO events (
       id, schema_version, project_id, file_id, cell_id, parent_id, kind,
       author, payload, client_ts, server_ts, server_seq
     )
     SELECT v.id, v.schema_version::integer, v.project_id, v.file_id, v.cell_id, v.parent_id, v.kind,
       v.author, v.payload::jsonb, v.client_ts::bigint, v.server_ts::bigint, v.server_seq::bigint
     FROM (VALUES ${values}) AS v(
       id, schema_version, project_id, file_id, cell_id, parent_id, kind,
       author, payload, client_ts, server_ts, server_seq, target_lang
     )
     WHERE ${fileClaimGate()}
       ${sourceExistsClause}
       AND NOT EXISTS (
         SELECT 1 FROM cells target
          WHERE target.project_id = v.project_id AND target.file_id = v.file_id
            AND target.cell_id = v.cell_id AND target.side = 'target'
            AND target.lane_id = ${laneIdResolveFromColSql('target', 'v.project_id', 'v.target_lang')}
       )
     ON CONFLICT (id) DO NOTHING`,
  ).bind(...binds)
}

function buildGatedTargetInsert(
  db: AquillaDb,
  events: PersistedEvent<'target.cell.commit'>[],
  fileClaim: ChainSlot,
  fileEventId: string,
  skipSourceRowCheck = false,
): AquillaStatement {
  const values = events.map(() => `(${Array(12).fill('?').join(', ')})`).join(', ')
  const binds: unknown[] = []
  for (const event of events) {
    const payload = event.payload as EventPayloads['target.cell.commit']
    const value = payload.value ?? ''
    binds.push(
      event.projectId, event.fileId, event.cellId, payload.targetLang ?? '', value,
      payload.valueHtml ?? null, event.id, payload.sourceEventId ?? null,
      event.author, event.serverTs, countWords(value), contentHash(value),
    )
  }
  binds.push(fileClaim.projectId, fileClaim.fileId, fileClaim.cellId, fileClaim.parentKey, fileEventId)
  const sourceExistsClause = skipSourceRowCheck
    ? ''
    : `AND EXISTS (
         SELECT 1 FROM cells source
          WHERE source.project_id = v.project_id AND source.file_id = v.file_id
            AND source.cell_id = v.cell_id AND source.side = 'source'
            AND source.event_id = v.source_event_id
       )`
  return db.prepare(
    `INSERT INTO cells (
       project_id, file_id, cell_id, side, value, value_html, type,
       canonical_ref, anchor_cell_id, event_id, source_event_id,
       last_editor, last_edit_at, validated, word_count, content_hash, ai_drafted,
       lane_id
     )
     SELECT v.project_id, v.file_id, v.cell_id, 'target', v.value,
       v.value_html, NULL, NULL, NULL, v.event_id, v.source_event_id,
       v.author, v.server_ts::bigint, 0, v.word_count::integer, v.content_hash, 0,
       ${laneIdResolveFromColSql('target', 'v.project_id', 'v.target_lang')}
     FROM (VALUES ${values}) AS v(
       project_id, file_id, cell_id, target_lang, value, value_html, event_id,
       source_event_id, author, server_ts, word_count, content_hash
     )
     WHERE ${fileClaimGate()}
       ${sourceExistsClause}
     ON CONFLICT(project_id, file_id, cell_id, lane_id) DO NOTHING`,
  ).bind(...binds)
}

export function mergeFileMeta(existing: unknown, incoming: ReconcileFileMeta): Record<string, unknown> {
  const meta = { ...objectRecord(existing) }
  // AQU-1596: a re-import's language claim is recorded as declared, next to
  // whatever legacy keys the existing blob already carries (left untouched —
  // readers prefer the declared keys).
  assignDeclaredLanguages(meta, incoming.sourceLanguage, incoming.targetLanguage)
  if (incoming.sourceTextDirection) meta.sourceTextDirection = incoming.sourceTextDirection
  if (incoming.targetTextDirection) meta.targetTextDirection = incoming.targetTextDirection
  if (incoming.orderedBy) meta.orderedBy = incoming.orderedBy
  if (incoming.importManifest) meta.aquillaImport = incoming.importManifest
  if (incoming.importFormat) meta.importFormat = incoming.importFormat
  if (incoming.parserVersion) meta.parserVersion = incoming.parserVersion
  if (incoming.corpusMarker) meta.corpusMarker = incoming.corpusMarker
  return meta
}

async function runBatch(db: AquillaDb, statements: AquillaStatement[]): Promise<void> {
  if (statements.length === 0) return
  // The batch ends in the same full-file counter scan as POST /import finalize.
  // That scan is what blows the 15s request-path statement_timeout on a large
  // study-Bible file, so the whole write runs under the registered ceiling.
  const writeDb = withLongOperationTimeout(db, 'import-reconcile')
  if (writeDb.batchPipelined) await writeDb.batchPipelined(statements)
  else await writeDb.batch(statements)
}

export async function handleImportReconcileRequest(
  request: Request,
  env: ReconcileRouteEnv,
  ctx?: ExecutionContext,
): Promise<Response | null> {
  const url = new URL(request.url)
  if (url.pathname !== PATH) return null
  if (request.method !== 'POST') return withCors(new Response('method not allowed', { status: 405 }), request)
  if (!env.SYNC_SECRET_KEY) return withCors(new Response('SYNC_SECRET_KEY not configured', { status: 500 }), request)
  if (!env.AQUILLA_PG) return withCors(new Response('AQUILLA_PG binding not configured', { status: 500 }), request)

  // AQU-1882 (following AQU-1858 on POST /import): authenticate and size-gate
  // BEFORE the body is materialized. Parsing first let an unauthenticated
  // caller spend the isolate's shared ~128 MB on a body this route was always
  // going to refuse, taking every other request on that isolate down with it.
  // Signature, audience and the PROJECT_LEAD+ floor need nothing from the
  // body; only the (project, file) scope comparison does, and it runs below on
  // these same claims.
  const authHeader = request.headers.get('Authorization') ?? ''
  const auth = await verifySyncToken(
    authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null,
    env.SYNC_SECRET_KEY,
  )
  if (!auth.ok) return withCors(new Response(auth.reason, { status: auth.status }), request)
  if (auth.claims.role < ROLE.PROJECT_LEAD) {
    return withCors(new Response('role too low for source re-import', { status: 403 }), request)
  }

  const read = await readTextBodyWithLimit(request.headers, request.body, MAX_IMPORT_REQUEST_BODY_BYTES)
  if (!read.ok) {
    return withCors(Response.json({ error: read.error, maxBytes: read.maxBytes }, { status: read.status }), request)
  }

  let unknownBody: unknown
  try {
    unknownBody = JSON.parse(read.text)
  } catch {
    return withCors(new Response('invalid JSON body', { status: 400 }), request)
  }
  if (!isBody(unknownBody)) {
    return withCors(new Response('invalid re-import body', { status: 400 }), request)
  }
  const body = unknownBody

  // Auth, second half: the token must be scoped to the (project, file) the
  // body names.
  const scope = verifyDocScope(auth.claims, { projectId: body.projectId, fileId: body.fileId })
  if (!scope.ok) return withCors(new Response(scope.reason, { status: scope.status }), request)
  // [Pen test 2026-12-29] Still a member NOW, not only at mint time.
  const revoked = await liveWriteGrantRefusal(env.AQUILLA_PG, auth.claims, ROLE.PROJECT_LEAD)
  if (revoked) return withCors(new Response(revoked, { status: 403 }), request)

  if (body.cells.length > MAX_RECONCILE_CELLS) {
    return withCors(new Response(`re-import exceeds ${MAX_RECONCILE_CELLS} cells`, { status: 413 }), request)
  }
  const requestEventIds = [body.file.id, ...body.cells.map((cell) => cell.id), ...(body.targets ?? []).map((target) => target.id)]
  if (new Set(requestEventIds).size !== requestEventIds.length) {
    return withCors(new Response('re-import event ids must be unique', { status: 400 }), request)
  }

  const db = env.AQUILLA_PG
  const replay = await db.prepare(
    `SELECT id FROM events WHERE id = ? AND project_id = ? AND file_id = ? AND kind = 'file.create'`,
  ).bind(body.file.id, body.projectId, body.fileId).first<{ id: string }>()
  if (replay) {
    return withCors(Response.json({
      fileId: body.fileId,
      replayed: true,
      matched: 0,
      added: 0,
      changed: 0,
      unchanged: 0,
      ice: 0,
      exact: 0,
      retainedMissing: 0,
      importedTargets: 0,
    }), request)
  }
  const eventCollision = await db.prepare(`SELECT project_id, file_id FROM events WHERE id = ?`)
    .bind(body.file.id).first<{ project_id: string; file_id: string | null }>()
  if (eventCollision) return withCors(new Response('re-import event id already exists', { status: 409 }), request)
  const childEventCollision = await firstExistingEventId(db, requestEventIds.slice(1))
  if (childEventCollision) {
    return withCors(new Response(`re-import child event id already exists: ${childEventCollision}`, { status: 409 }), request)
  }

  const originFileId = body.fork ? body.sourceFileId! : body.fileId
  const file = await db.prepare(
    `SELECT id, name, role, kind, book_code, source_file_id, anchor_file_id,
            event_id, meta, deleted_at
       FROM files WHERE id = ? AND project_id = ?`,
  ).bind(originFileId, body.projectId).first<ExistingFileRow>()
  if (!file) return withCors(new Response('file not found', { status: 404 }), request)
  if (file.deleted_at != null) return withCors(new Response('cannot re-import a deleted file', { status: 409 }), request)
  if (body.fork) {
    const destination = await db.prepare(
      `SELECT id FROM files WHERE id = ? AND project_id = ?`,
    ).bind(body.fileId, body.projectId).first<{ id: string }>()
    if (destination) return withCors(new Response('fork destination already exists', { status: 409 }), request)
  }

  const virtualExisting = env.SNAPSHOTS
    ? await loadVirtualSourceFile(db, env.SNAPSHOTS, body.projectId, originFileId)
    : null
  const isVirtualDestination = !body.fork && virtualExisting !== null

  const existingRows = virtualExisting
    ? { results: [] }
    : await db.prepare(
        `SELECT cell_id, event_id, value, value_html, type, canonical_ref, anchor_cell_id,
                start_ms, end_ms, sequence_index, medium, metadata, hidden_at
           FROM cells
          WHERE project_id = ? AND file_id = ? AND side = 'source'`,
      ).bind(body.projectId, originFileId).all<{
        cell_id: string
        event_id: string
        value: string
        value_html: string | null
        type: string | null
        canonical_ref: string | null
        anchor_cell_id: string | null
        start_ms: number | null
        end_ms: number | null
        sequence_index: number | null
        medium: string | null
        metadata: unknown
        hidden_at: number | null
      }>()
  const hiddenAt = virtualExisting
    ? new Map(virtualExisting.rows.map((row) => [row.cell_id, row.hidden_at]))
    : new Map(existingRows.results.map((row) => [
        row.cell_id,
        row.hidden_at == null ? null : Number(row.hidden_at),
      ]))
  const existing: ExistingImportCell[] = virtualExisting
    ? virtualExisting.rows.map((row) => ({
        cellId: row.cell_id,
        eventId: row.event_id,
        value: row.value,
        valueHtml: row.value_html,
        type: row.type,
        canonicalRef: row.canonical_ref,
        anchorCellId: row.anchor_cell_id,
        startMs: row.start_ms,
        endMs: row.end_ms,
        sequenceIndex: row.sequence_index,
        medium: row.medium,
        metadata: row.metadata ?? {},
      }))
    : existingRows.results.map((row) => ({
        cellId: row.cell_id,
        eventId: row.event_id,
        value: row.value,
        valueHtml: row.value_html,
        type: row.type,
        canonicalRef: row.canonical_ref,
        anchorCellId: row.anchor_cell_id,
        startMs: row.start_ms == null ? null : Number(row.start_ms),
        endMs: row.end_ms == null ? null : Number(row.end_ms),
        sequenceIndex: row.sequence_index == null ? null : Number(row.sequence_index),
        medium: row.medium,
        metadata: objectRecord(row.metadata),
      }))
  const cloneSourceEventIds = new Map<string, string>()
  const cloneFileEventId = body.fork ? crypto.randomUUID() : null
  if (body.fork) {
    for (const cell of existing) {
      const id = crypto.randomUUID()
      cloneSourceEventIds.set(cell.cellId, id)
      cell.eventId = id
    }
  }

  let plan: ReconciliationPlan
  try {
    plan = planImportReconciliation(body.cells, existing)
  } catch (error) {
    return withCors(new Response(error instanceof Error ? error.message : String(error), { status: 409 }), request)
  }

  let artifact: { r2_key: string; size_bytes: number; metadata: unknown } | null = null
  if (body.artifactId) {
    artifact = await db.prepare(
      `SELECT r2_key, size_bytes, metadata FROM artifacts
        WHERE id::text = ? AND project_id = ? AND file_id = ? AND kind = 'source'`,
    ).bind(body.artifactId, body.projectId, body.fileId)
      .first<{ r2_key: string; size_bytes: number; metadata: unknown }>()
    if (!artifact) return withCors(new Response('source artifact not found', { status: 409 }), request)
  }
  if (Boolean(body.artifactId) !== Boolean(body.rawSourceFormat)) {
    return withCors(new Response('artifactId and rawSourceFormat must be provided together', { status: 400 }), request)
  }

  const author = typeof auth.claims.username === 'string' && auth.claims.username.trim()
    ? auth.claims.username
    : `user:${auth.claims.userId}`
  const clientTs = typeof body.clientTs === 'number' ? body.clientTs : Date.now()
  let serverTs = Date.now()
  const mergedMeta = mergeFileMeta(file.meta, body.file)
  const declaredForPayload = readDeclaredLanguages(mergedMeta)
  const filePayload: EventPayloads['file.create'] = {
    name: body.fork ? body.file.name : file.name,
    fileType: body.file.fileType ?? file.kind ?? file.role ?? 'codex',
    role: file.role ?? body.file.role,
    kind: file.kind ?? body.file.kind,
    bookCode: file.book_code ?? body.file.bookCode,
    sourceFileId: file.source_file_id ?? undefined,
    anchorFileId: file.anchor_file_id ?? undefined,
    importFormat: typeof mergedMeta.importFormat === 'string' ? mergedMeta.importFormat : undefined,
    parserVersion: typeof mergedMeta.parserVersion === 'string' ? mergedMeta.parserVersion : undefined,
    // AQU-1596: `mergeFileMeta` records the claim under the declared keys, so
    // read it back through the same contract (which still accepts the legacy
    // keys an untouched blob carries) rather than off the raw camelCase key.
    sourceLanguage: declaredForPayload.declaredSourceLanguage ?? undefined,
    targetLanguage: declaredForPayload.declaredTargetLanguage ?? undefined,
    sourceTextDirection: mergedMeta.sourceTextDirection === 'ltr' || mergedMeta.sourceTextDirection === 'rtl'
      ? mergedMeta.sourceTextDirection : undefined,
    targetTextDirection: mergedMeta.targetTextDirection === 'ltr' || mergedMeta.targetTextDirection === 'rtl'
      ? mergedMeta.targetTextDirection : undefined,
    orderedBy: typeof mergedMeta.orderedBy === 'string' ? mergedMeta.orderedBy : undefined,
    importManifest: objectRecord(mergedMeta.aquillaImport),
    corpusMarker: typeof mergedMeta.corpusMarker === 'string' ? mergedMeta.corpusMarker : undefined,
    projectionMeta: mergedMeta,
  }
  const fileEvent: PersistedEvent<'file.create'> = {
    id: body.file.id,
    schemaVersion: 1,
    projectId: body.projectId,
    fileId: body.fileId,
    cellId: null,
    parentId: body.fork ? cloneFileEventId : file.event_id,
    kind: 'file.create',
    author,
    payload: filePayload,
    clientTs,
    serverTs: serverTs++,
  }

  const review = body.reviewChangedSource === true || body.fork === true
  let forkEvents: PersistedEvent[] = []
  let reviewEvents: PersistedEvent[] = []
  let writeSourceIds: Set<string> | null = null
  if (review || body.fork) {
    const originTargets = await db.prepare(
      `SELECT cell_id, event_id, value, value_html, lane_id, ${wireLegacyTagSql("cells")} AS target_lang
         FROM cells WHERE project_id = ? AND file_id = ? AND side = 'target'`,
    ).bind(body.projectId, originFileId).all<{
      cell_id: string
      event_id: string
      value: string
      value_html: string | null
      lane_id: string | null
      target_lang: string
    }>()
    const validatorRows = review
      ? await db.prepare(
        `SELECT cv.cell_id, cv.username, cv.lane_id, cv.event_id,
                COALESCE(l.legacy_tag, '') AS target_lang
           FROM cell_validators cv
           LEFT JOIN lanes l ON l.id = cv.lane_id
          WHERE cv.project_id = ? AND cv.file_id = ?`,
      ).bind(body.projectId, originFileId).all<{
        cell_id: string
        username: string
        lane_id: string | null
        event_id: string
        target_lang: string
      }>()
      : { results: [] as { cell_id: string; username: string; lane_id: string | null; event_id: string; target_lang: string }[] }
    const forkTargets: ForkTargetRow[] = originTargets.results.map((row) => ({
      cellId: row.cell_id,
      eventId: row.event_id,
      value: row.value,
      valueHtml: row.value_html,
      laneId: row.lane_id,
      targetLang: row.target_lang ?? '',
    }))
    const forkValidators: ForkValidatorRow[] = validatorRows.results.map((row) => ({
      cellId: row.cell_id,
      username: row.username,
      laneId: row.lane_id,
      targetLang: row.target_lang ?? '',
      editEventId: row.event_id,
    }))
    const activeTargetIds = new Set(forkTargets.map((target) => target.eventId))
    let repinTargets = forkTargets.map((target) => ({
      cellId: target.cellId,
      laneId: target.laneId,
      eventId: target.eventId,
      targetLang: target.targetLang,
    }))
    if (body.fork && cloneFileEventId) {
      const clone = buildForkClone({
        projectId: body.projectId,
        fileId: body.fileId,
        fileEventId: cloneFileEventId,
        author,
        clientTs,
        file: { ...filePayload, name: body.file.name },
        cells: existing,
        sourceEventIds: cloneSourceEventIds,
        targets: forkTargets,
        validators: forkValidators.filter((validator) => activeTargetIds.has(validator.editEventId)),
        hiddenCellIds: new Set(
          [...hiddenAt.entries()].filter((entry) => entry[1] != null).map((entry) => entry[0]),
        ),
      })
      forkEvents = clone.events
      repinTargets = forkTargets.flatMap((target) => {
        const eventId = clone.targetEventIds.get(targetEventKey(target.cellId, target.laneId))
        return eventId ? [{ ...target, eventId }] : []
      })
    }
    if (review) {
      const built = buildReviewEvents({
        projectId: body.projectId,
        fileId: body.fileId,
        author,
        clientTs,
        serverTsStart: 0,
        plan,
        existingById: new Map(existing.map((cell) => [cell.cellId, cell])),
        hiddenAt,
        targets: repinTargets,
        validators: forkValidators.map((validator) => ({
          ...validator,
          editEventId: body.fork
            ? repinTargets.find((target) => target.cellId === validator.cellId && target.laneId === validator.laneId)?.eventId
              ?? validator.editEventId
            : validator.editEventId,
        })),
      })
      reviewEvents = built.events
      writeSourceIds = built.writeSourceIds
    }
  }

  const sourceEvents: PersistedEvent<'source.cell.create'>[] = plan.cells
    .filter((cell) => writeSourceIds ? writeSourceIds.has(cell.finalCellId) : cell.changed)
    .map((cell) => ({
      id: cell.incoming.id,
      schemaVersion: 1,
      projectId: body.projectId,
      fileId: body.fileId,
      cellId: cell.finalCellId,
      parentId: cell.parentId,
      kind: 'source.cell.create',
      author,
      payload: sourcePayload(cell.incoming),
      clientTs,
      serverTs: serverTs++,
    }))
  const writesSource = (cell: { finalCellId: string; changed: boolean }) =>
    writeSourceIds ? writeSourceIds.has(cell.finalCellId) : cell.changed
  const sourceEventByIncomingCell = new Map(plan.cells.map((cell) => [
    cell.originalCellId,
    writesSource(cell) ? cell.incoming.id : cell.parentId!,
  ]))
  const finalCellByIncomingCell = new Map(plan.cells.map((cell) => [cell.originalCellId, cell.finalCellId]))

  const existingTargetRows = await db.prepare(
    `SELECT cell_id, ${wireLegacyTagSql("cells")} AS target_lang FROM cells WHERE project_id = ? AND file_id = ? AND side = 'target'`,
  ).bind(body.projectId, body.fileId).all<{ cell_id: string; target_lang: string }>()
  const existingTargets = new Set(existingTargetRows.results.map((row) => `${row.cell_id}\0${row.target_lang}`))
  const targetEvents: PersistedEvent<'target.cell.commit'>[] = []
  // AQU-2997: settled once, before any event is built, so a refused flag is never stored.
  const validateTargets =
    !review &&
    body.validateTargets === true &&
    (body.targets?.length ?? 0) > 0 &&
    (await importValidationAllowed(db, body.projectId, auth.claims.role, author))
  if (!review) {
  for (const target of body.targets ?? []) {
    if (!target.id || !target.cellId || typeof target.value !== 'string') {
      return withCors(new Response('each target needs string id, cellId, and value', { status: 400 }), request)
    }
    const finalCellId = finalCellByIncomingCell.get(target.cellId)
    const sourceEventId = sourceEventByIncomingCell.get(target.cellId)
    const targetLang = target.targetLang ?? ''
    if (!finalCellId || !sourceEventId) {
      return withCors(new Response('each target must reference a source unit in this re-import', { status: 400 }), request)
    }
    if (existingTargets.has(`${finalCellId}\0${targetLang}`)) continue
    existingTargets.add(`${finalCellId}\0${targetLang}`)
    targetEvents.push({
      id: target.id,
      schemaVersion: 1,
      projectId: body.projectId,
      fileId: body.fileId,
      cellId: finalCellId,
      parentId: sourceEventId,
      kind: 'target.cell.commit',
      author,
      payload: {
        value: target.value,
        sourceEventId,
        ...(targetLang ? { targetLang } : {}),
        ...(validateTargets ? { [VALIDATED_ON_IMPORT_KEY]: true as const } : {}),
      },
      clientTs,
      serverTs: serverTs++,
    })
  }
  }

  for (const event of [...forkEvents, fileEvent, ...sourceEvents, ...targetEvents, ...reviewEvents]) {
    event.serverTs = serverTs++
  }

  const fileClaim: ChainSlot = {
    projectId: body.projectId,
    fileId: body.fileId,
    cellId: FILE_CLAIM_CELL_ID,
    parentKey: parentKeyOf(body.fork ? cloneFileEventId : file.event_id),
  }
  const allEventCount = forkEvents.length + 1 + sourceEvents.length + targetEvents.length + reviewEvents.length
  const seqBase = await allocateSeqRange(db, body.projectId, allEventCount)
  const sourceSeq = seqBase + forkEvents.length
  const sourceRows: SeqEventInsertRow[] = [fileEvent, ...sourceEvents].map((event, index) => ({
    id: event.id,
    schemaVersion: event.schemaVersion,
    projectId: event.projectId,
    fileId: event.fileId,
    cellId: event.cellId,
    parentId: event.parentId,
    kind: event.kind,
    author: event.author,
    payloadJson: JSON.stringify(event.payload),
    clientTs: event.clientTs,
    serverTs: event.serverTs,
    serverSeq: sourceSeq + index,
  }))
  const targetRows: SeqEventInsertRow[] = targetEvents.map((event, index) => ({
    id: event.id,
    schemaVersion: event.schemaVersion,
    projectId: event.projectId,
    fileId: event.fileId,
    cellId: event.cellId,
    parentId: event.parentId,
    kind: event.kind,
    author: event.author,
    payloadJson: JSON.stringify(event.payload),
    clientTs: event.clientTs,
    serverTs: event.serverTs,
    serverSeq: sourceSeq + sourceRows.length + index,
  }))

  const statements: AquillaStatement[] = []
  appendProjectedEvents(db, statements, forkEvents, seqBase)
  statements.push(buildChainClaimStmt(db, fileClaim, fileEvent.id))
  for (let offset = 0; offset < sourceEvents.length; offset += BULK_ROWS) {
    statements.push(buildBulkCellClaims(
      db,
      sourceEvents.slice(offset, offset + BULK_ROWS),
      fileClaim,
      fileEvent.id,
    ))
  }
  // Claims are inserted before any event/projection writes. If even one cell
  // lost to a concurrent source edit (or the file-level claim was lost), make
  // the transaction fail so no partial re-import or sidecar switch can land.
  for (let offset = 0; offset < sourceEvents.length; offset += BULK_ROWS) {
    statements.push(buildCellClaimAssertion(db, sourceEvents.slice(offset, offset + BULK_ROWS)))
  }
  for (let offset = 0; offset < sourceRows.length; offset += BULK_ROWS) {
    statements.push(buildGatedEventInsert(db, sourceRows.slice(offset, offset + BULK_ROWS), fileClaim, fileEvent.id))
  }
  statements.push(db.prepare(
    `UPDATE files SET
       role = ?, kind = ?, book_code = ?, source_file_id = ?, anchor_file_id = ?,
       event_id = ?, meta = ?, updated_at = ?
     WHERE id = ? AND project_id = ? AND ${fileClaimGate()}`,
  ).bind(
    file.role ?? body.file.role ?? null,
    file.kind ?? body.file.kind ?? body.file.fileType ?? null,
    file.book_code ?? body.file.bookCode ?? null,
    file.source_file_id,
    file.anchor_file_id,
    fileEvent.id,
    JSON.stringify(mergedMeta),
    serverTs,
    body.fileId,
    body.projectId,
    fileClaim.projectId, fileClaim.fileId, fileClaim.cellId, fileClaim.parentKey, fileEvent.id,
  ))
  for (let offset = 0; offset < sourceEvents.length; offset += BULK_ROWS) {
    statements.push(buildGatedSourceUpsert(db, sourceEvents.slice(offset, offset + BULK_ROWS), fileClaim, fileEvent.id))
  }
  if (artifact && body.rawSourceFormat) {
    statements.push(db.prepare(
      `INSERT INTO file_source_blobs (file_id, project_id, format, raw_source, r2_key, size_bytes, created_at)
       SELECT ?, ?, ?, NULL, ?, ?, ? WHERE ${fileClaimGate()}
       ON CONFLICT (file_id) DO UPDATE SET
         project_id = EXCLUDED.project_id, format = EXCLUDED.format, raw_source = NULL,
         r2_key = EXCLUDED.r2_key, size_bytes = EXCLUDED.size_bytes, created_at = EXCLUDED.created_at
       WHERE file_source_blobs.project_id = EXCLUDED.project_id`,
    ).bind(
      body.fileId, body.projectId, body.rawSourceFormat, artifact.r2_key,
      Number(artifact.size_bytes), serverTs,
      fileClaim.projectId, fileClaim.fileId, fileClaim.cellId, fileClaim.parentKey, fileEvent.id,
    ))
  }
  const laneByTargetEvent = new Map(targetEvents.map((event) => [
    event.id,
    (event.payload as EventPayloads['target.cell.commit']).targetLang ?? '',
  ]))
  for (let offset = 0; offset < targetRows.length; offset += BULK_ROWS) {
    statements.push(buildTargetEventInsert(
      db,
      targetRows.slice(offset, offset + BULK_ROWS),
      laneByTargetEvent,
      fileClaim,
      fileEvent.id,
      isVirtualDestination,
    ))
  }
  for (let offset = 0; offset < targetEvents.length; offset += BULK_ROWS) {
    statements.push(buildGatedTargetInsert(
      db,
      targetEvents.slice(offset, offset + BULK_ROWS),
      fileClaim,
      fileEvent.id,
      isVirtualDestination,
    ))
  }
  // AQU-2997: validate the translations this re-import just placed. Only a
  // target that landed is its cell's head, so a gated-out row gets nothing.
  statements.push(...buildImportValidationStmts(db, targetEvents))
  // AQU-2459 Phase B: if reviewEvents touch virtual source cells that were not
  // just upserted by sourceEvents (e.g. `source.cell.delete` or
  // `source.cell.metadata.patch` on an unchanged cell), seed their sparse
  // overlay rows first so the review UPDATEs / virtual tombstones land.
  if (isVirtualDestination && virtualExisting && reviewEvents.length > 0) {
    const upsertedSourceIds = new Set(sourceEvents.map((e) => e.cellId).filter(Boolean) as string[])
    const seedEvents: PersistedEvent<'source.cell.create'>[] = []
    const seededIds = new Set<string>()
    for (const ev of reviewEvents) {
      if (!ev.cellId || !ev.kind.startsWith('source.cell.') || ev.kind === 'source.cell.create') continue
      if (upsertedSourceIds.has(ev.cellId) || seededIds.has(ev.cellId)) continue
      const row = virtualExisting.byCellId.get(ev.cellId)
      if (!row) continue
      seededIds.add(ev.cellId)
      seedEvents.push({
        id: row.event_id,
        schemaVersion: 1,
        projectId: body.projectId,
        fileId: body.fileId,
        cellId: row.cell_id,
        parentId: null,
        kind: 'source.cell.create',
        author: row.last_editor ?? author,
        payload: {
          cellId: row.cell_id,
          anchorCellId: row.anchor_cell_id,
          value: row.value,
          ...(row.value_html != null ? { valueHtml: row.value_html } : {}),
          ...(row.type != null ? { type: row.type } : {}),
          ...(row.canonical_ref != null ? { canonicalRef: row.canonical_ref } : {}),
          ...(row.medium != null ? { medium: row.medium } : {}),
          ...(row.start_ms != null ? { startMs: row.start_ms } : {}),
          ...(row.end_ms != null ? { endMs: row.end_ms } : {}),
          ...(row.sequence_index != null ? { sequenceIndex: row.sequence_index } : {}),
          ...(row.metadata != null ? { metadata: row.metadata } : {}),
        },
        clientTs: row.last_edit_at,
        serverTs: row.last_edit_at,
      })
    }
    for (let offset = 0; offset < seedEvents.length; offset += BULK_ROWS) {
      statements.push(buildBulkSourceCellCreateStmt(db, seedEvents.slice(offset, offset + BULK_ROWS)))
    }
  }
  appendProjectedEvents(
    db,
    statements,
    reviewEvents,
    sourceSeq + sourceRows.length + targetEvents.length,
    { virtualSourceTombstone: isVirtualDestination },
  )
  if (review) {
    const settingsRow = await db.prepare(
      `SELECT settings FROM project_settings WHERE project_id = ?`,
    ).bind(body.projectId).first<{ settings: unknown }>()
    let validationCount = 1
    try {
      const raw = typeof settingsRow?.settings === 'string'
        ? JSON.parse(settingsRow.settings) as unknown
        : settingsRow?.settings
      const count = objectRecord(raw).validationCount
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) validationCount = Math.floor(count)
    } catch {
      validationCount = 1
    }
    statements.push(db.prepare(
      `UPDATE cells AS c
          SET validated = (
                SELECT CASE WHEN COUNT(*) >= ? THEN 1 ELSE 0 END
                  FROM cell_validators v
                 WHERE v.project_id = c.project_id AND v.file_id = c.file_id
                   AND v.cell_id = c.cell_id
                   AND v.lane_id IS NOT DISTINCT FROM c.lane_id
                   AND v.event_id = c.event_id
              ),
              endorsement_count = (
                SELECT COUNT(*)
                  FROM cell_validators v
                 WHERE v.project_id = c.project_id AND v.file_id = c.file_id
                   AND v.cell_id = c.cell_id
                   AND v.lane_id IS NOT DISTINCT FROM c.lane_id
                   AND v.event_id = c.event_id
              )
        WHERE c.project_id = ? AND c.file_id = ? AND c.side = 'target'`,
    ).bind(validationCount, body.projectId, body.fileId))
  }
  if (!isVirtualDestination) {
    statements.push(fileCountersRecomputeStmt(db, body.projectId, body.fileId, serverTs))
    statements.push(...fullProgressRecomputeStmts(db, body.projectId, body.fileId, serverTs))
  }
  statements.push(buildSettleSeqRangeStmt(db, body.projectId, seqBase))

  try {
    await runBatch(db, statements)
  } catch (error) {
    if (String(error).includes('re-import-cell-claim-conflict')) {
      return withCors(new Response('file changed during re-import; review and try again', { status: 409 }), request)
    }
    console.error("[import-reconcile] re-import failed:", error)
    return withCors(Response.json({ error: "Re-import failed" }, { status: 500 }), request)
  }
  const winners = await readClaimWinners(db, [fileClaim])
  if (winners.get(slotKey(fileClaim)) !== fileEvent.id) {
    return withCors(new Response('file changed during re-import; review and try again', { status: 409 }), request)
  }
  if (isVirtualDestination && env.SNAPSHOTS) {
    const vStmts = await buildVirtualFileProgressStmts(db, env.SNAPSHOTS, {
      projectId: body.projectId,
      fileId: body.fileId,
      updatedAt: serverTs,
    })
    if (vStmts && vStmts.length > 0) await runBatch(db, vStmts)
  }

  if (env.ProjectSync) {
    const notify = notifyProjectDoFileProgressChanged(env, body.projectId, body.fileId, false).catch((error) => {
      console.warn(`[re-import] ProjectSync notify failed for ${body.projectId}/${body.fileId}:`, error)
    })
    if (ctx) ctx.waitUntil(notify)
    else void notify
  }

  const matched = plan.cells.filter((cell) => cell.matchKind !== 'new').length
  const added = plan.cells.length - matched
  const changed = plan.cells.filter((cell) => cell.changed).length
  return withCors(Response.json({
    fileId: body.fileId,
    replayed: false,
    matched,
    added,
    changed,
    unchanged: plan.cells.length - changed,
    // AQU-1394 import summary bands — how v2's source text compares to v1's,
    // independent of `changed` (which also counts metadata/anchor drift).
    ice: plan.cells.filter((cell) => cell.matchBand === 'ice').length,
    exact: plan.cells.filter((cell) => cell.matchBand === 'exact').length,
    retainedMissing: plan.retainedMissing.length,
    importedTargets: targetEvents.length,
  }), request)
}
