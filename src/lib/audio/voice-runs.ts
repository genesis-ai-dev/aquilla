// AQU-2924: the voice runs going right now, whichever way each was started
// (Make speech, Generate voices, Change voice). They share one progress banner,
// so its Stop has to reach all of them. Each run has a Stop of its own that a
// run begun later can neither take over nor clear.

export interface VoiceRun {
  signal: AbortSignal
  stop(): void
  /** The run is over: Stop has nothing left to reach here. */
  end(): void
}

const live = new Set<AbortController>()

export function startVoiceRun(): VoiceRun {
  const abort = new AbortController()
  live.add(abort)
  return { signal: abort.signal, stop: () => abort.abort(), end: () => { live.delete(abort) } }
}

export function stopVoiceRuns(): void {
  for (const abort of live) abort.abort()
}

// ── The lines being worked on right now ─────────────────────────────────────
// By any kind of run, or one line on its own. A run that reaches a line another
// is on waits for it, so the two never pay for the same thing side by side.

interface LineWork {
  request?: string
  /** Settles once the line is free again. */
  result: Promise<unknown>
}

const inWork = new Map<string, LineWork>()

/** What tells a line apart from every other file's and language's. */
export function lineKey(line: { id: string; fileId: string }, lane = ""): string {
  return `${line.fileId}/${lane}/${line.id}`
}

/**
 * Do `work` on a line once nobody else is on it. Null when `signal` ended the
 * wait. With `same`, a run that was on the line with the very same `request`
 * and came out `ok` answers for this one too.
 */
export async function onLine<T>(
  key: string,
  work: () => Promise<T>,
  opts: { signal?: AbortSignal; onWait?: () => void; same?: { request: string; ok(result: T): boolean } } = {},
): Promise<T | null> {
  const { signal, same } = opts
  for (let theirs = inWork.get(key); theirs; theirs = inWork.get(key)) {
    if (signal?.aborted) return null
    opts.onWait?.()
    const ended = await untilStopped(theirs.result.then((value) => ({ value }), () => null), signal)
    if (signal?.aborted) return null
    if (ended && same && theirs.request === same.request && same.ok(ended.value as T)) return ended.value as T
  }
  const result = (async () => work())().finally(() => { inWork.delete(key) })
  inWork.set(key, { request: same?.request, result })
  return result
}

function untilStopped<T>(wait: Promise<T>, signal: AbortSignal | undefined): Promise<T | null> {
  if (!signal) return wait
  return new Promise((resolve) => {
    const stop = () => resolve(null)
    signal.addEventListener("abort", stop, { once: true })
    void wait.then((value) => { signal.removeEventListener("abort", stop); resolve(value) })
  })
}
