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
 * An entry goes only when the user dismisses that cell's badge (or, past
 * MAX_ENTRIES, when it is among the oldest of a pathological backlog).
 *
 * The list holds the user's own translation text, so it lives behind the
 * account boundary (src/lib/frontier/client-local-storage.ts): each account
 * has its own list, and nothing is read or written before the account is
 * known. On a shared field laptop the next person to sign in must not see
 * the previous one's lost edits labelled "your version".
 *
 * Keys are the composite id `cellRowId()` (schema.ts) produces.
 */
import { useSyncExternalStore } from "react"
import {
  getClientLocalStorageOwner,
  localStorageKeyForOwner,
  subscribeClientLocalStorageOwner,
} from "@/lib/frontier/client-local-storage"

export interface OfflineConflict {
  key: string
  projectId: string | null
  fileId: string | null
  cellId: string | null
  /** The lane's language tag (`""` = the default lane), or null when unknown. */
  targetLang: string | null
  /** A reference people can read (the cell's canonical ref), when it has one. */
  label: string | null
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
  targetLang?: string
  label?: string | null
  eventId?: string
  value?: string | null
}

/** Unscoped key an unreleased build of this module wrote; removed on sight. */
const LEGACY_STORAGE_KEY = "aquilla:offline-conflicts:v1"
const STORAGE_KEY = "aquilla:offline-conflicts:v2"
/**
 * Keeps a pathological backlog from filling localStorage. Past
 * MAX_ENTRIES_WITH_TEXT the oldest entries give up their stored text but keep
 * their badge — it still opens the line's history, where the server's stale
 * branch holds the text — so a long offline stretch loses no pointer. Only
 * past MAX_ENTRIES do the oldest badges go.
 */
const MAX_ENTRIES_WITH_TEXT = 1_000
const MAX_ENTRIES = 5_000

type Listener = () => void
const listeners = new Set<Listener>()

// Fresh objects on every mutation, never mutated in place: useSyncExternalStore
// compares snapshots with Object.is.
let entries: ReadonlyMap<string, OfflineConflict> = new Map()
let keys: ReadonlySet<string> = new Set()
/** The account `entries` belong to; `undefined` = not resolved yet. */
let loadedFor: string | null | undefined
/** Whether an account (or the signed-out owner) has been in force this launch. */
let everResolved = false

function storageKey(owner: string | null | undefined): string | null {
  return owner === undefined ? null : localStorageKeyForOwner(owner, STORAGE_KEY)
}

function load(owner: string | null | undefined): ReadonlyMap<string, OfflineConflict> {
  const key = storageKey(owner)
  if (key === null) return new Map()
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY)
    const raw = localStorage.getItem(key)
    if (!raw) return new Map()
    const list = JSON.parse(raw) as OfflineConflict[]
    if (!Array.isArray(list)) return new Map()
    return new Map(list.filter((e) => e && typeof e.key === "string").map((e) => [e.key, e]))
  } catch {
    return new Map()
  }
}

/**
 * Brings `entries` in line with the account in force. Called by every read
 * and write, so an account switch can never serve one account's list to
 * another; subscribers also hear the switch (subscribeConflicts).
 */
function syncOwner(): void {
  const owner = getClientLocalStorageOwner()
  if (owner === loadedFor) return
  // Only the launch's first resolution: after an account has been in force,
  // an unknown owner is a transition, and what was marked then may be the
  // previous account's.
  const wasUnresolved = loadedFor === undefined && !everResolved
  if (owner !== undefined) everResolved = true
  const pending = entries
  loadedFor = owner
  entries = load(owner)
  // Marked before the account was known (memory only): they were this
  // session's, and the account it resolves to is that session's account.
  if (wasUnresolved && pending.size > 0 && owner !== undefined) {
    const merged = new Map(entries)
    for (const [key, entry] of pending) if (!merged.has(key)) merged.set(key, entry)
    entries = merged
    persist()
  }
  keys = new Set(entries.keys())
}

function persist(): void {
  const key = storageKey(loadedFor)
  // Before the account is known the list lives in memory only.
  if (key === null) return
  try {
    if (entries.size === 0) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify([...entries.values()]))
  } catch {
    // Unavailable or full storage: the list still lives for this session.
  }
}

function commit(next: Map<string, OfflineConflict>): void {
  if (next.size > MAX_ENTRIES_WITH_TEXT) {
    const newestFirst = [...next.values()].sort((a, b) => b.at - a.at).slice(0, MAX_ENTRIES)
    next = new Map(
      newestFirst.map((e, i) => [e.key, i < MAX_ENTRIES_WITH_TEXT || e.value === null ? e : { ...e, value: null }]),
    )
  }
  entries = next
  keys = new Set(next.keys())
  persist()
  for (const cb of listeners) cb()
}

/** Mark a cell row as conflicted. Idempotent per key; later writes to the
 *  same cell add their ids and replace the text with the newer one. */
export function markConflict(cellRowKey: string, details?: ConflictDetails): void {
  syncOwner()
  const existing = entries.get(cellRowKey)
  if (existing && !details) return
  const eventIds = existing ? [...existing.eventIds] : []
  if (details?.eventId && !eventIds.includes(details.eventId)) eventIds.push(details.eventId)
  const value = details?.value !== undefined && details.value !== null ? details.value : (existing?.value ?? null)
  const label = details?.label ? details.label : (existing?.label ?? null)
  if (existing && eventIds.length === existing.eventIds.length && value === existing.value && label === existing.label) return
  const next = new Map(entries)
  next.set(cellRowKey, {
    key: cellRowKey,
    projectId: details?.projectId ?? existing?.projectId ?? null,
    fileId: details?.fileId ?? existing?.fileId ?? null,
    cellId: details?.cellId ?? existing?.cellId ?? null,
    targetLang: details?.targetLang ?? existing?.targetLang ?? null,
    label,
    eventIds,
    value,
    at: existing?.at ?? Date.now(),
  })
  commit(next)
}

/** Clear one conflict — the user's explicit dismissal on that cell's badge. */
export function dismissConflict(cellRowKey: string): void {
  syncOwner()
  if (!entries.has(cellRowKey)) return
  const next = new Map(entries)
  next.delete(cellRowKey)
  commit(next)
}

export function getConflicts(): ReadonlySet<string> {
  syncOwner()
  return keys
}

export function getConflictDetails(): ReadonlyMap<string, OfflineConflict> {
  syncOwner()
  return entries
}

function cellIndexKey(projectId: string | null, cellId: string | null): string {
  return `${projectId ?? ""}|${cellId ?? ""}`
}

/** Snapshots are immutable (see `entries`), so one index per snapshot. */
const cellIndexes = new WeakMap<ReadonlyMap<string, OfflineConflict>, Map<string, OfflineConflict[]>>()

function indexByCell(all: ReadonlyMap<string, OfflineConflict>): Map<string, OfflineConflict[]> {
  let index = cellIndexes.get(all)
  if (index) return index
  index = new Map()
  for (const entry of all.values()) {
    const key = cellIndexKey(entry.projectId, entry.cellId)
    const list = index.get(key)
    if (list) list.push(entry)
    else index.set(key, [entry])
  }
  cellIndexes.set(all, index)
  return index
}

/**
 * The conflict standing on a cell in the lane being shown, if one does. An
 * entry whose lane is unknown shows in every lane rather than in none.
 */
export function conflictForCell(
  all: ReadonlyMap<string, OfflineConflict>,
  projectId: string,
  fileId: string | null | undefined,
  cellId: string,
  targetLang: string,
): OfflineConflict | undefined {
  // Every editor row asks on each render; the index keeps that to the cell's
  // own entries instead of the whole list.
  for (const entry of indexByCell(all).get(cellIndexKey(projectId, cellId)) ?? []) {
    if (fileId && entry.fileId !== fileId) continue
    if (entry.targetLang != null && entry.targetLang !== targetLang) continue
    return entry
  }
  return undefined
}

export function subscribeConflicts(cb: Listener): () => void {
  listeners.add(cb)
  // An account switch replaces the whole list; the snapshot getters reload it.
  const offOwner = subscribeClientLocalStorageOwner(cb)
  return () => {
    listeners.delete(cb)
    offOwner()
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

/** Test-only reset. Clears this account's stored list too. */
export function __resetConflictsForTests(): void {
  const key = storageKey(getClientLocalStorageOwner())
  entries = new Map()
  keys = new Set()
  loadedFor = getClientLocalStorageOwner()
  everResolved = loadedFor !== undefined
  listeners.clear()
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY)
    if (key !== null) localStorage.removeItem(key)
  } catch {
    /* unavailable storage */
  }
}

/** Test-only: re-read persisted state, as a fresh launch would. */
export function __reloadConflictsForTests(): void {
  loadedFor = getClientLocalStorageOwner()
  entries = load(loadedFor)
  keys = new Set(entries.keys())
}
