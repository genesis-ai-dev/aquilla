import { useEffect, useState } from "react"
import { useOfflineStore } from "@/context/OfflineStoreContext"
import { readQueuedRecords, subscribeToQueuedRecords } from "@/lib/offline/queued-edits"
import type { OutboxRecord } from "@/lib/sync/outbox"

const NONE: readonly OutboxRecord[] = []

// A queued row never changes except in status.
const sameRows = (a: readonly OutboxRecord[], b: readonly OutboxRecord[]) =>
  a.length === b.length && a.every((r, i) => r.id === b[i].id && r.status === b[i].status)

/**
 * Desktop: the file's edits and approvals waiting in LiveStore's queue, which
 * the IndexedDB outbox never sees. Always empty in the browser.
 */
export function useQueuedOfflineRecords(projectId: string | null, fileId: string | null): readonly OutboxRecord[] {
  const { store } = useOfflineStore()
  const [read, setRead] = useState<{ fileId: string | null; records: readonly OutboxRecord[] }>({ fileId: null, records: NONE })

  useEffect(() => {
    if (!store || !projectId || !fileId) return
    const refresh = () => {
      const records = readQueuedRecords(store, projectId, fileId)
      setRead((prev) => prev.fileId === fileId && sameRows(prev.records, records) ? prev : { fileId, records })
    }
    refresh()
    return subscribeToQueuedRecords(store, projectId, fileId, refresh)
  }, [store, projectId, fileId])

  return store && read.fileId === fileId ? read.records : NONE
}
