// On-phone storage (q269): the downloaded project, every unsent edit and the reading choices survive closing the
// app. "Closing the app" here = dropping the store and building a new one over the same storage, which is what a
// restart does on the phone (MMKV there; an in-memory fake here, with the same three-method interface).

import { describe, expect, test } from 'bun:test'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { OUTBOX_KEY, PROJECT_KEY, ProjectStore, SETTINGS_KEY, STORAGE_VERSION } from '../src/data/store'
import { MemoryStorage, type KeyValueStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'

/** The in-memory fake of the phone's store, counting writes. */
class FakeDiskStorage extends MemoryStorage {
  writes = 0
  private all = new Set<string>()
  keys() {
    return [...this.all].filter((k) => this.get(k) !== undefined)
  }
  override set(key: string, value: string) {
    this.writes += 1
    this.all.add(key)
    super.set(key, value)
  }
}

function launch(storage: KeyValueStorage, opts: { online?: boolean } = {}) {
  const data = makeSampleProject(1_000_000)
  const transport = new SampleTransport(data, { latencyMs: 1 })
  if (opts.online === false) transport.setOnline(false)
  const store = new ProjectStore(data, SAMPLE_ME, transport, storage)
  return { store, transport }
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

describe('on-phone storage', () => {
  test('the first launch keeps the downloaded project on the phone at once', () => {
    const storage = new FakeDiskStorage()
    launch(storage)
    expect(storage.get(PROJECT_KEY)).toBeDefined()
  })

  test('an unsent edit is still waiting after the app is closed and reopened', () => {
    const storage = new FakeDiskStorage()
    const first = launch(storage, { online: false })
    expect(first.store.editTarget('ps1.6', 'Ka toru ve nalo.').ok).toBe(true)
    expect(first.store.waitingCount).toBe(1)
    // Closed straight away: the project copy's delayed write never ran, only the outbox's immediate one did

    const second = launch(storage, { online: false })
    expect(second.store.waitingCount).toBe(1)
    expect(second.store.status).toEqual({ kind: 'offline', waiting: 1 })
    expect(second.store.line('ps1.6')?.target).toBe('Ka toru ve nalo.')
  })

  test('a waiting edit to a validated line still leaves it not validated after reopening', () => {
    const storage = new FakeDiskStorage()
    const first = launch(storage, { online: false })
    expect(first.store.line('ps1.2')?.validations.length).toBeGreaterThan(0)
    first.store.editTarget('ps1.2', 'Changed while offline')
    expect(first.store.line('ps1.2')?.validations).toEqual([])
    const before = first.store.chapterStats('ps1')
    // Closed straight away: only the outbox was written

    const second = launch(storage, { online: false })
    expect(second.store.line('ps1.2')?.target).toBe('Changed while offline')
    expect(second.store.line('ps1.2')?.validations).toEqual([])
    expect(second.store.chapterStats('ps1')).toEqual(before)
  })

  test('several waiting edits, an added line and a removed line all come back in place', () => {
    const storage = new FakeDiskStorage()
    const first = launch(storage, { online: false })
    first.store.editTarget('ps1.1', 'One')
    first.store.editTarget('ps1.2', 'Two')
    const added = first.store.insertLine('ps1.2', 'below')
    expect(added.ok).toBe(true)
    first.store.removeLine('ps1.4')
    const order = first.store.chapter('ps1').lineIds

    const second = launch(storage, { online: false })
    expect(second.store.waitingCount).toBe(first.store.waitingCount)
    expect(second.store.line('ps1.1')?.target).toBe('One')
    expect(second.store.line('ps1.2')?.target).toBe('Two')
    expect(second.store.line('ps1.4')).toBeUndefined()
    expect(second.store.chapter('ps1').lineIds).toEqual(order)
  })

  test('the waiting edit is sent after reopening with a connection, and then nothing is waiting', async () => {
    const storage = new FakeDiskStorage()
    const first = launch(storage, { online: false })
    first.store.editTarget('ps1.6', 'Sent later')

    const second = launch(storage)
    await second.store.syncNow()
    await tick()
    expect(second.store.waitingCount).toBe(0)

    const third = launch(storage, { online: false })
    expect(third.store.waitingCount).toBe(0)
    expect(third.store.line('ps1.6')?.target).toBe('Sent later')
  })

  test('the reading view and the other view choices survive a restart', () => {
    const storage = new FakeDiskStorage()
    const first = launch(storage)
    first.store.updateSettings({ readingView: 'source', textScale: 1.2, showBackTranslation: true })
    const second = launch(storage)
    expect(second.store.settings.readingView).toBe('source')
    expect(second.store.settings.textScale).toBe(1.2)
    expect(second.store.settings.showBackTranslation).toBe(true)
  })

  test('typing writes the small outbox each time, the large project copy only once after a pause', async () => {
    const storage = new FakeDiskStorage()
    const { store } = launch(storage, { online: false })
    const projectWrites: number[] = []
    const set = storage.set.bind(storage)
    storage.set = (key, value) => {
      if (key === PROJECT_KEY) projectWrites.push(value.length)
      set(key, value)
    }
    for (const text of ['K', 'Ka', 'Ka t', 'Ka to']) {
      store.editTarget('ps1.6', text)
      await tick(150)
    }
    expect(projectWrites.length).toBe(0)
    await tick(2100)
    expect(projectWrites.length).toBe(1)
  })

  test('a line removed, then put back by undo, is still in its chapter after reopening', () => {
    const storage = new FakeDiskStorage()
    const first = launch(storage, { online: false })
    first.store.removeLine('ps1.4')
    first.store.insertLine('ps1.1', 'below')
    first.store.undo()
    first.store.undo()
    const order = first.store.chapter('ps1').lineIds
    expect(order).toContain('ps1.4')

    const second = launch(storage, { online: false })
    expect(second.store.chapter('ps1').lineIds).toEqual(order)
    expect(second.store.chapterLines('ps1').map((l) => l.id)).toContain('ps1.4')
  })

  test('the signed-in person always wins over who the app was acting as', () => {
    const storage = new FakeDiskStorage()
    const first = launch(storage, { online: false })
    first.store.actAs('vera')
    first.store.editTarget('ps1.6', 'x')
    first.store.flush()
    const second = launch(storage, { online: false })
    expect(second.store.me.id).toBe(SAMPLE_ME)
  })

  test('stored values carry a version; the first builds\' unversioned values are migrated', () => {
    const storage = new FakeDiskStorage()
    const old = launch(new FakeDiskStorage(), { online: false })
    old.store.editTarget('ps1.6', 'Old build edit')
    // What the first builds wrote: bare values, and the project copy with who was signed in
    storage.set(OUTBOX_KEY, JSON.stringify([{ lineId: 'ps1.6', line: old.store.line('ps1.6'), baseRev: 0, queuedAt: 1 }]))
    storage.set(PROJECT_KEY, JSON.stringify({ data: old.store.project, me: 'vera' }))
    storage.set(SETTINGS_KEY, JSON.stringify({ readingView: 'source' }))

    const { store } = launch(storage, { online: false })
    expect(store.line('ps1.6')?.target).toBe('Old build edit')
    expect(store.settings.readingView).toBe('source')
    expect(store.me.id).toBe(SAMPLE_ME)
    store.flush()
    for (const key of [OUTBOX_KEY, PROJECT_KEY]) expect(JSON.parse(storage.get(key)!).v).toBe(STORAGE_VERSION)
  })

  test('a value from a newer build is kept aside, never thrown away', () => {
    const storage = new FakeDiskStorage()
    const future = JSON.stringify({ v: STORAGE_VERSION + 1, data: [{ something: 'new' }] })
    storage.set(OUTBOX_KEY, future)
    const { store } = launch(storage, { online: false })
    expect(store.waitingCount).toBe(0)
    const aside = storage.keys().filter((k) => k.startsWith(`${OUTBOX_KEY}.kept.v${STORAGE_VERSION + 1}.`))
    expect(aside.length).toBe(1)
    expect(storage.get(aside[0]!)).toBe(future)
  })

  test('unreadable storage starts clean instead of crashing, and keeps the unreadable value aside', () => {
    const storage = new FakeDiskStorage()
    storage.set(PROJECT_KEY, '{not json')
    storage.set(OUTBOX_KEY, 'nope')
    storage.set(SETTINGS_KEY, '')
    const { store } = launch(storage)
    expect(store.waitingCount).toBe(0)
    expect(store.settings.readingView).toBe('translation')
    expect(store.chapterLines('ps1').length).toBeGreaterThan(0)
    expect(storage.keys().some((k) => k.startsWith(`${PROJECT_KEY}.kept.unreadable.`))).toBe(true)
  })
})
