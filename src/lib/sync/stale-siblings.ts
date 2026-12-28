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

/**
 * The cells of `entries` (in `fileId`) whose losing text the editor should
 * drop. A cell whose pending head is not among the losers is skipped: that
 * head is a newer edit, typed after the stale one went out — the desktop
 * queue announces a loss only once it has read the winner back, seconds
 * later — and dropping it would wipe the user's newer text. It comes back
 * stale in its own turn if it chained on the loser, and is dropped then.
 */
export function staleCellsToDrop(
  entries: readonly StaleSiblingEntry[],
  fileId: string,
  pendingHeadOf: (cellId: string) => string | undefined,
): string[] {
  const staleIds = new Set(entries.map((entry) => entry.id))
  const cells = new Set<string>()
  for (const entry of entries) {
    if (!entry.cellId || entry.fileId !== fileId) continue
    const head = pendingHeadOf(entry.cellId)
    if (head !== undefined && !staleIds.has(head)) continue
    cells.add(entry.cellId)
  }
  return [...cells]
}
