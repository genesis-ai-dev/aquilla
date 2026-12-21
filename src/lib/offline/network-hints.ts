// Hints carry no URLs, account data or credentials. Only the shell decides
// whether the configured identity service is reachable.
export type Hint = "network" | "focus" | "success" | "failure" | "sync-failure" | "sync-open"
let send: ((kind: Hint) => void) | undefined

export function connectNetworkHints(notify: (kind: Hint) => void): () => void {
  syncHints.clear()
  send = notify
  return () => { if (send === notify) send = undefined }
}

export function report(kind: Hint): void {
  if (kind === "network") syncHints.clear()
  // A missing or closed desktop bridge must never fail an actual login.
  try { send?.(kind) } catch { /* the native fallback timer still runs */ }
}

// A burst across projects is one reason to recheck. The shell decides
// whether a probe is warranted. Neither signal claims identity is reachable.
const syncHints = new Map<string, number>()
export function hintSyncTransport(kind: "sync-failure" | "sync-open"): void {
  if (!send) return
  const now = performance.now()
  const last = syncHints.get(kind)
  if (last !== undefined && now >= last && now - last < 30_000) return
  syncHints.set(kind, now)
  report(kind)
}

// Scope this to identity calls. A project socket cannot prove that login works.
export async function fetchIdentity(url: string, init: RequestInit): Promise<Response> {
  try {
    const response = await fetch(url, init)
    if (response.ok && !response.redirected && response.headers?.get("content-type")?.startsWith("application/json")) {
      report("success")
    } else if (response.status >= 500 || response.redirected) report("failure")
    return response
  } catch (error) {
    if (!init.signal?.aborted) report("failure")
    throw error
  }
}
