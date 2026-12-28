// The edits still waiting to sync, laid over the offline copy's rows for
// project search (offline-search.ts). They wait in two places: LiveStore's
// `event_queue` holds the kinds routed to it (target commits, validations),
// and the IndexedDB outbox holds the rest (source and file events) plus any
// target commit made while the store was booting, shut down or stalled.

import type { Store } from "@livestore/livestore"
import { dependencyIds, orderDependenciesFirst } from "@/lib/sync/dependency-order"
import { tables, type schema } from "./schema"

/** An event waiting to sync, from either queue. */
export interface PendingEvent {
  id: string
  parentId?: string | null
  fileId?: string | null
  cellId?: string | null
  kind: string
  payload: unknown
  status: string
  /** Wall clock at emit (ms), used to order unrelated events. */
  clientTs: number
}

export interface Row {
  fileId: string
  cellId: string
  side: "source" | "target"
  targetLang: string
  value: string | null
  sequenceIndex: number
  canonicalRef: string | null
  hidden: boolean
}

export const cellKey = (fileId: string, cellId: string) => `${fileId}\u0000${cellId}`
export const laneCellKey = (fileId: string, cellId: string, lane: string) => `${cellKey(fileId, cellId)}\u0000${lane}`

interface QueuedEdit {
  fileId: string
  cellId: string
  side: "source" | "target"
  /** "" on the source side. */
  targetLang: string
  /** The queued text; undefined when only the parked flag (or nothing) changed. */
  value?: string
  /**
   * The queued event removes the cell (or this translation). A queued
   * `source.cell.restore` clears it again, keeping any edit queued before.
   */
  deleted?: boolean
  /** A source cell created offline: its place in the file and its address. */
  sequenceIndex?: number
  canonicalRef?: string | null
  /** A queued park / unpark of a source cell. */
  hidden?: boolean
}

const rowKey = (side: string, fileId: string, cellId: string, lane: string) =>
  `${side}\u0000${laneCellKey(fileId, cellId, lane)}`

export interface Queued {
  /** The latest queued state per (side, file, cell, lane). */
  edits: Map<string, QueuedEdit>
  /** Files a queued `file.delete` removes (and no later `file.restore` puts back). */
  deletedFiles: Set<string>
}

/**
 * Lay parents down before their children, even across queues or a clock
 * correction. Break ties for unrelated edits by client time, then id.
 * An event in both (rescued from the store to the outbox) counts
 * once, as the outbox has it. Failed (refused) events are skipped, as the editor does.
 */
export function queuedEdits(
  store: Store<typeof schema>,
  projectId: string,
  fileId: string | undefined,
  outbox: ReadonlyArray<PendingEvent>,
  isOwnAuthor: ((author: string) => boolean) | undefined,
): Queued {
  const where = { projectId, ...(fileId ? { fileId } : {}) }
  // Another account's unsent edits are not this account's text. (The
  // IndexedDB outbox is read for this account only.)
  const queued = store
    .query(tables.eventQueue.select("id", "parentId", "fileId", "cellId", "kind", "payload", "status", "clientTs", "author").where(where))
    .filter((e) => !isOwnAuthor || isOwnAuthor(e.author))
  // The outbox copy wins: a rescued event is flushed (and refused) from there.
  const byId = new Map<string, PendingEvent>()
  for (const e of outbox) {
    if (fileId && e.fileId !== fileId) continue
    byId.set(e.id, e)
  }
  for (const e of queued) {
    if (byId.has(e.id)) continue
    const { id, fileId: f, cellId, kind, payload, status } = e
    byId.set(id, { id, parentId: e.parentId, fileId: f, cellId, kind, payload, status, clientTs: e.clientTs.getTime() })
  }
  const ordered = [...byId.values()].sort(
    (a, b) => a.clientTs - b.clientTs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
  const edits = new Map<string, QueuedEdit>()
  const deletedFiles = new Set<string>()
  for (const e of orderDependenciesFirst(ordered, (event) => event.id, dependencyIds)) {
    if (e.status === "failed" || !e.fileId) continue
    // A file removed offline leaves search, as the server leaves out deleted files.
    if (e.kind === "file.delete") {
      deletedFiles.add(e.fileId)
      continue
    }
    if (e.kind === "file.restore") {
      deletedFiles.delete(e.fileId)
      continue
    }
    if (!e.cellId) continue
    const payload = (e.payload ?? {}) as {
      value?: unknown
      targetLang?: unknown
      sequenceIndex?: unknown
      canonicalRef?: unknown
      hidden?: unknown
    }
    const side = e.kind.startsWith("source.") ? "source" : e.kind.startsWith("target.") ? "target" : null
    if (!side) continue
    const targetLang = side === "target" && typeof payload.targetLang === "string" ? payload.targetLang : ""
    const key = rowKey(side, e.fileId, e.cellId, targetLang)
    const prior = edits.get(key)
    const base = { fileId: e.fileId, cellId: e.cellId, side, targetLang } as const
    const verb = e.kind.slice(side.length + 1)
    if (verb === "cell.commit" || verb === "cell.create") {
      if (typeof payload.value !== "string") continue
      edits.set(key, {
        ...prior,
        ...base,
        value: payload.value,
        deleted: false,
        ...(typeof payload.sequenceIndex === "number" ? { sequenceIndex: payload.sequenceIndex } : {}),
        ...(typeof payload.canonicalRef === "string" ? { canonicalRef: payload.canonicalRef } : {}),
      })
    } else if (verb === "cell.delete") {
      // Keep what was queued before: an undo (`source.cell.restore`) puts the
      // cell back as the removal found it.
      edits.set(key, { ...prior, ...base, deleted: true })
    } else if (side === "source" && verb === "cell.restore") {
      // Only a removal queued here can be undone here. When the removal has
      // synced, the copy no longer holds the cell's text: it comes back with
      // the next sync, in search as in the editor, which reads the same copy.
      if (prior) edits.set(key, { ...prior, deleted: false })
    } else if (side === "source" && verb === "cell.visibility.set" && typeof payload.hidden === "boolean") {
      // Park / unpark changes no text: keep any queued value, else the stored one.
      edits.set(key, { ...prior, ...base, hidden: payload.hidden })
    }
  }
  return { edits, deletedFiles }
}

/**
 * Where a source cell created without a `sequenceIndex` sorts: after every
 * placed cell, by cell id among its kind, as the server stores it (NULL) and
 * orders it (`COALESCE(sequence_index, 1e300), cell_id`). The editor follows
 * the anchor chain instead; search does not, online or here.
 */
export const NO_PLACE = 1e300

/** The project's rows with queued edits laid over them. */
export function rowsWithQueue(stored: ReadonlyArray<Row>, { edits: queued, deletedFiles }: Queued): Row[] {
  if (queued.size === 0 && deletedFiles.size === 0) return [...stored]
  // A source cell removed offline takes its translations with it, in every
  // lane, as the server's `source.cell.delete` does.
  const removedCells = new Set<string>()
  for (const q of queued.values()) {
    if (q.side === "source" && q.deleted) removedCells.add(cellKey(q.fileId, q.cellId))
  }
  const gone = (fileId: string, cellId: string) =>
    deletedFiles.has(fileId) || removedCells.has(cellKey(fileId, cellId))
  const out: Row[] = []
  const seen = new Set<string>()
  const sourceOf = new Map<string, Row>()
  for (const row of stored) {
    const key = rowKey(row.side, row.fileId, row.cellId, row.side === "source" ? "" : row.targetLang)
    seen.add(key)
    if (gone(row.fileId, row.cellId)) continue
    const q = queued.get(key)
    let next: Row = row
    if (q) {
      if (q.deleted) continue
      next = { ...row }
      if (q.value !== undefined) next.value = q.value
      if (q.hidden !== undefined) next.hidden = q.hidden
    }
    if (next.side === "source") sourceOf.set(cellKey(next.fileId, next.cellId), next)
    out.push(next)
  }
  // A cell (or translation) first written offline has no stored row yet.
  const created = [...queued].filter(
    ([key, q]) => !seen.has(key) && !q.deleted && typeof q.value === "string" && !gone(q.fileId, q.cellId),
  )
  const createdSources = new Map(
    created.filter(([, q]) => q.side === "source").map(([, q]) => [cellKey(q.fileId, q.cellId), q]),
  )
  for (const [key, q] of createdSources) {
    const row: Row = {
      fileId: q.fileId,
      cellId: q.cellId,
      side: "source",
      targetLang: "",
      value: q.value ?? null,
      sequenceIndex: q.sequenceIndex ?? NO_PLACE,
      canonicalRef: q.canonicalRef ?? null,
      hidden: q.hidden ?? false,
    }
    sourceOf.set(key, row)
    out.push(row)
  }
  for (const [, q] of created.filter(([, q]) => q.side === "target")) {
    const source = sourceOf.get(cellKey(q.fileId, q.cellId))
    out.push({
      fileId: q.fileId,
      cellId: q.cellId,
      side: "target",
      targetLang: q.targetLang,
      value: q.value ?? null,
      sequenceIndex: source?.sequenceIndex ?? 0,
      canonicalRef: null,
      hidden: false,
    })
  }
  return out
}
