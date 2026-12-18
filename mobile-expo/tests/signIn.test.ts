// Sign in's server (independent review, Dec 14; q321, Dec 17; q326, Dec 18): Sign in never shows a server picker, on
// any build, and every build opens on Aquilla. Admins switch in Preferences; Sign in then opens on their choice. The
// sample is no longer a server anyone can pick: a phone saved on it starts signed out.

import { describe, expect, test } from 'bun:test'
import { signInServers } from '../src/components/signInServers'
import { MemoryStorage } from '../src/data/storage'
import { SERVERS, SessionStore } from '../src/state/session'
import { serverIdOf } from '../src/state/serverChoice'

describe('Sign in servers', () => {
  test('every build opens on Aquilla with no picker, test builds too', () => {
    expect(signInServers({})).toEqual({ start: 'aquilla', showPicker: false })
  })
  test('an admin’s stored choice opens there, with no picker', () => {
    expect(signInServers({ adminChoice: 'dev' })).toEqual({ start: 'dev', showPicker: false })
    expect(signInServers({ adminChoice: 'local' })).toEqual({ start: 'local', showPicker: false })
  })
  test('the sample is not a server to pick', () => {
    expect(SERVERS.map((s) => s.id)).toEqual(['aquilla', 'dev', 'local'])
    expect(serverIdOf('sample')).toBeUndefined()
  })
})

describe('A phone saved on the sample (q326)', () => {
  const saved = (server: string) => {
    const storage = new MemoryStorage()
    storage.set(
      'aquilla.session.v1',
      JSON.stringify({ session: { account: { id: 'alice', username: 'alice', email: '', name: 'Alice' }, token: 'sample', server }, prefs: { theme: 'dark' } }),
    )
    return storage
  }
  test('starts signed out, and stays so after a restart; its other choices are kept', () => {
    const storage = saved('sample')
    const session = new SessionStore(storage)
    expect(session.isSignedIn).toBe(false)
    expect(session.prefs.theme).toBe('dark')
    expect(new SessionStore(storage).isSignedIn).toBe(false)
  })
  test('a phone on a real server stays signed in', () => {
    expect(new SessionStore(saved('https://api.aquilla.app/identity')).isSignedIn).toBe(true)
  })
})
