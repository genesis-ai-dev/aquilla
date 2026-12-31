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
