// The search state a workspace's search surfaces subscribe to (AQU-2654),
// split out of useWorkspaceSearch.ts, which owns the searches that fill it.

import { useSyncExternalStore } from "react"
import type { WorkspaceSearchResult } from "@/lib/search/workspace-index"

/** What a search surface draws: the hits, whether a fetch is in flight, and the "ready" sentinel. */
export interface WorkspaceSearchSnapshot {
  results: WorkspaceSearchResult[]
  /**
   * How many the search matched before the server cut `results` at the limit
   * asked for (AQU-2732). Equal to `results.length` when nothing was cut.
   */
  total: number
  /** `total` is a floor: there are at least that many, and may be more. */
  totalIsLowerBound: boolean
  loading: boolean
  ready: boolean
}

/**
 * Where the search state lives (AQU-2654). It is a store rather than React
 * state of the component that owns the search, because that component is the
 * project workspace: as `useState` there, every keystroke in the search box
 * re-rendered the whole workspace twice (once for `loading`, once for the
 * results). The surfaces that draw results subscribe with
 * {@link useWorkspaceSearchState}; the owner only holds the handle.
 */
export interface WorkspaceSearchStore {
  getSnapshot: () => WorkspaceSearchSnapshot
  subscribe: (listener: () => void) => () => void
}

export interface WritableSearchStore extends WorkspaceSearchStore {
  /** One transition, announced once — and not at all when nothing changed. */
  set: (patch: Partial<WorkspaceSearchSnapshot>) => void
}

const NO_RESULTS: WorkspaceSearchResult[] = []
/** An emptied list: the hits and the count of them go together. */
export const EMPTY = { results: NO_RESULTS, total: 0, totalIsLowerBound: false } as const

/**
 * The total for the list a surface is handed. Rows this client dropped from
 * the page were counted by the server, so they come off the total; and it is
 * never less than the list.
 */
export function totalAfterDrops(serverTotal: number, received: number, kept: number): number {
  return Math.max(kept, serverTotal - (received - kept))
}

export function createSearchStore(): WritableSearchStore {
  let snapshot: WorkspaceSearchSnapshot = { ...EMPTY, loading: false, ready: false }
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(patch) {
      const next = { ...snapshot, ...patch }
      if (
        next.results === snapshot.results
        && next.total === snapshot.total
        && next.totalIsLowerBound === snapshot.totalIsLowerBound
        && next.loading === snapshot.loading
        && next.ready === snapshot.ready
      ) return
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
  }
}

/** Subscribe a search surface to the store it was handed. */
export function useWorkspaceSearchState(store: WorkspaceSearchStore): WorkspaceSearchSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
