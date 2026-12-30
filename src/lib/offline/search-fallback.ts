// When Find & Replace may answer from the downloaded copy instead of the
// server (desktop app; useWorkspaceSearch). The copy answers when the server
// could not be asked, never when it was asked and said no.

import { SyncTokenError, type SyncTokenMintResult } from "@/lib/sync/sync-token"
import type { SearchPage } from "@/lib/sync/search-read-types"
import { getOutboxChangeVersion, readOutboxBatch, type OutboxRecord } from "@/lib/sync/outbox"
import { listSessions } from "@/lib/frontier/session-store"
import { resolveOfflineStore } from "./offline-reads"
import { isProjectUnavailable } from "./project-access"
import { readProjectSnapshot, readProjectSettingsSnapshot } from "./project-snapshot"
import { tables } from "./schema"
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
  /**
   * Signed out: the name edits are written under now (Preferences, else the
   * project's). Unset signed in.
   */
  localAuthor?: string | null
}

/**
 * The last full read of one owner's outbox, kept until the outbox changes: the
 * search runs on every keystroke, and a device that has been offline a while
 * holds thousands of records. Only a read that saw no write while it ran is
 * kept (its version is the one it started at).
 */
let outboxRead: { ownerKey: string | null; version: number; records: Promise<OutboxRecord[]> } | null = null

function ownerOutbox(ownerKey: string | null): Promise<OutboxRecord[]> {
  const version = getOutboxChangeVersion()
  if (outboxRead && outboxRead.ownerKey === ownerKey && outboxRead.version === version) return outboxRead.records
  const read = { ownerKey, version, records: readOutboxBatch(Number.POSITIVE_INFINITY, { ownerKey }) }
  outboxRead = read
  // A failed read is not kept: the next search tries again.
  read.records.catch(() => {
    if (outboxRead === read) outboxRead = null
  })
  return read.records
}

/**
 * This account's outbox events for the project, as the search lays them.
 * The owner is passed, never left to the outbox's published owner: until that
 * is hydrated the outbox admits every account's records. Throws when the
 * outbox cannot be read: the search then gives no answer rather than one that
 * finds offline-edited cells by their old text.
 */
async function projectOutbox(projectId: string, ownerKey: string | null): Promise<PendingEvent[]> {
  const records = await ownerOutbox(ownerKey)
  const out: PendingEvent[] = []
  for (const r of records) {
    if (r.event.projectId !== projectId) continue
    out.push({
      id: r.event.id,
      parentId: r.event.parentId,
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
 * the author name each edit was written under.
 *
 * Signed in, that is the session's username. The flusher sends every queued
 * row with this session's token, and the server accepts a row exactly when
 * its author is the token's username, whichever server the row was first
 * written for: so a row under this username is one that lands as this
 * account's, and is laid here as it will be online.
 *
 * Signed out, it is the name of the moment, which can change between the edit
 * and the search: a row counts when it is under the current name, or under no
 * stored account's username. One under another account's name is that
 * account's, unless it is also the current name.
 */
async function ownAuthorTest(account: SearchAccount): Promise<(author: string) => boolean> {
  const { username, localAuthor } = account
  if (username !== null) return (author) => author === username
  const accounts = new Set((await listSessions()).map((s) => s.username))
  return (author) => author === localAuthor || !accounts.has(author)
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
    if (stale?.() || isProjectUnavailable(projectId)) return null
    // The device-wide "ready" flag alone says nothing about who downloaded
    // this text. Check the owner after the asynchronous reads, just before
    // scanning. Local mode cannot borrow a signed-in user's download.
    if (account.username === null) {
      const project = store.query(tables.projects.select().where({ id: projectId }).first())
      if (project?.snapshot || project?.settings) return null
      return searchOfflineProject(store, projectId, q, { ...opts, outbox, isOwnAuthor })
    }
    const project = readProjectSnapshot(store, projectId, account.username)
    if (!project || project.archivedAt || project.isActive === false) return null
    const settings = readProjectSettingsSnapshot(store, projectId, account.username)
    const files = project.files?.map((file) => file.id)
    const tags = settings?.lanes
      ?.filter((lane) => lane.role === "target" && !lane.archivedAt)
      .map((lane) => lane.legacyTag ?? "")
    return searchOfflineProject(store, projectId, q, {
      ...opts, outbox, isOwnAuthor,
      allowedFileIds: files && new Set(files),
      allowedTargetTags: new Set(tags ?? [""]),
    })
  }
}

/**
 * The server answered on purpose and said no: the token or the member was
 * refused, a lane is walled off, the query is invalid. The downloaded copy
 * must not answer in its place: it may hold lanes the server now refuses,
 * and Replace would build writes from them. Timeouts and rate limits are not
 * refusals.
 *
 * Nor is a 5xx: it is no answer, like an unreachable server. For a downloaded
 * project the editor shows the copy online too (useCells reads it, not the
 * server), so search answering from it shows the text the editor shows,
 * where the server's failure would show an empty panel over it.
 */
export function isServerRefusal(err: unknown): boolean {
  if (err instanceof NoTokenError) return true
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
 * No token from a bare `getToken`, which cannot say why: it may be a refusal,
 * so the copy does not answer, as online no token gives no results.
 */
export class NoTokenError extends Error {
  constructor() {
    super("no sync token")
    this.name = "NoTokenError"
  }
}

/**
 * A sync token for `fileId`, or null when none could be had. With a minter
 * that keeps the mint's status, a refused mint (403 after removal from the
 * project) throws a {@link SyncTokenError}, which {@link isServerRefusal}
 * reads as a refusal — so it does not fall through to the downloaded copy the
 * way an unreachable server does. A bare `getToken` cannot tell them apart.
 *
 * A 401 (session expired) is not a refusal: it gives null, so the copy answers.
 *
 * With only a bare `getToken`, a null cannot be told from a refusal, so it
 * throws {@link NoTokenError} rather than letting the copy answer: online,
 * no token gives no results, and so it does here.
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
  const token = getToken ? await getToken(fileId) : null
  if (token === null) throw new NoTokenError()
  return token
}
