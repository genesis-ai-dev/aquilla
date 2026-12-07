/**
 * play-through-pref — device-scoped preference: when a chapter or a milestone
 * plays out, does Play carry on into the next one, or stop there?
 *
 * Sam, Dec 7: the play bar's settings button holds this switch beside the
 * speed. One switch, OFF by default: Play stops at the end of each chapter or
 * milestone, and the switch turns carrying on into the next one on. It is
 * called "chapters" on a Bible book and "milestones" on any other file; the
 * same setting either way.
 * A device setting like the split into milestones: it is about the listening
 * pass being done on this screen. Only "on" is stored.
 *
 * Key: `aq.play-through.v2` ("on"); absent = off.
 */

import { useSyncExternalStore } from "react"

/** What the switch is called on this file: chapters on a Bible book, milestones elsewhere. */
export type PlayThroughKind = "chapters" | "milestones"

const KEY = "aq.play-through.v2"

const listeners = new Set<() => void>()
let cached: boolean | undefined

function notify(): void {
  for (const l of listeners) l()
}

function read(): boolean {
  if (typeof localStorage === "undefined") return false
  try {
    return localStorage.getItem(KEY) === "on"
  } catch {
    return false
  }
}

function peek(): boolean {
  if (cached === undefined) cached = read()
  return cached
}

/** True when Play carries on into the next chapter (or milestone). */
export function getPlayThrough(): boolean {
  return peek()
}

export function setPlayThrough(on: boolean): void {
  cached = on
  if (typeof localStorage !== "undefined") {
    try {
      if (on) localStorage.setItem(KEY, "on")
      else localStorage.removeItem(KEY)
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
  return useSyncExternalStore(subscribe, peek, () => false)
}

/** Test helper: forget the cached snapshot so a fresh localStorage is read. */
export function resetPlayThroughCacheForTests(): void {
  cached = undefined
}
