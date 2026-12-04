// AQU-2836: "offline means pause, not fail". Shared by the multipart upload
// (where it began), the request helper's retries and Transcribe all. Kept free
// of DOM-only types: build scripts reach it through the audio upload.

/** True when the browser says there is no network at all. `navigator.onLine`
 *  is only trustworthy as "false = offline"; true means "worth trying". */
export function browserOffline(): boolean {
  const nav = globalThis.navigator as { onLine?: boolean } | undefined
  return nav?.onLine === false
}

/**
 * Resolve as soon as the browser reports it is back online (or after `capMs`,
 * or if `signal` aborts). A no-op when the environment has no connectivity
 * signal or already reports itself online, so the caller's ordinary backoff is
 * what governs then.
 */
export async function waitForOnline(signal: AbortSignal | undefined, capMs: number): Promise<void> {
  const nav = globalThis.navigator as { onLine?: boolean } | undefined
  const target = globalThis as unknown as EventTarget
  if (!nav || typeof nav.onLine !== "boolean" || nav.onLine) return
  if (typeof target.addEventListener !== "function") return
  await new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      target.removeEventListener("online", finish)
      signal?.removeEventListener("abort", finish)
      resolve()
    }
    const timer = setTimeout(finish, capMs)
    target.addEventListener("online", finish)
    signal?.addEventListener("abort", finish)
  })
}

/** The words browsers use when the network, not the server, failed a request
 *  (Chrome, Firefox, Safari), and our own timeouts. */
const NETWORK_FAILURE =
  /failed to fetch|networkerror|network request failed|\bload failed|network connection was lost|internet connection appears to be offline|the operation timed out|signal timed out|connection stalled|request timed out/i

/** True for an error message that means the network failed. */
export function isNetworkFailureMessage(message: string): boolean {
  return NETWORK_FAILURE.test(message)
}
