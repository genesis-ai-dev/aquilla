// POST /import — bulk source-import fast path.
//
// The generic POST /events route does, per event, two DB reads (idempotency
// lookup + AD-2 first-child-of-parent guard) before the projection write. For
// a 31k-verse eBible that's ~62k subrequests, so the client is forced to drip
// 100 events per request — hundreds of round trips, minutes of latency.
//
// A *fresh* source import has a known shape: one `file.create` plus N genesis
// `source.cell.create` events (parent_id = null, unique cell ids, no prior
// siblings). For that shape the per-event guards are unnecessary:
//   - idempotency: the `events` INSERT is `INSERT OR IGNORE` and the `cells`
//     projection is an upsert, so replaying a chunk is naturally safe.
//   - parent-chain: a genesis create with no existing sibling always wins.
//
// So this route skips both reads and writes the same rows the dispatcher
// would, but SET-BASED: one server_seq range allocation per request
// (event-insert.ts allocateSeqRange), then multi-row INSERTs for the events
// log and the cells projection. The Postgres shim executes batch statements
// as sequential round trips, so the old 2-statements-per-cell shape cost
// ~3000 round trips (~100s of wall clock) per 1500-cell chunk; the bulk
// shape is ~6 statements per chunk. Rows stay byte-identical to the
// dispatcher's (buildBulkSourceCellCreateStmt mirrors the single-row case).
//
// Auth mirrors authorize(): a valid `aud=sync` token scoped to (projectId,
// fileId), role >= PROJECT_LEAD (source.* is importer/lead-only per
// role-policy.ts). Author is bound to the token, never the request body.

import { verifyDocScope, verifySyncToken, verifyTokenForProject, type SyncTokenClaims } from '../auth'
import type { EventKind, RawEvent } from './types'
import { youTubeVideoId } from '../../../src/lib/video/youtube'
import { ROLE, requiredRoleFor } from './role-policy'
import { liveWriteGrantRefusal } from './membership'
import { audioEventRefusal, STORED_TAKE_COLUMNS, type StoredTake } from './audio-event-rules'
import { loadTargetLanes } from './lane-read-wall'
import { laneReadWallEnabled } from '../../../src/lib/lanes/write-wall'
import { fileScopeRefusal } from '../audio-write-guard'
import { stampToolProvenance, toolClaimVerified } from './tool-provenance'
import { EXTENSION_DATA_ROLE } from '../../../shared/tools/file-extension'
import { withCors } from '../cors'
import { buildImportValidationStmts, importValidationAllowed, VALIDATED_ON_IMPORT_KEY } from './import-validation'
import {
  buildEventProjectionStmts,
  buildBulkSourceCellCreateStmt,
  buildBulkTargetCellCommitStmt,
  fileCountersRecomputeStmt,
  laneOfEvent,
  type PersistedEvent,
} from './event-projection'
import { dataTargetTagsFromEvents, ensureBlankTargetBridgeStmt, ensureProjectLanes } from '../../../db/shared/lanes'
import { firstTargetLaneStmts } from '../../../db/shared/lane-grants'
import {
  allocateSeqRange,
  buildBulkEventInsertStmt,
  buildBulkEventInsertStmts,
  buildSettleSeqRangeStmt,
} from './event-insert'
import { fullProgressRecomputeStmts } from './progress-projection'
import { buildVirtualFileProgressStmts } from './virtual-progress'
import { loadVirtualSourceFile, virtualSourcePinHash } from '../../../db/shared/virtual-source-store'
import { withLongOperationTimeout } from '../../../db/shim/postgres'
import { notifyProjectDoFileProgressChanged } from '../project-progress-broadcast'
import { notifyLiveDownstreamsOfUpstreamChanges, type LaneTouch } from './link-notify'
import {
  MAX_BUFFERED_SOURCE_ARTIFACT_BYTES,
  MAX_CELL_TEXT_BYTES,
  MAX_IMPORT_REQUEST_BODY_BYTES,
} from '../../../shared/import-contract'
import { readTextBodyWithLimit } from '../../../shared/http-body-limit'
import { publishImportedTrack, type ImportedTrackPublication } from './import-track-publication'
import { promoteCaptionsToRows, type CaptionRowsPromotion } from './import-caption-promotion'

/** Rows per multi-row INSERT. Bounded by postgres.js's 65,534-bind-param
 *  ceiling: events rows bind 12 params, cells rows 20 → 1000 rows stays an
 *  order of magnitude under it while keeping SQL text small. */
const BULK_ROWS = 1000
// AQU-1861: a silence-split media import attaches one clip window per segment,
// and a long recording routinely splits into more segments than a Bible book
// has verses. The old 10,000 ceiling rejected those imports at the very last
// step — after every byte was uploaded and every cell written — and was itself
// above what this route could execute: the finalize built ONE events INSERT for
// all of them, and postgres.js refuses a statement binding 65,534+ values, so
// anything past ~5,461 attachments (12 binds/row) died with
// MAX_PARAMETERS_EXCEEDED before this check could ever have passed it.
//
// Every finalize statement is now bounded by BULK_ROWS (the events rows go
// through buildBulkEventInsertStmts, the existence checks are paged), so the
// ceiling is no longer a driver limit but a budget on how much work one request
// may fan out to: ~4 pipelined statements per attachment. 20,000 clears a
// silence-split recording of roughly eleven hours with headroom, while still
// stopping one request from spending the shared Postgres backend without bound.
const MAX_IMPORT_ATTACHMENTS = 20_000
const MAX_IMPORT_WORD_TIMINGS = 50_000

function optionalFiniteNonNegative(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value >= 0)
}

function validImportTimings(value: unknown): boolean {
  if (value === undefined) return true
  if (!Array.isArray(value) || value.length > MAX_IMPORT_WORD_TIMINGS) return false
  return value.every((timing) => {
    if (!timing || typeof timing !== 'object' || Array.isArray(timing)) return false
    const row = timing as Record<string, unknown>
    return (
      typeof row.word === 'string'
      && row.word.length <= 1024
      && optionalFiniteNonNegative(row.t0)
      && optionalFiniteNonNegative(row.t1)
      && typeof row.t0 === 'number'
      && typeof row.t1 === 'number'
      && row.t1 >= row.t0
      && Number.isSafeInteger(row.start)
      && Number.isSafeInteger(row.end)
      && (row.start as number) >= 0
      && (row.end as number) >= (row.start as number)
    )
  })
}

// The client chunks at 1500 cells/request (src/lib/sync/bulk-import.ts
// CHUNK). This is ~3x headroom for legitimate traffic while stopping a
// single request from fanning out into an unbounded number of bulk-INSERT
// statements against the shared Postgres (Neon) backend every project reads
// and writes through.
const MAX_CELLS_PER_REQUEST = 5000
// Per-field byte caps — generous for a single verse/segment/sentence-sized
// cell, but enough to stop one malformed/malicious cell from persisting a
// multi-MB blob into a row that every reader of the file re-fetches.
// `MAX_CELL_TEXT_BYTES` lives in shared/import-contract so the browser importer
// enforces the identical ceiling before uploading (AQU-990); this route stays
// the trust boundary that re-checks it.
const MAX_METADATA_BYTES = 64 * 1024

function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length
}

async function runImportBatch(
  db: AquillaDb,
  stmts: AquillaStatement[],
): Promise<void> {
  if (stmts.length === 0) return
  if (db.batchPipelined) {
    await db.batchPipelined(stmts)
    return
  }
  await db.batch(stmts)
}

/** The subset of `ids` that exist, looked up in BULK_ROWS-sized pages so one
 *  statement's bind count never grows with the request (AQU-1861). `sql` is
 *  given the page's placeholder list; `scope` binds ahead of the page. */
async function selectExistingIds(
  db: AquillaDb,
  ids: string[],
  sql: (placeholders: string) => string,
  scope: unknown[],
): Promise<Set<string>> {
  const present = new Set<string>()
  for (let i = 0; i < ids.length; i += BULK_ROWS) {
    const page = ids.slice(i, i + BULK_ROWS)
    const rows = await db
      .prepare(sql(page.map(() => '?').join(', ')))
      .bind(...scope, ...page)
      .all<{ id: string }>()
    for (const row of rows.results) present.add(row.id)
  }
  return present
}

export interface ImportRouteEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  ProjectSync?: DurableObjectNamespace
  LANE_READ_WALL?: string
  SNAPSHOTS?: R2Bucket
}

interface ImportFileMeta {
  name: string
  fileType?: string
  role?: string
  kind?: string
  bookCode?: string
  sourceFileId?: string
  anchorFileId?: string
  r2Key?: string
  importFormat?: string
  parserVersion?: string
  sourceLanguage?: string
  targetLanguage?: string
  sourceTextDirection?: 'ltr' | 'rtl'
  targetTextDirection?: 'ltr' | 'rtl'
  /** Timeline-segment-model order lens ('time' | 'sequence') → files.meta. */
  orderedBy?: string
  /** Compact normalized-import summary; per-unit locators are cell metadata. */
  importManifest?: Record<string, unknown>
  /** Sidebar folder — "OT"/"NT" or a named collection such as a Biblica title. */
  corpusMarker?: string
  /** Smart Extensions apiRev 7: files.meta.extension (shared/tools/file-extension.ts). */
  extension?: unknown
}

interface ImportCell {
  /** Client-minted event id (UUIDv7) — also the cell's chain head. */
  id: string
  cellId: string
  anchorCellId?: string | null
  value: string
  valueHtml?: string
  type?: string
  canonicalRef?: string
  startMs?: number
  endMs?: number
  // Timeline-segment-model (Scope A) — projected create-time onto the cell.
  sequenceIndex?: number
  medium?: string
  // Extensible per-cell metadata bucket (OBS frame attachments today),
  // persisted to cells.metadata JSONB by buildBulkSourceCellCreateStmt.
  metadata?: Record<string, unknown>
}

interface ImportTarget {
  id: string
  cellId: string
  parentId: string
  value: string
  valueHtml?: string
  targetLang?: string
}

interface ImportAudioAttachment {
  id: string
  cellId: string
  audioId: string
  url: string
  slot: 'recording' | 'generatedVoice'
  mimeType?: string
  voiceId?: string
  referenceAudioId?: string
  durationMs?: number
  trimStartMs?: number
  trimEndMs?: number
  timings?: Array<{ word: string; t0: number; t1: number; start: number; end: number }>
  transcription?: string
  /** AQU-1565 follow-up: `'source'` for the shared programme audio a media
   *  import attaches to every row. Absent is also `'source'` (AQU-1594). The route is
   *  already Project Lead+ (source import), the same floor authorize.ts sets
   *  for a `role: 'source'` attach from the outbox. */
  role?: 'dub' | 'source'
}

interface ImportBody {
  projectId: string
  fileId: string
  /** Present only on the first chunk → emits the genesis file.create. */
  file?: { id: string } & ImportFileMeta
  cells: ImportCell[]
  /** Bilingual genesis commits paired to source cells in this same chunk. */
  targets?: ImportTarget[]
  /** AQU-2997: validate `targets` as they land, when the importer may validate here. */
  validateTargets?: boolean
  /** Hide the file in the same transaction that creates it. */
  stageEventId?: string
  /** Smart Extensions apiRev 7: the extension running this import, with its
   *  tool session token. Verified before anything is written; stamped into
   *  events.provenance for the file.create and every cell. */
  toolOrigin?: unknown
  clientTs?: number
  /** Raw bytes of the source file for formats that need round-trip fidelity
   *  (USFM today). Sent once with the first chunk alongside `file`. Stored in
   *  `file_source_blobs`; the export route serialises this back with current
   *  cell values substituted. */
  rawSource?: string
  /** Tag for which parser/serializer pair to use on export. Required when
   *  rawSource is set. Currently only "usfm". */
  rawSourceFormat?: string
  /** Empty final request sent after concurrent source chunks finish. It emits
   * one accurate realtime progress invalidation and writes no cell events. */
  complete?: boolean
  /** Reveal only after every source/target chunk and artifact upload succeeds. */
  publishEventId?: string
  /** Media metadata persisted atomically with the reveal event. */
  attachments?: ImportAudioAttachment[]
  /** Attach a staged hidden caption file to this parent media timeline. */
  trackPublication?: ImportedTrackPublication
  /** AQU-1566: copy a caption content file into this linked video's rows. */
  captionPromotion?: CaptionRowsPromotion
  /** Linked picture, committed with the staged file reveal. */
  video?: { id: string; coreMediaUrl: string }
}

function isImportBody(x: unknown): x is ImportBody {
  if (typeof x !== 'object' || x === null) return false
  const b = x as Record<string, unknown>
  return (
    typeof b.projectId === 'string' &&
    typeof b.fileId === 'string' &&
    Array.isArray(b.cells) &&
    (b.targets === undefined || Array.isArray(b.targets)) &&
    (b.attachments === undefined || Array.isArray(b.attachments)) &&
    (b.video === undefined || (b.video !== null && typeof b.video === 'object' && !Array.isArray(b.video))) &&
    (b.complete === undefined || typeof b.complete === 'boolean')
  )
}

/**
 * The first refusal the audio rules give any of this finish's attachments
 * (audio-event-rules.ts), or null. The caller's file answer, the project's
 * lanes and the takes already stored under these audio ids are each read at
 * most once, and only when a rule needs them, so a 20,000-cue import costs a
 * few reads rather than one per attachment.
 */
async function importAttachmentRefusal(
  db: AquillaDb,
  env: ImportRouteEnv,
  claims: SyncTokenClaims,
  projectId: string,
  fileId: string,
  events: PersistedEvent[],
): Promise<{ status: 403 | 422; reason: string } | null> {
  const once = <T>(load: () => Promise<T>) => {
    let pending: Promise<T> | undefined
    return () => (pending ??= load())
  }
  const fileRefusal = once(() => fileScopeRefusal(db, claims, projectId, fileId))
  const loadLanes = once(() => loadTargetLanes(db, projectId))
  const storedTakes = once(async () => {
    const audioIds = [...new Set(events.map((event) => (event.payload as { audioId: string }).audioId))]
    const byKey = new Map<string, StoredTake>()
    for (let i = 0; i < audioIds.length; i += BULK_ROWS) {
      const page = audioIds.slice(i, i + BULK_ROWS)
      const rows = await db
        .prepare(
          `SELECT a.cell_id, a.audio_id, ${STORED_TAKE_COLUMNS} FROM cell_audio a
             LEFT JOIN lanes l ON l.id = a.lane_id
            WHERE a.project_id = ? AND a.file_id = ? AND a.audio_id IN (${page.map(() => '?').join(', ')})`,
        )
        .bind(projectId, fileId, ...page)
        .all<StoredTake & { cell_id: string; audio_id: string }>()
      for (const { cell_id, audio_id, ...take } of rows.results) byKey.set(`${cell_id}\0${audio_id}`, take)
    }
    return byKey
  })
  const storedTake = async (cellId: string, audioId: string) =>
    (await storedTakes()).get(`${cellId}\0${audioId}`) ?? null
  const wallOn = laneReadWallEnabled(env.LANE_READ_WALL)
  const requiredRole = requiredRoleFor('cell.audio.attach')
  for (const event of events) {
    const refused = await audioEventRefusal({
      db, claims, raw: event as RawEvent<EventKind>, wallOn, laneReadWall: env.LANE_READ_WALL,
      requiredRole, loadLanes, storedTake, fileRefusal,
    })
    if (refused) return refused
  }
  return null
}

/**
 * POST /import
 *
 * Body: { projectId, fileId, file?, cells: ImportCell[], clientTs? }
 * Returns: { accepted: number, fileId } | error
 * Returns null if the URL doesn't match (chainable in the fetch dispatcher).
 */
const PUBLISH_BATCH_PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/import\/publish-batch$/
const MAX_PUBLISH_BATCH_FILES = 500

async function handleBatchPublishRequest(
  request: Request,
  env: ImportRouteEnv,
  match: RegExpExecArray,
  ctx?: ExecutionContext,
): Promise<Response> {
  if (!env.AQUILLA_PG) {
    return withCors(new Response('AQUILLA_PG binding not configured', { status: 500 }), request)
  }
  const db = env.AQUILLA_PG
  const projectId = decodeURIComponent(match[1])
  const authHeader = request.headers.get('Authorization') ?? ''
  const auth = await verifyTokenForProject(
    authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null,
    projectId,
    env.SYNC_SECRET_KEY,
  )
  if (!auth.ok) return withCors(new Response(auth.reason, { status: auth.status }), request)
  if (auth.claims.role < ROLE.PROJECT_LEAD) {
    return withCors(new Response('role too low for batch publish', { status: 403 }), request)
  }
  // [Pen test 2026-12-14] Still a member NOW, not only at mint time.
  const revoked = await liveWriteGrantRefusal(db, auth.claims, ROLE.PROJECT_LEAD)
  if (revoked) return withCors(new Response(revoked, { status: 403 }), request)

  let body: { files?: unknown; clientTs?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid')
    body = parsed as { files?: unknown; clientTs?: unknown }
  } catch {
    return withCors(new Response('invalid JSON body', { status: 400 }), request)
  }
  if (!Array.isArray(body.files) || body.files.length === 0 || body.files.length > MAX_PUBLISH_BATCH_FILES) {
    return withCors(new Response('files must be a non-empty array (max 500)', { status: 400 }), request)
  }
  const entries: Array<{ fileId: string; publishEventId: string }> = []
  for (const item of body.files) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return withCors(new Response('invalid file entry in publish-batch', { status: 400 }), request)
    }
    const e = item as Record<string, unknown>
    if (typeof e.fileId !== 'string' || !e.fileId || typeof e.publishEventId !== 'string' || !e.publishEventId) {
      return withCors(new Response('each entry needs fileId and publishEventId', { status: 400 }), request)
    }
    entries.push({ fileId: e.fileId, publishEventId: e.publishEventId })
  }

  const author =
    typeof auth.claims.username === 'string' && auth.claims.username.trim() !== ''
      ? auth.claims.username
      : `user:${auth.claims.userId}`
  const now = Date.now()
  const clientTs = typeof body.clientTs === 'number' && Number.isFinite(body.clientTs) ? body.clientTs : now

  try {
    const firstSeq = await allocateSeqRange(db, projectId, entries.length)
    const eventRows = entries.map((entry, idx) => ({
      id: entry.publishEventId,
      schemaVersion: 1,
      projectId,
      fileId: entry.fileId,
      cellId: null,
      parentId: null,
      kind: 'file.restore' as const,
      author,
      payloadJson: '{}',
      clientTs,
      serverTs: now + idx,
      serverSeq: firstSeq + idx,
    }))
    const fileIds = entries.map((e) => e.fileId)
    const stmts: AquillaStatement[] = [
      ...buildBulkEventInsertStmts(db, eventRows),
      buildSettleSeqRangeStmt(db, projectId, firstSeq),
      db
        .prepare(
          `UPDATE files SET deleted_at = NULL, updated_at = ?
            WHERE project_id = ? AND id IN (${fileIds.map(() => '?').join(', ')})`,
        )
        .bind(now, projectId, ...fileIds),
    ]
    const finalizeDb = withLongOperationTimeout(db, 'import-finalize')
    if (finalizeDb.batchPipelined) await finalizeDb.batchPipelined(stmts)
    else await finalizeDb.batch(stmts)

    if (env.ProjectSync) {
      const notify = notifyProjectDoFileProgressChanged(env, projectId, fileIds[0], true).catch((err) =>
        console.warn('[import] batch publish notify failed:', err),
      )
      if (ctx) ctx.waitUntil(notify)
      else await notify
    }
    if (ctx && env.ProjectSync && env.SYNC_SECRET_KEY && fileIds.length > 0) {
      const touches = new Map<string, LaneTouch[]>([
        [projectId, fileIds.map((file) => ({ kind: 'file.create', file }))],
      ])
      ctx.waitUntil(
        notifyLiveDownstreamsOfUpstreamChanges(db, env.ProjectSync, env.SYNC_SECRET_KEY, touches).catch((err) => {
          console.warn('[import] batch publish link-notify failed:', err)
        }),
      )
    }
    return withCors(Response.json({ ok: true, published: entries.length }), request)
  } catch (err) {
    console.error('[import] batch publish failed:', err)
    return withCors(Response.json({ error: 'Batch publication failed' }, { status: 500 }), request)
  }
}

export async function handleBulkImportRequest(
  request: Request,
  env: ImportRouteEnv,
  ctx?: ExecutionContext,
): Promise<Response | null> {
  const reqUrl = new URL(request.url)
  const batchPublishMatch = PUBLISH_BATCH_PATH_RE.exec(reqUrl.pathname)
  if (batchPublishMatch) {
    if (request.method !== 'POST') return null
    return handleBatchPublishRequest(request, env, batchPublishMatch, ctx)
  }
  const url = new URL(request.url)
  if (url.pathname !== '/import') return null
  if (request.method !== 'POST') {
    return withCors(new Response('method not allowed', { status: 405 }), request)
  }
  if (!env.SYNC_SECRET_KEY) {
    return withCors(new Response('SYNC_SECRET_KEY not configured', { status: 500 }), request)
  }
  if (!env.AQUILLA_PG) {
    return withCors(new Response('AQUILLA_PG binding not configured', { status: 500 }), request)
  }
  const db = env.AQUILLA_PG

  // AQU-1858: authenticate and size-gate BEFORE the body is materialized.
  // Parsing first let an unauthenticated caller spend the isolate's shared
  // ~128 MB of memory on a body this route was always going to refuse, taking
  // every other request on that isolate down with it. Only the (project,
  // file) scope check needs the parsed body; it runs below, on these claims.
  const authHeader = request.headers.get('Authorization') ?? ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null
  const auth = await verifySyncToken(token, env.SYNC_SECRET_KEY)
  if (!auth.ok) {
    return withCors(new Response(auth.reason, { status: auth.status }), request)
  }
  // Smart Extensions apiRev 7: a CONTRIBUTOR may import into an extension
  // DATA file through a verified extension. The caller says so up front
  // (X-Aquilla-Extension-Data: 1) so every other below-lead request is still
  // refused before its body is read (AQU-1858); the claim itself is verified
  // once the body is parsed.
  const extensionDataClaim = request.headers.get('X-Aquilla-Extension-Data') === '1'
  if (auth.claims.role < (extensionDataClaim ? ROLE.CONTRIBUTOR : ROLE.PROJECT_LEAD)) {
    return withCors(new Response('role too low for source import', { status: 403 }), request)
  }

  const read = await readTextBodyWithLimit(
    request.headers,
    request.body,
    MAX_IMPORT_REQUEST_BODY_BYTES,
  )
  if (!read.ok) {
    return withCors(
      Response.json({ error: read.error, maxBytes: read.maxBytes }, { status: read.status }),
      request,
    )
  }

  let body: unknown
  try {
    body = JSON.parse(read.text)
  } catch {
    return withCors(new Response('invalid JSON body', { status: 400 }), request)
  }
  if (!isImportBody(body)) {
    return withCors(
      new Response('body must be { projectId, fileId, cells[] }', { status: 400 }),
      request,
    )
  }

  // Auth, second half: the token must be scoped to the (project, file) the
  // body names. Signature, audience and the PROJECT_LEAD+ role floor
  // (source.* is importer/lead-only per role-policy.ts) were checked above,
  // before the body was read.
  const scope = verifyDocScope(auth.claims, { projectId: body.projectId, fileId: body.fileId })
  if (!scope.ok) {
    return withCors(new Response(scope.reason, { status: scope.status }), request)
  }
  const importAuthor = typeof auth.claims.username === 'string' && auth.claims.username.trim() !== ''
    ? auth.claims.username
    : `user:${auth.claims.userId}`
  const toolClaim = body.toolOrigin !== undefined
    ? await toolClaimVerified({ tool_origin: body.toolOrigin }, { projectId: body.projectId, author: importAuthor }, env.SYNC_SECRET_KEY)
    : null
  if (body.toolOrigin !== undefined && !toolClaim?.ok) {
    return withCors(new Response('the extension identity on this import could not be verified (missing or invalid tool session)', { status: 403 }), request)
  }
  if (auth.claims.role < ROLE.PROJECT_LEAD) {
    let dataFile = body.file?.role === EXTENSION_DATA_ROLE
    if (!body.file) {
      const row = await db
        .prepare(`SELECT role FROM files WHERE id = ? AND project_id = ?`)
        .bind(body.fileId, body.projectId)
        .first<{ role: string | null }>()
      dataFile = row?.role === EXTENSION_DATA_ROLE
    }
    if (!dataFile || !toolClaim?.ok) {
      return withCors(new Response('role too low for source import', { status: 403 }), request)
    }
  }
  // [Pen test 2026-12-14] Still a member NOW, not only at mint time. The floor
  // is the one this request actually cleared above: Project Lead, or
  // Contributor on the extension-data path.
  const revoked = await liveWriteGrantRefusal(
    db,
    auth.claims,
    auth.claims.role >= ROLE.PROJECT_LEAD ? ROLE.PROJECT_LEAD : ROLE.CONTRIBUTOR,
  )
  if (revoked) return withCors(new Response(revoked, { status: 403 }), request)
  if (body.video !== undefined) {
    const video = body.video
    const videoId = typeof video.coreMediaUrl === 'string' ? youTubeVideoId(video.coreMediaUrl) : null
    const linkedYouTube = videoId !== null
      && video.coreMediaUrl === `https://www.youtube.com/watch?v=${videoId}`
    // Uploaded pictures must share a source attachment. The completion path
    // also verifies that attachment's artifact belongs to this file.
    const uploadedClip = typeof video.coreMediaUrl === 'string'
      && video.coreMediaUrl.startsWith('frontier-audio://')
      && (body.attachments ?? []).some(attachment => attachment?.url === video.coreMediaUrl)
    if (!body.complete || body.file || body.cells.length !== 0
      || body.targets?.length || 'trackPublication' in body || 'captionPromotion' in body
      || typeof body.publishEventId !== 'string' || !body.publishEventId
      || body.publishEventId.length > 255
      || typeof video.id !== 'string' || !video.id || video.id.length > 255
      || video.id === body.publishEventId
      || (!linkedYouTube && !uploadedClip)) {
      return withCors(new Response('invalid linked picture publication', { status: 400 }), request)
    }
  }
  if (body.cells.length > MAX_CELLS_PER_REQUEST) {
    return withCors(
      Response.json(
        { error: `too many cells in one request (${body.cells.length} > ${MAX_CELLS_PER_REQUEST})` },
        { status: 413 },
      ),
      request,
    )
  }
  if (body.rawSource !== undefined) {
    if (
      typeof body.rawSource !== 'string'
      || utf8Bytes(body.rawSource) > MAX_BUFFERED_SOURCE_ARTIFACT_BYTES
    ) {
      return withCors(
        Response.json(
          {
            error: 'rawSource too large or malformed',
            maxBytes: MAX_BUFFERED_SOURCE_ARTIFACT_BYTES,
          },
          { status: 413 },
        ),
        request,
      )
    }
  }
  for (const cell of body.cells) {
    if (cell.value !== undefined && typeof cell.value !== 'string') {
      return withCors(new Response('cell.value must be a string', { status: 400 }), request)
    }
    if (cell.valueHtml !== undefined && typeof cell.valueHtml !== 'string') {
      return withCors(new Response('cell.valueHtml must be a string', { status: 400 }), request)
    }
    if (
      (typeof cell.value === 'string' && utf8Bytes(cell.value) > MAX_CELL_TEXT_BYTES) ||
      (typeof cell.valueHtml === 'string' && utf8Bytes(cell.valueHtml) > MAX_CELL_TEXT_BYTES)
    ) {
      return withCors(
        Response.json({ error: 'cell text exceeds size limit', maxBytes: MAX_CELL_TEXT_BYTES }, { status: 413 }),
        request,
      )
    }
    if (cell.metadata !== undefined) {
      if (
        typeof cell.metadata !== 'object' ||
        cell.metadata === null ||
        Array.isArray(cell.metadata) ||
        utf8Bytes(JSON.stringify(cell.metadata)) > MAX_METADATA_BYTES
      ) {
        return withCors(
          Response.json(
            { error: 'cell.metadata must be a plain object within the size limit', maxBytes: MAX_METADATA_BYTES },
            { status: 400 },
          ),
          request,
        )
      }
    }
  }
  for (const target of body.targets ?? []) {
    if (
      typeof target.value !== 'string'
      || (target.valueHtml !== undefined && typeof target.valueHtml !== 'string')
    ) {
      return withCors(new Response('target value/valueHtml must be strings', { status: 400 }), request)
    }
    if (
      utf8Bytes(target.value) > MAX_CELL_TEXT_BYTES
      || (target.valueHtml !== undefined && utf8Bytes(target.valueHtml) > MAX_CELL_TEXT_BYTES)
    ) {
      return withCors(
        Response.json({ error: 'target text exceeds size limit', maxBytes: MAX_CELL_TEXT_BYTES }, { status: 413 }),
        request,
      )
    }
  }

  const author =
    typeof auth.claims.username === 'string' && auth.claims.username.trim() !== ''
      ? auth.claims.username
      : `user:${auth.claims.userId}`
  const clientTs = typeof body.clientTs === 'number' ? body.clientTs : Date.now()

  if (body.captionPromotion !== undefined) {
    // Its own receipt (the parent's re-genesis id) replaces publishEventId:
    // nothing is revealed, the parent is already live.
    if (!body.complete || body.file || body.cells.length || body.targets?.length
      || body.attachments?.length || 'publishEventId' in body || 'trackPublication' in body
      || body.rawSource !== undefined || body.stageEventId !== undefined) {
      return withCors(new Response('caption rows promotion requires an empty completion request', {
        status: 400,
      }), request)
    }
    try {
      const result = await promoteCaptionsToRows(db, {
        projectId: body.projectId, fileId: body.fileId, author,
        role: auth.claims.role, clientTs, promotion: body.captionPromotion,
        r2: env.SNAPSHOTS,
      })
      if (!result.ok) return withCors(new Response(result.reason, { status: result.status }), request)
      if (env.ProjectSync) {
        const notify = notifyProjectDoFileProgressChanged(
          env, body.projectId, body.fileId, true,
        ).catch(err => console.warn('[import] caption promotion notify failed:', err))
        if (ctx) ctx.waitUntil(notify)
        else await notify
      }
      return withCors(Response.json({ accepted: result.cellCount, fileId: body.fileId }), request)
    } catch (err) {
      console.error('[import] caption rows promotion failed:', err)
      return withCors(Response.json({ error: 'Caption rows promotion failed' }, {
        status: 500,
      }), request)
    }
  }

  if (body.trackPublication !== undefined) {
    if (!body.complete || body.file || body.cells.length || body.targets?.length
      || body.attachments?.length || !body.publishEventId) {
      return withCors(new Response('text track publication requires an empty completion request', {
        status: 400,
      }), request)
    }
    try {
      const result = await publishImportedTrack(db, {
        projectId: body.projectId, fileId: body.fileId, author,
        role: auth.claims.role, clientTs, publishEventId: body.publishEventId,
        publication: body.trackPublication,
        r2: env.SNAPSHOTS,
      })
      if (!result.ok) return withCors(new Response(result.reason, { status: result.status }), request)
      if (env.ProjectSync) {
        const notify = notifyProjectDoFileProgressChanged(
          env, body.projectId, body.fileId, true,
        ).catch(err => console.warn('[import] track publication notify failed:', err))
        if (ctx) ctx.waitUntil(notify)
        else await notify
      }
      return withCors(Response.json({ accepted: 0, fileId: body.fileId }), request)
    } catch (err) {
      console.error('[import] text track publication failed:', err)
      return withCors(Response.json({ error: 'Text track publication failed' }, {
        status: 500,
      }), request)
    }
  }

  // The browser sends this empty, authenticated marker only after every
  // concurrent data chunk has settled. Source chunks intentionally perform no
  // full-file scans; finalize all derived counters exactly once here. The
  // statements are self-healing and idempotent, so retrying this request is
  // safe after a dropped response or a partial import.
  if (body.complete && !body.file && body.cells.length === 0) {
    const finalizedAt = Date.now()
    // AQU-1876: these are the import's only full-file scans (every per-file
    // and per-section counter for a file that may hold ~31k cells), so the
    // finalize batch runs under the registered `import-finalize` ceiling
    // instead of the 15s default every worker connection carries. The
    // per-chunk cell writes stay on the default — statement_timeout is per
    // statement, and a chunk's statements are bounded by the client's chunk
    // size. See LONG_OPERATION_TIMEOUTS in db/shim/postgres.ts.
    const finalizeDb = withLongOperationTimeout(db, 'import-finalize')
    const virtualProgress = await buildVirtualFileProgressStmts(db, env.SNAPSHOTS, {
      projectId: body.projectId,
      fileId: body.fileId,
      updatedAt: finalizedAt,
    })
    const finalizeStmts: AquillaStatement[] = virtualProgress ?? [
      fileCountersRecomputeStmt(db, body.projectId, body.fileId, finalizedAt),
      ...fullProgressRecomputeStmts(db, body.projectId, body.fileId, finalizedAt),
    ]
    try {
      if ((body.attachments?.length ?? 0) > MAX_IMPORT_ATTACHMENTS) {
        return withCors(new Response('too many media attachments', { status: 400 }), request)
      }
      const finalizeEvents: PersistedEvent[] = []
      let eventTs = finalizedAt
      for (const attachment of body.attachments ?? []) {
        if (
          typeof attachment.id !== 'string'
          || attachment.id.length === 0
          || attachment.id.length > 255
          || typeof attachment.cellId !== 'string'
          || attachment.cellId.length === 0
          || typeof attachment.audioId !== 'string'
          || attachment.audioId.length === 0
          || typeof attachment.url !== 'string'
          || !['recording', 'generatedVoice'].includes(attachment.slot)
          || attachment.cellId.length > 255
          || attachment.audioId.length > 1024
          || (attachment.mimeType !== undefined && (typeof attachment.mimeType !== 'string' || attachment.mimeType.length > 255))
          || (attachment.voiceId !== undefined && (typeof attachment.voiceId !== 'string' || attachment.voiceId.length > 255))
          || (attachment.referenceAudioId !== undefined && (typeof attachment.referenceAudioId !== 'string' || attachment.referenceAudioId.length > 1024))
          || attachment.url !== `frontier-audio://${attachment.audioId}`
          || !optionalFiniteNonNegative(attachment.durationMs)
          || !optionalFiniteNonNegative(attachment.trimStartMs)
          || !optionalFiniteNonNegative(attachment.trimEndMs)
          || !validImportTimings(attachment.timings)
          || (attachment.transcription !== undefined &&
            (typeof attachment.transcription !== 'string' || attachment.slot !== 'recording'))
          || (attachment.role !== undefined && attachment.role !== 'dub' && attachment.role !== 'source')
          || (
            attachment.trimStartMs !== undefined
            && attachment.trimEndMs !== undefined
            && attachment.trimEndMs < attachment.trimStartMs
          )
        ) {
          return withCors(new Response('invalid media attachment', { status: 400 }), request)
        }
        finalizeEvents.push({
          id: attachment.id,
          schemaVersion: 1,
          projectId: body.projectId,
          fileId: body.fileId,
          cellId: attachment.cellId,
          parentId: null,
          kind: 'cell.audio.attach',
          author,
          payload: {
            audioId: attachment.audioId,
            url: attachment.url,
            slot: attachment.slot,
            // The shared programme clip. It performs the source, so it belongs
            // to the source lane — not to a '' target lane the project may
            // not have (AQU-1594). An explicit role on the attachment wins.
            role: attachment.role ?? 'source',
            ...(attachment.mimeType !== undefined ? { mimeType: attachment.mimeType } : {}),
            ...(attachment.voiceId !== undefined ? { voiceId: attachment.voiceId } : {}),
            ...(attachment.referenceAudioId !== undefined ? { referenceAudioId: attachment.referenceAudioId } : {}),
            ...(attachment.durationMs !== undefined ? { durationMs: attachment.durationMs } : {}),
            ...(attachment.trimStartMs !== undefined ? { trimStartMs: attachment.trimStartMs } : {}),
            ...(attachment.trimEndMs !== undefined ? { trimEndMs: attachment.trimEndMs } : {}),
            ...(attachment.timings !== undefined ? { timings: attachment.timings } : {}),
            ...(attachment.transcription !== undefined ? { transcription: attachment.transcription } : {}),
          },
          clientTs,
          serverTs: eventTs++,
        } as PersistedEvent<'cell.audio.attach'>)
      }
      // AQU-2682 / AQU-2685: each attachment is a `cell.audio.attach`, held
      // to the rules the events route applies to the same attach
      // (audio-event-rules.ts), whatever role it names: source audio needs
      // Project Lead and every language, an existing source clip may only be
      // changed by a Maintainer, and every other attach meets the caller's
      // file and language limits. Checked before anything below is written,
      // so a refusal leaves the staged file hidden and no attach row behind.
      // The file answer, the lanes and the stored takes are each read once.
      if (finalizeEvents.length > 0) {
        const refused = await importAttachmentRefusal(db, env, auth.claims, body.projectId, body.fileId, finalizeEvents)
        if (refused) return withCors(new Response(refused.reason, { status: refused.status }), request)
      }
      if (finalizeEvents.length > 0) {
        const cellIds = [...new Set(finalizeEvents.map((event) => event.cellId!))]
        const audioIds = [...new Set((body.attachments ?? []).map((attachment) => attachment.audioId))]
        // AQU-1861: these bind one value per id, so a 12,000-segment import put
        // 12,000 of them in a single statement. Paged at BULK_ROWS — the budget
        // the inserts use — no statement's bind count grows with the request.
        const [presentCells, presentAudio] = await Promise.all([
          selectExistingIds(
            db,
            cellIds,
            (placeholders) => `SELECT cell_id AS id FROM cells
              WHERE project_id = ? AND file_id = ? AND side = 'source'
                AND cell_id IN (${placeholders})`,
            [body.projectId, body.fileId],
          ),
          selectExistingIds(
            db,
            audioIds,
            (placeholders) => `SELECT audio_id AS id FROM artifacts
              WHERE project_id = ? AND file_id = ? AND kind = 'audio'
                AND audio_id IN (${placeholders})`,
            [body.projectId, body.fileId],
          ),
        ])
        if (presentCells.size !== cellIds.length && env.SNAPSHOTS) {
          const vFile = await loadVirtualSourceFile(db, env.SNAPSHOTS, body.projectId, body.fileId)
          if (vFile) {
            for (const cid of cellIds) {
              const vRow = vFile.byCellId.get(cid)
              if (vRow && vRow.tombstoned_at == null) presentCells.add(cid)
            }
          }
        }
        if (presentCells.size !== cellIds.length) {
          return withCors(new Response('media attachment refers to a cell outside this file', { status: 409 }), request)
        }
        if (presentAudio.size !== audioIds.length) {
          return withCors(new Response('media attachment has no matching uploaded artifact', { status: 409 }), request)
        }
      }
      if (body.video) {
        finalizeEvents.push({
          id: body.video.id, schemaVersion: 1, projectId: body.projectId,
          fileId: body.fileId, cellId: null, parentId: null,
          kind: 'file.video.set', author,
          payload: { coreMediaUrl: body.video.coreMediaUrl },
          clientTs, serverTs: eventTs++,
        })
      }
      if (body.publishEventId) {
        const restoreEvent: PersistedEvent<'file.restore'> = {
          id: body.publishEventId,
          schemaVersion: 1,
          projectId: body.projectId,
          fileId: body.fileId,
          cellId: null,
          parentId: null,
          kind: 'file.restore',
          author,
          payload: {},
          clientTs,
          serverTs: eventTs++,
        }
        finalizeEvents.push(restoreEvent)
      }
      if (finalizeEvents.length > 0) {
        const seqBase = await allocateSeqRange(db, body.projectId, finalizeEvents.length)
        // AQU-1861: ...Stmts, not ...Stmt — one statement per BULK_ROWS of
        // attachments. A single INSERT binds 12 values per row, so one
        // statement for every attachment in the request broke the driver's
        // 65,534-bind ceiling on any import past ~5,461 segments.
        finalizeStmts.push(...buildBulkEventInsertStmts(db, finalizeEvents.map((event, index) => ({
          id: event.id,
          schemaVersion: event.schemaVersion,
          projectId: event.projectId,
          fileId: event.fileId ?? null,
          cellId: event.cellId ?? null,
          parentId: event.parentId ?? null,
          kind: event.kind,
          author: event.author,
          payloadJson: JSON.stringify(event.payload),
          clientTs: event.clientTs,
          serverTs: event.serverTs,
          serverSeq: seqBase + index,
        }))))
        finalizeEvents.forEach((event, index) => {
          buildEventProjectionStmts(db, event, finalizeStmts, {
            importPublicationSeq: seqBase + index,
          })
        })
        finalizeStmts.push(buildSettleSeqRangeStmt(db, body.projectId, seqBase))
      }
      await runImportBatch(finalizeDb, finalizeStmts)
    } catch (err) {
      console.error("[import] finalization failed:", err)
      return withCors(
        Response.json({ error: "Import finalization failed" }, { status: 500 }),
        request,
      )
    }
    if (env.ProjectSync) {
      // AQU-744: a finalize that applied the file.restore reveal is the moment
      // the file enters the visible inventory — the create-time notification
      // fired while the row was still stage-tombstoned, so connected clients
      // must re-pull the file list NOW or a view loaded during the staged
      // window never shows the file until a hard reload.
      const notify = notifyProjectDoFileProgressChanged(
        env,
        body.projectId,
        body.fileId,
        Boolean(body.publishEventId),
      ).catch((err) => {
        console.warn(`[import] ProjectSync completion notify failed for ${body.projectId}/${body.fileId}:`, err)
      })
      if (ctx) ctx.waitUntil(notify)
      else void notify
    }
    if (ctx && env.ProjectSync && env.SYNC_SECRET_KEY) {
      const touches = new Map<string, LaneTouch[]>([
        [body.projectId, [{ kind: 'file.create', file: body.fileId }]],
      ])
      ctx.waitUntil(
        notifyLiveDownstreamsOfUpstreamChanges(db, env.ProjectSync, env.SYNC_SECRET_KEY, touches).catch((err) => {
          console.warn(`[import] completion link-notify failed for ${body.projectId}/${body.fileId}:`, err)
        }),
      )
    }
    return withCors(Response.json({ accepted: 0, fileId: body.fileId }), request)
  }

  let serverTs = Date.now()

  const stmts: AquillaStatement[] = []

  // file.create (first chunk only).
  let fileEvent: PersistedEvent | null = null
  let stageEvent: PersistedEvent<'file.delete'> | null = null
  if (body.file) {
    const f = body.file
    fileEvent = {
      id: f.id,
      schemaVersion: 1,
      projectId: body.projectId,
      fileId: body.fileId,
      cellId: null,
      parentId: null,
      kind: 'file.create',
      author,
      payload: {
        name: f.name,
        fileType: f.fileType,
        role: f.role,
        kind: f.kind,
        bookCode: f.bookCode,
        sourceFileId: f.sourceFileId,
        anchorFileId: f.anchorFileId,
        r2Key: f.r2Key,
        importFormat: f.importFormat,
        parserVersion: f.parserVersion,
        sourceLanguage: f.sourceLanguage,
        targetLanguage: f.targetLanguage,
        sourceTextDirection: f.sourceTextDirection,
        targetTextDirection: f.targetTextDirection,
        ...(f.orderedBy !== undefined ? { orderedBy: f.orderedBy } : {}),
        ...(f.importManifest !== undefined ? { importManifest: f.importManifest } : {}),
        ...(f.corpusMarker !== undefined ? { corpusMarker: f.corpusMarker } : {}),
        ...(f.extension !== undefined ? { extension: f.extension } : {}),
      },
      clientTs,
      serverTs: serverTs++,
    }
    buildEventProjectionStmts(db, fileEvent, stmts)

    if (body.stageEventId) {
      stageEvent = {
        id: body.stageEventId,
        schemaVersion: 1,
        projectId: body.projectId,
        fileId: body.fileId,
        cellId: null,
        parentId: null,
        kind: 'file.delete',
        author,
        payload: {},
        clientTs,
        serverTs: serverTs++,
      }
      buildEventProjectionStmts(db, stageEvent, stmts)
    }

    // Side-car raw source for round-trip-fidelity formats. Only written on the
    // first chunk (when `file` is present). UPSERT so re-imports replace.
    if (body.rawSource !== undefined && body.rawSourceFormat) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO file_source_blobs (file_id, project_id, format, raw_source, created_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(file_id) DO UPDATE SET
               project_id = excluded.project_id,
               format     = excluded.format,
               raw_source = excluded.raw_source,
               created_at = excluded.created_at
             WHERE file_source_blobs.project_id = excluded.project_id`,
          )
          .bind(body.fileId, body.projectId, body.rawSourceFormat, body.rawSource, Date.now()),
      )
    }
  }

  // source.cell.create per cell — genesis (parent_id = null), chained by
  // anchorCellId in the payload.
  const cellEvents: PersistedEvent[] = []
  for (const cell of body.cells) {
    if (typeof cell.id !== 'string' || typeof cell.cellId !== 'string') {
      return withCors(
        new Response('each cell needs string id + cellId', { status: 400 }),
        request,
      )
    }
    const cellEvent: PersistedEvent = {
      id: cell.id,
      schemaVersion: 1,
      projectId: body.projectId,
      fileId: body.fileId,
      cellId: cell.cellId,
      parentId: null,
      kind: 'source.cell.create',
      author,
      payload: {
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
      },
      clientTs,
      serverTs: serverTs++,
    }
    cellEvents.push(cellEvent)
  }

  const targetEvents: PersistedEvent<'target.cell.commit'>[] = []
  // AQU-2997: settled once for the request, before any event is built, so a
  // refused flag is never stored.
  const validateTargets =
    body.validateTargets === true &&
    (body.targets?.length ?? 0) > 0 &&
    (await importValidationAllowed(db, body.projectId, auth.claims.role, author))
  const sourceParentByCell = new Map<string, string>(
    cellEvents.map((event) => [event.cellId!, event.id]),
  )
  const sourceHashByCell = new Map<string, string>()
  if (cellEvents.length === 0 && (body.targets?.length ?? 0) > 0 && env.SNAPSHOTS) {
    // AQU-2459 Phase B: target-only import chunks following a virtual file
    // revision validate against the virtual manifest's cell ids and revision
    // event ids, and stamp `sourceContentHash` onto each target row.
    const vFile = await loadVirtualSourceFile(db, env.SNAPSHOTS, body.projectId, body.fileId)
    if (vFile) {
      for (const row of vFile.rows) {
        if (row.tombstoned_at != null) continue
        sourceParentByCell.set(row.cell_id, row.event_id)
        sourceHashByCell.set(row.cell_id, virtualSourcePinHash(row))
      }
    }
  }
  for (const target of body.targets ?? []) {
    if (
      typeof target.id !== 'string'
      || typeof target.cellId !== 'string'
      || typeof target.parentId !== 'string'
      || typeof target.value !== 'string'
      || (target.valueHtml !== undefined && typeof target.valueHtml !== 'string')
      || (target.targetLang !== undefined && typeof target.targetLang !== 'string')
    ) {
      return withCors(new Response('each target needs string id, cellId, parentId, and value', { status: 400 }), request)
    }
    if (sourceParentByCell.get(target.cellId) !== target.parentId) {
      return withCors(
        new Response('each target must reference its source parent in the same import chunk', { status: 400 }),
        request,
      )
    }
    const sourceContentHash = sourceHashByCell.get(target.cellId)
    targetEvents.push({
      id: target.id,
      schemaVersion: 1,
      projectId: body.projectId,
      fileId: body.fileId,
      cellId: target.cellId,
      parentId: target.parentId,
      kind: 'target.cell.commit',
      author,
      payload: {
        value: target.value,
        ...(target.valueHtml !== undefined ? { valueHtml: target.valueHtml } : {}),
        sourceEventId: target.parentId,
        ...(sourceContentHash ? { sourceContentHash } : {}),
        ...(target.targetLang ? { targetLang: target.targetLang } : {}),
        ...(validateTargets ? { [VALIDATED_ON_IMPORT_KEY]: true as const } : {}),
      },
      clientTs,
      serverTs: serverTs++,
    })
  }

  // AQU-1240: projection resolves cells.lane_id from `lanes`. Projects created
  // by /__dev__/seed (and any path that skipped createProjectShared) have no
  // rows there, so the subquery is NULL and the NOT NULL column 500s the
  // whole chunk as "DB batch failed". Codex ingest already calls this;
  // /import did not. Only a project with no lane rows at all: one that has
  // lanes keeps them, because asking again from the file's languages would
  // add a tagged lane beside a '' bridge, or a '' lane beside a tagged one
  // (AQU-1594). The default-target bridge below covers projects that have lanes.
  const needsTargetLane = targetEvents.some((event) => laneOfEvent(event.kind, event.payload) === '')
  const readLaneRoles = async () => (await db.prepare(
    'SELECT role, legacy_tag, archived_at FROM lanes WHERE project_id = ?',
  ).bind(body.projectId).all<{ role: string; legacy_tag: string | null; archived_at: string | null }>()).results
  let laneRoles: Awaited<ReturnType<typeof readLaneRoles>> = []
  try {
    if (needsTargetLane) laneRoles = await readLaneRoles()
    const hasLanes = needsTargetLane ? laneRoles.length > 0 : await db
      .prepare('SELECT 1 AS present FROM lanes WHERE project_id = ? LIMIT 1')
      .bind(body.projectId)
      .first<{ present: number }>()
    if (!hasLanes) {
      await ensureProjectLanes(db, body.projectId, {
        languages: body.file
          ? { source: body.file.sourceLanguage, target: body.file.targetLanguage }
          : undefined,
        dataTargetTags: dataTargetTagsFromEvents(targetEvents),
      })
      if (needsTargetLane) laneRoles = await readLaneRoles()
    }
  } catch (err) {
    console.error('[import] ensure lanes failed:', err)
    return withCors(
      Response.json({ error: 'DB batch failed' }, { status: 500 }),
      request,
    )
  }

  // AQU-2777: an import target that names no lane addresses the former default
  // lane (legacy_tag ''), and the bridge spliced into the batch below mints
  // that lane only on a project with NO target lane at all (AQU-1615). So on a
  // project whose one target lane carries a real language — what picking a
  // target language at project creation gives you — nothing resolved
  // `cells.lane_id`, the NOT NULL column rejected the chunk, and the importer
  // saw a 500 "DB batch failed" it then retried (the SDBH localized edition
  // repro). AQU-2554 fixed the source side of that import; this is the target
  // side, and it is the same family as AQU-1900 / AQU-1902.
  //
  // An import's targets are a bulk pre-fill sent with no file open, so the
  // dialog has no active lane to name. With exactly one unarchived target lane
  // there is only one lane they can mean: name it on the events BEFORE they are
  // stored, which is where every other target write has its lane resolved
  // (AQU-1902) — so the event log, the chain slot and the projection all agree,
  // and a replay resolves the same lane. With more than one, the import must
  // not choose for the user: that is a 422 the dialog can report, not a 500 it
  // retries (AQU-1900's answer on /events).
  if (needsTargetLane) {
    const laneRows = laneRoles.filter(lane => lane.role === 'target')
    // A project that has the '' lane (legacy) resolves as it always did, and one
    // with no target lane at all gets the bridge below. Neither is touched here.
    const hasDefaultLane = laneRows.some((lane) => (lane.legacy_tag ?? null) === '')
    if (laneRows.length > 0 && !hasDefaultLane) {
      const candidates = laneRows.filter(
        (lane) => lane.archived_at == null && typeof lane.legacy_tag === 'string' && lane.legacy_tag !== '',
      )
      if (candidates.length !== 1) {
        // Short enough to survive the client's 200-character detail slice
        // (bulk-import.ts), which is what the import dialog shows the user.
        return withCors(
          Response.json(
            {
              error: candidates.length === 0
                ? 'this project has no target language an import can fill'
                : 'this import named no target language and this project has more than one; open a file in the language to fill, or import the source only',
              lanes: candidates.map((lane) => lane.legacy_tag),
            },
            { status: 422 },
          ),
          request,
        )
      }
      const targetLang = candidates[0]!.legacy_tag as string
      for (const event of targetEvents) {
        if (laneOfEvent(event.kind, event.payload) !== '') continue
        event.payload = { ...(event.payload as Record<string, unknown>), targetLang }
      }
    }
  }

  try {
    // One counter bump reserves a contiguous server_seq block for every event
    // in this request (file.create first, then cells in payload order — the
    // same ordering the old per-statement allocator produced).
    const lifecycleEvents = [fileEvent, stageEvent].filter((event): event is PersistedEvent => event !== null)
    const allEvents = [...lifecycleEvents, ...cellEvents, ...targetEvents]
    if (allEvents.length > 0) {
      const seqBase = await allocateSeqRange(db, body.projectId, allEvents.length)
      for (let i = 0; i < allEvents.length; i += BULK_ROWS) {
        const chunk = allEvents.slice(i, i + BULK_ROWS)
        stmts.push(
          buildBulkEventInsertStmt(
            db,
            chunk.map((e, j) => ({
              id: e.id,
              schemaVersion: e.schemaVersion,
              projectId: e.projectId,
              fileId: e.fileId ?? null,
              cellId: e.cellId ?? null,
              parentId: e.parentId ?? null,
              kind: e.kind,
              author: e.author,
              payloadJson: JSON.stringify(e.payload),
              clientTs: e.clientTs,
              serverTs: e.serverTs,
              serverSeq: seqBase + i + j,
            })),
          ),
        )
      }
      stmts.push(buildSettleSeqRangeStmt(db, body.projectId, seqBase))
    }

    // Cells projection, multi-row. All full-file counters are deferred to the
    // explicit completion request after every concurrent chunk settles.
    for (let i = 0; i < cellEvents.length; i += BULK_ROWS) {
      stmts.push(buildBulkSourceCellCreateStmt(db, cellEvents.slice(i, i + BULK_ROWS)))
    }
    // A default-lane target cell addresses ''. On a project with no target
    // lane, create that bridge before the cell rows resolve lane_id, in this
    // same batch. A project that already has any target lane inserts nothing.
    if (targetEvents.some((event) => laneOfEvent(event.kind, event.payload) === '')) {
      stmts.push(ensureBlankTargetBridgeStmt(db, body.projectId))
      // That bridge is the first target lane of a project that had none, so
      // no member below Maintainer holds a grant for it. Grant it in the same
      // batch, or the import lands in a lane only Maintainers can read.
      stmts.push(...firstTargetLaneStmts(db, body.projectId, { legacyTag: '' }, null))
    }
    for (let i = 0; i < targetEvents.length; i += BULK_ROWS) {
      stmts.push(buildBulkTargetCellCommitStmt(db, targetEvents.slice(i, i + BULK_ROWS)))
    }
    // AQU-2997: validate the imported translation in this same batch.
    stmts.push(...buildImportValidationStmts(db, targetEvents))

    // Keep each data request to the event log + direct projections only. The
    // pipelined transaction removes avoidable Hyperdrive↔Neon round trips while
    // retaining the same atomic ordering and rollback behavior.
    await runImportBatch(db, stmts)
  } catch (err) {
    console.error("[import] DB batch failed:", err)
    return withCors(
      Response.json({ error: "DB batch failed" }, { status: 500 }),
      request,
    )
  }

  // Smart Extensions apiRev 7: attribute the file and its cells to the
  // (verified) extension, exactly as an ordinary tool write is attributed.
  if (toolClaim?.ok) {
    const tagged = { tool_origin: body.toolOrigin }
    const ids = [...(fileEvent ? [fileEvent.id] : []), ...cellEvents.map((e) => e.id)]
    try {
      await stampToolProvenance(db, ids.map((id) => ({ id, projectId: body.projectId, author: importAuthor, payload: tagged })), env.SYNC_SECRET_KEY)
    } catch (err) {
      console.warn('[import] tool provenance stamp failed:', err)
    }
  }

  // The first chunk is the only one that creates a file. Notify once here;
  // later chunks are intentionally silent so a large import cannot turn into
  // a flood of editor revalidations for every connected collaborator.
  if ((body.file || body.complete) && env.ProjectSync) {
    const notify = notifyProjectDoFileProgressChanged(
      env,
      body.projectId,
      body.fileId,
      Boolean(body.file),
    ).catch((err) => {
      console.warn(`[import] ProjectSync notify failed for ${body.projectId}/${body.fileId}:`, err)
    })
    if (ctx) ctx.waitUntil(notify)
    else void notify
  }
  // Notify live downstreams only when the import is not staged (staged files
  // notify on finalize / publish-batch once deleted_at is cleared) and either
  // finalized or a single-shot chunk with cells.
  if (
    ctx &&
    env.ProjectSync &&
    env.SYNC_SECRET_KEY &&
    !body.stageEventId &&
    (body.complete || (Boolean(body.file) && body.cells.length > 0))
  ) {
    const touches = new Map<string, LaneTouch[]>([
      [body.projectId, [{ kind: 'file.create', file: body.fileId }]],
    ])
    ctx.waitUntil(
      notifyLiveDownstreamsOfUpstreamChanges(db, env.ProjectSync, env.SYNC_SECRET_KEY, touches).catch((err) => {
        console.warn(`[import] link-notify failed for ${body.projectId}/${body.fileId}:`, err)
      }),
    )
  }

  return withCors(Response.json({ accepted: body.cells.length, fileId: body.fileId }), request)
}
