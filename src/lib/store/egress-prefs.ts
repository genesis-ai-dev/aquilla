/**
 * egress-prefs — per-org "Data egress" export options.
 *
 * Stored in localStorage keyed by orgId so each organization keeps its own
 * export configuration between visits (an org exporting audio stems shouldn't
 * reconfigure after visiting a text-only org). Reactive via
 * useSyncExternalStore so any write immediately updates every mounted reader.
 *
 * Key schema: `aq.egress-prefs.v2`. v1 kept languages by name, and wrote the
 * starting "default language" beside any other choice, so its languages are
 * dropped on reading; everything else in it is kept.
 */

import { useSyncExternalStore } from "react"
import type { EgressOptions } from "@/lib/egress/types"

const STORAGE_KEY = "aq.egress-prefs.v2"
const OLD_STORAGE_KEY = "aq.egress-prefs.v1"

/** What is saved: `lanes` is absent until the person has chosen languages, and
 *  then every language of the organization is exported. */
export type SavedEgressOptions = Omit<EgressOptions, "lanes"> & { lanes?: string[] }

/** Fresh-org defaults: round-trip text, no audio, cache on. The page replaces
 *  `lanes` with every language once it knows them. */
export const DEFAULT_EGRESS_OPTIONS: EgressOptions = Object.freeze({
  textMode: "original",
  convertFormat: "txt",
  lanes: [""],
  includeSourceDocs: false,
  audioMode: "none",
  audioFormat: "original",
  useCache: true,
}) as EgressOptions

type PrefMap = Record<string, SavedEgressOptions>

// ── Internal cache + listeners ──────────────────────────────────────────────

const snapshotCache = new Map<number, SavedEgressOptions | null>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const l of listeners) l()
}

function load(): PrefMap {
  if (typeof localStorage === "undefined") return {}
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return JSON.parse(raw) as PrefMap
    const old = JSON.parse(localStorage.getItem(OLD_STORAGE_KEY) ?? "{}") as PrefMap
    return Object.fromEntries(Object.entries(old).map(([org, saved]) => [org, { ...saved, lanes: undefined }]))
  } catch {
    return {}
  }
}

function save(map: PrefMap): void {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
  } catch {
    // quota / access denied — in-memory cache still reflects the edit
  }
}

function peek(orgId: number): SavedEgressOptions | null {
  const cached = snapshotCache.get(orgId)
  if (cached !== undefined) return cached
  const fromLs = load()[String(orgId)] ?? null
  snapshotCache.set(orgId, fromLs)
  return fromLs
}

// ── Public API ───────────────────────────────────────────────────────────────

/** The org's saved options, or null when never saved (caller applies defaults). */
export function getEgressPrefs(orgId: number): SavedEgressOptions | null {
  return peek(orgId)
}

export function setEgressPrefs(orgId: number, options: SavedEgressOptions): void {
  const map = load()
  map[String(orgId)] = options
  save(map)
  snapshotCache.set(orgId, options)
  notify()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Subscribe to one org's egress options (null when unset / no org). */
export function useEgressPrefs(orgId: number | null): SavedEgressOptions | null {
  return useSyncExternalStore(
    subscribe,
    () => (orgId != null ? peek(orgId) : null),
    () => null,
  )
}

/** Test-only: drop the module-level cache so localStorage.clear() takes effect. */
export function _resetEgressPrefsForTests(): void {
  snapshotCache.clear()
}
