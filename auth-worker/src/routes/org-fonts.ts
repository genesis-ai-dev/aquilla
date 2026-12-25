/**
 * The organization font library, mounted at `/api/v2/orgs`.
 *
 * A publisher uploads its licensed font files once and the paged InDesign
 * preview sets text in them. Rows live in `org_fonts`, the bytes in R2
 * (`SNAPSHOTS`) under `org-fonts/<orgId>/<id>`.
 *
 * The files are licensed to the organization, so every route is behind a role:
 *   - list and read: a member of the organization, or someone with a role on
 *     one of its projects who names that project (`?projectId=`), because a
 *     translator invited to a single project still has to see its pages;
 *   - upload and delete: the organization's Maintainers and Owners.
 * Platform-operator power counts only while the session is elevated. Nothing
 * here is public, and nothing here is reachable by URL alone.
 */
import { Hono, type Context } from "hono"
import { declaresOversizeBody, readBytesWithLimit } from "../../../shared/http-body-limit"
import {
  MAX_ORG_FONT_BYTES,
  MAX_ORG_FONTS,
  readFontNames,
  type OrgFontDto,
  type OrgFontsPayload,
} from "../../../shared/org-fonts"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { orgLevelWithoutUnelevatedAdmin, roleWithoutUnelevatedAdmin } from "../services/elevation-gate"
import { getEffectiveOrgRole } from "../services/org-permissions"
import { resolveProjectRole } from "../services/project-permissions"
import { ROLE } from "../types"

interface RawFontRow {
  id: string
  postscript_name: string
  family: string
  style: string
  r2_key: string
  content_sha256: string
  byte_size: number | string
  uploaded_at: Date | string
}

const COLUMNS = "id, postscript_name, family, style, r2_key, content_sha256, byte_size, uploaded_at"

function parseOrgId(raw: string | undefined): number | null {
  if (!raw) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function toDto(row: RawFontRow): OrgFontDto {
  return {
    id: row.id,
    postScriptName: row.postscript_name,
    family: row.family,
    style: row.style,
    byteSize: Number(row.byte_size),
    sha256: row.content_sha256,
    uploadedAt: (row.uploaded_at instanceof Date ? row.uploaded_at : new Date(row.uploaded_at)).toISOString(),
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}

interface FontAccess {
  canManage: boolean
}

/** Who may read this organization's fonts, and whether they may also change them. Null is a refusal. */
async function resolveFontAccess(c: Context<AuthHonoEnv>, orgId: number): Promise<FontAccess | null> {
  const viewer = c.get("user")
  const effective = await getEffectiveOrgRole(c.env, orgId, viewer)
  const genuine = await orgLevelWithoutUnelevatedAdmin(c, orgId, viewer, effective)
  if (genuine != null) return { canManage: genuine >= ROLE.MAINTAINER }

  // Not a member of the organization: a role on one of its projects reads, and never manages.
  const projectId = c.req.query("projectId")
  if (!projectId) return null
  const project = await c.env.AQUILLA_PG
    .prepare("SELECT org_id FROM projects WHERE id = ?")
    .bind(projectId)
    .first<{ org_id: number | string | null }>()
  if (!project || Number(project.org_id) !== orgId) return null
  const role = await resolveProjectRole(c.env, viewer, projectId)
  if (!role) return null
  const held = await roleWithoutUnelevatedAdmin(c, viewer, projectId, role)
  return held ? { canManage: false } : null
}

const route = new Hono<AuthHonoEnv>()

route.get("/:orgId/fonts", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)
  const access = await resolveFontAccess(c, orgId)
  if (!access) return c.json({ error: "permission_denied" }, 403)

  const { results } = await c.env.AQUILLA_PG
    .prepare(`SELECT ${COLUMNS} FROM org_fonts WHERE org_id = ? ORDER BY LOWER(family), LOWER(style), id`)
    .bind(orgId)
    .all<RawFontRow>()

  c.header("Cache-Control", "private, no-store")
  const payload: OrgFontsPayload = { fonts: (results ?? []).map(toDto), canManage: access.canManage }
  return c.json(payload)
})

route.get("/:orgId/fonts/:fontId/file", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)
  const access = await resolveFontAccess(c, orgId)
  if (!access) return c.json({ error: "permission_denied" }, 403)

  const row = await c.env.AQUILLA_PG
    .prepare(`SELECT ${COLUMNS} FROM org_fonts WHERE id = ? AND org_id = ?`)
    .bind(c.req.param("fontId") ?? "", orgId)
    .first<RawFontRow>()
  if (!row) return c.json({ error: "not_found" }, 404)

  // `no-cache`, not `no-store`: the browser may keep the bytes, but has to ask
  // again each time, so a person removed from the organization stops getting
  // them and everyone else gets a 304 instead of the file.
  const headers = {
    "Cache-Control": "private, no-cache",
    ETag: `"${row.content_sha256}"`,
    Vary: "Authorization",
  }
  if (c.req.header("If-None-Match") === headers.ETag) return new Response(null, { status: 304, headers })

  const bucket = c.env.SNAPSHOTS
  if (!bucket) return c.json({ error: "storage_unavailable" }, 503)
  const object = await bucket.get(row.r2_key)
  if (!object) return c.json({ error: "not_found" }, 404)
  return new Response(await object.arrayBuffer(), {
    status: 200,
    headers: {
      ...headers,
      "Content-Type": "application/octet-stream",
      // Uploaded bytes never render on the API origin, and are not offered as a named download.
      "Content-Disposition": "attachment",
      "X-Content-Type-Options": "nosniff",
    },
  })
})

/** The body is the font file itself, so its size is refused before a byte of it is read. */
route.post("/:orgId/fonts", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)
  const access = await resolveFontAccess(c, orgId)
  if (!access?.canManage) return c.json({ error: "permission_denied" }, 403)

  if (declaresOversizeBody(c.req.raw.headers, MAX_ORG_FONT_BYTES)) {
    return c.json({ error: "file_too_large", maxBytes: MAX_ORG_FONT_BYTES }, 413)
  }
  const read = await readBytesWithLimit(
    c.req.raw.headers,
    c.req.raw.body as ReadableStream<Uint8Array> | null,
    MAX_ORG_FONT_BYTES,
  )
  if (!read.ok) return c.json({ error: "file_too_large", maxBytes: MAX_ORG_FONT_BYTES }, 413)
  if (read.bytes.byteLength === 0) return c.json({ error: "empty_file" }, 400)

  const parsed = readFontNames(read.bytes)
  if (!parsed.ok) return c.json({ error: "unsupported_font", reason: parsed.reason }, 415)
  const { postScriptName, family, style } = parsed.names

  const bucket = c.env.SNAPSHOTS
  if (!bucket) return c.json({ error: "storage_unavailable" }, 503)

  const db = c.env.AQUILLA_PG
  const existing = await db
    .prepare(`SELECT ${COLUMNS} FROM org_fonts WHERE org_id = ? AND lower(postscript_name) = lower(?)`)
    .bind(orgId, postScriptName)
    .first<RawFontRow>()
  if (!existing) {
    const held = await db
      .prepare("SELECT COUNT(*) AS n FROM org_fonts WHERE org_id = ?")
      .bind(orgId)
      .first<{ n: number | string }>()
    if (Number(held?.n ?? 0) >= MAX_ORG_FONTS) return c.json({ error: "too_many_fonts", max: MAX_ORG_FONTS }, 409)
  }

  const sha256 = await sha256Hex(read.bytes)
  if (existing && existing.content_sha256 === sha256) return c.json({ font: toDto(existing), replaced: false }, 200)

  // A new key per upload: a replaced face never serves half of one file and half of another.
  const id = existing?.id ?? crypto.randomUUID()
  const r2Key = `org-fonts/${orgId}/${id}/${sha256.slice(0, 16)}`
  await bucket.put(r2Key, read.bytes, { httpMetadata: { contentType: "application/octet-stream" } })

  const viewer = c.get("user")
  const saved = existing
    ? await db
        .prepare(
          `UPDATE org_fonts
              SET postscript_name = ?, family = ?, style = ?, r2_key = ?, content_sha256 = ?,
                  byte_size = ?, uploaded_by = ?, uploaded_at = now()
            WHERE id = ? AND org_id = ?
            RETURNING ${COLUMNS}`,
        )
        .bind(postScriptName, family, style, r2Key, sha256, read.bytes.byteLength, viewer.id, id, orgId)
        .first<RawFontRow>()
    : await db
        .prepare(
          `INSERT INTO org_fonts
             (id, org_id, postscript_name, family, style, r2_key, content_sha256, byte_size, uploaded_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING ${COLUMNS}`,
        )
        .bind(id, orgId, postScriptName, family, style, r2Key, sha256, read.bytes.byteLength, viewer.id)
        .first<RawFontRow>()
  if (!saved) {
    await bucket.delete(r2Key).catch(() => {})
    return c.json({ error: "upload_failed" }, 500)
  }
  if (existing && existing.r2_key !== r2Key) await bucket.delete(existing.r2_key).catch(() => {})
  return c.json({ font: toDto(saved), replaced: existing != null }, existing ? 200 : 201)
})

route.delete("/:orgId/fonts/:fontId", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid org" }, 400)
  const access = await resolveFontAccess(c, orgId)
  if (!access?.canManage) return c.json({ error: "permission_denied" }, 403)

  const removed = await c.env.AQUILLA_PG
    .prepare("DELETE FROM org_fonts WHERE id = ? AND org_id = ? RETURNING r2_key")
    .bind(c.req.param("fontId") ?? "", orgId)
    .first<{ r2_key: string }>()
  if (!removed) return c.json({ error: "not_found" }, 404)
  if (c.env.SNAPSHOTS) await c.env.SNAPSHOTS.delete(removed.r2_key).catch(() => {})
  return c.json({ ok: true })
})

export default route
