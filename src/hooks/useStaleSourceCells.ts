// Phase 5 / AD-9. Fetches the set of cell ids whose source has advanced
// since the translator's last commit (the AD-9 pointer-comparison query
// run server-side). Extended AQU-476 §6/§7: also surfaces tombstoned cell
// ids + the link-level `behindSeq` probe, and fires the mirror sync
// lazy-pull trigger (POST /link/sync, fire-and-forget) alongside the
// stale-source fetch — the cheap place to catch a dormant live-linked
// project up when its file is opened.
//
// Returns a Set for O(1) membership; consumers (`StaleSourceIndicator`,
// future cell-row integration) call `.has(cellId)` per cell.
//
// `revalidate()` lets parents trigger a refetch after a known mutation
// (e.g. a target commit, or an upstream source edit that we observed).
// The 2c-β editor rewrite will wire this into the cell-row render path;
// for Phase 5 we expose the hook and the indicator component but defer
// per-cell wiring until 2c-β lands.

import { useCallback, useEffect, useRef, useState } from "react"
import {
  fetchStaleSourceResponse,
  StaleSourceError,
} from "@/lib/sync/stale-source-read"
import type { BehindSeq } from "@/lib/sync/stale-source-read-types"
import { syncWorkerHttpOrigin } from "@/lib/sync/sync-worker-url"
import { subscribeWindowRegainedFocus } from "@/lib/sync/window-focus-revalidate"

const EMPTY: ReadonlySet<string> = new Set()

export interface UseStaleSourceCellsOptions {
  projectId: string | null
  fileId: string | null
  /** Mints a sync-token JWT scoped to (projectId, fileId). Same shape
   *  as `useCells` so callers reuse a single token fetcher. */
  getToken?: (fileId: string) => Promise<string | null>
  /** Disable the fetch (e.g. before identity loads). */
  enabled?: boolean
  /**
   * The lazy-pull sync gave this project's linked cells their import envelope
   * (sync-worker link-envelope.ts — copies mirrored before the link carried
   * one). The open file was read before that sync finished, so its cells are
   * still the envelope-less ones: an IDML export of them stops on "no supported
   * IDML v2 locator" until they are read again. Called once the sync settles.
   */
  onEnvelopesRepaired?: () => void
  /**
   * The lazy-pull sync actually mirrored new files or cells (`filesMirrored > 0`
   * or `cellsMirrored > 0`). Never called when the sync was idle — lets the
   * workspace refresh the file list / open file without adding any extra reads
   * on normal (caught-up) file opens or focus returns.
   */
  onMirrorSynced?: (change: { filesMirrored: number; cellsMirrored: number; touchedFileIds?: string[] }) => void
}

export interface UseStaleSourceCellsResult {
  /** Membership set of cell ids whose source has advanced since commit. */
  staleCellIds: ReadonlySet<string>
  /** AQU-476: membership set of cell ids whose upstream source was deleted. */
  tombstonedCellIds: ReadonlySet<string>
  /**
   * AQU-477: membership set of cell ids whose ANCESTRY is stale (design
   * spec §6's inherited-staleness walk) — distinct from `staleCellIds`
   * (direct, single-hop). Renders as a second, visually distinct badge
   * tone in `StaleSourceIndicator`.
   */
  upstreamStaleCellIds: ReadonlySet<string>
  /** AQU-476: link-level "you have unmirrored upstream changes" probe. */
  behindSeq: BehindSeq | null
  /** AQU-477: link-level "an ancestor further upstream is behind ITS
   *  upstream" signal (§6 step 3) — banner-level, not per-cell. */
  ancestorBehind: boolean
  isLoading: boolean
  isError: boolean
  /** Project/file key for the most recent successful authoritative read. */
  lastSuccessfulFetchKey: string | null
  /** Manual refetch — call after target commits or known upstream edits.
   *  Also fires the lazy-pull mirror sync. */
  revalidate: () => void
  /** AQU-1545: re-read staleness only, firing no sync — for a caller that runs
   *  the sync itself (the `link.upstream-changed` push handler). A second
   *  trigger per frame is not free: the server answers a sync requested while
   *  one runs with another fold, so the extra trigger ran the real fold and
   *  left the handler's own sync an empty one behind it. */
  refetch: () => void
  /** QA-BUG-2: awaits POST /link/sync, THEN revalidates staleness. Callers
   *  that also need the mirrored cell TEXT to refresh (not just the
   *  staleness badge) should revalidate cells after this resolves too — see
   *  ProjectWorkspace's `link.upstream-changed` handler. Resolves true when the
   *  sync request succeeded, false when it could not run or failed. */
  syncNow: () => Promise<boolean>
}

// SWARM-TODO(AQU-476): verify the lazy-pull trigger end to end — create
// project A (import a small USFM), create project B linked live to A via
// POST /api/v2/projects/:B/link-source { sourceProjectId: A, mode: 'live' },
// open a file in B in the app (or call useStaleSourceCells directly) and
// confirm (via network tab / a DB read) that
// POST /api/v1/projects/:B/link/sync fires and B's source cells populate.

// SWARM-TODO(AQU-477): verify the target-consumption chain + inherited
// staleness end to end in the real dev stack (no UI exists yet to CREATE
// the link with consumes='target'/gate — use the API directly per AQU-476's
// TODO above, extended one hop):
//   1. Create project A (English) — import a small USFM/VTT with 2+ cells,
//      at least one with startMs/endMs (a timed VTT cell) and a cast label
//      (cast.assign) so the merge's structural fields are exercised.
//   2. Create project B (French), POST /api/v2/projects/:B/link-source
//      { sourceProjectId: A, mode: 'live', consumes: 'source' }.
//   3. Open B in the app, translate + validate (reviewer role) both cells.
//   4. Create project C (Chaluba), POST /api/v2/projects/:C/link-source
//      { sourceProjectId: B, mode: 'live', consumes: 'target', gate: 'validated' }.
//   5. Open C in the app — confirm C's source lane shows B's validated
//      French text, with the timed cell's startMs/endMs and cast label
//      carried over from A's structure (§2 merge). Translate + validate one
//      cell in C.
//   6. Edit the English text of ONE cell in A (as project-lead/importer).
//      Do NOT touch B at all (leave it dormant).
//   7. Reload C (or open the file) — confirm the EDITED cell's row shows the
//      violet/dotted StaleSourceIndicator (upstreamStaleCellIds), NOT the
//      amber one, and that the OTHER (untouched) cell shows no flag at all.
//   8. In B, re-translate + re-validate the edited cell; reload C — confirm
//      the flag flips from violet to amber (C's mirror advanced; direct
//      staleness now applies) and clears entirely once C re-commits.

/** Mirror sync trigger. Returns a promise that resolves (never rejects) once
 *  the POST settles, so callers who need the post-sync truth (the delayed
 *  re-fetch below, and ProjectWorkspace's push-accelerator handler) can wait
 *  for it — but `doFetch`'s own call to this is still fire-and-forget with
 *  respect to the stale-source READ (never delays that GET). Resolves with
 *  whether the sync request succeeded. */
function triggerLinkSync(projectId: string, jwt: string): Promise<boolean> {
  return runLinkSync(projectId, jwt).then((outcome) => outcome.ok)
}

/** `triggerLinkSync`, also reporting what the sync actually mirrored so the
 *  caller can refresh files/cells ONLY when something changed (zero extra
 *  reads when `idle`). */
function runLinkSync(
  projectId: string,
  jwt: string,
): Promise<{
  ok: boolean
  envelopesRepaired: boolean
  idle: boolean
  filesMirrored: number
  cellsMirrored: number
  touchedFileIds?: string[]
}> {
  const url = `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(projectId)}/link/sync`
  return fetch(url, { method: "POST", headers: { Authorization: `Bearer ${jwt}` } })
    .then(async (res) => {
      if (!res.ok) return { ok: false, envelopesRepaired: false, idle: false, filesMirrored: 0, cellsMirrored: 0 }
      const body = (await res.json().catch(() => null)) as LinkSyncAnswer | null
      const repaired = typeof body?.envelopesRepaired === "number" && body.envelopesRepaired > 0
      const filesMirrored = typeof body?.filesMirrored === "number" ? body.filesMirrored : 0
      const cellsMirrored = typeof body?.cellsMirrored === "number" ? body.cellsMirrored : 0
      const touchedFileIds =
        Array.isArray(body?.touchedFileIds) && body.touchedFileIds.every((id): id is string => typeof id === "string")
          ? body.touchedFileIds
          : undefined
      return {
        ok: true,
        envelopesRepaired: repaired,
        idle: linkSyncWasIdle(body),
        filesMirrored,
        cellsMirrored,
        ...(touchedFileIds && touchedFileIds.length > 0 ? { touchedFileIds } : {}),
      }
    })
    .catch(() => {
      /* best-effort; the next lazy-pull trigger or manual sync catches it */
      return { ok: false, envelopesRepaired: false, idle: false, filesMirrored: 0, cellsMirrored: 0 }
    })
}

/** The fields of the route's `MirrorSyncResult` this hook reads
 *  (sync-worker/src/events/link-sync.ts). */
interface LinkSyncAnswer {
  ranSync?: unknown
  cellsMirrored?: unknown
  filesMirrored?: unknown
  more?: unknown
  envelopesRepaired?: unknown
  touchedFileIds?: unknown
}

/**
 * AQU-2654: did the sync write nothing? Only an answer that says so outright
 * counts: no sync ran (the project has no link, or the link is caught up),
 * nothing was mirrored, nothing repaired, nothing left to do. The stale-source
 * read that was sent beside such a sync cannot have raced a mirror commit, so
 * it needs no second read to settle. Anything else, including an answer from a
 * server that does not report these fields, keeps the settle read.
 */
function linkSyncWasIdle(body: LinkSyncAnswer | null): boolean {
  return (
    body !== null &&
    body.ranSync === false &&
    body.cellsMirrored === 0 &&
    body.filesMirrored === 0 &&
    body.more === false &&
    !(typeof body.envelopesRepaired === "number" && body.envelopesRepaired > 0)
  )
}

function sameIds(a: ReadonlySet<string>, b: readonly string[]): boolean {
  if (a.size !== b.length) return false
  for (const id of b) if (!a.has(id)) return false
  return true
}

function sameBehindSeq(a: BehindSeq | null, b: BehindSeq | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return JSON.stringify(a) === JSON.stringify(b)
}

/** QA-BUG-2/3: how long after firing the lazy-pull sync to schedule ONE
 *  follow-up stale-source re-fetch. The sync commit and this read are two
 *  separate round-trips with no shared ordering guarantee — the read can
 *  land before the mirror's cell writes are visible, showing a transient
 *  "violet" (ancestry-changed) badge that only settles to the correct
 *  "amber" (direct-stale) tone on the NEXT read. A single delayed re-fetch
 *  lands the post-sync truth without user action, cheaper than a poll loop. */
const POST_SYNC_REFETCH_DELAY_MS = 2500

export function useStaleSourceCells(
  opts: UseStaleSourceCellsOptions,
): UseStaleSourceCellsResult {
  const { projectId, fileId, getToken, enabled = true } = opts
  const envelopesRepairedRef = useRef(opts.onEnvelopesRepaired)
  envelopesRepairedRef.current = opts.onEnvelopesRepaired
  const mirrorSyncedRef = useRef(opts.onMirrorSynced)
  mirrorSyncedRef.current = opts.onMirrorSynced
  const [staleCellIds, setStaleCellIds] =
    useState<ReadonlySet<string>>(EMPTY)
  const [tombstonedCellIds, setTombstonedCellIds] =
    useState<ReadonlySet<string>>(EMPTY)
  const [upstreamStaleCellIds, setUpstreamStaleCellIds] =
    useState<ReadonlySet<string>>(EMPTY)
  const [behindSeq, setBehindSeq] = useState<BehindSeq | null>(null)
  const [ancestorBehind, setAncestorBehind] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [isError, setIsErrorState] = useState(false)
  // Set only when it differs: setting what React already holds can still cost
  // a render of the host component.
  const isErrorRef = useRef(false)
  const setIsError = useCallback((next: boolean) => {
    if (isErrorRef.current === next) return
    isErrorRef.current = next
    setIsErrorState(next)
  }, [])
  const [lastSuccessfulFetchKey, setLastSuccessfulFetchKey] = useState<string | null>(null)

  /** Reset every derived field to its empty/quiet steady state — used on
   *  disable, auth-retry exhaustion, and transient fetch errors (staleness
   *  is a soft signal; the fallback is always "nothing is stale," never an
   *  error state that freezes the editor). */
  // AQU-2654: what the last successful read put on screen. A later read of the
  // same file (the focus wave, the settle read) that says the same thing sets
  // nothing: three new Sets with the old ids in them re-rendered the workspace
  // and every row that takes one.
  const shownRef = useRef<{
    stale: ReadonlySet<string>
    tombstoned: ReadonlySet<string>
    upstream: ReadonlySet<string>
    behindSeq: BehindSeq | null
    ancestorBehind: boolean
    key: string | null
  }>({ stale: EMPTY, tombstoned: EMPTY, upstream: EMPTY, behindSeq: null, ancestorBehind: false, key: null })
  const resetToEmpty = useCallback(() => {
    shownRef.current = { stale: EMPTY, tombstoned: EMPTY, upstream: EMPTY, behindSeq: null, ancestorBehind: false, key: null }
    setStaleCellIds(EMPTY)
    setTombstonedCellIds(EMPTY)
    setUpstreamStaleCellIds(EMPTY)
    setBehindSeq(null)
    setAncestorBehind(false)
    setLastSuccessfulFetchKey(null)
  }, [])
  const generationRef = useRef(0)
  const projectRef = useRef(projectId)
  const fileRef = useRef(fileId)
  const enabledRef = useRef(enabled)
  const tokenRef = useRef(getToken)
  const tokenRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tokenAttemptsRef = useRef(0)
  // QA-BUG-3: cancelled on unmount/re-run so a stale generation's delayed
  // re-fetch never clobbers a newer fetch's result.
  const postSyncRefetchRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // `doFetch` re-enters itself from its own timers. It reaches those callbacks
  // through this ref (kept pointed at the latest closure just below) rather than
  // by name, so a deferred re-fetch always runs the current callback instead of
  // the one captured when the timer was scheduled (react-hooks/immutability).
  const doFetchRef = useRef<(triggerSync?: boolean) => Promise<void>>(async () => {})
  projectRef.current = projectId
  fileRef.current = fileId
  enabledRef.current = enabled
  tokenRef.current = getToken

  // `triggerSync=false` is used by the QA-BUG-3 delayed post-sync re-fetch
  // below: it must re-READ without re-triggering (and re-scheduling another
  // delayed re-fetch off) the lazy-pull sync — otherwise each settle fetch
  // would perpetually chain into another one every POST_SYNC_REFETCH_DELAY_MS.
  const doFetch = useCallback(async (triggerSync = true) => {
    const pid = projectRef.current
    const fid = fileRef.current
    const enabled = enabledRef.current
    const getToken = tokenRef.current
    if (!enabled || !pid || !fid) {
      resetToEmpty()
      setIsLoading(false)
      setIsError(false)
      return
    }
    const gen = ++generationRef.current
    const fetchKey = `${pid}\u0000${fid}`
    // A read behind an answer already on screen for this file is a
    // revalidation: it shows nothing until it has something different to say.
    const revalidating = shownRef.current.key === fetchKey
    if (!revalidating) setIsLoading(true)
    setIsError(false)
    try {
      const jwt = getToken ? await getToken(fid) : null
      if (!jwt) {
        if (generationRef.current !== gen) return
        // Auth race — retry with backoff rather than reporting error. After
        // ~6 attempts give up; staleness is a soft signal so empty-but-quiet
        // is the right fallback.
        const attempt = ++tokenAttemptsRef.current
        if (attempt >= 6) {
          resetToEmpty()
          setIsLoading(false)
          setIsError(false)
          return
        }
        const delay = Math.min(4000, 250 * 2 ** (attempt - 1))
        if (tokenRetryRef.current) clearTimeout(tokenRetryRef.current)
        tokenRetryRef.current = setTimeout(() => {
          tokenRetryRef.current = null
          if (generationRef.current === gen) void doFetchRef.current()
        }, delay)
        return
      }
      tokenAttemptsRef.current = 0
      if (triggerSync) {
        // AQU-476 §7: lazy-pull trigger — not awaited here (never delays the
        // stale-source read below), but QA-BUG-3: schedule ONE delayed
        // re-fetch after it settles so the post-sync truth lands without a
        // manual reload (the read below can race the mirror commit and show
        // a transient wrong-tone badge — see POST_SYNC_REFETCH_DELAY_MS).
        // That delayed re-fetch passes triggerSync=false so it doesn't
        // re-trigger + re-schedule itself into a perpetual chain.
        if (postSyncRefetchRef.current) clearTimeout(postSyncRefetchRef.current)
        void runLinkSync(pid, jwt).then((outcome) => {
          // Only for the project still open: the cells/files this would refresh
          // belong to this project.
          if (projectRef.current === pid) {
            if (outcome.envelopesRepaired) envelopesRepairedRef.current?.()
            if (outcome.filesMirrored > 0 || outcome.cellsMirrored > 0) {
              mirrorSyncedRef.current?.({
                filesMirrored: outcome.filesMirrored,
                cellsMirrored: outcome.cellsMirrored,
                touchedFileIds: outcome.touchedFileIds,
              })
            }
          }
          // The sync wrote nothing, so the read below raced nothing.
          if (outcome.idle) return
          postSyncRefetchRef.current = setTimeout(() => {
            postSyncRefetchRef.current = null
            if (generationRef.current === gen) void doFetchRef.current(false)
          }, POST_SYNC_REFETCH_DELAY_MS)
        })
      }
      const body = await fetchStaleSourceResponse(pid, fid, jwt)
      if (generationRef.current !== gen) return
      const shown = shownRef.current
      const staleIds = body.staleCellIds ?? []
      const tombstonedIds = body.tombstonedCellIds ?? []
      const upstreamIds = body.upstreamStaleCellIds ?? []
      const nextBehindSeq = body.behindSeq ?? null
      const nextAncestorBehind = body.ancestorBehind ?? false
      const next = {
        stale: sameIds(shown.stale, staleIds) ? shown.stale : new Set(staleIds),
        tombstoned: sameIds(shown.tombstoned, tombstonedIds) ? shown.tombstoned : new Set(tombstonedIds),
        upstream: sameIds(shown.upstream, upstreamIds) ? shown.upstream : new Set(upstreamIds),
        behindSeq: sameBehindSeq(shown.behindSeq, nextBehindSeq) ? shown.behindSeq : nextBehindSeq,
        ancestorBehind: nextAncestorBehind,
        key: fetchKey,
      }
      shownRef.current = next
      if (next.stale !== shown.stale) setStaleCellIds(next.stale)
      if (next.tombstoned !== shown.tombstoned) setTombstonedCellIds(next.tombstoned)
      if (next.upstream !== shown.upstream) setUpstreamStaleCellIds(next.upstream)
      if (next.behindSeq !== shown.behindSeq) setBehindSeq(next.behindSeq)
      if (next.ancestorBehind !== shown.ancestorBehind) setAncestorBehind(next.ancestorBehind)
      if (next.key !== shown.key) setLastSuccessfulFetchKey(fetchKey)
      if (!revalidating) setIsLoading(false)
    } catch (err) {
      if (generationRef.current !== gen) return
      // Staleness is a soft signal; on transient errors fall back to
      // "nothing is stale" rather than freezing the editor.
      if (err instanceof StaleSourceError) {
        console.warn("[useStaleSourceCells] fetch failed:", err.status, err.body)
      } else {
        console.warn("[useStaleSourceCells] fetch failed:", err)
      }
      resetToEmpty()
      setIsError(true)
      setIsLoading(false)
    }
  }, [resetToEmpty, setIsError])
  doFetchRef.current = doFetch

  useEffect(() => {
    void doFetch()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, fileId, enabled])

  useEffect(() => () => {
    if (tokenRetryRef.current) {
      clearTimeout(tokenRetryRef.current)
      tokenRetryRef.current = null
    }
    if (postSyncRefetchRef.current) {
      clearTimeout(postSyncRefetchRef.current)
      postSyncRefetchRef.current = null
    }
  }, [])

  // Refetch on window focus — same drift mitigation pattern as `useCells`.
  // When a peer commits an upstream source edit the indicator should
  // appear without the user manually reloading.
  useEffect(() => {
    if (typeof window === "undefined") return
    return subscribeWindowRegainedFocus(() => { void doFetch() })
  }, [doFetch])

  // QA-BUG-2 (AQU-479 push accelerator): awaitable "sync then revalidate".
  // The `link.upstream-changed` push handler calls this instead of the
  // fire-and-forget path inside `doFetch` — it needs to know when the mirror
  // sync has actually landed so it can ALSO revalidate cells (the mirrored
  // source TEXT), not just staleness. Mints its own token via `getToken`
  // rather than reusing whatever `doFetch` last saw, since this can be
  // called independently of the read cycle.
  const syncNow = useCallback(async (): Promise<boolean> => {
    const pid = projectRef.current
    const fid = fileRef.current
    const getToken = tokenRef.current
    if (!pid || !fid || !getToken) return false
    const jwt = await getToken(fid)
    if (!jwt) return false
    const synced = await triggerLinkSync(pid, jwt)
    // `false`: the sync this read follows has already landed, so it must not
    // fire another one (the server answers a sync requested mid-sync with a
    // fresh fold — AQU-1545 — so a redundant trigger is no longer free) and
    // needs no delayed re-read for a race it cannot have.
    void doFetch(false)
    return synced
  }, [doFetch])

  const refetch = useCallback(() => {
    void doFetch(false)
  }, [doFetch])

  return {
    staleCellIds,
    tombstonedCellIds,
    upstreamStaleCellIds,
    behindSeq,
    ancestorBehind,
    isLoading,
    isError,
    lastSuccessfulFetchKey,
    revalidate: doFetch,
    refetch,
    syncNow,
  }
}
