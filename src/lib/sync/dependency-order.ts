/**
 * Puts every queued write after the queued writes it depends on, keeping the
 * given order otherwise.
 *
 * Both write queues are read oldest-first by a device timestamp (the offline
 * queue's `clientTs`, the IndexedDB outbox's `enqueuedAt`), and the ids that
 * break ties are UUIDv7 — clock-derived too. A device clock that jumps
 * backwards between two edits of one cell (a dead clock battery resetting it
 * on boot is common on field laptops) would otherwise send the second edit
 * before the first. The server applies a batch in array order and treats a
 * chain-mutating write whose parent is not the cell's head as a stale
 * sibling, so the user's newest text would lose to their older text.
 */
export function orderDependenciesFirst<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  dependenciesOf: (item: T) => readonly string[],
): T[] {
  const byId = new Map<string, T>()
  for (const item of items) byId.set(idOf(item), item)
  const out: T[] = []
  // `visiting` guards a malformed cycle (impossible with real ids): the walk
  // stops there instead of recursing forever, and the cycle's order is arbitrary.
  const state = new Map<string, "visiting" | "done">()
  const visit = (item: T): void => {
    const id = idOf(item)
    if (state.has(id)) return
    state.set(id, "visiting")
    for (const dep of dependenciesOf(item)) {
      const parent = byId.get(dep)
      if (parent !== undefined && dep !== id) visit(parent)
    }
    state.set(id, "done")
    out.push(item)
  }
  for (const item of items) visit(item)
  return out
}

/** The events `event` chains on, validates or is guarded by, by id. */
export function dependencyIds(event: { parentId?: string | null; payload?: unknown }): string[] {
  const ids: string[] = []
  if (event.parentId) ids.push(event.parentId)
  const payload = event.payload as { editEventId?: unknown; expectedTargetEventId?: unknown } | null
  if (typeof payload?.editEventId === "string") ids.push(payload.editEventId)
  // A repin is refused unless this is still the cell's target head.
  if (typeof payload?.expectedTargetEventId === "string") ids.push(payload.expectedTargetEventId)
  return ids
}
