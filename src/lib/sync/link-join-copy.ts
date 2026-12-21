// AQU-2549 — "Join into my existing file".
//
// A project can hold a mirrored copy of a source file it had already imported
// on its own (a whole-project link brings a matching new file in as a copy, a
// replace was left off, or the duplicate is older than the replace). Joining
// gives the project's own file the source project's text, keeping its
// translations and validations, and sends the copy to Recently deleted.
//
// The server lists the copies (auth-worker `GET /link-source/copies`) because
// a copy is known by the mirror's file identity, never by name; it records the
// join (`POST /link-source/join`) and the mirror sync performs it.
//
// Kept out of `archive.ts` and `link-source-preview.ts` for the reason
// link-file-match.ts gives: component tests stub those wholesale.

import { UserError } from "../errors/user-error"
import { FRONTIER_API_URL } from "./sync-token"
import type { LinkFileMatch } from "./link-file-match"
import { fetchWithTimeout, type FetchTimeoutOptions } from "./fetch-timeout"

export interface LinkedFileCopy {
  /** The copy's id in this project. */
  fileId: string
  name: string
  /** The source project's file it mirrors. */
  upstreamFileId: string
  /** Someone translated on the copy itself: it cannot be joined. */
  translated: boolean
  /** This project's own file with the same name, when exactly one has it. */
  suggestedFileId?: string
}

export interface LinkedFileCopies {
  copies: LinkedFileCopy[]
  /** This project's own files a copy can be joined into. */
  ownFiles: Array<{ id: string; name: string }>
}

/** AQU-2836: the two lists are reads: 20 s, tried again after 1 and 3 s. */
const READ_LIMITS: FetchTimeoutOptions = { totalMs: 20_000, retryDelaysMs: [1_000, 3_000] }
/** The join is recorded once and the sync does the work in rounds, so its
 *  answer can take a while; not retried (the dialog's Retry is the person's). */
const JOIN_LIMITS: FetchTimeoutOptions = { stallMs: 60_000, totalMs: 120_000 }

function headers(jwt: string): Record<string, string> {
  return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` }
}

export async function fetchLinkedFileCopies(
  jwt: string,
  projectId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<LinkedFileCopies> {
  const res = await fetchWithTimeout(
    `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/link-source/copies`,
    { headers: headers(jwt) },
    READ_LIMITS,
  )
  if (!res.ok) throw new UserError(res.status, await res.text().catch(() => ""), "project")
  const body = (await res.json()) as Partial<LinkedFileCopies>
  return { copies: body.copies ?? [], ownFiles: body.ownFiles ?? [] }
}

/**
 * AQU-2549: this project's files a replace from `sourceProjectId` may follow
 * into, as the server decides it (the rule the link request is refused by), so
 * the first link's picker never offers a copy an earlier link made.
 */
export async function fetchReplaceTargets(
  jwt: string,
  projectId: string,
  sourceProjectId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<Array<{ id: string; name: string }>> {
  const res = await fetchWithTimeout(
    `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/link-source/replace-targets?sourceProjectId=${encodeURIComponent(sourceProjectId)}`,
    { headers: headers(jwt) },
    READ_LIMITS,
  )
  if (!res.ok) throw new UserError(res.status, await res.text().catch(() => ""), "project")
  const body = (await res.json()) as { ownFiles?: Array<{ id: string; name: string }> }
  return body.ownFiles ?? []
}

export interface JoinLinkedCopyResult {
  match: LinkFileMatch
  /** False while the sync is still joining a big file. */
  complete: boolean
}

export async function joinLinkedCopy(
  jwt: string,
  projectId: string,
  copyFileId: string,
  fileId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<JoinLinkedCopyResult> {
  const res = await fetchWithTimeout(
    `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/link-source/join`,
    { method: "POST", headers: headers(jwt), body: JSON.stringify({ copyFileId, fileId }) },
    // Small body: sent by fetch, its answer timed on stall (useXhr off).
    { ...JOIN_LIMITS, useXhr: false },
  )
  if (!res.ok) throw new UserError(res.status, await res.text().catch(() => ""), "project")
  return (await res.json()) as JoinLinkedCopyResult
}
