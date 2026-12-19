import type { Store } from "@livestore/livestore"
import { deviceOutboxIdle } from "@/lib/sync/outbox"
import { tables, type schema } from "./schema"

import { hasUpdateBlocker, updateRevision } from "./update-blockers"

function localIdle(store: Store<typeof schema>) {
  return !hasUpdateBlocker() && !document.activeElement?.matches("input, textarea, select, [contenteditable=true]") &&
    !document.querySelector('dialog[open], [role="dialog"], [aria-busy="true"], [data-update-blocked]') &&
    store.syncStatus().isSynced && store.query(tables.eventQueue.count()) === 0 &&
    store.query(tables.offlineProjects.select("status")).every(status => status === "ready")
}

/** No counts, names, reasons or held project IDs escape this check. */
export async function deviceReadyForUpdate(store: Store<typeof schema> | null): Promise<boolean> {
  const start = updateRevision()
  try {
    if (!store || !localIdle(store)) return false
    const [{ getCompletionBatchProgress }, { isBulkUploadRunning }] = await Promise.all([
      import("@/lib/completion/batch-completion"), import("@/lib/audio/bulk-upload/engine"),
    ])
    if (!await deviceOutboxIdle()) return false
    return updateRevision() === start && localIdle(store) && !isBulkUploadRunning() && getCompletionBatchProgress()?.finished !== false
  } catch {
    return false
  }
}
