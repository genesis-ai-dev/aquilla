/**
 * Tab-wide "your write lost the head compare-and-swap" notification (AD-2).
 * The workspace subscribes once and treats each entry as a rejection of the
 * user's edit: it drops the optimistic text, forgets the pending head so the
 * next edit chains on the real head, and reads the winner back
 * (ProjectWorkspace). Both write queues publish here — the HTTP outbox
 * flusher (outbox-flush.ts) and, on desktop, the offline queue's sync adapter
 * (src/lib/offline/sync-adapter.ts). Without the latter, a cell whose offline
 * edit lost kept showing the losing text, and every later edit to it chained
 * on the loser and was logged stale too.
 */
export interface StaleSiblingEntry {
  id: string
  fileId: string | null
  cellId: string | null
}

export type StaleSiblingsListener = (entries: StaleSiblingEntry[]) => void

const listeners = new Set<StaleSiblingsListener>()

export function subscribeStaleSiblings(listener: StaleSiblingsListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function notifyStaleSiblings(entries: StaleSiblingEntry[]): void {
  if (entries.length === 0) return
  for (const listener of listeners) listener(entries)
}
