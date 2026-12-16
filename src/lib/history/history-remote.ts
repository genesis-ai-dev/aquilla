/**
 * The server's copy of a person's history for one project: what lets the
 * history follow them to another computer or browser. (Decision 11.)
 *
 *   GET /api/v2/projects/:projectId/edit-history?since=<revision>
 *   PUT /api/v2/projects/:projectId/edit-history   { baseRevision, history }
 *
 * (auth-worker/src/routes/edit-history.ts.) The server keeps one row per
 * (project, person) with a revision number; a write names the revision it was
 * built on and is refused with 409 and the current copy when another device
 * wrote first, so the caller merges and tries again (history-merge.ts).
 *
 * Every helper answers null on a network error or a refusal other than the
 * conflict: the history then simply stays on this device until the next try.
 * AQU-2836: each request gives up when nothing moves for 20 s (a stalled
 * hotspot left the push in flight, and every later one queued behind it), or
 * after 10 minutes in all. A push can be over a megabyte: on a slow link it is
 * still moving, so it is never cut off at a fixed time.
 */
import { AUTH_API_URL } from "@/lib/sync/sync-token"
import { fetchWithTimeout, type FetchTimeoutOptions } from "@/lib/sync/fetch-timeout"
import { normalizeHistoryDoc, type HistoryDoc } from "./history-merge"

const HISTORY_REQUEST_LIMITS: FetchTimeoutOptions = { stallMs: 20_000, totalMs: 10 * 60_000 }

export type RemoteRead =
  | { kind: "unchanged"; revision: number }
  | { kind: "copy"; revision: number; history: HistoryDoc | null }

export type RemoteWrite =
  | { kind: "saved"; revision: number }
  | { kind: "conflict"; revision: number; history: HistoryDoc | null }
  // Larger than the server keeps (413): sending it again is no use.
  | { kind: "tooLarge" }

export interface HistoryRemote {
  read(projectId: string, since: number | null): Promise<RemoteRead | null>
  write(projectId: string, baseRevision: number, history: HistoryDoc): Promise<RemoteWrite | null>
}

const url = (projectId: string) => `${AUTH_API_URL}/api/v2/projects/${encodeURIComponent(projectId)}/edit-history`

/** The server copy through the identity worker, signed with the person's session. */
export function httpHistoryRemote(getJwt: () => string | null): HistoryRemote {
  const headers = (jwt: string): HeadersInit => ({ "Content-Type": "application/json", Authorization: `Bearer ${jwt}` })
  return {
    async read(projectId, since) {
      const jwt = getJwt()
      if (!jwt) return null
      try {
        const res = await fetchWithTimeout(`${url(projectId)}${since != null ? `?since=${since}` : ""}`, { headers: headers(jwt) }, HISTORY_REQUEST_LIMITS)
        if (!res.ok) return null
        const body = (await res.json()) as { revision?: number; unchanged?: boolean; history?: unknown }
        if (typeof body.revision !== "number") return null
        if (body.unchanged) return { kind: "unchanged", revision: body.revision }
        return { kind: "copy", revision: body.revision, history: body.history ? normalizeHistoryDoc(body.history) : null }
      } catch {
        return null
      }
    },
    async write(projectId, baseRevision, history) {
      const jwt = getJwt()
      if (!jwt) return null
      try {
        // The write is conditional on its revision, so a lost answer costs at
        // most a 409 and a merge on the next try; it is not retried here.
        const res = await fetchWithTimeout(url(projectId), {
          method: "PUT",
          headers: headers(jwt),
          body: JSON.stringify({ baseRevision, history }),
        }, HISTORY_REQUEST_LIMITS)
        if (res.status === 413) return { kind: "tooLarge" }
        const body = (await res.json().catch(() => null)) as { revision?: number; history?: unknown } | null
        if (res.status === 409 && typeof body?.revision === "number") {
          return { kind: "conflict", revision: body.revision, history: body.history ? normalizeHistoryDoc(body.history) : null }
        }
        if (!res.ok || typeof body?.revision !== "number") return null
        return { kind: "saved", revision: body.revision }
      } catch {
        return null
      }
    },
  }
}
