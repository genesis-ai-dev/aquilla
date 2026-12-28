/**
 * A per-cell map that the table rebuilds, for each row to follow its own
 * entry.
 *
 * AQU-2655, decision 0013 ("subscribe to what you render"): a map with one
 * entry per cell is new whenever any one entry changes. Read inside the
 * list's `renderItem`, it makes that callback new, and LegendList then
 * re-runs every mounted row's container in a commit of its own to hand each
 * the entry it already had. The table hands the newest map to this store
 * after the render that made it instead, and a row subscribes to
 * `get(cellId)`: it re-renders when its own entry is a different value, and
 * not otherwise. The entries must keep their identity while they are
 * unchanged, or every subscriber re-renders on every hand-over.
 */
export interface RowSliceStore<V> {
  get(cellId: string): V | undefined
  set(next: RowSliceReader<V>): void
  subscribe(listener: () => void): () => void
}

export type RowSliceReader<V> = Pick<ReadonlyMap<string, V>, "get">

export function createRowSliceStore<V>(initial: RowSliceReader<V>): RowSliceStore<V> {
  let reader = initial
  const listeners = new Set<() => void>()
  return {
    get: (cellId) => reader.get(cellId),
    set(next) {
      if (next === reader) return
      reader = next
      for (const listener of [...listeners]) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
