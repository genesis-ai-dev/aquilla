/**
 * A wall-clock reading that never goes backwards on this device, across
 * restarts: `max(Date.now(), last + 1)`, with `last` kept in localStorage.
 *
 * The IndexedDB outbox sends oldest-first by `enqueuedAt`. A device clock
 * reset to an earlier date (a dead clock battery, a manual correction) would
 * otherwise sort every later edit ahead of earlier ones it chains on, and the
 * server would log the newer edits stale. Queue order only — the event's own
 * `clientTs` still records the device's wall clock.
 */
const STORAGE_KEY = "aquilla:outbox:last-enqueued-at"

let last = 0

function readPersisted(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const n = raw === null ? 0 : Number(raw)
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

/**
 * The stamp the next record would get, without taking it. Compare outbox
 * `enqueuedAt` values against this, never against `Date.now()`: once the
 * device clock has run backwards, stamps sit ahead of it (possibly for a
 * long time, if the clock was once set far in the future), so "queued since
 * Date.now()" would also match records queued well before.
 */
export function monotonicPeek(): number {
  return Math.max(Date.now(), last + 1, readPersisted() + 1)
}

export function monotonicNow(): number {
  return monotonicStamps(1)[0]
}

/** `count` increasing readings for one batch, with one storage write. */
export function monotonicStamps(count: number): number[] {
  if (count <= 0) return []
  // Re-read each call: another tab shares the queue and may have moved it on.
  const first = Math.max(Date.now(), last + 1, readPersisted() + 1)
  last = first + count - 1
  try {
    localStorage.setItem(STORAGE_KEY, String(last))
  } catch {
    // Unavailable storage: this session stays monotonic in memory.
  }
  return Array.from({ length: count }, (_, i) => first + i)
}

/** Test-only reset. */
export function __resetMonotonicClockForTests(): void {
  last = 0
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* unavailable storage */
  }
}
