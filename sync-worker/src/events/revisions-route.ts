// POST /api/v1/projects/:projectId/files/:fileId/revisions   (AQU-2459)
//
// Write one revision of a file's source side: the client (or, later, a
// connector) sends the parsed units for one artifact; this route aligns them
// against the file's head revision (db/shared/file-revision.ts), writes the
// manifest to R2, ONE `file.revision` event, the index row, and the `cells`
// source rows set-based. No per-cell events, no chain claims.
//
// A file with no revisions yet is ADOPTED first: revision 1 is written from
// its current source cells with their ids and event ids untouched, so a legacy
// file joins the chain without a single cell changing identity. A fresh file
// (no cells) skips adoption and the incoming units become revision 1.
//
// Idempotent: the same artifact + stamp + options as the head is a no-op.
//
// Providers with their own stable identity (Door43, an extension's
// files.upsert) add three things: `cellKeys` tells alignment which key each
// cell they wrote before goes by, so an adopted file pairs by that key;
// `dryRun` answers with the counts and writes nothing; `realign` re-parses the
// SAME artifact with today's parser (Door43 "Re-sync content"), which the
// no-op rule would otherwise refuse.
// Auth mirrors source-upload-route.ts — sync JWT scoped to the file, role >=
// PROJECT_LEAD. Returns null when the path/method does not match.

import { withCors } from '../cors'
import { r2KeyPrefix, type AudioEnv } from '../audio'
import { verifyTokenForDoc } from '../auth'
import { ROLE } from './role-policy'
import { liveWriteGrantRefusal } from './membership'
import { readTextBodyWithLimit } from '../../../shared/http-body-limit'
import { MAX_IMPORT_REQUEST_BODY_BYTES } from '../../../shared/import-contract'
import { withLongOperationTimeout } from '../../../db/shim/postgres'
import { notifyProjectDoFileProgressChanged } from '../project-progress-broadcast'
import { notifyLiveDownstreamsOfUpstreamChanges, type LaneTouch } from './link-notify'
import {
  alignRevision,
  optionsHash as hashOptions,
  rekeyUnits,
  uuidV5,
  type RevisionDelta,
  type RevisionUnitInput,
} from '../../../db/shared/file-revision'
import { allocateSeqRange, buildBulkEventInsertStmt, buildSettleSeqRangeStmt } from './event-insert'
import { buildEventProjectionStmts, fileCountersRecomputeStmt, type PersistedEvent } from './event-projection'
import { fullProgressRecomputeStmts } from './progress-projection'
import { revisionManifestKey } from './file-revision-sql'
import { ensureProjectLanes } from '../../../db/shared/lanes'
import {
  buildRevisionCellStmts,
  buildStoredManifest,
  liveUnitsIfDrifted,
  loadAdoptableUnits,
  validateUnitInputs,
  type StoredRevisionManifest,
} from './file-revision-apply'
import type { EventPayloads } from './types'
import { mergeFileMeta, type ReconcileFileMeta } from './import-reconcile-route'
import { stampToolProvenance, toolClaimVerified } from './tool-provenance'
import { cacheVirtualManifest, loadVirtualSourceFile } from '../../../db/shared/virtual-source-store'
import { buildVirtualFileProgressStmts, resolveVirtualPlanKeys } from './virtual-progress'

const PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/files\/([^/]+)\/revisions$/
const SHA256_RE = /^[0-9a-f]{64}$/
const STAMP_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}(@\d+)?$/
const ORIGINS = new Set(['import', 'reimport', 'drive', 'git', 'dcs', 'langquest'])
/** Stamp used for an adopted revision when the file never recorded one. */
export const ADOPTED_STAMP = 'aquilla:adopted@1'

export interface RevisionsRouteEnv extends Pick<AudioEnv, 'R2_KEY_PREFIX'> {
  SNAPSHOTS: R2Bucket
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  ProjectSync?: DurableObjectNamespace
}

interface RevisionRequestBody {
  artifactSha256: string
  stamp: string
  optionsHash: string
  origin: string
  units: RevisionUnitInput[]
  /** Re-import: the file metadata the importer built (import manifest,
   *  parserVersion, languages), merged into files.meta exactly as
   *  /import/reconcile does. */
  file?: ReconcileFileMeta
  /** Re-import: the artifact the client just stored. Its sha256 must be
   *  `artifactSha256`; the file's source pointer moves to it in the same batch
   *  as the cells. Sent together with `rawSourceFormat`. */
  artifactId?: string
  rawSourceFormat?: string
  /** A fresh import's `/import` finalize (`complete: true`) follows this
   *  request and recomputes the file counters and progress. The route skips
   *  its own copy of that full-file scan, which doubled a 10k-cell import's
   *  database time. Re-imports send no finalize and leave this unset. */
  finalizeFollows?: boolean
  /** `cellId → unitKey` for cells the provider wrote before this file had
   *  revisions (`db/shared/file-revision.ts::rekeyUnits`). */
  cellKeys?: Record<string, string>
  /** Align and answer with the counts; write nothing, adoption included. */
  dryRun?: boolean
  /** Align even when the head already names this artifact + stamp + options;
   *  a parse that changes nothing writes no revision. */
  realign?: boolean
  /** Answer with `cellIds` (`unitKey → cellId`) for every unit. */
  returnCellIds?: boolean
  /** Smart Extensions: the extension this write is attributed to. Verified
   *  like `/import`'s, and refused when it does not verify. */
  toolOrigin?: unknown
  /** AQU-2459 Phase B: store source cells solely in the R2 revision manifest
   *  (zero `cells` source rows written to Postgres). Once a file is virtual,
   *  later revisions stay virtual automatically. */
  virtual?: boolean
}

interface FileRow {
  id: string
  head_revision_n: number | null
  meta: string | null
  source_virtual?: boolean | null
}

interface RevisionRow {
  revision_n: number
  artifact_sha256: string
  filter_stamp: string
  options_hash: string
  manifest_r2_key: string
  event_id: string
}

/** Deterministic, so a replayed request derives the same event id. */
export function revisionEventId(fileId: string, revisionN: number, artifactSha256: string, stamp: string): string {
  return uuidV5(`revision:${revisionN}:${artifactSha256}:${stamp}`, fileId)
}

export async function handleRevisionsRequest(
  request: Request,
  env: RevisionsRouteEnv,
  ctx?: { waitUntil(p: Promise<unknown>): void },
): Promise<Response | null> {
  const url = new URL(request.url)
  const match = PATH_RE.exec(url.pathname)
  if (!match || request.method !== 'POST') return null
  if (!env.AQUILLA_PG) return withCors(new Response('AQUILLA_PG binding not configured', { status: 500 }), request)
  const projectId = decodeURIComponent(match[1])
  const fileId = decodeURIComponent(match[2])

  const authHeader = request.headers.get('Authorization') ?? ''
  const auth = await verifyTokenForDoc(
    authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null,
    { projectId, fileId },
    env.SYNC_SECRET_KEY,
  )
  if (!auth.ok) return withCors(new Response(auth.reason, { status: auth.status }), request)
  if (auth.claims.role < ROLE.PROJECT_LEAD) {
    return withCors(new Response('role too low for source revision', { status: 403 }), request)
  }
  // [Pen test 2026-12-29] Still a member NOW, not only at mint time.
  const revoked = await liveWriteGrantRefusal(env.AQUILLA_PG, auth.claims, ROLE.PROJECT_LEAD)
  if (revoked) return withCors(new Response(revoked, { status: 403 }), request)
  const author = auth.claims.username || `user:${auth.claims.userId}`

  const read = await readTextBodyWithLimit(request.headers, request.body, MAX_IMPORT_REQUEST_BODY_BYTES)
  if (!read.ok) {
    return withCors(Response.json({ error: read.error, maxBytes: read.maxBytes }, { status: read.status }), request)
  }
  const parsed = parseBody(read.text)
  if (!parsed.ok) return withCors(new Response(parsed.reason, { status: 400 }), request)
  const body = parsed.body
  if (body.toolOrigin !== undefined) {
    const claim = await toolClaimVerified({ tool_origin: body.toolOrigin }, { projectId, author }, env.SYNC_SECRET_KEY)
    if (!claim?.ok) {
      return withCors(new Response('the extension identity on this revision could not be verified (missing or invalid tool session)', { status: 403 }), request)
    }
  }

  const db = env.AQUILLA_PG
  const file = await db
    // No deleted_at filter: an import stages the file as soft-deleted until it
    // publishes, and the revision lands inside that window.
    .prepare('SELECT id, head_revision_n, meta, source_virtual FROM files WHERE id = ? AND project_id = ?')
    .bind(fileId, projectId)
    .first<FileRow>()
  if (!file) return withCors(new Response('file not found', { status: 404 }), request)

  const isVirtual = body.virtual === true || file.source_virtual === true
  const prefix = r2KeyPrefix(env)
  const serverTs = Date.now()

  let artifact: { r2_key: string; size_bytes: number } | null = null
  if (body.artifactId) {
    const row = await db
      .prepare(
        `SELECT r2_key, size_bytes, sha256 FROM artifacts
         WHERE id::text = ? AND project_id = ? AND file_id = ? AND kind = 'source'`,
      )
      .bind(body.artifactId, projectId, fileId)
      .first<{ r2_key: string; size_bytes: number; sha256: string }>()
    if (!row) return withCors(new Response('source artifact not found', { status: 409 }), request)
    if (row.sha256 !== body.artifactSha256) {
      return withCors(new Response('source artifact checksum does not match artifactSha256', { status: 409 }), request)
    }
    artifact = row
  }

  // cells.lane_id is NOT NULL and resolved by subquery, so a project with no
  // lane rows yet gets its default pair first (same guard as /import).
  const anyLane = await db.prepare('SELECT 1 AS present FROM lanes WHERE project_id = ? LIMIT 1').bind(projectId).first<{ present: number }>()
  if (!anyLane) await ensureProjectLanes(db, projectId)
  let head: StoredRevisionManifest | null = null
  let adopted = false

  if (file.head_revision_n != null) {
    const row = await db
      .prepare(
        `SELECT revision_n, artifact_sha256, filter_stamp, options_hash, manifest_r2_key, event_id
         FROM file_revisions WHERE project_id = ? AND file_id = ? AND revision_n = ?`,
      )
      .bind(projectId, fileId, file.head_revision_n)
      .first<RevisionRow>()
    if (!row) return withCors(new Response('head revision row missing', { status: 500 }), request)
    const sameAsHead = row.artifact_sha256 === body.artifactSha256 && row.filter_stamp === body.stamp && row.options_hash === body.optionsHash
    if (sameAsHead && !body.realign) {
      return withCors(Response.json({ noop: true, revisionN: row.revision_n, eventId: row.event_id }), request)
    }
    const obj = await env.SNAPSHOTS.get(row.manifest_r2_key)
    if (!obj) return withCors(new Response('head revision manifest missing from R2', { status: 500 }), request)
    head = JSON.parse(await obj.text()) as StoredRevisionManifest
    // Per-cell source writes since the head (edit, split, reconcile, agent,
    // mirror) leave the manifest behind `cells`. Re-adopt the live rows as the
    // next revision so alignment, and a later rebuild, start from what the
    // file actually holds. For a virtual file, drift only exists if sparse
    // source overlay rows landed in `cells` since the head revision.
    let drifted: StoredRevisionManifest['units'] | null = null
    if (file.source_virtual === true) {
      const virtualLive = await loadVirtualSourceFile(db, env.SNAPSHOTS, projectId, fileId, {
        head: {
          projectId,
          fileId,
          headRevisionN: row.revision_n,
          manifestR2Key: row.manifest_r2_key,
          revisionEventId: '',
          author,
          createdAt: serverTs,
        },
        manifest: head,
      })
      if (virtualLive?.hasSparseOverlays) {
        const seen = new Map<string, number>()
        const liveUnits = virtualLive.rows.map((r, index) => {
          const baseKey = r.canonical_ref ?? `cell:${r.cell_id}`
          const n = (seen.get(baseKey) ?? 0) + 1
          seen.set(baseKey, n)
          const unitKey = n === 1 ? baseKey : `${baseKey}#${n}`
          return {
            unitKey,
            positional: !r.canonical_ref,
            text: r.value,
            ...(r.value_html ? { html: r.value_html } : {}),
            ...(r.type ? { type: r.type } : {}),
            ...(r.canonical_ref ? { canonicalRef: r.canonical_ref } : {}),
            ...(r.medium === 'text' || r.medium === 'media' ? { medium: r.medium as 'text' | 'media' } : {}),
            ...(r.start_ms != null ? { startMs: r.start_ms } : {}),
            ...(r.end_ms != null ? { endMs: r.end_ms } : {}),
            sequenceIndex: r.sequence_index ?? index,
            ...(r.metadata ? { metadata: r.metadata } : {}),
            cellId: r.cell_id,
            contentHash: r.revision_content_hash,
            eventId: r.event_id,
          }
        })
        drifted = liveUnitsIfDrifted(head, liveUnits)
      }
    } else {
      drifted = liveUnitsIfDrifted(head, await loadAdoptableUnits(db, projectId, fileId))
    }
    if (drifted && body.dryRun) {
      head = { ...head, revisionN: head.revisionN + 1, parentRevisionN: head.revisionN, adopted: true, units: drifted }
      adopted = true
    } else if (drifted) {
      const readopted = await writeAdoptedRevision(db, env, {
        projectId,
        fileId,
        revisionN: head.revisionN + 1,
        parentRevisionN: head.revisionN,
        stamp: head.stamp,
        optionsHash: head.optionsHash,
        artifactSha256: head.artifactSha256,
        units: drifted,
        author,
        serverTs,
        prefix,
        sourceVirtual: file.source_virtual === true,
      })
      if (!readopted.ok) return withCors(new Response(readopted.reason, { status: 500 }), request)
      head = readopted.manifest
      adopted = true
    }
  } else {
    // Adopt: a materialized file joins the chain with its ids untouched.
    const adoptable = await loadAdoptableUnits(db, projectId, fileId)
    if (adoptable && body.dryRun) {
      head = {
        fileId,
        revisionN: 1,
        parentRevisionN: null,
        stamp: parserVersionFromMeta(file.meta) ?? ADOPTED_STAMP,
        optionsHash: hashOptions({}),
        artifactSha256: body.artifactSha256,
        adopted: true,
        units: adoptable,
      }
      adopted = true
    } else if (adoptable) {
      const applied = await writeAdoptedRevision(db, env, {
        projectId,
        fileId,
        revisionN: 1,
        parentRevisionN: null,
        stamp: parserVersionFromMeta(file.meta) ?? ADOPTED_STAMP,
        optionsHash: hashOptions({}),
        artifactSha256: await currentArtifactSha(db, projectId, fileId, body.artifactSha256),
        units: adoptable,
        author,
        serverTs,
        prefix,
      })
      if (!applied.ok) return withCors(new Response(applied.reason, { status: 500 }), request)
      head = applied.manifest
      adopted = true
    }
  }

  const revisionN = head ? head.revisionN + 1 : 1
  // The stored manifest keeps the keys it was written with; the provider's
  // keys only steer this alignment, and the next manifest carries them.
  const alignHead = head && body.cellKeys ? { ...head, units: rekeyUnits(head.units, body.cellKeys) } : head
  let delta: RevisionDelta
  try {
    delta = alignRevision(alignHead, body.units, { fileId, revisionN })
  } catch (err) {
    return withCors(new Response(err instanceof Error ? err.message : 'alignment failed', { status: 400 }), request)
  }
  const cellIds = body.returnCellIds
    ? { cellIds: Object.fromEntries(delta.units.map((u) => [u.unit.unitKey, u.unit.cellId])) }
    : {}
  if (body.dryRun) {
    return withCors(
      Response.json({ noop: false, dryRun: true, revisionN, adopted, counts: delta.counts, unitCount: delta.units.length, ...cellIds }),
      request,
    )
  }
  // A re-parse that moves nothing writes no revision.
  if (body.realign && alignHead && isUnchanged(delta, alignHead)) {
    return withCors(Response.json({ noop: true, revisionN: alignHead.revisionN, adopted, counts: delta.counts, ...cellIds }), request)
  }
  const eventId = revisionEventId(fileId, revisionN, body.artifactSha256, body.stamp)
  const priorEventIds = new Map((alignHead?.units ?? []).map((u) => [u.cellId, u.eventId]))
  const manifest = buildStoredManifest(
    {
      fileId,
      revisionN,
      parentRevisionN: head ? head.revisionN : null,
      stamp: body.stamp,
      optionsHash: body.optionsHash,
      artifactSha256: body.artifactSha256,
    },
    delta.units,
    eventId,
    false,
    isVirtual
      ? {
          deleted: delta.deleted,
          priorTombstoned: head?.tombstonedUnits,
          tombstonedAt: serverTs + 1,
          priorEventIds,
        }
      : undefined,
  )
  // Phase B (virtual): ZERO source cell inserts into Postgres `cells`!
  // On revision N+1 of a virtual (or newly-virtualized) file, clear any
  // sparse `side = 'source'` overlay rows now folded into the new manifest.
  const cellStmts: AquillaStatement[] = isVirtual
    ? head !== null || file.source_virtual !== true
      ? [
          db
            .prepare(`DELETE FROM cells WHERE project_id = ? AND file_id = ? AND side = 'source'`)
            .bind(projectId, fileId),
        ]
      : []
    : buildRevisionCellStmts(db, {
        projectId,
        fileId,
        revisionEventId: eventId,
        author,
        serverTs: serverTs + 1,
        clientTs: serverTs,
        units: delta.units,
        deleted: delta.deleted,
      })
  // Re-import: the file's own row moves with its cells, in one batch.
  const fileStmts: AquillaStatement[] = []
  if (body.file) {
    fileStmts.push(
      db
        .prepare('UPDATE files SET meta = ?, updated_at = ? WHERE id = ? AND project_id = ?')
        .bind(JSON.stringify(mergeFileMeta(file.meta, body.file)), serverTs + 1, fileId, projectId),
    )
  }
  if (artifact && body.rawSourceFormat) {
    fileStmts.push(
      db
        .prepare(
          `INSERT INTO file_source_blobs (file_id, project_id, format, raw_source, r2_key, size_bytes, created_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?)
           ON CONFLICT (file_id) DO UPDATE SET
             project_id = EXCLUDED.project_id, format = EXCLUDED.format, raw_source = NULL,
             r2_key = EXCLUDED.r2_key, size_bytes = EXCLUDED.size_bytes, created_at = EXCLUDED.created_at
           WHERE file_source_blobs.project_id = EXCLUDED.project_id`,
        )
        .bind(fileId, projectId, body.rawSourceFormat, artifact.r2_key, Number(artifact.size_bytes), serverTs + 1),
    )
  }
  const applied = await writeRevision(db, env, {
    projectId,
    fileId,
    manifest,
    eventId,
    author,
    serverTs: serverTs + 1,
    origin: body.origin,
    counts: delta.counts,
    cellStmts: [...cellStmts, ...fileStmts],
    prefix,
    skipRecompute: body.finalizeFollows === true,
    sourceVirtual: isVirtual,
    freshEmptyTargets: isVirtual && head === null,
  })
  if (!applied.ok) return withCors(new Response(applied.reason, { status: 500 }), request)

  if (body.toolOrigin !== undefined) {
    try {
      await stampToolProvenance(db, [{ id: eventId, projectId, author, payload: { tool_origin: body.toolOrigin } }], env.SYNC_SECRET_KEY)
    } catch (err) {
      console.warn('[revisions] tool provenance stamp failed:', err)
    }
  }

  if (env.ProjectSync) {
    const notify = notifyProjectDoFileProgressChanged(env, projectId, fileId, false).catch((err) => {
      console.warn(`[revisions] ProjectSync notify failed for ${projectId}/${fileId}:`, err)
    })
    if (ctx) ctx.waitUntil(notify)
    else void notify
  }
  // Notify live downstreams for standalone revisions (re-imports/updates);
  // fresh imports pass `finalizeFollows: true` and notify once finalized or
  // batch-published so downstreams never sync a still-staged file.
  if (ctx && env.ProjectSync && env.SYNC_SECRET_KEY && body.finalizeFollows !== true) {
    const touches = new Map<string, LaneTouch[]>([
      [projectId, [{ kind: 'file.revision', file: fileId }]],
    ])
    ctx.waitUntil(
      notifyLiveDownstreamsOfUpstreamChanges(db, env.ProjectSync, env.SYNC_SECRET_KEY, touches).catch((err) => {
        console.warn(`[revisions] link-notify failed for ${projectId}/${fileId}:`, err)
      }),
    )
  }

  return withCors(
    Response.json({ noop: false, revisionN, eventId, adopted, counts: delta.counts, unitCount: delta.units.length, ...cellIds }),
    request,
  )
}

/** Every unit continues its parent unchanged, in the parent's order. */
function isUnchanged(delta: RevisionDelta, head: StoredRevisionManifest): boolean {
  return (
    delta.deleted.length === 0 &&
    delta.units.length === head.units.length &&
    delta.units.every((u, i) => u.outcome === 'equal' && u.unit.cellId === head.units[i].cellId)
  )
}

/**
 * Record the file's CURRENT source rows as a revision, ids and event ids
 * untouched, without writing `cells`: a legacy file's first revision, or a
 * re-adoption after per-cell writes moved `cells` past the head.
 */
async function writeAdoptedRevision(
  db: AquillaDb,
  env: RevisionsRouteEnv,
  args: {
    projectId: string
    fileId: string
    revisionN: number
    parentRevisionN: number | null
    stamp: string
    optionsHash: string
    artifactSha256: string
    units: StoredRevisionManifest['units']
    author: string
    serverTs: number
    prefix: string
    sourceVirtual?: boolean
  },
): Promise<{ ok: true; manifest: StoredRevisionManifest } | { ok: false; reason: string }> {
  const manifest: StoredRevisionManifest = {
    fileId: args.fileId,
    revisionN: args.revisionN,
    parentRevisionN: args.parentRevisionN,
    stamp: args.stamp,
    optionsHash: args.optionsHash,
    artifactSha256: args.artifactSha256,
    adopted: true,
    units: args.units,
  }
  const applied = await writeRevision(db, env, {
    projectId: args.projectId,
    fileId: args.fileId,
    manifest,
    eventId: revisionEventId(args.fileId, args.revisionN, args.artifactSha256, args.stamp),
    author: args.author,
    serverTs: args.serverTs,
    origin: 'adopt',
    counts: { equal: 0, changed: 0, moved: 0, inserted: args.units.length, deleted: 0 },
    cellStmts: [],
    prefix: args.prefix,
    sourceVirtual: args.sourceVirtual,
    skipRecompute: true,
  })
  return applied.ok ? { ok: true, manifest } : applied
}

interface WriteArgs {
  projectId: string
  fileId: string
  manifest: StoredRevisionManifest
  eventId: string
  author: string
  serverTs: number
  origin: string
  counts: EventPayloads['file.revision']['counts']
  cellStmts: AquillaStatement[]
  prefix: string
  /** See RevisionRequestBody.finalizeFollows. */
  skipRecompute?: boolean
  /** Phase B: virtual source mode (zero `cells` source rows). */
  sourceVirtual?: boolean
  /** True on a brand-new virtual revision 1 (0 targets/audio). */
  freshEmptyTargets?: boolean
}

/**
 * Manifest to R2 first, then one batch: the event row, the index row + head,
 * the cells (Phase A only), the counters. A failed batch removes the manifest
 * object so a retry starts clean. Once the batch has committed, the manifest is
 * never removed, whatever the follow-up work does.
 */
async function writeRevision(
  db: AquillaDb,
  env: RevisionsRouteEnv,
  args: WriteArgs,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const manifestKey = revisionManifestKey(args.prefix, args.projectId, args.fileId, args.manifest.revisionN)
  await env.SNAPSHOTS.put(manifestKey, JSON.stringify(args.manifest), {
    httpMetadata: { contentType: 'application/json' },
  })
  cacheVirtualManifest(manifestKey, args.manifest)
  const payload: EventPayloads['file.revision'] = {
    revisionN: args.manifest.revisionN,
    parentRevisionN: args.manifest.parentRevisionN,
    artifactSha256: args.manifest.artifactSha256,
    stamp: args.manifest.stamp,
    optionsHash: args.manifest.optionsHash,
    manifestR2Key: manifestKey,
    unitCount: args.manifest.units.length,
    counts: args.counts,
    origin: args.origin,
    ...(args.sourceVirtual ? { sourceVirtual: true } : {}),
  }
  const event: PersistedEvent<'file.revision'> = {
    id: args.eventId,
    schemaVersion: 1,
    projectId: args.projectId,
    fileId: args.fileId,
    cellId: null,
    parentId: null,
    kind: 'file.revision',
    author: args.author,
    payload,
    clientTs: args.serverTs,
    serverTs: args.serverTs,
  }
  try {
    const seq = await allocateSeqRange(db, args.projectId, 1)
    const stmts: AquillaStatement[] = [
      buildBulkEventInsertStmt(db, [
        {
          id: event.id,
          schemaVersion: 1,
          projectId: args.projectId,
          fileId: args.fileId,
          cellId: null,
          parentId: null,
          kind: 'file.revision',
          author: args.author,
          payloadJson: JSON.stringify(payload),
          clientTs: args.serverTs,
          serverTs: args.serverTs,
          serverSeq: seq,
        },
      ]),
      buildSettleSeqRangeStmt(db, args.projectId, seq),
    ]
    buildEventProjectionStmts(db, event, stmts)
    stmts.push(...args.cellStmts)
    if (!args.skipRecompute) {
      if (args.sourceVirtual) {
        const virtualProgress = await buildVirtualFileProgressStmts(db, env.SNAPSHOTS, {
          projectId: args.projectId,
          fileId: args.fileId,
          updatedAt: args.serverTs,
          preloaded: {
            head: {
              projectId: args.projectId,
              fileId: args.fileId,
              headRevisionN: args.manifest.revisionN,
              manifestR2Key: manifestKey,
              revisionEventId: args.eventId,
              author: args.author,
              createdAt: args.serverTs,
            },
            manifest: args.manifest,
            freshEmptyTargets: args.freshEmptyTargets,
            revisionSeq: seq,
          },
        })
        if (virtualProgress) stmts.push(...virtualProgress)
      } else if (args.cellStmts.length > 0) {
        stmts.push(fileCountersRecomputeStmt(db, args.projectId, args.fileId, args.serverTs))
        stmts.push(...fullProgressRecomputeStmts(db, args.projectId, args.fileId, args.serverTs))
      }
    }
    const longDb = withLongOperationTimeout(db, 'import-finalize')
    if (longDb.batchPipelined) await longDb.batchPipelined(stmts)
    else await longDb.batch(stmts)
  } catch (err) {
    await env.SNAPSHOTS.delete(manifestKey).catch(() => undefined)
    console.error(`[revisions] write failed for ${args.projectId}/${args.fileId} r${args.manifest.revisionN}:`, err)
    return { ok: false, reason: 'revision write failed' }
  }

  // The revision is committed from here on, and for a virtual file its manifest
  // is the only copy of that revision's source. Nothing below may remove it, so
  // the assignment refresh runs outside the `try` above: when it fails, the
  // assignment rows stay as the previous revision left them and the error is
  // logged, but the head manifest is kept.
  if (args.sourceVirtual && args.manifest.revisionN > 1) {
    try {
      await refreshVirtualAssignmentCells(db, env, args.projectId, args.fileId)
    } catch (err) {
      console.error(
        `[revisions] assignment refresh failed for ${args.projectId}/${args.fileId} r${args.manifest.revisionN} (the revision is committed):`,
        err,
      )
    }
  }
  return { ok: true }
}

/**
 * AQU-2459 Phase B: if an existing virtual file has active range-scoped
 * assignments, refresh their `assignment_cells` rows from the new manifest
 * so added/removed/renamed units stay in sync with `assignment_member_cells`.
 * Runs after the revision is committed; the caller decides what a failure means.
 */
async function refreshVirtualAssignmentCells(
  db: AquillaDb,
  env: RevisionsRouteEnv,
  projectId: string,
  fileId: string,
): Promise<void> {
  const activeScopes = await db
    .prepare(
      `SELECT s.assignment_id, s.chapter
         FROM assignment_scopes s
         JOIN assignments a ON a.assignment_id = s.assignment_id
        WHERE a.project_id = ? AND s.file_id = ?
          AND a.unassigned_at IS NULL AND a.completed_at IS NULL`,
    )
    .bind(projectId, fileId)
    .all<{ assignment_id: string; chapter: string }>()
    .catch(() => ({ results: [] as Array<{ assignment_id: string; chapter: string }> }))
  if ((activeScopes.results ?? []).length === 0) return
  const vf = await loadVirtualSourceFile(db, env.SNAPSHOTS, projectId, fileId)
  if (!vf) return
  const { keys } = resolveVirtualPlanKeys(vf.rows)
  const byAssignment = new Map<string, Set<string>>()
  for (const row of activeScopes.results ?? []) {
    let chapters = byAssignment.get(row.assignment_id)
    if (!chapters) {
      chapters = new Set<string>()
      byAssignment.set(row.assignment_id, chapters)
    }
    chapters.add(row.chapter)
  }
  const refreshStmts: AquillaStatement[] = []
  for (const [assignmentId, chapters] of byAssignment) {
    const matched = chapters.has('')
      ? vf.rows
      : vf.rows.filter((r) => chapters.has(keys.get(r.cell_id)?.sectionKey ?? ''))
    refreshStmts.push(
      db.prepare(`DELETE FROM assignment_cells WHERE assignment_id = ? AND file_id = ?`).bind(assignmentId, fileId),
    )
    for (let i = 0; i < matched.length; i += 500) {
      const chunk = matched.slice(i, i + 500)
      const vals = chunk.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')
      const b: unknown[] = []
      for (const r of chunk) {
        b.push(assignmentId, fileId, r.cell_id, r.canonical_ref, r.start_ms, r.type)
      }
      refreshStmts.push(
        db
          .prepare(
            `INSERT INTO assignment_cells (assignment_id, file_id, cell_id, canonical_ref, start_ms, type)
             VALUES ${vals} ON CONFLICT DO NOTHING`,
          )
          .bind(...b),
      )
    }
    refreshStmts.push(
      db
        .prepare(
          `UPDATE assignments SET cells_total =
             (SELECT COUNT(*) FROM assignment_cells WHERE assignment_id = ?)
           WHERE assignment_id = ?`,
        )
        .bind(assignmentId, assignmentId),
    )
  }
  if (refreshStmts.length > 0) await db.batch(refreshStmts)
}

function parseBody(text: string): { ok: true; body: RevisionRequestBody } | { ok: false; reason: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'body must be JSON' }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'body must be an object' }
  const r = raw as Record<string, unknown>
  if (typeof r.artifactSha256 !== 'string' || !SHA256_RE.test(r.artifactSha256)) {
    return { ok: false, reason: 'artifactSha256 must be 64 lower-case hex characters' }
  }
  if (typeof r.stamp !== 'string' || !STAMP_RE.test(r.stamp)) return { ok: false, reason: 'stamp must look like <filterId>@<walk>' }
  const origin = r.origin === undefined ? 'import' : r.origin
  if (typeof origin !== 'string' || !ORIGINS.has(origin)) return { ok: false, reason: 'origin is not a known revision origin' }
  const optionsHash = r.optionsHash === undefined ? hashOptions({}) : r.optionsHash
  if (typeof optionsHash !== 'string' || !optionsHash) return { ok: false, reason: 'optionsHash must be a string' }
  const units = validateUnitInputs(r.units)
  if (!units.ok) return units
  if (r.file !== undefined) {
    const f = r.file as Record<string, unknown> | null
    if (!f || typeof f !== 'object' || Array.isArray(f) || typeof f.id !== 'string' || !f.id || typeof f.name !== 'string' || !f.name) {
      return { ok: false, reason: 'file must be an object with an id and a name' }
    }
    if (f.importManifest !== undefined && (!f.importManifest || typeof f.importManifest !== 'object' || Array.isArray(f.importManifest))) {
      return { ok: false, reason: 'file.importManifest must be an object' }
    }
  }
  if (r.artifactId !== undefined && (typeof r.artifactId !== 'string' || !r.artifactId)) return { ok: false, reason: 'artifactId must be a string' }
  if (r.rawSourceFormat !== undefined && (typeof r.rawSourceFormat !== 'string' || !r.rawSourceFormat)) {
    return { ok: false, reason: 'rawSourceFormat must be a string' }
  }
  if (r.finalizeFollows !== undefined && typeof r.finalizeFollows !== 'boolean') {
    return { ok: false, reason: 'finalizeFollows must be a boolean' }
  }
  if ((r.artifactId === undefined) !== (r.rawSourceFormat === undefined)) {
    return { ok: false, reason: 'artifactId and rawSourceFormat must be provided together' }
  }
  for (const flag of ['dryRun', 'realign', 'returnCellIds', 'virtual'] as const) {
    if (r[flag] !== undefined && typeof r[flag] !== 'boolean') return { ok: false, reason: `${flag} must be a boolean` }
  }
  if (r.cellKeys !== undefined) {
    const keys = r.cellKeys as Record<string, unknown> | null
    if (!keys || typeof keys !== 'object' || Array.isArray(keys) || Object.values(keys).some((v) => typeof v !== 'string' || !v)) {
      return { ok: false, reason: 'cellKeys must map cell ids to non-empty unit keys' }
    }
  }
  return {
    ok: true,
    body: {
      artifactSha256: r.artifactSha256,
      stamp: r.stamp,
      optionsHash,
      origin,
      units: units.units,
      ...(r.file !== undefined ? { file: r.file as ReconcileFileMeta } : {}),
      ...(typeof r.artifactId === 'string' ? { artifactId: r.artifactId } : {}),
      ...(typeof r.rawSourceFormat === 'string' ? { rawSourceFormat: r.rawSourceFormat } : {}),
      ...(r.finalizeFollows === true ? { finalizeFollows: true } : {}),
      ...(r.cellKeys !== undefined ? { cellKeys: r.cellKeys as Record<string, string> } : {}),
      ...(r.dryRun === true ? { dryRun: true } : {}),
      ...(r.realign === true ? { realign: true } : {}),
      ...(r.returnCellIds === true ? { returnCellIds: true } : {}),
      ...(r.virtual === true ? { virtual: true } : {}),
      ...(r.toolOrigin !== undefined ? { toolOrigin: r.toolOrigin } : {}),
    },
  }
}

function parserVersionFromMeta(meta: string | null): string | null {
  if (!meta) return null
  try {
    const parsed = JSON.parse(meta) as { parserVersion?: unknown }
    return typeof parsed.parserVersion === 'string' && parsed.parserVersion ? parsed.parserVersion : null
  } catch {
    return null
  }
}

/**
 * The sha256 of the original a legacy file holds NOW, for its adopted
 * revision 1. The source pointer (file_source_blobs) names it; without one,
 * the newest source artifact that is not the incoming re-import (the client
 * stores the new bytes before it posts the revision).
 */
async function currentArtifactSha(db: AquillaDb, projectId: string, fileId: string, incomingSha: string): Promise<string> {
  const pointed = await db
    .prepare(
      `SELECT a.sha256 FROM file_source_blobs b
       JOIN artifacts a ON a.project_id = b.project_id AND a.r2_key = b.r2_key AND a.kind = 'source'
       WHERE b.file_id = ? AND b.project_id = ?
       ORDER BY a.created_at DESC LIMIT 1`,
    )
    .bind(fileId, projectId)
    .first<{ sha256: string | null }>()
  if (pointed?.sha256) return pointed.sha256
  const row = await db
    .prepare(
      `SELECT sha256 FROM artifacts WHERE project_id = ? AND file_id = ? AND kind = 'source' AND sha256 <> ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(projectId, fileId, incomingSha)
    .first<{ sha256: string | null }>()
  return row?.sha256 ?? ''
}
