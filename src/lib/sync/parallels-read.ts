// Typed fetch wrapper for the sync-worker parallel-passages route (AQU-2995).
//
//   POST /api/v1/projects/:projectId/parallels
//     { fileId, cellIds, targetLang }
//
// For each named cell of the file: the other cells in the project whose source
// is closest to it, with the project's translation of each. On a Bible book the
// parallels listed by UBS come first, then near-copies; after them, the verses that share the most distinctive wording.

import { syncWorkerHttpOrigin } from "./sync-worker-url"

export interface ParallelMatch {
  cellId: string
  fileId: string
  sourceText: string
  targetText: string
  validated: boolean
  /** Verse address of the match (`2SA 22:7`), when its source row has one. */
  canonicalRef: string | null
  /** 1 − normalized edit distance of the two sources. [0, 1]. */
  similarity: number
  /** How much of the verse's distinctive wording the match shares. [0, 1].
   *  Absent from a server that predates the ranking. */
  relevance?: number
  /** Where the shared wording is in `sourceText`: half-open ranges of its NFC
   *  form, in order. Absent from a server that predates them. */
  sharedSpans?: [number, number][]
  /** The UBS Parallel Passage Database names it as a parallel. It can still
   *  read quite differently; `similarity` says how alike the two are. */
  listed?: boolean
}

export interface ParallelsResponse {
  /** cellId → its parallels, best first. A cell with none is absent. */
  parallels: Record<string, ParallelMatch[]>
}

/** The server answers for at most this many cells per request. */
export const MAX_PARALLEL_CELLS = 500

export class ParallelsError extends Error {
  status: number
  constructor(status: number, body: string) {
    super(`parallels failed: HTTP ${status} — ${body.slice(0, 200)}`)
    this.status = status
    this.name = "ParallelsError"
  }
}

export interface FetchParallelsArgs {
  projectId: string
  fileId: string
  cellIds: readonly string[]
  jwt: string
  /** Lane tag (`activeLane`); `""` is the default lane. */
  targetLang?: string
  signal?: AbortSignal
}

export async function fetchParallels(args: FetchParallelsArgs): Promise<ParallelsResponse> {
  const res = await fetch(
    `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(args.projectId)}/parallels`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${args.jwt}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        fileId: args.fileId,
        cellIds: args.cellIds,
        targetLang: args.targetLang ?? "",
      }),
      signal: args.signal,
    },
  )
  if (!res.ok) throw new ParallelsError(res.status, await res.text().catch(() => ""))
  return (await res.json()) as ParallelsResponse
}
