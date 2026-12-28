// A long take against a real local stack (never production), the way the phone sends it: over 16 MB it goes up in
// parts (multipart create / part / complete), resuming after a dropped part, and the server has every byte.
// AQUILLA_LIVE_IDENTITY=http://127.0.0.1:9301 AQUILLA_LIVE_SYNC=http://127.0.0.1:9302 AQUILLA_LIVE_LONG=/path/long.wav

import { afterAll, describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { AudioStore, emptyAudio } from '../src/data/audio'
import { setFilePartUploader, setProbeUrl } from '../src/data/net'

const ID = process.env.AQUILLA_LIVE_IDENTITY
const SYNC = process.env.AQUILLA_LIVE_SYNC
const FILE = process.env.AQUILLA_LIVE_LONG
const live = ID && SYNC && FILE ? describe : describe.skip

live('a long take on the real sync worker', () => {
  afterAll(() => {
    setFilePartUploader(undefined)
    setProbeUrl(undefined)
  })
  test('goes up in parts, carries on after a dropped part, and every byte arrives', async () => {
    let dropOnce = 1
    const sentOffsets: number[] = []
    setFilePartUploader(async ({ url, path, offset, length, contentType, authorization }) => {
      if (offset > 0 && dropOnce-- > 0) return { status: 0, body: 'dropped' }
      // As the phone does: a fixed-length body (a streamed one without a length upsets the local worker)
      try {
        const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': contentType, Authorization: authorization }, body: await Bun.file(path).slice(offset, offset + length).arrayBuffer() })
        if (r.ok) sentOffsets.push(offset)
        return { status: r.status, body: await r.text() }
      } catch (e) {
        return { status: 0, body: String(e) }
      }
    })
    setProbeUrl(`${SYNC}/health`)
    const server = new HttpServer(ID!, SYNC!, 'Local test server')
    await server.signIn('dev', 'dev')
    const storage = new MemoryStorage()
    const { data, meId } = await server.downloadProject('dev-project', undefined, storage)
    const transport = server.transportFor('dev-project', data, storage)
    const store = new ProjectStore(data, meId, transport, storage)
    const audio = new AudioStore({ ...emptyAudio(), policy: { selfApprove: false, approvalsNeeded: 1 } }, meId, () => store.me.role, server.audioTransportFor('dev-project', transport, storage), storage)
    const lineId = Object.keys(store.project.lines).find((id) => id.endsWith('GEN 1:6'))!
    const size = Bun.file(FILE!).size
    const { take } = audio.keep(lineId, { file: FILE!, format: 'wav', durationSec: 437, sizeBytes: size, peaks: [0.2] })
    await audio.sync()
    expect(audio.sendState(take.id)).toBe('phone')
    expect(await (transport as unknown as { recheck(): Promise<boolean> }).recheck()).toBe(true)
    await audio.sync()
    expect(audio.status.failure).toBeUndefined()
    expect(audio.sendState(take.id)).toBe('sent')
    // Part 1 once, never again; then the rest
    expect(sentOffsets.filter((o) => o === 0)).toHaveLength(1)
    const source = audio.source({ ...audio.take(take.id)!, file: undefined })!
    const bytes = await fetch(source)
    expect(bytes.status).toBe(200)
    expect((await bytes.arrayBuffer()).byteLength).toBe(size)
    store.dispose()
    audio.dispose()
  }, 120_000)
})
