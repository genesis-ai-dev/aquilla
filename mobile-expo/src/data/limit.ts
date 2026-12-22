// Downloads on a weak network: a few at a time (never 51 one after another, never 51 at once), each with its own time
// limit, and all of them stopped when the person goes back.

/** Runs `fn` over `items`, at most `n` at once; results in the items' order. The first failure ends the lot. */
export async function mapLimit<T, R>(items: readonly T[], n: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  let failed = false
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++
      try {
        out[i] = await fn(items[i]!, i)
      } catch (e) {
        failed = true
        throw e
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
  return out
}

/** Thrown when the person stopped the download (went back). */
export class Stopped extends Error {
  constructor() {
    super('Stopped.')
    this.name = 'Stopped'
  }
}

/**
 * A signal that ends after `ms`, or when `outer` does (the person went back). `done()` clears the timer. `timedOut()`
 * tells a time limit from the person stopping it.
 */
export function timeLimit(ms: number, outer?: AbortSignal): { signal: AbortSignal; done: () => void; timedOut: () => boolean } {
  const c = new AbortController()
  let timed = false
  const timer = setTimeout(() => {
    timed = true
    c.abort()
  }, ms)
  const stop = () => c.abort()
  if (outer?.aborted) c.abort()
  else outer?.addEventListener('abort', stop)
  return {
    signal: c.signal,
    done: () => {
      clearTimeout(timer)
      outer?.removeEventListener('abort', stop)
    },
    timedOut: () => timed,
  }
}

/** A fetch that gives up after `ms` (or when `outer` ends), with a plain-words message. */
export async function fetchWithin(get: typeof fetch, url: string, ms: number, outer?: AbortSignal): Promise<Response> {
  if (outer?.aborted) throw new Stopped()
  const t = timeLimit(ms, outer)
  try {
    return await get(url, { signal: t.signal })
  } catch (e) {
    if (outer?.aborted) throw new Stopped()
    if (t.timedOut()) throw new Error('The download took too long. Try again on a better connection.')
    throw e
  } finally {
    t.done()
  }
}
