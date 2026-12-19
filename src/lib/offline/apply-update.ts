import type { Transition } from "@/hooks/useSafeDesktopTransition"
import { setDesktopHandoff } from "./update-work"
import { deviceReadyForUpdate } from "./device-update-gate"
import { getOfflineStore, whenOfflineStoreVerified } from "./store"
import { hasUpdateBlocker, updateRevision } from "./update-blockers"
import { deviceOutboxIdle, getActiveOutboxOwnerVersion } from "@/lib/sync/outbox"

// A timeout can cancel a read-only preflight. Never let the losing promise
// continue into shutdown, or turn the ordinary quit timeout into approval.
async function preflight() {
  const store = await getOfflineStore()
  await whenOfflineStoreVerified()
  return await deviceReadyForUpdate(store) ? store : null
}

export async function applyDesktopUpdate(command: "install_app_update" | "restart_app" | "refresh_bundle", version: string, transition?: Transition, currentCheck?: () => boolean) {
  // The account can change and change back between two empty outbox reads.
  const owner = getActiveOutboxOwnerVersion()
  const revision = updateRevision()
  const interrupted = () => owner !== getActiveOutboxOwnerVersion() || revision !== updateRevision()
  const { invoke } = await import("@tauri-apps/api/core")
  let timer: ReturnType<typeof setTimeout> | undefined
  const store = await Promise.race([
    preflight(),
    new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 5000) }),
  ]).finally(() => clearTimeout(timer))
  if ((currentCheck && !currentCheck()) || !store || interrupted() || document.body.inert || !store.syncStatus().isSynced) {
    throw new Error("Update deferred during local activity")
  }

  // Only the outgoing document is frozen. A rejected target after shutdown
  // reopens the existing selection on the same origin, never the staged one.
  document.body.inert = true
  let closed = false
  try {
    if (hasUpdateBlocker() || interrupted() || !store.syncStatus().isSynced) {
      throw new Error("New work appeared before shutdown")
    }
    setDesktopHandoff(true)
    await store.shutdownPromise()
    closed = true
    if (!await deviceOutboxIdle() || hasUpdateBlocker() || interrupted()) {
      throw new Error("Update cancelled after shutdown")
    }
    await invoke(command, { confirmedVersion: version, ...(transition && { transition }) })
  } catch (error) {
    if (closed) window.location.reload()
    else {
      setDesktopHandoff(false)
      document.body.inert = false
    }
    throw error
  }
}
