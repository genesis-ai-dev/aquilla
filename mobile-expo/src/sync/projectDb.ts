// One person's copy of one project in the phone's LiveStore (sync/schema.ts): the reads and writes the project store
// (data/store.ts) and its sync transport (data/httpServer.ts) make. Reads are synchronous (LiveStore keeps the
// database in memory and writes it to disk behind), so screens never wait on storage.
//
// Writes are diffs: only the lines, outbox entries and server cells that changed since the last save are committed,
// as one event per save. The key-value storage this replaces rewrote the whole project (and the whole server state)
// on every save, which on a 30k-line Bible was several megabytes per keystroke pause.

import type { Store } from '@livestore/livestore'
import type { KeyValueStorage } from '../data/storage'
import type { Line, OutboxEntry, ProjectData } from '../data/types'
import { events, tables, type PhoneSchema } from './schema'

export type PhoneStore = Store<PhoneSchema>

export class ProjectDb {
  constructor(
    readonly store: PhoneStore,
    /** "<username>:<projectId>" */
    readonly scope: string,
    readonly projectId: string,
  ) {}

  // ---------------------------------------------------------------- the project copy

  hasProject(): boolean {
    return this.store.query(tables.projects.select('scope').where({ scope: this.scope }).first()) !== undefined
  }

  loadProject(): ProjectData | undefined {
    const row = this.store.query(tables.projects.select().where({ scope: this.scope }).first())
    if (!row) return undefined
    const meta = row.meta as Omit<ProjectData, 'lines'>
    const lines: Record<string, Line> = {}
    for (const r of this.store.query(tables.lines.select('lineId', 'data').where({ scope: this.scope }))) lines[r.lineId] = r.data as Line
    return { ...meta, lines }
  }

  /**
   * One save of the project copy as ONE commit (one transaction): the lines first, then the project row that says
   * the copy exists. A database cut off part way (the app killed, a quick shutdown) can then never hold a project
   * row without its lines (found Dec 15: with two commits, a reopen found the project and no lines).
   */
  saveProject(meta: Omit<ProjectData, 'lines'> | undefined, changed: Line[], removed: string[], at: number) {
    const out = []
    if (changed.length > 0) out.push(events.linesSaved({ scope: this.scope, rows: changed.map((l) => ({ lineId: l.id, data: l })) }))
    if (removed.length > 0) out.push(events.linesRemoved({ scope: this.scope, lineIds: removed }))
    if (meta) out.push(events.projectSaved({ scope: this.scope, projectId: this.projectId, meta, savedAt: at }))
    if (out.length > 0) this.store.commit(...out)
  }

  /** Lines only (tests watch this to count what a save writes). */
  saveLines(changed: Line[], removed: string[] = []) {
    this.saveProject(undefined, changed, removed, 0)
  }

  // ---------------------------------------------------------------- the outbox

  loadOutbox(): OutboxEntry[] {
    return this.store
      .query(tables.outbox.select('entry', 'queuedAt').where({ scope: this.scope }))
      .toSorted((a, b) => a.queuedAt - b.queuedAt)
      .map((r) => r.entry as OutboxEntry)
  }

  outboxCount(): number {
    return this.store.query(tables.outbox.select('id').where({ scope: this.scope })).length
  }

  /** `order`: each entry's place in the outbox (kept across saves, so a changed entry keeps its place). */
  saveOutbox(set: { entry: OutboxEntry; order: number }[], removed: string[]) {
    const out = []
    if (set.length > 0) out.push(events.outboxSet({ scope: this.scope, rows: set.map(({ entry, order }) => ({ lineId: entry.lineId, entry, queuedAt: order })) }))
    if (removed.length > 0) out.push(events.outboxRemoved({ scope: this.scope, lineIds: removed }))
    if (out.length > 0) this.store.commit(...out)
  }

  // ---------------------------------------------------------------- what the server has

  loadServerCells<T>(): Record<string, T> {
    const out: Record<string, T> = {}
    for (const r of this.store.query(tables.serverCells.select('lineId', 'data').where({ scope: this.scope }))) out[r.lineId] = r.data as T
    return out
  }

  saveServerCells(changed: { lineId: string; data: unknown }[], removed: string[] = []) {
    const out = []
    if (changed.length > 0) out.push(events.serverCellsSet({ scope: this.scope, rows: changed }))
    if (removed.length > 0) out.push(events.serverCellsRemoved({ scope: this.scope, lineIds: removed }))
    if (out.length > 0) this.store.commit(...out)
  }

  loadCursors(): Record<string, { seq: number; epoch: string | number }> {
    const out: Record<string, { seq: number; epoch: string | number }> = {}
    for (const r of this.store.query(tables.syncCursors.select().where({ scope: this.scope }))) {
      let epoch: string | number
      try {
        epoch = JSON.parse(r.projectEpoch) as string | number
      } catch {
        epoch = r.projectEpoch
      }
      out[r.fileId] = { seq: r.serverSeq, epoch }
    }
    return out
  }

  /**
   * One save of what the server has, as ONE commit: the cells first, then the cursors that say how far they go, so
   * a database cut off part way never holds a cursor past cells it doesn't have (the next read would skip them).
   */
  saveServerState(
    changed: { lineId: string; data: unknown }[],
    removed: string[],
    cursors: { fileId: string; seq: number; epoch: string | number }[],
    records: { key: string; value: string }[],
  ) {
    const out = []
    if (changed.length > 0) out.push(events.serverCellsSet({ scope: this.scope, rows: changed }))
    if (removed.length > 0) out.push(events.serverCellsRemoved({ scope: this.scope, lineIds: removed }))
    for (const r of records) out.push(events.kvSet({ scope: this.scope, key: r.key, value: r.value }))
    for (const c of cursors) out.push(events.syncCursorSet({ scope: this.scope, fileId: c.fileId, serverSeq: c.seq, projectEpoch: JSON.stringify(c.epoch) }))
    if (out.length > 0) this.store.commit(...out)
  }

  saveCursor(fileId: string, cursor: { seq: number; epoch: string | number }) {
    this.store.commit(events.syncCursorSet({ scope: this.scope, fileId, serverSeq: cursor.seq, projectEpoch: JSON.stringify(cursor.epoch) }))
  }

  // ---------------------------------------------------------------- small records

  /** Small records (settings, the agent's chat, which files are on the phone) as key-value storage. */
  readonly records: KeyValueStorage = {
    get: (key) => this.store.query(tables.kv.select('value').where({ scope: this.scope, key }).first()),
    set: (key, value) => {
      if (this.records.get(key) === value) return
      this.store.commit(events.kvSet({ scope: this.scope, key, value }))
    },
    remove: (key) => {
      if (this.records.get(key) === undefined) return
      this.store.commit(events.kvRemoved({ scope: this.scope, key }))
    },
  }

  /** Keep on this phone → off. */
  /**
   * Keep on this phone → off. The rows go at once; the events that held them stay in LiveStore's log until the next
   * app start, which rebuilds the log without them (sync/compact.ts: the copy is then really gone from the phone).
   */
  removeCopy() {
    this.store.commit(events.copyRemoved({ scope: this.scope }), events.kvSet({ scope: PHONE_SCOPE, key: COMPACT_SOON, value: '1' }))
  }
}

/** The phone's one LiveStore, once open (sync/install.ts); none in tests that don't open one, or if it failed. */
/** Rows about the database itself, not a project. */
export const PHONE_SCOPE = '_phone'
/** Set when a copy is removed: the next start rebuilds the log so the removed copy's events are deleted too. */
export const COMPACT_SOON = 'compactSoon'

export class LocalDb {
  constructor(readonly store: PhoneStore) {}
  forProject(username: string, projectId: string): ProjectDb {
    return new ProjectDb(this.store, `${username}:${projectId}`, projectId)
  }
}

let current: LocalDb | undefined
let waiting: Promise<LocalDb | undefined> | undefined

/** Opening the database started (app start): projects opened meanwhile wait for it (whenLocalDb). */
let settled = true

export function setLocalDbOpening(p: Promise<LocalDb | undefined>) {
  settled = false
  waiting = p.then(
    (db) => {
      current = db
      settled = true
      return db
    },
    () => {
      settled = true
      return undefined
    },
  )
}

/** LiveStore is still opening (neither open nor failed yet). */
export function localDbOpening(): boolean {
  return !settled && current === undefined
}

export function setLocalDb(db: LocalDb | undefined) {
  current = db
  waiting = undefined
  settled = true
}

export function localDb(): LocalDb | undefined {
  return current
}

/**
 * The database, waiting up to `limitMs` for one still opening. Undefined when there is none or it didn't open in
 * time: the project then opens on the key-value storage (the fallback for a phone where SQLite can't open).
 */
/** How long opening a project waits for LiveStore before going on without it. */
export const LOCAL_DB_WAIT = { ms: 8000 }

export async function whenLocalDb(limitMs = LOCAL_DB_WAIT.ms): Promise<LocalDb | undefined> {
  if (current || !waiting) return current
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), limitMs)
  })
  try {
    return await Promise.race([waiting, late])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
