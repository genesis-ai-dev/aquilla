// The project copy in the phone's LiveStore (sync/schema.ts, sync/projectDb.ts, data/persistence.ts): the same
// promises the key-value storage made (persistence.test.ts), plus: only what changed is written, a copy kept under
// the key-value storage moves in once, and the copy survives the database closing and opening again.

import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { OUTBOX_KEY, PROJECT_KEY, ProjectStore, SETTINGS_KEY } from '../src/data/store'
import { MemoryStorage, type KeyValueStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'
import { HttpServer, HttpSyncTransport } from '../src/data/httpServer'
import { tables } from '../src/sync/schema'
import type { ProjectDb } from '../src/sync/projectDb'
import { folderDb, memoryDb } from './helpers/memoryDb'
import type { ServerCell } from '../src/data/cells'

function launch(db: ProjectDb, storage: KeyValueStorage = new MemoryStorage(), online = true) {
  const data = makeSampleProject(1_000_000)
  const transport = new SampleTransport(data, { latencyMs: 1 })
  if (!online) transport.setOnline(false)
  const store = new ProjectStore(data, SAMPLE_ME, transport, storage, undefined, db)
  return { store, transport }
}

describe('LiveStore: the project copy', () => {
  test('the first launch keeps the downloaded project in LiveStore, not in key-value storage', async () => {
    const db = (await memoryDb()).forProject('me', 'p1')
    const storage = new MemoryStorage()
    const { store } = launch(db, storage)
    expect(db.hasProject()).toBe(true)
    expect(storage.get(PROJECT_KEY)).toBeUndefined()
    expect(Object.keys(db.loadProject()!.lines).length).toBe(Object.keys(store.project.lines).length)
  })

  test('an unsent edit and the settings are still there after the app is closed and reopened', async () => {
    const db = (await memoryDb()).forProject('me', 'p1')
    const first = launch(db, undefined, false)
    expect(first.store.editTarget('ps1.6', 'Ka toru ve nalo.').ok).toBe(true)
    first.store.updateSettings({ textScale: 1.3 })
    // Closed straight away: the project copy's delayed save never ran, only the outbox's immediate one did
    const second = launch(db, undefined, false)
    expect(second.store.waitingCount).toBe(1)
    expect(second.store.line('ps1.6')?.target).toBe('Ka toru ve nalo.')
    expect(second.store.settings.textScale).toBe(1.3)
  })

  test('a save writes only the lines that changed, in one event', async () => {
    const local = await memoryDb()
    const db = local.forProject('me', 'p1')
    const { store } = launch(db, undefined, false)
    const writes: number[] = []
    const save = db.saveProject.bind(db)
    db.saveProject = (meta, changed, removed, at) => {
      writes.push(changed.length + removed.length)
      save(meta, changed, removed, at)
    }
    store.editTarget('ps1.6', 'one')
    store.editTarget('ps1.5', 'two')
    store.flush()
    expect(writes).toEqual([2])
    store.flush()
    expect(writes).toEqual([2, 0])
    expect(local.store.query(tables.lines.select().where({ scope: db.scope, lineId: 'ps1.5' }).first())?.data).toMatchObject({ target: 'two' })
  })

  test('the outbox keeps its order, and a sent change leaves it', async () => {
    const db = (await memoryDb()).forProject('me', 'p1')
    const { store, transport } = launch(db, undefined, false)
    store.editTarget('ps1.5', 'second line first')
    store.editTarget('ps1.6', 'then this one')
    store.editTarget('ps1.5', 'and the first again')
    expect(db.loadOutbox().map((e) => e.lineId)).toEqual(['ps1.5', 'ps1.6'])
    transport.setOnline(true)
    await store.syncNow()
    expect(db.outboxCount()).toBe(0)
    expect(store.waitingCount).toBe(0)
  })

  test('a copy kept under key-value storage (an earlier build) moves in once, waiting edit and all', async () => {
    const storage = new MemoryStorage()
    {
      const data = makeSampleProject(1_000_000)
      const transport = new SampleTransport(data, { latencyMs: 1 })
      transport.setOnline(false)
      const old = new ProjectStore(data, SAMPLE_ME, transport, storage)
      old.editTarget('ps1.6', 'typed on the old build')
      old.updateSettings({ textScale: 1.2 })
      old.flush()
    }
    expect(storage.get(OUTBOX_KEY)).toBeDefined()
    const db = (await memoryDb()).forProject('me', 'p1')
    const { store } = launch(db, storage, false)
    expect(store.line('ps1.6')?.target).toBe('typed on the old build')
    expect(store.waitingCount).toBe(1)
    expect(store.settings.textScale).toBe(1.2)
    for (const k of [PROJECT_KEY, OUTBOX_KEY, SETTINGS_KEY]) expect(storage.get(k)).toBeUndefined()
    // And a second open reads LiveStore only
    expect(launch(db, storage, false).store.line('ps1.6')?.target).toBe('typed on the old build')
  })

  test('two people on one phone never share a copy', async () => {
    const local = await memoryDb()
    const a = launch(local.forProject('anna', 'p1'), undefined, false)
    a.store.editTarget('ps1.6', 'anna’s words')
    const b = launch(local.forProject('ben', 'p1'), undefined, false)
    expect(b.store.waitingCount).toBe(0)
    expect(b.store.line('ps1.6')?.target).not.toBe('anna’s words')
  })

  test('Keep on this phone → off removes the whole copy', async () => {
    const db = (await memoryDb()).forProject('me', 'p1')
    launch(db).store.updateSettings({ textScale: 1.1 })
    db.removeCopy()
    expect(db.hasProject()).toBe(false)
    expect(db.records.get(SETTINGS_KEY)).toBeUndefined()
  })

  test('the copy is on disk: closing the database at once and opening it again finds the edit', async () => {
    // Shut down straight after typing: LiveStore writes to disk a moment after a commit, so this is the worst case.
    // Whatever LiveStore had not written yet, the edit is there (the outbox journal in MMKV, MemoryStorage here).
    for (let round = 0; round < 5; round++) {
      const dir = mkdtempSync(join(tmpdir(), 'aquilla-ls-'))
      const mmkv = new MemoryStorage()
      try {
        const first = await folderDb(dir)
        const a = launch(first.forProject('me', 'p1'), mmkv, false)
        a.store.editTarget('ps1.6', 'kept on disk')
        a.store.flush()
        await first.store.shutdownPromise()
        const second = await folderDb(dir)
        const db = second.forProject('me', 'p1')
        // Never half a copy: either the project row and its lines, or neither
        const copy = db.loadProject()
        if (copy) expect(Object.keys(copy.lines).length).toBeGreaterThan(100)
        const b = launch(db, mmkv, false)
        expect(b.store.line('ps1.6')?.target).toBe('kept on disk')
        expect(b.store.waitingCount).toBe(1)
        await second.store.shutdownPromise()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })
})

describe('LiveStore: what the server has', () => {
  const cell = (fileId: string, cellId: string, target: string): ServerCell => ({ fileId, cellId, target, targetEventId: `e-${target}`, sourceEventId: null, targetLang: 'es', laneId: null, validated: false, hidden: false, commentIds: [] })

  test('the transport keeps the cells and cursors in LiveStore and reads them back', async () => {
    const db = (await memoryDb()).forProject('me', 'p1')
    const server = new HttpServer('http://id.invalid', 'http://sync.invalid', 'test')
    const t = new HttpSyncTransport(server, 'p1', new MemoryStorage(), db)
    const state = (t as unknown as { state: { cells: Record<string, ServerCell>; cursors: Record<string, unknown>; files: string[] } }).state
    state.cells['f|a'] = cell('f', 'a', 'uno')
    state.cursors.f = { seq: 7, epoch: 'ep1' }
    state.files.push('f')
    ;(t as unknown as { save(): void }).save()
    t.dispose()
    const again = new HttpSyncTransport(server, 'p1', new MemoryStorage(), db)
    expect(again.cellOf('f|a')?.target).toBe('uno')
    expect(again.fileIds()).toEqual(['f'])
    expect(db.loadCursors()).toEqual({ f: { seq: 7, epoch: 'ep1' } })
    again.dispose()
  })

  test('a server state under the key-value key (an old build, or a fresh download) replaces LiveStore’s, once', async () => {
    const db = (await memoryDb()).forProject('me', 'p1')
    db.saveServerCells([{ lineId: 'f|stale', data: cell('f', 'stale', 'old') }])
    const storage = new MemoryStorage()
    storage.set('aquilla.serverstate.v1', JSON.stringify({ cells: { 'f|a': cell('f', 'a', 'uno') }, cursors: {}, files: ['f'] }))
    const server = new HttpServer('http://id.invalid', 'http://sync.invalid', 'test')
    const t = new HttpSyncTransport(server, 'p1', storage, db)
    expect(t.cellOf('f|a')?.target).toBe('uno')
    expect(t.cellOf('f|stale')).toBeUndefined()
    expect(storage.get('aquilla.serverstate.v1')).toBeUndefined()
    t.dispose()
  })
})
