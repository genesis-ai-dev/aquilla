// Shared "which projects can this credential see" query for the Agent API.
//
// Used by both the MCP `list_projects` tool (mcp-handlers.ts) and the REST
// `GET /api/v1/external/projects` route (read-routes.ts) so the two adapters
// can never drift. Visibility = created-by OR project membership OR org
// membership at Maintainer+ (AQU-435 floor — mirrors resolveProjectRole /
// resolveProjectRoleShared so a sub-maintainer org member can't enumerate
// projects they have no in-app grant to), further narrowed to the
// credential's org/project scope. Archived projects are excluded. One page of
// `limit` rows (default 100, max 500) starting at `offset`, plus the TOTAL the
// credential can see — a user with 200 projects must be told there are 200,
// not handed the first 100 as if that were all of them.
//
// AQU-2504: a credential carrying live SUPPORT ACCESS (a platform admin inside
// their time-boxed window — see db/shared/api-credentials.ts) drops the
// created-by / membership / org-Maintainer predicate and sees every project,
// reported as role_source 'platform'. That is the one widening here, and it
// widens WHO counts as a member, never the credential's own org/project scope
// or `opts.orgId`, both of which still narrow the result. The enumeration is
// written to `admin_audit_log`, once per call. Archived projects stay excluded.
//
// AQU-1236: `opts.orgId` narrows the result to ONE org on top of the credential
// scope — it is a filter, never a widening. Callers that accept an org id from
// the client must first assert it is inside the credential's scope (see
// assertOrgInCredentialScope in org-read-routes.ts); passing an out-of-scope id
// here would simply intersect to an empty list rather than leak, but failing
// loudly at the perimeter is the contract.

import type { ApiCredentialContext } from '../../../db/shared/api-credentials'
import { auditSupportAccessRead } from '../../../db/shared/support-access-audit'
import { ROLE } from '../events/role-policy'

export interface ExternalProjectListItem {
  id: string
  name: string
  org_id: string | null
  /** How access is granted: creator | member | org | platform (AQU-2504). */
  role_source: string
}

export interface ListProjectsOptions {
  /** Restrict to this org id, on top of the credential's own scope. */
  orgId?: string
  /** 'created' = newest first, for "new project" pollers. Default: by name. */
  sort?: 'name' | 'created'
  /** AQU-2504: the tool or route asking, for the support-access audit row. */
  tool?: string
  /** Page size. Default 100, clamped to [1, PROJECT_LIST_MAX_LIMIT]. */
  limit?: number
  /** Rows to skip (from an offset cursor). Default 0. */
  offset?: number
}

export const PROJECT_LIST_DEFAULT_LIMIT = 100
export const PROJECT_LIST_MAX_LIMIT = 500

export interface ProjectListPage {
  projects: ExternalProjectListItem[]
  /** Every project this credential can see under these filters, not just this page. */
  total: number
}

interface ProjectListRow {
  id: string
  name: string
  org_id: number | string | bigint | null
  role_source: string
  total_count: number | string | bigint
}

export async function listProjectsForCredential(
  db: AquillaDb,
  cred: ApiCredentialContext,
  opts: ListProjectsOptions = {},
): Promise<ProjectListPage> {
  const uid = String(cred.userId)
  const support = cred.supportAccess === true
  // The support branch binds nothing of its own — there is no membership to
  // match — so the scope clauses below append to either shape unchanged.
  const binds: unknown[] = support ? [] : [uid, uid, uid]
  let sql = support
    ? `SELECT p.id, p.name, p.org_id, 'platform' AS role_source, COUNT(*) OVER () AS total_count
     FROM projects p
     WHERE p.archived_at IS NULL`
    : `SELECT p.id, p.name, p.org_id,
       COUNT(*) OVER () AS total_count,
       CASE
         WHEN EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id::text = ?) THEN 'member'
         ELSE 'org'
       END AS role_source
     FROM projects p
     WHERE p.archived_at IS NULL
       AND (
         EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id::text = ?)
         OR (p.org_id IS NOT NULL AND EXISTS (
           SELECT 1 FROM org_members om
           WHERE om.org_id = p.org_id AND om.user_id::text = ? AND om.role_level >= ${ROLE.MAINTAINER}
         ))
       )`
  if (cred.orgIds !== undefined) {
    if (cred.orgIds.length === 0) return { projects: [], total: 0 }
    sql += ` AND p.org_id::text IN (${cred.orgIds.map(() => '?').join(', ')})`
    binds.push(...cred.orgIds)
  }
  if (cred.projectId !== null) {
    sql += ` AND p.id = ?`
    binds.push(cred.projectId)
  }
  if (cred.orgId !== null) {
    sql += ` AND p.org_id::text = ?`
    binds.push(cred.orgId)
  }
  if (opts.orgId !== undefined) {
    sql += ` AND p.org_id::text = ?`
    binds.push(opts.orgId)
  }
  const limit = Math.min(PROJECT_LIST_MAX_LIMIT, Math.max(1, Math.floor(opts.limit ?? PROJECT_LIST_DEFAULT_LIMIT)))
  const offset = Math.max(0, Math.floor(opts.offset ?? 0))
  // p.id breaks name ties so offset pages never repeat or skip a project.
  sql += opts.sort === 'created'
    ? ` ORDER BY p.created_at DESC NULLS LAST, p.id DESC`
    : ` ORDER BY p.name, p.id`
  const pageSql = `${sql} LIMIT ${limit} OFFSET ${offset}`

  const result = await db.prepare(pageSql).bind(...binds).all<ProjectListRow>()
  // The window count rides on every row; a page past the end has no rows to
  // carry it, so count once more rather than report a total of 0.
  let total = result.results.length > 0 ? Number(result.results[0].total_count) : 0
  if (result.results.length === 0 && offset > 0) {
    const counted = await db
      .prepare(`SELECT COUNT(*) AS n FROM (${sql}) visible`)
      .bind(...binds)
      .first<{ n: number | string | bigint }>()
    total = Number(counted?.n ?? 0)
  }
  const projects = result.results.map((r) => ({
    id: r.id,
    name: r.name,
    org_id: r.org_id == null ? null : String(r.org_id),
    role_source: r.role_source,
  }))
  if (support) {
    await auditSupportAccessRead(db, uid, {
      action: 'connector.projects.list',
      credentialId: cred.credentialId,
      tool: opts.tool ?? 'list_projects',
      orgId: opts.orgId ?? null,
      projectIds: projects.map((p) => p.id),
    })
  }
  return { projects, total }
}
