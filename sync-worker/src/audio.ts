// Per-cell audio storage backed by the same R2 bucket as snapshots.
//
// R2 layout:
//   {prefix}projects/{projectId}/files/{fileId}/audio/{audioId}     — raw bytes
//
// Auth: PUT/GET use the same sync-token JWT verification as the WS upgrade
// path (`verifyTokenForFile`). The token's `projectId` and `fileId` claims
// must match the URL params, so a token scoped to one file cannot read or
// overwrite another file's audio. GET additionally accepts the token as a
// `?t=` query param (mirroring the diarization /audio route) because media
// elements (`<audio src>`) cannot attach an Authorization header — the token
// is the same short-lived file-scoped JWT either way, just GET/read-only.
// DELETE accepts the admin bearer (ADMIN_SECRET, else SYNC_SECRET_KEY —
// mirroring the snapshot admin endpoints) or a contributor+ sync-token
// scoped to the same (projectId, fileId) (F8 orphan cleanup).
//
// GET streams the R2 body and honours single `Range: bytes=` requests with
// 206/Content-Range so browsers can start playback before the download
// finishes and seek without refetching the whole object.
//
// The DELETE handler in admin.ts already enumerates everything under
// projects/{pid}/files/{fid}/, so wiping a file naturally wipes its audio.

import { verifyTokenForFile, WRITE_ROLE_LEVEL } from "./auth"
import { liveWriteGrantRefusal } from "./events/membership"
import { loadAudioArtifactConflict, writeAudioArtifactRows } from "./audio-artifact"
import { safeAudioContentType } from "./audio-content-type"
import { handleAudioMultipart, parseAudioMultipartPhase } from "./audio-multipart"
import { adminBearerMatches } from "./lib/admin-secret"
import {
  digestsOf, fileScopeRefusal, firstWriteRefusal, isDerivedSidecar, isPeaksSidecarBody,
  removalRefusal, siblingOwner, siblingRefusal, storedBytesMatch,
} from "./audio-write-guard"

export interface AudioEnv {
  SNAPSHOTS: R2Bucket
  AQUILLA_PG?: AquillaDb
  /** OPS-2: dedicated admin bearer; preferred over SYNC_SECRET_KEY. */
  ADMIN_SECRET?: string
  SYNC_SECRET_KEY?: string
  R2_KEY_PREFIX?: string
  /** AQU-2682: the lane wall switch, so a removal follows the same lane rules
   *  the events route does. */
  LANE_READ_WALL?: string
}

export { safeAudioContentType }

export function r2KeyPrefix(env: Pick<AudioEnv, "R2_KEY_PREFIX">): string {
  const p = env.R2_KEY_PREFIX?.trim().replace(/^\/+|\/+$/g, "") ?? ""
  return p ? `${p}/` : ""
}

/** Build the R2 key for one cell's audio object. `audioId` is the full
 *  filename the client chose (typically `<id>.webm`). */
export function audioObjectKey(
  env: Pick<AudioEnv, "R2_KEY_PREFIX">,
  projectId: string,
  fileId: string,
  audioId: string,
): string {
  return `${r2KeyPrefix(env)}projects/${projectId}/files/${fileId}/audio/${audioId}`
}

/**
 * Rejects any id that could act as a path separator once interpolated into
 * `audioObjectKey`'s template. The handlers in this file get `projectId`/
 * `fileId` from `[^/]+` URL segments, which are inherently safe — but
 * `tts.ts`, `voice-convert.ts`, and `diarization.ts` take ids (projectId/
 * fileId, and — [Pen test] API security & data exposure, 2026-08-27 —
 * voice-convert's `sourceAudioId` / diarization's `audioObject`) from a
 * JSON/form body and pass them straight through, so a caller could otherwise
 * smuggle `/` (or `..`) into the resulting R2 key. Every such call site now
 * validates with this function before building a key.
 */
export function isPathSafeId(id: string): boolean {
  if (id.length === 0 || id === "." || id === "..") return false
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i)
    if (c === 0x2f || c === 0x5c || c === 0) return false // "/" or "\" or NUL
  }
  return true
}

const AUDIO_PATH_RE = /^\/audio\/([^/]+)\/([^/]+)\/([^/]+)$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** Parsed single byte-range. `suffix` = last-N-bytes form (`bytes=-N`). */
type ParsedRange = { offset: number; length?: number } | { suffix: number }

/**
 * Parse a `Range` header into an R2 range. Returns null for absent, malformed
 * or multi-range headers — per RFC 9110 a server MAY ignore Range and serve
 * 200, which is what browsers expect and what keeps us off multipart
 * responses (media elements only ever send single ranges).
 */
export function parseRangeHeader(raw: string | null): ParsedRange | null {
  if (!raw) return null
  const m = raw.match(/^bytes=(\d*)-(\d*)$/)
  if (!m) return null
  const [, startStr, endStr] = m
  if (startStr === "" && endStr === "") return null
  if (startStr === "") return { suffix: Number(endStr) }
  const offset = Number(startStr)
  if (endStr === "") return { offset }
  const end = Number(endStr)
  if (end < offset) return null
  return { offset, length: end - offset + 1 }
}

// Reject uploads that would blow past Workers' 100 MB request cap with an
// opaque error. 95 MB leaves headroom for headers while comfortably covering
// real recordings. Mirrored client-side as MAX_AUDIO_UPLOAD_BYTES in
// src/lib/audio/upload.ts — keep the two in sync.
export const MAX_AUDIO_BYTES = 95 * 1024 * 1024

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  // POST carries the multipart create/complete phases (AQU-1853).
  "Access-Control-Allow-Methods": "GET, PUT, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Range, X-Artifact-Id, X-Artifact-Name,"
    + " X-Upload-Content-Type, X-Upload-Total-Bytes",
  "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length",
  "Access-Control-Max-Age": "86400",
  Vary: "Origin",
}

function withAudioCors(res: Response): Response {
  const headers = new Headers(res.headers)
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  })
}

/**
 * Routes /audio/:projectId/:fileId/:audioId.
 *  - OPTIONS  → CORS preflight
 *  - PUT      → store body as the audio object (sync-token auth)
 *  - GET      → return raw bytes (sync-token auth) or 404
 *  - DELETE   → admin bearer, or file-scoped contributor+ sync-token
 *
 * Returns null when the URL or method doesn't match so the dispatcher can
 * fall through to the next handler.
 */
export async function handleAudioRequest(
  request: Request,
  env: AudioEnv,
): Promise<Response | null> {
  const url = new URL(request.url)
  const match = url.pathname.match(AUDIO_PATH_RE)
  if (!match) return null

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }

  const projectId = decodeURIComponent(match[1])
  const fileId = decodeURIComponent(match[2])
  const audioId = decodeURIComponent(match[3])
  // Defense-in-depth: R2 keys are opaque (no path resolution), and callers
  // are already token-scoped to (projectId, fileId), but reject anything
  // outside a plain filename charset so a decoded `../` or control character
  // can't end up embedded in an R2 key at all.
  if (!/^[A-Za-z0-9._-]+$/.test(audioId)) {
    return withAudioCors(new Response("invalid audioId", { status: 400 }))
  }
  const key = audioObjectKey(env, projectId, fileId, audioId)

  // AQU-1853: `?multipart=` selects the direct-to-R2 multipart upload phases
  // (create / part / complete / abort). They do their own contributor-floor
  // sync-token check, so they sit ahead of the single-shot branches below
  // rather than threading through the admin-DELETE path.
  const multipartRaw = url.searchParams.get("multipart")
  if (multipartRaw !== null) {
    const phase = parseAudioMultipartPhase(multipartRaw)
    if (!phase) {
      return withAudioCors(new Response("unknown multipart phase", { status: 400 }))
    }
    return withAudioCors(
      await handleAudioMultipart({ request, env, url, projectId, fileId, audioId, key, phase }),
    )
  }

  if (request.method === "DELETE") {
    const auth = request.headers.get("Authorization") ?? ""
    // OPS-2: shared precedence (ADMIN_SECRET, else SYNC_SECRET_KEY) and a
    // constant-time compare. This gate previously used `===`, so it leaked a
    // length/prefix oracle on the signing key that admin.ts had already been
    // hardened against.
    if (adminBearerMatches(auth, env)) {
      // Admin DELETE: no extra scope check.
      await env.SNAPSHOTS.delete(key)
      return withAudioCors(Response.json({ ok: true }))
    }
    // F8: also allow the sync-token owner (contributor+) to DELETE — used by the
    // client to clean up an orphaned R2 blob when `emitCellAudioAttach` fails
    // after a successful PUT. The token must be scoped to the same
    // (projectId, fileId) as the URL params.
    const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : null
    const verified = await verifyTokenForFile(token, fileId, env.SYNC_SECRET_KEY)
    if (!verified.ok) {
      return withAudioCors(new Response("unauthorized", { status: 401 }))
    }
    if (verified.claims.projectId !== projectId) {
      return withAudioCors(
        new Response("token scoped to different project", { status: 403 }),
      )
    }
    // F8 says "contributor+" — enforce the floor the comment promises. Without
    // this, any project member (viewer included) with a valid file-scoped
    // token could delete another member's audio recording.
    if (verified.claims.role < WRITE_ROLE_LEVEL) {
      return withAudioCors(new Response("insufficient role", { status: 403 }))
    }
    // [Pen test 2026-12-14] Still a member NOW, not only at mint time.
    const revokedDelete = await liveWriteGrantRefusal(env.AQUILLA_PG, verified.claims, WRITE_ROLE_LEVEL)
    if (revokedDelete) return withAudioCors(new Response(revokedDelete, { status: 403 }))
    // AQU-2682: within the caller's files, and only a recording no take has
    // ever named (the cleanup of an upload whose attach failed).
    const outOfScope = await fileScopeRefusal(env.AQUILLA_PG, verified.claims, projectId, fileId)
    if (outOfScope) return withAudioCors(new Response(outOfScope, { status: 403 }))
    if (!env.AQUILLA_PG) {
      return withAudioCors(new Response("AQUILLA_PG binding not configured", { status: 500 }))
    }
    const refused = await removalRefusal(
      env.AQUILLA_PG, env.SNAPSHOTS, (name) => audioObjectKey(env, projectId, fileId, name),
      projectId, fileId, audioId,
    )
    if (refused) return withAudioCors(new Response(refused, { status: 403 }))
    await env.SNAPSHOTS.delete(key)
    return withAudioCors(Response.json({ ok: true }))
  }

  // PUT / GET both require a sync-token JWT scoped to (projectId, fileId).
  if (request.method !== "PUT" && request.method !== "GET") {
    return withAudioCors(new Response("method not allowed", { status: 405 }))
  }

  const header = request.headers.get("Authorization") ?? ""
  let token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : null
  // GET-only: accept the sync-token as a `?t=` query param so `<audio src>`
  // can stream directly (media elements cannot send Authorization headers).
  // Writes stay header-only — a URL is too easy to leak into logs/history to
  // let it authorize mutations.
  if (!token && request.method === "GET") {
    token = url.searchParams.get("t")
  }
  const verified = await verifyTokenForFile(token, fileId, env.SYNC_SECRET_KEY)
  if (!verified.ok) {
    return withAudioCors(new Response(verified.reason, { status: verified.status }))
  }
  if (verified.claims.projectId !== projectId) {
    return withAudioCors(
      new Response("token scoped to different project", { status: 403 }),
    )
  }

  if (request.method === "PUT") {
    // Writing/overwriting audio bytes is a contributor-level action — matches
    // the CONTRIBUTOR floor the corresponding cell.audio.attach event enforces
    // in the structured event log (role-policy.ts). GET stays viewer-readable.
    if (verified.claims.role < WRITE_ROLE_LEVEL) {
      return withAudioCors(new Response("insufficient role", { status: 403 }))
    }
    // AQU-2682: the rules below read the database; without it, refuse rather
    // than weaken (as a removal does).
    if (!env.AQUILLA_PG) {
      return withAudioCors(new Response("AQUILLA_PG binding not configured", { status: 500 }))
    }
    // [Pen test 2026-12-14] Still a member NOW, not only at mint time.
    const revoked = await liveWriteGrantRefusal(env.AQUILLA_PG, verified.claims, WRITE_ROLE_LEVEL)
    if (revoked) return withAudioCors(new Response(revoked, { status: 403 }))
    // Within the caller's files.
    const outOfScope = await fileScopeRefusal(env.AQUILLA_PG, verified.claims, projectId, fileId)
    if (outOfScope) return withAudioCors(new Response(outOfScope, { status: 403 }))
    const artifactId = request.headers.get("X-Artifact-Id")?.trim()
    if (artifactId && !UUID_RE.test(artifactId)) {
      return withAudioCors(new Response("invalid artifact id", { status: 400 }))
    }
    if (artifactId && !env.AQUILLA_PG) {
      return withAudioCors(new Response("AQUILLA_PG binding not configured", { status: 500 }))
    }
    let artifactName: string | undefined
    const encodedArtifactName = request.headers.get("X-Artifact-Name")
    if (encodedArtifactName) {
      try {
        artifactName = decodeURIComponent(encodedArtifactName)
      } catch {
        return withAudioCors(new Response("invalid artifact name", { status: 400 }))
      }
    }
    if (artifactName && artifactName.length > 1024) {
      return withAudioCors(new Response("artifact name is too long", { status: 400 }))
    }
    // Reject oversize uploads before buffering the whole body when the client
    // advertises the size; the post-buffer check below is the backstop.
    // (Mirrors source-upload-route.ts.)
    const tooLarge = () =>
      withAudioCors(
        Response.json(
          { error: "audio too large", maxBytes: MAX_AUDIO_BYTES },
          { status: 413 },
        ),
      )
    const declaredLength = Number(request.headers.get("Content-Length"))
    if (Number.isFinite(declaredLength) && declaredLength > MAX_AUDIO_BYTES) {
      return tooLarge()
    }
    const body = await request.arrayBuffer()
    if (body.byteLength === 0) {
      return withAudioCors(new Response("audio upload is empty", { status: 400 }))
    }
    if (body.byteLength > MAX_AUDIO_BYTES) {
      return tooLarge()
    }
    // AQU-2682: a `.peaks` sidecar is a real one (AQPK, 16 KB at most), so
    // the name can never carry a recording.
    if (isDerivedSidecar(audioId) && !isPeaksSidecarBody(body)) {
      return withAudioCors(new Response("not a peaks sidecar", { status: 400 }))
    }
    const contentType = safeAudioContentType(request.headers.get("Content-Type"))
    const digest = artifactId ? await crypto.subtle.digest("SHA-256", body) : null
    const sha256 = digest
      ? Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("")
      : null
    // Identity check BEFORE the bytes land: a reused artifact id pointing at
    // different media must not clobber the stored object.
    let existing = null
    if (artifactId) {
      const checked = await loadAudioArtifactConflict(env.AQUILLA_PG!, {
        artifactId, projectId, fileId, audioId, sha256,
      })
      if (checked.conflict) {
        return withAudioCors(
          new Response("artifact id already belongs to different media", { status: 409 }),
        )
      }
      existing = checked.existing
    }
    // AQU-2682: a recording is written ONCE. The same bytes again are a retry
    // (nothing to write); other bytes under a stored name are refused. A first
    // write may not take a name a take has named, and an AI voice's WAV is
    // its owner's. A `.peaks` sidecar is derived and may be rewritten.
    const digests = digestsOf(body)
    const keyOf = (name: string) => audioObjectKey(env, projectId, fileId, name)
    const pg = env.AQUILLA_PG
    if (!isDerivedSidecar(audioId)) {
      // Whose WAV this is, worked out once for the upload.
      const owned = await siblingOwner(pg, env.SNAPSHOTS, keyOf, projectId, fileId, audioId)
      const notTheirs = await siblingRefusal(pg, verified.claims, projectId, owned, env.LANE_READ_WALL)
      if (notTheirs) return withAudioCors(new Response(notTheirs.reason, { status: notTheirs.status }))
    }
    const stored = isDerivedSidecar(audioId) ? null : await env.SNAPSHOTS.head(key)
    if (stored && !storedBytesMatch(stored, digests, body.byteLength)) {
      return withAudioCors(new Response("audio already stored under this id", { status: 409 }))
    }
    if (!stored && !isDerivedSidecar(audioId)) {
      const taken = await firstWriteRefusal(pg, projectId, fileId, audioId)
      if (taken) return withAudioCors(new Response(taken.reason, { status: taken.status }))
    }
    if (!stored) {
      await env.SNAPSHOTS.put(key, body, {
        httpMetadata: { contentType },
        // Who uploaded it: an AI voice's WAV beside it is theirs to write.
        customMetadata: {
          sha256: digests.sha256,
          ...(verified.claims.username ? { uploadedBy: verified.claims.username } : {}),
        },
      })
    }
    if (artifactId) {
      const written = await writeAudioArtifactRows({
        env,
        projectId,
        fileId,
        audioId,
        key,
        artifactId,
        artifactName,
        contentType,
        sizeBytes: body.byteLength,
        sha256: sha256!,
        userId: String(verified.claims.userId),
        existing,
      })
      if (!written.ok) {
        return withAudioCors(new Response(written.message, { status: written.status }))
      }
    }
    return withAudioCors(
      Response.json({ ok: true, key, bytes: body.byteLength }),
    )
  }

  // GET — stream the R2 body (no full-object buffering) and honour Range.
  const range = parseRangeHeader(request.headers.get("Range"))
  let obj: R2ObjectBody | null
  try {
    obj = range
      ? await env.SNAPSHOTS.get(key, { range })
      : await env.SNAPSHOTS.get(key)
  } catch {
    // R2 throws on an unsatisfiable range (offset past end of object).
    const head = await env.SNAPSHOTS.head(key)
    if (!head) {
      return withAudioCors(new Response("not found", { status: 404 }))
    }
    return withAudioCors(
      new Response("range not satisfiable", {
        status: 416,
        headers: {
          "Content-Range": `bytes */${head.size}`,
          "Accept-Ranges": "bytes",
        },
      }),
    )
  }
  if (!obj) {
    return withAudioCors(new Response("not found", { status: 404 }))
  }
  // Re-sanitize on read too (not just on write) so an object stored before
  // this fix, or written by another path, can't serve a dangerous type.
  const contentType = safeAudioContentType(obj.httpMetadata?.contentType)
  // Audio objects are addressed by audioId, which is a stable UUIDv7-based
  // identifier that never changes for a given recording. A new recording
  // always gets a new audioId, so the bytes are truly immutable.
  // `private` prevents CDN/shared-proxy caching of authed responses; the
  // browser is safe to cache the full 1-year TTL (CACHE-5).
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=31536000, immutable",
    "Accept-Ranges": "bytes",
  }
  const size = obj.size
  if (!range) {
    headers["Content-Length"] = String(size)
    return withAudioCors(new Response(obj.body, { status: 200, headers }))
  }
  // 206: derive the served window from the parsed range + total size (R2
  // clamps a too-long `length` to the object end; a too-large suffix serves
  // the whole object).
  const start = "suffix" in range ? Math.max(0, size - range.suffix) : range.offset
  const end =
    "suffix" in range || range.length === undefined
      ? size - 1
      : Math.min(range.offset + range.length, size) - 1
  headers["Content-Length"] = String(end - start + 1)
  headers["Content-Range"] = `bytes ${start}-${end}/${size}`
  return withAudioCors(new Response(obj.body, { status: 206, headers }))
}
