import { v7 as uuidv7 } from "uuid"
import type { OutboxRecord } from "./outbox"

const PREFIX = "aquilla:outbox-recovery:v1:"
const CONFLICT_PREFIX = "aquilla:outbox-recovery:conflict:v1:"
const BATCH_PREFIX = "aquilla:outbox-recovery:batch:v1:"

// Largest batch journal entry, in UTF-16 code units (~2 bytes each). The
// origin's ~5MB Web Storage quota is shared with the prefs store.
const BATCH_JOURNAL_MAX_CHARS = 256 * 1024
// Above this many events, don't even look at the batch's size.
const BATCH_JOURNAL_MAX_EVENTS = 500

/**
 * Journal keys whose write is still running in this page. Recovery leaves
 * them alone: the outbox database can first open (and recover) while an
 * enqueue is between journaling and writing, and replaying its entry then
 * would queue the same events a second time — in IndexedDB as well as the
 * offline queue the enqueue is about to commit them to.
 */
const inFlight = new Set<string>()

const LOCK_PREFIX = "aquilla:outbox-journal:"
/** Releases the cross-page lock on each of this page's journal entries. */
const lockReleases = new Map<string, () => void>()

function webLocks(): LockManager | null {
  return typeof navigator !== "undefined" && navigator.locks ? navigator.locks : null
}

/**
 * Hold a Web Lock named for `key` until the entry is cleared, so another
 * page's recovery can tell the entry is still being written (localStorage is
 * shared across tabs and windows; `inFlight` only covers this page). A page
 * that dies releases its locks, so a crashed page's entries become
 * recoverable as soon as it is gone.
 */
function lockJournalKey(key: string): void {
  const locks = webLocks()
  if (!locks) return
  void locks.request(LOCK_PREFIX + key, () => new Promise<void>((resolve) => {
    // Cleared before the lock was even granted: let it go at once.
    if (!inFlight.has(key)) resolve()
    else lockReleases.set(key, resolve)
  })).catch(() => { /* recovery falls back to inFlight alone */ })
}

/**
 * Claim the writer's lock before reading. A snapshot of the lock list can
 * become stale, and failure to query it never means that a writer is gone.
 * Resolve the caller on acquisition, retaining the lock through persistence.
 */
async function claimJournalKey(key: string): Promise<boolean> {
  if (inFlight.has(key)) return false
  const locks = webLocks()
  if (!locks) {
    inFlight.add(key)
    return true
  }
  return new Promise<boolean>(claimed => {
    void locks.request(LOCK_PREFIX + key, { ifAvailable: true }, lock => {
      if (!lock || inFlight.has(key)) {
        claimed(false)
        return
      }
      return new Promise<void>(release => {
        inFlight.add(key)
        lockReleases.set(key, release)
        claimed(true)
      })
    }).catch(() => claimed(false))
  })
}

/**
 * Bridge the document-teardown gap before an async IndexedDB transaction.
 * The record is the SAME account-scoped event envelope, not a second draft.
 * Per-event keys avoid cross-tab read/modify/write races. Server event IDs
 * make replay idempotent if a crash happens after IDB commits but before the
 * journal entry is removed. Single events journal only target commits;
 * `journalBatch` covers bulk writes small enough to fit.
 */
export function journalTargetCommit(record: OutboxRecord): ((hold?: boolean) => void) | undefined {
  if (record.event.kind !== "target.cell.commit") return
  const key = PREFIX + record.id
  try {
    // Never reuse a key owned by a pending, damaged or conflicting edit.
    if (inFlight.has(key) || localStorage.getItem(key) !== null || localStorage.getItem(CONFLICT_PREFIX + key) !== null) {
      const own = journalBatch([record])
      return own ? hold => clearJournalBatch(own, hold) : undefined
    }
    const raw = JSON.stringify(record)
    inFlight.add(key)
    try {
      lockJournalKey(key)
      localStorage.setItem(key, raw)
    } catch (error) {
      releaseKey(key)
      throw error
    }
    return hold => hold ? holdConflict(key) : clearJournal([{ key, raw, held: false, rows: [record] }])
  } catch {
    // IndexedDB remains the normal writer when Web Storage is unavailable.
    console.warn("[outbox] Reload recovery storage unavailable; keep the page open until saved")
  }
}

/**
 * Rough JSON size of `value`, in characters, or Infinity once it passes
 * `budget` — so an oversized batch is rejected without serializing it.
 */
function estimateChars(value: unknown, budget: number): number {
  let total = 0
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const next = stack.pop()
    if (typeof next === "string") total += next.length + 2
    else if (next !== null && typeof next === "object") {
      for (const [key, child] of Object.entries(next)) {
        total += key.length + 4
        stack.push(child)
      }
    } else total += 8
    if (total > budget) return Infinity
  }
  return total
}

/**
 * Journal a whole bulk enqueue as ONE entry, so recovery restores all of it or
 * none: a commit is never replayed without the create it chains on, or a
 * validate without its edit. Returns the entry's key, or null when the batch
 * wasn't journaled — too big for the shared quota, or storage unavailable.
 * Each call gets its own key, so two in-flight batches never share one.
 */
export function journalBatch(records: readonly OutboxRecord[]): string | null {
  if (records.length === 0 || records.length > BATCH_JOURNAL_MAX_EVENTS) return null
  if (estimateChars(records, BATCH_JOURNAL_MAX_CHARS) > BATCH_JOURNAL_MAX_CHARS) return null
  const json = JSON.stringify(records)
  if (json.length > BATCH_JOURNAL_MAX_CHARS) return null
  const key = BATCH_PREFIX + uuidv7()
  inFlight.add(key)
  lockJournalKey(key)
  try {
    localStorage.setItem(key, json)
    return key
  } catch {
    clearJournalKey(key)
    console.warn("[outbox] Reload recovery storage unavailable; keep the page open until saved")
    return null
  }
}

/**
 * Splits `records`, in order, into consecutive runs `journalBatch` will take
 * whole. A single record too big for any run stands alone (and goes
 * unjournaled as a batch). Splitting gives up the batch's all-or-nothing:
 * only use it where the writes would otherwise go out one by one.
 */
export function splitForJournal(records: readonly OutboxRecord[]): OutboxRecord[][] {
  const runs: OutboxRecord[][] = []
  let run: OutboxRecord[] = []
  // JSON array brackets, plus a comma per record.
  let chars = 2
  for (const record of records) {
    const size = estimateChars(record, BATCH_JOURNAL_MAX_CHARS) + 1
    if (run.length > 0 && (run.length >= BATCH_JOURNAL_MAX_EVENTS || chars + size > BATCH_JOURNAL_MAX_CHARS)) {
      runs.push(run)
      run = []
      chars = 2
    }
    run.push(record)
    chars += size
  }
  if (run.length > 0) runs.push(run)
  return runs
}

export class OutboxConflictError extends Error {
  readonly eventId: string
  constructor(eventId: string) {
    super("Conflicting outbox event ID. The existing edit was left unchanged.")
    this.eventId = eventId
  }
}

export function holdConflict(key: string): void {
  try { localStorage.setItem(CONFLICT_PREFIX + key, "1") }
  catch { console.warn("[outbox] Cannot mark conflict, retaining the original journal") }
  finally { releaseKey(key) }
}

export function clearJournalBatch(key: string, hold = false): void {
  if (hold) holdConflict(key)
  else clearJournalKey(key)
}

function releaseKey(key: string): void {
  inFlight.delete(key)
  lockReleases.get(key)?.()
  lockReleases.delete(key)
}

function clearJournalKey(key: string): void {
  try { localStorage.removeItem(key) } catch { /* unavailable storage */ }
  releaseKey(key)
}

function isReplayable(record: OutboxRecord | null | undefined): record is OutboxRecord {
  return typeof record?.event?.kind === "string"
    && typeof record.id === "string" && record.id.length > 0 && record.id === record.event.id
    && Number.isFinite(record.enqueuedAt) && Number.isFinite(record.event.clientTs)
    && !!record.event.payload && typeof record.event.payload === "object" && !Array.isArray(record.event.payload)
    && (record.event.kind !== "target.cell.commit" ||
      ("value" in record.event.payload && typeof record.event.payload.value === "string"))
    && (typeof record.ownerKey === "string" || record.ownerKey === null)
    && record.status === "pending"
}

/** What a previous page left in the journal. */
export interface JournalContents {
  /** Records to replay, each batch whole and in order. */
  records: OutboxRecord[]
  /** Only entries eligible for replay, with the bytes we actually read. */
  keys: { key: string; raw: string; held: boolean; rows: OutboxRecord[] }[]
}

/** Leave unreadable entries, incomplete batches and live writes on disk. */
export async function readJournal(): Promise<JournalContents> {
  const empty: JournalContents = { keys: [], records: [] }
  let candidates: string[]
  try {
    candidates = Object.keys(localStorage).filter(key => key.startsWith(BATCH_PREFIX) || key.startsWith(PREFIX))
    if (!candidates.length) return empty
    const locks = webLocks()
    if (!locks) return collectJournal(candidates)
    // Otherwise two opening windows could each claim half of a conflicting
    // pair. Serialize collection, then keep the individual locks until commit.
    return await locks.request("aquilla:outbox-recovery", { ifAvailable: true }, lock =>
      lock ? collectJournal(candidates) : empty)
  } catch { return empty }
}

async function collectJournal(candidates: readonly string[]): Promise<JournalContents> {
  const keys: JournalContents["keys"] = []
  for (const key of candidates) {
    const batch = key.startsWith(BATCH_PREFIX)
    let claimed = false
    let keep = false
    try {
      claimed = await claimJournalKey(key)
      if (!claimed) continue
      const held = localStorage.getItem(CONFLICT_PREFIX + key) !== null
      const raw = localStorage.getItem(key)
      if (!raw) continue
      const value = JSON.parse(raw)
      if (batch) {
        // A partial batch could replay a commit without its parent.
        if (!Array.isArray(value) || !value.length || !value.every(isReplayable)) continue
        keys.push({ key, raw, held, rows: value })
      } else {
        if (!isReplayable(value) || value.event.kind !== "target.cell.commit" || key !== PREFIX + value.id) continue
        keys.push({ key, raw, held, rows: [value] })
      }
      keep = true
    } catch { /* Leave this entry intact and recover the others. */ }
    finally {
      if (claimed && !keep) releaseKey(key)
    }
  }
  return { records: keys.flatMap(entry => entry.rows), keys }
}

// Only duplicate IDs pay for comparing their JSON payloads. Object key
// order is irrelevant, array order and missing owners are significant.
export const canonicalEvent = (event: unknown) => JSON.stringify(event, (_, value) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
    : value)

function matches(a: OutboxRecord, b: OutboxRecord) {
  return a.ownerKey === b.ownerKey && canonicalEvent(a.event) === canonicalEvent(b.event)
}

/**
 * An ID match is a retry only for the same account and event. Compare the
 * event, never the attempts or quarantine state that can change after enqueue.
 * Keep a whole conflicting batch pending, even after the original ID drains.
 */
export async function recoverableJournal(db: IDBDatabase, store: string) {
  const journal = { ...await readJournal(), present: new Set<string>() }
  if (!journal.records.length) return journal
  try {
    const seen = new Map<string, OutboxRecord>()
    const conflicts = new Set<string>()
    const compare = (row: OutboxRecord) => {
      const prior = seen.get(row.id)
      if (!prior) seen.set(row.id, row)
      else if (!matches(prior, row)) conflicts.add(row.id)
    }
    journal.records.forEach(compare)
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readonly")
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(new Error("Cannot check journal identities"))
      const outbox = tx.objectStore(store)
      for (const id of seen.keys()) {
        const request = outbox.get(id)
        request.onsuccess = () => {
          if (request.result === undefined) return
          journal.present.add(id)
          try { compare(request.result) } catch { conflicts.add(id) }
        }
      }
    })
    // A partial hold write (quota or crash) must not free the other half
    // of a conflict next launch. Propagate to batches and dependent edits.
    for (const entry of journal.keys) {
      if (entry.held) for (const row of entry.rows) conflicts.add(row.id)
    }
    if (!conflicts.size) return journal
    const dependents = new Map<string, Set<string>>()
    function link(parent: string, child: string) {
      if (!dependents.has(parent)) dependents.set(parent, new Set())
      dependents.get(parent)!.add(child)
    }
    for (const { rows } of journal.keys) {
      const first = rows[0].id
      for (const row of rows) {
        link(first, row.id)
        link(row.id, first)
        if (typeof row.event.parentId === "string") link(row.event.parentId, row.id)
      }
    }
    // Set iteration includes newly discovered IDs and ends even on cycles.
    for (const id of conflicts) {
      for (const child of dependents.get(id) ?? []) conflicts.add(child)
    }
    const keys = journal.keys.filter(entry => {
      if (!entry.rows.some(row => conflicts.has(row.id))) return true
      // Only store a hold bit. The original bytes stay where the writer left them.
      if (!entry.held) localStorage.setItem(CONFLICT_PREFIX + entry.key, "1")
      releaseJournal([entry])
      return false
    })
    return { keys, records: keys.flatMap(entry => entry.rows), present: journal.present }
  } catch (error) {
    releaseJournal(journal.keys)
    throw error
  }
}

/** Clears the entries `readJournal` returned, once their records have landed. */
export function clearJournal(keys: JournalContents["keys"]): void {
  for (const { key, raw } of keys) {
    try {
      if (localStorage.getItem(key) === raw) localStorage.removeItem(key)
    } catch { /* Leave unreadable entries for the next launch. */ }
  }
  releaseJournal(keys)
}

/** Forgets this page's in-flight keys, as a reload would (tests only). */
export function forgetInFlightJournalForTests(): void {
  inFlight.clear()
  for (const release of lockReleases.values()) release()
  lockReleases.clear()
}

/** Gives up on recovering `keys` in this page, leaving them for the next one. */
export function releaseJournal(keys: JournalContents["keys"]): void {
  for (const { key } of keys) releaseKey(key)
}

/**
 * Adds `records` to the outbox store in one transaction, leaving any id that
 * is already there untouched — never overwrite an existing event's
 * attempts/quarantine state. Returns the ids it added.
 */
export function addOutboxRecords(
  db: IDBDatabase,
  store: string,
  records: readonly OutboxRecord[],
  recovering?: JournalContents["keys"],
): Promise<string[]> {
  if (records.length === 0) return Promise.resolve([])
  return new Promise<string[]>((resolve, reject) => {
    const added: string[] = []
    const tx = db.transaction(store, "readwrite")
    tx.oncomplete = () => resolve(added)
    let conflict: OutboxConflictError | undefined
    tx.onabort = () => reject(conflict ?? tx.error ?? new Error("outbox write aborted"))
    tx.onerror = () => reject(conflict ?? tx.error ?? new Error("outbox write failed"))
    const objectStore = tx.objectStore(store)
    for (const record of records) {
      const request = objectStore.add(record)
      request.onsuccess = () => { added.push(record.id) }
      request.onerror = (event) => {
        if (request.error?.name === "ConstraintError") {
          event.preventDefault()
          event.stopPropagation()
          // Another window can win the insert after the earlier read.
          // Compare inside the same write transaction before clearing anything.
          const check = objectStore.get(record.id)
          check.onsuccess = () => {
            try {
              if (check.result && matches(record, check.result)) return
            } catch { /* an unreadable duplicate is not proof of a retry */ }
            conflict = new OutboxConflictError(record.id)
            tx.abort()
            for (const entry of recovering ?? []) {
              if (entry.rows.some(row => row.id === record.id)) {
                try { localStorage.setItem(CONFLICT_PREFIX + entry.key, "1") } catch { /* keep original bytes */ }
              }
            }
          }
        }
      }
    }
  })
}

/** This probe must never claim, parse or clear another window's journal. */
export function hasRecoveryJournal(): boolean {
  if (inFlight.size || lockReleases.size) return true
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index)
    if (key === null || key.startsWith("aquilla:outbox-recovery:")) return true
  }
  return false
}
