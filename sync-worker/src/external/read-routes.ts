// External read surface (AGENT-API §4 read tier — AQU-533 W1-C).
//
//   GET /api/v1/external/me                                — identity bootstrap
//   GET /api/v1/external/orgs                              — list accessible orgs      (org-read-routes.ts)
//   GET /api/v1/external/orgs/:orgId/projects              — that org's projects       (org-read-routes.ts)
//   GET /api/v1/external/projects?orgId=                   — list accessible projects
//   GET /api/v1/external/projects/:projectId                — one project + settings/version
//   GET /api/v1/external/search?q=&projectIds=a,b          — cross-project search      (search-reads.ts)
//   GET /api/v1/external/projects/:projectId/search?q=&side=&limit=&cursor=            (search-reads.ts)
//   GET /api/v1/external/projects/:projectId/similar?cellId=|text=&limit=&cursor=
//   GET /api/v1/external/projects/:projectId/files?limit=&cursor=
//   GET /api/v1/external/projects/:projectId/files/:fileId/cells?since=&limit=&cursor=
//   GET /api/v1/external/projects/:projectId/cells/:cellId/history?limit=&cursor=
//   GET /api/v1/external/projects/:projectId/connector-history?limit=&cursor=
//   GET /api/v1/external/projects/:projectId/settings          — settings + live version
//   GET /api/v1/external/projects/:projectId/activity?kinds=&fileId=&since=&limit=&cursor=  (activity-route.ts)
//   GET /api/v1/external/projects/:projectId/changesets/pending  (pending-changesets-route.ts)
//   GET /api/v1/external/projects/:projectId/cells/:cellId/prompt-preview?targetLang=&fileId=
//
// /me, /orgs and /projects are the REST cold-start set (mirrors of the MCP
// get_identity_and_scope / list_orgs / list_projects tools): they need only a
// valid credential, no projectId — without them a REST caller had no way to
// discover a project id at all.
//
// Auth: `Authorization: Bearer aqk_...` — a credential minted via the
// api_credentials table (db/shared/api-credentials.ts), NOT a sync-token JWT.
// The shared gate lives in read-auth.ts; every request:
//   1. validates the credential (hashed lookup, revocation/expiry),
//   2. checks it is scoped to this project (credential.projectId null-or-match)
//      and this project's org (credential.orgId null-or-match projects.org_id),
//   3. resolves the calling user's LIVE role on the project (>= VIEWER (100)
//      required) — never trusts a role baked into the credential itself.
//
// These are thin wrappers: no query/search/read logic is reimplemented here.
//   - /search (both forms) lives in search-reads.ts and delegates to
//     scoped-search.ts's queryScopedSearch, the single structural choke-point
//     for project-scoped FTS (same as search-route.ts).
//   - /orgs and /orgs/:orgId/projects live in org-read-routes.ts over the
//     shared orgs-list.ts / projects-list.ts scope queries.
//   - /similar lives in similar-route.ts (this file is at its size budget) and
//     delegates to the same choke-point's querySimilarSourceCells. It is
//     mounted from THIS router so the MCP tier, which delegates reads through
//     handleExternalReadRequest alone, picks it up like every other read.
//   - /files and /files/:fileId/cells delegate to the EXISTING internal route
//     handlers (files-read-route.ts, cells-read-route.ts) via an in-process
//     call: we mint a short-lived internal sync-token JWT encoding the role we
//     already resolved and hand it to the handler exactly as an in-app caller
//     would. No network round-trip occurs and neither file is modified —
//     this sidesteps extracting their (non-exported, ETag/anchor-chain-walk-
//     entangled) internals, which extract-and-reexport would otherwise need.
//     SWARM-TODO(W1-C): if a later pass extracts real query helpers from
//     those routes, switch to calling them directly instead of minting a
//     token.
//   - /cells/:cellId/history is NOT scoped by fileId in the external contract
//     (unlike the internal route, which requires one) — cell_id is queried
//     directly against `events` per-project rather than per-(project,file),
//     which the internal handler cannot do. This duplicates the internal
//     route's small SELECT + JSON-payload mapping rather than its behavior.
//
// Response shape: always `{ data: [...], nextCursor: string | null }`
// (delta/resync flags from the underlying cells read are passed through
// alongside `data` when present). Errors: `{ error: { code, message } }`
// with codes from external/errors.ts.

import { errorResponse, externalError } from "./errors"
import { resolveExternalLaneParam } from "./external-lane"
import { listProjectsForCredential, PROJECT_LIST_DEFAULT_LIMIT, PROJECT_LIST_MAX_LIMIT } from "./projects-list"
import { assertOrgInCredentialScope, handleExternalOrgReadRequest } from "./org-read-routes"
import { handleExternalCrossProjectSearch, handleExternalSearch } from "./search-reads"
import { handleFilesReadRequest } from "../events/files-read-route"
import { handleCellsReadRequest } from "../events/cells-read-route"
import { loadProjectSettings } from "../../../db/shared/projects"
import { loadTranslationInstructions } from "../../../db/shared/load-translation-instructions"
import { filterSettingsBlobForMember, visibleTagsForMember } from "../../../db/shared/lane-visibility"
import { eventRowsForVisibleLanes } from "../events/lane-read-wall"
import { encodeCursor, paginate, parsePageParams } from "./pagination"
import { recordAgentRead, resolveAuthorshipPolicy, scrubAuthorField } from "./pii"
import { handleExternalSimilarRequest } from "./similar-route"
import { handleExternalActivityRequest } from "./activity-route"
import { handleExternalConnectorHistoryRequest } from "./connector-history-route"
import { handleExternalPendingChangesetsRequest } from "./pending-changesets-route"
import { handlePromptPreview } from "./prompt-preview"
import { loadProjectDetail } from "./project-detail"
import { listPendingInvites, listProjectMembers, MEMBERS_READ_FLOOR } from "./members-read"
import { loadEffectiveChecks } from "./effective-checks"
import {
  authenticateAndScope,
  authenticateCredential,
  checkReadRateLimit,
  mintInternalToken,
  type ExternalReadsEnv,
} from "./read-auth"

export type { ExternalReadsEnv } from "./read-auth"
export { mintInternalToken } from "./read-auth"

const ME_RE = /^\/api\/v1\/external\/me$/
const PROJECTS_RE = /^\/api\/v1\/external\/projects$/
const PROJECT_DETAIL_RE = /^\/api\/v1\/external\/projects\/([^/]+)$/
const CROSS_SEARCH_RE = /^\/api\/v1\/external\/search$/
const SEARCH_RE = /^\/api\/v1\/external\/projects\/([^/]+)\/search$/
const FILE_CELLS_RE = /^\/api\/v1\/external\/projects\/([^/]+)\/files\/([^/]+)\/cells$/
const FILES_RE = /^\/api\/v1\/external\/projects\/([^/]+)\/files$/
const CELL_HISTORY_RE = /^\/api\/v1\/external\/projects\/([^/]+)\/cells\/([^/]+)\/history$/
const SETTINGS_RE = /^\/api\/v1\/external\/projects\/([^/]+)\/settings$/
const PROMPT_PREVIEW_RE = /^\/api\/v1\/external\/projects\/([^/]+)\/cells\/([^/]+)\/prompt-preview$/
const MEMBERS_RE = /^\/api\/v1\/external\/projects\/([^/]+)\/members$/

// ---------------------------------------------------------------------------
// GET /api/v1/external/me — cold-start step 1: prove the token works, learn
// your identity, autonomy mode, scope, and what to call next.
// ---------------------------------------------------------------------------

async function handleExternalMe(request: Request, env: ExternalReadsEnv): Promise<Response> {
  if (!env.AQUILLA_PG) return externalError("job_failed", "AQUILLA_PG not configured", 500)
  const authed = await authenticateCredential(request, env)
  if (!authed.ok) return authed.response
  const limited = await checkReadRateLimit(env.AQUILLA_PG, authed.credential)
  if (limited) return limited
  const cred = authed.credential
  return Response.json({
    // AQU-1180: identity is opt-in. By default /me answers "which token am I
    // and what may I do", never "who is the human behind it" — an agent needs
    // the former to work and the latter never leaves this worker unless an
    // OWNER minted the credential with `pii` on. The scope ids (org/project)
    // stay: they are the credential's own reach, not a person.
    ...(cred.pii === true ? { userId: cred.userId, username: cred.username } : {}),
    mode: cred.mode,
    // AQU-1242: a read-only token has to learn that from /me. Otherwise its
    // first discovery of the ceiling is a 403 on a plan it already built, and
    // an agent cannot tell that refusal apart from a role problem it might
    // usefully retry.
    access: cred.access,
    orgId: cred.orgId,
    ...(cred.orgIds !== undefined ? { orgIds: cred.orgIds } : {}),
    projectId: cred.projectId,
    ...(cred.canCreateProjects === true ? { canCreateProjects: true } : {}),
    credentialId: cred.credentialId,
    hints: {
      access:
        cred.access === "read"
          ? "read-only token: every write surface (changeset prepare/commit, artifact upload) answers 403 scope_denied. Reads, search and export work normally. Nothing you do can change this project."
          : "read-write token: you may stage and commit changesets, subject to the mode below and your live project role.",
      mode:
        cred.access === "read"
          ? "not applicable on a read-only token: there is nothing to approve because nothing can be staged."
          : cred.mode === "ask"
          ? "ask mode: you can prepare changesets but a commit needs a human approval at the approvalUrl first (commit returns 428 confirmation_required until then)."
          : "act mode: commit applies a prepared changeset immediately.",
      next: "GET /api/v1/external/projects to find a projectId, then GET /api/v1/external/projects/:projectId/files. Managing a whole workspace? GET /api/v1/external/orgs, then /api/v1/external/orgs/:orgId/projects, and search several at once with GET /api/v1/external/search?q=&projectIds=a,b. GET /api/v1/external for the full API map.",
    },
  })
}

/** `?sort=created` (newest first) on the list reads a "new X" poller walks.
 *  Absent = each route's existing order; anything else is a 400, so a typo
 *  cannot silently fall back to an order the poller would misread. */
function parseSortParam(params: URLSearchParams): "created" | null | Response {
  const sort = params.get("sort")
  if (sort === null || sort === "") return null
  if (sort === "created") return "created"
  return externalError("validation_failed", `unknown sort "${sort}" (supported: created)`, 400)
}

// ---------------------------------------------------------------------------
// GET /api/v1/external/projects — cold-start step 2: find a projectId.
// (REST mirror of the MCP list_projects tool; same shared query.)
// Optional ?orgId= narrows to one org (AQU-1236) — a filter on top of the
// credential's own scope, never a widening of it.
// ---------------------------------------------------------------------------

async function handleExternalProjects(request: Request, env: ExternalReadsEnv): Promise<Response> {
  if (!env.AQUILLA_PG) return externalError("job_failed", "AQUILLA_PG not configured", 500)
  const authed = await authenticateCredential(request, env)
  if (!authed.ok) return authed.response
  const limited = await checkReadRateLimit(env.AQUILLA_PG, authed.credential)
  if (limited) return limited

  const params = new URL(request.url).searchParams
  const orgId = params.get("orgId")
  const sort = parseSortParam(params)
  if (sort instanceof Response) return sort
  const cred = authed.credential
  if (orgId !== null) {
    // Same gate as /orgs/:orgId/projects, deliberately shared: the two spellings
    // of "this org's projects" must answer an out-of-scope org identically
    // (scope_denied), or one of them would quietly return [] and make "not
    // yours" indistinguishable from "empty".
    const denied = await assertOrgInCredentialScope(env.AQUILLA_PG, cred, orgId)
    if (denied) return denied
  }

  const { limit, offset } = parsePageParams(new URL(request.url), {
    defaultLimit: PROJECT_LIST_DEFAULT_LIMIT,
    maxLimit: PROJECT_LIST_MAX_LIMIT,
  })
  const { projects, total } = await listProjectsForCredential(
    env.AQUILLA_PG,
    cred,
    {
      ...(orgId !== null ? { orgId } : {}),
      ...(sort ? { sort } : {}),
      limit,
      offset,
      // AQU-2504: name this route, not the MCP tool, in any support-access
      // audit row — the trail should say which adapter the operator used.
      tool: "GET /api/v1/external/projects",
    },
  )
  const seen = offset + projects.length
  return Response.json({ data: projects, total, nextCursor: seen < total ? encodeCursor(seen) : null })
}

// ---------------------------------------------------------------------------
// GET /api/v1/external/projects/:projectId — cold-start step 3: read one
// project's detail INCLUDING its settings blob and live settings version.
//
// AQU-1222: this path used to fall through to the discovery 404, which left
// `PatchSettings.ifMatchVersion` (a hard prepare-time equality check) with no
// read to source it from. The response is the shared ExternalProjectDetail
// shape, identical to the MCP get_project tool's.
// ---------------------------------------------------------------------------

async function handleExternalProjectDetail(
  request: Request,
  env: ExternalReadsEnv,
  projectId: string,
): Promise<Response> {
  const authed = await authenticateAndScope(request, env, projectId)
  if (!authed.ok) return authed.response
  if (env.AQUILLA_PG) {
    const limited = await checkReadRateLimit(env.AQUILLA_PG, authed.ctx.credential)
    if (limited) return limited
  }

  // authenticateAndScope already 404s an unknown project id; a null here means
  // the project was deleted between the two reads.
  const detail = await loadProjectDetail(env.AQUILLA_PG as AquillaDb, projectId, authed.ctx.role, {
    flag: env.LANE_READ_WALL,
    userId: Number(authed.ctx.credential.userId),
  })
  if (!detail) return externalError("not_found", "project not found", 404)
  return Response.json(detail)
}

// ---------------------------------------------------------------------------
// GET /api/v1/external/projects/:projectId/files
// ---------------------------------------------------------------------------

async function handleExternalFiles(
  request: Request,
  env: ExternalReadsEnv,
  projectId: string,
): Promise<Response> {
  const authed = await authenticateAndScope(request, env, projectId)
  if (!authed.ok) return authed.response
  if (env.AQUILLA_PG) {
    const limited = await checkReadRateLimit(env.AQUILLA_PG, authed.ctx.credential)
    if (limited) return limited
  }

  const url = new URL(request.url)
  const { limit, offset } = parsePageParams(url)
  const sort = parseSortParam(url.searchParams)
  if (sort instanceof Response) return sort

  const token = await mintInternalToken(env, authed.ctx, projectId, "")
  const internalUrl = new URL(request.url)
  internalUrl.pathname = `/api/v1/projects/${encodeURIComponent(projectId)}/files`
  internalUrl.search = ""
  const internalRes = await handleFilesReadRequest(
    new Request(internalUrl.toString(), { headers: { Authorization: `Bearer ${token}` } }),
    env,
  )
  if (!internalRes) return externalError("not_found", "files route did not match", 404)
  if (!internalRes.ok) {
    return externalError("validation_failed", await internalRes.text(), internalRes.status)
  }

  const body = (await internalRes.json()) as { files: Array<{ fileId?: unknown }> }
  const files = sort === "created" ? await sortFilesNewestFirst(env.AQUILLA_PG as AquillaDb, projectId, body.files) : body.files
  return Response.json(paginate(files, offset, limit))
}

/** The internal files route orders by last edit and does not serialize
 *  `created_at`, so the newest-first order is read separately and applied to
 *  the rows that route already filtered (deleted files, lane wall). */
async function sortFilesNewestFirst<T extends { fileId?: unknown }>(
  db: AquillaDb,
  projectId: string,
  files: T[],
): Promise<T[]> {
  const { results } = await db
    .prepare("SELECT id FROM files WHERE project_id = ? ORDER BY created_at DESC NULLS LAST, id DESC")
    .bind(projectId)
    .all<{ id: string }>()
  const rank = new Map(results.map((r, i) => [r.id, i]))
  const at = (f: T) => (typeof f.fileId === "string" ? rank.get(f.fileId) : undefined) ?? Number.MAX_SAFE_INTEGER
  return [...files].sort((a, b) => at(a) - at(b))
}

/**
 * AQU-1426: give every cell row an EXPLICIT `hidden` boolean before it leaves
 * the agent boundary.
 *
 * The internal serializer OMITS the key on a visible row on purpose (AQU-1422) —
 * it serves the SPA, where a 30k-cell Bible file would pay ~15 bytes a row for a
 * field that is false on all but a handful. An agent reading the API has the
 * opposite problem: an absent key is indistinguishable from "this server does
 * not know about hiding", and the whole point of the flag is that an agent can
 * SEE what is parked and skip it. So the explicit boolean is stamped here, at
 * the boundary, exactly where the authorship scrub is — not by loosening the
 * shared serializer.
 *
 * The flag lives on the SOURCE row only (hiding is per cell, not per lane), so a
 * cell's visibility is resolved from its source row and stamped onto every row
 * of that cell — a target row of a parked cell reads `hidden: true` rather than
 * making the caller join the two itself. A cell with no source row IN THIS
 * PAYLOAD (a `since=` delta read can carry a lone target row) keeps no `hidden`
 * key at all: reporting `false` there would be asserting a visibility this
 * response never read.
 */
export function stampCellVisibility(cells: readonly unknown[]): unknown[] {
  const isRow = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v)
  const hiddenByCell = new Map<string, boolean>()
  for (const row of cells) {
    if (!isRow(row) || row.side !== "source") continue
    const cellId = row.cellId
    if (typeof cellId !== "string") continue
    hiddenByCell.set(cellId, row.hidden === true)
  }
  if (hiddenByCell.size === 0) return [...cells]
  return cells.map((row) => {
    if (!isRow(row)) return row
    const cellId = row.cellId
    if (typeof cellId !== "string") return row
    const hidden = hiddenByCell.get(cellId)
    if (hidden === undefined) return row
    return { ...row, hidden }
  })
}

// ---------------------------------------------------------------------------
// GET /api/v1/external/projects/:projectId/files/:fileId/cells
// ---------------------------------------------------------------------------

async function handleExternalFileCells(
  request: Request,
  env: ExternalReadsEnv,
  projectId: string,
  fileId: string,
): Promise<Response> {
  const authed = await authenticateAndScope(request, env, projectId)
  if (!authed.ok) return authed.response
  if (env.AQUILLA_PG) {
    const limited = await checkReadRateLimit(env.AQUILLA_PG, authed.ctx.credential)
    if (limited) return limited
  }

  // ?lane= is a lane id. The internal cells route still filters by the frozen tag.
  if (!env.AQUILLA_PG) return externalError("job_failed", "AQUILLA_PG not configured", 500)
  const cellUrl = new URL(request.url)
  const lane = await resolveExternalLaneParam(
    env.AQUILLA_PG,
    env.LANE_READ_WALL,
    projectId,
    Number(authed.ctx.credential.userId),
    authed.ctx.role,
    cellUrl.searchParams.get("lane"),
    "lane",
  )
  if (!lane.ok) return externalError("validation_failed", lane.message, 400)
  cellUrl.searchParams.set("lane", lane.lane.legacyTag ?? "")

  const token = await mintInternalToken(env, authed.ctx, projectId, fileId)
  const internalUrl = new URL(request.url)
  internalUrl.pathname = `/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/cells`
  internalUrl.search = cellUrl.search
  const internalRes = await handleCellsReadRequest(
    new Request(internalUrl.toString(), { headers: { Authorization: `Bearer ${token}` } }),
    env,
  )
  if (!internalRes) return externalError("not_found", "cells route did not match", 404)
  if (internalRes.status === 304) return new Response(null, { status: 304 })
  if (!internalRes.ok) {
    return externalError("validation_failed", await internalRes.text(), internalRes.status)
  }

  const body = (await internalRes.json()) as {
    cells?: unknown[]
    nextCursor?: string | null
    resync?: boolean
    delta?: boolean
    changedCellIds?: string[]
    maxServerSeq?: number | null
  }

  // AQU-1180: the internal cells route serves the SPA, where showing "last
  // edited by Anna" is the whole point — so the scrub happens HERE, at the
  // agent boundary, rather than in the shared serializer.
  const policy = await resolveAuthorshipPolicy(env.AQUILLA_PG, authed.ctx.credential, projectId)
  const cells = stampCellVisibility(
    await scrubAuthorField(
      body.cells ?? [],
      "lastEditor",
      policy,
      env.SYNC_SECRET_KEY,
      projectId,
    ),
  )
  await recordAgentRead(env.AQUILLA_PG, {
    credentialId: authed.ctx.credential.credentialId,
    projectId,
    resource: "cells",
    resourceId: fileId,
    rowCount: cells.length,
  })

  return Response.json({
    data: cells,
    nextCursor: body.nextCursor ?? null,
    ...(body.resync ? { resync: true } : {}),
    ...(body.delta ? { delta: true, changedCellIds: body.changedCellIds ?? [] } : {}),
    maxServerSeq: body.maxServerSeq ?? null,
  })
}

// ---------------------------------------------------------------------------
// GET /api/v1/external/projects/:projectId/cells/:cellId/history
// ---------------------------------------------------------------------------

export interface EventRowRaw {
  id: string
  parent_id: string | null
  kind: string
  author: string
  payload: string
  client_ts: number
  server_ts: number
  server_seq: number
}

interface CellHistoryEvent {
  id: string
  parentId: string | null
  kind: string
  author: string
  clientTs: number
  serverTs: number
  serverSeq: number
  payload: unknown
}

export function mapHistoryRow(row: EventRowRaw): CellHistoryEvent {
  return {
    id: row.id,
    parentId: row.parent_id,
    kind: row.kind,
    author: row.author,
    clientTs: row.client_ts,
    serverTs: row.server_ts,
    serverSeq: row.server_seq,
    payload: (() => {
      try {
        return JSON.parse(row.payload)
      } catch {
        return row.payload
      }
    })(),
  }
}

const HISTORY_MAX_LIMIT = 200

async function handleExternalCellHistory(
  request: Request,
  env: ExternalReadsEnv,
  projectId: string,
  cellId: string,
): Promise<Response> {
  const authed = await authenticateAndScope(request, env, projectId)
  if (!authed.ok) return authed.response
  if (env.AQUILLA_PG) {
    const limited = await checkReadRateLimit(env.AQUILLA_PG, authed.ctx.credential)
    if (limited) return limited
  }

  const url = new URL(request.url)
  const { limit, offset } = parsePageParams(url, { defaultLimit: 50, maxLimit: HISTORY_MAX_LIMIT })

  // The external contract scopes history by (projectId, cellId) only — no
  // fileId, unlike the internal route (cell-history-read-route.ts), which
  // requires one. cell_id is unique enough within a project for this
  // purpose (both sides of a paired cell share cell_id but live in distinct
  // files; a caller wanting one side's chain specifically should use the
  // internal in-app route). Capped at HISTORY_MAX_LIMIT total rows fetched —
  // see pagination.ts's offset-pagination caveat.
  const fetchLimit = Math.min(HISTORY_MAX_LIMIT, offset + limit)
  const result = await (env.AQUILLA_PG as AquillaDb)
    .prepare(
      "SELECT id, parent_id, kind, author, payload, client_ts, server_ts, server_seq " +
        "FROM events WHERE project_id = ? AND cell_id = ? " +
        "ORDER BY server_seq DESC, id DESC " +
        "LIMIT ?",
    )
    .bind(projectId, cellId, fetchLimit)
    .all<EventRowRaw>()

  // AQU-730 read wall: a PAT acts as its owner, so a member walled to some
  // target lanes reads only those lanes' events here too — the same rule the
  // in-app history route applies.
  const { visible, lanes } = await visibleTagsForMember(
    env.AQUILLA_PG as AquillaDb,
    env.LANE_READ_WALL,
    projectId,
    Number(authed.ctx.credential.userId),
    authed.ctx.role,
  )
  const page = paginate(eventRowsForVisibleLanes(result.results, visible, lanes).map(mapHistoryRow), offset, limit)

  // AQU-1180: history is the densest identity surface on the API — one author
  // per event, ordered in time. Scrub the page the caller actually receives
  // (the fetch over-reads by `offset` rows that are then sliced away).
  const policy = await resolveAuthorshipPolicy(env.AQUILLA_PG, authed.ctx.credential, projectId)
  const data = await scrubAuthorField(page.data, "author", policy, env.SYNC_SECRET_KEY, projectId)
  await recordAgentRead(env.AQUILLA_PG, {
    credentialId: authed.ctx.credential.credentialId,
    projectId,
    resource: "history",
    resourceId: cellId,
    rowCount: data.length,
  })
  return Response.json({ ...page, data })
}

// ---------------------------------------------------------------------------
// GET /api/v1/external/projects/:projectId/settings — the read that makes
// PatchSettings' `ifMatchVersion` usable at all (AQU-1176). Without it an
// agent had to guess the version and blind-overwrite settings it had never
// seen. Same auth/scope/throttle contract as every other project read.
// ---------------------------------------------------------------------------

async function handleExternalProjectSettings(
  request: Request,
  env: ExternalReadsEnv,
  projectId: string,
): Promise<Response> {
  const authed = await authenticateAndScope(request, env, projectId)
  if (!authed.ok) return authed.response
  if (env.AQUILLA_PG) {
    const limited = await checkReadRateLimit(env.AQUILLA_PG, authed.ctx.credential)
    if (limited) return limited
  }

  const current = await loadProjectSettings(env.AQUILLA_PG as AquillaDb, projectId)
  // `updatedBy` (the last writer's user id) is deliberately NOT echoed: this
  // is an agent-facing surface and the id identifies a human translator. The
  // blob + version are all `ifMatchVersion` needs. A project with no settings
  // row yet reads as `{}` at version 0 — patch against 0 to create it.
  // AQU-1421: the blob's lane registry is cut to this caller's grants when the
  // read wall is on. The version stays the live one so PatchSettings still matches.
  const settings = await filterSettingsBlobForMember(
    env.AQUILLA_PG as AquillaDb,
    env.LANE_READ_WALL,
    projectId,
    Number(authed.ctx.credential.userId),
    authed.ctx.role,
    current.settings,
  )
  // AQU-2192: `settings` holds only overrides (a default-on built-in check is
  // never stored), so the checks actually in force ride beside it. PatchSettings
  // still patches `settings`, never these.
  const checks = await loadEffectiveChecks(
    env.AQUILLA_PG as AquillaDb,
    env.LANE_READ_WALL,
    projectId,
    Number(authed.ctx.credential.userId),
    authed.ctx.role,
    current.settings,
  )
  // AQU-2342: the RESOLVED project instructions — what every drafting prompt
  // actually carries — beside the raw blob, which holds the stored key only
  // once someone wrote it. PatchSettings still patches `settings`.
  const instructions = await loadTranslationInstructions(
    env.AQUILLA_PG as AquillaDb,
    projectId,
    current.settings,
  )
  return Response.json({
    projectId: current.projectId,
    settings,
    builtinChecks: checks.builtinChecks,
    builtinChecksByLane: checks.builtinChecksByLane,
    version: current.version,
    updatedAt: current.updatedAt,
    translationInstructions: instructions.text,
    translationInstructionsStored: instructions.stored,
  })
}

// ---------------------------------------------------------------------------
// GET /api/v1/external/projects/:projectId/cells/:cellId/prompt-preview
// — AQU-1230. The assembled copilot prompt for one cell, plus the labeled
// parts it was built from. Assembly lives in prompt-preview.ts; the perimeter
// (credential, scope, live role, rate limit) stays here with every other read.
// ---------------------------------------------------------------------------

async function handleExternalPromptPreview(
  request: Request,
  env: ExternalReadsEnv,
  projectId: string,
  cellId: string,
): Promise<Response> {
  const authed = await authenticateAndScope(request, env, projectId)
  if (!authed.ok) return authed.response
  if (env.AQUILLA_PG) {
    const limited = await checkReadRateLimit(env.AQUILLA_PG, authed.ctx.credential)
    if (limited) return limited
  }
  if (!env.AQUILLA_PG) return externalError("job_failed", "AQUILLA_PG not configured", 500)
  const previewUrl = new URL(request.url)
  const targetLane = await resolveExternalLaneParam(
    env.AQUILLA_PG,
    env.LANE_READ_WALL,
    projectId,
    Number(authed.ctx.credential.userId),
    authed.ctx.role,
    previewUrl.searchParams.get("targetLang"),
    "targetLang",
  )
  if (!targetLane.ok) return externalError("validation_failed", targetLane.message, 400)
  previewUrl.searchParams.set("targetLang", targetLane.lane.legacyTag ?? "")
  const preview = await handlePromptPreview(
    new Request(previewUrl.toString(), request),
    { AQUILLA_PG: env.AQUILLA_PG },
    projectId,
    cellId,
  )
  if (!preview.ok) return preview
  const body = (await preview.json()) as Record<string, unknown>
  return Response.json({ ...body, laneId: targetLane.lane.id })
}

// ---------------------------------------------------------------------------
// GET /api/v1/external/projects/:projectId/members — the governance roster
// (AQU-2403): who is on the project, at what effective role, by which grant
// path, and whether they hold a direct `project_members` row.
//
// MAINTAINER-floored, like the InviteMember / SetRole / RemoveMember commands
// it feeds. Before this read, an agent could only discover the roster by
// staging a membership command and reading the `conflict` code back.
// ---------------------------------------------------------------------------

async function handleExternalProjectMembers(
  request: Request,
  env: ExternalReadsEnv,
  projectId: string,
): Promise<Response> {
  const authed = await authenticateAndScope(request, env, projectId)
  if (!authed.ok) return authed.response
  if (env.AQUILLA_PG) {
    const limited = await checkReadRateLimit(env.AQUILLA_PG, authed.ctx.credential)
    if (limited) return limited
  }
  if (authed.ctx.role < MEMBERS_READ_FLOOR) {
    // Same envelope and the same `requiredRole` detail as
    // commands-membership.ts's callerLevelOrDenial, so a caller that already
    // handles the write half's refusal needs no new branch for the read.
    return errorResponse(
      "permission_denied",
      "project role >= maintainer required to read the membership roster",
      { requiredRole: MEMBERS_READ_FLOOR },
    )
  }

  const roster = await listProjectMembers(env.AQUILLA_PG as AquillaDb, projectId)
  // authenticateAndScope already 404s an unknown id; null here means the
  // project was deleted between the two reads.
  if (!roster) return externalError("not_found", "project not found", 404)
  // `total` and `truncated` are always present, so a capped roster says so
  // rather than reading as the whole list. nextCursor is null by design: this
  // read does not page (see MEMBERS_MAX_ROWS).
  return Response.json({
    data: roster.members,
    total: roster.total,
    truncated: roster.truncated,
    pendingInvites: await listPendingInvites(env.AQUILLA_PG as AquillaDb, projectId),
    nextCursor: null,
  })
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export async function handleExternalReadRequest(
  request: Request,
  env: ExternalReadsEnv,
): Promise<Response | null> {
  if (request.method !== "GET") return null
  const url = new URL(request.url)

  if (ME_RE.test(url.pathname)) return handleExternalMe(request, env)
  if (PROJECTS_RE.test(url.pathname)) return handleExternalProjects(request, env)
  if (CROSS_SEARCH_RE.test(url.pathname)) return handleExternalCrossProjectSearch(request, env)

  // /orgs and /orgs/:orgId/projects (AQU-1236).
  const orgResponse = await handleExternalOrgReadRequest(request, env)
  if (orgResponse) return orgResponse

  let match = url.pathname.match(SEARCH_RE)
  if (match) return handleExternalSearch(request, env, decodeURIComponent(match[1]))

  // AQU-1232: lives in its own module (this file is already at its size
  // budget) but is mounted here so the MCP tier's runRead delegation — which
  // only knows handleExternalReadRequest — reaches it like any other read.
  const similar = await handleExternalSimilarRequest(request, env)
  if (similar) return similar

  // Trigger feeds (Zapier plan, workstream B) — own modules, same reason.
  // /changesets/pending must be answered here: changesets-route.ts runs later
  // in index.ts and would read "pending" as a changeset id.
  const activity = await handleExternalActivityRequest(request, env)
  if (activity) return activity
  const connectorHistory = await handleExternalConnectorHistoryRequest(request, env)
  if (connectorHistory) return connectorHistory
  const pending = await handleExternalPendingChangesetsRequest(request, env)
  if (pending) return pending

  // Must be checked before FILES_RE — FILES_RE is anchored with $ so it
  // won't accidentally match /files/:fileId/cells, but ordering here makes
  // the intent explicit (mirrors search-route.ts's /search vs /search/passages).
  match = url.pathname.match(FILE_CELLS_RE)
  if (match) {
    return handleExternalFileCells(request, env, decodeURIComponent(match[1]), decodeURIComponent(match[2]))
  }

  match = url.pathname.match(FILES_RE)
  if (match) return handleExternalFiles(request, env, decodeURIComponent(match[1]))

  // Must be checked before CELL_HISTORY_RE only for readability — both are
  // anchored, so they cannot collide.
  match = url.pathname.match(PROMPT_PREVIEW_RE)
  if (match) {
    return handleExternalPromptPreview(
      request,
      env,
      decodeURIComponent(match[1]),
      decodeURIComponent(match[2]),
    )
  }

  match = url.pathname.match(CELL_HISTORY_RE)
  if (match) {
    return handleExternalCellHistory(request, env, decodeURIComponent(match[1]), decodeURIComponent(match[2]))
  }

  match = url.pathname.match(MEMBERS_RE)
  if (match) return handleExternalProjectMembers(request, env, decodeURIComponent(match[1]))

  match = url.pathname.match(SETTINGS_RE)
  if (match) return handleExternalProjectSettings(request, env, decodeURIComponent(match[1]))

  // Last of the /projects/* family: its regex is the least specific, so every
  // deeper project route above must get first refusal.
  match = url.pathname.match(PROJECT_DETAIL_RE)
  if (match) return handleExternalProjectDetail(request, env, decodeURIComponent(match[1]))

  return null
}
