// Phase 2c-gamma slim shim. The original cqrs-bridge.ts threaded the
// active project/file into Y.Doc-coupled writers (commitCellEdit, etc.).
// All those writers are gone in this build. What remains is a thin
// per-file sync-token fetcher and a workspace-scoped bridge identity
// (projectId / activeFileId / username) that callers still read for
// per-file rooms and event authorship. The actual writes flow through
// events-emit.ts now.

import {
  makeSyncTokenMinter,
  type ProjectBootstrap,
  type SyncTokenCallbacks,
  type SyncTokenMintOptions,
  type SyncTokenMintResult,
} from "./sync-token"

export interface CqrsOutboxBridge {
  projectId: string
  /** Active editor file — event payloads are scoped to this file. */
  activeFileId: string | null
  username: string
  /** The signed-in user's role level on this project (from the sync-token
   *  `onRole` callback, persisted as project.syncRole). Used by the emit layer
   *  to refuse events the user provably can't perform (mirrors the server's
   *  role gate) so a guaranteed-403 never enters the outbox. Null = unknown →
   *  fail open and let the server decide. */
  roleLevel?: number | null
  /**
   * AQU-2647: clearance for editing source text — the project role, or a
   * higher grant on any language lane. Used only for `source.cell.commit`
   * and `source.cell.visibility.set`. Absent falls back to `roleLevel`.
   */
  sourceTextAuthority?: number | null
  /**
   * AQU-2647: the source-text floor in force for this project (default
   * Maintainer). Absent while the role is known reads as Maintainer, so a
   * project lead does not queue an edit the server will refuse.
   */
  sourceTextFloor?: number | null
  /** AQU-2304: the org's configurable `file.create` floor for THIS project, as
   *  the project's settings response resolved it. The emit layer raises the
   *  static mirror's PROJECT_LEAD bar with it so a `file.create` the org has
   *  reserved for maintainers never enters the outbox. Null/absent = unknown
   *  (an older server, or the response not landed yet) → the static bar alone,
   *  and the server stays authoritative. */
  importMinRole?: number | null
  /** AQU-2682: the server's answer to "does this person's access cover every
   *  language of the project?" (GET .../source-audio-access), which storing
   *  source audio needs. Null = asked, not answered yet: refused, never an
   *  optimistic try that leaves lines with no audio. Absent = a caller that
   *  never asks; the role check alone applies and the server decides. */
  sourceAudioCoversEveryLanguage?: boolean | null
}

let bridge: CqrsOutboxBridge | null = null

export function setCqrsOutboxBridge(next: CqrsOutboxBridge | null): void {
  bridge = next
}

export function getCqrsOutboxBridge(): CqrsOutboxBridge | null {
  return bridge
}

/**
 * Per-file minter for one project that keeps the mint's HTTP status, so a
 * caller can tell a refused mint (403: removed from the project) from one
 * that could not reach the server. Caches a minter per file.
 */
export function buildFileScopedTokenMinter(
  getJwt: () => string | null,
  projectId: string,
  bootstrap: ProjectBootstrap = {},
  apiUrl?: string,
  callbacks: SyncTokenCallbacks = {},
): (fileId: string, opts?: SyncTokenMintOptions) => Promise<SyncTokenMintResult> {
  const cache = new Map<string, (opts?: SyncTokenMintOptions) => Promise<SyncTokenMintResult>>()
  return (fileId: string, opts?: SyncTokenMintOptions) => {
    let mint = cache.get(fileId)
    if (!mint) {
      mint = makeSyncTokenMinter(getJwt, projectId, fileId, bootstrap, apiUrl, callbacks)
      cache.set(fileId, mint)
    }
    return mint(opts)
  }
}

export function buildFileScopedTokenFetcher(
  getJwt: () => string | null,
  projectId: string,
  bootstrap: ProjectBootstrap = {},
  apiUrl?: string,
  callbacks: SyncTokenCallbacks = {},
): (fileId: string) => Promise<string | null> {
  const mint = buildFileScopedTokenMinter(getJwt, projectId, bootstrap, apiUrl, callbacks)
  return async (fileId: string) => (await mint(fileId)).token
}

/**
 * Project-AGNOSTIC token fetcher for the outbox flusher. The outbox is a
 * single global IndexedDB store that accumulates events from every project the
 * user touches; the flusher must mint a token scoped to each EVENT's own
 * project, not the workspace's currently-open project. Minting against the
 * active workspace projectId is what produced "403 token scoped to different
 * project" on events queued in another project — which then head-of-line
 * blocked the entire queue.
 *
 * Internally lazily builds (and caches) a per-project file-scoped fetcher.
 * `bootstrap` is intentionally omitted: re-registration only matters for the
 * project the user is actively in (handled by the workspace fetcher); every
 * other project already exists server-side by the time its events flush.
 */
export function buildProjectAwareTokenFetcher(
  getJwt: () => string | null,
  apiUrl?: string,
  callbacks: SyncTokenCallbacks = {},
): (projectId: string, fileId: string) => Promise<string | null> {
  const perProject = new Map<string, (fileId: string) => Promise<string | null>>()
  return (projectId: string, fileId: string) => {
    let forProject = perProject.get(projectId)
    if (!forProject) {
      forProject = buildFileScopedTokenFetcher(getJwt, projectId, {}, apiUrl, callbacks)
      perProject.set(projectId, forProject)
    }
    return forProject(fileId)
  }
}

/**
 * Status-preserving variant of buildProjectAwareTokenFetcher for the outbox
 * flusher. Returns `{ token, status }` so the flusher can quarantine-and-advance
 * on a permanent mint-403 instead of treating it as a transient blip and
 * head-of-line blocking the queue. Caches a per-(project,file) minter, same as
 * the string fetcher.
 */
export function buildProjectAwareMinter(
  getJwt: () => string | null,
  apiUrl?: string,
  callbacks: SyncTokenCallbacks = {},
): (
  projectId: string,
  fileId: string,
  opts?: SyncTokenMintOptions,
) => Promise<SyncTokenMintResult> {
  const perProject = new Map<
    string,
    (fileId: string, opts?: SyncTokenMintOptions) => Promise<SyncTokenMintResult>
  >()
  return (projectId: string, fileId: string, opts?: SyncTokenMintOptions) => {
    let forProject = perProject.get(projectId)
    if (!forProject) {
      const cache = new Map<
        string,
        (opts?: SyncTokenMintOptions) => Promise<SyncTokenMintResult>
      >()
      forProject = (fid: string, mintOpts?: SyncTokenMintOptions) => {
        let minter = cache.get(fid)
        if (!minter) {
          minter = makeSyncTokenMinter(getJwt, projectId, fid, {}, apiUrl, callbacks)
          cache.set(fid, minter)
        }
        // AQU-1788: the per-(project,file) minter owns the token cache, so a
        // forced re-mint has to reach THIS closure — rebuilding the minter
        // here instead would throw away nothing the caller can observe and
        // leave the flusher unable to pick up a lowered role.
        return minter(mintOpts)
      }
      perProject.set(projectId, forProject)
    }
    return forProject(fileId, opts)
  }
}
