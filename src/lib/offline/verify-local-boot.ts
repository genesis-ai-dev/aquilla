import { verifyDeviceOutbox } from "@/lib/sync/outbox"
import { opfsGenerationMarker } from "./generation-guard"
import { OFFLINE_DATA_GENERATION, tables } from "./schema"
import { getOfflineStore, whenOfflineStoreVerified } from "./store"

/** Local health is independent of network access, authentication and queue drain. */
export async function verifyLocalBoot(): Promise<void> {
  const store = await getOfflineStore()
  // Boot can resolve on timeout. A slow rebuild must still give a positive verdict.
  await whenOfflineStoreVerified()
  const queue = store.query(tables.eventQueue.select("id", "status"))
  if (queue.some(row => !row.id || !["pending", "flushing", "failed"].includes(row.status))) {
    throw new Error("Invalid offline queue")
  }
  await verifyDeviceOutbox()
  if (await opfsGenerationMarker.read() !== OFFLINE_DATA_GENERATION) throw new Error("Unverified data generation")
}
