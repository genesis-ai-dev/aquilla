/**
 * Desktop: whether the server is reachable, for decisions that take the user
 * away from the online pages (the offline org view, holding sign-in back).
 *
 * The Rust probe behind {@link desktopConnectivity} counts any failed request
 * as offline, and its request does not go through the web view's network
 * stack: it trusts only its bundled webpki roots, not the system's, and does
 * not follow the macOS system proxy. Behind a TLS-inspecting proxy or
 * antivirus, or a proxy-only network, it reads offline while every fetch the
 * app makes succeeds. Taken alone, that reading would hold an expired session
 * on the offline view for good and swap working online pages for it.
 *
 * So an "offline" reading is checked from the web view before it counts: a
 * `no-cors` HEAD to the API host, where any HTTP answer means reachable.
 * While that check is out the last published reading stands (online stays
 * online; a launch stays unknown) — publishing unknown there would, past the
 * boot wait, count as "not offline" and send an expired session to a sign-in
 * page that can't work offline. The check is repeated
 * every {@link WEBVIEW_RECHECK_MS} for as long as the probe keeps reading
 * offline, so a network that drops (or comes back) under a wrong probe is
 * still noticed. Readings of online or unknown pass through unchanged.
 */
import { useSyncExternalStore } from "react"
import { AUTH_BASE } from "@/lib/frontier/auth"
import { desktopConnectivity, type ConnectivitySource } from "./connectivity"

/** A stalled network gets this long to answer the web view's check. */
export const WEBVIEW_CHECK_TIMEOUT_MS = 5_000

/** How often the web view re-checks while the probe keeps reading offline. */
export const WEBVIEW_RECHECK_MS = 30_000

/** True when the web view gets any HTTP answer from the API host. */
export async function webviewReachesServer(
  url: string = AUTH_BASE,
  timeoutMs: number = WEBVIEW_CHECK_TIMEOUT_MS,
): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    // `no-cors`: the answer is opaque, but it resolves only if one came back,
    // and it needs no CORS preflight that could fail on its own.
    await fetch(url, { method: "HEAD", mode: "no-cors", cache: "no-store", credentials: "omit", signal: controller.signal })
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * One unbroken stretch of the published reading being offline. A new object
 * each time the reading turns offline, so callers can tell stretches apart by
 * identity (two can start in the same millisecond).
 */
export interface OfflineEpisode {
  /** `Date.now()` when the reading turned offline. */
  readonly since: number
}

export interface ServerReachability extends ConnectivitySource {
  /** The stretch of offline readings in progress; `null` while not offline. */
  offlineEpisode(): OfflineEpisode | null
}

/**
 * {@link serverReachability} over any probe and check (tests inject both).
 * Starts listening to `raw` on first use and keeps listening, as the probe does.
 */
export function createServerReachability(
  raw: ConnectivitySource,
  check: () => Promise<boolean>,
  recheckMs: number = WEBVIEW_RECHECK_MS,
): ServerReachability {
  let started = false
  let rawOnline: boolean | null = null
  // The web view's answer while the probe reads offline. Until the first one
  // lands, the reading published before the probe went offline.
  let verified: boolean | null = null
  // Bumped on every probe change, so a check started under an earlier reading
  // can't land on a later one.
  let episode = 0
  let recheck: ReturnType<typeof setInterval> | null = null
  let published: boolean | null = null
  let offlineStretch: OfflineEpisode | null = null
  const listeners = new Set<(online: boolean | null) => void>()

  const effective = (): boolean | null => (rawOnline === false ? verified : rawOnline)
  const publish = () => {
    const next = effective()
    if (next === published) return
    published = next
    offlineStretch = next === false ? { since: Date.now() } : null
    for (const listener of [...listeners]) listener(next)
  }
  const runCheck = (id: number) => {
    void check()
      .catch(() => false)
      .then((reachable) => {
        if (id !== episode) return
        verified = reachable
        publish()
      })
  }
  const onRaw = (online: boolean | null) => {
    if (online === rawOnline) return
    rawOnline = online
    episode += 1
    verified = online === false ? published : null
    if (recheck != null) clearInterval(recheck)
    recheck = null
    if (online === false) {
      const id = episode
      runCheck(id)
      recheck = setInterval(() => runCheck(id), recheckMs)
    }
    publish()
  }
  const start = () => {
    if (started) return
    started = true
    raw.subscribe(onRaw)
    onRaw(raw.current())
  }

  return {
    current() {
      start()
      return effective()
    },
    offlineEpisode() {
      start()
      return offlineStretch
    },
    subscribe(listener) {
      start()
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** Desktop: the probe's reading, with "offline" confirmed by the web view. `null` = unknown. */
export const serverReachability: ServerReachability = createServerReachability(
  desktopConnectivity,
  () => webviewReachesServer(),
)

/** {@link serverReachability} as a hook. */
export function useServerReachability(): boolean | null {
  return useSyncExternalStore(serverReachability.subscribe, serverReachability.current, () => null)
}
