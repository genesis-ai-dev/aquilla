// When Find & Replace may answer from the downloaded copy instead of the
// server (desktop app; useWorkspaceSearch). The copy answers when the server
// could not be asked, never when it was asked and said no.

import { SyncTokenError, type SyncTokenMintResult } from "@/lib/sync/sync-token"
import type { SearchPage } from "@/lib/sync/search-read-types"
import { resolveOfflineStore } from "./offline-reads"
import { searchOfflineProject, type OfflineSearchOptions } from "./offline-search"

/**
 * A runner over the project's downloaded copy, or null when there is none to
 * search (no copy, not the desktop app, or a store shutting down).
 */
export function offlineSearchRunner(
  offlineStore: Parameters<typeof resolveOfflineStore>[0],
  projectId: string,
): ((q: string, opts: OfflineSearchOptions) => SearchPage) | null {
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
  return (q, opts) => searchOfflineProject(store, projectId, q, opts)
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

function isRefusalStatus(status: unknown): boolean {
  return typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429
}

export type TokenMinter = (fileId: string) => Promise<SyncTokenMintResult>

/**
 * A sync token for `fileId`, or null when none could be had. With a minter
 * that keeps the mint's status, a refused mint (403 after removal from the
 * project, 401) throws a {@link SyncTokenError}, which {@link isServerRefusal}
 * reads as a refusal — so it does not fall through to the downloaded copy the
 * way an unreachable server does. A bare `getToken` cannot tell them apart.
 */
export async function tokenOrRefusal(
  fileId: string,
  mintToken: TokenMinter | undefined,
  getToken: ((fileId: string) => Promise<string | null>) | undefined,
): Promise<string | null> {
  if (mintToken) {
    const minted = await mintToken(fileId)
    if (minted.token) return minted.token
    if (isRefusalStatus(minted.status)) throw new SyncTokenError(minted.status as number, "sync-token mint refused")
    return null
  }
  return getToken ? getToken(fileId) : null
}
