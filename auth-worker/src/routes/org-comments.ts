// Organization membership opens the page. Project roles scope every page of data.
import { loadVirtualSourceFile } from "../../../db/shared/virtual-source-store"
import { Hono } from "hono"
import { z } from "zod"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { getEffectiveOrgRole } from "../services/org-permissions"
import { resolveProjectRoles } from "../services/project-permissions"
import { ROLE } from "../types"
import type { CommentRecord } from "../../../src/lib/sync/comments-read-types"

const route = new Hono<AuthHonoEnv>()
const cursorSchema = z.tuple([z.number().int().nonnegative(), z.string().min(1), z.string().min(1)])
const pageSize = 200
type Row = CommentRecord & { projectName: string; fileName: string | null; virtualSource: boolean | null }

route.get("/:orgId/comments", authMiddleware, async (c) => {
  const orgId = Number(c.req.param("orgId"))
  if (!Number.isSafeInteger(orgId) || orgId < 1) return c.json({ error: "invalid org" }, 400)
  const viewer = c.get("user")
  if (((await getEffectiveOrgRole(c.env, orgId, viewer)) ?? 0) < ROLE.MAINTAINER) {
    return c.json({ error: "maintainer required" }, 403)
  }
  let cursor: z.infer<typeof cursorSchema> | undefined
  const raw = c.req.query("cursor")
  if (raw !== undefined) {
    try {
      cursor = cursorSchema.parse(JSON.parse(raw))
    } catch {
      return c.json({ error: "invalid cursor" }, 400)
    }
  }
  const db = c.env.AQUILLA_PG
  const { results: projects } = await db.prepare(
    // Empty projects contribute neither rows nor labels. Probe the comments project
    // index before resolving roles. Frozen projects still need a visibility check
    // because the response names the ones the viewer could otherwise read.
    `SELECT p.id, p.name, p.is_active FROM projects p
      WHERE p.org_id = ? AND p.archived_at IS NULL
        AND (NOT p.is_active OR EXISTS (SELECT 1 FROM comments cm WHERE cm.project_id = p.id))`,
  ).bind(orgId).all<{ id: string; name: string; is_active: boolean }>()
  const roles = await resolveProjectRoles(c.env, viewer, projects.map(p => p.id))
  const readable = projects.filter(p => (roles.get(p.id)?.level ?? 0) >= ROLE.VIEWER)
  // Frozen projects refused the old sync-token mint. Preserve that visible partial-result warning.
  const failedProjects = readable.filter(p => !p.is_active).map(p => p.name)
  const ids = readable.filter(p => p.is_active).map(p => p.id)
  c.header("Cache-Control", "private, no-store")
  if (!ids.length) return c.json({ comments: [], projects: [], failedProjects, nextCursor: null })
  const { results } = await db.prepare(
    `SELECT cm.comment_id AS "commentId", cm.project_id AS "projectId", cm.scope_kind AS "scopeKind",
            cm.file_id AS "fileId", cm.cell_id AS "cellId", cm.parent_comment_id AS "parentCommentId",
            cm.body, cm.resolved <> 0 AS resolved, cm.author_id AS "authorId", cm.author_label AS "authorLabel",
            cm.created_at AS "createdAt", cm.updated_at AS "updatedAt", cm.deleted_at AS "deletedAt",
            cm.created_for_translated AS "createdForTranslated", cell.canonical_ref AS "cellRef",
            p.name AS "projectName", f.name AS "fileName", f.source_virtual AS "virtualSource"
       FROM comments cm JOIN projects p ON p.id = cm.project_id
       LEFT JOIN files f ON f.id = cm.file_id AND f.project_id = p.id AND f.deleted_at IS NULL
       LEFT JOIN LATERAL (SELECT canonical_ref FROM cells
                           WHERE project_id = p.id AND file_id = cm.file_id
                             AND cell_id = cm.cell_id AND side = 'source'
                           ORDER BY lane_id LIMIT 1) cell ON TRUE
      WHERE p.org_id = ? AND p.is_active AND p.archived_at IS NULL
        AND p.id IN (${ids.map(() => "?").join(",")})
        ${cursor ? "AND (cm.created_at, cm.project_id, cm.comment_id) > (?, ?, ?)" : ""}
      ORDER BY cm.created_at, cm.project_id, cm.comment_id LIMIT ?`,
  ).bind(orgId, ...ids, ...(cursor ?? []), pageSize + 1).all<Row>()
  const page = results.slice(0, pageSize)
  // Only authorized rows in this page can name a manifest to read. Group by
  // files.id (the primary key) so several comments share the same load.
  if (c.env.SNAPSHOTS) {
    const byFile = new Map<string, Row[]>()
    for (const row of page) {
      if (!row.virtualSource || row.cellRef != null || !row.cellId || !row.fileId) continue
      const rows = byFile.get(row.fileId)
      if (rows) rows.push(row)
      else byFile.set(row.fileId, [row])
    }
    for (const [fileId, rows] of byFile) {
      const file = await loadVirtualSourceFile(db, c.env.SNAPSHOTS, rows[0].projectId, fileId)
      for (const row of rows) row.cellRef = file?.byCellId.get(row.cellId!)?.canonical_ref ?? null
    }
  }
  const labels = new Map<string, { id: string; name: string; files: Map<string, string> }>()
  const comments = page.map(({ projectName, fileName, virtualSource: _virtualSource, ...row }) => {
    const project = labels.get(row.projectId) ?? { id: row.projectId, name: projectName, files: new Map<string, string>() }
    if (row.fileId && fileName) project.files.set(row.fileId, fileName)
    labels.set(project.id, project)
    return { ...row, createdAt: Number(row.createdAt), updatedAt: Number(row.updatedAt),
      deletedAt: row.deletedAt == null ? null : Number(row.deletedAt) }
  })
  const last = comments.at(-1)
  return c.json({
    comments, failedProjects,
    projects: [...labels.values()].map(p => ({ id: p.id, name: p.name, files: [...p.files].map(([id, name]) => ({ id, name })) })),
    nextCursor: results.length > pageSize && last ? JSON.stringify([last.createdAt, last.projectId, last.commentId]) : null,
  })
})

export default route
