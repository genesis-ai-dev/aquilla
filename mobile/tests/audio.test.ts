// Audio data-layer tests (bun test): keeping takes, which take plays, approvals, and the upload outbox offline.

import { describe, expect, test } from 'bun:test'
import { makeSampleProject } from '../src/data/sample'
import { makeSampleAudio } from '../src/data/sampleAudio'
import { AudioStore, AUDIO_OUTBOX_KEY, clock, playedLength, resample, snapToPause, verseBounds, type NewRecording } from '../src/data/audio'
import { MemoryStorage } from '../src/data/storage'
import { SampleAudioTransport, SampleTransport } from '../src/data/transport'
import type { Role } from '../src/data/types'

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))

function setup(opts: { role?: Role; storage?: MemoryStorage; online?: boolean; refuse?: (id: string) => string | undefined } = {}) {
  const connection = new SampleTransport(makeSampleProject(1_000_000), { latencyMs: 1 })
  if (opts.online === false) connection.setOnline(false)
  const transport = new SampleAudioTransport(connection, { latencyMs: 1, refuse: opts.refuse ? (e) => opts.refuse!(e.takeId) : undefined })
  const storage = opts.storage ?? new MemoryStorage()
  const deleted: string[] = []
  let role: Role = opts.role ?? 'maintainer'
  const store = new AudioStore(makeSampleAudio('/takes', 1_000_000), 'alice', () => role, transport, storage, { deleteFile: (f) => deleted.push(f) })
  return { store, transport, connection, storage, deleted, setRole: (r: Role) => (role = r) }
}

const rec = (file = '/takes/new.m4a', durationSec = 4.4): NewRecording => ({ file, format: 'm4a', durationSec, sizeBytes: 36_000, peaks: [0.1, 0.5, 0.8, 0.2] })

describe('keeping a take', () => {
  test('the new take plays for its line, counts as approved by me, and waits to be sent', async () => {
    const { store, connection } = setup({ online: false })
    const { take, approvedByMe } = store.keep('ps1.5', rec(), { trim: [0.2, 4.1], text: 'words' })
    expect(store.playing('ps1.5')?.id).toBe(take.id)
    expect(approvedByMe).toBe(true)
    expect(store.isApproved(take)).toBe(true)
    expect(take.trim).toEqual([0.2, 4.1])
    expect(store.sendState(take.id)).toBe('phone')
    await tick()
    expect(store.status.waiting).toBe(1)
    connection.setOnline(true)
    await tick(60)
    expect(store.sendState(take.id)).toBe('sent')
    expect(store.take(take.id)?.url).toBe(`sample://takes/${take.id}`)
  })

  test('with self-approval off, my own take waits for someone else', () => {
    const { store } = setup()
    store.policy.selfApprove = false
    const { take, approvedByMe } = store.keep('ps1.5', rec())
    expect(approvedByMe).toBe(false)
    expect(take.approvals).toEqual([])
  })

  test('Undo before it was sent forgets the take and puts the old one back', () => {
    const { store } = setup({ online: false })
    const old = store.playing('ps1.4')!.id
    const { undo } = store.keep('ps1.4', rec())
    undo.run()
    expect(store.playing('ps1.4')?.id).toBe(old)
    expect(store.takes('ps1.4').length).toBe(2)
    expect(store.status.waiting).toBe(0)
  })

  test('the outbox survives a restart, and sends after it', async () => {
    const storage = new MemoryStorage()
    const first = setup({ online: false, storage })
    const { take } = first.store.keep('ps1.6', rec())
    expect(JSON.parse(storage.get(AUDIO_OUTBOX_KEY)!).data.length).toBe(1)
    const again = setup({ storage })
    expect(again.store.playing('ps1.6')?.id).toBe(take.id)
    await again.store.sync()
    expect(again.store.status.waiting).toBe(0)
  })

  test('a refused take is dropped with a note and never holds up the rest', async () => {
    let refusedId = ''
    const { store } = setup({ refuse: (id) => (id === refusedId ? 'This needs Contributors or above.' : undefined) })
    refusedId = store.keep('ps1.5', rec('/a.m4a')).take.id
    const ok = store.keep('ps1.6', rec('/b.m4a')).take
    await store.sync()
    expect(store.status.waiting).toBe(0)
    expect(store.status.failure).toBe('This needs Contributors or above.')
    expect(store.sendState(ok.id)).toBe('sent')
  })
})

describe('takes on a line', () => {
  test('choosing, approving, renaming and trimming', () => {
    const { store } = setup()
    const older = store.takes('ps1.4')[1]!
    store.choose(older.id)
    expect(store.playing('ps1.4')?.id).toBe(older.id)
    expect(store.setApproved(older.id, true)).toBe(true)
    expect(store.approvedByMe(older)).toBe(true)
    store.setApproved(older.id, false)
    expect(store.approvedByMe(older)).toBe(false)
    store.rename(older.id, '  Slower ')
    expect(older.name).toBe('Slower')
    store.setApproved(older.id, true)
    store.setTrim(older.id, [0.5, 99])
    expect(older.trim).toEqual([0.5, older.durationSec])
    // a changed sound needs approving again
    expect(older.approvals).toEqual([])
  })

  test('a Viewer can neither record nor approve', () => {
    const { store } = setup({ role: 'viewer' })
    expect(store.canRecord).toBe(false)
    expect(store.canApprove).toBe(false)
    expect(store.setApproved(store.takes('ps1.3')[0]!.id, true)).toBe(false)
  })

  test('a Reviewer can approve but not record', () => {
    const { store } = setup({ role: 'reviewer' })
    expect(store.canRecord).toBe(false)
    expect(store.canApprove).toBe(true)
  })

  test('deleting the take that plays lets the next take play, and Undo brings it back', () => {
    const { store } = setup()
    const [newest, older] = store.takes('ps1.4')
    const undo = store.remove(newest!.id)!
    expect(store.playing('ps1.4')?.id).toBe(older!.id)
    undo.run()
    expect(store.playing('ps1.4')?.id).toBe(newest!.id)
    expect(store.takes('ps1.4').map((t) => t.id)).toEqual([newest!.id, older!.id])
  })
})

describe('chapter reading marks (q209)', () => {
  const levels = [0.8, 0.8, 0.8, 0.05, 0.8, 0.8, 0.8, 0.8, 0.04, 0.8] // one level per second

  test('a tapped mark moves to the nearest pause', () => {
    expect(snapToPause(levels, 10, 3.4)).toBe(3)
    expect(snapToPause(levels, 10, 8.3)).toBe(8)
  })

  test('marks keep half a second apart and stay inside the recording', () => {
    const b = verseBounds(levels, 10, [3.4, 3.5, 9.99])
    expect(b[0]).toBe(0)
    expect(b[b.length - 1]).toBe(10)
    for (let i = 1; i < b.length; i++) expect(b[i]! - b[i - 1]!).toBeGreaterThanOrEqual(0.09)
    expect(b[2]! - b[1]!).toBeGreaterThanOrEqual(0.5)
  })
})

test('formatting', () => {
  expect(clock(3.27)).toBe('0:03.3')
  expect(clock(75)).toBe('1:15.0')
  expect(resample([0.1, 0.9], 4)).toEqual([0.1, 0.1, 0.9, 0.9])
  expect(resample([0.1, 0.5, 0.9, 0.2], 2)).toEqual([0.5, 0.9])
})

describe('a chapter reading', () => {
  test('its verses are kept unapproved, and their one shared file is uploaded once', async () => {
    const { store, transport, connection } = setup({ online: false })
    let uploads = 0
    const upload = transport.uploadTake.bind(transport)
    transport.uploadTake = (take, file) => {
      uploads += 1
      return upload(take, file)
    }
    const r = rec('/takes/reading.m4a', 12)
    const a = store.keep('ps1.5', r, { trim: [0, 6.2], pieceOf: 'reading-1', unapproved: true })
    const b = store.keep('ps1.6', r, { trim: [6.2, 12], pieceOf: 'reading-1', unapproved: true })
    expect(a.take.approvals).toEqual([])
    expect(b.approvedByMe).toBe(false)
    connection.setOnline(true)
    await tick(80)
    expect(uploads).toBe(1)
    expect(store.take(a.take.id)?.url).toBe(store.take(b.take.id)?.url)
    expect(store.status.waiting).toBe(0)
  })
})

describe('the Station', () => {
  test('saving edits clears approvals, bumps the version and writes history; Undo puts it back', () => {
    const { store } = setup()
    const take = store.playing('ps1.1')!
    expect(take.approvals.length).toBe(1)
    const r = store.saveEdits(take.id, { trim: [0.2, 5], cut: [2, 2.5], gainDb: 3, fadeIn: true, fadeOut: false }, false)!
    expect(r.take.approvals).toEqual([])
    expect(r.take.version).toBe(2)
    expect(r.take.history[0]!.what).toBe('Trimmed to 0.2–5.0 s, a part taken out (2.0–2.5 s), +3 dB, fade in')
    expect(playedLength(r.take)).toBeCloseTo(4.3)
    r.undo.run()
    const back = store.take(take.id)!
    expect(back.trim).toEqual([0, 5.1])
    expect(back.cut).toBeUndefined()
    expect(back.approvals.length).toBe(1)
  })

  test('Save as new leaves the take as it was and the edited copy plays', () => {
    const { store } = setup()
    const take = store.playing('ps1.2')!
    const r = store.saveEdits(take.id, { trim: [0.5, 4], gainDb: -3 }, true)!
    expect(store.take(take.id)!.trim).toEqual([0, 4.2])
    expect(store.playing('ps1.2')!.id).toBe(r.take.id)
    expect(r.take.name).toBe('Take 1, edited')
    r.undo.run()
    expect(store.playing('ps1.2')!.id).toBe(take.id)
  })
})
