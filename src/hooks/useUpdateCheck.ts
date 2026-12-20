import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { useSyncExternalStore } from "react"
import { parseContentHash, servedBuildIdentity } from "@/lib/build-identity"
import { onDeployment, RELEASE_FALLBACK_MS } from "@/lib/release-hints"

let unsubscribe: (() => void) | undefined
let lastCheck = -Infinity
let checking: AbortController | undefined
let followUp: ReturnType<typeof setTimeout> | undefined

// One poller for the whole app, however many places show the indicator
// (the left-rail VersionTag, the floating VersionBadge, the navigation
// watcher). The flag is sticky: once a newer build is seen it stays set
// until the page reloads, which is the only thing that can pick it up.
let available = false
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null
// AQU-2654: the poll only feeds an indicator, so a hidden tab does not need
// it. A tick that falls while the tab is hidden is skipped and remembered, and
// the check runs once when the tab is shown again: no later than it would have
// been seen anyway, since nobody was looking.
let skippedWhileHidden = false

function tick() {
  if (available) return
  if (typeof document !== "undefined" && document.hidden) {
    skippedWhileHidden = true
    return
  }
  const elapsed = Date.now() - lastCheck
  if (!checking && (elapsed < 0 || elapsed >= 30_000)) void check()
}

function onOffline() {
  // A failed launch check must not suppress a quick reconnect.
  checking?.abort()
  checking = undefined
  lastCheck = -Infinity
}

function onVisibilityChange() {
  if (document.hidden || !skippedWhileHidden) return
  skippedWhileHidden = false
  tick()
}

/** What `/version.json` publishes. Only `sha` is guaranteed: see AQU-2993. */
export type PublishedBuild = { sha?: string; contentHash?: string }

/**
 * AQU-2993 — whether the deployed build differs from the running one in
 * anything a reload would pick up.
 *
 * The commit is the wrong question. A release that only restamped the build
 * identity has a different sha and byte-identical assets, so comparing shas
 * told every open tab to reload for nothing. When both sides publish a content
 * digest, the digest is the comparison: it covers the emitted output and
 * nothing else.
 *
 * Without a valid digest on either side — a build from before this change, a
 * `version.json` served by an older deploy, a placeholder a failed stamp left
 * behind — the old sha comparison stands unchanged. Degrading to "prompt a bit
 * too often" is the safe direction; never prompting is not.
 */
export function isNewBuildPublished(
  running: { sha: string; contentHash: string | null },
  published: PublishedBuild,
): boolean {
  const publishedHash = parseContentHash(published.contentHash)
  if (running.contentHash && publishedHash) return publishedHash !== running.contentHash
  return !!published.sha && published.sha !== running.sha
}

async function check() {
  const controller = new AbortController()
  checking = controller
  lastCheck = Date.now()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const res = await fetch(`/version.json?_=${Date.now()}`, { cache: "no-store", redirect: "error", signal: controller.signal })
    if (!res.ok) return
    const published = (await res.json()) as PublishedBuild
    if (!controller.signal.aborted && !available && isNewBuildPublished(servedBuildIdentity(), published)) {
      available = true
      for (const listener of listeners) listener()
    }
  } catch {
    /* retry on the next hint or fallback */
  } finally {
    clearTimeout(timeout)
    if (checking === controller) checking = undefined
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!timer && !isTauriRuntime() && !import.meta.env.DEV) startPolling()
  return () => {
    listeners.delete(listener)
    if (!listeners.size && timer) stopPolling()
  }
}

function startPolling() {
  timer = setInterval(tick, RELEASE_FALLBACK_MS)
  unsubscribe = onDeployment(() => {
    tick()
    // The web asset deploy may finish after the worker switch.
    clearTimeout(followUp)
    followUp = setTimeout(tick, 2 * 60_000)
  })
  window.addEventListener("online", tick)
  window.addEventListener("offline", onOffline)
  tick()
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibilityChange)
}

function stopPolling() {
  if (timer) clearInterval(timer)
  timer = null
  unsubscribe?.()
  clearTimeout(followUp)
  window.removeEventListener("online", tick)
  window.removeEventListener("offline", onOffline)
  onOffline()
  skippedWhileHidden = false
  if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibilityChange)
}

/** Test seam: run the poller as a production build would. */
export function __startUpdatePollingForTests(): () => void {
  startPolling()
  return stopPolling
}

/** True once a build newer than this one is deployed. Uses deployment hints and a visible-tab fallback. */
export function useUpdateCheck(): boolean {
  return useSyncExternalStore(subscribe, () => available, () => false)
}

/** Test seam: pretend the poller saw a newer build (or reset it). */
export function __setUpdateAvailableForTests(value: boolean) {
  available = value
  for (const listener of listeners) listener()
}

/**
 * Where a reload must never happen on its own: the editor. An edit in
 * flight lives in the outbox (IndexedDB) and would survive, but the
 * contributor's place, selection and focus lock would not.
 */
export function isEditorPath(pathname: string): boolean {
  return /^\/project\/[^/]+\/editor(\/|$)/.test(pathname)
}

/** Focusable things you cannot type prose into. */
const NON_TEXT_INPUT_TYPES = new Set([
  "button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit",
])

/**
 * AQU-2335 — the other half of "a new build never interrupts input".
 * `isEditorPath` guards the editor *route*; this guards the *keystroke*,
 * wherever it is being typed: a cell editor, the agent composer, a comment
 * box, any form field. The update flag is sticky, so a reload skipped here
 * is only deferred — the next navigation with the caret out of a field
 * takes the new build. An explicit click also checks pending work and host availability.
 */
export function isTypingSomewhere(doc: Document | undefined = globalThis.document): boolean {
  const el = doc?.activeElement
  if (!el) return false
  if (el.tagName === "TEXTAREA") return true
  if (el.tagName === "INPUT") {
    return !NON_TEXT_INPUT_TYPES.has((el.getAttribute("type") ?? "text").toLowerCase())
  }
  // TipTap (cell editor, agent composer) and any other rich-text surface.
  if ("isContentEditable" in el && (el as HTMLElement).isContentEditable) return true
  return el.getAttribute("role") === "textbox"
}
