// Browser-only listeners. Sync contract tests also import the signal
// producers from a worker environment without a DOM.
import { connectNetworkHints, report, type Hint } from "./network-hints"

export function watchNetworkHints(notify: (kind: Hint) => void): () => void {
  const network = () => {
    report("network")
  }
  const focus = () => { if (!document.hidden) report("focus") }
  window.addEventListener("online", network)
  window.addEventListener("offline", network)
  window.addEventListener("focus", focus)
  document.addEventListener("visibilitychange", focus)
  const stop = connectNetworkHints(notify)
  return () => {
    window.removeEventListener("online", network)
    window.removeEventListener("offline", network)
    window.removeEventListener("focus", focus)
    document.removeEventListener("visibilitychange", focus)
    stop()
  }
}
