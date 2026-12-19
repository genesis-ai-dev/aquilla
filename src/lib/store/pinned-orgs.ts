/**
 * Which organizations a person keeps at the top of the organization switcher,
 * on this device.
 *
 * AQU-2886. Someone who belongs to a dozen organizations works in two or three
 * of them; the switcher's alphabetical list made them scroll or search every
 * time. A pin lifts an organization into a section of its own directly under
 * the personal workspace.
 *
 * Keyed per user, then wrapped in the account-scoped storage key, so two
 * accounts in one browser never share pins. A missing, unparseable, or blocked
 * store reads as empty. The order is the order the organizations were pinned in
 * — the newest pin goes last, so the list a person built stays stable.
 *
 * Pins live on the device only: they do not follow the person to another
 * browser (the follow-up on AQU-2886 is to sync them to the account). An id
 * stays stored even when the organization is not in the caller's list right
 * now — a list that has not loaded yet is indistinguishable from access lost,
 * and dropping the id would silently forget the pin. The switcher renders only
 * the pins it can resolve, which is what "a pinned organization the person can
 * no longer see does not render" means.
 */

import { useSyncExternalStore } from "react"
import {
  ownerScopedLocalStorageKey,
  subscribeClientLocalStorageOwner,
} from "@/lib/frontier/client-local-storage"

/** Far above the organizations anyone belongs to; a cap only bounds the key. */
const MAX_PINS = 50

const EMPTY: readonly number[] = []

interface Snapshot {
  storageKey: string
  ids: readonly number[]
}

let snapshot: Snapshot = { storageKey: "", ids: EMPTY }
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

function storageKeyFor(user: string): string {
  return ownerScopedLocalStorageKey(`aq.pinned-orgs.v1:${user}`)
}

function readStored(key: string): readonly number[] {
  if (typeof localStorage === "undefined") return EMPTY
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return EMPTY
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return EMPTY
    const seen = new Set<number>()
    for (const id of parsed) {
      if (typeof id !== "number" || !Number.isFinite(id)) continue
      seen.add(id)
    }
    const ids = [...seen].slice(-MAX_PINS)
    return ids.length === 0 ? EMPTY : ids
  } catch {
    return EMPTY
  }
}

function write(key: string, ids: readonly number[]): void {
  if (typeof localStorage !== "undefined") {
    try {
      if (ids.length === 0) localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify(ids))
    } catch {
      // Quota or a blocked store: the in-memory snapshot still updates, so the
      // menu reorders for this session even where nothing can be persisted.
    }
  }
  snapshot = { storageKey: key, ids: ids.length === 0 ? EMPTY : ids }
  notify()
}

/** The organizations this user pinned, oldest pin first. Stable until a write. */
export function getPinnedOrgIds(user: string): readonly number[] {
  const key = storageKeyFor(user)
  if (snapshot.storageKey !== key) {
    snapshot = { storageKey: key, ids: readStored(key) }
  }
  return snapshot.ids
}

export function isOrgPinned(user: string, orgId: number): boolean {
  return getPinnedOrgIds(user).includes(orgId)
}

/** Keep `orgId` at the top of the switcher. Pinning twice is a no-op. */
export function pinOrg(user: string, orgId: number): void {
  const current = getPinnedOrgIds(user)
  if (current.includes(orgId)) return
  write(storageKeyFor(user), [...current, orgId].slice(-MAX_PINS))
}

/** Return `orgId` to its alphabetical place. Unpinning an unpinned org is a no-op. */
export function unpinOrg(user: string, orgId: number): void {
  const current = getPinnedOrgIds(user)
  if (!current.includes(orgId)) return
  write(
    storageKeyFor(user),
    current.filter((id) => id !== orgId),
  )
}

export function toggleOrgPin(user: string, orgId: number): void {
  if (isOrgPinned(user, orgId)) unpinOrg(user, orgId)
  else pinOrg(user, orgId)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const unsubOwner = subscribeClientLocalStorageOwner(() => {
    // The account boundary moved: the cached snapshot belongs to the previous
    // identity, so drop it rather than show one account another's pins.
    snapshot = { storageKey: "", ids: EMPTY }
    listener()
  })
  return () => {
    listeners.delete(listener)
    unsubOwner()
  }
}

/** Reactive pins for one user. A signed-out caller has none. */
export function usePinnedOrgIds(user: string | null): readonly number[] {
  return useSyncExternalStore(
    subscribe,
    () => (user ? getPinnedOrgIds(user) : EMPTY),
    () => EMPTY,
  )
}

/** Test helper: drop the cached snapshot so the next read hits storage. */
export function resetPinnedOrgsForTests(): void {
  snapshot = { storageKey: "", ids: EMPTY }
}
