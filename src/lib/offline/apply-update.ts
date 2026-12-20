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

type UpdateCommand = "install_app_update" | "restart_app" | "refresh_bundle"

export async function applyDesktopUpdate(command: UpdateCommand, version: string, transition?: Transition, currentCheck?: () => boolean) {
  return handoff({ command, version, transition }, currentCheck)
}

// Recovery reopens the current local document. Never activate a staged
// release or switch data generations as a side effect of a crash.
export function reloadDesktopDocument(currentCheck: () => boolean) {
  return handoff(null, currentCheck)
}

async function handoff(target: { command: UpdateCommand; version: string; transition?: Transition } | null,
  currentCheck?: () => boolean): Promise<void> {
  // The account can change and change back between two empty outbox reads.
  const owner = getActiveOutboxOwnerVersion()
  const revision = updateRevision()
  const interrupted = () => owner !== getActiveOutboxOwnerVersion() || revision !== updateRevision()
  const invoke = target ? (await import("@tauri-apps/api/core")).invoke : null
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
    if (!target || !invoke) return window.location.reload()
    await invoke(target.command, { confirmedVersion: target.version, ...(target.transition && { transition: target.transition }) })
  } catch (error) {
    if (closed) window.location.reload()
    else {
      setDesktopHandoff(false)
      document.body.inert = false
    }
    throw error
  }
}
