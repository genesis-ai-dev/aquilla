// AQU-538 slice 4: opt-in sibling-project merge fold (server side).
//
//   POST /api/v1/projects/:hostId/merge-sibling
//     { donorProjectId, lane, donorLaneId? }
//
// The merge tool folds a legacy single-pair "sibling" project (the donor)
// into a host project as one additional target-language LANE. It is the
// front-door analogue of the mirror engine (link-sync.ts): it reads ONE donor
// lane's translations and re-emits them as `target.cell.commit
// { targetLang: <lane> }` events on the HOST through the SAME event insert +
// projection path a translator's first commit takes — so lane-qualified chain
// slots (slice 1) let the new lane coexist beside the host's existing lanes
// without competing for a chain slot.
//
// AQU-1602: that donor lane is chosen by `lanes.id` (`donorLaneId`), falling
// back to the donor's single active lane. It used to be the former default
// lane by tag and nothing else, so a donor whose one lane is not that lane
// folded nothing while reporting success — see chooseDonorLane. The host lane
// comes back as `hostLaneId` so callers can address it by id too.
//
// Match key: the shared `cell_id`. A donor cell whose id also exists on the
// host's SOURCE side becomes a host lane commit chained on the host source
// row's event_id (a first commit on a fresh lane chains on the source head,
// exactly like a translator's first commit); a donor cell with no matching
// host source row is reported as skipped, never guessed (design decision 7).
//
// Deterministic event ids (reusing link-sync.ts's uuid-from-hash helper keyed
// on host project + donor event + lane) make a re-run idempotent: the events
// PK ON CONFLICT drops the duplicate insert and the projection UPSERT re-writes
// the same value, so the final cells state is unchanged and no event doubles.
//
// This module never touches the donor's rows and never touches the host's
// default lane — it only ever INSERTs the new lane's target rows, and (AQU-1550)
// the `lanes` record those rows have to point at.

import { verifyTokenForProject } from '../auth'
import { checkProjectMembershipDetailed, liveWriteGrantRefusal } from './membership'
import {
  buildEventProjectionStmts,
  fileCountersRecomputeStmt,
  type PersistedEvent,
} from './event-projection'
import { buildBulkEventInsertStmts, allocateSeqRange, buildSettleSeqRangeStmt, type SeqEventInsertRow } from './event-insert'
import { deterministicMirrorEventId } from './link-sync'
import { fullProgressRecomputeStmts } from './progress-projection'
import {
  loadProjectVirtualSourceFiles,
  virtualSourcePinHash,
  type ManifestR2Bucket,
} from '../../../db/shared/virtual-source-store'
import { buildVirtualFileProgressStmts } from './virtual-progress'
import type { EventPayloads } from './types'
import {
  ensureTargetLaneStmt,
  listProjectLanes,
  retryingLaneIdCollision,
} from '../../../db/shared/lanes'
import { firstTargetLaneStmts } from '../../../db/shared/lane-grants'
import { visibleTagsForMember } from '../../../db/shared/lane-visibility'
import { laneDisplayName } from '../../../src/lib/lanes/lane-display'
import {
  chooseDonorLane,
  donorLaneRefusalMessage,
  type ChooseDonorLaneRefusal,
  type DonorLaneCandidate,
} from '../../../src/lib/lanes/merge-donor-lane'

const BATCH_LIMIT = 100
const MERGE_AUTHOR = 'merge-sibling'
const MERGE_SCHEMA_VERSION = 1

export interface MergeSkip {
  cellId: string
  preview: string
}

export interface MergeSiblingResult {
  merged: number
  skipped: MergeSkip[]
  lane: string
  /** AQU-1602: the donor lane that was folded, by `lanes.id`. */
  donorLaneId: string
  /**
   * AQU-1602: the host lane the rows landed in, by `lanes.id` — the record
   * `ensureTargetLaneStmt` created, or the one an earlier run already made.
   * Null only when there was nothing to fold, so no lane was created.
   */
  hostLaneId: string | null
}

/**
 * AQU-1602: the donor lane could not be chosen, so nothing was written. The
 * route turns this into a 400 with the candidates; it is never a 500.
 */
export class MergeSiblingRefusal extends Error {
  constructor(
    readonly reason: ChooseDonorLaneRefusal,
    readonly candidates: DonorLaneCandidate[],
  ) {
    super(donorLaneRefusalMessage(reason, candidates))
    this.name = 'MergeSiblingRefusal'
  }
}

/**
 * Deterministic id for a merge commit — reuses link-sync.ts's exported
 * uuid-from-hash helper (deterministicMirrorEventId) with a `merge:<lane>:`
 * prefix on the donor event id so the key covers host project + donor row +
 * lane. Stable across re-runs so replays dedupe via the events PK.
 */
export function deterministicMergeEventId(
  hostProjectId: string,
  donorEventId: string,
  lane: string,
): string {
  return deterministicMirrorEventId(hostProjectId, `merge:${lane}:${donorEventId}`)
}

interface DonorTargetRow {
  file_id: string
  cell_id: string
  value: string
  value_html: string | null
  event_id: string
}

interface HostSourceRow {
  file_id: string
  cell_id: string
  event_id: string
}

/**
 * Fold the donor's default-lane translations into the host as one new lane.
 * Idempotent + safe to re-run (deterministic ids + PK dedupe + value-stable
 * projection UPSERT). Does not lock anything itself; the auth-worker route is
 * the single caller and single-flights per host by construction (one operator
 * click).
 */
export async function mergeSibling(
  db: AquillaDb,
  args: {
    hostProjectId: string
    donorProjectId: string
    lane: string
    /**
     * AQU-1602: the donor lane to fold, by `lanes.id`. Omitted picks the
     * donor's single active lane; a donor with several is refused rather than
     * guessed. See {@link chooseDonorLane}.
     */
    donorLaneId?: string | null
    /**
     * [Pen test 2026-11-26] Donor lane ids the caller may read. `null` means
     * every lane (wall off, Maintainer+, platform). A lane outside the set is
     * treated as if it did not exist: never folded, never named in a refusal.
     */
    readableDonorLaneIds?: ReadonlySet<string> | null
    /** AQU-2459 Phase B: R2 bucket for virtual source files on the host project. */
    r2?: ManifestR2Bucket
  },
): Promise<MergeSiblingResult> {
  const { hostProjectId, donorProjectId, lane } = args

  // AQU-1602: which donor lane is being folded. The tool used to read the
  // donor's `target_lang = ''` rows and only those, so a donor whose one lane
  // is not the former default lane folded nothing while reporting success.
  const donorLanes = (await listProjectLanes(db, donorProjectId))
    .filter((row) => row.role === 'target')
    .map((row) => ({
      id: row.id,
      name: laneDisplayName(row),
      legacyTag: row.legacyTag,
      archivedAt: row.archivedAt,
    }))
    .filter((row) => args.readableDonorLaneIds == null || args.readableDonorLaneIds.has(row.id))
  const chosen = chooseDonorLane({ lanes: donorLanes, donorLaneId: args.donorLaneId })
  if (!chosen.ok) throw new MergeSiblingRefusal(chosen.reason, chosen.candidates)
  const donorLane = chosen.lane

  // The donor's target rows for that lane — the translations being folded.
  //
  // Matched on `lane_id`, which is row identity: `cells.lane_id` is NOT NULL
  // (migration 0104) and part of the primary key (0114), so there is no legacy
  // row for a tag fallback to rescue. Same key the assignment and
  // last-change reads use (AQU-1609, readLaneLastChange).
  const donorRows =
    (
      await db
        .prepare(
          `SELECT file_id, cell_id, value, value_html, event_id
             FROM cells
            WHERE project_id = ? AND side = 'target' AND lane_id = ?`,
        )
        .bind(donorProjectId, donorLane.id)
        .all<DonorTargetRow>()
    ).results ?? []

  // Host SOURCE rows — the shared-cell_id invariant lives here: a donor cell
  // can only fold into the host if the host has a source row with the same
  // cell_id (its file_id + event_id become the new lane commit's file + parent).
  const hostSourceRows =
    (
      await db
        .prepare(
          `SELECT file_id, cell_id, event_id
           FROM cells
           WHERE project_id = ? AND side = 'source'`,
        )
        .bind(hostProjectId)
        .all<HostSourceRow>()
    ).results ?? []

  const hostByCell = new Map<string, { fileId: string; eventId: string; sourceContentHash?: string }>()
  for (const r of hostSourceRows) {
    // First source row per cell_id wins; the shared-cell_id invariant means
    // cell ids are unique per host anyway.
    if (!hostByCell.has(r.cell_id)) hostByCell.set(r.cell_id, { fileId: r.file_id, eventId: r.event_id })
  }
  const virtualHostFileIds = new Set<string>()
  if (args.r2) {
    const vFiles = await loadProjectVirtualSourceFiles(db, args.r2, hostProjectId)
    for (const vf of vFiles) {
      virtualHostFileIds.add(vf.head.fileId)
      for (const s of vf.rows) {
        if (!hostByCell.has(s.cell_id)) {
          hostByCell.set(s.cell_id, {
            fileId: vf.head.fileId,
            eventId: s.event_id,
            sourceContentHash: virtualSourcePinHash(s),
          })
        }
      }
    }
  }

  const skipped: MergeSkip[] = []
  const eventRows: SeqEventInsertRow[] = []
  const persisted: PersistedEvent[] = []
  const now = Date.now()

  for (const donor of donorRows) {
    const host = hostByCell.get(donor.cell_id)
    if (!host) {
      skipped.push({ cellId: donor.cell_id, preview: (donor.value ?? '').slice(0, 40) })
      continue
    }
    const eventId = deterministicMergeEventId(hostProjectId, donor.event_id, lane)
    const payload: EventPayloads['target.cell.commit'] = {
      value: donor.value ?? '',
      valueHtml: donor.value_html ?? undefined,
      // Lane-qualified: this is the whole point — the fold lands on `lane`,
      // never the host default lane.
      targetLang: lane,
      // AD-9 staleness pin: the merged translation was made against the host's
      // current source head (the parent we chain on).
      sourceEventId: host.eventId,
      ...(host.sourceContentHash ? { sourceContentHash: host.sourceContentHash } : {}),
    }
    const base = {
      id: eventId,
      schemaVersion: MERGE_SCHEMA_VERSION,
      projectId: hostProjectId,
      fileId: host.fileId,
      cellId: donor.cell_id,
      // A first commit on a fresh lane chains on the source head, exactly like
      // a translator's first commit (slice 1 lane-qualified the chain slot).
      parentId: host.eventId,
      kind: 'target.cell.commit' as const,
      author: MERGE_AUTHOR,
      clientTs: now,
      serverTs: now,
    }
    eventRows.push({ ...base, payloadJson: JSON.stringify(payload), serverSeq: 0 })
    persisted.push({ ...base, payload })
  }

  if (eventRows.length === 0) {
    // Nothing matched, so no lane was created — report the one an earlier run
    // may have left, and null otherwise.
    return {
      merged: 0,
      skipped,
      lane,
      donorLaneId: donorLane.id,
      hostLaneId: await readHostLaneId(db, hostProjectId, lane),
    }
  }

  // Allocate real server_seqs and commit through the front door (canonical
  // events INSERT + buildEventProjectionStmts — the same projection code the
  // live HTTP path uses). No chainGate: like the mirror engine and rebuild,
  // the fold arbitrates winners itself (each event is the sole first commit on
  // its fresh lane, so there is nothing to compete with).
  const baseSeq = await allocateSeqRange(db, hostProjectId, eventRows.length)
  for (let i = 0; i < eventRows.length; i++) {
    eventRows[i].serverSeq = baseSeq + i
    persisted[i].serverSeq = baseSeq + i
  }

  // AQU-1549: one fold event per matched donor cell, and a donor is a whole
  // legacy project. A single INSERT for all of them is what failed every merge
  // past 5,461 cells (the driver's bind ceiling — see buildBulkEventInsertStmts),
  // so the rows go out in bounded statements instead — same rows, same order,
  // same `ON CONFLICT (id) DO NOTHING` replay safety.
  const allStmts: AquillaStatement[] = buildBulkEventInsertStmts(db, eventRows)
  for (const event of persisted) {
    buildEventProjectionStmts(db, event, allStmts, { deferFileCounters: true })
  }
  allStmts.push(buildSettleSeqRangeStmt(db, hostProjectId, baseSeq))
  // AQU-1550: every cell row points at a `lanes` record (cells.lane_id is NOT
  // NULL), and the projection above resolves it by tag — so the fold's lane has
  // to exist before the first cell lands. Nothing else creates it before then:
  // the identity route creates the record itself only when the fold wrote no rows.
  // The lane statement leads the FIRST batch, so the record and the first rows
  // that use it commit together: a fold that fails before writing anything
  // leaves no empty lane behind, and a re-run finds the record and reuses it.
  // AQU-1606: that statement mints an id. A global collision rolls the batch
  // back, and the retry builds the lane statements again, so each attempt
  // carries a new id (AQU-2587: built once outside the retry, every attempt
  // reused the clashing id and the merge failed). Nothing is written twice.
  // AQU-2355: the fold's lane is new to the host, and a lane created later
  // reaches nobody below Maintainer — a Maintainer staffs it. Only a host with
  // no target lane yet gives its members this first one; that statement
  // follows the lane statement in the same batch, keyed by the tag because the
  // lane statement keeps an existing record.
  const laneStmts = () => [
    ensureTargetLaneStmt(db, hostProjectId, lane),
    ...firstTargetLaneStmts(db, hostProjectId, { legacyTag: lane }, null),
  ]
  const lead = await retryingLaneIdCollision(async () => {
    const head = laneStmts()
    const take = Math.min(BATCH_LIMIT - head.length, allStmts.length)
    await runFoldBatch(db, [...head, ...allStmts.slice(0, take)])
    return take
  })
  for (let i = lead; i < allStmts.length; i += BATCH_LIMIT) {
    await runFoldBatch(db, allStmts.slice(i, i + BATCH_LIMIT))
  }

  // Recompute file counters + per-lane progress for touched host files
  // (deferFileCounters above skipped the per-event recompute).
  const touchedFiles = new Set<string>()
  for (const p of persisted) if (p.fileId) touchedFiles.add(p.fileId)
  for (const fileId of touchedFiles) {
    if (virtualHostFileIds.has(fileId) && args.r2) {
      const vStmts = await buildVirtualFileProgressStmts(db, args.r2, {
        projectId: hostProjectId,
        fileId,
        updatedAt: now,
      })
      if (vStmts && vStmts.length > 0) await db.batch(vStmts)
    } else {
      await db.batch([
        fileCountersRecomputeStmt(db, hostProjectId, fileId, now),
        ...fullProgressRecomputeStmts(db, hostProjectId, fileId, now),
      ])
    }
  }

  return {
    merged: eventRows.length,
    skipped,
    lane,
    donorLaneId: donorLane.id,
    hostLaneId: await readHostLaneId(db, hostProjectId, lane),
  }
}

/**
 * AQU-1602: the host lane the fold writes into, by `lanes.id`.
 *
 * `ensureTargetLaneStmt` is an upsert that keeps an existing record, so the id
 * it would have minted is not the lane's id on a re-run. Reading the row back
 * by its tag gives the caller the lane it can address by id either way.
 */
async function readHostLaneId(
  db: AquillaDb,
  hostProjectId: string,
  tag: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT id FROM lanes
        WHERE project_id = ? AND role = 'target' AND legacy_tag = ?`,
    )
    .bind(hostProjectId, tag)
    .first<{ id: string }>()
  return row?.id ?? null
}

/**
 * One atomic batch of fold statements, pipelined where the executor can.
 *
 * AQU-1549: the fold writes two projection statements per folded cell, so a
 * Bible-sized donor means well over ten thousand of them. `batch()` awaits them
 * one at a time — at the rate the shim documents for that through Hyperdrive
 * (see `batchPipelined` in db/shim/postgres.ts) even a few thousand cells
 * outlast PENDING_ALLOC_TTL_MS, the bound every write batch is meant to finish
 * inside. `batchPipelined` keeps the order and the all-or-nothing transaction
 * of `batch()`; the mirror sync and the import writers make the same choice
 * for the same reason. Executors without it (test doubles) fall back to
 * `batch()`.
 */
async function runFoldBatch(db: AquillaDb, stmts: AquillaStatement[]): Promise<void> {
  if (db.batchPipelined) {
    await db.batchPipelined(stmts)
    return
  }
  await db.batch(stmts)
}

const PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/merge-sibling$/

/** Minimum role to run a merge — project_lead (500)+, checked on the HOST via
 *  the service token minted by auth-worker (which has already verified 500+ on
 *  both host and donor). */
const MERGE_MIN_ROLE = 500

export interface MergeSiblingRouteEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  /** AQU-730: "1" or "true" turns the lane read wall on. */
  LANE_READ_WALL?: string
  /** AQU-2459 Phase B: R2 bucket holding revision manifests for virtual source files. */
  SNAPSHOTS?: R2Bucket
}

export async function handleMergeSiblingRequest(
  request: Request,
  env: MergeSiblingRouteEnv,
): Promise<Response | null> {
  const url = new URL(request.url)
  const match = url.pathname.match(PATH_RE)
  if (!match) return null
  if (request.method !== 'POST') return null

  if (!env.SYNC_SECRET_KEY) {
    return new Response('SYNC_SECRET_KEY not configured', { status: 500 })
  }
  if (!env.AQUILLA_PG) {
    return new Response('AQUILLA_PG binding not configured', { status: 500 })
  }

  const hostId = decodeURIComponent(match[1])

  const authHeader = request.headers.get('Authorization') ?? ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null
  if (!token) {
    return new Response('missing Authorization header', { status: 401 })
  }
  const auth = await verifyTokenForProject(token, hostId, env.SYNC_SECRET_KEY)
  if (!auth.ok) return new Response(auth.reason, { status: auth.status })
  if (auth.claims.role < MERGE_MIN_ROLE) {
    return new Response('role >= project_lead (500) required', { status: 403 })
  }
  // [Pen test 2026-12-29] Still a lead of the HOST now, not only at mint time.
  // The donor's live role is checked below; the host's was the token's word.
  // The fold cannot be undone, so a removed lead must not get one last run.
  const revoked = await liveWriteGrantRefusal(env.AQUILLA_PG, auth.claims, MERGE_MIN_ROLE)
  if (revoked) return new Response(revoked, { status: 403 })

  type MergeBody = { donorProjectId?: unknown; lane?: unknown; donorLaneId?: unknown }
  let body: MergeBody
  try {
    body = (await request.json()) as MergeBody
  } catch {
    return new Response('invalid JSON body', { status: 400 })
  }
  const donorProjectId = typeof body.donorProjectId === 'string' ? body.donorProjectId : ''
  const lane = typeof body.lane === 'string' ? body.lane.trim() : ''
  // AQU-1602: optional — omitted means "the donor's single active lane".
  const donorLaneId = typeof body.donorLaneId === 'string' ? body.donorLaneId.trim() : ''
  if (!donorProjectId) return new Response('donorProjectId required', { status: 400 })
  if (!lane) return new Response('lane required', { status: 400 })
  if (donorProjectId === hostId) return new Response('donor and host must differ', { status: 400 })

  // [Pen test 2026-09-29] The token only proves host access. `donorProjectId`
  // is body-supplied, so verify the caller's LIVE role on the donor here too —
  // otherwise a host project_lead could call this route directly and copy any
  // other tenant's translations into their own project. Platform operators
  // (`src: "platform"`) have no membership rows and are exempt, matching the
  // write perimeter. Fail closed: a missing/low donor role is a 403.
  let readableDonorLaneIds: ReadonlySet<string> | null = null
  if (auth.claims.src !== 'platform') {
    const donor = await checkProjectMembershipDetailed(
      env.AQUILLA_PG,
      donorProjectId,
      auth.claims.userId,
    )
    if (donor.roleLevel === null || donor.roleLevel < MERGE_MIN_ROLE) {
      return new Response('role >= project_lead (500) required on donor project', {
        status: 403,
      })
    }
    // [Pen test 2026-11-26] Project Lead (500) sits below the read wall's
    // Maintainer floor, so a lane-walled donor lead must not fold (and so
    // read, via the host they own or `skipped[].preview`) a donor lane they
    // were never granted. The same grants every walled read route uses.
    readableDonorLaneIds = (
      await visibleTagsForMember(
        env.AQUILLA_PG,
        env.LANE_READ_WALL,
        donorProjectId,
        auth.claims.userId,
        donor.roleLevel,
      )
    ).visible
  }

  let result: MergeSiblingResult
  try {
    result = await mergeSibling(env.AQUILLA_PG, {
      hostProjectId: hostId,
      donorProjectId,
      lane,
      donorLaneId: donorLaneId || undefined,
      readableDonorLaneIds,
      r2: env.SNAPSHOTS,
    })
  } catch (err) {
    // AQU-1602: an unchoosable donor lane is the caller's to resolve, not a
    // server fault. Nothing was written, so the merge is safe to re-run with
    // one of the lanes named here.
    if (err instanceof MergeSiblingRefusal) {
      return Response.json(
        {
          error: err.message,
          reason: err.reason,
          donorLanes: err.candidates.map((candidate) => ({
            id: candidate.id,
            name: candidate.name,
          })),
        },
        { status: 400 },
      )
    }
    throw err
  }

  return Response.json({ hostId, ...result })
}
