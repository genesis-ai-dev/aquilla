/**
 * The offline sync adapter's bookkeeping for queued writes the server logged
 * stale (AD-2 head CAS lost): badging the cell, landing the winner in the
 * local copy, and only then telling the editor (stale-siblings.ts) to drop the
 * losing text and forget it as the cell's pending head — otherwise every later
 * edit to the cell chains on the loser and is logged stale too.
 *
 * The winner lands in the local copy FIRST. The editor re-reads the cell from
 * this copy (useCells' revalidateCell reads the local store on desktop), and a
 * queued write never touched the copy's row: told before the winner landed, it
 * found the row as it stood before going offline, showed that older text, and
 * chained the next edit on its head — which the server logged stale again. A
 * targeted read is one request; the full pull is the fallback when it fails,
 * since it lands the winner too.
 *
 * A cell that still has a write queued in the same lane is left out: the
 * landing skipped it, so the copy still holds the old row, and that queued
 * write is the editor's newer pending head — dropping it would wipe text typed
 * after the loser. It comes back stale in its turn (it chains on the loser) and
 * is announced then.
 */
import type { Store } from "@livestore/livestore"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { notifyStaleSiblings } from "@/lib/sync/stale-siblings"
import { cellRowId, localLaneKey, tables, type schema } from "./schema"
import { markConflict } from "./conflicts"
import { heldByQueuedWrites, heldKey, landCellRows } from "./catch-up"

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
export interface StaleWrite {
  id?: string
  kind?: string
  fileId: string | null
  cellId: string | null
  payload: unknown
  /** The head the write chained on; a local row past it means the winner landed. */
  parentId?: string | null
}

type Loser = StaleWrite & { id: string }
type LocatedLoser = Loser & { fileId: string; cellId: string }

export interface StaleLosersOptions {
  projectId: string
  store: Store<typeof schema>
  mintToken: (projectId: string, fileId: string) => Promise<{ token: string | null }>
  baseUrl: string
  fetchFn: typeof fetch
  isClosed: () => boolean
  /** Starts (or queues) the full pull that lands winners a targeted read could not. */
  catchUpNow: () => Promise<boolean>
}

export interface StaleLosers {
  /** Badge the cell of a queued write the server logged stale (conflicts.ts). */
  markConflict(row: StaleWrite): void
  /**
   * Queued writes the server logged stale, now out of the queue: lands their
   * winners and announces them. Resolves once the targeted read is done; the
   * fallback pull runs in the background — after a month offline it can take
   * minutes, and the queue must keep moving meanwhile.
   */
  announce(rows: readonly StaleWrite[], known?: { fileId: string; token: string }): Promise<void>
  /** Announces the unlanded losers whose winner reached the copy some other way (a live frame). */
  releaseLanded(): void
  /** Announces the held losers whose lane no longer has a write queued. Call on any queue change. */
  releaseDrained(): void
  /** The unlanded losers a pull starting now will land; pass them to `pullLanded` once it succeeds. */
  beforePull(): readonly string[]
  /** A pull that began after `ids` were dequeued completed: their winners are local. */
  pullLanded(ids: readonly string[]): void
}

export function createStaleLosers(options: StaleLosersOptions): StaleLosers {
  const { projectId, store, mintToken, baseUrl, fetchFn, isClosed, catchUpNow } = options

  /**
   * Losers not yet announced, by queued write id:
   *  - `unlandedLosers`: the targeted read failed (or a live frame moved the
   *    cell while it ran); a later pull that succeeds lands their winners and
   *    announces them, unless a live frame shows them first.
   *  - `heldLosers`: a write still queued in the same cell and lane kept the
   *    winner from landing. Announced (after a fresh read) once that lane's
   *    queue drains — the queued write may be accepted rather than come back
   *    stale (a validation never does), and nothing else would announce them.
   */
  const unlandedLosers = new Map<string, Loser>()
  const heldLosers = new Map<string, LocatedLoser>()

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

  function markRowConflict(row: StaleWrite): void {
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

  async function announce(rows: readonly StaleWrite[], known?: { fileId: string; token: string }): Promise<void> {
    const writes = rows.filter((row): row is Loser => !!row.id)
    if (writes.length === 0) return
    let landing: LandResult = { landed: false, moved: new Set() }
    try {
      landing = await landWinners(writes, known)
    } catch (err) {
      console.warn(`[offline] could not read the cells whose offline edits lost in project ${projectId}`, err)
    }
    if (landing.landed) {
      // A cell a live frame moved while the read was out was left alone: the
      // frame's row is newer than the read's. Its loser waits like an unlanded
      // one — usually released at once, the frame having brought the winner.
      const moved = writes.filter((w) => landing.moved.has(cellKey(w.fileId, w.cellId)))
      notifyLanded(writes.filter((w) => !landing.moved.has(cellKey(w.fileId, w.cellId))))
      if (moved.length === 0) return
      for (const write of moved) unlandedLosers.set(write.id, write)
      releaseLanded()
      if (unlandedLosers.size > 0) void catchUpNow()
      return
    }
    // Told only once the winner is in the local copy — after a pull that
    // succeeded, or sooner if a live frame brought it: told before, the editor
    // would drop its pending head, re-read the pre-offline row and chain the
    // next edit on the loser again.
    for (const write of writes) unlandedLosers.set(write.id, write)
    releaseLanded()
    void catchUpNow()
  }

  /** Whether the copy's row for `write`'s cell and lane has moved past the head it chained on. */
  function winnerLanded(write: Loser): boolean {
    if (!write.fileId || !write.cellId || write.parentId === undefined) return false
    const laneKey = queuedTargetLaneKey(write.fileId, write.cellId, write.payload)
    const head = store.query(
      tables.cells
        .select("eventId")
        .where({ projectId, fileId: write.fileId, cellId: write.cellId, side: "target", laneKey })
        .first(),
    )
    return head != null && head !== write.parentId && head !== write.id
  }

  function releaseLanded(): void {
    if (unlandedLosers.size === 0 || isClosed()) return
    const landed = [...unlandedLosers.values()].filter(winnerLanded)
    if (landed.length === 0) return
    for (const write of landed) unlandedLosers.delete(write.id)
    notifyLanded(landed)
  }

  function releaseDrained(): void {
    if (heldLosers.size === 0 || isClosed()) return
    const byFile = groupByFile(heldLosers.values())
    const drained: Loser[] = []
    for (const [fileId, group] of byFile) {
      const held = heldByQueuedWrites(store, projectId, fileId, group)
      for (const write of group) {
        if (held.has(heldKey(write.cellId, write.payload))) continue
        heldLosers.delete(write.id)
        drained.push(write)
      }
    }
    if (drained.length > 0) void announce(drained)
  }

  function beforePull(): readonly string[] {
    return [...unlandedLosers.keys()]
  }

  function pullLanded(ids: readonly string[]): void {
    if (isClosed()) return
    // Only the losers already dequeued when the pull began: one added while
    // it ran may sit in a file the pull read while the loser was still queued,
    // whose lane it then skipped. The follow-up pull that its own announce
    // queued lands it.
    const writes: Loser[] = []
    for (const id of ids) {
      const write = unlandedLosers.get(id)
      if (!write) continue
      unlandedLosers.delete(id)
      writes.push(write)
    }
    // A lane with a write still queued was skipped; notifyLanded holds those.
    if (writes.length > 0) notifyLanded(writes)
  }

  /** `notifyStaleSiblings` for the writes whose winner the copy now shows. */
  function notifyLanded(writes: readonly Loser[]): void {
    if (isClosed() || writes.length === 0) return
    const entries: { id: string; fileId: string | null; cellId: string | null }[] = []
    for (const [fileId, group] of groupByFile(writes)) {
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

  interface LandResult {
    landed: boolean
    /** `cellKey`s of cells a live frame changed while the read was out; not landed. */
    moved: Set<string>
  }

  /**
   * Every local row of `cellIds`, as one comparable string per cell. A live
   * frame landing while a targeted read is out changes it, and the read's
   * (older) rows must not overwrite that frame's.
   */
  function localSignatures(fileId: string, cellIds: readonly string[]): Map<string, string> {
    const wanted = new Set(cellIds)
    const parts = new Map<string, string[]>()
    for (const row of store.query(tables.cells.select().where({ projectId, fileId }))) {
      if (!wanted.has(row.cellId)) continue
      const list = parts.get(row.cellId)
      const part = `${row.side}|${row.laneKey}|${row.eventId ?? ""}`
      if (list) list.push(part)
      else parts.set(row.cellId, [part])
    }
    const out = new Map<string, string>()
    for (const cellId of cellIds) out.set(cellId, (parts.get(cellId) ?? []).toSorted().join(","))
    return out
  }

  /** The server's current rows for these cells, into the local copy (catch-up.ts's landCellRows). */
  async function landWinners(writes: readonly Loser[], known?: { fileId: string; token: string }): Promise<LandResult> {
    const moved = new Set<string>()
    const byFile = new Map<string, Set<string>>()
    for (const { fileId, cellId } of writes) {
      if (!fileId || !cellId) continue
      const cells = byFile.get(fileId)
      if (cells) cells.add(cellId)
      else byFile.set(fileId, new Set([cellId]))
    }
    for (const [fileId, cellSet] of byFile) {
      const token = known?.fileId === fileId ? known.token : (await mintToken(projectId, fileId)).token
      if (!token || isClosed()) return { landed: false, moved }
      const cellIds = [...cellSet]
      const before = localSignatures(fileId, cellIds)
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
            if (!res.ok) return { landed: false, moved }
            const body = (await res.json()) as { cells?: unknown; nextCursor?: unknown }
            if (!Array.isArray(body.cells)) return { landed: false, moved }
            rows.push(...(body.cells as CellRow[]))
            // A cell left on an unread page would be removed as deleted.
            cursor = typeof body.nextCursor === "string" && body.nextCursor !== "" ? body.nextCursor : null
          } while (cursor !== null)
        } finally {
          clearTimeout(timer)
        }
      }
      if (isClosed()) return { landed: false, moved }
      const after = localSignatures(fileId, cellIds)
      const unmoved = cellIds.filter((cellId) => {
        if (before.get(cellId) === after.get(cellId)) return true
        moved.add(cellKey(fileId, cellId))
        return false
      })
      if (unmoved.length > 0) {
        const keep = new Set(unmoved)
        landCellRows(store, projectId, fileId, unmoved, rows.filter((row) => keep.has(row.cellId)))
      }
    }
    return { landed: true, moved }
  }

  return { markConflict: markRowConflict, announce, releaseLanded, releaseDrained, beforePull, pullLanded }
}

function cellKey(fileId: string | null, cellId: string | null): string {
  return `${fileId ?? ""}|${cellId ?? ""}`
}

function groupByFile(writes: Iterable<StaleWrite & { id: string }>): Map<string, LocatedLoser[]> {
  const byFile = new Map<string, LocatedLoser[]>()
  for (const write of writes) {
    if (!write.fileId || !write.cellId) continue
    const located: LocatedLoser = { ...write, fileId: write.fileId, cellId: write.cellId }
    const group = byFile.get(located.fileId)
    if (group) group.push(located)
    else byFile.set(located.fileId, [located])
  }
  return byFile
}
