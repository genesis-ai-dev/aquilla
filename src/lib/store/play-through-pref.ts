/**
 * play-through-pref — device-scoped preference: when a chapter (or, in a file
 * with milestones, a milestone) plays out, does Play carry on into the next
 * one, or stop there?
 *
 * Sam, Dec 7: the play bar's settings button holds this switch beside the
 * speed. On is what Play has always done (carry on), so it is the default and
 * only "off" is stored. A device setting like the split into milestones: it is
 * about the listening pass being done on this screen.
 *
 * Key schema: `aq.play-through.v1` (value `"off"`; absent = carry on).
 */

import { useSyncExternalStore } from "react"

const STORAGE_KEY = "aq.play-through.v1"

const listeners = new Set<() => void>()

let cached: boolean | undefined

function notify(): void {
  for (const l of listeners) l()
}

function read(): boolean {
  if (typeof localStorage === "undefined") return true
  try {
    return localStorage.getItem(STORAGE_KEY) !== "off"
  } catch {
    return true
  }
}

function peek(): boolean {
  if (cached === undefined) cached = read()
  return cached
}

/** True when Play carries on into the next chapter or milestone. */
export function getPlayThrough(): boolean {
  return peek()
}

export function setPlayThrough(on: boolean): void {
  cached = on
  if (typeof localStorage !== "undefined") {
    try {
      if (on) localStorage.removeItem(STORAGE_KEY)
      else localStorage.setItem(STORAGE_KEY, "off")
    } catch {
      // quota / access denied: the in-memory cache still reflects the change
    }
  }
  notify()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Reactive read of the play-through preference. */
export function usePlayThrough(): boolean {
  return useSyncExternalStore(subscribe, peek, () => true)
}

/** Test helper: forget the cached snapshot so a fresh localStorage is read. */
export function resetPlayThroughCacheForTests(): void {
  cached = undefined
}
