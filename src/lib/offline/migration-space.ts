// A generation change can rebuild SQLite before the editor opens. Count only
// the offline store, never attachments or unrelated caches, as scratch input.
import { STORE_ID } from "./store-id"
import { isQuotaExceededError } from "../storage/storage-pressure"

const RESERVE = 128 * 1024 * 1024
const RETRY_MS = 30_000
type Pressure = number | null // zero is ready, null means unmeasurable
let pressure: Pressure = 0
const listeners = new Set<() => void>()
export function migrationPressure() { return pressure }
export function subscribeMigrationPressure(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function publish(next: Pressure) {
  if (pressure === next) return
  pressure = next
  listeners.forEach(listener => listener())
}

function entries(dir: FileSystemDirectoryHandle) {
  return (dir as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> }).values()
}

async function storeSize(dir: FileSystemDirectoryHandle, depth = 0): Promise<number> {
  if (depth > 8) throw new Error("Unknown offline storage layout")
  let bytes = 0
  for await (const entry of entries(dir)) {
    bytes += entry.kind === "file"
      ? (await (entry as FileSystemFileHandle).getFile()).size
      : await storeSize(entry as FileSystemDirectoryHandle, depth + 1)
  }
  return bytes
}

async function shortage(stores: FileSystemDirectoryHandle[]): Promise<Pressure> {
  try {
    const { quota, usage } = await navigator.storage.estimate()
    if (typeof quota !== "number" || typeof usage !== "number" ||
        !Number.isSafeInteger(quota) || !Number.isSafeInteger(usage) || quota <= 0 || usage < 0) return null
    let needed = RESERVE
    for (const store of stores) needed += await storeSize(store)
    if (!Number.isSafeInteger(needed)) return null
    return Math.max(0, needed - Math.max(0, quota - usage))
  } catch {
    return null
  }
}

// A zero-byte intent survives a crash after claiming the generation. Remove
// only our own empty marker after the leader verifies the reopened store.
type Finish = () => Promise<void>

async function checkMigrationSpace(
  readGeneration: () => Promise<number | null>,
  target: number,
): Promise<Finish | Pressure> {
  const done = async () => {}
  const old = await readGeneration()
  if (old !== null && old > target) return done // the generation guard rejects this
  const root = await navigator.storage.getDirectory()
  const pending = "." + STORE_ID + ".rebuild-" + target
  let resuming = false
  try {
    const handle = await root.getFileHandle(pending)
    if ((await handle.getFile()).size !== 0) throw new Error("Unexpected offline rebuild marker")
    resuming = true
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error
  }
  if (!resuming && old === target) return done

  const stores: FileSystemDirectoryHandle[] = []
  for await (const item of entries(root)) {
    if (item.kind === "directory" && item.name.startsWith("livestore-" + STORE_ID + "@")) {
      stores.push(item as FileSystemDirectoryHandle)
    }
  }
  if (!resuming && old === null && !stores.length) return done
  const missing = await shortage(stores)
  if (missing !== 0) return missing
  const intent = await root.getFileHandle(pending, { create: true })
  if ((await intent.getFile()).size !== 0) throw new Error("Unexpected offline rebuild marker")
  return async () => {
    const handle = await root.getFileHandle(pending)
    if ((await handle.getFile()).size === 0) await root.removeEntry(pending)
  }
}

// Only storage preparation can repeat. Once an adapter has started it may
// have written user state and must never be started again by this retry loop.
export async function prepareMigration(
  read: () => Promise<number | null>,
  target: number,
  claim: () => Promise<void>,
): Promise<Finish> {
  const backoff = [250, 1000, 4000]
  let transient = 0
  try {
    for (;;) {
      // No Web Lock or file handles survive a wait. Another window can
      // finish the upgrade or replace an entire store while space is low.
      let result: Finish | Pressure
      try {
        result = await checkMigrationSpace(read, target)
      } catch (error) {
        if (isQuotaExceededError(error)) {
          result = null
        } else {
          if (!(error instanceof DOMException) ||
              !["AbortError", "UnknownError", "NoModificationAllowedError"].includes(error.name) ||
              transient === backoff.length) throw error
          await new Promise(resolve => setTimeout(resolve, backoff[transient++]))
          continue
        }
      }
      if (typeof result === "function") {
        try {
          await claim()
          return result
        } catch (error) {
          if (!isQuotaExceededError(error)) throw error
          result = null
        }
      }
      publish(result)
      await new Promise(resolve => setTimeout(resolve, RETRY_MS))
    }
  } finally {
    publish(0)
  }
}
