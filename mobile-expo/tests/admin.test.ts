// Area 8: settings change on the phone first and go out as one versioned write; someone else's change at the
// same moment wins with a note; access changes need a connection.

import { describe, expect, test } from 'bun:test'
import { AdminState } from '../src/state/admin'
import { SampleAdmin } from '../src/data/admin'
import { MemoryStorage } from '../src/data/storage'
import type { AppServer } from '../src/data/server'

function setup() {
  const admin = new SampleAdmin()
  let online = true
  const state = new AdminState(new MemoryStorage(), () => ({ admin }) as unknown as AppServer, () => online, () => 'alice')
  return { admin, state, goOffline: () => (online = false), goOnline: () => (online = true) }
}

describe('admin state', () => {
  test('a setting saves, and Undo puts it back', async () => {
    const { admin, state } = setup()
    await state.load('sample')
    const undo = state.changeSetting('sample', 'validationCount', 2)
    expect(state.setting('sample', 'validationCount', 1)).toBe(2)
    await state.flush('sample')
    expect((await admin.settings()).settings.validationCount).toBe(2)
    undo()
    await state.flush('sample')
    expect((await admin.settings()).settings.validationCount).toBe(1)
  })

  test('offline changes wait and are counted, then go out', async () => {
    const { admin, state, goOffline, goOnline } = setup()
    await state.load('sample')
    goOffline()
    state.changeSetting('sample', 'allowSelfValidation', true)
    expect(state.waitingCount).toBe(1)
    goOnline()
    await state.flushAll()
    expect(state.waitingCount).toBe(0)
    expect((await admin.settings()).settings.allowSelfValidation).toBe(true)
  })

  test('someone else’s change at the same time wins, with a note', async () => {
    const { admin, state } = setup()
    await state.load('sample')
    await admin.saveSettings('sample', { validationCount: 3 }, 1)
    state.changeSetting('sample', 'validationCount', 2)
    const why = await state.flush('sample')
    expect(why).toContain('same time')
    expect(state.setting('sample', 'validationCount', 1)).toBe(3)
  })

  test('access changes need a connection', async () => {
    const { state, goOffline } = setup()
    await state.load('sample')
    goOffline()
    const bob = state.project('sample').members!.find((m) => m.username === 'bob')!
    expect(await state.setRole('sample', bob, 'reviewer')).toContain('connection')
    expect(typeof (await state.createPinLink('sample', bob, 'contributor'))).toBe('string')
  })

  test('a PIN link has 4 digits', async () => {
    const { state } = setup()
    await state.load('sample')
    const bob = state.project('sample').members!.find((m) => m.username === 'bob')!
    const link = await state.createPinLink('sample', bob, 'contributor')
    expect(typeof link === 'object' && /^\d{4}$/.test(link.pin ?? '')).toBe(true)
  })
})
