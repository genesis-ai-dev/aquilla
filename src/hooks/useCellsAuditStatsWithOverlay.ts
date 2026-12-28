import { useCallback, useMemo, useState } from "react"
import { useCellsAuditStats, type CellAuditStats } from "./useCellsAuditStats"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { recordsEqual, usePendingOutboxRecords } from "./usePendingOutboxRecords"
import { useQueuedOfflineRecords } from "./useQueuedOfflineRecords"
import type { OutboxRecord } from "@/lib/sync/outbox"
import { OUTBOX_VIEW_LIMIT } from "./useOutboxSnapshot"
import {
  applyOutboxOverlay,
  editsBeforeVotes,
  pendingCellIds,
  reconcileFlushShadows,
  type FlushShadowState,
} from "@/lib/sync/audit-stats-overlay"

interface UseCellsAuditStatsWithOverlayOptions {
  enabled: boolean
  /** Needed on desktop to find what waits in the offline queue. */
  projectId?: string | null
  fileId: string | null
  getTokenForFile: (fileId: string) => Promise<string | null>
  lane?: string
  /**
   * The outbox as the caller already holds it: ALL statuses, every file
   * (`useOutbox().inspectorRecords`). When given, this hook filters it to the
   * file and does not read the outbox itself, so an outbox change reaches the
   * caller in the same render as the rest of that snapshot, not one later.
   */
  outboxRecords?: readonly OutboxRecord[]
}

interface ScopedRecords {
  from: readonly OutboxRecord[] | null
  fileId: string | null
  records: OutboxRecord[]
}
const NO_SCOPED: ScopedRecords = { from: null, fileId: null, records: [] }

const EMPTY_SHADOWS: FlushShadowState = new Map()
const EMPTY_IDS: ReadonlySet<string> = new Set()

interface OverlaySnapshot {
  base: ReadonlyMap<string, CellAuditStats>
  pending: ReadonlyArray<OutboxRecord>
  failedCellIds: ReadonlySet<string>
  lane: string
  complete: boolean
  fileId: string
  shadows: FlushShadowState
  prevPendingCellIds: ReadonlySet<string>
  prevOverlaid: ReadonlyMap<string, CellAuditStats> | null
  out: ReadonlyMap<string, CellAuditStats>
}

function splitByStatus(records: readonly OutboxRecord[]): { pending: OutboxRecord[]; failedCellIds: Set<string> } {
  const pending = records.filter((r) => (r.status ?? "pending") !== "failed")
  const failedCellIds = new Set<string>()
  for (const r of records) {
    if ((r.status ?? "pending") === "failed" && r.event.cellId) failedCellIds.add(r.event.cellId)
  }
  return { pending, failedCellIds }
}

/** The outbox's records plus those waiting in the desktop queue, in replay order. */
const withQueued = (outbox: readonly OutboxRecord[], queued: readonly OutboxRecord[]) =>
  queued.length === 0 ? outbox : editsBeforeVotes([...outbox, ...queued])

/** The overlaid map for these inputs, with the shadows carried over from `snap`. */
function overlayFrom(
  snap: OverlaySnapshot | null,
  input: Pick<OverlaySnapshot, "base" | "pending" | "failedCellIds" | "lane" | "complete" | "fileId">,
): OverlaySnapshot {
  const { base, pending, failedCellIds, lane, complete, fileId } = input
  const overlaid = pending.length === 0 ? base : applyOutboxOverlay({ base, pending, lane, baseComplete: complete })
  // A view switch (file or lane) drops every shadow: the map it was pinned
  // against is gone.
  const sameView = !!snap && snap.fileId === fileId && snap.lane === lane
  const r = reconcileFlushShadows({
    base,
    pending,
    failedCellIds,
    overlaid,
    prevPendingCellIds: sameView ? snap.prevPendingCellIds : EMPTY_IDS,
    prevOverlaid: sameView ? snap.prevOverlaid : null,
    prev: sameView ? snap.shadows : EMPTY_SHADOWS,
  })
  return {
    base, pending, failedCellIds, lane, complete, fileId,
    shadows: r.shadows, prevPendingCellIds: pendingCellIds(pending), prevOverlaid: r.out, out: r.out,
  }
}

/**
 * Combines server (Postgres) audit stats with the client outbox so users see their own
 * pending commits/validations immediately, before the next 30s refetch.
 *
 * Pending events are filtered to the active fileId — the outbox can hold
 * events for many files, but the stats view is per-file. Subscription-based
 * via the outbox in-process notifier (see usePendingOutboxRecords).
 *
 * A flushed record's overlay is pinned as a shadow until the server map's
 * entry for that cell is refetched, so the pill does not flash back to the
 * pre-click state in the gap between the IDB delete and the targeted GET
 * (see `reconcileFlushShadows`).
 */
export function useCellsAuditStatsWithOverlay(
  opts: UseCellsAuditStatsWithOverlayOptions,
): {
  byCellId: Map<string, CellAuditStats>
  complete: boolean
  isLoading: boolean
  isError: boolean
  revalidate: () => void
  revalidateCellStats: (cellId: string) => void
  applyCommittedCellStats: (cellId: string, rows: readonly CellRow[]) => boolean
  applyValidationCellStats: (record: Pick<OutboxRecord, "event">) => boolean
  /**
   * What `byCellId` will be once the shared outbox list holds `all` (one scan
   * of the outbox, every file and status), or null when that changes nothing
   * for this file or the hook reads the outbox itself. For a subscriber that
   * holds the scan before React has rendered it: the cell store applies this
   * in the task the scan resolved in, so the render that follows finds the
   * store already agreeing and does not wake the workspace a second time.
   * Nothing is recorded here; the render stays the one that decides.
   */
  auditStatsForOutbox: (all: readonly OutboxRecord[]) => ReadonlyMap<string, CellAuditStats> | null
} {
  const { byCellId: base, complete, isLoading, isError, revalidate, revalidateCellStats, applyCommittedCellStats, applyValidationCellStats } = useCellsAuditStats(opts)

  // `includeFailed` so a record that was QUARANTINED can be told apart from
  // one that FLUSHED: only the latter earns a shadow. Quarantined records are
  // split out below and never reach the overlay (AQU-274).
  const shared = opts.outboxRecords
  const ownRecords = usePendingOutboxRecords({
    enabled: !!opts.fileId && !shared,
    fileId: opts.fileId,
    includeFailed: true,
  })
  // The file's slice of the shared list, kept by identity while its content
  // is unchanged (another file's event must not recompute this file's overlay).
  const [scoped, setScoped] = useState<ScopedRecords>(NO_SCOPED)
  let sharedRecords = scoped.records
  if (shared && (scoped.from !== shared || scoped.fileId !== opts.fileId)) {
    const next = opts.fileId ? shared.filter((r) => r.event.fileId === opts.fileId) : []
    sharedRecords = recordsEqual(scoped.records, next) ? scoped.records : next
    setScoped({ from: shared, fileId: opts.fileId, records: sharedRecords })
  }
  const outboxRecords = shared ? sharedRecords : ownRecords
  // Without these, an approval made offline did not count as the reader's own:
  // Undo refused it, and it read "Not validated" once its row was redrawn.
  const queuedRecords = useQueuedOfflineRecords(opts.projectId ?? null, opts.fileId)
  const { pending, failedCellIds } = useMemo(
    () => splitByStatus(withQueued(outboxRecords, queuedRecords)),
    [outboxRecords, queuedRecords],
  )

  const lane = opts.lane ?? ""

  // Shadow bookkeeping across renders, kept as "state derived from the previous
  // render" (the React-documented pattern, so the compiler and the refs rule
  // are both satisfied): recompute only when an input changes, and store the
  // inputs alongside so the render-time setState settles in one pass.
  const [snap, setSnap] = useState<OverlaySnapshot | null>(null)
  const fileId = opts.fileId ?? ""
  let out: ReadonlyMap<string, CellAuditStats>
  if (
    snap &&
    snap.base === base && snap.pending === pending && snap.failedCellIds === failedCellIds &&
    snap.lane === lane && snap.complete === complete && snap.fileId === fileId
  ) {
    out = snap.out
  } else {
    const next = overlayFrom(snap, { base, pending, failedCellIds, lane, complete, fileId })
    out = next.out
    setSnap(next)
  }
  const usesSharedList = Boolean(shared)
  const auditStatsForOutbox = useCallback(
    (all: readonly OutboxRecord[]) => {
      if (!usesSharedList || !fileId) return null
      // The same slice of the scan that OutboxProvider publishes as `inspectorRecords`.
      const next = all.slice(0, OUTBOX_VIEW_LIMIT).filter((r) => r.event.fileId === fileId)
      if (recordsEqual(outboxRecords, next)) return null
      return overlayFrom(snap, { base, ...splitByStatus(withQueued(next, queuedRecords)), lane, complete, fileId }).out
    },
    [base, complete, fileId, lane, outboxRecords, queuedRecords, snap, usesSharedList],
  )
  const byCellId = out as Map<string, CellAuditStats>

  return { byCellId, complete, isLoading, isError, revalidate, revalidateCellStats, applyCommittedCellStats, applyValidationCellStats, auditStatsForOutbox }
}
