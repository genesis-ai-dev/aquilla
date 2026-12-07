/**
 * play-through-pref — device-scoped preference: when a chapter or a milestone
 * plays out, does Play carry on into the next one, or stop there?
 *
 * Sam, Dec 7: the play bar's settings button holds this switch beside the
 * speed. Two of them, remembered apart, each with its own default:
 *  - chapters (a book): ON. What Play has always done: Play all carries on.
 *  - milestones: OFF (Sam's answer to question 146). Play stops at the end of
 *    a milestone, whether the file follows its source or its recordings; the
 *    switch turns it on.
 * A device setting like the split into milestones: it is about the listening
 * pass being done on this screen. Only a choice that differs from the
 * default is stored.
 *
 * Keys: `aq.play-through.chapters.v1` ("off"), `aq.play-through.milestones.v1`
 * ("on"); absent = the default.
 */

import { useSyncExternalStore } from "react"

export type PlayThroughKind = "chapters" | "milestones"

const DEFAULT: Record<PlayThroughKind, boolean> = { chapters: true, milestones: false }
const KEY: Record<PlayThroughKind, string> = {
  chapters: "aq.play-through.chapters.v1",
  milestones: "aq.play-through.milestones.v1",
}

const listeners = new Set<() => void>()
const cached: Partial<Record<PlayThroughKind, boolean>> = {}

function notify(): void {
  for (const l of listeners) l()
}

function read(kind: PlayThroughKind): boolean {
  if (typeof localStorage === "undefined") return DEFAULT[kind]
  try {
    const v = localStorage.getItem(KEY[kind])
    return v === "on" ? true : v === "off" ? false : DEFAULT[kind]
  } catch {
    return DEFAULT[kind]
  }
}

function peek(kind: PlayThroughKind): boolean {
  if (cached[kind] === undefined) cached[kind] = read(kind)
  return cached[kind] as boolean
}

/** True when Play carries on into the next chapter (or milestone). */
export function getPlayThrough(kind: PlayThroughKind): boolean {
  return peek(kind)
}

export function setPlayThrough(kind: PlayThroughKind, on: boolean): void {
  cached[kind] = on
  if (typeof localStorage !== "undefined") {
    try {
      if (on === DEFAULT[kind]) localStorage.removeItem(KEY[kind])
      else localStorage.setItem(KEY[kind], on ? "on" : "off")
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

/** Reactive read of one kind's play-through preference. */
export function usePlayThrough(kind: PlayThroughKind): boolean {
  return useSyncExternalStore(subscribe, () => peek(kind), () => DEFAULT[kind])
}

/** Test helper: forget the cached snapshots so a fresh localStorage is read. */
export function resetPlayThroughCacheForTests(): void {
  delete cached.chapters
  delete cached.milestones
}
