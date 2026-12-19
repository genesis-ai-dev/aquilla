/**
 * Organization-level Files ("One tree") HTTP surface mounted at `/api/v2/orgs`.
 *
 * Folders and files live in `org_file_nodes`, direct project assignments in
 * `org_file_project_uses` (inherited downward through folders), and uploaded
 * file bytes in R2 (`SNAPSHOTS`) under `org-files/<orgId>/<nodeId>/<name>`.
 */
import { Hono, type Context } from "hono"
import { z } from "zod"
import {
  declaresOversizeBody,
  readBytesWithLimit,
} from "../../../shared/http-body-limit"
import {
  deriveProjectChipCode,
  hasAdminsOnlyAncestorOrSelf,
  projectChipColorIndex,
  refuseMove,
  sanitizeOrgFileName,
  subtreeIds,
  type OrgFileKind,
  type OrgFileNodeDto,
  type OrgFileProjectDto,
  type OrgFileSourceProvider,
  type OrgFileSourceStatus,
  type OrgFilesPayload,
} from "../../../shared/org-files"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { orgLevelWithoutUnelevatedAdmin, roleWithoutUnelevatedAdmin } from "../services/elevation-gate"
import { getEffectiveOrgRole } from "../services/org-permissions"
import { resolveProjectRoles } from "../services/project-permissions"
import { ROLE } from "../types"

const MAX_ORG_FILE_BYTES = 50 * 1024 * 1024

interface RawNodeRow {
  id: string
  parent_id: string | null
  kind: OrgFileKind
  name: string
  source_provider: OrgFileSourceProvider | null
  source_status: OrgFileSourceStatus
  save_back: boolean
  admins_only: boolean
  byte_size: number | string | null
  updated_at: Date | string
}

interface RawUseRow {
  node_id: string
  project_id: string
}

interface RawProjectRow {
  id: string
  name: string
}

interface RawLaneLangRow {
  project_id: string
  lang_code: string | null
  language: string | null
}

const createFolderSchema = z.object({
  name: z.string().trim().min(1).max(200),
  parentId: z.string().min(1).nullable().optional(),
})

const moveSchema = z.object({
  parentId: z.string().min(1).nullable(),
})

const toggleProjectSchema = z.object({
  enabled: z.boolean(),
})

const updateSettingsSchema = z.object({
  saveBack: z.boolean().optional(),
  adminsOnly: z.boolean().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  reconnect: z.boolean().optional(),
})

function parseOrgId(raw: string | undefined): number | null {
  if (!raw) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}

function mapNodes(
  rawNodes: readonly RawNodeRow[],
  rawUses: readonly RawUseRow[],
): OrgFileNodeDto[] {
  const usesByNode = new Map<string, string[]>()
  for (const use of rawUses) {
    const list = usesByNode.get(use.node_id)
    if (list) list.push(use.project_id)
    else usesByNode.set(use.node_id, [use.project_id])
  }
  return rawNodes.map((row) => ({
    id: row.id,
    parentId: row.parent_id,
    kind: row.kind,
    name: row.name,
    sourceProvider: row.source_provider,
    sourceStatus: row.source_status,
    saveBack: Boolean(row.save_back),
    adminsOnly: Boolean(row.admins_only),
    byteSize: row.byte_size == null ? null : Number(row.byte_size),
    updatedAt: toIsoString(row.updated_at),
    uses: usesByNode.get(row.id) ?? [],
  }))
}

async function loadOrgNodes(
  c: Context<AuthHonoEnv>,
  orgId: number,
): Promise<OrgFileNodeDto[]> {
  const db = c.env.AQUILLA_PG
  const { results: rawNodes } = await db
    .prepare(
      `SELECT id, parent_id, kind, name, source_provider, source_status,
              save_back, admins_only, byte_size, updated_at
         FROM org_file_nodes
        WHERE org_id = ? AND deleted_at IS NULL
        ORDER BY updated_at DESC, LOWER(name), id`,
    )
    .bind(orgId)
    .all<RawNodeRow>()

  const { results: rawUses } = await db
    .prepare(
      `SELECT node_id, project_id
         FROM org_file_project_uses
        WHERE org_id = ?
        ORDER BY added_at ASC, project_id ASC`,
    )
    .bind(orgId)
    .all<RawUseRow>()

  return mapNodes(rawNodes ?? [], rawUses ?? [])
}

async function loadOrgProjects(
  c: Context<AuthHonoEnv>,
  orgId: number,
): Promise<OrgFileProjectDto[]> {
  const db = c.env.AQUILLA_PG
  const { results: projects } = await db
    .prepare(
      `SELECT id, name
         FROM projects
        WHERE org_id = ? AND archived_at IS NULL
        ORDER BY LOWER(name), id`,
    )
    .bind(orgId)
    .all<RawProjectRow>()

  const projectRows = projects ?? []
  if (projectRows.length === 0) return []

  const langByProject = new Map<string, string | null>()
  try {
    const { results: lanes } = await db
      .prepare(
        `SELECT DISTINCT ON (l.project_id) l.project_id, l.lang_code, l.language
           FROM lanes l
           JOIN projects p ON p.id = l.project_id
          WHERE p.org_id = ? AND p.archived_at IS NULL
            AND l.role = 'target' AND l.archived_at IS NULL
          ORDER BY l.project_id, l.position ASC, l.id ASC`,
      )
      .bind(orgId)
      .all<RawLaneLangRow>()
    for (const row of lanes ?? []) {
      langByProject.set(row.project_id, row.lang_code ?? row.language ?? null)
    }
  } catch {
    // Fallback to project names if lanes table is absent in a minimal test schema.
  }

  return projectRows.map((p) => ({
    id: p.id,
    name: p.name,
    code: deriveProjectChipCode(p.name, langByProject.get(p.id) ?? null),
    colorIndex: projectChipColorIndex(p.id),
  }))
}

interface ViewerAccess {
  canManage: boolean
  projects: OrgFileProjectDto[]
  manageableProjectIds: Set<string>
}

async function resolveViewerAccess(
  c: Context<AuthHonoEnv>,
  orgId: number,
): Promise<ViewerAccess | null> {
  const viewer = c.get("user")
  const effectiveOrg = await getEffectiveOrgRole(c.env, orgId, viewer)
  const genuineOrg = await orgLevelWithoutUnelevatedAdmin(c, orgId, viewer, effectiveOrg)
  const canManage = (genuineOrg ?? 0) >= ROLE.MAINTAINER

  const projects = await loadOrgProjects(c, orgId)
  if (canManage) {
    return {
      canManage: true,
      projects,
      manageableProjectIds: new Set(projects.map((p) => p.id)),
    }
  }

  if (projects.length === 0) return null
  const roles = await resolveProjectRoles(
    c.env,
    viewer,
    projects.map((p) => p.id),
  )
  const leadIds = new Set<string>()
  for (const project of projects) {
    const resolved = roles.get(project.id)
    if (!resolved) continue
    const effective = await roleWithoutUnelevatedAdmin(c, viewer, project.id, resolved)
    if ((effective?.level ?? 0) >= ROLE.PROJECT_LEAD) {
      leadIds.add(project.id)
    }
  }
  if (leadIds.size === 0) return null

  return {
    canManage: false,
    projects: projects.filter((p) => leadIds.has(p.id)),
    manageableProjectIds: leadIds,
  }
}

const route = new Hono<AuthHonoEnv>()

route.get("/:orgId/files", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access) return c.json({ error: "permission_denied" }, 403)

  const allNodes = await loadOrgNodes(c, orgId)
  const nodes = access.canManage
    ? allNodes
    : allNodes
        .filter((node) => !hasAdminsOnlyAncestorOrSelf(allNodes, node.id))
        .map((node) => ({
          ...node,
          uses: node.uses.filter((pid) => access.manageableProjectIds.has(pid)),
        }))

  c.header("Cache-Control", "private, no-store")
  const payload: OrgFilesPayload = {
    nodes,
    projects: access.projects,
    canManage: access.canManage,
  }
  return c.json(payload)
})

route.post("/:orgId/files/folders", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access?.canManage) return c.json({ error: "permission_denied" }, 403)

  const parsed = createFolderSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "validation_failed" }, 400)

  const safeName = sanitizeOrgFileName(parsed.data.name)
  if (!safeName) return c.json({ error: "validation_failed" }, 400)

  const parentId = parsed.data.parentId ?? null
  if (parentId != null) {
    const nodes = await loadOrgNodes(c, orgId)
    const parent = nodes.find((n) => n.id === parentId)
    if (!parent || parent.kind !== "folder") {
      return c.json({ error: "parent_not_found" }, 404)
    }
    const refusal = refuseMove(nodes, "__new_folder__", parentId)
    if (refusal) {
      return c.json(
        { error: refusal.reason, provider: "provider" in refusal ? refusal.provider : null },
        409,
      )
    }
  }

  const viewer = c.get("user")
  const id = crypto.randomUUID()
  const inserted = await c.env.AQUILLA_PG
    .prepare(
      `INSERT INTO org_file_nodes (id, org_id, parent_id, kind, name, created_by)
       VALUES (?, ?, ?, 'folder', ?, ?)
       RETURNING id, parent_id, kind, name, source_provider, source_status,
                 save_back, admins_only, byte_size, updated_at`,
    )
    .bind(id, orgId, parentId, safeName, viewer.id)
    .first<RawNodeRow>()

  if (!inserted) return c.json({ error: "create_failed" }, 500)
  const [node] = mapNodes([inserted], [])
  return c.json({ node }, 201)
})

route.post("/:orgId/files/upload", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access?.canManage) return c.json({ error: "permission_denied" }, 403)

  if (declaresOversizeBody(c.req.raw.headers, MAX_ORG_FILE_BYTES)) {
    return c.json({ error: "file_too_large" }, 413)
  }

  let form: FormData
  try {
    form = await c.req.formData()
  } catch {
    return c.json({ error: "invalid_multipart" }, 400)
  }

  const fileEntry = form.get("file")
  if (!(fileEntry instanceof File)) {
    return c.json({ error: "file_required" }, 400)
  }
  if (fileEntry.size === 0) {
    return c.json({ error: "empty_file" }, 400)
  }
  if (fileEntry.size > MAX_ORG_FILE_BYTES) {
    return c.json({ error: "file_too_large" }, 413)
  }

  const rawParent = form.get("parentId")
  const parentId =
    typeof rawParent === "string" && rawParent.trim().length > 0 ? rawParent.trim() : null

  if (parentId != null) {
    const nodes = await loadOrgNodes(c, orgId)
    const parent = nodes.find((n) => n.id === parentId)
    if (!parent || parent.kind !== "folder") {
      return c.json({ error: "parent_not_found" }, 404)
    }
    const refusal = refuseMove(nodes, "__new_upload__", parentId)
    if (refusal) {
      return c.json(
        { error: refusal.reason, provider: "provider" in refusal ? refusal.provider : null },
        409,
      )
    }
  }

  const bytesResult = await readBytesWithLimit(
    new Headers({ "content-length": String(fileEntry.size) }),
    fileEntry.stream() as unknown as ReadableStream<Uint8Array>,
    MAX_ORG_FILE_BYTES,
  )
  if (!bytesResult.ok) {
    return c.json({ error: "file_too_large" }, 413)
  }

  const bytes = bytesResult.bytes
  const safeName = sanitizeOrgFileName(fileEntry.name) || "upload"
  const sha256 = await sha256Hex(bytes)
  const viewer = c.get("user")
  const id = crypto.randomUUID()
  const r2Key = `org-files/${orgId}/${id}/${safeName}`

  if (c.env.SNAPSHOTS) {
    await c.env.SNAPSHOTS.put(r2Key, bytes, {
      httpMetadata: {
        contentType: fileEntry.type || "application/octet-stream",
      },
    })
  }

  const inserted = await c.env.AQUILLA_PG
    .prepare(
      `INSERT INTO org_file_nodes
         (id, org_id, parent_id, kind, name, r2_key, byte_size, content_sha256, mime_type, created_by)
       VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?, ?)
       RETURNING id, parent_id, kind, name, source_provider, source_status,
                 save_back, admins_only, byte_size, updated_at`,
    )
    .bind(
      id,
      orgId,
      parentId,
      safeName,
      r2Key,
      bytes.byteLength,
      sha256,
      fileEntry.type || "application/octet-stream",
      viewer.id,
    )
    .first<RawNodeRow>()

  if (!inserted) return c.json({ error: "upload_failed" }, 500)
  const [node] = mapNodes([inserted], [])
  return c.json({ node }, 201)
})

route.patch("/:orgId/files/:nodeId/move", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access?.canManage) return c.json({ error: "permission_denied" }, 403)

  const parsed = moveSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "validation_failed" }, 400)

  const nodeId = c.req.param("nodeId") ?? ""
  const targetParentId = parsed.data.parentId
  const nodes = await loadOrgNodes(c, orgId)
  const current = nodes.find((n) => n.id === nodeId)
  if (!current) return c.json({ error: "not_found" }, 404)

  if (targetParentId != null) {
    const target = nodes.find((n) => n.id === targetParentId)
    if (!target) return c.json({ error: "target_not_found" }, 404)
    if (target.kind !== "folder") return c.json({ error: "target_not_folder" }, 400)
  }

  const refusal = refuseMove(nodes, nodeId, targetParentId)
  if (refusal) {
    return c.json(
      { error: refusal.reason, provider: "provider" in refusal ? refusal.provider : null },
      409,
    )
  }

  const updated = await c.env.AQUILLA_PG
    .prepare(
      `UPDATE org_file_nodes
          SET parent_id = ?, updated_at = now()
        WHERE id = ? AND org_id = ? AND deleted_at IS NULL
        RETURNING id, parent_id, kind, name, source_provider, source_status,
                  save_back, admins_only, byte_size, updated_at`,
    )
    .bind(targetParentId, nodeId, orgId)
    .first<RawNodeRow>()

  if (!updated) return c.json({ error: "not_found" }, 404)
  return c.json({
    node: { ...mapNodes([updated], [])[0], uses: current.uses },
  })
})

route.put("/:orgId/files/:nodeId/projects/:projectId", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access) return c.json({ error: "permission_denied" }, 403)

  const nodeId = c.req.param("nodeId") ?? ""
  const projectId = c.req.param("projectId") ?? ""

  if (!access.projects.some((p) => p.id === projectId)) {
    return c.json({ error: "permission_denied" }, 403)
  }

  const parsed = toggleProjectSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "validation_failed" }, 400)

  const nodes = await loadOrgNodes(c, orgId)
  const targetNode = nodes.find((n) => n.id === nodeId)
  if (!targetNode) return c.json({ error: "not_found" }, 404)
  if (!access.canManage && hasAdminsOnlyAncestorOrSelf(nodes, nodeId)) {
    return c.json({ error: "permission_denied" }, 403)
  }

  const db = c.env.AQUILLA_PG
  const viewer = c.get("user")
  if (parsed.data.enabled) {
    await db
      .prepare(
        `INSERT INTO org_file_project_uses (node_id, project_id, org_id, added_by)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (node_id, project_id) DO NOTHING`,
      )
      .bind(nodeId, projectId, orgId, viewer.id)
      .run()
  } else {
    await db
      .prepare(
        `DELETE FROM org_file_project_uses
          WHERE node_id = ? AND project_id = ? AND org_id = ?`,
      )
      .bind(nodeId, projectId, orgId)
      .run()
  }

  const { results: updatedUses } = await db
    .prepare(
      `SELECT project_id
         FROM org_file_project_uses
        WHERE org_id = ? AND node_id = ?
        ORDER BY added_at ASC, project_id ASC`,
    )
    .bind(orgId, nodeId)
    .all<{ project_id: string }>()

  const uses = (updatedUses ?? [])
    .map((r) => r.project_id)
    .filter((pid) => access.manageableProjectIds.has(pid))

  return c.json({ ok: true, uses })
})

route.patch("/:orgId/files/:nodeId/settings", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access?.canManage) return c.json({ error: "permission_denied" }, 403)

  const parsed = updateSettingsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "validation_failed" }, 400)

  const nodeId = c.req.param("nodeId") ?? ""
  const nodes = await loadOrgNodes(c, orgId)
  const existing = nodes.find((n) => n.id === nodeId)
  if (!existing) return c.json({ error: "not_found" }, 404)

  const { saveBack, adminsOnly, name, reconnect } = parsed.data
  if (
    existing.kind !== "folder" &&
    (saveBack !== undefined || adminsOnly !== undefined || reconnect !== undefined)
  ) {
    return c.json({ error: "folder_required" }, 400)
  }

  const nextName = name !== undefined ? sanitizeOrgFileName(name) : existing.name
  if (!nextName) return c.json({ error: "validation_failed" }, 400)

  const nextSaveBack = saveBack !== undefined ? saveBack : existing.saveBack
  const nextAdminsOnly = adminsOnly !== undefined ? adminsOnly : existing.adminsOnly
  const nextStatus: OrgFileSourceStatus = reconnect ? "connected" : existing.sourceStatus

  const updated = await c.env.AQUILLA_PG
    .prepare(
      `UPDATE org_file_nodes
          SET name = ?,
              save_back = ?,
              admins_only = ?,
              source_status = ?,
              updated_at = now()
        WHERE id = ? AND org_id = ? AND deleted_at IS NULL
        RETURNING id, parent_id, kind, name, source_provider, source_status,
                  save_back, admins_only, byte_size, updated_at`,
    )
    .bind(nextName, nextSaveBack, nextAdminsOnly, nextStatus, nodeId, orgId)
    .first<RawNodeRow>()

  if (!updated) return c.json({ error: "not_found" }, 404)
  return c.json({
    node: { ...mapNodes([updated], [])[0], uses: existing.uses },
  })
})

route.delete("/:orgId/files/:nodeId", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access?.canManage) return c.json({ error: "permission_denied" }, 403)

  const nodeId = c.req.param("nodeId") ?? ""
  const nodes = await loadOrgNodes(c, orgId)
  const existing = nodes.find((n) => n.id === nodeId)
  if (!existing) return c.json({ error: "not_found" }, 404)

  const refusal = refuseMove(nodes, nodeId, null)
  if (refusal) {
    return c.json(
      { error: refusal.reason, provider: "provider" in refusal ? refusal.provider : null },
      409,
    )
  }

  const ids = subtreeIds(nodes, nodeId)
  const placeholders = ids.map(() => "?").join(", ")
  const db = c.env.AQUILLA_PG

  await db
    .prepare(
      `UPDATE org_file_nodes
          SET deleted_at = now(), updated_at = now()
        WHERE org_id = ? AND id IN (${placeholders}) AND deleted_at IS NULL`,
    )
    .bind(orgId, ...ids)
    .run()

  await db
    .prepare(
      `DELETE FROM org_file_project_uses
        WHERE org_id = ? AND node_id IN (${placeholders})`,
    )
    .bind(orgId, ...ids)
    .run()

  return c.json({ ok: true })
})

export default route
