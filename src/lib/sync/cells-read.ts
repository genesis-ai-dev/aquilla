// Typed fetch wrappers for the sync-worker read API (Phase 2a; AD-3 v1).
//
// Callers pass an already-minted sync-token JWT scoped to the same project;
// see `makeSyncTokenFetcher` in `sync-token.ts` for how to obtain one. The
// token's `projectId` claim must equal the path's :projectId, else the
// server returns 403.
//
// Failure model: rejects with `CellsReadError` carrying the HTTP status and
// the response body (truncated). Callers decide whether to surface as a
// retry-able transient error (5xx) or as an auth problem (401/403).

import { syncWorkerHttpOrigin } from "./sync-worker-url"
import { timeoutSignal } from "./timeout-signal"
import { isTransientReadStatus, isTransportFailure, retryTransientRead } from "./read-retry"
import { observedSyncFetch, readSyncJson } from "./connection-activity"
import type { CellRow, CellsPage, FileSummary } from "./cells-read-types"
// Re-export so consumers (e.g. org/ProjectOverview) can import FileSummary from
// the read-API module rather than reaching into cells-read-types directly.
export type { FileSummary } from "./cells-read-types"

export class CellsReadError extends Error {
  status: number
  body: string
  constructor(status: number, body: string) {
    super(`cells-read failed: HTTP ${status} — ${body.slice(0, 200)}`)
    this.status = status
    this.body = body
    this.name = "CellsReadError"
  }
}

async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new CellsReadError(res.status, body)
  }
  return readSyncJson<T>(res)
}

function authHeaders(jwt: string): Record<string, string> {
  return { Authorization: `Bearer ${jwt}` }
}

// The server stores `cells.metadata` as JSONB and normally returns it parsed
// (an object). Defensively handle the case where a row arrives with `metadata`
// still serialized as a JSON string (e.g. a projection path that didn't parse
// the column): parse it through to an object so consumers see a uniform shape.
// A non-string, non-object value (or unparsable string) is coerced to null so
// the field never carries a surprise primitive downstream.
function normalizeRowMetadata(row: CellRow): CellRow {
  const m = row.metadata as unknown
  if (m == null) return row
  if (typeof m === "string") {
    try {
      const parsed = JSON.parse(m) as unknown
      return { ...row, metadata: parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null }
    } catch {
      return { ...row, metadata: null }
    }
  }
  if (typeof m === "object") return row
  return { ...row, metadata: null }
}

function normalizeRowsMetadata(rows: CellRow[]): CellRow[] {
  return rows.map(normalizeRowMetadata)
}

// RES-6: a hung connection must not strand the editor skeleton until the
// browser's multi-minute socket timeout — soft refetches are dropped while a
// fetch is in flight, so one wedged request blocks every later trigger. A
// timeout rejects like a network error: callers keep the cached view and the
// next trigger (focus, WS poke) retries. `timeoutSignal` is the shared
// older-WebKit guard (see fetch-timeout.ts) used by reads and writes alike.
const READ_TIMEOUT_MS = 15_000

// AQU-775: an initial editor load used to turn one transient worker/CORS
// failure into a permanent, false "file is empty" screen. Cell projection
// reads are idempotent, so retry the small class of errors that can recover
// without user intervention (see read-retry.ts). Keep the budget bounded:
// three attempts, and authorization and other deterministic 4xx responses
// still fail immediately.
const CELL_READ_RETRY_DELAYS_MS = [100, 400] as const

function fetchInit(jwt: string): RequestInit {
  return { headers: authHeaders(jwt), signal: timeoutSignal(READ_TIMEOUT_MS) }
}

function isTransientCellsReadError(error: unknown): boolean {
  if (error instanceof CellsReadError) return isTransientReadStatus(error.status)
  return isTransportFailure(error)
}

async function fetchCellsJson<T>(url: string, jwt: string): Promise<T> {
  return retryTransientRead(
    async () => readJson<T>(await observedSyncFetch(url, fetchInit(jwt))),
    isTransientCellsReadError,
    CELL_READ_RETRY_DELAYS_MS,
  )
}

/** Page size the SPA asks the files listing for. */
export const FILES_PAGE_SIZE = 100

/**
 * GET /api/v1/projects/:projectId/files?limit=100&cursor=
 *
 * Returns every file in the project, ordered by recency (most-recent first),
 * fetched in pages of FILES_PAGE_SIZE and concatenated. Counters are projected
 * from the event log — never out of date by more than an onSave debounce
 * window (~2s). A worker that predates paging returns the full list with no
 * cursor, which this loop handles as a single page.
 */
export async function fetchProjectFiles(
  projectId: string,
  jwt: string,
  opts: {
    /** Smart Extensions apiRev 7: also list the (hidden) extension data files. */
    extensionData?: boolean
    /**
     * AQU-2118: the target lane whose filled / approved counts each row
     * carries — the lane the sidebar's switcher shows. '' (the default lane)
     * is never put on the wire, so a one-lane project's request stays
     * byte-identical to before (the AQU-538 convention); the server then
     * pins the counts to its bridge / only lane as it always has.
     */
    lane?: string
    /** COMEANDSEE slice 2: also list each episode's Dub (the audio cue files),
     *  for their own progress bars. An older worker ignores it. */
    dubs?: boolean
  } = {},
): Promise<FileSummary[]> {
  const base = `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(projectId)}/files`
  const files: FileSummary[] = []
  const seen = new Set<string>()
  let cursor: string | null = null
  do {
    const params = new URLSearchParams({ limit: String(FILES_PAGE_SIZE) })
    if (cursor) params.set("cursor", cursor)
    if (opts.extensionData) params.set("extensionData", "1")
    if (opts.lane) params.set("lane", opts.lane)
    if (opts.dubs) params.set("dubs", "1")
    const res = await observedSyncFetch(`${base}?${params.toString()}`, fetchInit(jwt))
    const body: { files: FileSummary[]; nextCursor?: string | null } = await readJson(res)
    for (const f of body.files) {
      // A file edited between two page fetches can move ahead of the cursor
      // and reappear; keep the first copy.
      if (seen.has(f.fileId)) continue
      seen.add(f.fileId)
      files.push(f)
    }
    cursor = body.nextCursor ?? null
  } while (cursor)
  return files
}

/** Smart Extensions apiRev 7: one row of GET /cells/by-ref (a cell row plus its file). */
export type CellRowWithFile = CellRow & { fileId: string }

/**
 * GET /api/v1/projects/:projectId/cells/by-ref — cells whose canonical ref is
 * one of `refs` (or starts with `prefix`) across up to 50 files, source rows
 * plus the lane's target rows (sync-worker cells-by-ref-route.ts).
 */
export async function fetchCellsByRef(
  projectId: string,
  jwt: string,
  query: { fileIds: string[]; refs?: string[]; prefix?: string; lane?: string },
): Promise<{ cells: CellRowWithFile[]; truncated: boolean }> {
  const params = new URLSearchParams({ files: query.fileIds.join(",") })
  if (query.refs && query.refs.length > 0) params.set("refs", query.refs.join("|"))
  if (query.prefix) params.set("prefix", query.prefix)
  if (query.lane) params.set("lane", query.lane)
  const url = `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(projectId)}/cells/by-ref?${params.toString()}`
  return readJson(await observedSyncFetch(url, fetchInit(jwt)))
}

/**
 * GET /api/v1/projects/:projectId/files?trash=1
 *
 * Returns soft-deleted (tombstoned) files for the "Recently deleted" trash UI.
 * Requires PROJECT_LEAD+ role (same as file.delete/file.restore events).
 */
export async function fetchDeletedFiles(
  projectId: string,
  jwt: string,
): Promise<FileSummary[]> {
  const url = `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(projectId)}/files?trash=1`
  const res = await observedSyncFetch(url, { headers: authHeaders(jwt) })
  const body = await readJson<{ files: FileSummary[] }>(res)
  return body.files
}

/**
 * GET /api/v1/projects/:projectId/files/:fileId
 *
 * One file's rollup row. 404 surfaces as `CellsReadError` with status 404.
 */
export async function fetchFile(
  projectId: string,
  fileId: string,
  jwt: string,
): Promise<FileSummary> {
  const url =
    `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(projectId)}` +
    `/files/${encodeURIComponent(fileId)}`
  const res = await observedSyncFetch(url, fetchInit(jwt))
  const body = await readJson<{ file: FileSummary }>(res)
  return body.file
}

export interface FetchFileCellsOptions {
  /** Keep all sides/lanes of each cell together on a page. */
  paired?: boolean
  /** Restrict to a single side. Omit to fetch both source and target rows
   *  — the default for the editor table which renders them paired. */
  side?: "source" | "target"
  /** Page size. Server clamps to [1, 2000]; default 500. */
  limit?: number
  /** Resume cursor from a previous page. */
  cursor?: string
  /**
   * AQU-538: restrict target rows to a single target-language lane. Source
   * rows are always included regardless of this filter. Omit (or '') for the
   * default/all-lanes behavior — never appended to the wire when empty, so
   * N=1 (no non-default lanes) requests are byte-identical to pre-lane ones.
   */
  lane?: string
  /** AQU-2094: first page only — also ask for every later page's cursor,
   *  `pageSize` rows each (`CellsPageWithMeta.pageCursors`). */
  pageSize?: number
}

/** Full-read page plus the M2-1 watermark. Extends the shared `CellsPage`
 *  locally (cells-read-types is owned elsewhere this wave); `maxServerSeq`
 *  is absent when talking to a pre-M2-1 server. */
export interface CellsPageWithMeta extends CellsPage {
  /** Server confirms this page contains complete source/target row groups. */
  completeRows?: boolean
  maxServerSeq?: number | null
  /** AQU-943: the project incarnation this page's watermark belongs to.
   *  Absent when talking to a pre-AQU-943 server. */
  projectEpoch?: number | null
  /** AQU-2094: with `pageSize` on the first page, the cursor of every later
   *  page, in order. Absent from a worker that predates it. */
  pageCursors?: string[]
}

/**
 * GET /api/v1/projects/:projectId/files/:fileId/cells
 *
 * Returns one page of cells in anchor-chain order. Source rows appear before
 * target rows in the combined response when `side` is omitted.
 */
export async function fetchFileCells(
  projectId: string,
  fileId: string,
  opts: FetchFileCellsOptions,
  jwt: string,
): Promise<CellsPageWithMeta> {
  const params = new URLSearchParams()
  if (opts.paired) params.set("paired", "1")
  if (opts.side) params.set("side", opts.side)
  if (typeof opts.limit === "number") params.set("limit", String(opts.limit))
  if (opts.cursor) params.set("cursor", opts.cursor)
  if (opts.lane) params.set("lane", opts.lane)
  if (typeof opts.pageSize === "number") params.set("pageSize", String(opts.pageSize))
  const qs = params.toString()
  const url =
    `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(projectId)}` +
    `/files/${encodeURIComponent(fileId)}/cells` +
    (qs ? `?${qs}` : "")
  const page = await fetchCellsJson<CellsPageWithMeta>(url, jwt)
  return { ...page, cells: normalizeRowsMetadata(page.cells) }
}

/** Outcome of a `?since=` conditional read (audit M2-1). */
export type CellsDeltaResult =
  /** Changed cells since the cursor. A `changedCellIds` entry with no row in
   *  `cells` was deleted. Empty arrays = nothing changed (the cheap common
   *  case for focus revalidation). */
  | {
      kind: "delta"
      changedCellIds: string[]
      cells: CellRow[]
      maxServerSeq: number
      /** AQU-943: incarnation to store beside the new cursor. */
      projectEpoch?: number
    }
  /** Server says the delta is bigger than a full read is worth, the cursor
   *  belongs to a previous incarnation of the project (AQU-943) — or this is
   *  a pre-M2-1 server that ignored `since` (no `delta` marker in the body).
   *  Caller falls back to the full stream. */
  | { kind: "resync" }

/**
 * One conditional request against the cells read route: `?since=<serverSeq>`.
 *
 * `projectEpoch` (AQU-943) is the incarnation `since` was minted against, sent
 * as `?epoch=`. Pass it whenever it is known: without it the server cannot
 * tell a live cursor from one minted against a wiped-and-re-created project,
 * whose restarted seq allocator makes every delta answer "nothing newer".
 *
 * Deliberately NOT using `If-None-Match`: the sync-worker's CORS allowlist
 * (`Access-Control-Allow-Headers` in sync-worker/src/cors.ts) doesn't cover
 * it, and an empty delta response answers "nothing changed" just as cheaply
 * (one indexed seq-range probe) without a preflight-breaking header.
 */
export async function fetchCellsDelta(
  projectId: string,
  fileId: string,
  since: number,
  jwt: string,
  lane?: string,
  projectEpoch?: number | null,
): Promise<CellsDeltaResult> {
  const params = new URLSearchParams()
  params.set("since", String(since))
  if (lane) params.set("lane", lane)
  if (typeof projectEpoch === "number") params.set("epoch", String(projectEpoch))
  const url =
    `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(projectId)}` +
    `/files/${encodeURIComponent(fileId)}/cells?${params.toString()}`
  const body = await fetchCellsJson<{
    delta?: boolean
    resync?: boolean
    changedCellIds?: string[]
    cells?: CellRow[]
    maxServerSeq?: number
    projectEpoch?: number
  }>(url, jwt)
  if (body.delta === true && typeof body.maxServerSeq === "number") {
    return {
      kind: "delta",
      changedCellIds: body.changedCellIds ?? [],
      cells: normalizeRowsMetadata(body.cells ?? []),
      maxServerSeq: body.maxServerSeq,
      ...(typeof body.projectEpoch === "number" ? { projectEpoch: body.projectEpoch } : {}),
    }
  }
  return { kind: "resync" }
}

/**
 * Targeted read: fetch a small set of cells by id without paying for the
 * anchor-chain walk. Used by the WS-triggered single-cell revalidate path
 * so a remote validate/commit doesn't refetch the whole file. Returns both
 * sides of each requested cellId (one source row + one target row, if both
 * exist in the projection). Server caps the list at 100.
 */
export async function fetchCellsByIds(
  projectId: string,
  fileId: string,
  cellIds: string[],
  jwt: string,
  lane?: string,
): Promise<CellRow[]> {
  if (cellIds.length === 0) return []
  // The worker's targeted-read endpoint intentionally accepts at most 100
  // ids per request. Batch here so bulk review/reconciliation callers never
  // lose the tail of a file while keeping individual URLs and SQL binds
  // bounded. Four requests in flight is enough to overlap latency without a
  // large project's review panel stampeding the worker.
  const CHUNK_SIZE = 100
  const CONCURRENCY = 4
  const chunks: string[][] = []
  for (let offset = 0; offset < cellIds.length; offset += CHUNK_SIZE) {
    chunks.push(cellIds.slice(offset, offset + CHUNK_SIZE))
  }
  const rowsByChunk = new Array<CellRow[]>(chunks.length)
  let nextChunk = 0

  async function worker(): Promise<void> {
    while (true) {
      const index = nextChunk++
      if (index >= chunks.length) return
      const params = new URLSearchParams()
      params.set("cellIds", chunks[index].join(","))
      if (lane) params.set("lane", lane)
      const url =
        `${syncWorkerHttpOrigin()}/api/v1/projects/${encodeURIComponent(projectId)}` +
        `/files/${encodeURIComponent(fileId)}/cells?${params.toString()}`
      const page = await fetchCellsJson<CellsPage>(url, jwt)
      rowsByChunk[index] = normalizeRowsMetadata(page.cells)
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, () => worker()),
  )
  return rowsByChunk.flat()
}

/**
 * Stream every page of cells for a file. Invokes `onPage(rows, isLast)` after
 * each successful page fetch so the caller can render incrementally instead
 * of waiting for the whole file. With `paired`, each page contains complete
 * source/target/lane groups in source-chain order, followed by target-only
 * groups. Otherwise the legacy order is sources then targets.
 *
 * `onPage` may return `false` (or a Promise resolving to `false`) to abort
 * pagination — typically because the caller switched files mid-stream and
 * the in-flight result is no longer wanted.
 *
 * `onMeta` (optional) fires once per page, BEFORE that page's `onPage`, with
 * the page's `maxServerSeq` and `projectEpoch` (AQU-943 — the incarnation that
 * watermark belongs to, stored beside the cursor and echoed on the next
 * delta). The FIRST page's watermark is the safe `?since=`
 * cursor for the stream: anything that lands mid-stream has a higher seq, so
 * the next delta re-fetches it. A page-to-page difference means events landed
 * mid-stream — and because the server paginates by offset, a row that shifted
 * across a page boundary may have been skipped entirely (a torn snapshot), so
 * callers must NOT mint a `?since=` cursor from such a stream (audit B2).
 * (AQU-1160: the server may now serve a page's rows from an ordered-id cache
 * keyed by the same watermark instead of re-walking the file, but the cursor
 * is still an offset into that ordering and the cache is invalidated exactly
 * when the watermark changes — so this torn-snapshot reasoning, and the "no
 * `?since=` cursor from a mid-stream watermark change" rule, are unaffected.)
 * (AQU-1841: the server now pins that ordering INTO the cursor, so while it
 * can still honor the pin the watermark stays put across the whole stream and
 * a mid-stream peer commit no longer tears it. Nothing here changes: the rule
 * is still "same watermark on every page or no cursor", it just fires far less
 * often. A page-to-page change still means the pin was retired or evicted and
 * the stream really may be torn.)
 *
 * AQU-2094: a paired read asks the first page for every later page's cursor
 * and keeps the next page downloading while `onPage` handles the current one,
 * instead of a round trip per page (17 of them on a whole Bible). Pages still
 * reach `onMeta`/`onPage` one at a time, in order. A worker without
 * `pageCursors` is read one page after another, as before.
 */
export async function streamFileCells(
  projectId: string,
  fileId: string,
  jwt: string,
  onPage: (rows: CellRow[], isLast: boolean) => boolean | void | Promise<boolean | void>,
  side?: "source" | "target",
  onMeta?: (meta: { maxServerSeq?: number | null; projectEpoch?: number | null; total?: number }) => void,
  lane?: string,
  paired = false,
): Promise<void> {
  let cursor: string | undefined
  // A SPA can arrive before its worker deployment. Older workers ignore the
  // opt-in and return columns, so buffer their entire response before paint.
  const legacyRows: CellRow[] = []
  let legacy = false
  // Paired reads combine the old side/lane streams, so allow enough pages
  // for a translated Bible plus additional target languages.
  const MAX_PAGES = paired ? 1000 : 100
  for (let i = 0; i < MAX_PAGES; i++) {
    // Keep the first paint small; amortize subsequent network/database work.
    const page = await fetchFileCells(projectId, fileId, { side, cursor, lane, paired, limit: i === 0 ? 500 : LATER_PAGE_SIZE, ...(i === 0 && paired ? { pageSize: LATER_PAGE_SIZE } : {}) }, jwt)
    if (onMeta) onMeta({ maxServerSeq: page.maxServerSeq, projectEpoch: page.projectEpoch, total: page.total })
    const nextCursor = page.nextCursor ?? undefined
    const isLast = nextCursor === undefined
    legacy ||= paired && page.completeRows !== true
    if (legacy) legacyRows.push(...page.cells)
    // Empty callbacks preserve the caller's cancellation fence while an old
    // worker is buffering; they never expose an incomplete editable row.
    const cont = await onPage(legacy ? (isLast ? legacyRows : []) : page.cells, isLast)
    if (cont === false) return
    if (isLast) return
    if (i === 0 && !legacy && page.pageCursors?.length) {
      const cursors = page.pageCursors
      if (cursors.length >= MAX_PAGES) break
      const fetchPage = (k: number) => {
        const next = fetchFileCells(projectId, fileId, { side, cursor: cursors[k], lane, paired, limit: LATER_PAGE_SIZE }, jwt)
        next.catch(() => {}) // Surfaced when its turn comes; never unhandled if the caller stops first.
        return next
      }
      // One page ahead hides the round trip without splitting the connection
      // across many downloads, which would delay every page's first paint.
      let ahead = fetchPage(0)
      let k = 0
      for (; k < cursors.length; k++) {
        const current = ahead
        if (k + 1 < cursors.length) ahead = fetchPage(k + 1)
        const later = await current
        // Each page must end where the next cursor starts. If not (a page
        // size the server read differently), carry on one page at a time from
        // where this page really ends, discarding the page fetched ahead.
        const chained = (later.nextCursor ?? undefined) === cursors[k + 1]
        if (onMeta) onMeta({ maxServerSeq: later.maxServerSeq, projectEpoch: later.projectEpoch, total: later.total })
        const last = later.nextCursor == null
        if ((await onPage(later.cells, last)) === false) return
        if (last) return
        if (!chained) {
          cursor = later.nextCursor!
          break
        }
      }
      if (k === cursors.length) return
      i += k + 1
      continue
    }
    cursor = nextCursor
  }
  throw new CellsReadError(0, `pagination exceeded ${MAX_PAGES} pages for fileId=${fileId}`)
}

/** Rows per page after the first (the server's maximum). */
const LATER_PAGE_SIZE = 2000

/**
 * Paginate through every page of cells for a file. Returns the flat array of
 * `CellRow`s in anchor-chain order. Convenience wrapper over
 * `streamFileCells` for callers that only need the final result (tests,
 * non-UI consumers). The editor read path uses `streamFileCells` directly so
 * the first page paints before the bible-sized tail is in.
 */
export async function fetchAllFileCells(
  projectId: string,
  fileId: string,
  jwt: string,
  side?: "source" | "target",
  lane?: string,
): Promise<CellRow[]> {
  const out: CellRow[] = []
  await streamFileCells(
    projectId,
    fileId,
    jwt,
    (rows) => {
      out.push(...rows)
    },
    side,
    undefined,
    lane,
  )
  return out
}
