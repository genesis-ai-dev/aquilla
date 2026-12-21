// A worker deployment can precede web publication and the desktop watch.
// Treat it solely as a reason to consult the normal update endpoints.
export const RELEASE_FALLBACK_MS = 30 * 60_000
const listeners = new Set<() => void>()
const seen = new Set<string>()

export function observeDeployment(id: unknown): void {
  if (typeof id !== "string" || !/^[a-f0-9]{12}$/i.test(id) || seen.has(id)) return
  if (seen.size >= 32) seen.delete(seen.values().next().value!)
  seen.add(id)
  for (const listener of listeners) {
    // A failed update subscriber must never break heartbeat parsing.
    try { listener() } catch (error) { console.warn("[updates] deployment hint failed", error) }
  }
}

export function onDeployment(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// Spread the fleet after a worker change. Combine overlapping hints without
// pushing the first check back indefinitely. Manual checks never wait here.
export function scheduleDeploymentChecks(check: () => void, followUpMs: number): () => void {
  let first: ReturnType<typeof setTimeout> | undefined
  let followUp: ReturnType<typeof setTimeout> | undefined
  const stop = onDeployment(() => {
    const jitter = Math.floor(Math.random() * 10_000)
    first ??= setTimeout(() => {
      first = undefined
      check()
    }, jitter)
    clearTimeout(followUp)
    followUp = setTimeout(check, followUpMs + jitter)
  })
  return () => {
    stop()
    clearTimeout(first)
    clearTimeout(followUp)
  }
}
