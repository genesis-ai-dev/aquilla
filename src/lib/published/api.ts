import { syncWorkerHttpOrigin } from "@/lib/sync/sync-worker-url"
import { fetchSyncToken } from "@/lib/sync/sync-token"
import type { LicenceId } from "./licences"
import { ServerMessageError } from "@/lib/errors/localized-error"

export interface PublishedBible {
  token: string
  name: string
  selection: string[] | null
  reviewEnabled?: boolean
  startBook: string
  startChapter: number
  approvedOnly: boolean
  license: LicenceId | null
}

async function publishedRequest<T>(jwt: string, projectId: string, path: string, body?: unknown): Promise<T> {
  const { token } = await fetchSyncToken(jwt, projectId, "any")
  const response = await fetch(`${syncWorkerHttpOrigin()}/published${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const result = await response.json() as T & { error?: string }
  if (!response.ok) throw new ServerMessageError(result.error ?? `HTTP ${response.status}`, response.status)
  return result
}

export const listPublished = (jwt: string, projectId: string) =>
  publishedRequest<{ files: Array<{ fileId: string; name: string }>; published: PublishedBible[]; languages: Array<{ laneId: string; name: string }> }>(
    jwt, projectId, `?projectId=${encodeURIComponent(projectId)}`)
export const publishFile = (jwt: string, projectId: string, data: { selection: string[] | null; laneId: string; name: string; approvedOnly: boolean; license: LicenceId | null }) =>
  publishedRequest<PublishedBible>(jwt, projectId, "", { projectId, ...data })
export const stopPublishing = (jwt: string, projectId: string, token: string) =>
  publishedRequest<{ revoked: true }>(jwt, projectId, `/${token}/revoke`, {})

/** Seed Bible ignores `translation` unless a book and a chapter come with it. */
export function seedBibleUrl(bible: Pick<PublishedBible, "token" | "startBook" | "startChapter">, syncOrigin = syncWorkerHttpOrigin(), reviewKey?: string): string {
  const params = new URLSearchParams({
    translation: `${syncOrigin}/published/${bible.token}/api/available_translations.json`,
    book: bible.startBook,
    chapter: String(bible.startChapter),
  })
  if (reviewKey) params.set("annotationRecordKey", reviewKey)
  return `https://seedbible.org/?${params.toString()}`
}

export const upgradeBible = (jwt: string, project: string, token: string) =>
  publishedRequest(jwt, project, "/" + token + "/upgrade", {})

export async function reviewUrl(jwt: string, project: string, bible: PublishedBible, recordKey?: string) {
  const { key } = await publishedRequest<{ key: string }>(jwt, project, "/" + bible.token + "/review", { key: recordKey })
  return seedBibleUrl(bible, undefined, key)
}

export interface SharedNote {
  id: string
  fileId: string
  cellId: string
  ref: string
  html: string
  replyTo: string | null
}

export const fetchNotes = (jwt: string, project: string, token: string) =>
  publishedRequest<SharedNote[]>(jwt, project, "/" + token + "/notes", {})

interface Load { book: string; chapter: number; verses: string; loads: string | number }

export function summarizeLoads(rows: Load[]) {
  let chapters = 0
  let delivered = 0
  const verses = new Map<string, number>()
  for (const row of rows) {
    const count = Number(row.loads)
    chapters += count
    for (const number of JSON.parse(row.verses) as number[]) {
      const ref = row.book + " " + row.chapter + ":" + number
      verses.set(ref, (verses.get(ref) ?? 0) + count)
      delivered += count
    }
  }
  return { chapters, delivered, verses: [...verses].sort((a, b) => b[1] - a[1]) }
}

export async function fetchLoads(jwt: string, project: string, token: string) {
  return summarizeLoads(await publishedRequest<Load[]>(jwt, project, "/" + token + "/loads"))
}
