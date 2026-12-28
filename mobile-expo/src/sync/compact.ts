// Keeps the phone's LiveStore from growing without end.
//
// Every save is an event, and LiveStore 0.5.1 keeps every event forever in its eventlog (the journal of each one in
// the state database is emptied by our patch, patches/@livestore%2Fcommon): a phone editing for months would carry
// every version of every line it ever saved. LiveStore has no compaction yet, so at app start, once the log passes
// COMPACT_AFTER events or grows too big for its rows (logTooBig), the phone rebuilds it: reads the current rows,
// starts LiveStore again empty, and saves the rows back as a few events.
//
// Never losing a change on the way: the rows are written to the key-value storage (MMKV) first, as a "stash". The
// stash is dropped only once LiveStore says the refilled rows reached its database on disk (nothing pending). A
// stash found at start means a rebuild was cut off: the database is started again empty and refilled from it.

import type { KeyValueStorage } from '../data/storage'
import { COMPACT_SOON, PHONE_SCOPE } from './projectDb'
import { events, tables, type PhoneSchema } from './schema'
import type { Store } from '@livestore/livestore'

type PhoneStore = Store<PhoneSchema>

/** Events in the log before the phone rebuilds it (a typical day of editing is a few hundred). */
export const COMPACT_AFTER = 5_000
export const COMPACT_STASH_KEY = 'aquilla.livestore.compact.v1'
/** Rows per event when refilling: a big Bible's 30k lines go back in a few dozen commits, not 30k. */
const CHUNK = 500

type Stash = { at: number; rows: Rows }
type Rows = {
  projects: { scope: string; projectId: string; meta: unknown; savedAt: number }[]
  lines: { scope: string; lineId: string; data: unknown }[]
  outbox: { scope: string; lineId: string; entry: unknown; queuedAt: number }[]
  serverCells: { scope: string; lineId: string; data: unknown }[]
  cursors: { scope: string; fileId: string; serverSeq: number; projectEpoch: string }[]
  kv: { scope: string; key: string; value: string }[]
}

/**
 * How many events the log holds: the state head's position. Every event is client-only, so they all sit at global 0
 * and the head's client number counts them since the log last started empty (a rebuild starts it again at 0). The
 * materialization journal, counted before Dec 15, is now emptied after every commit (patches/@livestore%2Fcommon).
 */
export function eventCount(store: PhoneStore): number {
  try {
    const r = store.query<{ g: number; c: number }[]>({ query: 'SELECT seqNumGlobal AS g, seqNumClient AS c FROM __livestore_state_head', bindValues: {} })
    return Number(r[0]?.g ?? 0) + Number(r[0]?.c ?? 0)
  } catch {
    return 0
  }
}

/** The log's size against the rows it describes, in bytes (sync/expoOpen.ts reads both files' page counts). */
export type LogSize = { logBytes: number; stateBytes: number }

/**
 * A log is rebuilt once it is both over COMPACT_MIN_BYTES and COMPACT_LOG_RATIO times the rows it describes: big
 * projects save big events (a project's chapters alone are ~3 MB on a full Bible), so a few hundred events were
 * already 100 MB, far under the event count.
 */
export const COMPACT_MIN_BYTES = 24 * 1024 * 1024
export const COMPACT_LOG_RATIO = 2

/** The rows' size: the state database the store keeps in memory (journal emptied at start, so rows and indexes). */
export function stateBytes(store: PhoneStore): number | undefined {
  try {
    const r = store.query<{ b: number }[]>({ query: 'SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()', bindValues: {} })
    return Number(r[0]?.b ?? 0)
  } catch {
    return undefined
  }
}

export function logTooBig(size: LogSize | undefined): boolean {
  if (!size) return false
  return size.logBytes > COMPACT_MIN_BYTES && size.logBytes > COMPACT_LOG_RATIO * size.stateBytes
}

function readRows(store: PhoneStore): Rows {
  return {
    projects: store.query(tables.projects.select()).map((r) => ({ scope: r.scope, projectId: r.projectId, meta: r.meta, savedAt: r.savedAt })),
    lines: store.query(tables.lines.select()).map((r) => ({ scope: r.scope, lineId: r.lineId, data: r.data })),
    outbox: store.query(tables.outbox.select()).map((r) => ({ scope: r.scope, lineId: r.lineId, entry: r.entry, queuedAt: r.queuedAt })),
    serverCells: store.query(tables.serverCells.select()).map((r) => ({ scope: r.scope, lineId: r.lineId, data: r.data })),
    cursors: store.query(tables.syncCursors.select()).map((r) => ({ scope: r.scope, fileId: r.fileId, serverSeq: r.serverSeq, projectEpoch: r.projectEpoch })),
    kv: store
      .query(tables.kv.select())
      .filter((r) => r.scope !== PHONE_SCOPE)
      .map((r) => ({ scope: r.scope, key: r.key, value: r.value })),
  }
}

/** A copy was removed since the last start (ProjectDb.removeCopy): its events are still in the log. */
function removedSince(store: PhoneStore): boolean {
  return store.query(tables.kv.select('id').where({ scope: PHONE_SCOPE, key: COMPACT_SOON })).length > 0
}

const rowCount = (r: Rows) => r.projects.length + r.lines.length + r.outbox.length + r.serverCells.length + r.cursors.length + r.kv.length

function byScope<T extends { scope: string }>(rows: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const r of rows) m.set(r.scope, [...(m.get(r.scope) ?? []), r])
  return m
}

function chunks<T>(rows: T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < rows.length; i += CHUNK) out.push(rows.slice(i, i + CHUNK))
  return out
}

/** Saves the rows back, lines before the project row that says the copy exists (as ProjectDb.saveProject does). */
function refill(store: PhoneStore, rows: Rows) {
  for (const [scope, list] of byScope(rows.lines)) for (const c of chunks(list)) store.commit(events.linesSaved({ scope, rows: c.map((r) => ({ lineId: r.lineId, data: r.data })) }))
  for (const [scope, list] of byScope(rows.serverCells)) for (const c of chunks(list)) store.commit(events.serverCellsSet({ scope, rows: c.map((r) => ({ lineId: r.lineId, data: r.data })) }))
  for (const [scope, list] of byScope(rows.outbox)) for (const c of chunks(list)) store.commit(events.outboxSet({ scope, rows: c.map((r) => ({ lineId: r.lineId, entry: r.entry, queuedAt: r.queuedAt })) }))
  const small = [
    ...rows.kv.map((r) => events.kvSet(r)),
    ...rows.cursors.map((r) => events.syncCursorSet(r)),
    ...rows.projects.map((r) => events.projectSaved(r)),
  ]
  for (const c of chunks(small)) store.commit(...c)
}

function readStash(storage: KeyValueStorage): Stash | undefined {
  try {
    const raw = storage.get(COMPACT_STASH_KEY)
    return raw ? (JSON.parse(raw) as Stash) : undefined
  } catch {
    return undefined
  }
}

export type CompactResult = { store: PhoneStore; did: 'nothing' | 'compacted' | 'recovered'; before?: number; after?: number }

/** Waits until every commit reached the database on disk (LiveStore's leader), up to a limit. */
async function settled(store: PhoneStore, limitMs = 15_000): Promise<boolean> {
  const end = Date.now() + limitMs
  for (;;) {
    if (store.syncStatus().pendingCount === 0) return true
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, 50))
  }
}

async function rebuild(open: (reset: boolean) => Promise<PhoneStore>, storage: KeyValueStorage, store: PhoneStore, rows: Rows) {
  await store.shutdownPromise()
  const fresh = await open(true)
  refill(fresh, rows)
  // Kept until the rows are on disk; a kill before that finds the stash at the next start
  if (await settled(fresh)) storage.remove(COMPACT_STASH_KEY)
  return fresh
}

/**
 * Opens LiveStore through `open` (reset = start it again empty), rebuilding the log when it is long or finishing a
 * rebuild a kill interrupted. Returns the store to use.
 */
export async function openCompacted(
  open: (reset: boolean) => Promise<PhoneStore>,
  storage: KeyValueStorage,
  now: () => number = () => Date.now(),
  limit = COMPACT_AFTER,
  countEvents: (store: PhoneStore) => number = eventCount,
  logSize: (store: PhoneStore) => LogSize | undefined = () => undefined,
): Promise<CompactResult> {
  const stash = readStash(storage)
  const store = await open(false)
  if (stash) return { store: await rebuild(open, storage, store, stash.rows), did: 'recovered' }
  const before = countEvents(store)
  if (before < limit && !removedSince(store) && !logTooBig(logSize(store))) return { store, did: 'nothing', before }
  const rows = readRows(store)
  storage.set(COMPACT_STASH_KEY, JSON.stringify({ at: now(), rows } satisfies Stash))
  const fresh = await rebuild(open, storage, store, rows)
  return { store: fresh, did: 'compacted', before, after: countEvents(fresh) }
}
