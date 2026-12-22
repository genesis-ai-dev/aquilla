// Pronunciation clips for terminology concepts.
//
//   PUT /api/v1/projects/:projectId/term-audio/:audioId   store a clip
//   GET /api/v1/projects/:projectId/term-audio/:audioId   read it back
//   GET …/term-audio/:audioId?subscriberProjectId=…       read a SUBSCRIBED one
//
// R2 layout:
//   {prefix}projects/{projectId}/term-audio/{audioId}
//
// A concept names its clip in `concepts.pronunciation.audioId`, written by a
// term.create / term.update event. The bytes are stored first and named by the
// event afterwards, like a cell recording.
//
// WHY NOT THE /audio ROUTE: that route is scoped to a file (its token, its
// write guards and its lane rules all key on `fileId`), and a concept belongs
// to the project. The key is not under the concept either, so merging two
// concepts can hand the clip to the survivor without moving bytes.
//
// Auth: a sync-token for the project. Reading takes VIEWER, as reading the
// termbase does; storing takes CONTRIBUTOR, as `term.create` does. Whether a
// clip may be attached to an enforced concept is decided where the event is
// authorized (termbase-authority.ts), not here.
//
// SUBSCRIBED CLIPS (AQU-2825): a concept that reaches a project through an org
// termbase subscription carries its clip under the TERMBASE's project id, and
// the subscriber is usually not a member there — so its own token can never
// name that project and the clip 404'd for everyone downstream. A read may
// therefore present a token for the SUBSCRIBER and name it in
// `?subscriberProjectId=`: the path project is then the termbase, the token is
// checked against the subscriber, and the subscription itself is what licenses
// the read (`subscriptionGrantsTermbaseRead`, db/shared/termbase-subscription.ts
// — the same rule auth-worker's `canReadTermbase` applies to the concept that
// names the clip, so the two can never diverge). Nothing else widens: the
// termbase must still be published, unarchived and in the subscriber's org, and
// a project with no subscription row reads nothing. The parameter is READ-ONLY
// — a PUT carrying it is refused rather than quietly written to the termbase,
// because editing a subscribed term's pronunciation is a different feature.
//
// A clip is never overwritten: `audioId` is minted by the client per upload,
// and a second PUT to the same name is refused. So a name a concept already
// carries always plays the bytes it was saved with.
//
// Nothing deletes these objects. A clip a concept no longer names stays in R2;
// the nightly sweep (r2-gc.ts) only considers key shapes it has been taught,
// and this is not one of them.

import { verifyTokenForProject, WRITE_ROLE_LEVEL } from "./auth"
import { r2KeyPrefix, safeAudioContentType, type AudioEnv } from "./audio"
import {
  MAX_PRONUNCIATION_AUDIO_BYTES,
  pronunciationAudioIdOf,
} from "../../src/lib/terminology/pronunciation"
import { subscriptionGrantsTermbaseRead } from "../../db/shared/termbase-subscription"
import type { AquillaDb } from "../../db/shim/postgres"

export type TermPronunciationEnv = Pick<AudioEnv, "SNAPSHOTS" | "SYNC_SECRET_KEY" | "R2_KEY_PREFIX"> & {
  /** Only a subscriber's read needs it (the subscription lives in Postgres). */
  AQUILLA_PG?: AquillaDb
}

const PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/term-audio\/([^/]+)$/

export function termAudioObjectKey(
  env: Pick<AudioEnv, "R2_KEY_PREFIX">,
  projectId: string,
  audioId: string,
): string {
  return `${r2KeyPrefix(env)}projects/${projectId}/term-audio/${audioId}`
}

/** Reads a request body, giving up as soon as it holds more than `maxBytes`. */
async function readCapped(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array | "too-large"> {
  if (!stream) return new Uint8Array(0)
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      return "too-large"
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/** Returns null when the URL or method is not this route's, so the dispatcher falls through. */
export async function handleTermPronunciationRequest(
  request: Request,
  env: TermPronunciationEnv,
): Promise<Response | null> {
  const url = new URL(request.url)
  const match = url.pathname.match(PATH_RE)
  if (!match) return null
  if (request.method !== "PUT" && request.method !== "GET") return null

  const projectId = decodeURIComponent(match[1])
  const audioId = pronunciationAudioIdOf(decodeURIComponent(match[2]))
  if (!audioId) return new Response("invalid audioId", { status: 400 })

  // The subscriber reading an org termbase's clip. Read-only, so a PUT naming
  // one is refused outright rather than silently storing under the termbase.
  const subscriberProjectId = url.searchParams.get("subscriberProjectId")
  if (subscriberProjectId && request.method !== "GET") {
    return new Response("subscriberProjectId is read-only", { status: 400 })
  }

  // Header only, for reads too. The client plays the clip from the bytes it
  // fetched, so a token never has to travel in a URL. A subscriber's read
  // presents a token for ITS OWN project — it holds none for the termbase.
  const tokenProjectId = subscriberProjectId ?? projectId
  const header = request.headers.get("Authorization") ?? ""
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : null
  const verified = await verifyTokenForProject(token, tokenProjectId, env.SYNC_SECRET_KEY)
  if (!verified.ok) return new Response(verified.reason, { status: verified.status })

  // A token for the subscriber says nothing about the termbase on its own; the
  // subscription row is the whole authority for this read.
  if (subscriberProjectId) {
    if (!env.AQUILLA_PG) {
      return new Response("AQUILLA_PG not bound", { status: 500 })
    }
    const granted = await subscriptionGrantsTermbaseRead(env.AQUILLA_PG, {
      subscriberProjectId,
      termbaseProjectId: projectId,
    })
    if (!granted) return new Response("no termbase read access", { status: 403 })
  }

  const key = termAudioObjectKey(env, projectId, audioId)

  if (request.method === "GET") {
    const object = await env.SNAPSHOTS.get(key)
    if (!object) return new Response("not found", { status: 404 })
    return new Response(object.body, {
      status: 200,
      headers: {
        // Re-checked on the way out: never serve a stored type a browser would run.
        "Content-Type": safeAudioContentType(object.httpMetadata?.contentType),
        "X-Content-Type-Options": "nosniff",
        "Content-Length": String(object.size),
        // The name never changes what it plays, so the browser may keep it.
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    })
  }

  if (verified.claims.role < WRITE_ROLE_LEVEL) {
    return new Response("insufficient role", { status: 403 })
  }
  const declared = Number(request.headers.get("Content-Length") ?? "")
  if (Number.isFinite(declared) && declared > MAX_PRONUNCIATION_AUDIO_BYTES) {
    return new Response("clip too large", { status: 413 })
  }
  // The declared length is only a hint: a chunked upload declares none. So the
  // body is read with a running count and dropped the moment it passes the cap,
  // rather than buffered whole and measured afterwards.
  const body = await readCapped(request.body, MAX_PRONUNCIATION_AUDIO_BYTES)
  if (body === "too-large") return new Response("clip too large", { status: 413 })
  if (body.byteLength === 0) return new Response("empty clip", { status: 400 })
  if (await env.SNAPSHOTS.head(key)) {
    return new Response("a clip with this name exists", { status: 409 })
  }
  await env.SNAPSHOTS.put(key, body, {
    httpMetadata: { contentType: safeAudioContentType(request.headers.get("Content-Type")) },
  })
  return Response.json({ ok: true, audioId })
}
