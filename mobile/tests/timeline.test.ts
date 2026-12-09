// Area 6 tests (bun test): laying lines out on the clock, the clock playing what is under it, and the timeline's
// edits in the audio store (move, trim in place, split, each with undo).

import { describe, expect, test } from 'bun:test'
import { makeSampleProject } from '../src/data/sample'
import { makeSampleAudio } from '../src/data/sampleAudio'
import { AudioStore } from '../src/data/audio'
import { MemoryStorage } from '../src/data/storage'
import { SampleAudioTransport, SampleTransport } from '../src/data/transport'
import { buildModel, clipAt, filmAt, layout, MediaClock, stretchAt, type TLine } from '../src/data/timeline'

function setup() {
  const project = makeSampleProject(1_000_000)
  const connection = new SampleTransport(project, { latencyMs: 1 })
  connection.setOnline(false)
  const store = new AudioStore(makeSampleAudio('/takes', 1_000_000), 'alice', () => 'maintainer', new SampleAudioTransport(connection, { latencyMs: 1 }), new MemoryStorage())
  const lines = (ch: string): TLine[] =>
    project.chapters[ch]!.lineIds.map((id) => project.lines[id]!).filter((l) => l.kind === 'verse').map((l) => ({ id: l.id, label: String(l.verse), text: l.target, source: l.source }))
  return { store, lines }
}

describe('laying out a chapter', () => {
  test('a timed file follows the film: lines at their windows, a long take says so', () => {
    const { store, lines } = setup()
    const L = layout(lines('ps2'), store, 'original', 68)
    expect(L.timed).toBe(true)
    expect(L.st[0]!.start).toBe(2)
    expect(L.st[0]!.len).toBeCloseTo(3.5)
    expect(L.st[0]!.long).toBe(true) // 5.1 s in a 3.5 s window
    expect(L.st[1]!.long).toBe(false)
    expect(L.dur).toBeGreaterThanOrEqual(68)
    expect(stretchAt(L, 2.5)?.line.id).toBe('ps2.1')
    expect(clipAt(L, 6.9)?.take.lineId).toBe('ps2.1')
  })

  test('following the recordings, lines stretch to fit and the film waits on its last picture', () => {
    const { store, lines } = setup()
    const L = layout(lines('ps2'), store, 'recordings', 68)
    expect(L.st[0]!.len).toBeCloseTo(5.1)
    expect(L.st[0]!.long).toBe(false)
    expect(L.st[1]!.start).toBeCloseTo(2 + 5.1 + 0.6)
    const w = (id: string) => store.window(id)
    expect(filmAt(L, 2 + 4.0, 'recordings', w)).toBeCloseTo(5.5) // held on the window's end
    expect(filmAt(L, L.st[1]!.start + 1, 'recordings', w)).toBeCloseTo(store.window('ps2.2')![0] + 1)
  })

  test('an untimed chapter lays lines back to back; empty lines become "Record N"', () => {
    const { store, lines } = setup()
    const L = layout(lines('ps1'), store, 'recordings')
    expect(L.timed).toBe(false)
    expect(L.st[1]!.start).toBeCloseTo(L.st[0]!.start + L.st[0]!.len + 0.4)
    const m = buildModel(L, { targetName: 'Orrin', approved: (t) => store.isApproved(t), peaksFor: (t) => ({ peaks: t.peaks, perSec: t.peaks.length / t.durationSec }), hidden: [], snap: true, colors: {} })
    expect(m.clips.find((c) => c.lineId === 'ps1.5')?.style).toBe('empty')
    expect(m.clips.find((c) => c.lineId === 'ps1.1')?.style).toBe('approved')
    expect(m.clips.find((c) => c.lineId === 'ps1.3')?.style).toBe('recorded')
    expect(m.rows.map((r) => r.id)).toEqual(['lines', 'dub'])
  })
})

describe('the clock', () => {
  test('plays the recording under the playhead from the right place and stops in gaps', () => {
    const { store, lines } = setup()
    const L = layout(lines('ps2'), store, 'original', 68)
    let now = 0
    const calls: string[] = []
    const clock = new MediaClock(L, { play: (t, from, to) => calls.push(`${t.lineId} ${from.toFixed(1)}-${to.toFixed(1)}`), stop: () => calls.push('stop') }, () => now)
    clock.seek(3)
    clock.play()
    expect(calls).toEqual(['ps2.1 1.0-5.1'])
    now = 5000 // t = 8: past the long take (it ends at 7.1), inside line 2 (from 6.1)
    clock.tick()
    expect(calls[calls.length - 1]).toBe('ps2.2 1.9-4.2')
    clock.pause()
    expect(calls[calls.length - 1]).toBe('stop')
    clock.destroy()
  })
})

describe('timeline edits', () => {
  test('moving a take keeps its approvals; undo puts it back', () => {
    const { store } = setup()
    const take = store.playing('ps2.2')!
    const undo = store.setPlacement(take.id, 0.5)!
    expect(store.take(take.id)?.offset).toBe(0.5)
    expect(store.isApproved(store.take(take.id)!)).toBe(true)
    undo.run()
    expect(store.take(take.id)?.offset).toBeUndefined()
  })

  test('a grip trim changes the sound (approval cleared) and keeps the other edge in place; undo restores both', () => {
    const { store } = setup()
    const take = store.playing('ps2.2')!
    const undo = store.trimInPlace(take.id, [0.6, 4.2], 0.6)!
    expect(store.take(take.id)?.trim).toEqual([0.6, 4.2])
    expect(store.take(take.id)?.offset).toBe(0.6)
    expect(store.take(take.id)?.approvals).toEqual([])
    undo.run()
    expect(store.take(take.id)?.trim).toEqual([0, 4.2])
    expect(store.take(take.id)?.approvals.length).toBe(1)
  })

  test('split leaves two parts on the line, both needing approval, the second where it was; undo joins them', () => {
    const { store, lines } = setup()
    const take = store.playing('ps2.2')!
    const r = store.split(take.id, 1.5)!
    expect(store.take(take.id)?.trim).toEqual([0, 1.5])
    expect(r.piece.trim).toEqual([1.5, 4.2])
    expect(r.piece.offset).toBe(1.5)
    expect(store.pieces(store.take(take.id)!).map((t) => t.id)).toEqual([r.piece.id])
    const L = layout(lines('ps2'), store, 'original', 68)
    expect(L.st[1]!.clips.length).toBe(2)
    expect(L.st[1]!.clips[1]!.at).toBeCloseTo(L.st[1]!.start + 1.5)
    r.undo.run()
    expect(store.takes('ps2.2').length).toBe(1)
    expect(store.take(take.id)?.trim).toEqual([0, 4.2])
    expect(store.split(take.id, 0.1)).toBeUndefined() // too near an edge
  })
})
