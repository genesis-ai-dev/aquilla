/**
 * Organization-level Files ("One tree") HTTP surface mounted at `/api/v2/orgs`.
 *
 * Folders and files live in `org_file_nodes`, historical uploads in
 * `org_file_versions`, direct project assignments in `org_file_project_uses`
 * (inherited downward through folders), and uploaded file bytes in R2
 * (`SNAPSHOTS`) under `org-files/<orgId>/<nodeId>/v<n>/<name>`.
 */
import { Hono, type Context } from "hono"
import { z } from "zod"
import { orderCellsByAnchor } from "../../../db/shared/link-file-match"
import { visibleTagsForMember } from "../../../db/shared/lane-visibility"
import { loadVirtualSourceFile, type ManifestR2Bucket } from "../../../db/shared/virtual-source-store"
import {
  declaresOversizeBody,
  readBytesWithLimit,
} from "../../../shared/http-body-limit"
import { servedUploadHeaders } from "../../../shared/served-upload-headers"
import {
  connectedAncestor,
  deriveProjectChipCode,
  fileExtension,
  hasAdminsOnlyAncestorOrSelf,
  orgFileStem,
  parseOrgFileLink,
  projectChipColorIndex,
  refuseMove,
  sanitizeOrgFileName,
  subtreeIds,
  type OrgFileDiffSummary,
  type OrgFileExportPreviewCellDto,
  type OrgFileExportPreviewPayload,
  type OrgFileExportPreviewRemovedDto,
  type OrgFileKind,
  type OrgFileNodeDto,
  type OrgFileProjectDto,
  type OrgFileSourceProvider,
  type OrgFileSourceStatus,
  type OrgFileVersionDto,
  type OrgFilesPayload,
} from "../../../shared/org-files"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import {
  orgLevelWithoutUnelevatedAdmin,
  roleWithoutUnelevatedAdmin,
} from "../services/elevation-gate"
import { getEffectiveOrgRole } from "../services/org-permissions"
import { resolveProjectRoles } from "../services/project-permissions"
import { ROLE } from "../types"
import { laneTagAllowed } from "../../../src/lib/lanes/read-wall"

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
  mime_type: string | null
  current_version_number: number | string | null
  updated_at: Date | string
  updated_by_name: string | null
  archived_at: Date | string | null
}

interface RawVersionRow {
  id: string
  node_id: string
  version_number: number | string
  name: string
  r2_key: string
  byte_size: number | string
  content_sha256: string
  mime_type: string | null
  uploaded_by: number | string
  uploaded_by_name: string | null
  uploaded_at: Date | string
  diff_summary: unknown
}

interface RawUseRow {
  node_id: string
  project_id: string
}

interface RawProjectRow {
  id: string
  name: string
}

interface RawLaneRow {
  id: string
  language: string | null
  name: string | null
  lang_code: string | null
  legacy_tag: string | null
}

interface RawProjectFileRow {
  id: string
  name: string
  kind: string | null
  source_virtual: boolean
  meta: string | null
}

interface RawSourceCellRow {
  cell_id: string
  value: string
  value_html: string | null
  type: string | null
  canonical_ref: string | null
  anchor_cell_id: string | null
  hidden_at: number | string | null
  metadata: unknown
}

interface RawTargetCellRow {
  cell_id: string
  value: string
  value_html: string | null
}

interface RawRemovedArchiveRow {
  cell_id: string
  cells_rows: unknown
}

const NODE_RETURNING_COLS = `
  id, parent_id, kind, name, source_provider, source_status,
  save_back, admins_only, byte_size, mime_type,
  current_version_number, updated_at, archived_at
`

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

const archiveSchema = z.object({
  archived: z.boolean(),
})

const diffSummarySchema = z.object({
  added: z.number().int().min(0),
  updated: z.number().int().min(0),
  removed: z.number().int().min(0),
  unitCount: z.number().int().min(0),
  byteDelta: z.number().int(),
  unchanged: z.boolean(),
})

function parseOrgId(raw: string | undefined): number | null {
  if (!raw) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function parseJsonValue(raw: unknown): unknown {
  if (raw == null) return null
  if (typeof raw !== "string") return raw
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

function parseJsonRecord(raw: unknown): Record<string, unknown> | null {
  const val = parseJsonValue(raw)
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null
}

function parseDiffSummary(raw: unknown): OrgFileDiffSummary | null {
  const val = parseJsonValue(raw)
  if (!val) return null
  const parsed = diffSummarySchema.safeParse(val)
  return parsed.success ? parsed.data : null
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}

function viewerDisplayName(c: Context<AuthHonoEnv>): string {
  const viewer = c.get("user")
  return viewer.display_name?.trim() || viewer.username
}

function mapNodes(
  rawNodes: readonly Omit<RawNodeRow, "updated_by_name">[],
  rawUses: readonly RawUseRow[],
  fallbackUpdatedByName: string | null = null,
): OrgFileNodeDto[] {
  const usesByNode = new Map<string, string[]>()
  for (const use of rawUses) {
    const list = usesByNode.get(use.node_id)
    if (list) list.push(use.project_id)
    else usesByNode.set(use.node_id, [use.project_id])
  }
  return rawNodes.map((row) => {
    const named = (row as RawNodeRow).updated_by_name
    const versionNumber =
      row.kind === "file" ? Math.max(1, Number(row.current_version_number ?? 1)) : 0
    return {
      id: row.id,
      parentId: row.parent_id,
      kind: row.kind,
      name: row.name,
      sourceProvider: row.source_provider,
      sourceStatus: row.source_status,
      saveBack: Boolean(row.save_back),
      adminsOnly: Boolean(row.admins_only),
      byteSize: row.byte_size == null ? null : Number(row.byte_size),
      mimeType: row.mime_type ?? null,
      versionNumber,
      updatedAt: toIsoString(row.updated_at),
      updatedByName: named ?? fallbackUpdatedByName,
      archivedAt: row.archived_at == null ? null : toIsoString(row.archived_at),
      uses: usesByNode.get(row.id) ?? [],
    }
  })
}

function mapVersionRow(row: RawVersionRow): OrgFileVersionDto {
  return {
    id: row.id,
    nodeId: row.node_id,
    versionNumber: Number(row.version_number),
    name: row.name,
    byteSize: Number(row.byte_size),
    contentSha256: row.content_sha256,
    mimeType: row.mime_type ?? null,
    uploadedBy: Number(row.uploaded_by),
    uploadedByName: row.uploaded_by_name?.trim() || `#${row.uploaded_by}`,
    uploadedAt: toIsoString(row.uploaded_at),
    diffSummary: parseDiffSummary(row.diff_summary),
  }
}

async function loadOrgNodes(
  c: Context<AuthHonoEnv>,
  orgId: number,
): Promise<OrgFileNodeDto[]> {
  const db = c.env.AQUILLA_PG
  const { results: rawNodes } = await db
    .prepare(
      `SELECT n.id, n.parent_id, n.kind, n.name, n.source_provider, n.source_status,
              n.save_back, n.admins_only, n.byte_size, n.mime_type,
              n.current_version_number, n.updated_at, n.archived_at,
              COALESCE(NULLIF(u.display_name, ''), u.username) AS updated_by_name
         FROM org_file_nodes n
         LEFT JOIN users u ON u.id = COALESCE(n.updated_by, n.created_by)
        WHERE n.org_id = ? AND n.deleted_at IS NULL
        ORDER BY n.updated_at DESC, LOWER(n.name), n.id`,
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
      .all<{ project_id: string; lang_code: string | null; language: string | null }>()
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
  /** The viewer's role on each manageable project, for the lane read wall. */
  projectRoles: ReadonlyMap<string, number>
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
      projectRoles: new Map(projects.map((p) => [p.id, genuineOrg ?? 0])),
    }
  }

  if (projects.length === 0) return null
  const roles = await resolveProjectRoles(
    c.env,
    viewer,
    projects.map((p) => p.id),
  )
  const leadIds = new Set<string>()
  const projectRoles = new Map<string, number>()
  for (const project of projects) {
    const resolved = roles.get(project.id)
    if (!resolved) continue
    const effective = await roleWithoutUnelevatedAdmin(c, viewer, project.id, resolved)
    if (effective && effective.level >= ROLE.PROJECT_LEAD) {
      leadIds.add(project.id)
      projectRoles.set(project.id, effective.level)
    }
  }
  if (leadIds.size === 0) return null

  return {
    canManage: false,
    projects: projects.filter((p) => leadIds.has(p.id)),
    manageableProjectIds: leadIds,
    projectRoles,
  }
}

async function readMultipartUpload(
  c: Context<AuthHonoEnv>,
): Promise<
  | {
      ok: true
      form: FormData
      bytes: Uint8Array
      safeName: string
      mimeType: string
      sha256: string
    }
  | { ok: false; status: 400 | 413; error: string }
> {
  if (declaresOversizeBody(c.req.raw.headers, MAX_ORG_FILE_BYTES)) {
    return { ok: false, status: 413, error: "file_too_large" }
  }

  let form: FormData
  try {
    form = await c.req.formData()
  } catch {
    return { ok: false, status: 400, error: "invalid_multipart" }
  }

  const fileEntry = form.get("file")
  if (!(fileEntry instanceof File)) {
    return { ok: false, status: 400, error: "file_required" }
  }
  if (fileEntry.size === 0) {
    return { ok: false, status: 400, error: "empty_file" }
  }
  if (fileEntry.size > MAX_ORG_FILE_BYTES) {
    return { ok: false, status: 413, error: "file_too_large" }
  }

  const bytesResult = await readBytesWithLimit(
    new Headers({ "content-length": String(fileEntry.size) }),
    fileEntry.stream() as unknown as ReadableStream<Uint8Array>,
    MAX_ORG_FILE_BYTES,
  )
  if (!bytesResult.ok) {
    return { ok: false, status: 413, error: "file_too_large" }
  }

  const bytes = bytesResult.bytes
  const safeName = sanitizeOrgFileName(fileEntry.name) || "upload"
  const mimeType = fileEntry.type || "application/octet-stream"
  const sha256 = await sha256Hex(bytes)
  return { ok: true, form, bytes, safeName, mimeType, sha256 }
}

const route = new Hono<AuthHonoEnv>()

route.get("/:orgId/files", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access) return c.json({ error: "permission_denied" }, 403)

  const includeArchived = c.req.query("includeArchived") === "1"
  const allNodes = await loadOrgNodes(c, orgId)
  const visibleAll = access.canManage
    ? allNodes
    : allNodes
        .filter((node) => !hasAdminsOnlyAncestorOrSelf(allNodes, node.id))
        .map((node) => ({
          ...node,
          uses: node.uses.filter((pid) => access.manageableProjectIds.has(pid)),
        }))

  const archivedCount = visibleAll.filter((n) => n.archivedAt != null).length
  const nodes = includeArchived
    ? visibleAll
    : visibleAll.filter((n) => n.archivedAt == null)

  c.header("Cache-Control", "private, no-store")
  const payload: OrgFilesPayload = {
    nodes,
    projects: access.projects,
    canManage: access.canManage,
    archivedCount,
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
      `INSERT INTO org_file_nodes (id, org_id, parent_id, kind, name, created_by, updated_by)
       VALUES (?, ?, ?, 'folder', ?, ?, ?)
       RETURNING ${NODE_RETURNING_COLS}`,
    )
    .bind(id, orgId, parentId, safeName, viewer.id, viewer.id)
    .first<Omit<RawNodeRow, "updated_by_name">>()

  if (!inserted) return c.json({ error: "create_failed" }, 500)
  const [node] = mapNodes([inserted], [], viewerDisplayName(c))
  return c.json({ node }, 201)
})

route.post("/:orgId/files/upload", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access?.canManage) return c.json({ error: "permission_denied" }, 403)

  const readResult = await readMultipartUpload(c)
  if (!readResult.ok) return c.json({ error: readResult.error }, readResult.status)

  const { form, bytes, safeName, mimeType, sha256 } = readResult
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

  const viewer = c.get("user")
  const actorName = viewerDisplayName(c)
  const id = crypto.randomUUID()
  const versionId = crypto.randomUUID()
  const r2Key = `org-files/${orgId}/${id}/v1/${safeName}`

  if (c.env.SNAPSHOTS) {
    await c.env.SNAPSHOTS.put(r2Key, bytes, {
      httpMetadata: { contentType: mimeType },
    })
  }

  const inserted = await c.env.AQUILLA_PG
    .prepare(
      `INSERT INTO org_file_nodes
         (id, org_id, parent_id, kind, name, r2_key, byte_size, content_sha256, mime_type, current_version_number, created_by, updated_by)
       VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?, 1, ?, ?)
       RETURNING ${NODE_RETURNING_COLS}`,
    )
    .bind(
      id,
      orgId,
      parentId,
      safeName,
      r2Key,
      bytes.byteLength,
      sha256,
      mimeType,
      viewer.id,
      viewer.id,
    )
    .first<Omit<RawNodeRow, "updated_by_name">>()

  if (!inserted) return c.json({ error: "upload_failed" }, 500)

  await c.env.AQUILLA_PG
    .prepare(
      `INSERT INTO org_file_versions
         (id, node_id, org_id, version_number, name, r2_key, byte_size, content_sha256, mime_type, uploaded_by, uploaded_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, now())`,
    )
    .bind(versionId, id, orgId, safeName, r2Key, bytes.byteLength, sha256, mimeType, viewer.id)
    .run()

  const [node] = mapNodes([inserted], [], actorName)
  return c.json({ node }, 201)
})

route.post("/:orgId/files/:nodeId/versions", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access?.canManage) return c.json({ error: "permission_denied" }, 403)

  const nodeId = c.req.param("nodeId") ?? ""
  const nodes = await loadOrgNodes(c, orgId)
  const current = nodes.find((n) => n.id === nodeId)
  if (!current || current.kind !== "file") {
    return c.json({ error: "not_found" }, 404)
  }
  if (current.archivedAt != null) {
    return c.json({ error: "file_archived" }, 409)
  }
  const home = connectedAncestor(nodes, nodeId)
  if (home?.sourceProvider) {
    return c.json({ error: "connected_child", provider: home.sourceProvider }, 409)
  }

  const readResult = await readMultipartUpload(c)
  if (!readResult.ok) return c.json({ error: readResult.error }, readResult.status)

  const { form, bytes, safeName, mimeType, sha256 } = readResult
  let diffSummary: OrgFileDiffSummary | null = null
  const rawDiff = form.get("diffSummary")
  if (typeof rawDiff === "string" && rawDiff.trim()) {
    try {
      const parsed = diffSummarySchema.safeParse(JSON.parse(rawDiff))
      if (parsed.success) diffSummary = parsed.data
    } catch {
      return c.json({ error: "invalid_diff_summary" }, 400)
    }
  }

  const nextVersion = Math.max(1, current.versionNumber) + 1
  const r2Key = `org-files/${orgId}/${nodeId}/v${nextVersion}/${safeName}`
  const versionId = crypto.randomUUID()
  const viewer = c.get("user")
  const actorName = viewerDisplayName(c)

  if (c.env.SNAPSHOTS) {
    await c.env.SNAPSHOTS.put(r2Key, bytes, {
      httpMetadata: { contentType: mimeType },
    })
  }

  const prevExt = fileExtension(current.name)
  const nextExt = fileExtension(safeName)
  const nextNodeName = prevExt === nextExt ? current.name : safeName

  const insertedVersion = await c.env.AQUILLA_PG
    .prepare(
      `INSERT INTO org_file_versions
         (id, node_id, org_id, version_number, name, r2_key, byte_size, content_sha256, mime_type, uploaded_by, uploaded_at, diff_summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now(), ?)
       RETURNING id, node_id, version_number, name, r2_key, byte_size, content_sha256, mime_type, uploaded_by, uploaded_at, diff_summary`,
    )
    .bind(
      versionId,
      nodeId,
      orgId,
      nextVersion,
      safeName,
      r2Key,
      bytes.byteLength,
      sha256,
      mimeType,
      viewer.id,
      diffSummary ? JSON.stringify(diffSummary) : null,
    )
    .first<Omit<RawVersionRow, "uploaded_by_name">>()

  const updatedNode = await c.env.AQUILLA_PG
    .prepare(
      `UPDATE org_file_nodes
          SET name = ?,
              r2_key = ?,
              byte_size = ?,
              content_sha256 = ?,
              mime_type = ?,
              current_version_number = ?,
              updated_by = ?,
              updated_at = now()
        WHERE id = ? AND org_id = ? AND deleted_at IS NULL
        RETURNING ${NODE_RETURNING_COLS}`,
    )
    .bind(
      nextNodeName,
      r2Key,
      bytes.byteLength,
      sha256,
      mimeType,
      nextVersion,
      viewer.id,
      nodeId,
      orgId,
    )
    .first<Omit<RawNodeRow, "updated_by_name">>()

  if (!insertedVersion || !updatedNode) {
    return c.json({ error: "version_failed" }, 500)
  }

  return c.json(
    {
      node: { ...mapNodes([updatedNode], [], actorName)[0], uses: current.uses },
      version: mapVersionRow({ ...insertedVersion, uploaded_by_name: actorName }),
    },
    201,
  )
})

route.get("/:orgId/files/:nodeId/versions", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access) return c.json({ error: "permission_denied" }, 403)

  const nodeId = c.req.param("nodeId") ?? ""
  const nodes = await loadOrgNodes(c, orgId)
  const target = nodes.find((n) => n.id === nodeId && n.kind === "file")
  if (!target) return c.json({ error: "not_found" }, 404)
  if (!access.canManage && hasAdminsOnlyAncestorOrSelf(nodes, nodeId)) {
    return c.json({ error: "permission_denied" }, 403)
  }

  const { results } = await c.env.AQUILLA_PG
    .prepare(
      `SELECT v.id, v.node_id, v.version_number, v.name, v.r2_key,
              v.byte_size, v.content_sha256, v.mime_type,
              v.uploaded_by, v.uploaded_at, v.diff_summary,
              COALESCE(NULLIF(u.display_name, ''), u.username) AS uploaded_by_name
         FROM org_file_versions v
         LEFT JOIN users u ON u.id = v.uploaded_by
        WHERE v.org_id = ? AND v.node_id = ?
        ORDER BY v.version_number DESC`,
    )
    .bind(orgId, nodeId)
    .all<RawVersionRow>()

  c.header("Cache-Control", "private, no-store")
  return c.json({ versions: (results ?? []).map(mapVersionRow) })
})

async function handleContentRead(
  c: Context<AuthHonoEnv>,
  versionNumber: number | null,
) {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access) return c.json({ error: "permission_denied" }, 403)

  const nodeId = c.req.param("nodeId") ?? ""
  const nodes = await loadOrgNodes(c, orgId)
  const target = nodes.find((n) => n.id === nodeId && n.kind === "file")
  if (!target) return c.json({ error: "not_found" }, 404)
  if (!access.canManage && hasAdminsOnlyAncestorOrSelf(nodes, nodeId)) {
    return c.json({ error: "permission_denied" }, 403)
  }

  const row: {
    r2_key: string | null
    mime_type: string | null
    name: string
    version_number: number | string
  } | null =
    versionNumber == null
      ? await c.env.AQUILLA_PG
          .prepare(
            `SELECT r2_key, mime_type, name, current_version_number AS version_number
               FROM org_file_nodes
              WHERE org_id = ? AND id = ? AND deleted_at IS NULL`,
          )
          .bind(orgId, nodeId)
          .first()
      : await c.env.AQUILLA_PG
          .prepare(
            `SELECT r2_key, mime_type, name, version_number
               FROM org_file_versions
              WHERE org_id = ? AND node_id = ? AND version_number = ?`,
          )
          .bind(orgId, nodeId, versionNumber)
          .first()

  if (!row?.r2_key || !c.env.SNAPSHOTS) {
    return c.json({ error: "content_not_found" }, 404)
  }
  const obj = await c.env.SNAPSHOTS.get(row.r2_key)
  if (!obj) return c.json({ error: "content_not_found" }, 404)

  const bytes = await obj.arrayBuffer()
  // OPSEC review 2026-12-28 (OPS-68): `mime_type` is the uploader's own
  // `File.type`, so it is request input, and this route used to put it on the
  // wire beside `Content-Disposition: inline` — the exact pair knowledge.ts
  // and cell-attachments.ts each refuse by name. The allow-list is applied
  // here, on read, so a row already holding `text/html` is covered without a
  // migration. The SPA only ever reads these bytes as an ArrayBuffer
  // (`fetchOrgFileContent`), so forcing the download costs no UX.
  return new Response(bytes, {
    status: 200,
    headers: {
      ...servedUploadHeaders({ contentType: row.mime_type, fileName: row.name }),
      "Cache-Control": "private, no-store",
      "X-Org-File-Version": String(row.version_number ?? 1),
    },
  })
}

route.get("/:orgId/files/:nodeId/content", authMiddleware, (c) =>
  handleContentRead(c, null),
)

route.get("/:orgId/files/:nodeId/versions/:versionNumber/content", authMiddleware, async (c) => {
  const versionRaw = Number(c.req.param("versionNumber"))
  if (!Number.isSafeInteger(versionRaw) || versionRaw < 1) {
    return c.json({ error: "invalid_version" }, 400)
  }
  return await handleContentRead(c, versionRaw)
})

route.patch("/:orgId/files/:nodeId/archive", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access?.canManage) return c.json({ error: "permission_denied" }, 403)

  const parsed = archiveSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "validation_failed" }, 400)

  const nodeId = c.req.param("nodeId") ?? ""
  const nodes = await loadOrgNodes(c, orgId)
  const existing = nodes.find((n) => n.id === nodeId)
  if (!existing) return c.json({ error: "not_found" }, 404)
  if (existing.kind !== "file") return c.json({ error: "file_required" }, 400)

  const viewer = c.get("user")
  const updated = await c.env.AQUILLA_PG
    .prepare(
      `UPDATE org_file_nodes
          SET archived_at = CASE WHEN ? THEN now() ELSE NULL END,
              updated_by = ?,
              updated_at = now()
        WHERE id = ? AND org_id = ? AND deleted_at IS NULL
        RETURNING ${NODE_RETURNING_COLS}`,
    )
    .bind(parsed.data.archived, viewer.id, nodeId, orgId)
    .first<Omit<RawNodeRow, "updated_by_name">>()

  if (!updated) return c.json({ error: "not_found" }, 404)
  return c.json({
    node: { ...mapNodes([updated], [], viewerDisplayName(c))[0], uses: existing.uses },
  })
})

route.get("/:orgId/files/:nodeId/projects/:projectId/export-preview", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)

  const access = await resolveViewerAccess(c, orgId)
  if (!access) return c.json({ error: "permission_denied" }, 403)

  const nodeId = c.req.param("nodeId") ?? ""
  const projectId = c.req.param("projectId") ?? ""
  if (!access.manageableProjectIds.has(projectId)) {
    return c.json({ error: "permission_denied" }, 403)
  }

  const project = access.projects.find((p) => p.id === projectId)
  if (!project) return c.json({ error: "not_found" }, 404)

  const nodes = await loadOrgNodes(c, orgId)
  const targetNode = nodes.find((n) => n.id === nodeId && n.kind === "file")
  if (!targetNode) return c.json({ error: "not_found" }, 404)
  if (!access.canManage && hasAdminsOnlyAncestorOrSelf(nodes, nodeId)) {
    return c.json({ error: "permission_denied" }, 403)
  }

  const db = c.env.AQUILLA_PG
  const { results: targetLanes } = await db
    .prepare(
      `SELECT id, language, name, lang_code, legacy_tag
         FROM lanes
        WHERE project_id = ? AND role = 'target'
        ORDER BY (legacy_tag = '') DESC, (archived_at IS NULL) DESC, position ASC, id ASC`,
    )
    .bind(projectId)
    .all<RawLaneRow>()
    .catch(() => ({ results: [] as RawLaneRow[] }))
  // A project lead sees only the target lanes they are granted, so preview the
  // first lane they may read. With none, the preview shows no translation.
  const { visible } = await visibleTagsForMember(
    db,
    c.env.LANE_READ_WALL,
    projectId,
    c.get("user").id,
    access.projectRoles.get(projectId) ?? 0,
  )
  const lane0 = (targetLanes ?? []).find((lane) => laneTagAllowed(visible, lane.id)) ?? null

  const targetLanguage = lane0?.lang_code ?? lane0?.language ?? null
  const laneName = lane0?.name ?? lane0?.language ?? null

  const { results: projectFiles } = await db
    .prepare(
      `SELECT id, name, kind, source_virtual, meta
         FROM files
        WHERE project_id = ? AND deleted_at IS NULL
        ORDER BY updated_at DESC NULLS LAST, id ASC`,
    )
    .bind(projectId)
    .all<RawProjectFileRow>()

  const candidates = projectFiles ?? []
  const lowerTarget = targetNode.name.toLowerCase()
  const stemTarget = orgFileStem(targetNode.name)
  const matchedFile =
    candidates.find((f) => {
      const meta = parseJsonRecord(parseJsonValue(f.meta))
      const origin = parseJsonRecord(meta?.aquillaImport)?.origin
      return parseOrgFileLink(origin)?.nodeId === nodeId
    }) ??
    candidates.find((f) => f.name.toLowerCase() === lowerTarget) ??
    candidates.find((f) => orgFileStem(f.name) === stemTarget) ??
    null

  if (!matchedFile) {
    c.header("Cache-Control", "private, no-store")
    const emptyPayload: OrgFileExportPreviewPayload = {
      linked: false,
      projectId,
      projectName: project.name,
      fileId: null,
      fileName: targetNode.name,
      fileType: fileExtension(targetNode.name),
      targetLanguage,
      laneName,
      translatedCount: 0,
      totalCount: 0,
      cells: [],
      removedCells: [],
    }
    return c.json(emptyPayload)
  }

  let rawSources: RawSourceCellRow[] = []
  if (matchedFile.source_virtual && c.env.SNAPSHOTS) {
    const vf = await loadVirtualSourceFile(
      db,
      c.env.SNAPSHOTS as unknown as ManifestR2Bucket,
      projectId,
      matchedFile.id,
    )
    if (vf) {
      rawSources = vf.rows.map((r) => ({
        cell_id: r.cell_id,
        value: r.value,
        value_html: r.value_html,
        type: r.type,
        canonical_ref: r.canonical_ref,
        anchor_cell_id: r.anchor_cell_id,
        hidden_at: r.hidden_at,
        metadata: r.metadata,
      }))
    }
  }
  if (rawSources.length === 0) {
    const { results } = await db
      .prepare(
        `SELECT cell_id, value, value_html, type, canonical_ref, anchor_cell_id, hidden_at, metadata
           FROM cells
          WHERE project_id = ? AND file_id = ? AND side = 'source' AND tombstoned_at IS NULL`,
      )
      .bind(projectId, matchedFile.id)
      .all<RawSourceCellRow>()
    rawSources = results ?? []
  }

  const orderedSources = orderCellsByAnchor(
    rawSources.map((row) => ({
      ...row,
      cellId: row.cell_id,
      anchorCellId: row.anchor_cell_id,
    })),
  )

  const targetByCellId = new Map<string, RawTargetCellRow>()
  if (lane0) {
    const { results: targetRows } = await db
      .prepare(
        `SELECT cell_id, value, value_html
           FROM cells
          WHERE project_id = ? AND file_id = ? AND side = 'target' AND lane_id = ? AND tombstoned_at IS NULL`,
      )
      .bind(projectId, matchedFile.id, lane0.id)
      .all<RawTargetCellRow>()
    for (const row of targetRows ?? []) {
      targetByCellId.set(row.cell_id, row)
    }
  }

  const removedCells: OrgFileExportPreviewRemovedDto[] = []
  try {
    const { results: archiveRows } = await db
      .prepare(
        `SELECT cell_id, cells_rows
           FROM removed_cell_archive
          WHERE project_id = ? AND file_id = ? AND restored_by IS NULL
          ORDER BY deleted_ts ASC`,
      )
      .bind(projectId, matchedFile.id)
      .all<RawRemovedArchiveRow>()
    const seenRemoved = new Set<string>()
    for (const row of archiveRows ?? []) {
      if (seenRemoved.has(row.cell_id)) continue
      seenRemoved.add(row.cell_id)
      const parsedRows = parseJsonValue(row.cells_rows)
      const arr = Array.isArray(parsedRows) ? parsedRows : []
      const srcEntry =
        arr.find((entry) => parseJsonRecord(entry)?.side === "source") ?? arr[0]
      const srcRec = parseJsonRecord(srcEntry)
      const canonicalRef =
        typeof srcRec?.canonical_ref === "string" && srcRec.canonical_ref
          ? srcRec.canonical_ref
          : null
      const metadata = parseJsonRecord(srcRec?.metadata)
      removedCells.push({
        cellId: row.cell_id,
        canonicalRef,
        metadata,
      })
    }
  } catch {
    // Minimal test schemas may omit removed_cell_archive.
  }

  let translatedCount = 0
  let totalCount = 0
  const cells: OrgFileExportPreviewCellDto[] = orderedSources.map((src) => {
    const target = targetByCellId.get(src.cell_id)
    const translated = target?.value ?? ""
    const hidden = src.hidden_at != null
    if (!hidden) {
      totalCount += 1
      if (translated.trim().length > 0) translatedCount += 1
    }
    return {
      id: src.cell_id,
      source: src.value,
      sourceHtml: src.value_html ?? null,
      translated,
      translatedHtml: target?.value_html ?? null,
      type: src.type ?? null,
      canonicalRef: src.canonical_ref ?? null,
      hidden,
      metadata: parseJsonRecord(src.metadata),
    }
  })

  c.header("Cache-Control", "private, no-store")
  const payload: OrgFileExportPreviewPayload = {
    linked: true,
    projectId,
    projectName: project.name,
    fileId: matchedFile.id,
    fileName: targetNode.name,
    fileType: matchedFile.kind ?? fileExtension(targetNode.name),
    targetLanguage,
    laneName,
    translatedCount,
    totalCount,
    cells,
    removedCells,
  }
  return c.json(payload)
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

  const viewer = c.get("user")
  const updated = await c.env.AQUILLA_PG
    .prepare(
      `UPDATE org_file_nodes
          SET parent_id = ?, updated_by = ?, updated_at = now()
        WHERE id = ? AND org_id = ? AND deleted_at IS NULL
        RETURNING ${NODE_RETURNING_COLS}`,
    )
    .bind(targetParentId, viewer.id, nodeId, orgId)
    .first<Omit<RawNodeRow, "updated_by_name">>()

  if (!updated) return c.json({ error: "not_found" }, 404)
  return c.json({
    node: { ...mapNodes([updated], [], viewerDisplayName(c))[0], uses: current.uses },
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
  const viewer = c.get("user")

  const updated = await c.env.AQUILLA_PG
    .prepare(
      `UPDATE org_file_nodes
          SET name = ?,
              save_back = ?,
              admins_only = ?,
              source_status = ?,
              updated_by = ?,
              updated_at = now()
        WHERE id = ? AND org_id = ? AND deleted_at IS NULL
        RETURNING ${NODE_RETURNING_COLS}`,
    )
    .bind(nextName, nextSaveBack, nextAdminsOnly, nextStatus, viewer.id, nodeId, orgId)
    .first<Omit<RawNodeRow, "updated_by_name">>()

  if (!updated) return c.json({ error: "not_found" }, 404)
  return c.json({
    node: { ...mapNodes([updated], [], viewerDisplayName(c))[0], uses: existing.uses },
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
