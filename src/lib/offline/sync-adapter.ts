/**
 * Custom LiveStore sync adapter (Phase 3) — keeps one project's local
 * SQLite copy in step with sync-worker, and flushes locally queued offline
 * writes back to the server on reconnect.
 *
 * Deliberately NOT LiveStore's own sync protocol (see schema.ts's header
 * comment): every event in schema.ts is `clientOnly`, so nothing here is
 * "LiveStore sync" in the framework sense. This module wraps the SAME
 * WebSocket/HTTP surface the browser SPA already uses
 * (src/lib/sync/ws-reconciler.ts, POST /events) and projects the results
 * into LiveStore tables instead of React state.
 *
 * Two directions:
 *  - Downstream: `event.applied` frames carrying projected `rows` (the
 *    server's per-cell content snapshot, same shape ProjectWorkspace lands
 *    via live-apply.ts) are written straight into the `cells` table. A
 *    cell-content frame whose rows the server left out (one request touched
 *    more than EVENT_APPLIED_ROWS_MAX_CELLS cells) triggers a catch-up instead.
 *  - Upstream: rows queued locally in `event_queue` (Phase 4 will populate
 *    this from offline writes) are POSTed to `/events` whenever the queue
 *    gains pending rows, and again on every reconnect.
 *    A `stale` result (AD-2 head CAS lost) dequeues the row and marks the
 *    cell conflicted (src/lib/offline/conflicts.ts) rather than retrying —
 *    retrying a stale write forever cannot succeed, since its `parentId` no
 *    longer matches the row's head.
 *  - Catch-up: every (re)connect, after the flush, pulls whatever changed on
 *    the server since this device last caught up (catch-up.ts). Live frames
 *    are best-effort — anything missed while closed, offline, or on a dead
 *    socket would otherwise stay stale forever.
 *
 * Flushing is triggered by an `event_queue` SUBSCRIPTION, not only by the
 * reconciler's `onOpen`. Reconnect-only flushing was the bug (AQU-1003
 * follow-up): on a
 * desktop that is online and already connected, the socket never reopens, so
 * every offline-routed write (target.cell.commit / cell.validate /
 * cell.unvalidate on a downloaded project — see OFFLINE_ROUTABLE_KINDS in
 * src/lib/sync/outbox.ts) sat in `event_queue` forever. Downstream kept
 * working over the same open socket, which is why it looked like "Tauri pulls
 * changes down but never pushes them up".
 */
import { recordOfflineUpload } from "./sync-times"
import type { Store } from "@livestore/livestore"
import {
  createWsReconciler,
  parseAppliedEventFrame,
  type ProjectWsServerMessage,
  type WsReconciler,
} from "@/lib/sync/ws-reconciler"
import { syncWorkerHttpOrigin } from "@/lib/sync/sync-worker-url"
import { anyRescuedFromOfflineQueue, isRescuedFromOfflineQueue } from "@/lib/sync/offline-stall-rescue"
import type { OutboxEventKind, OutboxPayloadFor, OutboxRawEvent } from "@/lib/sync/outbox-types"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { dependencyIds, orderDependenciesFirst } from "@/lib/sync/dependency-order"
import { notifyStaleSiblings } from "@/lib/sync/stale-siblings"
import { cellRowId, events, localLaneKey, tables, type schema } from "./schema"
import { markConflict } from "./conflicts"
import { catchUpProject, heldByQueuedWrites, heldKey, landCellRows, sameAsLocal, toCellSyncedArgs, type CatchUpDeps } from "./catch-up"
import { markProjectAvailable, withAccessTracking } from "./project-access"
import { desktopConnectivity, type ConnectivitySource } from "./connectivity"
import { createRescuedRows, indexedDbOutbox, type RescueOutbox } from "./rescued-rows"

export type { RescueOutbox } from "./rescued-rows"

/** Events per POST. sync-worker refuses more than 500 (413); a week offline can queue thousands. */
export const MAX_FLUSH_BATCH = 200

/** Cell ids per targeted read; sync-worker refuses more than 100 (cells-read-route.ts). */
const CELL_READ_CHUNK = 100

/** Per targeted read of stale writes' winners; past it the background pull lands them. */
const LAND_WINNERS_TIMEOUT_MS = 15_000

/**
 * Rows per page of a targeted read — sync-worker's maximum. Its default (500)
 * pages a 100-cell read of a project with several lanes, and a cell missing
 * from the rows reads as deleted to `landCellRows`; `nextCursor` is followed
 * regardless.
 */
const CELL_READ_LIMIT = 2_000

/** A queued write the server logged stale; `payload` names its lane. */
interface StaleWrite {
  id?: string
  fileId: string | null
  cellId: string | null
  payload: unknown
  /** The head the write chained on; a local row past it means the winner landed. */
  parentId?: string | null
}

/** Matches buildProjectAwareMinter's signature (src/lib/sync/cqrs-bridge.ts) —
 *  callers typically pass that function directly. */
export type MintToken = (
  projectId: string,
  fileId: string,
) => Promise<{ token: string | null; status: number | null }>

export interface OfflineSyncAdapterOptions {
  projectId: string
  store: Store<typeof schema>
  /**
   * Mints a sync-worker token scoped to (projectId, fileId). The adapter
   * picks any file already synced for this project — a file-scoped token
   * still authorizes the project-level DO connection, exactly like
   * ProjectWorkspace's own WS reconciler (see ws-reconciler.ts header).
   */
  mintToken: MintToken
  /** HTTP(S) origin for sync-worker. Defaults to syncWorkerHttpOrigin(). */
  baseUrl?: string
  fetchImpl?: typeof fetch
  webSocketCtor?: typeof WebSocket
  minBackoffMs?: number
  maxBackoffMs?: number
  /**
   * Coalescing delay between an `event_queue` insert and the POST it triggers.
   * A commit lands as several rows (a target.cell.commit plus its
   * cell.validate, say), and the editor's own debounce can land more right
   * behind them; waiting a beat sends them as one request instead of three.
   */
  flushDebounceMs?: number
  /** First retry delay after a transient flush failure (network down, 5xx). */
  minFlushRetryMs?: number
  /** Ceiling the retry delay backs off to. */
  maxFlushRetryMs?: number
  /** How long live event.applied frames are buffered so a burst lands as one commit. */
  frameCoalesceMs?: number
  /** Test seam for the catch-up pull's HTTP reads (catch-up.ts). */
  catchUpDeps?: CatchUpDeps
  /** While this reports offline, nothing is attempted; coming online flushes. Defaults to the Rust probe. */
  connectivity?: ConnectivitySource
  /** Test seam for the IndexedDB outbox, which owns rows rescued from a stalled leader. */
  outbox?: RescueOutbox
}

export interface OfflineSyncAdapter {
  isConnected(): boolean
  /** Flush the local event_queue now, outside the normal on-reconnect trigger. */
  flushNow(): Promise<void>
  /** Pull everything that changed on the server since the last catch-up; whether it completed. */
  catchUpNow(): Promise<boolean>
  close(): void
}

interface FlushResponseBody {
  accepted?: Array<{ id: string }>
  rejected?: Array<{ id: string; status: number; reason: string }>
  stale?: Array<{ id: string; fileId: string | null; cellId: string | null }>
  applied?: unknown[]
}

/** Row shape returned by `tables.eventQueue.select()` — see schema.ts. */
interface EventQueueRow {
  id: string
  projectId: string
  fileId: string | null
  cellId: string | null
  kind: string
  payload: unknown
  parentId: string | null
  author: string
  schemaVersion: number
  clientTs: Date
  status: "pending" | "flushing" | "failed"
}

/** Queue order: oldest first, ties broken by the (time-ordered UUIDv7) id. */
function byQueueOrder(a: EventQueueRow, b: EventQueueRow): number {
  return a.clientTs.getTime() - b.clientTs.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function toRawEvent(row: EventQueueRow): OutboxRawEvent {
  return {
    id: row.id,
    schemaVersion: row.schemaVersion,
    kind: row.kind as OutboxEventKind,
    projectId: row.projectId,
    fileId: row.fileId ?? undefined,
    cellId: row.cellId ?? undefined,
    parentId: row.parentId,
    author: row.author,
    payload: row.payload as OutboxPayloadFor<OutboxEventKind>,
    clientTs: row.clientTs.getTime(),
  }
}

export function createOfflineSyncAdapter(options: OfflineSyncAdapterOptions): OfflineSyncAdapter {
  const { projectId, store } = options
  // Every mint (WS connect, flush, catch-up) reports a 403 / success to
  // project-access.ts, so a project gone server-side is surfaced instead of
  // retried silently forever.
  const mintToken = withAccessTracking(options.mintToken)
  const baseUrl = options.baseUrl ?? syncWorkerHttpOrigin()
  const fetchFn = options.fetchImpl ?? fetch
  const flushDebounceMs = options.flushDebounceMs ?? 250
  const minFlushRetryMs = options.minFlushRetryMs ?? 2_000
  const maxFlushRetryMs = options.maxFlushRetryMs ?? 60_000
  const frameCoalesceMs = options.frameCoalesceMs ?? 100
  // Rows rescued into IndexedDB when the leader stalled (rescued-rows.ts).
  const outbox = options.outbox ?? indexedDbOutbox
  const rescuedRows = createRescuedRows(store, projectId, outbox, (rows) => {
    for (const row of rows) markRowConflict(row)
    void announceStale(rows)
  })

  const connectivity = options.connectivity ?? desktopConnectivity
  // Unknown (no probe yet, or web) counts as online: try, and let a failure back off.
  const isOffline = (): boolean => connectivity.current() === false

  let closed = false
  let flushInFlight = false
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let flushRetryDelay = minFlushRetryMs

  type AppliedFrame = Extract<ProjectWsServerMessage, { t: "event.applied" }>
  /** The newest `serverSeq` each local cell row has landed at this session. */
  const landedSeqByRow = new Map<string, number>()
  type CommitInput = Parameters<typeof events.cellsSynced>[0]

  /**
   * The server rows `frames` carry, as one `v2.CellsSynced` per file, holding
   * only rows that differ from the local copy. AQU-1614: every lane's row
   * lands — the local row key carries the lane, so a second language no
   * longer overwrites the default lane's row. Skipping unchanged rows matters
   * after a flush: the socket echoes an event.applied for each write the
   * flush response already landed.
   */
  function syncedRowsEvents(frames: readonly AppliedFrame[]): ReturnType<typeof events.cellsSynced>[] {
    // Newest server write wins per row. Arrival order is not apply order: a
    // flush response lands after live frames that arrived while it was being
    // read — some still buffered, some already landed — and a peer's frame
    // among them may have been applied after our batch. So a frame's
    // `serverSeq` decides against any seq this row already landed with; a
    // frame without it (older workers) falls back to arrival order.
    const byFile = new Map<string, Map<string, ReturnType<typeof toCellSyncedArgs>>>()
    const seqByRow = new Map<string, number>()
    for (const frame of frames) {
      if (!frame.file || !frame.rows) continue
      let rows = byFile.get(frame.file)
      if (!rows) byFile.set(frame.file, (rows = new Map()))
      for (const row of frame.rows) {
        const args = toCellSyncedArgs(projectId, frame.file, row)
        const id = cellRowId(projectId, frame.file, args.cellId, args.side, localLaneKey(args.laneId, args.targetLang))
        const seen = seqByRow.get(id) ?? landedSeqByRow.get(id)
        if (frame.serverSeq !== undefined) {
          if (seen !== undefined && frame.serverSeq < seen) continue
          seqByRow.set(id, frame.serverSeq)
        }
        rows.set(id, args)
      }
    }
    // Callers commit what this returns straight away.
    for (const [id, seq] of seqByRow) landedSeqByRow.set(id, seq)
    const out: ReturnType<typeof events.cellsSynced>[] = []
    for (const [fileId, rows] of byFile) {
      const changed: CommitInput["rows"][number][] = []
      for (const [id, args] of rows) {
        const local = store.query(tables.cells.select().where({ id }).first())
        if (local && sameAsLocal(local, args)) continue
        const { projectId: _p, fileId: _f, ...row } = args
        changed.push(row)
      }
      if (changed.length > 0) out.push(events.cellsSynced({ projectId, fileId, rows: changed }))
    }
    return out
  }

  /**
   * AQU-1614: the local lane key of the target row a queued write belongs to.
   * The queued payload carries the lane TAG, so prefer the lane key of the
   * local row already standing in that lane (which may be keyed by `lanes.id`
   * once AQU-1616's backfill has run) and fall back to the tag key.
   */
  function queuedTargetLaneKey(fileId: string, cellId: string, payload: unknown): string {
    const tag = (payload as { targetLang?: unknown } | null | undefined)?.targetLang
    const targetLang = typeof tag === "string" ? tag : ""
    const existing = store.query(
      tables.cells.select().where({ projectId, fileId, cellId, side: "target", targetLang }).first(),
    )
    return existing?.laneKey ?? localLaneKey(null, targetLang)
  }

  /** A queued write the server logged stale: badge its cell (conflicts.ts). */
  function markRowConflict(row: { id?: string; kind?: string; fileId: string | null; cellId: string | null; payload: unknown }): void {
    if (!row.fileId || !row.cellId) return
    // The offline text goes with the conflict: once the catch-up lands the
    // winner, the badge (and the History drawer it opens) is how the user
    // gets back to it.
    const payload = row.payload as { value?: unknown; targetLang?: unknown } | null
    const value = payload?.value
    // Cell ids are UUIDs; the toast names lines by the reference people know.
    const ref = store.query(
      tables.cells.select("canonicalRef").where({ projectId, fileId: row.fileId, cellId: row.cellId }),
    ).find((canonicalRef) => !!canonicalRef) ?? null
    markConflict(
      cellRowId(projectId, row.fileId, row.cellId, "target", queuedTargetLaneKey(row.fileId, row.cellId, row.payload)),
      {
        projectId,
        fileId: row.fileId,
        cellId: row.cellId,
        // The lane the edit was made in, so the badge shows in that lane only.
        targetLang: typeof payload?.targetLang === "string" ? payload.targetLang : "",
        label: ref,
        ...(row.id ? { eventId: row.id } : {}),
        value: row.kind === "target.cell.commit" && typeof value === "string" ? value : null,
      },
    )
  }

  /**
   * Queued writes the server logged stale, now out of the queue: the editor
   * drops the losing text and forgets it as the cell's pending head
   * (ProjectWorkspace's subscribeStaleSiblings) — otherwise every later edit
   * to the cell chains on the loser and is logged stale too.
   *
   * The winner lands in the local copy FIRST. The editor re-reads the cell
   * from this copy (useCells' revalidateCell reads the local store on
   * desktop), and a queued write never touched the copy's row: told before
   * the winner landed, it found the row as it stood before going offline,
   * showed that older text, and chained the next edit on its head — which
   * the server logged stale again. A targeted read is one request; the full
   * pull is the fallback when it fails, since it lands the winner too.
   *
   * A cell that still has a write queued in the same lane is left out: the
   * landing skipped it, so the copy still holds the old row, and that queued
   * write is the editor's newer pending head — dropping it would wipe text
   * typed after the loser. It comes back stale in its turn (it chains on the
   * loser) and is announced then.
   *
   * The fallback pull runs in the background: after a month offline it can
   * take minutes, and the queue must keep moving meanwhile.
   */
  async function announceStale(
    rows: readonly StaleWrite[],
    known?: { fileId: string; token: string },
  ): Promise<void> {
    const writes = rows.filter((row): row is StaleWrite & { id: string } => !!row.id)
    if (writes.length === 0) return
    let landed = false
    try {
      landed = await landWinners(writes, known)
    } catch (err) {
      console.warn(`[offline] could not read the cells whose offline edits lost in project ${projectId}`, err)
    }
    if (landed) {
      notifyLanded(writes)
      return
    }
    // Told only once the winner is in the local copy — after a pull that
    // succeeded, or sooner if a live frame brought it: told before, the editor
    // would drop its pending head, re-read the pre-offline row and chain the
    // next edit on the loser again.
    for (const write of writes) unlandedLosers.set(write.id, write)
    releaseLandedLosers()
    void catchUpNow()
  }

  /** Whether the copy's row for `write`'s cell and lane has moved past the head it chained on. */
  function winnerLanded(write: StaleWrite & { id: string }): boolean {
    if (!write.fileId || !write.cellId || write.parentId === undefined) return false
    const lane = write.payload as { laneId?: unknown; targetLang?: unknown } | null
    const laneKey = localLaneKey(
      typeof lane?.laneId === "string" ? lane.laneId : null,
      typeof lane?.targetLang === "string" ? lane.targetLang : "",
    )
    const head = store.query(
      tables.cells
        .select("eventId")
        .where({ projectId, fileId: write.fileId, cellId: write.cellId, side: "target", laneKey })
        .first(),
    )
    return head != null && head !== write.parentId && head !== write.id
  }

  /** Announces the unlanded losers whose winner reached the copy some other way (a live frame). */
  function releaseLandedLosers(): void {
    if (unlandedLosers.size === 0 || closed) return
    const landed = [...unlandedLosers.values()].filter(winnerLanded)
    if (landed.length === 0) return
    for (const write of landed) unlandedLosers.delete(write.id)
    notifyLanded(landed)
  }

  /**
   * Losers not yet announced, by queued write id:
   *  - `unlandedLosers`: the targeted read failed; the next pull that
   *    succeeds lands their winners and announces them.
   *  - `heldLosers`: a write still queued in the same cell and lane kept the
   *    winner from landing. Announced (after a fresh read) once that lane's
   *    queue drains — the queued write may be accepted rather than come back
   *    stale (a validation never does), and nothing else would announce them.
   */
  const unlandedLosers = new Map<string, StaleWrite & { id: string }>()
  const heldLosers = new Map<string, StaleWrite & { id: string; fileId: string; cellId: string }>()

  function releaseDrainedLosers(): void {
    if (heldLosers.size === 0 || closed) return
    const byFile = new Map<string, (StaleWrite & { id: string; fileId: string; cellId: string })[]>()
    for (const write of heldLosers.values()) {
      const group = byFile.get(write.fileId)
      if (group) group.push(write)
      else byFile.set(write.fileId, [write])
    }
    const drained: (StaleWrite & { id: string })[] = []
    for (const [fileId, group] of byFile) {
      const held = heldByQueuedWrites(store, projectId, fileId, group)
      for (const write of group) {
        if (held.has(heldKey(write.cellId, write.payload))) continue
        heldLosers.delete(write.id)
        drained.push(write)
      }
    }
    if (drained.length > 0) void announceStale(drained)
  }

  /** `notifyStaleSiblings` for the writes whose winner the copy now shows. */
  function notifyLanded(writes: readonly (StaleWrite & { id: string })[]): void {
    if (closed) return
    type Located = StaleWrite & { id: string; fileId: string; cellId: string }
    const byFile = new Map<string, Located[]>()
    for (const write of writes) {
      if (!write.fileId || !write.cellId) continue
      const located: Located = { ...write, fileId: write.fileId, cellId: write.cellId }
      const group = byFile.get(located.fileId)
      if (group) group.push(located)
      else byFile.set(located.fileId, [located])
    }
    const entries: { id: string; fileId: string | null; cellId: string | null }[] = []
    for (const [fileId, group] of byFile) {
      const held = heldByQueuedWrites(store, projectId, fileId, group)
      for (const write of group) {
        if (held.has(heldKey(write.cellId, write.payload))) {
          heldLosers.set(write.id, write)
          continue
        }
        entries.push({ id: write.id, fileId, cellId: write.cellId })
      }
    }
    notifyStaleSiblings(entries)
  }

  /** The server's current rows for these cells, into the local copy (catch-up.ts's landCellRows). */
  async function landWinners(
    entries: readonly { fileId: string | null; cellId: string | null }[],
    known?: { fileId: string; token: string },
  ): Promise<boolean> {
    const byFile = new Map<string, Set<string>>()
    for (const { fileId, cellId } of entries) {
      if (!fileId || !cellId) continue
      const cells = byFile.get(fileId)
      if (cells) cells.add(cellId)
      else byFile.set(fileId, new Set([cellId]))
    }
    for (const [fileId, cellSet] of byFile) {
      const token = known?.fileId === fileId ? known.token : (await mintToken(projectId, fileId)).token
      if (!token || closed) return false
      const cellIds = [...cellSet]
      const rows: CellRow[] = []
      for (let i = 0; i < cellIds.length; i += CELL_READ_CHUNK) {
        const chunk = cellIds.slice(i, i + CELL_READ_CHUNK).join(",")
        // Bounded: the flush awaits this, and a hung read would stall the queue.
        // One deadline per chunk, its pages included.
        const abort = new AbortController()
        const timer = setTimeout(() => abort.abort(), LAND_WINNERS_TIMEOUT_MS)
        try {
          let cursor: string | null = null
          do {
            const params = new URLSearchParams({ cellIds: chunk, limit: String(CELL_READ_LIMIT) })
            if (cursor !== null) params.set("cursor", cursor)
            const res = await fetchFn(
              `${baseUrl}/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/cells?${params}`,
              { headers: { Authorization: `Bearer ${token}` }, signal: abort.signal },
            )
            if (!res.ok) return false
            const body = (await res.json()) as { cells?: unknown; nextCursor?: unknown }
            if (!Array.isArray(body.cells)) return false
            rows.push(...(body.cells as CellRow[]))
            // A cell left on an unread page would be removed as deleted.
            cursor = typeof body.nextCursor === "string" && body.nextCursor !== "" ? body.nextCursor : null
          } while (cursor !== null)
        } finally {
          clearTimeout(timer)
        }
      }
      if (closed) return false
      landCellRows(store, projectId, fileId, cellIds, rows)
    }
    return true
  }

  /**
   * Whether any frame reports a change its rows don't carry, which a catch-up
   * then fetches (dropped, it left the local copy stale until the next
   * reconnect):
   *  - a cell-content write whose `rows` the server left out — it does that
   *    when one request touches more than 200 cells (a peer's bulk edit or
   *    import), keeping `serverSeq`; frames of other kinds never carry it;
   *  - a deleted file, which catch-up drops from the local copy, or a restored
   *    one, which it streams back in.
   */
  function needsCatchUp(frames: readonly AppliedFrame[]): boolean {
    return frames.some(
      (f) => (f.serverSeq !== undefined && f.file && !f.rows) || f.kind === "file.delete" || f.kind === "file.restore",
    )
  }

  // Live frames are buffered for a beat and landed together: the server
  // broadcasts one event.applied per event it applies, so a flush (or a peer's
  // bulk edit) arrives as hundreds of frames in a row — one commit each left
  // the leader the same backlog the flush batching removed.
  let bufferedFrames: AppliedFrame[] = []
  let frameTimer: ReturnType<typeof setTimeout> | null = null

  /** Takes the buffered frames, as the commits that land them: their writes
   *  leave the queue, their rows land. Empty when there is nothing to do. */
  function takeBufferedFrames(): { dequeued: string[]; frames: AppliedFrame[] } {
    if (frameTimer !== null) {
      clearTimeout(frameTimer)
      frameTimer = null
    }
    const frames = bufferedFrames
    bufferedFrames = []
    // Only ids still queued: a frame for someone else's event (or one the
    // flush response already resolved) has nothing to dequeue.
    const dequeued = frames
      .map((f) => f.id)
      .filter((id) => store.query(tables.eventQueue.select("id").where({ id }).first()) !== undefined)
    return { dequeued, frames }
  }

  function landBufferedFrames(): void {
    const { dequeued, frames } = takeBufferedFrames()
    const toCommit = [
      ...(dequeued.length > 0 ? [events.eventsDequeued({ ids: dequeued })] : []),
      ...syncedRowsEvents(frames),
    ]
    if (toCommit.length > 0) store.commit(...toCommit)
    releaseLandedLosers()
    // Resolved writes count as uploads, as they do from the flush response.
    if (dequeued.length > 0) recordOfflineUpload(projectId)
    // After the dequeue commit, so the catch-up no longer protects those cells.
    if (needsCatchUp(frames)) void catchUpNow()
  }

  function handleMessage(msg: ProjectWsServerMessage): void {
    if (msg.t === "event.applied") {
      bufferedFrames.push(msg)
      frameTimer ??= setTimeout(landBufferedFrames, frameCoalesceMs)
      return
    }
    if (msg.t === "event.stale") {
      // Keep frames in arrival order.
      landBufferedFrames()
      const queued = store.query(tables.eventQueue.select().where({ id: msg.id }).first())
      if (!queued) return
      store.commit(events.eventDequeued({ id: msg.id }))
      markRowConflict(queued)
      void announceStale([queued])
    }
  }

  async function getToken(): Promise<string | null> {
    const file = store.query(tables.files.select().where({ projectId }).first())
    if (!file) return null
    const mint = await mintToken(projectId, file.id)
    return mint.token
  }

  const reconciler: WsReconciler = createWsReconciler(
    {
      projectId,
      getToken,
      baseUrl,
      webSocketCtor: options.webSocketCtor,
      minBackoffMs: options.minBackoffMs,
      maxBackoffMs: options.maxBackoffMs,
    },
    {
      onMessage: handleMessage,
      onOpen: () => {
        // A reconnect means the network just came back: retry immediately and
        // from a clean backoff rather than serving out a delay earned while
        // the connection was down.
        flushRetryDelay = minFlushRetryMs
        cancelFlushTimer()
        // Flush first: our own writes' server rows land via the flush
        // response, so the catch-up then has fewer protected cells to skip.
        void flushNow()
          .catch(() => undefined)
          .then(() => catchUpNow())
      },
    },
  )

  // Serialize flushes — a reconnect racing an explicit flushNow() must not
  // POST the same queued rows twice.
  // The first flush waits until rows rescued before a restart are known
  // again, or it would send them alongside their IndexedDB copies.
  let flushChain: Promise<void> = rescuedRows.adopt().catch((err: unknown) => {
    console.warn("[offline] Couldn't check the queue for rows rescued to IndexedDB", err)
  })

  /**
   * "idle"  — nothing was pending, nothing to reschedule.
   * "ok"    — the server answered; every row was resolved per its verdict.
   * "retry" — transient failure (offline, unmintable token, 5xx, bad body);
   *           the rows are back to `pending` and need another attempt.
   */
  type FlushOutcome = "idle" | "ok" | "retry"

  async function flushQueue(): Promise<FlushOutcome> {
    // Nothing is written to the store until the server answers: a queue that
    // sits through weeks of failed attempts must not grow the eventlog with
    // each one. An in-flight row is simply one a running flush holds.
    // A row rescued into IndexedDB when the leader stalled is the HTTP
    // flusher's to send (offline-stall-rescue.ts); sending it here too would
    // upload it twice and handle its result twice.
    const pending = (
      store.query(tables.eventQueue.select().where({ projectId, status: "pending" })) as readonly EventQueueRow[]
    ).filter((row) => !isRescuedFromOfflineQueue(row.id)).toSorted(byQueueOrder)
    if (pending.length === 0) return "idle"
    // Timestamps can run backwards (a reset device clock); a write must still
    // go up after the queued write it chains on, or it comes back stale.
    const ordered = orderDependenciesFirst(pending, (row) => row.id, dependencyIds)

    const file = store.query(tables.files.select().where({ projectId }).first())
    if (!file) return "retry"

    // A sync token is scoped to one file; the server refuses events for any
    // other file with 403 "token scoped to different file". So each file's
    // rows go up in their own POSTs under their own token.
    const byFile = new Map<string, EventQueueRow[]>()
    for (const r of ordered) {
      const fileId = r.fileId ?? file.id
      const group = byFile.get(fileId)
      if (group) group.push(r)
      else byFile.set(fileId, [r])
    }
    let outcome: FlushOutcome = "ok"
    for (const [fileId, rows] of byFile) {
      // Oldest first, and stop at the first failure: a later edit to a cell
      // chains on an earlier one, so sending it first would only come back stale.
      for (let i = 0; i < rows.length; i += MAX_FLUSH_BATCH) {
        if (isOffline() || closed) return "retry"
        if ((await flushFileRows(fileId, rows.slice(i, i + MAX_FLUSH_BATCH))) === "retry") {
          outcome = "retry"
          break
        }
      }
    }
    return outcome
  }

  async function flushFileRows(fileId: string, pending: readonly EventQueueRow[]): Promise<FlushOutcome> {
    const ids = pending.map((r) => r.id)

    const mint = await mintToken(projectId, fileId)
    if (!mint.token) return "retry"

    const rawEvents = pending.map(toRawEvent)
    let res: Response
    try {
      res = await fetchFn(`${baseUrl}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${mint.token}` },
        body: JSON.stringify({ events: rawEvents }),
      })
    } catch {
      return "retry"
    }
    if (!res.ok) return "retry"

    let body: FlushResponseBody
    try {
      body = (await res.json()) as FlushResponseBody
    } catch {
      return "retry"
    }
    // Closed while the POST was out (offline copy removed): landing its rows
    // now would bring cells back. The server has the writes either way.
    if (closed) return "retry"

    const acceptedIds = new Set((body.accepted ?? []).map((a) => a.id))
    // 403 and every other 4xx but 401 (schema, unknown lane, …) won't
    // succeed on a retry.
    const refused = new Map(
      (body.rejected ?? [])
        .filter((r) => r.status >= 400 && r.status < 500 && r.status !== 401)
        .map((r) => [r.id, r] as const),
    )
    const staleById = new Map((body.stale ?? []).map((s) => [s.id, s]))
    const rowById = new Map(pending.map((r) => [r.id, r]))

    // Everything this response resolves lands in ONE commit: one transaction,
    // and a handful of batched events rather than one per write and per row.
    const dequeued: string[] = []
    const failed: string[] = []
    const staleRows: EventQueueRow[] = []
    let accepted = 0
    for (const id of ids) {
      // Check stale FIRST: per CLAUDE.md's AD-2 head-CAS contract, a stale
      // sibling is "logged, 200-accepted, and reported in stale[]" — its id
      // lands in BOTH `accepted` and `stale`. Checking `accepted` first would
      // dequeue it silently without ever marking the conflict (caught by the
      // manual smoke test against the real server — the unit tests' fakes
      // had never modeled these two arrays overlapping).
      const stale = staleById.get(id)
      if (stale) {
        dequeued.push(id)
        const row = rowById.get(id)
        if (row) {
          markRowConflict(row)
          staleRows.push(row)
        }
        continue
      }
      if (acceptedIds.has(id)) {
        dequeued.push(id)
        accepted += 1
        continue
      }
      const refusal = refused.get(id)
      if (refusal) {
        // Not retryable and not a staleness conflict — leave it visibly
        // stuck ("failed") rather than dequeuing (silent data loss) or
        // retrying forever (head-of-line blocking every future flush).
        console.warn(`[offline] server refused queued write ${id}: ${refusal.status} ${refusal.reason}`)
        // Rescued while this POST was out: IndexedDB's copy is sent too, gets
        // the same refusal, and hands the row back as failed then. Marking it
        // now would list it as refused while counts and Retry skip it.
        if (!isRescuedFromOfflineQueue(id)) failed.push(id)
        continue
      }
      // 401 / 5xx / unacknowledged — transient: still "pending", so the next
      // reconnect or flushNow() sends it again.
    }

    // Land the server's projected rows for our own accepted writes directly,
    // rather than waiting for the WS echo of each event.applied — the flush
    // already has them and the round trip may be slower than this response.
    const frames = Array.isArray(body.applied)
      ? body.applied.map(parseAppliedEventFrame).filter((f): f is AppliedFrame => f !== null)
      : []

    // Live frames still buffered land in the same commit; syncedRowsEvents
    // orders them against the response's frames by serverSeq.
    const buffered = takeBufferedFrames()
    const allDequeued = [...new Set([...buffered.dequeued, ...dequeued])]
    const toCommit = [
      ...(allDequeued.length > 0 ? [events.eventsDequeued({ ids: allDequeued })] : []),
      ...failed.map((id) => events.eventQueueStatusSet({ id, status: "failed" })),
      ...syncedRowsEvents([...buffered.frames, ...frames]),
    ]
    if (toCommit.length > 0) store.commit(...toCommit)
    releaseLandedLosers()
    if (accepted > 0) recordOfflineUpload(projectId)
    if (needsCatchUp([...buffered.frames, ...frames])) void catchUpNow()
    // After the dequeue commit: landing the winners must no longer treat
    // these cells as protected by a queued edit. Awaited, so the next batch
    // goes up only once the editor has dropped the losing heads — unless the
    // targeted read fails, when the pull that lands them runs in the background.
    if (staleRows.length > 0) await announceStale(staleRows, { fileId, token: mint.token })
    return "ok"
  }

  // Rescued rows don't count: flushQueue skips them, and counting them would
  // re-arm an "idle" flush forever.
  function hasPending(): boolean {
    // Fast path: a week offline can queue thousands; stop at the first.
    if (!anyRescuedFromOfflineQueue()) {
      return store.query(tables.eventQueue.select().where({ projectId, status: "pending" }).first()) != null
    }
    return store
      .query(tables.eventQueue.select("id").where({ projectId, status: "pending" }))
      .some((id) => !isRescuedFromOfflineQueue(id))
  }

  function cancelFlushTimer(): void {
    if (flushTimer === null) return
    clearTimeout(flushTimer)
    flushTimer = null
  }

  /** Arm a flush `delayMs` from now, unless one is already armed or the queue
   *  holds nothing to send. */
  function armFlush(delayMs: number): void {
    if (closed || flushTimer !== null) return
    // Offline, the queue just waits on disk; coming online flushes it.
    if (isOffline()) return
    if (!hasPending()) return
    flushTimer = setTimeout(() => {
      flushTimer = null
      void flushNow()
    }, delayMs)
  }

  /** One flush attempt, plus the decision about when to try again. */
  async function runFlush(): Promise<void> {
    flushInFlight = true
    let outcome: FlushOutcome
    try {
      outcome = await flushQueue()
    } finally {
      flushInFlight = false
    }
    // flushQueue's own status commits fire the queue subscription; whether
    // that lands synchronously or on a microtask is LiveStore's business, so
    // drop anything it armed rather than reasoning about the timing. The
    // outcome below is the authority on when the next attempt happens.
    cancelFlushTimer()
    if (outcome === "retry") {
      // Dropped offline mid-flush: no backoff earned, the online edge retries.
      if (isOffline()) return
      armFlush(flushRetryDelay)
      flushRetryDelay = Math.min(flushRetryDelay * 2, maxFlushRetryMs)
      return
    }
    flushRetryDelay = minFlushRetryMs
    // Rows enqueued while the POST was in flight were never part of it —
    // a no-op when the queue came back empty.
    armFlush(flushDebounceMs)
  }

  function flushNow(): Promise<void> {
    const run = flushChain.then(() => runFlush())
    flushChain = run.catch(() => undefined)
    return run
  }

  // Serialized like flushes; a request made while one runs coalesces into a
  // single follow-up run, since the in-flight one may have read before the
  // change that prompted the new request.
  let catchUpRunning: Promise<boolean> | null = null
  let catchUpFollowUp: Promise<boolean> | null = null

  /** Whether the pull completed, so the local copy is level with the server. */
  async function runCatchUp(): Promise<boolean> {
    if (closed) return false
    const token = await getToken()
    if (!token || closed) return false
    try {
      await catchUpProject(store, projectId, token, options.catchUpDeps)
    } catch (err) {
      // Best-effort: the next reconnect retries. Reads stay on the local copy.
      console.warn(`[offline] catch-up failed for project ${projectId}`, err)
      releaseLandedLosers()
      return false
    }
    // The winners of stale writes whose targeted read failed are now local.
    // A lane with a write still queued was skipped; notifyLanded holds those.
    if (unlandedLosers.size > 0 && !closed) {
      const writes = [...unlandedLosers.values()]
      unlandedLosers.clear()
      notifyLanded(writes)
    }
    return true
  }

  function catchUpNow(): Promise<boolean> {
    if (!catchUpRunning) {
      catchUpRunning = runCatchUp().finally(() => {
        catchUpRunning = null
      })
      return catchUpRunning
    }
    catchUpFollowUp ??= catchUpRunning.then(() => {
      catchUpFollowUp = null
      return catchUpNow()
    })
    return catchUpFollowUp
  }

  // THE upstream trigger: a write reaching `event_queue` flushes it. Skipped
  // while a flush is in flight — runFlush() reschedules from the outcome, and
  // letting its own pending→flushing→pending churn arm timers here would
  // defeat the retry backoff (and, on a persistently failing flush, spin).
  // Ids and statuses, not whole rows: enough to see an insert, a dequeue or a
  // retry (failed → pending) — even one commit that swaps one pending row for
  // another — without decoding every queued payload per commit.
  const unsubscribeQueue = store.subscribe(
    tables.eventQueue.select("id", "status").where({ projectId }),
    () => {
      // Also while a flush runs: a rescued row it held returning to pending
      // is what lets the row be released.
      rescuedRows.release()
      releaseDrainedLosers()
      if (flushInFlight) return
      armFlush(flushDebounceMs)
    },
  )

  // A row left at "flushing" belongs to a flush that died with a previous
  // session (reload/quit mid-POST). No flush of ours is in flight yet, so it
  // is safe to retry — POST /events is idempotent on event id. Left as-is it
  // would never be sent (flushes only pick up "pending"), and catch-up would
  // skip its cell forever as a protected local edit.
  const interrupted = store.query(tables.eventQueue.select().where({ projectId, status: "flushing" }))
  if (interrupted.length > 0) {
    store.commit(...interrupted.map((row) => events.eventQueueStatusSet({ id: row.id, status: "pending" })))
  }

  // The network came back: send what queued up while it was gone, from a
  // clean backoff. (The socket's onOpen does the same once it reconnects;
  // flushes are serialized, so the second finds less or nothing to send.)
  const unsubscribeConnectivity = connectivity.subscribe((online) => {
    if (closed || online !== true) return
    flushRetryDelay = minFlushRetryMs
    cancelFlushTimer()
    void flushNow()
  })

  // IndexedDB's copy of a rescued row uploading (or being discarded) is what
  // lets the row go.
  const unsubscribeOutbox = outbox.subscribe(rescuedRows.release)

  // Anything already queued from a previous session (the app was closed with
  // unsynced work) goes out without waiting for the socket.
  armFlush(flushDebounceMs)
  rescuedRows.release()

  return {
    isConnected: () => reconciler.isConnected(),
    flushNow,
    catchUpNow,
    close: (): void => {
      closed = true
      // Removed offline copy (or manager teardown): stop warning about it.
      markProjectAvailable(projectId)
      cancelFlushTimer()
      // Dropped, not landed: close() follows removing the offline copy, and
      // landing its rows now would bring cells back.
      if (frameTimer !== null) clearTimeout(frameTimer)
      bufferedFrames = []
      unsubscribeQueue()
      unsubscribeConnectivity()
      unsubscribeOutbox()
      rescuedRows.stop()
      reconciler.close()
    },
  }
}
