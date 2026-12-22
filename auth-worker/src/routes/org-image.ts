/**
 * An organization's own image (q307), mounted at `/api/v2/orgs`.
 *
 *   PUT    /:orgId/image          multipart `file` (PNG, JPEG or WebP, up to 2 MB); Owners and Admins
 *   DELETE /:orgId/image          back to the coloured initials; Owners and Admins
 *   GET    /:orgId/image/:key     the bytes, public and immutable (see below)
 *
 * The bytes live in the SNAPSHOTS R2 bucket under `org-images/<orgId>/<key>`;
 * `organizations.image_key` names the current one (migration 0241). The key is
 * a random UUID plus the file's extension, so:
 *   - the GET needs no sign-in: an `<img>` on the website and an Image on the
 *     phone load it like any picture, and only someone who was already shown
 *     the org list (which carries the URL) knows it;
 *   - every upload gets a new URL, so it is served `immutable` and a change
 *     shows everywhere the next time the org list loads.
 *
 * The apps shrink the picture before sending it (the website to 256 px); the
 * worker has no image library, so it checks the type by the file's first bytes
 * (never the declared type, so no SVG or HTML ever gets served from here) and
 * caps the size.
 */
import { Hono, type Context } from "hono"
import { declaresOversizeBody } from "../../../shared/http-body-limit"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { orgLevelWithoutUnelevatedAdmin } from "../services/elevation-gate"
import { getEffectiveOrgRole } from "../services/org-permissions"
import { ROLE, type Env } from "../types"

export const MAX_ORG_IMAGE_BYTES = 2 * 1024 * 1024

const EXT_TYPE = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const
type ImageExt = keyof typeof EXT_TYPE

const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$/

/** The image's kind from its first bytes, or null when it is not a PNG, JPEG or WebP. */
export function sniffImageExt(bytes: Uint8Array): ImageExt | null {
  const at = (i: number) => bytes[i]
  if (bytes.length >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 && at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a) return "png"
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "jpg"
  if (
    bytes.length >= 12 &&
    at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && // RIFF
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50 // WEBP
  ) return "webp"
  return null
}

/** `{R2_KEY_PREFIX/}org-images/<orgId>/<key>`, the prefix as every other auth-worker key takes it. */
function r2Key(env: Env, orgId: number, key: string): string {
  const p = env.R2_KEY_PREFIX?.trim().replace(/^\/+|\/+$/g, "") ?? ""
  return `${p ? `${p}/` : ""}org-images/${orgId}/${key}`
}

/** The multipart envelope around a file at the cap. */
const MAX_FORM_BYTES = MAX_ORG_IMAGE_BYTES + 64 * 1024

/**
 * The form's `file`, read once through a byte counter that stops past the cap
 * even when no Content-Length was declared (knowledge.ts readPdfForm's
 * pattern), so an oversized body is never buffered whole.
 */
async function readImageForm(
  headers: Headers,
  body: ReadableStream<Uint8Array> | null,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: 400 | 413; error: string }> {
  const tooBig = { ok: false as const, status: 413 as const, error: "file_too_large" }
  if (declaresOversizeBody(headers, MAX_FORM_BYTES)) return tooBig
  let seen = 0
  let overCap = false
  const capped = body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctrl) {
      seen += chunk.byteLength
      if (seen > MAX_FORM_BYTES) {
        overCap = true
        ctrl.error(new Error("form exceeds its limit"))
        return
      }
      ctrl.enqueue(chunk)
    },
  }))
  let file: ReturnType<FormData["get"]>
  try {
    const form = await new Response(capped ?? null, { headers: { "content-type": headers.get("content-type") ?? "" } }).formData()
    file = form.get("file")
  } catch {
    return overCap ? tooBig : { ok: false, status: 400, error: "invalid_multipart" }
  }
  if (!file || typeof file === "string") return { ok: false, status: 400, error: "file_required" }
  if (file.size === 0) return { ok: false, status: 400, error: "empty_file" }
  if (file.size > MAX_ORG_IMAGE_BYTES) return tooBig
  return { ok: true, bytes: new Uint8Array(await file.arrayBuffer()) }
}

/** The path both apps load an org's image from (they put their identity server's origin in front). */
export function orgImageUrl(orgId: number | string, key: string | null | undefined): string | null {
  return key ? `/api/v2/orgs/${orgId}/image/${key}` : null
}

/** Each listed org's image URL (null = none), in one query. */
export async function orgImageUrls(env: Env, orgIds: Array<number | string>): Promise<Map<number, string | null>> {
  const out = new Map<number, string | null>()
  const ids = [...new Set(orgIds.map(Number).filter(Number.isFinite))]
  for (const id of ids) out.set(id, null)
  if (ids.length === 0) return out
  const rows = await env.AQUILLA_PG.prepare(
    `SELECT id, image_key FROM organizations WHERE image_key IS NOT NULL AND id IN (${ids.map(() => "?").join(", ")})`,
  ).bind(...ids).all<{ id: number | string; image_key: string }>()
  for (const r of rows.results ?? []) out.set(Number(r.id), orgImageUrl(r.id, r.image_key))
  return out
}

function parseOrgId(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * Owners and Admins (org role >= maintainer), the same people who rename the
 * org; a platform operator needs an elevated session, as for the org's files.
 */
async function canManageImage(c: Context<AuthHonoEnv>, orgId: number): Promise<boolean> {
  const user = c.get("user")
  const effective = await getEffectiveOrgRole(c.env, orgId, user)
  const genuine = await orgLevelWithoutUnelevatedAdmin(c, orgId, user, effective)
  return (genuine ?? 0) >= ROLE.MAINTAINER
}

async function currentKey(env: Env, orgId: number): Promise<{ found: boolean; key: string | null }> {
  const row = await env.AQUILLA_PG.prepare("SELECT image_key FROM organizations WHERE id = ?")
    .bind(orgId)
    .first<{ image_key: string | null }>()
  return { found: row != null, key: row?.image_key ?? null }
}

/**
 * Sets the org's key and answers the one it replaced, in one statement: the
 * row lock makes two uploads at once see each other's key, so each deletes
 * exactly the object it replaced and none is left behind. undefined = no org.
 */
async function swapKey(env: Env, orgId: number, key: string | null): Promise<{ old: string | null } | undefined> {
  const row = await env.AQUILLA_PG.prepare(
    `UPDATE organizations o SET image_key = ?, updated_at = now()
       FROM (SELECT id, image_key FROM organizations WHERE id = ? FOR UPDATE) prev
      WHERE o.id = prev.id
      RETURNING prev.image_key AS old_key`,
  ).bind(key, orgId).first<{ old_key: string | null }>()
  return row ? { old: row.old_key ?? null } : undefined
}

const route = new Hono<AuthHonoEnv>()

// PUBLIC: registered before anything authed at this mount (index.ts mounts this
// router ahead of the routers whose `use("*", authMiddleware)` covers
// /api/v2/orgs/*), so an <img> with no Authorization header gets the picture.
route.get("/:orgId/image/:key", async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  const key = c.req.param("key") ?? ""
  if (orgId == null || !KEY_RE.test(key)) return c.json({ error: "not_found" }, 404)
  if (!c.env.SNAPSHOTS) return c.json({ error: "storage_unavailable" }, 503)
  // Only the org's current image: a replaced or removed one stops loading even
  // if its object outlived the delete.
  const { key: current } = await currentKey(c.env, orgId)
  if (current !== key) return c.json({ error: "not_found" }, 404)
  const obj = await c.env.SNAPSHOTS.get(r2Key(c.env, orgId, key))
  if (!obj) return c.json({ error: "not_found" }, 404)
  const ext = key.slice(key.lastIndexOf(".") + 1) as ImageExt
  return new Response(await obj.arrayBuffer(), {
    headers: {
      "Content-Type": EXT_TYPE[ext],
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      // The website and the phone load it from other origins.
      "Cross-Origin-Resource-Policy": "cross-origin",
    },
  })
})

// Permission first, then existence: a signed-in stranger gets 403 for every
// org id, real or not, and learns nothing from the difference.
route.put("/:orgId/image", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid_org" }, 400)
  if (!(await canManageImage(c, orgId))) return c.json({ error: "permission_denied" }, 403)
  if (!c.env.SNAPSHOTS) return c.json({ error: "storage_unavailable" }, 503)

  const read = await readImageForm(c.req.raw.headers, c.req.raw.body)
  if (!read.ok) {
    return read.status === 413
      ? c.json({ error: read.error, maxBytes: MAX_ORG_IMAGE_BYTES }, 413)
      : c.json({ error: read.error }, 400)
  }
  const ext = sniffImageExt(read.bytes)
  if (!ext) return c.json({ error: "unsupported_type", allowed: ["image/png", "image/jpeg", "image/webp"] }, 415)

  const key = `${crypto.randomUUID()}.${ext}`
  const objectKey = r2Key(c.env, orgId, key)
  await c.env.SNAPSHOTS.put(objectKey, read.bytes, { httpMetadata: { contentType: EXT_TYPE[ext] } })
  let swapped: { old: string | null } | undefined
  try {
    swapped = await swapKey(c.env, orgId, key)
  } catch (err) {
    // Nothing points at the new object: let it go rather than leave it behind.
    await c.env.SNAPSHOTS.delete(objectKey).catch(() => undefined)
    throw err
  }
  if (!swapped) {
    await c.env.SNAPSHOTS.delete(objectKey).catch(() => undefined)
    return c.json({ error: "not_found" }, 404)
  }
  // A failed delete only leaves an object nothing points at (the GET serves
  // the current key only).
  if (swapped.old) await c.env.SNAPSHOTS.delete(r2Key(c.env, orgId, swapped.old)).catch(() => undefined)
  return c.json({ imageUrl: orgImageUrl(orgId, key) })
})

route.delete("/:orgId/image", authMiddleware, async (c) => {
  const orgId = parseOrgId(c.req.param("orgId"))
  if (orgId == null) return c.json({ error: "invalid_org" }, 400)
  if (!(await canManageImage(c, orgId))) return c.json({ error: "permission_denied" }, 403)
  const swapped = await swapKey(c.env, orgId, null)
  if (!swapped) return c.json({ error: "not_found" }, 404)
  if (swapped.old && c.env.SNAPSHOTS) await c.env.SNAPSHOTS.delete(r2Key(c.env, orgId, swapped.old)).catch(() => undefined)
  return c.json({ imageUrl: null })
})

/** Removes an org's stored image (org delete); never throws. */
export async function deleteOrgImageObject(env: Env, orgId: number, key: string | null): Promise<void> {
  if (!key || !env.SNAPSHOTS) return
  await env.SNAPSHOTS.delete(r2Key(env, orgId, key)).catch(() => undefined)
}

export default route
