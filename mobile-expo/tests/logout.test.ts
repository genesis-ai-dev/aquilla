// Log out (Dec 14): the app stayed on "Agent / Opening the project…", even after a relaunch. The Agent page wasn't a
// protected route, so it stayed on screen and asked to open its project again after the sign-out had closed it.
// Signed out, nothing opens, and a relaunch starts signed out with no project.

import { describe, expect, test } from 'bun:test'
import { SAMPLE_PROJECT_ID } from '../src/data/sampleServer'
import { MemoryStorage } from '../src/data/storage'
import { SessionStore } from '../src/state/session'

describe('Log out', () => {
  test('closes the project, and a page asking to open it again afterwards opens nothing', async () => {
    const storage = new MemoryStorage()
    const session = new SessionStore(storage)
    await session.signIn({ id: 'sample', label: 'Sample' }, 'sample', 'sample')
    expect(await session.openProject(SAMPLE_PROJECT_ID)).toBeDefined()
    await session.signOut()
    expect(session.project).toBeUndefined()
    expect(await session.openProject(SAMPLE_PROJECT_ID)).toBeUndefined()
    expect(session.project).toBeUndefined()
    expect(session.open.kind).toBe('none')
    // relaunch
    const again = new SessionStore(storage)
    expect(again.isSignedIn).toBe(false)
    expect(again.project).toBeUndefined()
  })

  test('an open still on its way when Log out comes stops there', async () => {
    const session = new SessionStore(new MemoryStorage())
    await session.signIn({ id: 'sample', label: 'Sample' }, 'sample', 'sample')
    const opening = session.openProject(SAMPLE_PROJECT_ID)
    await session.signOut()
    await opening
    expect(session.project).toBeUndefined()
    expect(session.open.kind).toBe('none')
  })
})
