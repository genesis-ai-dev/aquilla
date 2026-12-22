// Sam (Nov 30): after a change in the Station, the take on the timeline seemed
// to need a while to "re-upload itself", and nothing said so. A Station save
// uploads the new version first (seconds on a slow connection) and only then
// puts it on its lines, so until then the timeline still shows the take it
// replaces, with no sign that anything is on its way.
//
// This is the sign: the takes a Station save is replacing, while it uploads.
// Their chips wear the same "saving" mark as a take whose save is still
// queued on this device.

import { useSyncExternalStore } from "react"

const saving = new Set<string>()
const listeners = new Set<() => void>()

const keyOf = (cellId: string, audioId: string): string => `${cellId}\u0000${audioId}`

function notify(): void {
  for (const l of [...listeners]) l()
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

/** Mark these takes as being saved over until the returned function runs. */
export function markStationSaving(takes: ReadonlyArray<{ cellId: string; audioId: string }>): () => void {
  const keys = takes.map((t) => keyOf(t.cellId, t.audioId))
  for (const k of keys) saving.add(k)
  notify()
  let done = false
  return () => {
    if (done) return
    done = true
    for (const k of keys) saving.delete(k)
    notify()
  }
}

export function isStationSaving(cellId: string, audioId: string): boolean {
  return saving.has(keyOf(cellId, audioId))
}

/** True while a Station save is replacing this take. */
export function useStationSaving(cellId: string, audioId: string): boolean {
  return useSyncExternalStore(subscribe, () => saving.has(keyOf(cellId, audioId)), () => false)
}
