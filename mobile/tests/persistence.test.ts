// On-phone storage (q269): the downloaded project, every unsent edit and the reading choices survive closing the
// app. "Closing the app" here = dropping the store and building a new one over the same storage, which is what a
// restart does on the phone (MMKV there; an in-memory fake here, with the same three-method interface).

import { describe, expect, test } from 'bun:test'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { OUTBOX_KEY, PROJECT_KEY, ProjectStore, SETTINGS_KEY } from '../src/data/store'
import { MemoryStorage, type KeyValueStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'

/** The in-memory fake of the phone's store, counting writes. */
class FakeDiskStorage extends MemoryStorage {
  writes = 0
  override set(key: string, value: string) {
    this.writes += 1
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
    for (const text of ['K', 'Ka', 'Ka t', 'Ka to']) store.editTarget('ps1.6', text)
    expect(projectWrites.length).toBe(0)
    await tick(350)
    expect(projectWrites.length).toBe(1)
  })

  test('unreadable storage starts clean instead of crashing', () => {
    const storage = new FakeDiskStorage()
    storage.set(PROJECT_KEY, '{not json')
    storage.set(OUTBOX_KEY, 'nope')
    storage.set(SETTINGS_KEY, '')
    const { store } = launch(storage)
    expect(store.waitingCount).toBe(0)
    expect(store.settings.readingView).toBe('translation')
    expect(store.chapterLines('ps1').length).toBeGreaterThan(0)
  })
})
