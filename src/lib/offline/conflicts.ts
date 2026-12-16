/**
 * Tracks cells with an unresolved offline sync conflict — a locally queued
 * write (LiveStore `event_queue`) that the server logged as a stale sibling
 * (AD-2 head CAS): someone else changed the cell while this device was
 * offline. The server keeps the losing edit in its event log, where the
 * History drawer shows it as a "stale branch" the user can restore; the local
 * copy, meanwhile, is overwritten with the winning text on the next catch-up.
 * So this list is the user's only pointer back to their own text.
 *
 * That is why it is persisted (localStorage) and carries the offline text:
 * a month of offline work can come back with dozens of these, and an app
 * restart or a dismissed toast must not leave the user unable to find them.
 * An entry goes only when the user dismisses that cell's badge.
 *
 * Keys are the composite id `cellRowId()` (schema.ts) produces.
 */
import { useSyncExternalStore } from "react"

export interface OfflineConflict {
  key: string
  projectId: string | null
  fileId: string | null
  cellId: string | null
  /** Ids of this cell's offline writes the server logged stale, oldest first. */
  eventIds: string[]
  /** The user's latest offline text for the cell, when the write carried one. */
  value: string | null
  /** When the conflict was first reported (ms). */
  at: number
}

export interface ConflictDetails {
  projectId: string
  fileId: string
  cellId: string
  eventId?: string
  value?: string | null
}

const STORAGE_KEY = "aquilla:offline-conflicts:v1"
/** Keeps a pathological backlog from filling localStorage; newest are kept. */
const MAX_ENTRIES = 1_000

type Listener = () => void
const listeners = new Set<Listener>()

// Fresh objects on every mutation, never mutated in place: useSyncExternalStore
// compares snapshots with Object.is.
let entries: ReadonlyMap<string, OfflineConflict> = load()
let keys: ReadonlySet<string> = new Set(entries.keys())

function load(): ReadonlyMap<string, OfflineConflict> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return new Map()
    const list = JSON.parse(raw) as OfflineConflict[]
    if (!Array.isArray(list)) return new Map()
    return new Map(list.filter((e) => e && typeof e.key === "string").map((e) => [e.key, e]))
  } catch {
    return new Map()
  }
}

function persist(): void {
  try {
    if (entries.size === 0) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, JSON.stringify([...entries.values()]))
  } catch {
    // Unavailable or full storage: the list still lives for this session.
  }
}

function commit(next: Map<string, OfflineConflict>): void {
  if (next.size > MAX_ENTRIES) {
    const newest = [...next.values()].sort((a, b) => a.at - b.at).slice(-MAX_ENTRIES)
    next = new Map(newest.map((e) => [e.key, e]))
  }
  entries = next
  keys = new Set(next.keys())
  persist()
  for (const cb of listeners) cb()
}

/** Mark a cell row as conflicted. Idempotent per key; later writes to the
 *  same cell add their ids and replace the text with the newer one. */
export function markConflict(cellRowKey: string, details?: ConflictDetails): void {
  const existing = entries.get(cellRowKey)
  if (existing && !details) return
  const eventIds = existing ? [...existing.eventIds] : []
  if (details?.eventId && !eventIds.includes(details.eventId)) eventIds.push(details.eventId)
  const value = details?.value !== undefined && details.value !== null ? details.value : (existing?.value ?? null)
  if (existing && eventIds.length === existing.eventIds.length && value === existing.value) return
  const next = new Map(entries)
  next.set(cellRowKey, {
    key: cellRowKey,
    projectId: details?.projectId ?? existing?.projectId ?? null,
    fileId: details?.fileId ?? existing?.fileId ?? null,
    cellId: details?.cellId ?? existing?.cellId ?? null,
    eventIds,
    value,
    at: existing?.at ?? Date.now(),
  })
  commit(next)
}

/** Clear one conflict — the user's explicit dismissal on that cell's badge. */
export function dismissConflict(cellRowKey: string): void {
  if (!entries.has(cellRowKey)) return
  const next = new Map(entries)
  next.delete(cellRowKey)
  commit(next)
}

/** Clear every tracked conflict at once. */
export function dismissAllConflicts(): void {
  if (entries.size === 0) return
  commit(new Map())
}

export function getConflicts(): ReadonlySet<string> {
  return keys
}

export function getConflictDetails(): ReadonlyMap<string, OfflineConflict> {
  return entries
}

/** The conflict standing on a cell (any lane), if one does. */
export function conflictForCell(
  all: ReadonlyMap<string, OfflineConflict>,
  projectId: string,
  fileId: string | null | undefined,
  cellId: string,
): OfflineConflict | undefined {
  for (const entry of all.values()) {
    if (entry.projectId === projectId && entry.cellId === cellId && (!fileId || entry.fileId === fileId)) return entry
  }
  return undefined
}

export function subscribeConflicts(cb: Listener): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/** React binding — the live conflict key set, re-rendering on any change. */
export function useConflicts(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeConflicts, getConflicts, getConflicts)
}

/** React binding — every conflict with its details. */
export function useConflictDetails(): ReadonlyMap<string, OfflineConflict> {
  return useSyncExternalStore(subscribeConflicts, getConflictDetails, getConflictDetails)
}

/** Test-only reset. */
export function __resetConflictsForTests(): void {
  entries = new Map()
  keys = new Set()
  listeners.clear()
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* unavailable storage */
  }
}

/** Test-only: re-read persisted state, as a fresh launch would. */
export function __reloadConflictsForTests(): void {
  entries = load()
  keys = new Set(entries.keys())
}
