// AQU-2266: a LangQuest version is one take whose pieces are its cards, each
// its own recording with no trims. The read says where each card plays
// (`cardTs`) and points the slot at the first — also after a card was cut and
// its first part deleted, or replaced by a new recording.
import { describe, it, expect } from 'vitest'
import { buildEventProjectionStmts, type PersistedEvent } from '../events/event-projection'
import { makeTestDb } from './helpers/pg-test-db'
import { makeTestToken } from './helpers/auth'
import { handleCellAudioReadRequest } from '../events/cell-audio-read-route'
import type { EventKind } from '../events/types'

const SECRET = 'card-order-secret'
const [A, B, C] = ['lq-cell1-t1-zz', 'lq-cell1-t1-mm', 'lq-cell1-t1-aa']

async function setup() {
  const { db } = await makeTestDb()
  let seq = 0
  const project = async (kind: EventKind, payload: unknown) => {
    seq += 1
    const stmts: AquillaStatement[] = []
    buildEventProjectionStmts(db, {
      id: `evt-${seq}`, schemaVersion: 1, projectId: 'p', fileId: 'f', cellId: 'cell-1', parentId: null,
      kind, author: 'sam', payload, clientTs: seq, serverTs: 1000 + seq, serverSeq: seq,
    } as PersistedEvent, stmts)
    await db.batch(stmts)
  }
  const attach = (audioId: string, more: object = {}) => project('cell.audio.attach', {
    audioId, url: `frontier-audio://${audioId}.wav`, slot: 'recording', durationMs: 5000, ...(audioId === A ? {} : { pieceOf: A }), ...more,
  })
  const read = async () => {
    const res = await handleCellAudioReadRequest(new Request('https://x/api/v1/projects/p/files/f/audio-attachments', {
      headers: { authorization: `Bearer ${await makeTestToken(SECRET, { projectId: 'p', fileId: 'f' })}` },
    }), { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET } as never)
    const { cells } = (await res!.json()) as { cells: Record<string, { selectedAudioId: string; attachments: Record<string, { cardTs?: number; trimStartMs: number | null }> }> }
    const { attachments, selectedAudioId } = cells['cell-1']
    const order = Object.entries(attachments)
      .sort(([, a], [, b]) => a.cardTs! - b.cardTs! || (a.trimStartMs ?? 0) - (b.trimStartMs ?? 0)).map(([id]) => id)
    return { attachments, selectedAudioId, order }
  }
  for (const id of [A, B, C]) await attach(id)
  return { project, attach, read }
}

describe("a LangQuest version's cards", () => {
  it('come in the order they were stored, the first the slot\'s own, whatever is trimmed', async () => {
    const { project, read } = await setup()
    await project('cell.audio.trim', { audioId: A, trimStartMs: 900, trimEndMs: null })
    expect(await read()).toMatchObject({ order: [A, B, C], selectedAudioId: A })
  })

  it('a card cut in two, its first part deleted, keeps its place', async () => {
    const { project, read } = await setup()
    await project('cell.audio.cut', { audioId: A, newAudioId: 'audio-cell-1-9-cut.wav', atMs: 2000 })
    expect((await read()).order).toEqual([A, 'audio-cell-1-9-cut.wav', B, C])
    await project('cell.audio.remove', { audioId: A })
    expect(await read()).toMatchObject({ order: ['audio-cell-1-9-cut.wav', B, C], selectedAudioId: 'audio-cell-1-9-cut.wav' })
  })

  it('a card replaced by a new recording, twice, keeps its place', async () => {
    const { project, attach, read } = await setup()
    await attach('audio-cell-1-9-clean.wav', { referenceAudioId: B })
    await project('cell.audio.remove', { audioId: B })
    await attach('audio-cell-1-10-again.wav', { referenceAudioId: 'audio-cell-1-9-clean.wav' })
    await project('cell.audio.remove', { audioId: 'audio-cell-1-9-clean.wav' })
    expect(await read()).toMatchObject({ order: [A, 'audio-cell-1-10-again.wav', C], selectedAudioId: A })
  })

  it('a new version made from one made from the cards keeps their order, a trimmed head or not', async () => {
    const { attach, read } = await setup()
    const from = async (prefix: string, refs: string[], trimFirst: object) => {
      const ids = refs.map((_, i) => `${prefix}-cell-1-${i}.wav`)
      for (const [i, id] of ids.entries()) {
        await attach(id, { referenceAudioId: refs[i], pieceOf: i === 0 ? undefined : ids[0], ...(i === 0 ? trimFirst : {}) })
      }
      return ids
    }
    const cleaned = await from('dn-audio', [A, B, C], { trimStartMs: 900 })
    const voiced = await from('vc-1-audio', cleaned, { trimStartMs: 900 })
    const { attachments } = await read()
    expect(voiced.map((id) => typeof attachments[id].cardTs)).toEqual(['number', 'number', 'number'])
    expect([...voiced].sort((a, b) => attachments[a].cardTs! - attachments[b].cardTs!)).toEqual(voiced)
  })

  it('no other take carries a card\'s place', async () => {
    const { project, read } = await setup()
    await project('cell.audio.attach', { audioId: 'audio-cell-1-1-own.wav', url: 'frontier-audio://audio-cell-1-1-own.wav', slot: 'recording', durationMs: 5000 })
    await project('cell.audio.cut', { audioId: 'audio-cell-1-1-own.wav', newAudioId: 'audio-cell-1-2-cut.wav', atMs: 2000 })
    const { attachments } = await read()
    expect(attachments['audio-cell-1-1-own.wav']).not.toHaveProperty('cardTs')
    expect(attachments['audio-cell-1-2-cut.wav']).not.toHaveProperty('cardTs')
  })
})
