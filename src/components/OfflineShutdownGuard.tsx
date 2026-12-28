import { useEffect, useRef } from "react"
import { useOfflineStore } from "@/context/OfflineStoreContext"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { shutdownOfflineStoreGracefully } from "@/lib/offline/shutdown"
import { rescueUnpersistedOfflineWrites, whenOutboxWritesSettled } from "@/lib/sync/outbox"
import { flushPendingEdits } from "@/lib/sync/pending-edits"

const PREPARE_SHUTDOWN_EVENT = "offline://prepare-shutdown"
const CONFIRM_SHUTDOWN_COMMAND = "confirm_offline_shutdown"
/**
 * The whole JS side of the handshake: settling in-flight writes plus the
 * drain's sync wait. Rust exits at 6s (shutdown_guard.rs SHUTDOWN_TIMEOUT);
 * the remaining second is for the store's own shutdown, which releases its
 * OPFS lock — cut off there, the next launch can come up without its data.
 */
const SHUTDOWN_BUDGET_MS = 5_000
/** Longest the in-flight writes may take out of that budget. */
const WRITES_SETTLE_MS = 2_000

/**
 * Invisible mount: the JS side of the graceful-shutdown handshake with
 * src-tauri/src/shutdown_guard.rs. Rust prevents the real window
 * close/app quit and emits `offline://prepare-shutdown`, then holds up
 * exiting until either this confirms or 6s elapse. On receipt, commits any
 * text still inside an editor's idle debounce, then flushes the
 * offline store's pending writes to the leader (see shutdown.ts for why
 * that can't be skipped) before telling Rust it's safe to actually exit.
 *
 * A no-op outside the Tauri desktop shell — the event never fires there
 * since there's no Rust backend to emit it.
 *
 * Rendered inside <OfflineStoreProvider> in App.tsx, alongside the other
 * invisible offline mounts.
 */
export function OfflineShutdownGuard(): null {
  const { store } = useOfflineStore()
  const storeRef = useRef(store)
  useEffect(() => {
    storeRef.current = store
  }, [store])

  useEffect(() => {
    if (!isTauriRuntime()) return
    let cancelled = false
    let unlisten: (() => void) | undefined

    void (async () => {
      // Dynamically imported so the browser SPA never pulls @tauri-apps/api
      // into its bundle — same convention as connectivity.ts/store.ts.
      const [{ invoke }, { listen }] = await Promise.all([
        import("@tauri-apps/api/core"),
        import("@tauri-apps/api/event"),
      ])
      if (cancelled) return
      unlisten = await listen(PREPARE_SHUTDOWN_EVENT, () => {
        void (async () => {
          // Text still inside an editor's idle debounce goes to its queue
          // first; then wait for those writes to land in the store, which
          // the drain below can only see once they have.
          // Rust uses elapsed time. A wall-clock change must not extend
          // this deadline past the native exit, or cut the drain short.
          const deadline = performance.now() + SHUTDOWN_BUDGET_MS
          flushPendingEdits()
          const remaining = () => Math.max(0, deadline - performance.now())
          const queued = await whenOutboxWritesSettled(Math.min(WRITES_SETTLE_MS, remaining()))
          const current = storeRef.current
          let persisted = true
          if (current) {
            // One deadline for both waits: the sync wait gets what's left,
            // and nothing past it. A floor here would eat the second kept for
            // the store's own shutdown when the editor flush ran long, and
            // Rust cutting that off can cost the whole copy, not one write.
            persisted = await shutdownOfflineStoreGracefully(current, remaining()).catch(() => false)
          }
          // The watchdog's rescue copies only writes the leader has not
          // acknowledged. On failure it retains their restart journal.
          if (!persisted) persisted = await rescueUnpersistedOfflineWrites().catch(() => false)
          if (!queued || !persisted) {
            console.error("[offline] Cannot confirm all pending edits reached local storage before quit")
            return
          }
          await invoke(CONFIRM_SHUTDOWN_COMMAND).catch(() => {})
        })()
      })
      if (cancelled) unlisten?.()
    })().catch(() => {
      // Not-yet-ready IPC bridge (or a mocked isTauriRuntime() in tests) —
      // Rust's timeout still fires and exits normally, just without a clean
      // flush, same degradation as the pre-fix behavior.
    })

    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  return null
}
