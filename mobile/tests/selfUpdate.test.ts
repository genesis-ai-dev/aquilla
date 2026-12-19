import { describe, expect, test } from 'bun:test'
import { apkUrl, CHECK_EVERY_MS, parseLatest, UpdateStore, type UpdateDeps } from '../src/data/selfUpdate'

// Test builds update themselves (Sam, Dec 14): latest.json on the test page, Update in Preferences
const URL_ = 'http://mac.example.ts.net:8090/latest.json'
const latest = { versionCode: 263481600, versionName: '2026-12-14 16:00', apk: 'aquilla-phone-test-2026-12-14.apk', sizeBytes: 62_000_000, builtAt: '2026-12-14T16:00:00Z', notes: 'Merged lanes' }

function store(over: Partial<UpdateDeps> = {}) {
  let t = 1_000_000
  const calls: string[] = []
  const deps: UpdateDeps = {
    url: URL_,
    canSelfUpdate: () => true,
    currentVersion: () => 263481500,
    fetchJson: async () => {
      calls.push('fetch')
      return latest
    },
    download: async (url, name) => {
      calls.push(`download ${url} ${name}`)
      return `/cache/updates/${name}`
    },
    progress: () => 0.5,
    install: (path) => {
      calls.push(`install ${path}`)
      return 'installing'
    },
    holdsBack: () => false,
    now: () => t,
    every: () => () => {},
    ...over,
  }
  return { s: new UpdateStore(deps), calls, advance: (ms: number) => (t += ms) }
}

describe('self-update', () => {
  test('latest.json is read strictly', () => {
    expect(parseLatest(latest)?.versionCode).toBe(263481600)
    expect(parseLatest({ ...latest, apk: '../evil.apk' })).toBeUndefined()
    expect(parseLatest({ ...latest, versionCode: 'x' })).toBeUndefined()
    expect(parseLatest(null)).toBeUndefined()
    expect(apkUrl(URL_, latest.apk)).toBe('http://mac.example.ts.net:8090/aquilla-phone-test-2026-12-14.apk')
  })

  test('hidden without a check URL or the install permission (Play Store builds)', async () => {
    for (const over of [{ url: '' }, { canSelfUpdate: () => false }]) {
      const { s, calls } = store(over)
      expect(s.isEnabled).toBe(false)
      await s.check()
      expect(calls).toEqual([])
      expect(s.hasUpdate).toBe(false)
    }
  })

  test('a newer versionCode is an update; the same or older is not', async () => {
    const newer = store()
    await newer.s.check()
    expect(newer.s.get().kind).toBe('available')
    expect(newer.s.hasUpdate).toBe(true)
    const same = store({ currentVersion: () => latest.versionCode })
    await same.s.check()
    expect(same.s.get().kind).toBe('current')
    expect(same.s.hasUpdate).toBe(false)
  })

  test('on start and on coming to the front it asks at most once an hour', async () => {
    const { s, calls, advance } = store({ currentVersion: () => latest.versionCode })
    await s.maybeCheck()
    await s.maybeCheck()
    advance(CHECK_EVERY_MS - 1)
    await s.maybeCheck()
    expect(calls.filter((c) => c === 'fetch').length).toBe(1)
    advance(1)
    await s.maybeCheck()
    expect(calls.filter((c) => c === 'fetch').length).toBe(2)
  })

  test('Update downloads the APK beside latest.json, then opens the installer', async () => {
    const { s, calls } = store()
    await s.check()
    await s.update()
    expect(calls).toEqual(['fetch', `download http://mac.example.ts.net:8090/${latest.apk} ${latest.apk}`, `install /cache/updates/${latest.apk}`])
    expect(s.get()).toMatchObject({ kind: 'ready', waitingForPermission: false })
  })

  test('the first time, Android asks to allow installs; coming back installs', async () => {
    let allowed = false
    const { s, calls } = store({ install: (p) => (calls.push(`install ${p}`), allowed ? 'installing' : 'needs-permission') })
    await s.check()
    await s.update()
    expect(s.get()).toMatchObject({ kind: 'ready', waitingForPermission: true })
    allowed = true
    s.install()
    expect(s.get()).toMatchObject({ kind: 'ready', waitingForPermission: false })
    expect(calls.filter((c) => c.startsWith('install')).length).toBe(2)
  })

  test('never downloads on mobile data with Data saver on; says so and can try again', async () => {
    let held = true
    const { s, calls } = store({ holdsBack: () => held })
    await s.check()
    await s.update()
    expect(calls.some((c) => c.startsWith('download'))).toBe(false)
    const st = s.get()
    expect(st.kind).toBe('failed')
    expect(st.kind === 'failed' && st.message).toContain('Data saver')
    expect(s.hasUpdate).toBe(true)
    held = false
    await s.update()
    expect(calls.some((c) => c.startsWith('download'))).toBe(true)
  })

  test('a failed download says so plainly and keeps the update on offer', async () => {
    const { s } = store({ download: async () => Promise.reject(new Error('boom')) })
    await s.check()
    await s.update()
    const st = s.get()
    expect(st.kind === 'failed' && st.latest?.versionCode).toBe(latest.versionCode)
    expect(st.kind === 'failed' && st.message).toContain('try again')
  })

  test('an unreachable test page is a plain failure, not an update', async () => {
    const { s } = store({ fetchJson: async () => Promise.reject(new Error('offline')) })
    await s.check()
    expect(s.get().kind).toBe('failed')
    expect(s.hasUpdate).toBe(false)
  })
})
