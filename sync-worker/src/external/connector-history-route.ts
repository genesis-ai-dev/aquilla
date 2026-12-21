// What connectors and API tokens have written to a project (AQU-2968).
//
//   GET /api/v1/external/projects/:projectId/connector-history?limit=&cursor=
//
// Cell history answers "how did this line get here". Glossary terms and
// knowledge documents have no cell, so nothing on the read side said a connector
// had added them. This lists committed changesets, newest first, whatever they
// touched and whoever's credential staged them. Plans the in-app agent staged
// (the session credential) are not connector writes and are left out.
//
// Each row says what kind of change landed and how much of it. The changed text
// is left out: a plan can hold another language's translations, and this list is
// open to everyone who can read the project.

import { parsePageParams, encodeCursor } from "./pagination"
import { slimSummary, toIso } from "./pending-changesets-route"
import { recordAgentRead, resolveAuthorshipPolicy, scrubAuthorField } from "./pii"
import { authenticateAndScope, checkReadRateLimit, type ExternalReadsEnv } from "./read-auth"
import type { KnowledgeDocReceipt } from "./types"

const CONNECTOR_HISTORY_RE = /^\/api\/v1\/external\/projects\/([^/]+)\/connector-history$/

/** SESSION_CREDENTIAL_ID in session-routes.ts, whose imports this read does not need. */
const SESSION_CREDENTIAL = "session"

interface HistoryRow {
  id: string
  committed_at: unknown
  command_kinds: string[] | string
  summary: unknown
  document: KnowledgeDocReceipt["document"] | string | null
  username: string | null
}

const fromJson = <T>(value: T | string): T => (typeof value === "string" ? (JSON.parse(value) as T) : value)

export async function handleExternalConnectorHistoryRequest(
  request: Request,
  env: ExternalReadsEnv,
): Promise<Response | null> {
  if (request.method !== "GET") return null
  const url = new URL(request.url)
  const match = url.pathname.match(CONNECTOR_HISTORY_RE)
  if (!match) return null
  const projectId = decodeURIComponent(match[1]!)

  const authed = await authenticateAndScope(request, env, projectId)
  if (!authed.ok) return authed.response
  const db = env.AQUILLA_PG as AquillaDb
  const limited = await checkReadRateLimit(db, authed.ctx.credential)
  if (limited) return limited

  const { limit, offset } = parsePageParams(url, { defaultLimit: 25, maxLimit: 100 })
  const { results } = await db
    .prepare(
      `SELECT c.id, c.committed_at, c.summary, u.username,
              (SELECT jsonb_agg(DISTINCT cmd->>'kind') FROM jsonb_array_elements(c.commands) cmd) AS command_kinds,
              c.receipt->'document' AS document
         FROM changesets c
         LEFT JOIN users u ON u.id::text = c.created_by_user_id
        WHERE c.project_id = ? AND c.status = 'committed' AND c.credential_id <> ?
        ORDER BY c.committed_at DESC, c.id DESC
        LIMIT ? OFFSET ?`,
    )
    .bind(projectId, SESSION_CREDENTIAL, limit + 1, offset)
    .all<HistoryRow>()

  const items = results.slice(0, limit).map((row) => ({
    changesetId: row.id,
    committedAt: toIso(row.committed_at),
    via: "connector",
    commands: fromJson(row.command_kinds),
    summary: slimSummary(row.summary),
    ...(row.document ? { document: fromJson(row.document) } : {}),
    author: row.username,
  }))
  const policy = await resolveAuthorshipPolicy(db, authed.ctx.credential, projectId)
  const data = await scrubAuthorField(items, "author", policy, env.SYNC_SECRET_KEY, projectId)
  await recordAgentRead(db, {
    credentialId: authed.ctx.credential.credentialId,
    projectId,
    resource: "history",
    resourceId: null,
    rowCount: data.length,
  })
  return Response.json({ data, nextCursor: results.length > limit ? encodeCursor(offset + limit) : null })
}
