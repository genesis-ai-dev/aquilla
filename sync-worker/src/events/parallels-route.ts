// AQU-2995 parallel-passages read route.
//
//   POST /api/v1/projects/:projectId/parallels
//     { "fileId": "<file>", "cellIds": ["<cell>", …], "targetLang": "<lane>" }
//
// For each named cell of `fileId`, the other cells in the project whose
// source says nearly the same thing, with the project's translation of each.
// The editor uses it to say "this verse has a parallel, and here is what the
// team already decided there".
//
// POST because a chapter names up to MAX_CELLS cells; it reads only.
//
// Auth: sync-token JWT scoped to `projectId`. Viewer (100)+.
//
// Corpus: the same one example retrieval uses (`loadCorpus`, AD-9/AD-13), with
// no validation restriction — an untranslated or unreviewed parallel is still
// a parallel, and the client decides what to say about it. The lane read wall
// applies as it does to branching search (AQU-730).

import { verifyTokenForProject } from "../auth"
import { canReadRequestedLane, visibleLanesForRead } from "./lane-read-wall"
import { loadCorpus } from "../lib/branching-search/corpus"
import { findParallels, PARALLEL_DEFAULTS, type ParallelMatch } from "../lib/parallels/find-parallels"

export interface ParallelsEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  LANE_READ_WALL?: string
  SNAPSHOTS?: R2Bucket
}

const PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/parallels$/

/** One request answers for at most this many cells; the client sends a long
 *  file in several requests. */
export const MAX_PARALLEL_CELLS = 500

export interface ParallelsResponse {
  /** cellId → its parallels, best first. A cell with none is absent. */
  parallels: Record<string, ParallelMatch[]>
}

export async function handleParallelsRequest(
  request: Request,
  env: ParallelsEnv,
): Promise<Response | null> {
  const url = new URL(request.url)
  const match = url.pathname.match(PATH_RE)
  if (!match) return null
  if (request.method !== "POST") return null

  if (!env.SYNC_SECRET_KEY) {
    return new Response("SYNC_SECRET_KEY not configured", { status: 500 })
  }
  if (!env.AQUILLA_PG) {
    return new Response("AQUILLA_PG binding not configured", { status: 500 })
  }

  const projectId = decodeURIComponent(match[1])

  const authHeader = request.headers.get("Authorization") ?? ""
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null
  if (!token) return new Response("missing Authorization header", { status: 401 })
  const auth = await verifyTokenForProject(token, projectId, env.SYNC_SECRET_KEY)
  if (!auth.ok) return new Response(auth.reason, { status: auth.status })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return new Response("invalid JSON body", { status: 400 })
  }
  const input = (body ?? {}) as { fileId?: unknown; cellIds?: unknown; targetLang?: unknown }
  if (typeof input.fileId !== "string" || input.fileId === "") {
    return new Response("missing fileId", { status: 400 })
  }
  if (!Array.isArray(input.cellIds) || input.cellIds.some((id) => typeof id !== "string")) {
    return new Response("cellIds must be an array of strings", { status: 400 })
  }
  if (input.cellIds.length > MAX_PARALLEL_CELLS) {
    return new Response(`at most ${MAX_PARALLEL_CELLS} cellIds per request`, { status: 400 })
  }
  const fileId = input.fileId
  const cellIds = [...new Set(input.cellIds as string[])]
  const targetLang = typeof input.targetLang === "string" ? input.targetLang : ""

  const empty: ParallelsResponse = { parallels: {} }
  if (cellIds.length === 0) return Response.json(empty)

  const visibleLanes = visibleLanesForRead(env.LANE_READ_WALL, auth.claims)
  if (!(await canReadRequestedLane(env.AQUILLA_PG, projectId, visibleLanes, targetLang))) {
    return Response.json(empty)
  }

  let corpus
  try {
    corpus = await loadCorpus(env, { projectId, targetLang })
  } catch (err) {
    console.error("parallels corpus load failed:", err instanceof Error ? err.message : String(err))
    return new Response("corpus load failed", { status: 500 })
  }

  const found = findParallels(
    corpus.cells,
    cellIds.map((cellId) => ({ fileId, cellId })),
    PARALLEL_DEFAULTS,
  )
  const parallels: ParallelsResponse["parallels"] = {}
  for (const [cellId, matches] of found) parallels[cellId] = matches
  return Response.json({ parallels } satisfies ParallelsResponse)
}
