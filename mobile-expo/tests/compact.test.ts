// The phone's LiveStore never grows without end (Dec 14): nothing is ever pending (all events are client-only),
// but every event stays in the log, so at start a long log is rebuilt from the current rows, without losing any.

import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeAdapter } from '@livestore/adapter-node'
import { createStorePromise } from '@livestore/livestore'
import { MemoryStorage } from '../src/data/storage'
import { COMPACT_MIN_BYTES, COMPACT_STASH_KEY, eventCount, logTooBig, openCompacted } from '../src/sync/compact'
import { LocalDb } from '../src/sync/projectDb'
import { schema } from '../src/sync/schema'

function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'aquilla-compact-'))
  const open = async (reset: boolean) => {
    // adapter-node has no resetPersistence: starting again empty = an empty folder (the Expo adapter resets itself)
    if (reset) rmSync(join(dir, 'db'), { recursive: true, force: true })
    return createStorePromise({ schema, storeId: 'compact-test', adapter: makeAdapter({ storage: { type: 'fs', baseDirectory: join(dir, 'db') } }) })
  }
  return { dir, open }
}

async function fill(store: Awaited<ReturnType<ReturnType<typeof folder>['open']>>, edits: number) {
  const db = new LocalDb(store).forProject('alice', 'p1')
  db.saveProject({ id: 'p1' } as never, Array.from({ length: 50 }, (_, i) => ({ id: `l${i}`, target: 'start' }) as never), [], 1)
  for (let i = 0; i < edits; i++) db.saveLines([{ id: `l${i % 50}`, target: `edit ${i}` } as never])
  db.saveOutbox([{ entry: { lineId: 'l7', target: 'waiting' } as never, order: 0 }], [])
  db.records.set('settings', '{"x":1}')
  db.saveCursor('f1', { seq: 42, epoch: 'e1' })
}

function snapshot(store: Awaited<ReturnType<ReturnType<typeof folder>['open']>>) {
  const db = new LocalDb(store).forProject('alice', 'p1')
  const p = db.loadProject()!
  return { lines: Object.values(p.lines).map((l) => `${l.id}=${l.target}`).sort(), outbox: db.loadOutbox(), settings: db.records.get('settings'), cursors: db.loadCursors() }
}

/** Until LiveStore's leader wrote every commit (a shutdown before that loses the rest). */
async function settle(store?: { syncStatus(): { pendingCount: number } }) {
  for (let i = 0; i < 400; i++) {
    if (store && store.syncStatus().pendingCount === 0) return
    await new Promise((r) => setTimeout(r, 25))
  }
}

describe('LiveStore compaction', () => {
  test('nothing is pending; a short log is left alone', async () => {
    const f = folder()
    try {
      const mmkv = new MemoryStorage()
      const first = await openCompacted(f.open, mmkv, undefined, 1000)
      await fill(first.store, 100)
      await settle(first.store)
      expect(first.store.syncStatus().pendingCount).toBe(0)
      expect(eventCount(first.store)).toBeGreaterThan(100)
      await first.store.shutdownPromise()
      const again = await openCompacted(f.open, mmkv, undefined, 1000)
      expect(again.did).toBe('nothing')
      await again.store.shutdownPromise()
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  test('a long log is rebuilt to a few events with every row the same, and stays that way after a restart', async () => {
    const f = folder()
    try {
      const mmkv = new MemoryStorage()
      const first = await openCompacted(f.open, mmkv, undefined, 1000)
      await fill(first.store, 1500)
      await settle(first.store)
      const before = snapshot(first.store)
      await first.store.shutdownPromise()
      const second = await openCompacted(f.open, mmkv, undefined, 1000)
      expect(second.did).toBe('compacted')
      expect(second.before).toBeGreaterThan(1500)
      expect(second.after).toBeLessThan(10)
      expect(snapshot(second.store)).toEqual(before)
      expect(mmkv.get(COMPACT_STASH_KEY)).toBeUndefined()
      await second.store.shutdownPromise()
      const third = await openCompacted(f.open, mmkv, undefined, 1000)
      expect(third.did).toBe('nothing')
      expect(snapshot(third.store)).toEqual(before)
      await third.store.shutdownPromise()
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  test('a rebuild cut off after the reset finishes from the stash at the next start', async () => {
    const f = folder()
    try {
      const mmkv = new MemoryStorage()
      const first = await openCompacted(f.open, mmkv, undefined, 1000)
      await fill(first.store, 1500)
      await settle(first.store)
      const before = snapshot(first.store)
      await first.store.shutdownPromise()
      // The app is killed right after the reset: the stash was written, the database is empty
      let resets = 0
      const dying = async (reset: boolean) => {
        const s = await f.open(reset)
        if (reset && ++resets === 1) {
          await s.shutdownPromise()
          throw new Error('killed')
        }
        return s
      }
      await expect(openCompacted(dying, mmkv, undefined, 1000)).rejects.toThrow('killed')
      expect(mmkv.get(COMPACT_STASH_KEY)).toBeDefined()
      const next = await openCompacted(f.open, mmkv, undefined, 1000)
      expect(next.did).toBe('recovered')
      expect(snapshot(next.store)).toEqual(before)
      expect(mmkv.get(COMPACT_STASH_KEY)).toBeUndefined()
      await next.store.shutdownPromise()
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  test('Keep on this phone → off deletes the copy from the database files at the next start, not just the rows', async () => {
    const f = folder()
    const onDisk = (word: string) => {
      const { readdirSync, readFileSync, statSync } = require('node:fs') as typeof import('node:fs')
      const walk = (d: string): string[] => readdirSync(d).flatMap((x) => (statSync(join(d, x)).isDirectory() ? walk(join(d, x)) : [join(d, x)]))
      return walk(join(f.dir, 'db')).some((p) => readFileSync(p).includes(word))
    }
    try {
      const mmkv = new MemoryStorage()
      const first = await openCompacted(f.open, mmkv, undefined, 1000)
      const db = new LocalDb(first.store)
      db.forProject('alice', 'keep').saveLines([{ id: 'k1', target: 'kept-words-stay' } as never])
      db.forProject('alice', 'gone').saveLines([{ id: 'g1', target: 'secret-removed-words' } as never])
      db.forProject('alice', 'gone').removeCopy()
      await settle(first.store)
      expect(onDisk('secret-removed-words')).toBe(true) // still in the log until the next start
      await first.store.shutdownPromise()
      const next = await openCompacted(f.open, mmkv, undefined, 1000)
      expect(next.did).toBe('compacted')
      await settle(next.store)
      await next.store.shutdownPromise()
      expect(onDisk('secret-removed-words')).toBe(false)
      expect(onDisk('kept-words-stay')).toBe(true)
      const third = await openCompacted(f.open, mmkv, undefined, 1000)
      expect(third.did).toBe('nothing')
      await third.store.shutdownPromise()
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })
})

// Dec 15: the phone ran out of memory opening a big project's LiveStore. LiveStore 0.5.1 with no sync backend kept
// every event "pending" (read whole from the log at each start and held for the app's life) and never emptied its
// materialization journal (a changeset per event, several times the data). patches/@livestore%2Fcommon fixes both.
describe('LiveStore stays small without a sync backend', () => {
  const journalRows = (store: { query: <T>(q: { query: string; bindValues: object }) => T }) =>
    store.query<{ n: number }[]>({ query: 'SELECT count(*) AS n FROM __livestore_materialization_journal', bindValues: {} })[0]?.n

  test('the journal is emptied as commits land, and a restart holds no pending events', async () => {
    const f = folder()
    try {
      const mmkv = new MemoryStorage()
      const first = await openCompacted(f.open, mmkv, undefined, 1_000_000)
      await fill(first.store, 300)
      await settle(first.store)
      await new Promise((r) => setTimeout(r, 200))
      expect(eventCount(first.store)).toBeGreaterThan(300)
      expect(journalRows(first.store)).toBeLessThanOrEqual(1)
      const before = snapshot(first.store)
      await first.store.shutdownPromise()
      // The leader's own state file: its journal is empty too
      const { Database } = require('bun:sqlite') as typeof import('bun:sqlite')
      const { readdirSync } = require('node:fs') as typeof import('node:fs')
      const storeDir = join(f.dir, 'db', 'compact-test')
      const stateFile = readdirSync(storeDir).find((n) => n.startsWith('state') && n.endsWith('.db'))!
      const leaderDb = new Database(join(storeDir, stateFile), { readonly: true })
      expect(leaderDb.query('SELECT count(*) AS n FROM __livestore_materialization_journal').get()).toEqual({ n: 0 })
      leaderDb.close()
      const again = await openCompacted(f.open, mmkv, undefined, 1_000_000)
      expect(again.did).toBe('nothing')
      const { Effect } = await import('@livestore/utils/effect')
      const ctx = (globalThis as { __leaderThreadCtx?: { syncProcessor: { syncState: { get: unknown } } } }).__leaderThreadCtx
      const state = Effect.runSync(ctx!.syncProcessor.syncState.get as never) as { pending: unknown[] }
      expect(state.pending.length).toBe(0)
      expect(snapshot(again.store)).toEqual(before)
      // Edits after the restart still land and survive another one
      new LocalDb(again.store).forProject('alice', 'p1').saveLines([{ id: 'l3', target: 'after restart' } as never])
      await settle(again.store)
      await again.store.shutdownPromise()
      const third = await openCompacted(f.open, mmkv, undefined, 1_000_000)
      expect(snapshot(third.store).lines).toContain('l3=after restart')
      await third.store.shutdownPromise()
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  test('a log much bigger than its rows is rebuilt even with few events', async () => {
    expect(logTooBig(undefined)).toBe(false)
    expect(logTooBig({ logBytes: COMPACT_MIN_BYTES - 1, stateBytes: 1 })).toBe(false)
    expect(logTooBig({ logBytes: 100 * 1048576, stateBytes: 60 * 1048576 })).toBe(false)
    expect(logTooBig({ logBytes: 100 * 1048576, stateBytes: 35 * 1048576 })).toBe(true)
    const f = folder()
    try {
      const mmkv = new MemoryStorage()
      const first = await openCompacted(f.open, mmkv, undefined, 1_000_000)
      await fill(first.store, 20)
      await settle(first.store)
      const before = snapshot(first.store)
      await first.store.shutdownPromise()
      const big = () => ({ logBytes: 105 * 1048576, stateBytes: 35 * 1048576 })
      const second = await openCompacted(f.open, mmkv, undefined, 1_000_000, undefined, big)
      expect(second.did).toBe('compacted')
      expect(snapshot(second.store)).toEqual(before)
      await second.store.shutdownPromise()
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })
})
