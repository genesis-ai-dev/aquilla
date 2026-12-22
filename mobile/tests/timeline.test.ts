// Area 6 tests (bun test): laying lines out on the clock, the clock playing what is under it, and the timeline's
// edits in the audio store (move, trim in place, split, each with undo).

import { describe, expect, test } from 'bun:test'
import { makeSampleProject } from '../src/data/sample'
import { makeSampleAudio } from '../src/data/sampleAudio'
import { AudioStore, evenOutDb, playEdits } from '../src/data/audio'
import { MemoryStorage } from '../src/data/storage'
import { SampleAudioTransport, SampleTransport } from '../src/data/transport'
import { buildModel, clipAt, filmAt, layout, MediaClock, stretchAt, voiceAt, type TLine } from '../src/data/timeline'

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

describe('round 4: the English track, free clips, the mix, even out', () => {
  const opts = (store: AudioStore) => ({ targetName: 'Orrin', sourceName: 'English', approved: (t: Parameters<AudioStore['isApproved']>[0]) => store.isApproved(t), peaksFor: (t: { peaks: number[]; durationSec: number }) => ({ peaks: t.peaks, perSec: t.peaks.length / t.durationSec }), hidden: [] as string[], snap: true, colors: {} })

  test('Psalms 2 has four tracks: Lines, Orrin, English, Film pictures; hiding one leaves it out', () => {
    const { store, lines } = setup()
    const L = layout(lines('ps2'), store, 'original', 68)
    expect(L.st[0]!.src?.at).toBe(L.st[0]!.start)
    const m = buildModel(L, { ...opts(store), film: { thumbs: '/x.jpg', thumbEvery: 2, thumbCount: 34 } })
    expect(m.rows.map((r) => r.id)).toEqual(['lines', 'dub', 'src', 'film'])
    expect(m.clips.filter((c) => c.row === 'src').every((c) => c.style === 'source')).toBe(true)
    const hidden = buildModel(L, { ...opts(store), hidden: ['src'] })
    expect(hidden.rows.map((r) => r.id)).toEqual(['lines', 'dub'])
  })

  test('one voice at a time: the translation where it has a clip, else the original; mute and solo decide', () => {
    const { store, lines } = setup()
    const L = layout(lines('ps2'), store, 'original', 68)
    const on = { mute: false, solo: false, volume: 100, hidden: false }
    const at = L.st[0]!.start + 0.5
    expect(voiceAt(L, at, { dub: on, src: on })?.clip.take.track).toBe('main')
    expect(voiceAt(L, at, { dub: { ...on, mute: true }, src: on })?.clip.take.track).toBe('source')
    expect(voiceAt(L, at, { dub: on, src: { ...on, solo: true } })?.clip.take.track).toBe('source')
    const empty = L.st[5]!.start + 0.5 // ps2.6 has no recording: the original is heard
    expect(voiceAt(L, empty, { dub: on, src: on })?.clip.take.track).toBe('source')
    expect(voiceAt(L, at, { dub: { ...on, volume: 50 }, src: on })?.gainDb).toBeCloseTo(-6.02, 1)
  })

  test('Unlink makes a free clip that stays put and counts for no line; Link ties it to the line under it', () => {
    const { store, lines } = setup()
    const L = layout(lines('ps2'), store, 'original', 68)
    const c = L.st[2]!.clips[0]!
    const undo = store.unlink(c.take.id, c.at)!
    expect(store.playing('ps2.3')).toBeUndefined()
    const L2 = layout(lines('ps2'), store, 'original', 68)
    expect(L2.free).toHaveLength(1)
    expect(L2.free[0]!.at).toBeCloseTo(c.at)
    expect(clipAt(L2, c.at + 0.1)?.take.id).toBe(c.take.id) // it still plays where it sits
    const m = buildModel(L2, opts(store))
    expect(m.clips.find((x) => x.id === c.take.id)?.style).toBe('free')
    expect(m.clips.find((x) => x.lineId === 'ps2.3' && x.style === 'empty')).toBeDefined()
    undo.run()
    expect(store.playing('ps2.3')?.id).toBe(c.take.id)
    // link it to the next line instead: it plays there, unapproved
    store.unlink(c.take.id, c.at)
    store.setFreePlace(c.take.id, L.st[3]!.start + 0.2)
    const back = store.link(c.take.id, 'ps2.4', 0.2)!
    expect(store.playing('ps2.4')?.id).toBe(c.take.id)
    expect(store.take(c.take.id)?.approvals).toEqual([])
    expect(store.takes('ps2.3')).toHaveLength(0)
    back.run()
    expect(store.take(c.take.id)?.free).toBeDefined()
    expect(store.playing('ps2.4')).toBeUndefined()
  })

  test('even out sets a change per take on top of its own volume, keeps approvals, and Clear removes it', () => {
    const { store } = setup()
    const t = store.playing('ps2.2')!
    const approvals = t.approvals.length
    const r = store.evenOut([t.id], -14)!
    expect(r.changed).toBe(1)
    expect(store.take(t.id)?.evenedDb).toBe(evenOutDb(t, -14) || undefined)
    expect(store.take(t.id)?.approvals.length).toBe(approvals)
    expect(playEdits({ ...store.take(t.id)!, gainDb: 3 }).gainDb).toBe(3 + (store.take(t.id)!.evenedDb ?? 0))
    store.clearEvenOut([t.id])
    expect(store.take(t.id)?.evenedDb).toBeUndefined()
    expect(store.mix('dub').volume).toBe(100)
    store.setMix('dub', { volume: 40 })
    expect(store.mix('dub')).toEqual({ mute: false, solo: false, volume: 40, hidden: false })
  })
})

describe('the Library (area 7)', () => {
  test('a placed recording plays on a line with no approved take, unapproved; the line’s other takes stay', () => {
    const { store } = setup()
    expect(store.usesOf('lib-ps1.1').map((t) => t.lineId)).toEqual(['ps1.1'])
    const before = store.takes('ps1.3').length // one take, not approved
    const r = store.placeFromLibrary('lib-ps1.3b', 'ps1.3', false)!
    expect(store.playing('ps1.3')?.id).toBe(r.take.id)
    expect(r.take.approvals).toEqual([])
    expect(r.take.libraryId).toBe('lib-ps1.3b')
    expect(store.takes('ps1.3')).toHaveLength(before + 1)
    expect(store.usesOf('lib-ps1.3b')).toHaveLength(1)
    r.undo.run()
    expect(store.takes('ps1.3')).toHaveLength(before)
    expect(store.usesOf('lib-ps1.3b')).toHaveLength(0)
  })

  test('on a line with an approved take, "add it as another take" leaves the approved one playing', () => {
    const { store } = setup()
    const approved = store.playing('ps1.1')!
    expect(store.isApproved(approved)).toBe(true)
    store.placeFromLibrary('lib-ps2.6', 'ps1.1', false)
    expect(store.playing('ps1.1')?.id).toBe(approved.id)
    const r = store.placeFromLibrary('lib-ps2.6', 'ps1.1', true)!
    expect(store.playing('ps1.1')?.id).toBe(r.take.id)
  })

  test('adding, renaming and deleting keep lines’ takes', () => {
    const { store } = setup()
    const added = store.addToLibrary({ file: '/takes/x.m4a', format: 'm4a', durationSec: 2, sizeBytes: 9000, peaks: [0.5] }, 'Recording, Dec 9')!
    expect(store.library.recordings[0]!.id).toBe(added.recording.id)
    store.renameLibrary(added.recording.id, 'Psalms 1:5, new')
    expect(store.libraryRecording(added.recording.id)?.name).toBe('Psalms 1:5, new')
    const undo = store.deleteFromLibrary('lib-ps1.1')!
    expect(store.libraryRecording('lib-ps1.1')).toBeUndefined()
    expect(store.usesOf('lib-ps1.1')).toHaveLength(1) // the line keeps its take
    undo.run()
    expect(store.libraryRecording('lib-ps1.1')).toBeDefined()
  })
})
