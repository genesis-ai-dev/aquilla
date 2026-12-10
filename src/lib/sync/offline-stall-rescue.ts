/**
 * Edits committed to LiveStore's offline queue that its leader hasn't yet
 * written to disk, and what happens to them if the leader stalls.
 *
 * Until the leader confirms a commit it lives only in this page's memory, so
 * each keeps its localStorage journal entry (replayed on the next launch if
 * the page dies first). If the leader stalls (OfflineLeaderWatchdog),
 * `rescueUnpersistedOfflineWrites` copies them to the IndexedDB outbox, and
 * from then on IndexedDB owns them: the HTTP flusher stops waiting on their
 * offline-queue copies, and the offline sync adapter stops sending those, so
 * each rescued edit is uploaded once, by one queue. The adapter dequeues a
 * rescued row once IndexedDB's copy has left the outbox; until then it still
 * counts as unsynced (quit guard, update gate, catch-up). A healthy leader confirms
 * within milliseconds and none of this comes into play.
 *
 * New edits can't join the set once a stall is reported: `planOfflineRouting`
 * sends them to IndexedDB instead, and its commit refuses if the stall lands
 * while it was waiting on the store.
 */

import { isLeaderStalled, subscribeLeaderStalled } from "@/lib/offline/leader-watchdog"
import type { OutboxRecord } from "./outbox"

/**
 * Calls `onPersisted` once the leader has written a commit to disk, or
 * `onCannotConfirm` if the store can't say (it is shutting down); returns a
 * stop function.
 */
export type WhenPersisted = (onPersisted: () => void, onCannotConfirm: () => void) => () => void

export const nothingToPersist: WhenPersisted = (onPersisted) => {
  onPersisted()
  return () => {}
}

/** For a commit whose store can't confirm anything: rescue it now. */
export const cannotConfirmPersist: WhenPersisted = (_onPersisted, onCannotConfirm) => {
  onCannotConfirm()
  return () => {}
}

interface AwaitingPersist {
  records: readonly OutboxRecord[]
  clearJournal: () => void
  stopWatching: () => void
  /** Its store said it can't confirm the commit (shut down): the commit may never reach disk. */
  unconfirmable: boolean
}
const awaitingPersist = new Set<AwaitingPersist>()

/** Ids IndexedDB owns now, with their project. Their offline-queue copies are left alone. */
const rescuedIds = new Map<string, string>()

/**
 * What the server said to a rescued row's IndexedDB copy, when it was more
 * than "accepted": the adapter needs it once the copy has left the outbox,
 * to mark a conflict (stale) or keep the row as refused, as it would have for
 * its own POST. "discarded": the copy left without being uploaded (the user
 * discarded it in the outbox, or the server refused it while the leader was
 * stalled and IndexedDB dropped it), so the row goes the way a discarded
 * refused write does.
 */
export type RescuedOutcome = "stale" | "refused" | "discarded"
const rescuedOutcomes = new Map<string, RescuedOutcome>()

/**
 * Rescued ids whose IndexedDB copy is still being written. Not in the outbox
 * yet, so "not in the outbox" doesn't mean "uploaded": the adapter mustn't
 * dequeue them until the copy has landed (or failed and been forgotten).
 */
const copyingIds = new Set<string>()

/**
 * Rescued ids whose store couldn't confirm their commit (it shut down), so
 * their offline-queue row may exist only in a dead store's memory. Never
 * handed back to it: a refused copy keeps IndexedDB's own handling. A
 * shut-down store reports no stall, so `isLeaderStalled()` can't say this.
 */
const unconfirmableIds = new Set<string>()

/** True while a rescue is still writing `id`'s IndexedDB copy. */
export function isRescueCopyInFlight(id: string): boolean {
  return copyingIds.has(id)
}

export function isRescuedFromOfflineQueue(id: string): boolean {
  return rescuedIds.has(id)
}

/**
 * Rescued and its IndexedDB copy has landed: counted there, not in the offline
 * queue. Until the copy lands it is in neither, so it still counts (and holds
 * its children back) here.
 */
export function isInOutboxInstead(id: string): boolean {
  return rescuedIds.has(id) && !copyingIds.has(id)
}

// Anything that counts the offline queue (the outbox chip) re-counts when the
// set changes: a rescued row is counted once, as IndexedDB's.
const rescuedListeners = new Set<() => void>()

function notifyRescuedChanged(): void {
  // Each on its own: a listener that throws (one reading a store that has
  // shut down) mustn't fail the rescue that notified it, or the others.
  for (const cb of rescuedListeners) {
    try {
      cb()
    } catch (error) {
      console.warn("[offline] A rescued-rows listener failed", error)
    }
  }
}

/** Called whenever the rescued set changes; returns an unsubscribe. */
export function subscribeRescuedFromOfflineQueue(cb: () => void): () => void {
  rescuedListeners.add(cb)
  return () => {
    rescuedListeners.delete(cb)
  }
}

/** The offline queue's copies of `ids` are gone, or handed back (offline sync adapter): nothing left to leave alone. */
export function forgetRescuedFromOfflineQueue(ids: Iterable<string>): void {
  let changed = false
  for (const id of ids) {
    rescuedOutcomes.delete(id)
    unconfirmableIds.delete(id)
    changed = rescuedIds.delete(id) || changed
  }
  if (changed) notifyRescuedChanged()
}

/**
 * Marks rows as IndexedDB's. A rescue does this itself; the offline sync
 * adapter does it on launch for queued rows that also have an IndexedDB copy,
 * since this set doesn't survive a restart.
 */
export function markRescuedFromOfflineQueue(rows: Iterable<{ id: string; projectId: string }>): void {
  const before = rescuedIds.size
  for (const { id, projectId } of rows) if (!rescuedIds.has(id)) rescuedIds.set(id, projectId)
  if (rescuedIds.size !== before) notifyRescuedChanged()
}

/** The ids marked rescued for `projectId`, in no particular order. */
export function rescuedFromOfflineQueue(projectId: string): readonly string[] {
  const ids: string[] = []
  for (const [id, project] of rescuedIds) if (project === projectId) ids.push(id)
  return ids
}

/**
 * The HTTP flusher's results for rescued copies (outbox-flush.ts), recorded
 * before it removes them. Returns the refused ids that are rescued: the
 * flusher removes those rather than quarantining them, and the offline
 * adapter keeps the row as refused, where Retry and Discard live.
 *
 * Not while the leader is stalled, nor for an edit rescued because its store
 * shut down: the row it would hand back to exists only in this page's memory
 * (or nowhere), and the edit would be lost with its refusal.
 * IndexedDB keeps its usual handling then: a 403 is quarantined (the row
 * stays rescued until that copy is retried or discarded), any other refusal
 * is dropped, and the row goes with it.
 */
export function noteRescuedOutcomes(outcomes: {
  /** Accepted ids: a copy the user tried to discard but that uploaded anyway is an upload, not a discard. */
  accepted?: Iterable<string>
  stale: Iterable<string>
  refused: Iterable<{ id: string; status: number }>
}): ReadonlySet<string> {
  // The Discard click (or its removal failing) lost the race with this POST:
  // the server has the edit, so its row must be dequeued, not reverted.
  for (const id of outcomes.accepted ?? []) if (rescuedOutcomes.get(id) === "discarded") rescuedOutcomes.delete(id)
  for (const id of outcomes.stale) if (rescuedIds.has(id)) rescuedOutcomes.set(id, "stale")
  const stalled = isLeaderStalled()
  const refused = new Set<string>()
  for (const { id, status } of outcomes.refused) {
    if (!rescuedIds.has(id)) continue
    if (stalled || unconfirmableIds.has(id)) {
      if (status !== 403) rescuedOutcomes.set(id, "discarded")
      continue
    }
    rescuedOutcomes.set(id, "refused")
    refused.add(id)
  }
  return refused
}

/**
 * The user is discarding these outbox records (OutboxInspectorPopover). Call
 * before removing them: a rescued copy leaving the outbox otherwise reads as
 * uploaded, and its offline-queue row would be dequeued with its text still
 * shown as saved. Undone if the copy uploads after all (a POST already in
 * flight, or the removal failing): see `noteRescuedOutcomes`.
 */
export function noteDiscardedFromOutbox(ids: Iterable<string>): void {
  for (const id of ids) if (rescuedIds.has(id)) rescuedOutcomes.set(id, "discarded")
}

/** What the server said to a rescued copy that left the outbox, if more than "accepted". */
export function rescuedOutcome(id: string): RescuedOutcome | undefined {
  return rescuedOutcomes.get(id)
}

/** Cheap check before scanning a queue for rescued ids. */
export function anyRescuedFromOfflineQueue(): boolean {
  return rescuedIds.size > 0
}

/** True while an edit its store couldn't confirm (it shut down) still has no copy in IndexedDB. */
export function anyUnconfirmableAwaitingPersist(): boolean {
  for (const entry of awaitingPersist) if (entry.unconfirmable) return true
  return false
}

/**
 * Keeps `records`' journal entry until the leader has persisted their commit
 * (or a rescue has copied them to IndexedDB). Call it straight after the
 * commit, with no await in between, so a stall can't be reported in the gap.
 * A store that can't confirm the commit (shutting down) will never persist
 * it or report a stall, so `rescue` is called to copy it to IndexedDB now.
 */
export function holdJournalUntilPersisted(
  records: readonly OutboxRecord[],
  whenPersisted: WhenPersisted,
  clearJournal: () => void,
  rescue: () => void,
): void {
  const entry: AwaitingPersist = { records, clearJournal, stopWatching: () => {}, unconfirmable: false }
  awaitingPersist.add(entry)
  entry.stopWatching = whenPersisted(
    () => {
      if (awaitingPersist.delete(entry)) entry.clearJournal()
    },
    () => {
      if (!awaitingPersist.has(entry)) return
      entry.unconfirmable = true
      rescue()
    },
  )
}

// How long a split batch's next run waits for the leader to confirm the
// run before it. A healthy leader confirms in milliseconds; the runs not yet
// written sit only in the caller's memory meanwhile, unjournaled.
const RUN_CONFIRM_WAIT_MS = 1_000

/**
 * Resolves true once `cleared` does (a held journal entry has gone), or false
 * once the leader is reported stalled or `maxWaitMs` has passed. A batch
 * split into runs waits on each before writing the next, so held entries
 * can't pile up in localStorage; on false it sends the rest to IndexedDB,
 * whose entries clear as soon as it is written, rather than wait out a
 * possibly dead leader with the rest of the batch unjournaled.
 */
export function untilJournalClearedOrStalled(
  cleared: Promise<void>,
  maxWaitMs = RUN_CONFIRM_WAIT_MS,
): Promise<boolean> {
  if (isLeaderStalled()) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    const done = (wasCleared: boolean) => {
      unsubscribe()
      clearTimeout(timer)
      resolve(wasCleared)
    }
    const unsubscribe = subscribeLeaderStalled(() => {
      if (isLeaderStalled()) done(false)
    })
    const timer = setTimeout(() => done(false), maxWaitMs)
    void cleared.then(() => done(true))
  })
}

/** Writes records to IndexedDB, leaving any id already there as it is; throws on failure. */
export type CopyToOutbox = (records: readonly OutboxRecord[]) => Promise<unknown>

// One rescue at a time: a second call waits for the first, so it can't report
// "nothing left" while the first's copy is still in flight, or fail.
let rescueChain: Promise<boolean> = Promise.resolve(true)

/**
 * Copies every edit the leader hasn't confirmed into IndexedDB. Resolves true
 * once none is left unsaved. On false nothing changed: the edits are still
 * awaited (a leader that recovers clears their journal entries as usual), their
 * journal entries stay for the next launch, and a later call tries again.
 */
export function rescueUnpersistedOfflineWrites(copy: CopyToOutbox): Promise<boolean> {
  // Never rejects: a rejection kept in the chain would fail every later rescue.
  rescueChain = rescueChain.then(() => rescueOnce(copy)).catch((error: unknown) => {
    console.error("[outbox] Offline stall rescue failed; a later call tries again", error)
    return false
  })
  return rescueChain
}

async function rescueOnce(copy: CopyToOutbox): Promise<boolean> {
  const entries = [...awaitingPersist]
  if (entries.length === 0) return true
  const records = entries.flatMap((entry) => entry.records)
  // Marked before the copy, not after: once a row lands in IndexedDB the HTTP
  // flusher may send it straight away, and the offline adapter must already
  // be leaving its queue copy alone by then. Also marked copying, so the
  // adapter doesn't take "not in the outbox yet" for "uploaded" and dequeue it.
  const marked = records.map((record) => record.id).filter((id) => !rescuedIds.has(id))
  const copying = records.map((record) => record.id).filter((id) => !copyingIds.has(id))
  const markedSet = new Set(marked)
  // Before the copy too: its refusal can come back as soon as it lands.
  const unconfirmable = entries
    .filter((entry) => entry.unconfirmable)
    .flatMap((entry) => entry.records.map((record) => record.id))
    .filter((id) => !unconfirmableIds.has(id))
  for (const id of unconfirmable) unconfirmableIds.add(id)
  // Copying first: marking notifies, and a listener must see the row as
  // still on its way, not already in the outbox.
  for (const id of copying) copyingIds.add(id)
  try {
    // Inside the try: whatever fails from here undoes the marks above, or a
    // later rescue would find the ids already marked and copying, and leave
    // them stuck "copying" for good.
    markRescuedFromOfflineQueue(
      records
        .filter((record) => markedSet.has(record.id))
        .map((record) => ({ id: record.id, projectId: record.event.projectId })),
    )
    await copy(records)
  } catch (error) {
    forgetRescuedFromOfflineQueue(marked)
    for (const id of unconfirmable) unconfirmableIds.delete(id)
    console.error("[outbox] Couldn't copy unsaved offline edits to IndexedDB; they stay in the restart journal", error)
    return false
  } finally {
    for (const id of copying) copyingIds.delete(id)
    // Counts that left a copying row in the offline queue move it to the outbox.
    if (copying.length > 0) notifyRescuedChanged()
  }
  // Every copy is in IndexedDB now, including any the leader confirmed during
  // the write (their journal entries have already gone).
  for (const entry of entries) {
    if (!awaitingPersist.delete(entry)) continue
    try {
      entry.stopWatching()
      entry.clearJournal()
    } catch (error) {
      // The edit is in IndexedDB; a journal entry left behind only replays
      // (idempotently) on the next launch.
      console.warn("[outbox] Couldn't clear a rescued edit's journal entry", error)
    }
  }
  console.warn(`[outbox] Copied ${records.length} offline edit(s) the stalled store hadn't saved to IndexedDB`)
  return awaitingPersist.size === 0
}

/** Test-only reset. */
export function forgetStallRescueForTests(): void {
  for (const entry of awaitingPersist) entry.stopWatching()
  awaitingPersist.clear()
  rescuedIds.clear()
  rescuedOutcomes.clear()
  copyingIds.clear()
  unconfirmableIds.clear()
  rescuedListeners.clear()
  rescueChain = Promise.resolve(true)
}
