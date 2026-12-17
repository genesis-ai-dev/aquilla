import { describe, expect, test } from 'bun:test'
import { CHECK_EVERY_MS, UpdateChecks, type UpdateDeps } from '../src/data/appUpdate'

// Updates over the air (Dec 17): check on start and on coming back (hourly), download unless Data saver holds back
function checks(over: Partial<UpdateDeps> & { available?: boolean; held?: boolean } = {}) {
  const calls: string[] = []
  const state = { available: over.available ?? true, held: over.held ?? false, t: 1_000_000 }
  const deps: UpdateDeps = {
    isEnabled: true,
    check: async () => {
      calls.push('check')
      return { isAvailable: state.available }
    },
    download: async () => {
      calls.push('download')
      return { isNew: true }
    },
    holdsBack: () => state.held,
    now: () => state.t,
    ...over,
  }
  return { c: new UpdateChecks(deps), calls, state }
}

describe('UpdateChecks', () => {
  test('checks and downloads a new version on start', async () => {
    const { c, calls } = checks()
    await c.maybeCheck()
    expect(calls).toEqual(['check', 'download'])
  })

  test('nothing new: checks once an hour at most', async () => {
    const { c, calls, state } = checks({ available: false })
    await c.maybeCheck()
    await c.maybeCheck()
    expect(calls).toEqual(['check'])
    state.t += CHECK_EVERY_MS
    await c.maybeCheck()
    expect(calls).toEqual(['check', 'check'])
  })

  test('Data saver on a metered network: checks but waits; downloads once it lets go', async () => {
    const { c, calls, state } = checks({ held: true })
    await c.maybeCheck()
    expect(calls).toEqual(['check'])
    await c.maybeCheck()
    expect(calls).toEqual(['check'])
    state.held = false
    await c.maybeCheck()
    expect(calls).toEqual(['check', 'download'])
  })

  test('Download by hand goes ahead even while Data saver holds back', async () => {
    const { c, calls } = checks({ held: true })
    await c.maybeCheck()
    await c.downloadNow()
    expect(calls).toEqual(['check', 'download'])
  })

  test('once downloaded, it stops asking (Restart or the next cold start applies it)', async () => {
    const { c, calls, state } = checks()
    await c.maybeCheck()
    state.t += CHECK_EVERY_MS * 2
    await c.maybeCheck()
    await c.downloadNow()
    expect(calls).toEqual(['check', 'download'])
  })

  test('offline: no throw, and the next chance asks again (an unanswered check doesn\'t count)', async () => {
    const calls: string[] = []
    const c = new UpdateChecks({
      isEnabled: true,
      check: async () => {
        calls.push('check')
        throw new Error('offline')
      },
      download: async () => ({ isNew: true }),
      holdsBack: () => false,
    })
    await c.maybeCheck()
    await c.maybeCheck()
    expect(calls).toEqual(['check', 'check'])
  })

  test('a failed download is tried again at the next check', async () => {
    let fail = true
    const calls: string[] = []
    let t = 0
    const c = new UpdateChecks({
      isEnabled: true,
      check: async () => {
        calls.push('check')
        return { isAvailable: true }
      },
      download: async () => {
        calls.push('download')
        if (fail) throw new Error('cut off')
        return { isNew: true }
      },
      holdsBack: () => false,
      now: () => t,
    })
    await c.maybeCheck()
    fail = false
    t += CHECK_EVERY_MS
    await c.maybeCheck()
    expect(calls).toEqual(['check', 'download', 'check', 'download'])
  })

  test('dev builds and builds without updates do nothing', async () => {
    const { c, calls } = checks({ isEnabled: false })
    await c.maybeCheck()
    await c.downloadNow()
    expect(calls).toEqual([])
  })
})

describe('Check for updates (by hand)', () => {
  test('asks even within the hour and downloads unless Data saver holds back', async () => {
    const { c, calls, state } = checks({ available: false })
    await c.maybeCheck()
    state.available = true
    expect(await c.checkNow()).toBe(true)
    expect(calls).toEqual(['check', 'check', 'download'])
  })

  test('held back: says there is one, without downloading', async () => {
    const { c, calls } = checks({ held: true })
    expect(await c.checkNow()).toBe(true)
    expect(calls).toEqual(['check'])
  })

  test('nothing new: false; offline: throws so the screen can say so', async () => {
    const { c } = checks({ available: false })
    expect(await c.checkNow()).toBe(false)
    const off = new UpdateChecks({ isEnabled: true, check: async () => Promise.reject(new Error('offline')), download: async () => ({ isNew: true }), holdsBack: () => false })
    await expect(off.checkNow()).rejects.toThrow('offline')
  })
})

describe('what the banner shows', () => {
  test('held back by Data saver, then a failed download, then downloaded', async () => {
    let fail = true
    const state = { held: true }
    const c = new UpdateChecks({
      isEnabled: true,
      check: async () => ({ isAvailable: true }),
      download: async () => {
        if (fail) throw new Error('cut off')
        return { isNew: true }
      },
      holdsBack: () => state.held,
    })
    let changes = 0
    c.subscribe(() => changes++)
    await c.maybeCheck()
    expect(c.getWaiting()).toBe('held')
    await expect(c.downloadNow()).rejects.toThrow('cut off')
    expect(c.getWaiting()).toBe('failed')
    fail = false
    await c.downloadNow()
    expect(c.getWaiting()).toBeUndefined()
    expect(changes).toBe(3)
  })

  test('a check by hand while the start check runs waits for it instead of saying "latest"', async () => {
    let release: () => void = () => undefined
    const calls: string[] = []
    const c = new UpdateChecks({
      isEnabled: true,
      check: async () => {
        calls.push('check')
        if (calls.length === 1) await new Promise<void>((r) => (release = r))
        return { isAvailable: true }
      },
      download: async () => {
        calls.push('download')
        return { isNew: true }
      },
      holdsBack: () => false,
    })
    const start = c.maybeCheck()
    const byHand = c.checkNow()
    release()
    await start
    expect(await byHand).toBe(true)
    expect(calls).toEqual(['check', 'download'])
  })

  test('a download with nothing new keeps checking as usual', async () => {
    const calls: string[] = []
    let t = 0
    const c = new UpdateChecks({
      isEnabled: true,
      check: async () => {
        calls.push('check')
        return { isAvailable: true }
      },
      download: async () => {
        calls.push('download')
        return { isNew: false }
      },
      holdsBack: () => false,
      now: () => t,
    })
    await c.maybeCheck()
    t += CHECK_EVERY_MS
    await c.maybeCheck()
    expect(calls).toEqual(['check', 'download', 'check', 'download'])
  })
})
