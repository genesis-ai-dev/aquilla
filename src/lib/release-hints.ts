// A worker deployment can precede web publication and the desktop watch.
// Treat it solely as a reason to consult the normal update endpoints.
export const RELEASE_FALLBACK_MS = 30 * 60_000
const listeners = new Set<() => void>()
const seen = new Set<string>()

export function observeDeployment(id: unknown): void {
  if (typeof id !== "string" || !/^[a-f0-9]{12}$/i.test(id) || seen.has(id)) return
  if (seen.size >= 32) seen.delete(seen.values().next().value!)
  seen.add(id)
  for (const listener of listeners) listener()
}

export function onDeployment(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
