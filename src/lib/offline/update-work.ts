const blockers = new Set<symbol>()
let revision = 0

/** Register work that can outlive focus, such as recording or composing text. */
export function holdDesktopUpdate() {
  const key = Symbol()
  blockers.add(key)
  revision++
  return () => { if (blockers.delete(key)) revision++ }
}

export function updateRevision() { return revision }
export function hasUpdateBlocker() { return blockers.size > 0 }

export function noteDesktopInput() { revision++ }

// A timer or a completed file picker can still start work after input is frozen.
// Refuse a new operation before it starts touching local or remote storage.
let handingOff = false
export function setDesktopHandoff(active: boolean) { handingOff = active }

/** Cover the whole save, including preprocessing, retries and the final queued edit.
 * A component unmount cannot release a save that is still running. */
export function protectDesktopWork<Args extends unknown[], Result>(
  run: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    if (handingOff) throw new DOMException("Desktop update in progress", "AbortError")
    const release = holdDesktopUpdate()
    try { return await run(...args) }
    finally { release() }
  }
}
