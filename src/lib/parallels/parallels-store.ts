// AQU-2995: the parallel passages the editor knows about, outside React.
//
// Rows ask for their own parallels as they mount (the table is virtualized, so
// that is the rows on screen). Asking is batched: the ids collected over a
// short wait go out as one request per MAX_PARALLEL_CELLS, because every
// request makes the server read the project's whole source corpus.
//
// A module store rather than props: the row component sits under an 11k-line
// memoized table, and a per-cell subscription re-renders only the row whose
// parallels landed.

import { useEffect, useSyncExternalStore } from "react"
import { fetchParallels, MAX_PARALLEL_CELLS, type ParallelMatch } from "@/lib/sync/parallels-read"

export interface ParallelsSource {
  projectId: string
  fileId: string
  /** Lane tag; `""` is the default lane. */
  lane: string
  getJwt: () => Promise<string | null>
}

const NONE: readonly ParallelMatch[] = Object.freeze([])
const BATCH_WAIT_MS = 200

let source: ParallelsSource | null = null
/** Bumped whenever the source changes, so a late response for the previous
 *  file or lane is dropped instead of filling the new one. */
let epoch = 0
const entries = new Map<string, readonly ParallelMatch[]>()
const asked = new Set<string>()
const queue = new Set<string>()
let inFlight = 0
let timer: ReturnType<typeof setTimeout> | null = null
let snapshot: ReadonlyMap<string, readonly ParallelMatch[]> = new Map()
/** `entries` changed since `snapshot` was taken. */
let entriesChanged = false
const cellListeners = new Map<string, Set<() => void>>()
const allListeners = new Set<() => void>()

/**
 * Tell the whole-store subscribers. The map they read is new only when an
 * entry changed (AQU-2655): a read going out or failing changes the loading
 * flag alone, and a new map for it rendered the workspace to show the same
 * parallels.
 */
function emitAll(): void {
  if (entriesChanged) {
    snapshot = new Map(entries)
    entriesChanged = false
  }
  for (const listener of allListeners) listener()
}

function sourceKey(next: ParallelsSource | null): string {
  return next ? `${next.projectId}\0${next.fileId}\0${next.lane}` : ""
}

/** Point the store at the open file and lane, or `null` when there is none. */
export function configureParallels(next: ParallelsSource | null): void {
  const changed = sourceKey(next) !== sourceKey(source)
  source = next
  if (!changed) return
  epoch++
  if (entries.size > 0) entriesChanged = true
  entries.clear()
  asked.clear()
  queue.clear()
  if (timer) clearTimeout(timer)
  timer = null
  setActiveParallelCell(null)
  for (const listeners of cellListeners.values()) for (const listener of listeners) listener()
  emitAll()
}

async function flush(): Promise<void> {
  timer = null
  const active = source
  if (!active || queue.size === 0) return
  const batch = [...queue].slice(0, MAX_PARALLEL_CELLS)
  for (const id of batch) queue.delete(id)
  if (queue.size > 0) timer = setTimeout(() => void flush(), 0)
  const startedAt = epoch
  inFlight++
  emitAll()
  try {
    const jwt = await active.getJwt()
    if (!jwt) throw new Error("no sync token")
    const res = await fetchParallels({
      projectId: active.projectId,
      fileId: active.fileId,
      cellIds: batch,
      jwt,
      targetLang: active.lane,
    })
    if (startedAt !== epoch) return
    for (const id of batch) {
      entries.set(id, res.parallels[id] ?? NONE)
      entriesChanged = true
      for (const listener of cellListeners.get(id) ?? []) listener()
    }
  } catch (err) {
    // Let the row ask again later; a failed read is not "no parallels".
    if (startedAt === epoch) for (const id of batch) asked.delete(id)
    console.warn("[parallels] read failed:", err)
  } finally {
    inFlight--
    emitAll()
  }
}

/** Ask for these cells' parallels. Cells already asked about are skipped. */
export function requestParallels(cellIds: readonly string[]): void {
  if (!source) return
  let added = false
  for (const id of cellIds) {
    if (asked.has(id)) continue
    asked.add(id)
    queue.add(id)
    added = true
  }
  if (added && !timer) timer = setTimeout(() => void flush(), BATCH_WAIT_MS)
}

/** Read these cells again (their parallel was just edited). What is shown stays
 *  until the fresh answer lands. */
export function refreshParallels(cellIds?: readonly string[]): void {
  const ids = cellIds ?? [...asked]
  for (const id of ids) asked.delete(id)
  requestParallels(ids)
}

export function getParallels(cellId: string): readonly ParallelMatch[] {
  return entries.get(cellId) ?? NONE
}

function subscribeCell(cellId: string, listener: () => void): () => void {
  let listeners = cellListeners.get(cellId)
  if (!listeners) cellListeners.set(cellId, (listeners = new Set()))
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) cellListeners.delete(cellId)
  }
}

/** One cell's parallels, best first. Asks for them when `enabled`. */
export function useCellParallels(cellId: string, enabled: boolean): readonly ParallelMatch[] {
  const subscribe = (listener: () => void) => subscribeCell(cellId, listener)
  // A row mounts, and asks, before the workspace has pointed the store at its
  // file (child effects run first). The epoch moves when it does, and the row
  // asks again.
  const at = useSyncExternalStore(subscribe, () => epoch)
  useEffect(() => {
    if (enabled) requestParallels([cellId])
  }, [cellId, enabled, at])
  return useSyncExternalStore(subscribe, () => entries.get(cellId) ?? NONE)
}

function subscribeAll(listener: () => void): () => void {
  allListeners.add(listener)
  return () => allListeners.delete(listener)
}

/** Every cell's parallels read so far. A new map each time anything lands. */
export function useAllParallels(): ReadonlyMap<string, readonly ParallelMatch[]> {
  return useSyncExternalStore(subscribeAll, () => snapshot)
}

/** True while a read is out or waiting to go. */
export function useParallelsLoading(): boolean {
  return useSyncExternalStore(subscribeAll, () => inFlight > 0 || queue.size > 0)
}

export function hasAskedParallels(cellId: string): boolean {
  return entries.has(cellId)
}

// ─── The verse the panel is about ────────────────────────────────────────
//
// The last verse whose editor was opened or whose chip was clicked. It stays
// when the editor closes, so the panel does not empty the moment the
// translator clicks into it.

export interface ActiveParallelCell {
  cellId: string
  /** Verse address or row name, as the editor shows it. */
  label: string | null
  source: string
  target: string
  /** False when the row cannot take a write (locked, read-only, protected). */
  writable: boolean
}

let activeCell: ActiveParallelCell | null = null
const activeListeners = new Set<() => void>()

function subscribeActive(listener: () => void): () => void {
  activeListeners.add(listener)
  return () => activeListeners.delete(listener)
}

export function setActiveParallelCell(next: ActiveParallelCell | null): void {
  const same = next === activeCell || (
    !!next && !!activeCell
    && next.cellId === activeCell.cellId && next.label === activeCell.label
    && next.source === activeCell.source && next.target === activeCell.target
    && next.writable === activeCell.writable
  )
  if (same) return
  activeCell = next
  for (const listener of activeListeners) listener()
}

export function useActiveParallelCell(): ActiveParallelCell | null {
  return useSyncExternalStore(subscribeActive, () => activeCell)
}

/** The address of the verse the panel is about, and nothing else: a component
 *  reading this is not re-rendered as that verse is typed in. */
export function useActiveParallelLabel(): string | null {
  return useSyncExternalStore(subscribeActive, () => activeCell?.label ?? null)
}

/** Whether this row is the verse the panel is about. Re-renders only the two
 *  rows whose answer changes. */
export function useIsActiveParallelCell(cellId: string): boolean {
  return useSyncExternalStore(subscribeActive, () => activeCell?.cellId === cellId)
}

// ─── Filling a row's editor from outside the table ───────────────────────

const inserters = new Map<string, (text: string) => void>()

/** A mounted, writable row offers its "fill my editor" here. */
export function registerParallelInsert(cellId: string, insert: (text: string) => void): () => void {
  inserters.set(cellId, insert)
  return () => {
    if (inserters.get(cellId) === insert) inserters.delete(cellId)
  }
}

/** Fill that row's editor with `text`. False when the row is not on screen or
 *  cannot take the write. */
export function requestParallelInsert(cellId: string, text: string): boolean {
  const insert = inserters.get(cellId)
  if (!insert) return false
  insert(text)
  return true
}

// ─── Opening the panel from a row ────────────────────────────────────────

let openPanel: (() => void) | null = null

export function onParallelsPanelRequested(handler: () => void): () => void {
  openPanel = handler
  return () => {
    if (openPanel === handler) openPanel = null
  }
}

export function requestParallelsPanel(): void {
  openPanel?.()
}

/** Test seam: drop everything. */
export function resetParallelsStoreForTest(): void {
  configureParallels(null)
  activeCell = null
  inserters.clear()
  openPanel = null
}
