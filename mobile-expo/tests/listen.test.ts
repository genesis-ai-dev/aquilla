// Listen's queue (bun test): playing a chapter line after line, skipping lines with nothing, Repeat line,
// ⏮'s lead-in, and "Approve, play next" with Undo (q205). The native player is a fake that ends on demand.

import { describe, expect, test } from 'bun:test'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { makeSampleAudio } from '../src/data/sampleAudio'
import { AudioStore } from '../src/data/audio'
import { approveButton, ListenQueue, listenKey, recordingWords, type PlayerLike } from '../src/data/listen'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { SampleAudioTransport, SampleTransport } from '../src/data/transport'

class FakePlayer implements PlayerLike {
  state = { key: undefined as string | undefined, isPlaying: false, position: 0, from: 0, to: 0 }
  onEnd: (() => void) | undefined
  played: string[] = []
  async play(req: { key: string; from: number; to: number }, onEnd?: () => void) {
    this.state = { key: req.key, isPlaying: true, position: req.from, from: req.from, to: req.to }
    this.onEnd = onEnd
    this.played.push(req.key)
    return true
  }
  pause() { this.state.isPlaying = false }
  resume() { this.state.isPlaying = true }
  seek(s: number) { this.state.position = s }
  stop() { this.state = { ...this.state, key: undefined, isPlaying: false } }
  setRate() {}
  get() { return this.state }
  finish() { this.state.isPlaying = false; const e = this.onEnd; this.onEnd = undefined; e?.() }
}

const tick = () => new Promise((r) => setTimeout(r, 5))

function setup() {
  const data = makeSampleProject(1_000_000)
  const connection = new SampleTransport(data, { latencyMs: 1 })
  const storage = new MemoryStorage()
  const project = new ProjectStore(data, SAMPLE_ME, connection, storage)
  const audio = new AudioStore(makeSampleAudio('/takes', 1_000_000), SAMPLE_ME, () => project.me.role, new SampleAudioTransport(connection, { latencyMs: 1 }), storage)
  const fake = new FakePlayer()
  const said: string[] = []
  const q = new ListenQueue(project, audio, fake, (t) => said.push(t))
  return { project, audio, fake, q, said }
}

describe('Listen', () => {
  test('plays the chapter line after line and stops after the last recorded line when skipping empty lines', async () => {
    const { q, fake, said } = setup()
    await q.play('ps1.1', { playOn: true })
    for (const id of ['ps1.2', 'ps1.3', 'ps1.4']) {
      fake.finish()
      await tick()
      expect(fake.state.key).toBe(listenKey(id))
    }
    fake.finish()
    await tick()
    expect(said.at(-1)).toBe('That was the last line of the chapter.')
  })

  test('with skipping off, playing stops on the first line with nothing so it can be recorded', async () => {
    const { q, fake, audio } = setup()
    audio.setSettings({ skipEmpty: false })
    await q.play('ps1.4', { playOn: true })
    fake.finish()
    await tick()
    expect(q.get().lineId).toBe('ps1.5')
    expect(fake.played.at(-1)).toBe(listenKey('ps1.4'))
  })

  test('a card play is one line only; Repeat line plays it again', async () => {
    const { q, fake } = setup()
    await q.play('ps1.2', { playOn: false })
    fake.finish()
    await tick()
    expect(fake.played).toEqual([listenKey('ps1.2')])
    q.setRepeat(true)
    await q.play('ps1.2')
    fake.finish()
    await tick()
    expect(fake.played.at(-1)).toBe(listenKey('ps1.2'))
    expect(fake.played.length).toBe(3)
  })

  test('⏮ goes back to the line start after 1.5 s, else to the line before', async () => {
    const { q, fake } = setup()
    await q.play('ps1.3')
    fake.state.position = 3
    q.prev()
    expect(fake.state.position).toBe(0)
    expect(q.get().lineId).toBe('ps1.3')
    q.prev()
    await tick()
    expect(q.get().lineId).toBe('ps1.2')
    expect(fake.state.key).toBe(listenKey('ps1.2'))
  })

  test('Approve, play next approves, plays the next line, and Undo comes back', async () => {
    const { q, audio, fake } = setup()
    q.open('ps1.3')
    expect(approveButton(audio, audio.playing('ps1.3'), true).label).toBe('Approve, play next')
    const r = q.approve('ps1.3')!
    await tick()
    expect(r.movedOn).toBe(true)
    expect(audio.approvedByMe(audio.playing('ps1.3')!)).toBe(true)
    expect(fake.state.key).toBe(listenKey('ps1.4'))
    r.undo()
    expect(audio.approvedByMe(audio.playing('ps1.3')!)).toBe(false)
    expect(q.get().lineId).toBe('ps1.3')
  })

  test('the button says what it does for each person and state', () => {
    const { audio, project } = setup()
    const approvedByCarol = audio.playing('ps1.1')!
    expect(approveButton(audio, approvedByCarol, true).label).toBe('Add my approval, play next')
    audio.setSettings({ approveThenNext: false })
    expect(approveButton(audio, approvedByCarol, true).label).toBe('Add my approval')
    audio.setApproved(approvedByCarol.id, true)
    expect(approveButton(audio, approvedByCarol, true).kind).toBe('remove')
    expect(approveButton(audio, undefined, true).kind).toBe('record')
    project.actAs('vera')
    expect(approveButton(audio, approvedByCarol, true).label).toBe('Only Reviewers and up approve')
    expect(recordingWords(audio, approvedByCarol, (id) => id).words).toBe('Approved by carol and you')
  })
})
