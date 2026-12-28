// Offline text edits still waiting in LiveStore's `event_queue`. They reach the
// `cells` table only once the server has accepted them, so whatever shows that
// table must lay these on top. In the session that typed them an optimistic
// shadow does it; after a restart this queue is the only copy.
import type { Store } from "@livestore/livestore"
import { isInOutboxInstead, subscribeRescuedFromOfflineQueue } from "@/lib/sync/offline-stall-rescue"
import type { OutboxRecord } from "@/lib/sync/outbox"
import type { CqrsRawEvent, OutboxPayloadFor } from "@/lib/sync/outbox-types"
import { isOfflineStoreShutDown } from "./checked-commit"
import { tables, type schema } from "./schema"

type OfflineStore = Store<typeof schema>

export interface QueuedTargetCommit {
  id: string
  cellId: string
  clientTs: number
  payload: OutboxPayloadFor<"target.cell.commit">
}

const queuedCommitsQuery = (projectId: string, fileId: string) =>
  tables.eventQueue.select().where({ projectId, fileId, kind: "target.cell.commit" })

/**
 * The file's queued commits in the order they will be sent, so the last one
 * for a cell is its newest text. Leaves out refused rows (not going anywhere
 * until the user retries them) and rows rescued into the IndexedDB outbox,
 * whose readers already show them.
 */
export function readQueuedTargetCommits(store: OfflineStore, projectId: string, fileId: string): QueuedTargetCommit[] {
  // Every query on a store that has shut down throws.
  if (isOfflineStoreShutDown(store)) return []
  const commits: QueuedTargetCommit[] = []
  for (const row of store.query(queuedCommitsQuery(projectId, fileId))) {
    if (row.status === "failed" || !row.cellId || isInOutboxInstead(row.id)) continue
    commits.push({
      id: row.id,
      cellId: row.cellId,
      clientTs: row.clientTs.getTime(),
      payload: row.payload as QueuedTargetCommit["payload"],
    })
  }
  return commits.sort((a, b) => a.clientTs - b.clientTs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

const queuedRowsQuery = (projectId: string, fileId: string) =>
  tables.eventQueue.select().where({ projectId, fileId })

/**
 * The file's queued edits and approvals, shaped like outbox records so the
 * approval overlay can treat both queues alike. Refused rows are included,
 * marked `failed`; rows rescued into the IndexedDB outbox are not.
 */
export function readQueuedRecords(store: OfflineStore, projectId: string, fileId: string): OutboxRecord[] {
  if (isOfflineStoreShutDown(store)) return []
  const records: OutboxRecord[] = []
  for (const row of store.query(queuedRowsQuery(projectId, fileId))) {
    if (!row.cellId || isInOutboxInstead(row.id)) continue
    records.push({
      id: row.id,
      enqueuedAt: row.createdAt.getTime(),
      event: {
        id: row.id,
        schemaVersion: row.schemaVersion,
        kind: row.kind,
        projectId,
        fileId,
        cellId: row.cellId,
        parentId: row.parentId,
        author: row.author,
        payload: row.payload,
        clientTs: row.clientTs.getTime(),
      } as CqrsRawEvent,
      attempts: 0,
      lastAttemptAt: null,
      lastError: null,
      status: row.status === "failed" ? "failed" : "pending",
    })
  }
  return records
}

/** Calls `onChange` when `readQueuedTargetCommits` may answer differently. */
export function subscribeToQueuedTargetCommits(
  store: OfflineStore,
  projectId: string,
  fileId: string,
  onChange: () => void,
): () => void {
  return subscribeToQueue(store, queuedCommitsQuery(projectId, fileId), onChange)
}

/** Calls `onChange` when `readQueuedRecords` may answer differently. */
export function subscribeToQueuedRecords(
  store: OfflineStore,
  projectId: string,
  fileId: string,
  onChange: () => void,
): () => void {
  return subscribeToQueue(store, queuedRowsQuery(projectId, fileId), onChange)
}

function subscribeToQueue(
  store: OfflineStore,
  query: ReturnType<typeof queuedRowsQuery>,
  onChange: () => void,
): () => void {
  const unsubscribeQueue = store.subscribe(query, onChange)
  const unsubscribeRescued = subscribeRescuedFromOfflineQueue(onChange)
  return () => {
    unsubscribeQueue()
    unsubscribeRescued()
  }
}
