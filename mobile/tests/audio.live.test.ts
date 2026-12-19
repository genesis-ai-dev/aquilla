// Takes against a real local stack (never production): AQUILLA_LIVE_IDENTITY=http://127.0.0.1:9301
// AQUILLA_LIVE_SYNC=http://127.0.0.1:9302 AQUILLA_LIVE_TAKE=/path/to/a.m4a bun test tests/audio.live.test.ts.
// dev records a take on GEN 1:5 (a real m4a, uploaded the way the phone does it), the server has the take and its
// bytes; alice (another phone) sees it, approves it, and dev hears about her approval; dev's rename reaches the server.

import { beforeAll, describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { AudioStore, emptyAudio } from '../src/data/audio'
import { request, setFileUploader } from '../src/data/net'

const ID = process.env.AQUILLA_LIVE_IDENTITY
const SYNC = process.env.AQUILLA_LIVE_SYNC
const FILE = process.env.AQUILLA_LIVE_TAKE
const live = ID && SYNC && FILE ? describe : describe.skip

// The phone streams the file natively; here Bun reads it and PUTs it the same way
const useBunUploader = () => setFileUploader(async (url, path, contentType, authorization) => {
  try {
    const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': contentType, Authorization: authorization }, body: Bun.file(path) })
    return { status: r.status, body: await r.text() }
  } catch (e) {
    return { status: 0, body: String(e) }
  }
})

async function phone(user: string) {
  const server = new HttpServer(ID!, SYNC!, 'Local test server')
  await server.signIn(user, 'dev')
  const storage = new MemoryStorage()
  const { data, meId } = await server.downloadProject('dev-project', undefined, storage)
  const transport = server.transportFor('dev-project', data, storage)
  const store = new ProjectStore(data, meId, transport, storage)
  const audio = new AudioStore({ ...emptyAudio(), policy: { selfApprove: false, approvalsNeeded: 1 } }, meId, () => store.me.role, server.audioTransportFor('dev-project', transport, storage), storage)
  return { server, store, audio }
}

live('takes on the real sync worker', () => {
  beforeAll(useBunUploader)
  test('record, upload, attach; another person sees it and approves; a rename goes through', async () => {
    const dev = await phone('dev')
    const lineId = Object.keys(dev.store.project.lines).find((id) => id.endsWith('GEN 1:5'))!
    const fileId = lineId.split('|')[0]!
    const size = Bun.file(FILE!).size
    const { take } = dev.audio.keep(lineId, { file: FILE!, format: 'm4a', durationSec: 5.1, sizeBytes: size, peaks: [0.2, 0.5] })
    await dev.audio.sync()
    expect(dev.audio.status.waiting).toBe(0)
    expect(dev.audio.sendState(take.id)).toBe('sent')
    const url = dev.audio.take(take.id)!.url!
    expect(url).toStartWith('frontier-audio://audio-GEN_1_5-')

    // The server has the take on the line, playing, and its bytes
    const token = await dev.server.syncToken('dev-project', fileId)
    const read = await request<{ cells: Record<string, { attachments: Record<string, { url: string; recordedBy: string; durationMs: number }>; selectedAudioId: string | null }> }>(
      `${SYNC}/api/v1/projects/dev-project/files/${encodeURIComponent(fileId)}/audio-attachments`,
      { token },
    )
    const cell = read.data.cells['GEN 1:5']!
    const mine = Object.entries(cell.attachments).find(([, a]) => a.url === url)!
    expect(mine).toBeDefined()
    expect(mine[1].recordedBy).toBe('dev')
    expect(mine[1].durationMs).toBe(5100)
    expect(cell.selectedAudioId).toBe(mine[0])
    const source = dev.audio.source({ ...dev.audio.take(take.id)!, file: undefined })!
    expect(source).toContain('/audio/dev-project/')
    const bytes = await fetch(source)
    expect(bytes.status).toBe(200)
    expect((await bytes.arrayBuffer()).byteLength).toBe(size)

    // alice's phone reads it, plays it from the server, and approves it
    const alice = await phone('alice')
    await alice.audio.pull()
    const seen = alice.audio.playing(lineId)!
    expect(seen.by).toBe('dev')
    expect(alice.audio.source(seen)).toContain('?t=')
    expect(alice.audio.setApproved(seen.id, true)).toBe(true)
    await alice.audio.sync()
    expect(alice.audio.status.waiting).toBe(0)
    expect(alice.audio.status.failure).toBeUndefined()

    // dev hears about it
    await dev.audio.pull()
    expect(dev.audio.take(take.id)!.approvals.map((a) => a.by)).toContain('alice')
    expect(dev.audio.isApproved(dev.audio.take(take.id)!)).toBe(true)

    // dev renames it; alice sees the new name
    dev.audio.rename(take.id, `Phone take ${Date.now()}`)
    const name = dev.audio.take(take.id)!.name
    await dev.audio.sync()
    await alice.audio.pull()
    expect(alice.audio.playing(lineId)!.name).toBe(name)
  }, 90_000)
})
