// AQU-2503: the "Show line" question waiting for the person's choice.
//
// Kept out of ProjectWorkspace's own state (AQU-2654's structure ratchet):
// the workspace reads it through `useSyncExternalStore`, so it is a store
// read through a selector, and setting it changes nothing else there.

import type { ShowChoiceId, ShowLinePlan } from "@/lib/timeline/show-line"

export interface PendingShowLine {
  cellId: string
  plan: Extract<ShowLinePlan, { kind: "choose" } | { kind: "over" }>
  /** The file it was opened in: it writes to no other (review, finding 10). */
  fileId: string | null
  /** The plan changed while it was open, and these are the new choices. */
  changed?: boolean
  /** The choice the person had made, when it asks again. */
  choiceId?: ShowChoiceId | null
}

export interface PendingShowLineStore {
  get(): PendingShowLine | null
  set(next: PendingShowLine | null): void
  subscribe(listener: () => void): () => void
}

export function createPendingShowLineStore(): PendingShowLineStore {
  let current: PendingShowLine | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set(next) {
      if (next === current) return
      current = next
      for (const listener of listeners) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
