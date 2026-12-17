import { syncWorkerHttpOrigin } from "@/lib/sync/sync-worker-url"
import { fetchSyncToken } from "@/lib/sync/sync-token"

export interface PublishedBible {
  token: string
  name: string
  fileId: string
  fileName: string
  startBook: string
  startChapter: number
}

async function publishedRequest<T>(jwt: string, projectId: string, path: string, body?: unknown): Promise<T> {
  const { token } = await fetchSyncToken(jwt, projectId, "any")
  const response = await fetch(`${syncWorkerHttpOrigin()}/published${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const result = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`)
  return result
}

export const listPublished = (jwt: string, projectId: string) =>
  publishedRequest<{ published: PublishedBible[]; languages: Array<{ laneId: string; name: string }> }>(
    jwt, projectId, `?projectId=${encodeURIComponent(projectId)}`)
export const publishFile = (jwt: string, projectId: string, data: { fileId: string; laneId: string; name: string }) =>
  publishedRequest<PublishedBible>(jwt, projectId, "", { projectId, ...data })
export const stopPublishing = (jwt: string, projectId: string, token: string) =>
  publishedRequest<{ revoked: true }>(jwt, projectId, `/${token}/revoke`, {})

/** Seed Bible ignores `translation` unless a book and a chapter come with it. */
export function seedBibleUrl(bible: Pick<PublishedBible, "token" | "startBook" | "startChapter">, syncOrigin = syncWorkerHttpOrigin()): string {
  const params = new URLSearchParams({
    translation: `${syncOrigin}/published/${bible.token}/api/available_translations.json`,
    book: bible.startBook,
    chapter: String(bible.startChapter),
  })
  return `https://seedbible.org/?${params.toString()}`
}
