// Recording files on the phone (independent review, Dec 14): Undo on Keep and Delete left the take's file on the phone
// for ever. Now the file goes once the Undo window ends (if nothing uses it then), and the recorder's unused files are
// swept when the project opens.

import { describe, expect, test } from 'bun:test'
import { makeSampleProject } from '../src/data/sample'
import { makeSampleAudio } from '../src/data/sampleAudio'
import { AudioStore, isRecorderFile, type NewRecording } from '../src/data/audio'
import { MemoryStorage } from '../src/data/storage'
import { SampleAudioTransport, SampleTransport } from '../src/data/transport'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const WINDOW = 40

function setup() {
  const connection = new SampleTransport(makeSampleProject(1_000_000), { latencyMs: 1 })
  connection.setOnline(false)
  const transport = new SampleAudioTransport(connection, { latencyMs: 1 })
  const deleted: string[] = []
  const store = new AudioStore(makeSampleAudio('/takes', 1_000_000), 'alice', () => 'maintainer', transport, new MemoryStorage(), {
    deleteFile: (f) => deleted.push(f),
    fileUndoWindowMs: WINDOW,
  })
  return { store, deleted }
}

const rec = (file: string): NewRecording => ({ file, format: 'wav', durationSec: 3, sizeBytes: 1000, peaks: [0.2, 0.4] })

describe('recording files', () => {
  test('Undo on Keep deletes the file once the window ends', async () => {
    const { store, deleted } = setup()
    const { undo } = store.keep('ps1.5', rec('/takes/p1/rec-a1.wav'))
    undo.run()
    expect(deleted).toEqual([])
    await wait(WINDOW + 30)
    expect(deleted).toEqual(['/takes/p1/rec-a1.wav'])
    store.dispose()
  })

  test('Delete keeps the file through the window; Undo inside it keeps it for good', async () => {
    const { store, deleted } = setup()
    const { take } = store.keep('ps1.5', rec('/takes/p1/rec-b2.wav'))
    const undo = store.remove(take.id)!
    await wait(WINDOW / 4)
    undo.run()
    await wait(WINDOW + 30)
    expect(deleted).toEqual([])
    expect(store.take(take.id)?.file).toBe('/takes/p1/rec-b2.wav')
    store.dispose()
  })

  test('Delete with no Undo deletes the file after the window', async () => {
    const { store, deleted } = setup()
    const { take } = store.keep('ps1.5', rec('/takes/p1/rec-c3.wav'))
    store.remove(take.id)
    await wait(WINDOW + 30)
    expect(deleted).toEqual(['/takes/p1/rec-c3.wav'])
    store.dispose()
  })

  test('closing the project deletes what is waiting out its window', () => {
    const { store, deleted } = setup()
    const { take } = store.keep('ps1.5', rec('/takes/p1/rec-d4.wav'))
    store.remove(take.id)
    store.dispose()
    expect(deleted).toEqual(['/takes/p1/rec-d4.wav'])
  })

  test('the sweep deletes only the recorder’s unused files', () => {
    const { store, deleted } = setup()
    store.keep('ps1.5', rec('/takes/p1/rec-used.wav'))
    const n = store.sweepFiles(['/takes/p1/rec-used.wav', '/takes/p1/rec-gone1.aac', '/takes/p1/sample-ps1.1.m4a', '/takes/p1/import-x.mp3'])
    expect(n).toBe(1)
    expect(deleted).toEqual(['/takes/p1/rec-gone1.aac'])
    store.dispose()
  })

  test('recorder files are told apart by name', () => {
    expect(isRecorderFile('/data/takes/p/rec-m1x2.wav')).toBe(true)
    expect(isRecorderFile('/data/takes/p/rec-m1x2.aac')).toBe(true)
    expect(isRecorderFile('/data/takes/sample-ps1.1.m4a')).toBe(false)
  })
})
