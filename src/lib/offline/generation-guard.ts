// Older builds must not open newer offline data: LiveStore would skip unknown events, queued edits included.
// Accepted gap: edits queued before a manual downgrade wait (and may conflict) until the next update; see PR #1279.
import { leaderLockName } from "./leader-lock"
import { STORE_ID } from "./store-id"
import { OFFLINE_DATA_GENERATION } from "./schema"

export class NewerOfflineDataError extends Error {
  readonly storedGeneration: number
  readonly buildGeneration: number

  constructor(storedGeneration: number, buildGeneration: number) {
    super(
      `Offline data on this device is generation ${storedGeneration}, newer than this build's ${buildGeneration} — not opening it`,
    )
    this.name = "NewerOfflineDataError"
    this.storedGeneration = storedGeneration
    this.buildGeneration = buildGeneration
  }
}

export interface GenerationMarker {
  read: () => Promise<number | null>
  write: (generation: number, previous: number | null) => Promise<void>
}

// Sits beside LiveStore's store dir, not in it: deleting only that dir must delete this too.
export const GENERATION_MARKER_FILE = "aquilla-offline.generation"

export const opfsGenerationMarker: GenerationMarker = {
  async read() {
    const root = await navigator.storage.getDirectory()
    let handle: FileSystemFileHandle
    try {
      handle = await root.getFileHandle(GENERATION_MARKER_FILE)
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotFoundError") return null
      throw error
    }
    const text = (await (await handle.getFile()).text()).trim()
    const generation = Number(text)
    if (!Number.isSafeInteger(generation) || generation < 1 || String(generation) !== text) {
      throw new Error("Unreadable offline generation marker")
    }
    return generation
  },
  async write(generation, previous) {
    const root = await navigator.storage.getDirectory()
    // Never expose an empty marker on first use, including after a quota error.
    const fresh = previous === null
    const name = fresh ? GENERATION_MARKER_FILE + ".creating" : GENERATION_MARKER_FILE
    const handle = await root.getFileHandle(name, { create: fresh })
    const writable = await handle.createWritable()
    try {
      await writable.write(String(generation))
      await writable.close()
    } catch (error) {
      await writable.abort().catch(() => {})
      throw error
    }
    if (fresh) {
      if (await this.read() !== null) throw new Error("Another build claimed offline data")
      if (!("move" in handle) || typeof handle.move !== "function") throw new Error("Storage cannot publish marker")
      await handle.move(root, GENERATION_MARKER_FILE)
    }
  },
}

export async function verifyOfflineGeneration(
  marker: GenerationMarker = opfsGenerationMarker,
  buildGeneration: number = OFFLINE_DATA_GENERATION,
): Promise<void> {
  const value = await marker.read()
  if (value !== null && value > buildGeneration) throw new NewerOfflineDataError(value, buildGeneration)
  if (value !== buildGeneration) throw new Error("Offline generation was not recorded")
}

async function claimOnce(marker: GenerationMarker, generation: number): Promise<void> {
  const stored = await marker.read()
  if (stored === generation) return
  if (stored !== null) {
    if (!Number.isSafeInteger(stored) || stored < 1) throw new Error("Invalid stored generation")
    if (stored > generation) throw new NewerOfflineDataError(stored, generation)
  }
  // Serialize marker changes with the worker that owns the database files.
  // Only take a free lock. A busy writer must never be displaced by a claim.
  if (marker === opfsGenerationMarker) {
    return navigator.locks.request(leaderLockName(STORE_ID), { ifAvailable: true }, async lock => {
      if (!lock) throw new DOMException("Offline leader still active", "NoModificationAllowedError")
      await publishGeneration(marker, generation, stored)
    })
  }
  await publishGeneration(marker, generation, stored)
}

async function publishGeneration(marker: GenerationMarker, generation: number, stored: number | null): Promise<void> {
  try {
    await marker.write(generation, stored)
  } catch (error) {
    // Close can report failure after publishing. Reconcile before any further write.
    const actual = await marker.read()
    if (actual === generation) return
    if (actual !== null && actual > generation) throw new NewerOfflineDataError(actual, generation)
    if (actual !== stored) throw new Error("Offline generation changed during write", { cause: error })
    throw error
  }
  await verifyOfflineGeneration(marker, generation)
}

export async function claimOfflineGeneration(
  marker: GenerationMarker = opfsGenerationMarker,
  buildGeneration: number = OFFLINE_DATA_GENERATION,
): Promise<void> {
  if (!Number.isSafeInteger(buildGeneration) || buildGeneration < 1) throw new Error("Invalid build generation")
  for (const delay of [0, 250, 1000, 4000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    try {
      const claim = () => claimOnce(marker, buildGeneration)
      if (marker === opfsGenerationMarker) await navigator.locks.request(GENERATION_MARKER_FILE, claim)
      else await claim()
      return
    } catch (error) {
      // Only retry transient storage failures. Quota, corrupt data and revoked
      // access need intervention. Do not restart the page or adapter here.
      if (delay === 4000 || !(error instanceof DOMException) ||
          !["AbortError", "UnknownError", "NoModificationAllowedError"].includes(error.name)) throw error
    }
  }
}
