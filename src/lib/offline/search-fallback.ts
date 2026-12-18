// When Find & Replace may answer from the downloaded copy instead of the
// server (desktop app; useWorkspaceSearch). The copy answers when the server
// could not be asked, never when it was asked and said no.

import { SyncTokenError, type SyncTokenMintResult } from "@/lib/sync/sync-token"
import type { SearchPage } from "@/lib/sync/search-read-types"
import { readOutboxBatch } from "@/lib/sync/outbox"
import { listSessions } from "@/lib/frontier/session-store"
import { resolveOfflineStore } from "./offline-reads"
import { searchOfflineProject, type OfflineSearchOptions, type PendingEvent } from "./offline-search"

/**
 * Searches the downloaded copy. Resolves null when `stale()` says the search
 * was superseded while the outbox was read: the scan is the costly part.
 */
export type OfflineSearchRun = (
  q: string,
  opts: Omit<OfflineSearchOptions, "outbox" | "isOwnAuthor">,
  stale?: () => boolean,
) => Promise<SearchPage | null>

/**
 * Whose unsent edits the search lays over the copy. One device keeps one
 * outbox and one offline store for every account signed in on it, so both
 * hold other accounts' edits.
 */
export interface SearchAccount {
  /** The outbox owner: the session's `sessionKey`, null signed out (local mode). */
  ownerKey: string | null
  /** The signed-in username, null signed out. */
  username: string | null
}

/**
 * This account's outbox events for the project, as the search lays them.
 * The owner is passed, never left to the outbox's published owner: until that
 * is hydrated the outbox admits every account's records. Throws when the
 * outbox cannot be read: the search then gives no answer rather than one that
 * finds offline-edited cells by their old text.
 */
async function projectOutbox(projectId: string, ownerKey: string | null): Promise<PendingEvent[]> {
  const records = await readOutboxBatch(Number.POSITIVE_INFINITY, { ownerKey })
  const out: PendingEvent[] = []
  for (const r of records) {
    if (r.event.projectId !== projectId) continue
    out.push({
      id: r.event.id,
      fileId: r.event.fileId,
      cellId: r.event.cellId,
      kind: r.event.kind,
      payload: r.event.payload,
      status: r.status,
      clientTs: r.event.clientTs,
    })
  }
  return out
}

/**
 * Which rows of the store's queue are this account's. The queue keeps only
 * the author name each edit was written under. Signed in, that is the
 * session's username. Signed out, it is the Preferences name of the moment,
 * which can change between the edit and the search: every row then counts
 * except those written under a stored account's username.
 */
async function ownAuthorTest(account: SearchAccount): Promise<(author: string) => boolean> {
  const { username } = account
  if (username !== null) return (author) => author === username
  const accounts = new Set((await listSessions()).map((s) => s.username))
  return (author) => !accounts.has(author)
}

/**
 * A runner over the project's downloaded copy, or null when there is none to
 * search (no copy, not the desktop app, a store shutting down) or the account
 * is not known yet (its pending edits could not be told from another
 * account's). It lays the IndexedDB outbox over the copy as well as the
 * store's own queue: many offline edits wait there (offline-search.ts).
 */
export function offlineSearchRunner(
  offlineStore: Parameters<typeof resolveOfflineStore>[0],
  projectId: string,
  account: SearchAccount | undefined,
): OfflineSearchRun | null {
  if (!account) return null
  let local: ReturnType<typeof resolveOfflineStore>
  try {
    local = resolveOfflineStore(offlineStore, projectId)
  } catch (err) {
    // A store shutting down (or broken) is no copy to search.
    console.warn("[useWorkspaceSearch] offline copy unavailable:", err)
    return null
  }
  if (!local) return null
  const store = local
  return async (q, opts, stale) => {
    const [outbox, isOwnAuthor] = await Promise.all([projectOutbox(projectId, account.ownerKey), ownAuthorTest(account)])
    if (stale?.()) return null
    return searchOfflineProject(store, projectId, q, { ...opts, outbox, isOwnAuthor })
  }
}

/**
 * The server answered on purpose and said no: the token or the member was
 * refused, a lane is walled off, the query is invalid. The downloaded copy
 * must not answer in its place: it may hold lanes the server now refuses,
 * and Replace would build writes from them. Timeouts and rate limits are not
 * refusals.
 */
export function isServerRefusal(err: unknown): boolean {
  const status = err instanceof Error ? (err as Error & { status?: unknown }).status : undefined
  return isRefusalStatus(status)
}

/**
 * A 401 is not a refusal either: it says the session expired (or its cached
 * token did), not that the project was taken away, and the desktop app reads
 * the downloaded copy with an expired session everywhere else. That holds for
 * a 401 from the token mint and from the search itself alike.
 */
function isRefusalStatus(status: unknown): boolean {
  return (
    typeof status === "number" && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429
  )
}

export type TokenMinter = (fileId: string) => Promise<SyncTokenMintResult>

/**
 * A sync token for `fileId`, or null when none could be had. With a minter
 * that keeps the mint's status, a refused mint (403 after removal from the
 * project) throws a {@link SyncTokenError}, which {@link isServerRefusal}
 * reads as a refusal — so it does not fall through to the downloaded copy the
 * way an unreachable server does. A bare `getToken` cannot tell them apart.
 *
 * A 401 (session expired) is not a refusal: it gives null, so the copy answers.
 */
export async function tokenOrRefusal(
  fileId: string,
  mintToken: TokenMinter | undefined,
  getToken: ((fileId: string) => Promise<string | null>) | undefined,
): Promise<string | null> {
  if (mintToken) {
    const minted = await mintToken(fileId)
    if (minted.token) return minted.token
    if (isRefusalStatus(minted.status)) {
      throw new SyncTokenError(minted.status as number, "sync-token mint refused")
    }
    return null
  }
  return getToken ? getToken(fileId) : null
}
