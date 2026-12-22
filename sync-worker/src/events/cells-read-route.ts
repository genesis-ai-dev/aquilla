// Project-scoped cell read route.
//
//   GET /api/v1/projects/:projectId/files/:fileId/cells
//
// Query params:
//   side=source|target  — optional. If omitted, returns BOTH sides; the
//                         client renders them side-by-side using shared
//                         cell_id pairing (AD-9). Pass a value when a
//                         single side is wanted (e.g. read-only spectator
//                         views).
//   limit=N             — page size. Default 500, max 2000.
//   cursor=...          — opaque pagination cursor; the previous response's
//                         `nextCursor`. AQU-1841: it carries the watermark the
//                         stream's ordering was pinned at, so later pages are
//                         served from that same ordering (and re-advertise its
//                         `maxServerSeq`) instead of re-walking the file under
//                         a watermark a peer commit has since moved.
//   pageSize=N          — AQU-2094: optional, first page only. The response
//                         also carries `pageCursors`: the cursor of every page
//                         after this one, N rows each (max 2000), exactly the
//                         chain of `nextCursor`s fetching them in turn would
//                         hand out. A client can then fetch the next page while
//                         it draws this one instead of waiting a round trip per
//                         page. Fetch each with `limit=N`.
//   lane=<tag>          — AQU-538: optional. When present, target rows are
//                         the lane whose legacy_tag is <tag>, matched on
//                         lane_id. Source rows are ALWAYS included. Applies
//                         to the full read, the delta (`?since=`) read, and
//                         the cellIds fast path alike. Absent = all lanes
//                         (unchanged). Max 64 chars; longer values are
//                         rejected with 400.
//   since=<serverSeq>   — delta read (audit M2-1). Returns only the cells
//                         touched by events with `server_seq > since`,
//                         unpaginated, as `{ delta: true, changedCellIds,
//                         cells, maxServerSeq }`. A changed cellId with no
//                         returned row means the cell was deleted (the client
//                         drops it). When the changed set exceeds
//                         DELTA_RESYNC_LIMIT — or when `since` predates the
//                         project's last projection rebuild (audit B5; the
//                         rebuild changed cells without minting events), or
//                         belongs to a previous incarnation of the project
//                         (AQU-943) — the response is `{ resync: true,
//                         maxServerSeq, projectEpoch }` and the client falls
//                         back to a full stream.
//   epoch=<projectEpoch> — AQU-943: the incarnation the client's `?since=`
//                         cursor was minted against, echoed from the
//                         `projectEpoch` it was handed with that cursor. A
//                         mismatch against the project's current epoch forces
//                         a resync. Omitted by pre-AQU-943 clients, which
//                         leaves their behavior unchanged.
//
// Conditional reads: every non-cellIds response carries
// `ETag: "<fileId>:<epoch>:<rebuiltSeq>:<maxSeq>"` where maxSeq =
// MAX(server_seq) over the file's events, rebuiltSeq is the project's rebuild
// marker (project_seq_counters.rebuilt_seq, 0 if never rebuilt) and epoch is
// its incarnation marker (project_seq_counters.project_epoch, 0 if the project
// has no counter row) — all strictly ordering/identity keys, NEVER counts
// (server_seq has harmless gaps from idempotent replays). A request with a
// matching `If-None-Match` returns 304 before any cells row is read. Full
// (non-delta) responses additionally carry `maxServerSeq` (= GREATEST of the
// seq pair) and `projectEpoch` in the JSON body so cross-origin clients can
// build their next `?since=`/`?epoch=` cursor without reading response headers.
//
// Incarnation (AQU-943): wiping a project's rows and re-migrating it under the
// same deterministic ids restarts the seq allocator, so a warm client's cursor
// can sit ABOVE the whole new history and every delta answers "nothing newer".
// The epoch — stamped when the seq-counter row is created — is what makes that
// visible; see the gates in the `since` branch below.
//
// Ordering: cells are returned in **anchor-chain order**. The chain head is
// the cell with `anchor_cell_id IS NULL`; the next cell is the one whose
// `anchor_cell_id` equals the head's `cell_id`; and so on. When two cells
// claim the same anchor (importer inserted siblings) we use `event_id` lex
// order as the deterministic tiebreaker — matches spec §03-data-model
// "Ordering inside a file."
//
// When both sides are requested, the chain is walked independently per
// side. The client pairs by `cell_id` (AD-9) after receiving the rows.
//
// Auth: sync-token JWT scoped to `projectId`; minimum role viewer (100).

import { verifyTokenForProject } from "../auth"
import type { AiDraftProvenance } from "./types"
import { PENDING_ALLOC_TTL_MS } from "./event-insert"
import { sourceOrTargetLaneSql, targetLaneDualReadBinds } from "./lane-id-sql"
import { cellMetadataWireSql } from "../../../db/shared/cell-metadata-sql"
import { grantedLaneIds, scopeReadClause, targetVisibilityClause, visibilityCacheToken, visibleLanesForRead } from "./lane-read-wall"
import { coloOrderCache, setColoOrderCacheForTests } from "./cells-order-cache"
import {
  getVirtualFileHead,
  loadVirtualSourceFile,
  virtualSourcePinHash,
  type VirtualSourceRow,
} from "../../../db/shared/virtual-source-store"

export interface CellsReadEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  /** AQU-730: "1" enforces lane grants on this read. Unset = every lane (today). */
  LANE_READ_WALL?: string
  /** AQU-2459 Phase B: R2 bucket holding revision manifests for virtual source files. */
  SNAPSHOTS?: R2Bucket
}

interface CellRowRaw {
  cell_id: string
  side: "source" | "target"
  /** AQU-538: target-language lane. '' = default lane; always '' on source rows. */
  target_lang: string
  value: string
  value_html: string | null
  type: string | null
  canonical_ref: string | null
  anchor_cell_id: string | null
  event_id: string
  source_event_id: string | null
  last_editor: string | null
  last_edit_at: number
  validated: number
  ai_drafted: number
  ai_draft: AiDraftProvenance | string | null
  word_count: number
  endorsement_count: number
  start_ms: number | null
  end_ms: number | null
  medium: string | null
  sequence_index: number | null
  transcription: string | null
  camera_state: string | null
  /** JSONB — the driver hands back a parsed object, but a text executor may
   *  surface it as a string (parsed defensively in mapRow). */
  metadata: Record<string, unknown> | string | null
  /** AQU-1240: opaque lanes.id. Null while backfill is in flight. */
  lane_id: string | null
  /** AQU-1422: epoch-ms the cell was parked, NULL when visible. Only ever set
   *  on the shared source row — see the column comment in db/postgres/schema.sql.
   *  Absent on a pre-0112 database or a hand-built fixture. */
  hidden_at?: number | null
  /** COMEANDSEE slice 2 (migration 0221): what a Pull linked text put on this
   *  target line; NULL when none. Absent on a pre-0221 database. */
  pulled_text?: string | null
}

interface CellRowOut {
  cellId: string
  side: "source" | "target"
  /** AQU-538: target-language lane. '' = default lane; always '' on source rows. */
  targetLang: string
  value: string
  valueHtml: string | null
  type: string | null
  canonicalRef: string | null
  anchorCellId: string | null
  eventId: string
  sourceEventId: string | null
  lastEditor: string | null
  lastEditAt: number
  validated: boolean
  aiDrafted: boolean
  aiDraft: AiDraftProvenance | null
  wordCount: number
  endorsementCount: number
  startMs: number | null
  endMs: number | null
  medium: string | null
  sequenceIndex: number | null
  transcription: string | null
  cameraState: string | null
  metadata: Record<string, unknown> | null
  /** AQU-1240: opaque lanes.id. Null while backfill is in flight. */
  laneId?: string | null
  /** AQU-2459 Phase B: 122-bit normalized source content hash on virtual source rows. */
  sourceContentHash?: string
  /**
   * AQU-1422: true while this cell is parked. OMITTED (not `false`) on a visible
   * row — a 30k-cell Bible file would otherwise pay ~15 bytes per row for a field
   * that is false on effectively all of them. Only ever emitted on the SOURCE
   * row; consumers resolve a cell's visibility from there.
   */
  hidden?: boolean
  /**
   * COMEANDSEE slice 2 (board 80 I): on a target row, the exact text the last
   * Pull linked text put there (`cells.pulled_text`). OMITTED when there is
   * none (nearly every row), like `hidden`, so ordinary files pay nothing for
   * it. Read by an open Dub to say "subtitle changed · Pull again".
   */
  pulledText?: string
}

/** JSONB comes back as a parsed object from the Postgres driver; a text
 *  executor (or a JSON-as-text shim) may hand back a string instead — parse
 *  it defensively so the client always sees `metadata?: object | null`. */
function parseMetadata(
  raw: Record<string, unknown> | string | null,
): Record<string, unknown> | null {
  if (raw == null) return null
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null
    } catch {
      return null
    }
  }
  return raw
}

function parseAiDraft(raw: AiDraftProvenance | string | null): AiDraftProvenance | null {
  if (raw == null) return null
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as AiDraftProvenance
      return parsed && typeof parsed === "object" ? parsed : null
    } catch {
      return null
    }
  }
  return raw
}

function mapRow(row: CellRowRaw): CellRowOut {
  return {
    cellId: row.cell_id,
    side: row.side,
    targetLang: row.target_lang ?? "",
    value: row.value,
    valueHtml: row.value_html,
    type: row.type,
    canonicalRef: row.canonical_ref,
    anchorCellId: row.anchor_cell_id,
    eventId: row.event_id,
    sourceEventId: row.source_event_id,
    lastEditor: row.last_editor,
    lastEditAt: row.last_edit_at,
    validated: row.validated === 1,
    aiDrafted: row.ai_drafted === 1,
    aiDraft: row.ai_drafted === 1 ? parseAiDraft(row.ai_draft) : null,
    wordCount: row.word_count,
    endorsementCount: row.endorsement_count ?? 0,
    startMs: row.start_ms,
    endMs: row.end_ms,
    medium: row.medium,
    sequenceIndex: row.sequence_index,
    transcription: row.transcription,
    cameraState: row.camera_state,
    metadata: parseMetadata(row.metadata),
    laneId: row.lane_id ?? null,
    // Absent, not `false`, on a visible row — keeps this shape identical to
    // cell-row-serialize.ts's (guarded by the by-ids byte-identity test).
    ...(row.hidden_at != null ? { hidden: true as const } : {}),
    ...(row.side === "target" && row.pulled_text != null ? { pulledText: row.pulled_text } : {}),
  }
}

function mapVirtualSourceRow(row: VirtualSourceRow): CellRowOut {
  return {
    cellId: row.cell_id,
    side: "source",
    targetLang: "",
    value: row.value,
    valueHtml: row.value_html,
    type: row.type,
    canonicalRef: row.canonical_ref,
    anchorCellId: row.anchor_cell_id,
    eventId: row.event_id,
    sourceEventId: null,
    lastEditor: row.last_editor,
    lastEditAt: row.last_edit_at,
    validated: false,
    aiDrafted: false,
    aiDraft: null,
    wordCount: row.word_count,
    endorsementCount: 0,
    startMs: row.start_ms,
    endMs: row.end_ms,
    medium: row.medium,
    sequenceIndex: row.sequence_index,
    transcription: row.transcription,
    cameraState: row.camera_state,
    metadata: row.metadata,
    laneId: row.lane_id,
    sourceContentHash: virtualSourcePinHash(row),
    ...(row.hidden_at != null ? { hidden: true as const } : {}),
  }
}

/**
 * Walk the anchor chain for one side. Builds an index by anchor_cell_id
 * → ordered list of children (sorted by event_id for the sibling tiebreak),
 * then descends from the head (anchor_cell_id IS NULL).
 *
 * O(n) — every row is visited exactly once both at index build and at walk
 * time. Robust to cycles via the `visited` set; a malformed projection
 * (cycle) returns whatever chain prefix was reachable before the loop.
 *
 * Orphan cells (those whose anchor doesn't resolve to a known cell on this
 * side) are appended at the tail: each orphan ROOT in event_id order with
 * its own sub-chain walked behind it (AQU-931 — a dangling anchor must not
 * scatter the cells that still chain together), then any cycle remnants
 * flat in event_id order — they'd otherwise drop out entirely, which is
 * the wrong default for a read API that should surface everything in the
 * projection.
 */
/**
 * What the chain walk needs of a row. Exported (AQU-1278) so the plan board's
 * "first outstanding cell" read can order a document's cells exactly as the
 * editor does, rather than growing a second idea of document order.
 */
export interface AnchorChainRow {
  cell_id: string
  anchor_cell_id: string | null
  event_id: string
}

/**
 * The narrow projection the ordering read selects on a chain-cache miss
 * (AQU-1160): enough to walk and to key the per-side/lane page lookup, so a
 * cold isolate never reads a file's full row values just to order it.
 */
type OrderRow = Pick<CellRowRaw, "cell_id" | "side" | "target_lang" | "lane_id" | "anchor_cell_id" | "event_id">

/** Default-lane tag ('') first, then other tags, lane id as the tiebreak.
 *  Identity is lane_id: two lanes are never one walk just because their tags agree. */
function targetLanesInWalkOrder(rows: OrderRow[]): OrderRow[][] {
  const byLane = new Map<string, OrderRow[]>()
  for (const r of rows) {
    const id = r.lane_id ?? ""
    const bucket = byLane.get(id)
    if (bucket) bucket.push(r)
    else byLane.set(id, [r])
  }
  return [...byLane.entries()]
    .sort((a, b) => {
      const ta = a[1][0]?.target_lang ?? ""
      const tb = b[1][0]?.target_lang ?? ""
      if (ta !== tb) return ta < tb ? -1 : 1
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0
    })
    .map(([, group]) => group)
}

export function walkAnchorChain<T extends AnchorChainRow>(rows: T[]): T[] {
  if (rows.length === 0) return []

  // anchor_cell_id (null → "") → ordered children by event_id.
  const byAnchor = new Map<string, T[]>()
  const cellIds = new Set<string>()
  for (const r of rows) {
    cellIds.add(r.cell_id)
    const key = r.anchor_cell_id ?? ""
    let bucket = byAnchor.get(key)
    if (!bucket) {
      bucket = []
      byAnchor.set(key, bucket)
    }
    bucket.push(r)
  }
  for (const bucket of byAnchor.values()) {
    bucket.sort((a, b) => (a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0))
  }

  const ordered: T[] = []
  const visited = new Set<string>()
  const byEventId = (a: T, b: T): number =>
    a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0

  // Depth-first descent. Each cell's id becomes the anchor key for the next
  // layer. We process siblings in ascending event_id order: the first
  // sibling's whole sub-chain is emitted before moving to the next sibling.
  // Iterative to avoid stack overflow on Bible-sized files (~30k cells per
  // side).
  //
  // The stack carries (anchorKey, indexIntoChildren) frames so we can
  // resume after recursing into a child. Visiting a child appends it to
  // `ordered` and pushes a new frame for its descendants.
  type Frame = { key: string; i: number }
  const descend = (rootKey: string): void => {
    const stack: Frame[] = [{ key: rootKey, i: 0 }]
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      const children = byAnchor.get(top.key)
      if (!children || top.i >= children.length) {
        stack.pop()
        continue
      }
      const child = children[top.i]
      top.i++
      if (visited.has(child.cell_id)) continue
      visited.add(child.cell_id)
      ordered.push(child)
      stack.push({ key: child.cell_id, i: 0 })
    }
  }
  descend("") // "" = null anchor (head)

  // Orphan ROOTS: cells whose anchor points to a non-existent cell on this
  // side (a retracted heading/milestone — AQU-931). Flat-appending every
  // unreachable row would scatter whole sub-chains in event_id (effectively
  // random) order, because a dangling anchor strands not just the cell but
  // everything chained behind it. Instead, promote each orphan root in
  // event_id order and walk its descendants, so runs that still chain
  // together stay contiguous behind their orphaned head.
  if (visited.size < rows.length) {
    const roots: T[] = []
    for (const r of rows) {
      if (visited.has(r.cell_id)) continue
      if (r.anchor_cell_id !== null && !cellIds.has(r.anchor_cell_id)) roots.push(r)
    }
    roots.sort(byEventId)
    for (const root of roots) {
      if (visited.has(root.cell_id)) continue
      visited.add(root.cell_id)
      ordered.push(root)
      descend(root.cell_id)
    }
  }

  // Cycle remnants: anchor resolves to a known cell yet the walk never
  // reached them (a malformed projection). Stable flat order by event_id —
  // they'd otherwise drop out entirely, which is the wrong default for a
  // read API that should surface everything in the projection.
  if (visited.size < rows.length) {
    const orphans: T[] = []
    for (const r of rows) {
      if (!visited.has(r.cell_id)) orphans.push(r)
    }
    orphans.sort(byEventId)
    ordered.push(...orphans)
  }

  return ordered
}

interface Cursor {
  /** Index into the ordered chain to resume from. */
  offset: number
  /** AQU-1841: the watermark this stream's ordering was pinned at. Absent on
   *  a cursor minted before AQU-1841, which pages exactly as it did then. */
  pin?: CursorPin
}

/** AQU-1841: the ordering a stream was pinned to, carried in its cursor.
 *
 *  Before this, a page's cursor was a bare offset into "whatever ordering the
 *  server computes for the CURRENT watermark". Any peer commit mid-stream
 *  moved that watermark, so the chain cache missed and every later page paid
 *  another full-file walk — and the ordering it walked was a different one,
 *  which is the torn-snapshot hazard `streamFileCells` refuses to mint a
 *  `?since=` cursor from. Pinning the watermark in the cursor lets later
 *  pages ask for the SAME ordering the stream started on.
 *
 *  A cursor is client-supplied, so this carries only the WATERMARK — never the
 *  cache key. The key is rebuilt server-side from these numbers plus the
 *  caller's OWN visibility token (`makeEtag(fileId, …, visibility)`): the
 *  ordering a pin can reach is therefore always one built for this caller's
 *  lane grants. Carrying the ETag itself would have let a lane-scoped reader
 *  pin an unscoped reader's key — which is fully predictable, since every
 *  component of it but the (empty) visibility token is advertised — and be
 *  served an ordering over lanes the AQU-730 wall hides from them. */
interface CursorPin {
  /** MAX(server_seq) over the file at pin time — the ETag's seq component. */
  maxSeq: number
  /** The projection-rebuild marker at pin time (audit B5). A rebuild changes
   *  cells without minting events, so a pin from before one is retired. */
  rebuiltSeq: number
  /** AQU-943 incarnation the pin belongs to. A mismatch retires the pin. */
  epoch: number
  /** The `maxServerSeq` that watermark advertised, carrying the AQU-1005
   *  pending-allocation clamp it was minted under. Re-advertised on every page
   *  served from the pinned ordering — never RAISED above this value, so the
   *  whole stream is one consistent snapshot the client may resume from, and
   *  a forged value can only ever cost its own author a re-read. */
  seq: number
}

function decodePin(raw: unknown): CursorPin | undefined {
  if (typeof raw !== "object" || raw === null) return undefined
  const p = raw as Record<string, unknown>
  for (const k of ["maxSeq", "rebuiltSeq", "epoch", "seq"]) {
    const v = p[k]
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) return undefined
  }
  return {
    maxSeq: p.maxSeq as number,
    rebuiltSeq: p.rebuiltSeq as number,
    epoch: p.epoch as number,
    seq: p.seq as number,
  }
}

/** The chain-cache ETag a pin names, rebuilt under the CALLER's visibility. */
function pinnedEtag(fileId: string, pin: CursorPin, visibility: string): string {
  return makeEtag(
    fileId,
    { maxSeq: pin.maxSeq, rebuiltSeq: pin.rebuiltSeq, epoch: pin.epoch, pendingFloor: null },
    visibility,
  )
}

// ─── AQU-1160: ordered-id chain cache ───────────────────────────────────────
//
// The full-file read + in-memory anchor-chain walk above is O(file size) —
// correct (it's the tested oracle every fallback below defers to) but a
// 500-row page on a 30k-cell file paid the cost of materializing and walking
// every row on EVERY page. This cache breaks that: the FIRST page request for
// a given (project, file, side, lane, ETag) still pays the full walk (there's
// no way around computing the order at least once without a persisted
// position column — a bigger change than this ticket takes on, see the
// SWARM-TODO in the PR/issue comment), but it remembers the resulting
// ORDERED LIST OF IDS (not the row data — cheap, ~40 bytes/id) so every
// subsequent page for the same version is a single bounded
// side/lane-scoped `cell_id = ANY(...)` point lookup sized to the page,
// served by idx_cells_file_scan (project, file, side, lane_id, cell_id).
//
// Keyed by the response ETag: that string is already the exact "identity of
// current full state" value this route computes for conditional reads
// (fileId + epoch + rebuiltSeq + maxSeq — see makeEtag), so any write that
// would change ordering, add/remove/change a row, or rebuild/re-incarnate the
// project changes the key and the cache misses safely. Never used for the
// `cellIds=` fast path (unpaginated, order is the caller's request order) or
// the `since=` delta path (unordered by design).
//
// AQU-1885: two tiers, both keyed by the same string. The isolate-local `Map`
// below, and behind it the colo-shared Workers Cache API
// (`./cells-order-cache.ts`), so a later page of the same stream landing on a
// DIFFERENT isolate still finds the ordering its first page built instead of
// re-walking the file and tearing the snapshot. Still not durable: a page
// served by another colo walks once, and an entry is evictable at any time.
// Correctness never depends on a hit — a miss is a narrow ordering read plus
// the full walk, which is the tested oracle. The remaining caveat is the very
// first page of a newly-opened file, which has no ordering to find in either
// tier; closing that needs the materialized `cells.position` column
// `03-data-model.md` already specifies (AQU-1885 records the costing).
/** The page lookup's lane predicate. Exported so the plan test explains the
 *  same shape the route runs (AQU-1611). */
export const CELLS_PAGE_LANE_PREDICATE = "(side = ? AND lane_id = ? AND cell_id = ANY(?::text[]))"

interface ChainCacheItem {
  cellId: string
  side: "source" | "target"
  laneId: string
}

async function readPageValues(db: AquillaDb, columns: string, projectId: string, fileId: string, items: ChainCacheItem[]): Promise<CellRowOut[]> {
  if (items.length === 0) return []
  // Group by side/lane so each lookup uses the full composite index with
  // one array parameter, rather than thousands of OR-expanded tuples.
  const groups = new Map<string, { side: string; lane: string; ids: string[] }>()
  for (const item of items) {
    const key = JSON.stringify([item.side, item.laneId])
    const group = groups.get(key) ?? { side: item.side, lane: item.laneId, ids: [] }
    group.ids.push(item.cellId)
    groups.set(key, group)
  }
  const pageBinds: unknown[] = [projectId, fileId]
  const predicates = [...groups.values()].map((group) => {
    // postgres.js unsafe() does not infer array parameter types. Bind an
    // explicitly escaped array literal; cell IDs remain parameter values.
    const ids = `{${group.ids.map(id => `"${id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`
    pageBinds.push(group.side, group.lane, ids)
    return CELLS_PAGE_LANE_PREDICATE
  })
  const pageParts = [
    `SELECT ${columns}`,
    "FROM cells",
    "LEFT JOIN public.lanes wl ON wl.project_id = cells.project_id AND wl.id = cells.lane_id",
    "WHERE cells.project_id = ? AND cells.file_id = ?",
    `AND (${predicates.join(" OR ")})`,
  ]
  const pageRes = await db
    .prepare(pageParts.join(" "))
    .bind(...pageBinds)
    .all<CellRowRaw>()
  const bySlot = new Map<string, CellRowRaw>()
  for (const r of pageRes.results) bySlot.set(`${r.side} ${r.lane_id ?? ""} ${r.cell_id}`, r)
  const cells: CellRowOut[] = []
  for (const item of items) {
    const row = bySlot.get(`${item.side} ${item.laneId} ${item.cellId}`)
    if (row) cells.push(mapRow(row))
  }
  return cells
}

interface ChainCacheEntry {
  items: ChainCacheItem[]
  cachedAt: number
}

const CHAIN_CACHE_MAX_ENTRIES = 32
const CHAIN_CACHE_TTL_MS = 10 * 60 * 1000
// Upper bound on the SUM of cached ids across all entries. Each item is a
// small object (~100 bytes with V8 overhead for a ~30-char cell id + side +
// lane), so 200K ids is ~20MB worst case — comfortably inside a Worker
// isolate's 128MB even alongside the request itself. A single file larger
// than this is simply not cached (falls back to the full walk, which is the
// pre-cache behavior, never wrong).
const CHAIN_CACHE_MAX_TOTAL_ITEMS = 200_000

// One module-level (isolate-local) Map, NOT keyed on the AquillaDb instance:
// index.ts constructs a fresh PostgresDb for EVERY request, so a per-db
// WeakMap could never hit across the sequential page requests this cache
// exists for (every page re-ran the full-file SELECT in production).
//
// AQU-1841: a continuation request looks this cache up under the watermark
// its CURSOR pinned, falling back to the live one. Without that, a single peer
// commit mid-stream moved the live ETag and every remaining page missed and
// re-walked the whole file — ~60 full-file scans to open a 30k-cell file while
// someone else edits it. The pinned lookup is also what makes the stream one
// consistent snapshot rather than a sequence of offsets into orderings that
// keep changing underneath it.
//
// Staleness: the key embeds the response ETag, which is recomputed from the
// watermark query on every request (fetchWatermarks → makeEtag:
// fileId + projectEpoch + rebuiltSeq + maxSeq). Any write to the project
// bumps maxSeq (a rebuild bumps rebuiltSeq, a re-incarnation bumps the
// epoch), so a post-write request computes a different key and misses. The
// cache can therefore never serve an ordering older than the watermark the
// same request just read. `fileId` alone is not a safe cross-project key
// (nothing enforces global fileId uniqueness at this layer), so the key
// also carries `projectId`.
const chainCache = new Map<string, ChainCacheEntry>()
let chainCacheTotalItems = 0

/** Test-only: isolated test databases in one process all use the same
 *  project/file ids with identical zero watermarks, so their ETags collide;
 *  reset between tests to keep them independent.
 *
 *  AQU-1885: clears BOTH tiers by default, so "the ordering is gone" in a test
 *  still means gone — not merely evicted from this isolate while the
 *  colo-shared copy answers. Pass `keepColo` to model the one case AQU-1885
 *  exists for: the same stream's next page served by a DIFFERENT isolate of
 *  the same colo. */
export function resetChainCacheForTests(opts?: { keepColo?: boolean }): void {
  chainCache.clear()
  chainCacheTotalItems = 0
  if (!opts?.keepColo) setColoOrderCacheForTests(null)
}

function chainCacheKey(
  projectId: string,
  etag: string,
  sideFilter: "source" | "target" | null,
  laneFilter: string | null,
  paired: boolean,
): string {
  // `null` (every target lane) must not share a slot with `''` (the blank bridge).
  const laneKey = laneFilter === null ? "*" : `=${laneFilter}`
  return `${projectId} ${etag} ${sideFilter ?? "*"} ${laneKey} ${paired}`
}

/** Keep every side/lane of a cell together, even across a page boundary. */
function completePageStart<T>(items: T[], offset: number, paired: boolean, id: (item: T) => string): number {
  // A write can shift an offset into the middle of a group. Re-deliver that
  // whole group rather than certifying a partial row as safe to edit.
  while (paired && offset > 0 && offset < items.length && id(items[offset - 1]) === id(items[offset])) offset--
  return offset
}

/** AQU-2094: the `?pageSize=` cursors (see the header). Each page ends where
 *  `completePageEnd` ends it, so these are the `nextCursor`s fetching the
 *  pages in turn would produce. */
function laterPageCursors<T>(items: T[], from: number, pageSize: number, paired: boolean, id: (item: T) => string, pin: CursorPin | null): string[] {
  const cursors: string[] = []
  for (let offset = from; offset < items.length; offset = completePageEnd(items, offset, pageSize, paired, id)) {
    cursors.push(encodeCursor({ offset, ...(pin ? { pin } : {}) }))
  }
  return cursors
}

function completePageEnd<T>(items: T[], offset: number, limit: number, paired: boolean, id: (item: T) => string): number {
  let end = Math.min(offset + limit, items.length)
  if (paired) {
    while (end > offset && end < items.length && id(items[end - 1]) === id(items[end])) end++
  }
  return end
}

function chainCacheDelete(key: string): void {
  const entry = chainCache.get(key)
  if (!entry) return
  chainCache.delete(key)
  chainCacheTotalItems -= entry.items.length
}

function chainCacheGet(key: string): ChainCacheEntry | null {
  const entry = chainCache.get(key)
  if (!entry) return null
  if (Date.now() - entry.cachedAt > CHAIN_CACHE_TTL_MS) {
    chainCacheDelete(key)
    return null
  }
  // Touch for recency: re-insert so Map's insertion-order iteration doubles
  // as a cheap LRU for the eviction below.
  chainCache.delete(key)
  chainCache.set(key, entry)
  return entry
}

function chainCacheSet(key: string, entry: ChainCacheEntry): void {
  chainCacheDelete(key)
  if (entry.items.length > CHAIN_CACHE_MAX_TOTAL_ITEMS) return
  chainCache.set(key, entry)
  chainCacheTotalItems += entry.items.length
  while (
    chainCache.size > CHAIN_CACHE_MAX_ENTRIES ||
    chainCacheTotalItems > CHAIN_CACHE_MAX_TOTAL_ITEMS
  ) {
    const oldest = chainCache.keys().next().value
    if (oldest === undefined) break
    chainCacheDelete(oldest)
  }
}

function encodeCursor(c: Cursor): string {
  return btoa(JSON.stringify(c))
}

function decodeCursor(s: string | null): Cursor | null {
  if (!s) return null
  try {
    const parsed = JSON.parse(atob(s)) as Cursor
    if (typeof parsed.offset !== "number" || parsed.offset < 0) return null
    // A malformed pin degrades to an unpinned cursor (the pre-AQU-1841 read),
    // never to a rejected cursor — that would silently restart the stream.
    const pin = decodePin((parsed as { pin?: unknown }).pin)
    return pin ? { offset: parsed.offset, pin } : { offset: parsed.offset }
  } catch {
    return null
  }
}

const PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/files\/([^/]+)\/cells$/

const DEFAULT_LIMIT = 500
const MAX_LIMIT = 2000

// Above this many changed cells a delta is no longer cheaper than a full
// stream (and the unpaginated response would balloon) — tell the client to
// resync. Bulk imports / bulk completions are the realistic way past it.
const DELTA_RESYNC_LIMIT = 500

// AQU-1842: what the changed-cell probe asks Postgres for — the cap plus one.
// One row past the cap is all the resync gate needs: the gate only ever asks
// "more than DELTA_RESYNC_LIMIT?", so row 502 onwards is work whose answer is
// already decided. Without it a client back from a week offline, or one whose
// cursor predates a bulk import or an agent apply, pulls every changed cell id
// in the range into the Worker and serializes it into the array, just to be
// told to resync.
const DELTA_PROBE_LIMIT = DELTA_RESYNC_LIMIT + 1

interface Watermarks {
  /** MAX(server_seq) over the file's events; 0 for files with no events. */
  maxSeq: number
  /** The project's rebuild marker (audit B5): the seq the last projection
   *  rebuild allocated when it finished, 0 if never rebuilt. A rebuild
   *  changes cells without minting events, so maxSeq alone cannot see it. */
  rebuiltSeq: number
  /** The project's incarnation marker (AQU-943): the stamp minted when the
   *  seq-counter row was created. 0 when the project has no counter row yet. */
  epoch: number
  /** AQU-1005 fence: one below the oldest live (unsettled, unexpired) seq
   *  allocation, null when nothing is pending. Clamps the ADVERTISED cursor
   *  only — delivery and the ETag stay on maxSeq, so a 304 can never strand
   *  a client: when the straggler commits, maxSeq moves, the ETag misses,
   *  and the delta from the clamped cursor re-covers the straggler's rows. */
  pendingFloor: number | null
}

/** The ETag / `?since=` watermark set, in one round-trip (every subquery is an
 *  indexed point/range read). `Number()` normalizes the BIGINTs, which
 *  different executors surface as number | string | bigint. */
async function fetchWatermarks(
  db: AquillaDb,
  projectId: string,
  fileId: string,
): Promise<Watermarks> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COALESCE(MAX(server_seq), 0) FROM events WHERE project_id = ? AND file_id = ?) AS max_seq,
         (SELECT rebuilt_seq FROM project_seq_counters WHERE project_id = ?) AS rebuilt_seq,
         (SELECT project_epoch FROM project_seq_counters WHERE project_id = ?) AS project_epoch,
         (SELECT MIN(first_seq) - 1 FROM seq_allocations
            WHERE project_id = ? AND created_at > now() - (? * interval '1 millisecond')) AS pending_floor`,
    )
    .bind(projectId, fileId, projectId, projectId, projectId, PENDING_ALLOC_TTL_MS)
    .first<{
      max_seq: number | string | bigint
      rebuilt_seq: number | string | bigint | null
      project_epoch: number | string | bigint | null
      pending_floor: number | string | bigint | null
    }>()
  return {
    maxSeq: Number(row?.max_seq ?? 0),
    // NULL when the project has no counter row yet (never wrote post-allocator,
    // never rebuilt) — behaves exactly as before the rebuild marker existed.
    rebuiltSeq: Number(row?.rebuilt_seq ?? 0),
    // NULL for the same reason. 0 = "no incarnation known"; a client can never
    // hold a cursor from a project that never allocated a seq, so the epoch
    // gate below is a no-op in that case rather than a forced resync.
    epoch: Number(row?.project_epoch ?? 0),
    // NULL when no writer is mid-flight — the overwhelmingly common case.
    pendingFloor: row?.pending_floor == null ? null : Number(row.pending_floor),
  }
}

/** rebuiltSeq is folded in so conditional reads MISS after a rebuild even
 *  though MAX(server_seq) did not move; epoch likewise so they MISS after the
 *  project was wiped and re-created under the same ids (AQU-943), where
 *  MAX(server_seq) can even move BACKWARDS. */
function makeEtag(fileId: string, w: Watermarks, visibility = ""): string {
  return `"${fileId}:${w.epoch}:${w.rebuiltSeq}:${w.maxSeq}${visibility}"`
}

/** The watermark advertised to clients as `maxServerSeq` (their next `?since=`
 *  cursor). Including rebuiltSeq is what terminates the resync: the full
 *  refetch hands back a cursor at/above the marker, so the client's next
 *  delta passes the `since < rebuiltSeq` gate instead of looping. Safe: no
 *  event at or below rebuiltSeq can ever be minted later (the rebuild bumped
 *  the allocator to it), so no delta is skipped. */
function advertisedSeq(w: Watermarks): number {
  const unclamped = Math.max(w.maxSeq, w.rebuiltSeq)
  return w.pendingFloor == null ? unclamped : Math.min(unclamped, w.pendingFloor)
}

/** Loose If-None-Match comparison: any listed value (optionally W/-prefixed)
 *  equal to our strong ETag counts as a match. */
function ifNoneMatchMatches(headerValue: string | null, etag: string): boolean {
  if (!headerValue) return false
  return headerValue
    .split(",")
    .map((v) => v.trim().replace(/^W\//, ""))
    .some((v) => v === etag)
}

/** `private` — responses are authed and per-user-visible; `no-cache` — the
 *  browser may store but must revalidate (the ETag makes that a 304). */
function cacheHeaders(etag: string): HeadersInit {
  return { ETag: etag, "Cache-Control": "private, no-cache" }
}

/** Just the slice of `ExecutionContext` this route uses (AQU-1885): the
 *  colo-cache write is off the response's critical path. */
interface CellsReadCtx {
  waitUntil(promise: Promise<unknown>): void
}

export async function handleCellsReadRequest(
  request: Request,
  env: CellsReadEnv,
  ctx?: CellsReadCtx,
): Promise<Response | null> {
  const url = new URL(request.url)
  const match = url.pathname.match(PATH_RE)
  if (!match) return null
  if (request.method !== "GET") return null

  if (!env.SYNC_SECRET_KEY) {
    return new Response("SYNC_SECRET_KEY not configured", { status: 500 })
  }
  if (!env.AQUILLA_PG) {
    return new Response("AQUILLA_PG binding not configured", { status: 500 })
  }

  const projectId = decodeURIComponent(match[1])
  const fileId = decodeURIComponent(match[2])

  const authHeader = request.headers.get("Authorization") ?? ""
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null
  if (!token) {
    return new Response("missing Authorization header", { status: 401 })
  }

  const auth = await verifyTokenForProject(token, projectId, env.SYNC_SECRET_KEY)
  if (!auth.ok) {
    return new Response(auth.reason, { status: auth.status })
  }

  const qSide = url.searchParams.get("side")
  let sideFilter: "source" | "target" | null = null
  if (qSide !== null) {
    if (qSide !== "source" && qSide !== "target") {
      return new Response("invalid side: must be source or target", { status: 400 })
    }
    sideFilter = qSide
  }

  let limit = DEFAULT_LIMIT
  const qLimit = url.searchParams.get("limit")
  if (qLimit !== null) {
    const parsed = parseInt(qLimit, 10)
    if (!isNaN(parsed)) {
      limit = Math.min(MAX_LIMIT, Math.max(1, parsed))
    }
  }

  const cursor = decodeCursor(url.searchParams.get("cursor"))
  const qPageSize = cursor ? null : parseInt(url.searchParams.get("pageSize") ?? "", 10)
  const pageSize = qPageSize !== null && !isNaN(qPageSize) ? Math.min(MAX_LIMIT, Math.max(1, qPageSize)) : null
  // Opt-in row paging preserves the legacy side-ordered API for other readers.
  const paired = url.searchParams.get("paired") === "1" && sideFilter === null

  // AQU-538: optional lane filter — target rows only; source rows are always
  // included (the shared-source invariant). Absent (`null`) means every target
  // lane. Present and empty (`''`) is the blank bridge, the target lane whose
  // legacy_tag is `''`. The in-app client omits the param when it wants every
  // lane, so those two must stay distinct.
  const qLane = url.searchParams.get("lane")
  if (qLane !== null && qLane.length > 64) {
    return new Response("invalid lane: must be 64 characters or fewer", { status: 400 })
  }
  const laneFilter = qLane
  // AQU-730: when the wall is on, "no lane param" is no longer "every target
  // lane". Below Maintainer the response is cut to granted lanes. The token
  // is already verified above; 600+ and platform stay unrestricted (token "").
  const visibleLanes = visibleLanesForRead(env.LANE_READ_WALL, auth.claims)
  const laneIds = await grantedLaneIds(env.AQUILLA_PG, projectId, visibleLanes)
  // Wall off: a scoped member still only reads their lanes. The token keeps
  // their cached body off an unscoped member's ETag.
  const scopeClause = await scopeReadClause(env.AQUILLA_PG, projectId, auth.claims, laneIds)
  const visibility =
    (laneIds === null ? "" : visibilityCacheToken(new Set(laneIds))) + (scopeClause?.token ?? "")

  const qSince = url.searchParams.get("since")
  let since: number | null = null
  if (qSince !== null) {
    if (!/^\d+$/.test(qSince)) {
      return new Response("invalid since: must be a non-negative integer", { status: 400 })
    }
    since = Number(qSince)
  }

  // AQU-943: the incarnation the client's `?since=` cursor was minted against
  // (the `projectEpoch` handed back with that cursor). Omitted by pre-AQU-943
  // clients, which keeps their behavior exactly as it was; the seq-inversion
  // gate below still catches the common restarted-allocator case for them.
  const qEpoch = url.searchParams.get("epoch")
  let clientEpoch: number | null = null
  if (qEpoch !== null) {
    if (!/^\d+$/.test(qEpoch)) {
      return new Response("invalid epoch: must be a non-negative integer", { status: 400 })
    }
    clientEpoch = Number(qEpoch)
  }

  // Pull every row for the file in one query — anchor-chain ordering is
  // computed in memory. A Bible file is ~30k cells per side ≈ a few MB of
  // text; pulling once and ordering is faster than emitting one query per
  // chain step. For very large files this could be paginated by anchor key,
  // but the v1 SLO target is "open a project, render cells" and the chain
  // walk dominates only at >10x current file sizes.
  const columns =
    `cells.cell_id, cells.side, COALESCE(wl.legacy_tag, '') AS target_lang, cells.value, cells.value_html, cells.type, cells.canonical_ref, cells.anchor_cell_id, ` +
    "cells.event_id, cells.source_event_id, cells.last_editor, cells.last_edit_at, cells.validated, cells.ai_drafted, cells.ai_draft, cells.word_count, " +
    "cells.endorsement_count, cells.start_ms, cells.end_ms, " +
    `cells.medium, cells.sequence_index, cells.transcription, cells.camera_state, ${cellMetadataWireSql("cells")} AS metadata, cells.lane_id, cells.hidden_at, cells.pulled_text`

  // Per-cell fast path: when `cellIds=a,b,c` is present we skip chain walking
  // and just return matching rows. Used by the WS-triggered single-cell
  // revalidate path so a remote validate doesn't trigger a full file refetch.
  // Capped to keep this from being abused as a bulk read; legitimate WS
  // bursts coalesce to a handful of cells at most.
  const qCellIds = url.searchParams.get("cellIds")
  const cellIdsFilter = qCellIds
    ? qCellIds.split(",").map((s) => s.trim()).filter((s) => s.length > 0)
    : null
  if (cellIdsFilter && cellIdsFilter.length > 100) {
    return new Response("too many cellIds: maximum is 100 per request", { status: 400 })
  }

  // Conditional / delta machinery (audit M2-1). Skipped for the targeted
  // cellIds fast path, which stays exactly as it was. Both branches are
  // answered from the events log BEFORE the unbounded cells SELECT runs —
  // a 304 costs one MAX() query, a delta costs MAX() + a seq-range scan.
  //
  // Ordering note: the watermark is computed before the rows are read, so a
  // write landing in between yields rows NEWER than the advertised
  // maxServerSeq — the client's next `?since=` re-fetches those rows. Stale
  // in the safe direction, never the lossy one.
  let maxServerSeq: number | null = null
  let projectEpoch: number | null = null
  let etag: string | null = null
  // AQU-1841: kept beyond this block so the cursor-pin gates below can compare
  // a pin's rebuild marker / incarnation against the live ones.
  let liveWatermarks: Watermarks | null = null
  if (!cellIdsFilter || cellIdsFilter.length === 0) {
    const watermarks = await fetchWatermarks(env.AQUILLA_PG, projectId, fileId)
    liveWatermarks = watermarks
    maxServerSeq = advertisedSeq(watermarks)
    projectEpoch = watermarks.epoch
    etag = makeEtag(fileId, watermarks, visibility)
    if (ifNoneMatchMatches(request.headers.get("If-None-Match"), etag)) {
      return new Response(null, { status: 304, headers: cacheHeaders(etag) })
    }
    if (since !== null) {
      // The resync gate must use the UNCLAMPED max: a pending-allocation
      // clamp can legitimately sit BELOW a cursor the client already holds
      // from an earlier response, and that is not incarnation drift.
      const unclampedMax = Math.max(watermarks.maxSeq, watermarks.rebuiltSeq)
      // Rebuild gate (audit B5): a projection rebuild changed cells without
      // minting events, so the seq-range delta below cannot see it. Any
      // cursor minted before the rebuild finished predates rebuiltSeq —
      // hand back the same resync marker the >limit branch uses and let the
      // client fall back to a full stream.
      //
      // Incarnation gates (AQU-943): a project wiped and re-migrated under the
      // same deterministic ids restarts the seq allocator, so a warm client's
      // cursor points into a seq range that no longer means anything. Two
      // independent signals, both answering with the same resync marker:
      //
      //  1. Epoch mismatch — the client told us which incarnation minted its
      //     cursor and it isn't this one. Exact, and the only signal that
      //     survives a re-migration whose seq range OVERLAPS the old one.
      //     Skipped when either side is 0 (pre-AQU-943 client, or a project
      //     that has never allocated a seq — no cursor can exist for it).
      //  2. Seq inversion — the cursor sits ABOVE everything this project can
      //     currently advertise. Only a restarted allocator (or a hard event
      //     delete, which wants the same resync) can produce that, since
      //     server_seq is monotonic within an incarnation. Costs nothing and
      //     rescues pre-AQU-943 clients that send no epoch at all.
      //
      // The rebuild branch is additionally fenced by the ADVERTISED (clamped)
      // value (AQU-1005): when a live allocation predates the rebuild, the
      // pending floor sits BELOW rebuiltSeq, so the cursor we hand out would
      // itself fail `since < rebuiltSeq` — every client in the project would
      // full-refetch on every poll until the allocation settles. A cursor at
      // or above what we are currently advertising therefore never trips the
      // rebuild resync. Accepted cost: a stale pre-rebuild client whose cursor
      // happens to land in [pendingFloor, rebuiltSeq) sees pre-rebuild cell
      // state for at most PENDING_ALLOC_TTL_MS; when the floor lifts it gets
      // exactly one final resync and self-heals.
      if (
        (since < watermarks.rebuiltSeq && since < advertisedSeq(watermarks)) ||
        (clientEpoch !== null &&
          clientEpoch !== 0 &&
          watermarks.epoch !== 0 &&
          clientEpoch !== watermarks.epoch) ||
        since > unclampedMax
      ) {
        return Response.json(
          { resync: true, maxServerSeq, projectEpoch: watermarks.epoch },
          { headers: cacheHeaders(etag) },
        )
      }
      // AQU-2459: a `file.revision` rewrites many source rows under ONE event
      // with no cell_id, so the per-cell probe below cannot see it. A revision
      // past the cursor is a full resync.
      const revisionPast = await env.AQUILLA_PG.prepare(
        "SELECT 1 AS present FROM events WHERE project_id = ? AND file_id = ? AND server_seq > ? AND kind = 'file.revision' LIMIT 1",
      )
        .bind(projectId, fileId, since)
        .first<{ present: number }>()
      if (revisionPast) {
        return Response.json(
          { resync: true, maxServerSeq, projectEpoch },
          { headers: cacheHeaders(etag) },
        )
      }
      // Cells touched by any event past the cursor. cell_id IS NULL events
      // (file.rename, project-scoped) bump the watermark but change no rows.
      // idx_events_project_seq makes the seq-range scan cheap when `since`
      // is recent — the overwhelmingly common case (focus / post-commit).
      //
      // AQU-1842: bounded at DELTA_PROBE_LIMIT (the cap + 1). Under the cap the
      // LIMIT never bites, so the delta is exactly what it was; at or over it
      // the only thing the extra rows could tell us is a resync we already
      // know to send. The ids no longer reach the Worker, so a huge gap costs
      // 501 rows instead of every changed cell in the range.
      const changedRes = await env.AQUILLA_PG.prepare(
        "SELECT DISTINCT cell_id FROM events WHERE project_id = ? AND file_id = ? AND server_seq > ? AND cell_id IS NOT NULL LIMIT ?",
      )
        .bind(projectId, fileId, since, DELTA_PROBE_LIMIT)
        .all<{ cell_id: string }>()
      const changedCellIds = changedRes.results.map((r) => r.cell_id)
      // > the cap, i.e. the probe came back full: the gap is too wide to ship
      // as a delta. Equality cannot happen — the probe stops one row past.
      if (changedCellIds.length > DELTA_RESYNC_LIMIT) {
        return Response.json(
          { resync: true, maxServerSeq, projectEpoch },
          { headers: cacheHeaders(etag) },
        )
      }
      let deltaRows: CellRowRaw[] = []
      if (changedCellIds.length > 0) {
        const placeholders = changedCellIds.map(() => "?").join(", ")
        const deltaParts = [
          `SELECT ${columns}`,
          "FROM cells",
          "LEFT JOIN public.lanes wl ON wl.project_id = cells.project_id AND wl.id = cells.lane_id",
          `WHERE cells.project_id = ? AND cells.file_id = ? AND cells.cell_id IN (${placeholders})`,
          "AND cells.tombstoned_at IS NULL",
        ]
        const deltaBinds: unknown[] = [projectId, fileId, ...changedCellIds]
        if (sideFilter !== null) {
          deltaParts.push("AND side = ?")
          deltaBinds.push(sideFilter)
        }
        if (laneFilter !== null) {
          deltaParts.push(sourceOrTargetLaneSql())
          deltaBinds.push(...targetLaneDualReadBinds(projectId, laneFilter))
        }
        const deltaWall = targetVisibilityClause({
          laneIds,
          sideExpr: "side",
          laneIdExpr: "lane_id",
        })
        if (deltaWall) {
          deltaParts.push(deltaWall.sql)
          deltaBinds.push(...deltaWall.binds)
        }
        if (scopeClause) {
          deltaParts.push(scopeClause.sql)
          deltaBinds.push(...scopeClause.binds)
        }
        const deltaRes = await env.AQUILLA_PG.prepare(deltaParts.join(" "))
          .bind(...deltaBinds)
          .all<CellRowRaw>()
        deltaRows = deltaRes.results
      }
      const deltaOut: CellRowOut[] = deltaRows.map(mapRow)
      // AQU-2459 Phase B: for virtual source files, a target edit (or metadata
      // change) leaves no `side = 'source'` row in Postgres. Without the virtual
      // source row here, the client's `mergeCellsDelta` would replace the cell's
      // rows with `[targetOnly]` and drop the row from the editor!
      if (changedCellIds.length > 0 && sideFilter !== "target" && env.SNAPSHOTS) {
        const virtualHeadDelta = await getVirtualFileHead(env.AQUILLA_PG, projectId, fileId)
        if (virtualHeadDelta) {
          const virtualFileDelta = await loadVirtualSourceFile(
            env.AQUILLA_PG,
            env.SNAPSHOTS,
            projectId,
            fileId,
            { head: virtualHeadDelta },
          )
          if (virtualFileDelta) {
            const existingSourceIds = new Set(
              deltaOut.filter((r) => r.side === "source").map((r) => r.cellId),
            )
            for (const cid of changedCellIds) {
              if (existingSourceIds.has(cid)) continue
              const vrow = virtualFileDelta.byCellId.get(cid)
              if (vrow) deltaOut.push(mapVirtualSourceRow(vrow))
            }
          }
        }
      }
      // No chain-walk: delta rows carry their anchor pointers and the client
      // re-walks the merged set, so order here is irrelevant. A changed
      // cellId with no row below was deleted (or is side-filtered out).
      return Response.json(
        {
          delta: true,
          changedCellIds,
          cells: deltaOut,
          maxServerSeq,
          projectEpoch,
        },
        { headers: cacheHeaders(etag) },
      )
    }
  }

  // AQU-2459 Phase B: Pure virtual source file fast path.
  // Source cells live solely in the R2 revision manifest (isolate-cached by
  // immutable `manifest_r2_key`), merged with any sparse `side = 'source'`
  // overlays and joined against sparse Postgres `side = 'target'` rows.
  const virtualHead = env.SNAPSHOTS
    ? await getVirtualFileHead(env.AQUILLA_PG, projectId, fileId)
    : null
  if (virtualHead && env.SNAPSHOTS) {
    const virtualFile = await loadVirtualSourceFile(env.AQUILLA_PG, env.SNAPSHOTS, projectId, fileId, {
      head: virtualHead,
    })
    if (virtualFile) {
      let sourceOut: CellRowOut[] = []
      if (sideFilter !== "target") {
        if (cellIdsFilter && cellIdsFilter.length > 0) {
          for (const id of cellIdsFilter) {
            const found = virtualFile.byCellId.get(id)
            if (found) sourceOut.push(mapVirtualSourceRow(found))
          }
        } else {
          sourceOut = virtualFile.rows.map(mapVirtualSourceRow)
        }
      }

      let targetOut: CellRowOut[] = []
      if (sideFilter !== "source") {
        const tParts: string[] = [
          `SELECT ${columns}`,
          "FROM cells",
          "LEFT JOIN public.lanes wl ON wl.project_id = cells.project_id AND wl.id = cells.lane_id",
          "WHERE cells.project_id = ? AND cells.file_id = ? AND cells.side = 'target'",
        ]
        const tBinds: unknown[] = [projectId, fileId]
        if (cellIdsFilter && cellIdsFilter.length > 0) {
          const placeholders = cellIdsFilter.map(() => "?").join(", ")
          tParts.push(`AND cells.cell_id IN (${placeholders})`)
          tBinds.push(...cellIdsFilter)
        }
        if (laneFilter !== null) {
          tParts.push(sourceOrTargetLaneSql())
          tBinds.push(...targetLaneDualReadBinds(projectId, laneFilter))
        }
        const tWall = targetVisibilityClause({
          laneIds,
          sideExpr: "cells.side",
          laneIdExpr: "cells.lane_id",
        })
        if (tWall) {
          tParts.push(tWall.sql)
          tBinds.push(...tWall.binds)
        }
        if (scopeClause) {
          tParts.push(scopeClause.sql)
          tBinds.push(...scopeClause.binds)
        }
        const tRes = await env.AQUILLA_PG.prepare(tParts.join(" "))
          .bind(...tBinds)
          .all<CellRowRaw>()
        const rawTargets = tRes.results ?? []
        if (cellIdsFilter && cellIdsFilter.length > 0) {
          const byId = new Map<string, CellRowRaw[]>()
          for (const r of rawTargets) {
            const b = byId.get(r.cell_id)
            if (b) b.push(r)
            else byId.set(r.cell_id, [r])
          }
          for (const id of cellIdsFilter) {
            for (const r of byId.get(id) ?? []) targetOut.push(mapRow(r))
          }
        } else {
          const orderedTargets: CellRowRaw[] = []
          for (const laneGroup of targetLanesInWalkOrder(rawTargets)) {
            orderedTargets.push(...(walkAnchorChain(laneGroup) as CellRowRaw[]))
          }
          targetOut = orderedTargets.map(mapRow)
        }
      }

      let combined: CellRowOut[]
      if (cellIdsFilter && cellIdsFilter.length > 0) {
        const byId = new Map<string, CellRowOut[]>()
        for (const r of [...sourceOut, ...targetOut]) {
          const b = byId.get(r.cellId)
          if (b) b.push(r)
          else byId.set(r.cellId, [r])
        }
        combined = []
        for (const id of cellIdsFilter) {
          const b = byId.get(id)
          if (b) combined.push(...b)
        }
      } else if (paired) {
        const byCell = new Map<string, CellRowOut[]>()
        for (const r of sourceOut) {
          const b = byCell.get(r.cellId)
          if (b) b.push(r)
          else byCell.set(r.cellId, [r])
        }
        for (const r of targetOut) {
          const b = byCell.get(r.cellId)
          if (b) b.push(r)
          else byCell.set(r.cellId, [r])
        }
        combined = [...byCell.values()].flat()
      } else {
        combined = [...sourceOut, ...targetOut]
      }

      const vLivePin: CursorPin | null =
        liveWatermarks !== null
          ? {
              maxSeq: liveWatermarks.maxSeq,
              rebuiltSeq: liveWatermarks.rebuiltSeq,
              epoch: liveWatermarks.epoch,
              seq: maxServerSeq!,
            }
          : null
      const offset = completePageStart(combined, cursor?.offset ?? 0, paired, (r) => r.cellId)
      const pageEnd = completePageEnd(combined, offset, limit, paired, (r) => r.cellId)
      const pageCells = combined.slice(offset, pageEnd)
      const nextOffset = offset + pageCells.length
      const hasMore = nextOffset < combined.length

      return Response.json(
        {
          cells: pageCells,
          nextCursor: hasMore ? encodeCursor({ offset: nextOffset, ...(vLivePin ? { pin: vLivePin } : {}) }) : null,
          ...(pageSize !== null && hasMore
            ? { pageCursors: laterPageCursors(combined, nextOffset, pageSize, paired, (r) => r.cellId, vLivePin) }
            : {}),
          total: combined.length,
          ...(maxServerSeq !== null ? { maxServerSeq } : {}),
          ...(projectEpoch !== null ? { projectEpoch } : {}),
          ...(paired ? { completeRows: true } : {}),
        },
        etag ? { headers: cacheHeaders(etag) } : undefined,
      )
    }
  }

  // AQU-1160: cache applies only to the paginated whole-file/whole-side walk
  // — never to the targeted cellIds fast path (already bounded, order is the
  // caller's request order) and only when the watermark/ETag was computed
  // (i.e. cellIdsFilter is empty, same gate as the delta branch above).
  const useChainCache = etag !== null && (!cellIdsFilter || cellIdsFilter.length === 0)

  // AQU-1841: the ordering this page is served under. A continuation cursor
  // asks for the ordering its stream started on; the live watermark is the
  // fallback (and what a first page always pins).
  //
  // The pin is retired — and the stream re-pinned at the live watermark, which
  // is exactly the pre-AQU-1841 behavior — when it can no longer describe a
  // snapshot this project can still resume a delta from:
  //   • a different incarnation (AQU-943): the pinned seq range means nothing
  //     in this one, and ids are deterministic enough to collide;
  //   • a projection rebuild since the pin (audit B5): it changed cells
  //     without minting events, so a delta from the pinned seq cannot see it;
  //   • seq inversion (a pinned MAX(server_seq) above the file's current one):
  //     a hard event delete or a restarted allocator, both wanting a resync.
  const pin = cursor?.pin ?? null
  const pinLive =
    pin !== null &&
    liveWatermarks !== null &&
    pin.epoch === liveWatermarks.epoch &&
    pin.rebuiltSeq === liveWatermarks.rebuiltSeq &&
    pin.maxSeq <= liveWatermarks.maxSeq

  const livePin: CursorPin | null =
    liveWatermarks !== null
      ? {
          maxSeq: liveWatermarks.maxSeq,
          rebuiltSeq: liveWatermarks.rebuiltSeq,
          epoch: liveWatermarks.epoch,
          seq: maxServerSeq!,
        }
      : null

  let cacheKey: string | null = null
  let cached: ChainCacheEntry | null = null
  // The pin only pays off while the ordering it names is still cached. On a
  // miss we fall through to the live ordering (today's behavior): a page-to-
  // page watermark change is how the client learns the stream may be torn and
  // declines to mint a `?since=` cursor from it (audit B2).
  let servedPin: CursorPin | null = null
  // AQU-1885: which tier answered, for the hit log. "colo" is the whole point
  // of the second tier — a page of this stream served by an isolate that never
  // walked the file.
  let cachedTier: "isolate" | "colo" = "isolate"
  if (useChainCache) {
    const pinnedKey = pinLive
      ? chainCacheKey(projectId, pinnedEtag(fileId, pin!, visibility), sideFilter, laneFilter, paired)
      : null
    const liveKey = chainCacheKey(projectId, etag!, sideFilter, laneFilter, paired)
    if (pinnedKey) {
      const pinnedEntry = chainCacheGet(pinnedKey)
      if (pinnedEntry) {
        cacheKey = pinnedKey
        cached = pinnedEntry
        servedPin = pin
      }
    }
    if (!cached) {
      cacheKey = liveKey
      cached = chainCacheGet(liveKey)
    }
    // AQU-1885: the colo-shared tier. Tried in the same order and under the
    // same keys as the isolate-local one above, so a cross-isolate page keeps
    // the stream's pinned ordering instead of re-walking the file and
    // re-advertising the live watermark. A hit is promoted into this isolate's
    // map, so only the FIRST page on this isolate pays the Cache API read.
    if (!cached) {
      const colo = coloOrderCache()
      if (colo) {
        for (const key of pinnedKey ? [pinnedKey, liveKey] : [liveKey]) {
          let items: ChainCacheItem[] | null
          try {
            items = await colo.get(key)
          } catch (err) {
            // A cache the runtime refuses is a miss, never a failed read.
            console.error("[cells-read] colo order-cache read failed:", err)
            break
          }
          if (!items) continue
          const entry: ChainCacheEntry = { items, cachedAt: Date.now() }
          chainCacheSet(key, entry)
          cacheKey = key
          cached = entry
          cachedTier = "colo"
          if (key === pinnedKey) servedPin = pin
          break
        }
      }
    }
  }
  if (servedPin === null) servedPin = livePin

  // The seq a pinned page re-advertises. Never raised above what the pin was
  // minted under (that would strand an allocation the pin's clamp was fencing,
  // AQU-1005) and never above what this request could advertise on its own, so
  // a tampered `seq` costs only its author an extra read.
  const advertisedForPage =
    pin !== null && servedPin === pin && maxServerSeq !== null
      ? Math.min(servedPin.seq, maxServerSeq, Math.max(servedPin.maxSeq, servedPin.rebuiltSeq))
      : maxServerSeq

  if (cached) {
    const offset = completePageStart(cached.items, cursor?.offset ?? 0, paired, (r) => r.cellId)
    const pageItems = cached.items.slice(offset, completePageEnd(cached.items, offset, limit, paired, (r) => r.cellId))
    const nextOffset = offset + pageItems.length
    const hasMore = nextOffset < cached.items.length

    let cells: CellRowOut[] = []
    if (pageItems.length > 0) {
      // Bounded point lookup: exactly the page's rows, served by
      // idx_cells_file_scan (project_id, file_id, side, lane_id, cell_id)
      // — independent of file size (AQU-1160 AC1).
      cells = await readPageValues(env.AQUILLA_PG, columns, projectId, fileId, pageItems)
      console.log(`[cells-read] chain-cache hit file=${fileId} rows=${cells.length} page=${pageItems.length} totalOrdered=${cached.items.length} pinned=${servedPin === pin ? 1 : 0} tier=${cachedTier}`)
    }

    return Response.json(
      {
        cells,
        nextCursor: hasMore ? encodeCursor({ offset: nextOffset, ...(servedPin ? { pin: servedPin } : {}) }) : null,
        ...(pageSize !== null && hasMore ? { pageCursors: laterPageCursors(cached.items, nextOffset, pageSize, paired, (r) => r.cellId, servedPin) } : {}),
        total: cached.items.length,
        // AQU-1841: a page served from the pinned ordering re-advertises the
        // PINNED watermark, not the live one — the rows it delivered are that
        // snapshot's. Cells created after it are absent here and arrive
        // through the client's next delta; cells deleted after it resolve to
        // no row and are dropped the same way. A page served from the live
        // ordering advertises the live watermark, as before.
        maxServerSeq: advertisedForPage,
        // Unchanged: a pin whose epoch is not the live one was already retired
        // above, so the pinned and live incarnations are the same here.
        projectEpoch,
        ...(paired ? { completeRows: true } : {}),
      },
      { headers: cacheHeaders(etag!) },
    )
  }

  // Keep the watermark captured before both reads: an edit between ordering
  // and value hydration must remain eligible for the client's next delta.
  // Do not refresh that watermark after hydration.
  const parts: string[] = [
    `SELECT ${useChainCache ? "cells.cell_id, cells.side, cells.lane_id, COALESCE(wl.legacy_tag, '') AS target_lang, cells.anchor_cell_id, cells.event_id" : columns}`,
    "FROM cells",
    "LEFT JOIN public.lanes wl ON wl.project_id = cells.project_id AND wl.id = cells.lane_id",
    "WHERE cells.project_id = ? AND cells.file_id = ?",
  ]
  const binds: unknown[] = [projectId, fileId]
  if (sideFilter !== null) {
    parts.push("AND side = ?")
    binds.push(sideFilter)
  }
  if (cellIdsFilter && cellIdsFilter.length > 0) {
    const placeholders = cellIdsFilter.map(() => "?").join(", ")
    parts.push(`AND cell_id IN (${placeholders})`)
    binds.push(...cellIdsFilter)
  }
  if (laneFilter !== null) {
    parts.push(sourceOrTargetLaneSql())
    binds.push(...targetLaneDualReadBinds(projectId, laneFilter))
  }
  const wall = targetVisibilityClause({
    laneIds,
    sideExpr: "side",
    laneIdExpr: "lane_id",
  })
  if (wall) {
    parts.push(wall.sql)
    binds.push(...wall.binds)
  }
  if (scopeClause) {
    parts.push(scopeClause.sql)
    binds.push(...scopeClause.binds)
  }
  const sql = parts.join(" ")

  const result = await env.AQUILLA_PG.prepare(sql).bind(...binds).all<OrderRow | CellRowRaw>()
  const allRows = result.results
  if (useChainCache) {
    // Evidence for AQU-1160 AC1's baseline: this is the pre-cache, full-file
    // cost every page paid before this change. Compare against the
    // chain-cache hit log above.
    console.log(`[cells-read] chain-cache miss file=${fileId} rows=${allRows.length}`)
  }

  let ordered: OrderRow[]
  if (cellIdsFilter && cellIdsFilter.length > 0) {
    // Targeted read: skip chain walking; preserve request order so callers
    // patching by index can rely on it. Pagination is moot at this scale.
    const byId = new Map<string, OrderRow[]>()
    for (const r of allRows) {
      let bucket = byId.get(r.cell_id)
      if (!bucket) {
        bucket = []
        byId.set(r.cell_id, bucket)
      }
      bucket.push(r)
    }
    ordered = []
    for (const id of cellIdsFilter) {
      const bucket = byId.get(id)
      if (bucket) ordered.push(...bucket)
    }
  } else if (sideFilter === null) {
    // Chain-walk source and target independently; emit source first, then
    // target, each in chain order. The client pairs by cell_id.
    //
    // AQU-538: the walk dedupes by cell_id, so N target lanes for the same
    // cell must be walked PER LANE or sibling-lane rows silently drop.
    // Default lane ('') first, then added lanes in name order — for N=1
    // (only '' exists) the output is byte-identical to the pre-lane walk.
    const sourceRows: OrderRow[] = []
    const targetRows: OrderRow[] = []
    for (const r of allRows) {
      if (r.side === "source") sourceRows.push(r)
      else if (r.side === "target") targetRows.push(r)
    }
    ordered = walkAnchorChain(sourceRows)
    for (const laneRows of targetLanesInWalkOrder(targetRows)) {
      ordered = [...ordered, ...walkAnchorChain(laneRows)]
    }
  } else if (sideFilter === "target") {
    ordered = []
    for (const laneRows of targetLanesInWalkOrder(allRows)) {
      ordered = [...ordered, ...walkAnchorChain(laneRows)]
    }
  } else {
    ordered = walkAnchorChain(allRows)
  }

  if (paired) {
    // First occurrence follows the source chain, then target-only chains.
    // Group all target lanes with their source before taking a page: absence
    // of a target now means genuinely untranslated, never "on a later page".
    const byCell = new Map<string, OrderRow[]>()
    for (const row of ordered) {
      const group = byCell.get(row.cell_id)
      if (group) group.push(row)
      else byCell.set(row.cell_id, [row])
    }
    ordered = [...byCell.values()].flat()
  }

  if (cacheKey && ordered.length > 0) {
    const items: ChainCacheItem[] = ordered.map((r) => ({ cellId: r.cell_id, side: r.side, laneId: r.lane_id ?? "" }))
    chainCacheSet(cacheKey, { items, cachedAt: Date.now() })
    // AQU-1885: publish the ordering this walk just paid for to the whole
    // colo, so the stream's later pages do not pay it again on another
    // isolate. Same cap as the isolate-local tier: a file past it is simply
    // not cached (the pre-cache full walk, never wrong).
    const colo = items.length <= CHAIN_CACHE_MAX_TOTAL_ITEMS ? coloOrderCache() : null
    if (colo) {
      const write = colo
        .put(cacheKey, items, Math.floor(CHAIN_CACHE_TTL_MS / 1000))
        .catch((err: unknown) => {
          // Never fail a read because the cache would not take the entry.
          console.error("[cells-read] colo order-cache write failed:", err)
        })
      // Off the response's critical path in production; awaited when there is
      // no ExecutionContext to hold it open (tests, and any caller that does
      // not pass one) so the entry is never dropped mid-flight.
      if (ctx) ctx.waitUntil(write)
      else await write
    }
  }

  const offset = completePageStart(ordered, cursor?.offset ?? 0, paired, (r) => r.cell_id)
  const slice = ordered.slice(offset, completePageEnd(ordered, offset, limit, paired, (r) => r.cell_id))
  const nextOffset = offset + slice.length
  const hasMore = nextOffset < ordered.length

  // Never emit a cacheable ETag for an empty read while a project write is in
  // flight (`pendingFloor != null`): if events landed before their projections
  // settled, a cached 200 `{ cells: [] }` under the final `maxSeq` ETag would
  // keep answering 304 Not Modified even after the cells appear. Populated
  // files (and settled empty files) keep full ETag/304 caching unchanged.
  const emptyDuringPendingWrite = ordered.length === 0 && liveWatermarks?.pendingFloor != null
  const responseHeaders =
    etag !== null
      ? emptyDuringPendingWrite
        ? { "Cache-Control": "private, no-store" }
        : cacheHeaders(etag)
      : undefined

  return Response.json(
    {
      cells: useChainCache
        ? await readPageValues(env.AQUILLA_PG, columns, projectId, fileId, slice.map(r => ({ cellId: r.cell_id, side: r.side, laneId: r.lane_id ?? "" })))
        // Targeted reads selected all columns above.
        : (slice as CellRowRaw[]).map(mapRow),
      // AQU-1841: hand the live watermark forward as the pin so the pages
      // after this one can be served from the ordering just cached, even if a
      // peer commits in between.
      nextCursor: hasMore ? encodeCursor({ offset: nextOffset, ...(servedPin ? { pin: servedPin } : {}) }) : null,
      ...(pageSize !== null && hasMore && !(cellIdsFilter && cellIdsFilter.length > 0)
        ? { pageCursors: laterPageCursors(ordered, nextOffset, pageSize, paired, (r) => r.cell_id, servedPin) }
        : {}),
      total: ordered.length,
      ...(paired ? { completeRows: true } : {}),
      // Null only on the cellIds fast path, which skips the watermark query.
      maxServerSeq,
      // AQU-943: the incarnation this page's cursor belongs to. The client
      // stores it beside the cursor and echoes it as `?epoch=` on its next
      // delta, so a wipe + re-create is caught even when the new seq range
      // overlaps the old one.
      projectEpoch,
    },
    responseHeaders ? { headers: responseHeaders } : undefined,
  )
}
