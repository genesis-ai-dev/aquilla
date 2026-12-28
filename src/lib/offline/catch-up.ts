/**
 * Catch-up pull for a downloaded offline project: brings the local LiveStore
 * copy level with the server after anything that could have made it miss
 * live `event.applied` frames — the app being closed or offline, a dead
 * WebSocket, or a leader that stopped persisting. Live frames alone
 * (sync-adapter.ts) are best-effort; without this, a missed frame left the
 * cell stale forever, and every later local edit chained onto a stale parent
 * and came back as a "changed elsewhere" conflict.
 *
 * Per file: a `?since=` delta when a trusted cursor exists (sync_cursors),
 * else a full stream. The cursor rules mirror useCells.ts (M2-1 / AQU-943):
 *  - a cursor is trusted only with BOTH a watermark and a project epoch, and
 *    only at the current CELL_FIELDS_VERSION (so a newly tracked row field
 *    reaches rows that haven't changed since);
 *  - a torn full stream (watermark moved between pages) mints no cursor;
 *  - if any server row was skipped to protect a queued local edit, the
 *    cursor holds instead of advancing past it.
 *
 * Cells with a queued local write (event_queue) are never overwritten here —
 * their server rows land through the flush response once the write is sent.
 * Only rows that differ from the local copy are committed, so a repeat
 * catch-up against an up-to-date copy writes nothing.
 */
import type { Store } from "@livestore/livestore"
import type { CellRow } from "@/lib/sync/cells-read-types"
import {
  CellsReadError,
  fetchCellsDelta as fetchCellsDeltaDefault,
  fetchFile as fetchFileDefault,
  fetchProjectFiles as fetchProjectFilesDefault,
  streamFileCells as streamFileCellsDefault,
} from "@/lib/sync/cells-read"
import { CELL_FIELDS_VERSION, events, localLaneKey, syncCursorId, tables, type schema } from "./schema"

type OfflineStore = Store<typeof schema>
type CellSyncedArgs = Parameters<typeof events.cellSynced>[0]
type LocalCell = typeof tables.cells.Type
type Side = "source" | "target"

const COMMIT_CHUNK = 500

/**
 * AQU-1614: the lane tag a row or queued write belongs to. `''` is the former
 * default lane — and what every pre-lane payload omits.
 */
function laneTagOf(row: Pick<CellRow, "targetLang">): string {
  return row.targetLang ?? ""
}

/**
 * AQU-1614: a cell's rows are protected per lane, not per cell — a queued edit
 * in one lane must not stop a peer's commit in another lane from landing. The
 * source row shares the `''` key with the former default lane's target row, so
 * a queued default-lane edit still protects it, exactly as the pre-lane
 * whole-cell rule did.
 */
function protectionKey(cellId: string, targetLang: string | null | undefined): string {
  return `${cellId}|${targetLang ?? ""}`
}

/** The lane tag of a queued local write (event_queue.payload). */
function queuedLaneTag(payload: unknown): string {
  const tag = (payload as { targetLang?: unknown } | null | undefined)?.targetLang
  return typeof tag === "string" ? tag : ""
}

export function toCellSyncedArgs(projectId: string, fileId: string, row: CellRow): CellSyncedArgs {
  return {
    projectId,
    fileId,
    cellId: row.cellId,
    side: row.side,
    targetLang: laneTagOf(row),
    laneId: row.laneId ?? null,
    value: row.value,
    valueHtml: row.valueHtml,
    eventId: row.eventId,
    sourceEventId: row.sourceEventId,
    validated: row.validated,
    aiDrafted: row.aiDrafted ?? false,
    sequenceIndex: row.sequenceIndex ?? 0,
    canonicalRef: row.canonicalRef,
    // AQU-1422: the server sends the key only on a hidden (source) row.
    hidden: row.hidden === true,
  }
}

export function sameAsLocal(local: LocalCell, args: CellSyncedArgs): boolean {
  return (
    local.targetLang === args.targetLang &&
    local.laneId === args.laneId &&
    local.value === args.value &&
    local.valueHtml === args.valueHtml &&
    local.eventId === args.eventId &&
    local.sourceEventId === args.sourceEventId &&
    local.validated === args.validated &&
    local.aiDrafted === args.aiDrafted &&
    local.sequenceIndex === args.sequenceIndex &&
    local.canonicalRef === args.canonicalRef &&
    local.hidden === (args.hidden ?? false)
  )
}

export interface CatchUpDeps {
  fetchProjectFiles: typeof fetchProjectFilesDefault
  fetchFile: typeof fetchFileDefault
  fetchCellsDelta: typeof fetchCellsDeltaDefault
  streamFileCells: typeof streamFileCellsDefault
}

const defaultDeps: CatchUpDeps = {
  fetchProjectFiles: fetchProjectFilesDefault,
  fetchFile: fetchFileDefault,
  fetchCellsDelta: fetchCellsDeltaDefault,
  streamFileCells: streamFileCellsDefault,
}

export interface CatchUpResult {
  filesChecked: number
  /** Local cell rows written or removed. */
  rowsChanged: number
}

type SyncedRow = Omit<CellSyncedArgs, "projectId" | "fileId">
type RemovedCell = { cellId: string; side: Side; laneKey: string }

/**
 * Lands rows as batched events — one per COMMIT_CHUNK rows, not one per row —
 * so a bulk write leaves the leader a short backlog (see schema.ts).
 */
function commitBatched(
  store: OfflineStore,
  projectId: string,
  fileId: string,
  upserts: readonly SyncedRow[],
  removals: readonly RemovedCell[],
): void {
  for (let i = 0; i < upserts.length; i += COMMIT_CHUNK) {
    store.commit(events.cellsSynced({ projectId, fileId, rows: upserts.slice(i, i + COMMIT_CHUNK) }))
  }
  for (let i = 0; i < removals.length; i += COMMIT_CHUNK) {
    store.commit(events.cellsRemoved({ projectId, fileId, cells: removals.slice(i, i + COMMIT_CHUNK) }))
  }
}

/**
 * Replaces each listed cell's local rows with the server's: upserts the rows
 * that differ — AQU-1614: in EVERY lane the response carries, not just the
 * former default lane — and removes local (lane, side) rows the server no
 * longer has (a cell listed with no server rows at all was deleted). A lane
 * with a queued local write is skipped; its sibling lanes still land. Returns
 * how many rows changed and whether anything was skipped.
 */
function replaceCells(
  store: OfflineStore,
  projectId: string,
  fileId: string,
  cellIds: Iterable<string>,
  serverRows: readonly CellRow[],
): { rowsChanged: number; skipped: boolean } {
  const queuedRows = store.query(tables.eventQueue.select().where({ projectId, fileId }))
  // Cells with a queued write in ANY lane: the delta cursor holds for these
  // whether or not this response carried the protected lane's row, exactly as
  // the pre-lane rule did — a cursor that advanced past a cell we only
  // partially applied would drop the rest from every future delta.
  const queuedCells = new Set(queuedRows.map((r) => r.cellId).filter((id): id is string => id !== null))
  const protectedLanes = new Set(
    queuedRows
      .filter((r): r is typeof r & { cellId: string } => r.cellId !== null)
      .map((r) => protectionKey(r.cellId, queuedLaneTag(r.payload))),
  )

  const localByCell = new Map<string, LocalCell[]>()
  for (const row of store.query(tables.cells.select().where({ projectId, fileId }))) {
    const group = localByCell.get(row.cellId)
    if (group) group.push(row)
    else localByCell.set(row.cellId, [row])
  }
  const byCell = new Map<string, CellRow[]>()
  for (const row of serverRows) {
    const group = byCell.get(row.cellId)
    if (group) group.push(row)
    else byCell.set(row.cellId, [row])
  }

  const upserts: SyncedRow[] = []
  const removals: RemovedCell[] = []
  let skipped = false
  for (const cellId of cellIds) {
    if (queuedCells.has(cellId)) skipped = true
    const rows = byCell.get(cellId) ?? []
    const localRows = localByCell.get(cellId) ?? []
    // (lane, side) pairs the server reports for this cell — anything local
    // outside this set is gone upstream.
    const onServer = new Set<string>()
    for (const row of rows) {
      const laneKey = localLaneKey(row.laneId, row.targetLang)
      onServer.add(`${laneKey}|${row.side}`)
      if (protectedLanes.has(protectionKey(cellId, row.targetLang))) continue
      const { projectId: _p, fileId: _f, ...args } = toCellSyncedArgs(projectId, fileId, row)
      const existing = localRows.find((r) => r.laneKey === laneKey && r.side === row.side)
      if (!existing || !sameAsLocal(existing, { projectId, fileId, ...args })) upserts.push(args)
    }
    for (const local of localRows) {
      if (onServer.has(`${local.laneKey}|${local.side}`)) continue
      if (protectedLanes.has(protectionKey(cellId, local.targetLang))) continue
      removals.push({ cellId, side: local.side, laneKey: local.laneKey })
    }
  }
  commitBatched(store, projectId, fileId, upserts, removals)
  return { rowsChanged: upserts.length + removals.length, skipped }
}

/**
 * Lands the server's current rows for a few cells under the same rules as a
 * delta (a lane with a queued write is left alone; a row the server no longer
 * has goes), without moving the file's cursor: the next delta still covers
 * these cells and finds them unchanged. For a targeted read outside the pull,
 * such as the winners of writes that came back stale (sync-adapter.ts).
 */
export function landCellRows(
  store: OfflineStore,
  projectId: string,
  fileId: string,
  cellIds: readonly string[],
  serverRows: readonly CellRow[],
): number {
  return replaceCells(store, projectId, fileId, cellIds, serverRows).rowsChanged
}

/**
 * Which of `writes` still have a write queued in the same cell and lane —
 * the lanes `landCellRows` leaves alone, so their winner has not landed.
 * Returned as `cellId|lane` keys (`heldKey`).
 */
export function heldByQueuedWrites(
  store: OfflineStore,
  projectId: string,
  fileId: string,
  writes: readonly { cellId: string; payload: unknown }[],
): Set<string> {
  if (writes.length === 0) return new Set()
  const queued = new Set(
    store.query(tables.eventQueue.select("cellId", "payload").where({ projectId, fileId }))
      .filter((r): r is typeof r & { cellId: string } => r.cellId !== null)
      .map((r) => protectionKey(r.cellId, queuedLaneTag(r.payload))),
  )
  const held = new Set<string>()
  for (const write of writes) {
    const key = heldKey(write.cellId, write.payload)
    if (queued.has(key)) held.add(key)
  }
  return held
}

/** The key `heldByQueuedWrites` reports a queued write's cell and lane under. */
export function heldKey(cellId: string, payload: unknown): string {
  return protectionKey(cellId, queuedLaneTag(payload))
}

function readCursor(store: OfflineStore, projectId: string, fileId: string) {
  return store.query(tables.syncCursors.select().where({ id: syncCursorId(projectId, fileId) }).first())
}

function setCursor(
  store: OfflineStore,
  projectId: string,
  fileId: string,
  serverSeq: number | null,
  projectEpoch: number | null,
): void {
  const current = readCursor(store, projectId, fileId)
  const fieldsVersion = serverSeq === null ? null : CELL_FIELDS_VERSION
  if (
    current &&
    current.serverSeq === serverSeq &&
    current.projectEpoch === projectEpoch &&
    current.fieldsVersion === fieldsVersion
  ) {
    return
  }
  store.commit(events.syncCursorSet({ projectId, fileId, serverSeq, projectEpoch, fieldsVersion }))
}

/**
 * Full stream of one file, replacing the local copy. Also the path that mints
 * a file's first cursor — used by the initial download too.
 */
export async function fullSyncFile(
  store: OfflineStore,
  projectId: string,
  fileId: string,
  token: string,
  deps: Pick<CatchUpDeps, "streamFileCells"> = defaultDeps,
  onRows?: (count: number) => void,
): Promise<number> {
  const serverRows: CellRow[] = []
  let firstSeq: number | null = null
  let firstEpoch: number | null = null
  let metaSeen = false
  let torn = false
  await deps.streamFileCells(
    projectId,
    fileId,
    token,
    (rows) => {
      for (const row of rows) serverRows.push(row)
      if (rows.length > 0) onRows?.(rows.length)
    },
    undefined,
    (meta) => {
      const seq = typeof meta.maxServerSeq === "number" ? meta.maxServerSeq : null
      if (!metaSeen) {
        metaSeen = true
        firstSeq = seq
        firstEpoch = typeof meta.projectEpoch === "number" ? meta.projectEpoch : null
      } else if (seq !== firstSeq) {
        torn = true
      }
    },
    undefined,
    true,
  )

  // A torn stream may have skipped rows that shifted across a page boundary,
  // so absence from it proves nothing: upsert what arrived, remove nothing.
  const cellIds = new Set(serverRows.map((r) => r.cellId))
  if (!torn) {
    for (const row of store.query(tables.cells.select().where({ projectId, fileId }))) cellIds.add(row.cellId)
  }
  const { rowsChanged, skipped } = replaceCells(store, projectId, fileId, cellIds, serverRows)

  const trusted = !torn && !skipped && firstSeq !== null && firstEpoch !== null
  setCursor(store, projectId, fileId, trusted ? firstSeq : null, trusted ? firstEpoch : null)
  return rowsChanged
}

async function catchUpFile(
  store: OfflineStore,
  projectId: string,
  fileId: string,
  token: string,
  deps: CatchUpDeps,
): Promise<number> {
  const cursor = readCursor(store, projectId, fileId)
  const since = cursor?.serverSeq ?? null
  const epoch = cursor?.projectEpoch ?? null
  if (since === null || epoch === null || cursor?.fieldsVersion !== CELL_FIELDS_VERSION) {
    return fullSyncFile(store, projectId, fileId, token, deps)
  }

  const result = await deps.fetchCellsDelta(projectId, fileId, since, token, undefined, epoch)
  if (result.kind === "resync") return fullSyncFile(store, projectId, fileId, token, deps)

  const { rowsChanged, skipped } = replaceCells(store, projectId, fileId, result.changedCellIds, result.cells)
  // Hold the cursor if a protected cell's rows were skipped: advancing past
  // them would drop that peer commit from every future delta.
  const nextSeq = skipped ? since : result.maxServerSeq
  setCursor(store, projectId, fileId, nextSeq, result.projectEpoch ?? epoch)
  return rowsChanged
}

/**
 * Whether a file missing from the listing is really gone. The listing is paged
 * by last edit, so a file edited mid-listing can jump ahead of the cursor and
 * be left off every page; the single-file read is the authority. It returns a
 * soft-deleted file with `deletedAt` set, and 404 for one with no row left.
 * Any other failure keeps the file — the next catch-up asks again.
 */
async function isGoneOnServer(projectId: string, fileId: string, token: string, deps: CatchUpDeps): Promise<boolean> {
  try {
    const file = await deps.fetchFile(projectId, fileId, token)
    return file.deletedAt != null
  } catch (err) {
    return err instanceof CellsReadError && err.status === 404
  }
}

/**
 * Drops a file the server no longer lists (deleted, or out of this user's
 * reach) from the local copy, returning how many cell rows went. Uses the
 * existing row events rather than a new file-level one: deletes are rare, and
 * a new event would mean a new offline data generation. A file with queued
 * writes stays until they resolve — they are the user's unsent work, and the
 * server's verdict on them (refused, most likely) is what the user should see.
 * Its cursor goes back to null, so a file restored later streams in whole.
 */
function removeFile(store: OfflineStore, projectId: string, fileId: string): number {
  if (store.query(tables.eventQueue.select("id").where({ projectId, fileId }).first()) !== undefined) return 0
  const removals = store
    .query(tables.cells.select().where({ projectId, fileId }))
    .map(({ cellId, side, laneKey }) => ({ cellId, side, laneKey }))
  commitBatched(store, projectId, fileId, [], removals)
  if (readCursor(store, projectId, fileId)) setCursor(store, projectId, fileId, null, null)
  store.commit(events.fileRemoved({ id: fileId }))
  return removals.length
}

/**
 * Brings every file of `projectId` level with the server. `token` is a
 * sync-worker token for the project (a file-scoped token authorizes every
 * file's read). Adds files created since download and removes files deleted
 * on the server.
 */
export async function catchUpProject(
  store: OfflineStore,
  projectId: string,
  token: string,
  deps: CatchUpDeps = defaultDeps,
): Promise<CatchUpResult> {
  const files = await deps.fetchProjectFiles(projectId, token)
  const localFiles = new Set(store.query(tables.files.select().where({ projectId })).map((f) => f.id))
  for (const [index, file] of files.entries()) {
    if (localFiles.has(file.fileId)) continue
    store.commit(
      events.fileSynced({ id: file.fileId, projectId, name: file.name, type: file.fileType, sequenceIndex: index }),
    )
  }

  const fileIds = files.map((f) => f.fileId)
  const serverFiles = new Set(fileIds)
  let rowsChanged = 0
  for (const fileId of localFiles) {
    if (serverFiles.has(fileId)) continue
    if (await isGoneOnServer(projectId, fileId, token, deps)) rowsChanged += removeFile(store, projectId, fileId)
    else fileIds.push(fileId)
  }
  for (const fileId of fileIds) {
    rowsChanged += await catchUpFile(store, projectId, fileId, token, deps)
  }

  const row = store.query(tables.offlineProjects.select().where({ projectId }).first())
  if (row?.status === "ready") {
    store.commit(
      events.offlineProjectStatusSet({ projectId, status: "ready", syncedAt: new Date(), queueDepth: row.queueDepth }),
    )
  }
  return { filesChecked: fileIds.length, rowsChanged }
}
