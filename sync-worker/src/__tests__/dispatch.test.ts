// Tests for dispatchEvent.

import { describe, it, expect } from 'vitest'
import { dispatchEvent } from '../events/dispatch'
import { authorize } from '../events/authorize'
import { makeTestToken } from './helpers/auth'
import type { EventKind, RawEvent } from '../events/types'

const SECRET = 'test-secret'

async function makeToken(role = 500): Promise<string> {
  return makeTestToken(SECRET, { projectId: 'proj-a', fileId: 'file-x', role })
}

async function makeAuthorized<K extends EventKind>(kind: K, role = 500) {
  const payloads: Record<EventKind, unknown> = {
    'source.cell.create': { cellId: 'cell-1', value: 'x' },
    'source.cell.commit': { value: 'x' },
    'source.cell.delete': {},
    'source.cell.reorder': { anchorCellId: null },
    'source.cell.metadata.patch': { version: 1, metadata: {} },
    'source.cell.reanchor': { anchorCellId: null },
    'source.cell.visibility.set': { hidden: true },
    'source.cell.restore': {},
    'target.cell.create': { cellId: 'cell-1', value: 'x' },
    'target.cell.commit': { value: 'x' },
    'target.cell.delete': {},
    'target.cell.reorder': { anchorCellId: null },
    'cell.validate': { editEventId: 'evt-1' },
    'cell.unvalidate': { editEventId: 'evt-1' },
    'cell.waive': { ruleId: 'rule-1', reason: 'intentional' },
    'cell.unwaive': { ruleId: 'rule-1' },
    'cell.audio.attach': { audioId: 'audio-1.wav', url: 'frontier-audio://audio-1.wav', slot: 'recording' },
    'cell.audio.select': { audioId: 'audio-1.wav', slot: 'recording' },
    'cell.audio.remove': { audioId: 'audio-1.wav' },
    'cell.audio.validate': { audioId: 'audio-1.wav' },
    'cell.audio.unvalidate': { audioId: 'audio-1.wav' },
    'file.create': { name: 'Genesis', fileType: 'codex' },
    'file.rename': { name: 'Genesis (renamed)' },
    'file.delete': {},
    'file.restore': {},
    'file.revision': { revisionN: 1, parentRevisionN: null, artifactSha256: 'a'.repeat(64), stamp: 'docx@1', optionsHash: 'o', manifestR2Key: 'revisions/p/f/1.json', unitCount: 0, counts: { equal: 0, changed: 0, moved: 0, inserted: 0, deleted: 0 }, origin: 'import' },
    'cell.backtranslation.set': { btText: 'hello', targetEventId: 'evt-tgt-1', polished: false },
    'cell.gloss.set': { glossText: 'hello', targetEventId: 'evt-tgt-1' },
    'comment.create': { commentId: 'cmt-1', scope: { kind: 'project' }, body: 'hi', parentCommentId: null },
    'comment.edit': { commentId: 'cmt-1', body: 'updated' },
    'comment.delete': { commentId: 'cmt-1' },
    'comment.resolve': { commentId: 'cmt-1', resolved: true },
    'term.create': { conceptId: 'cpt-1', sourceTerm: 'grace', renderings: [], status: 'draft' },
    'term.update': { conceptId: 'cpt-1', sourceTerm: 'grace' },
    'term.delete': { conceptId: 'cpt-1' },
    'term.approve': { conceptId: 'cpt-1' },
    'term.reject': { conceptId: 'cpt-1', mode: 'delete' },
    'assignment.create': { assignmentId: 'as-1', scopeKind: 'books', scope: [{ fileId: 'file-x' }], scopeLabel: 'Genesis', assigneeUserId: 2 },
    'assignment.reassign': { assignmentId: 'as-1', assigneeUserId: 3 },
    'assignment.unassign': { assignmentId: 'as-1' },
    'project.link-source': { sourceProjectId: 'upstream-proj-1' },
    'cast.assign': { castName: 'Narrator' },
    'cell.label.set': { label: 'Pericope' },
    'cell.retime': { startMs: 0, endMs: 1000 },
    'cell.audio.rename': { audioId: 'audio-1.wav', label: 'Take 3' },
    'cell.audio.trim': { audioId: 'audio-1.wav', trimStartMs: 250, trimEndMs: 3000 },
    'cell.audio.gain': { audioId: 'audio-1.wav', gainDb: -3, fadeInMs: 300, fadeOutMs: null },
    'cell.audio.even': { audioId: 'audio-1.wav', evenTargetLufs: -16 },
    'cell.audio.place': { audioId: 'audio-1.wav', targetOffsetMs: -250 },
    'cell.audio.cut': { audioId: 'audio-1.wav', atMs: 1500, newAudioId: 'audio-2.wav' },
    'cell.audio.uncut': { audioId: 'audio-1.wav', pieceAudioId: 'audio-2.wav', trimStartMs: null, trimEndMs: null },
    'cell.link.set': {
      kind: 'text-audio',
      toFileId: 'file-audio-cues',
      toCellId: 'cue-1',
      linked: true,
      origin: 'auto',
      confidence: 0.92,
    },
    'cell.attachment.add': {
      attachmentId: 'att-1',
      objectName: 'att-1.png',
      name: 'layout.png',
      mimeType: 'image/png',
      sizeBytes: 2048,
    },
    'cell.attachment.remove': { attachmentId: 'att-1' },
    'cell.audio.measure': { audioId: 'audio-1.wav', durationMs: 1000 },
    'cell.lane.retime': { subtitleStartMs: 0, subtitleEndMs: 1000 },
    'file.video.set': { coreMediaUrl: 'https://cdn/v.mp4' },
    'file.timing.set': { timingMode: 'audioFirst' },
    'file.delivers.set': { delivers: 'text_and_audio' },
    'file.references.set': { references: ['other-file'] },
    'file.timebase.set': { timebase: { fromFps: '24', toFps: '23.976', scale: 1.001 } },
    'file.corpus.set': { corpusMarker: 'Treasure Hunt Bible' },
    'file.extension.set': { extension: { kind: 'reference', tags: ['uw'] } },
    'file.reorder': { sortIndex: 1024 },
    'file.track.set': { trackId: 'source-subtitles', patch: { name: 'Captions' } },
    'file.milestone.set': {
      milestoneId: 'ms-1', name: 'The storm', startCellId: 'cell-1', endCellId: 'cell-2',
    },
    'file.milestone.remove': { milestoneId: 'ms-1' },
    'source.cell.mirror': {
      value: 'x',
      upstream: { projectId: 'proj-up', cellId: 'cell-1', eventId: 'evt-up-1', seq: 1, side: 'source', contentHash: 'abc' },
    },
    'file.mirror': {
      fileId: 'file-x',
      name: 'Genesis',
      upstream: { projectId: 'proj-up', eventId: 'evt-up-1', seq: 1 },
    },
    'link.cursor.advance': { upstreamProjectId: 'proj-up', fromSeq: 0, toSeq: 1, cellCount: 1 },
    'target.cell.repin': { sourceEventId: 'evt-src-1', expectedTargetEventId: 'evt-tgt-1' },
  }

  const raw = {
    id: 'evt-00000000-0000-7000-0000-000000000001',
    schemaVersion: 1,
    kind,
    projectId: 'proj-a',
    fileId: 'file-x',
    cellId: kind === 'file.create' || kind === 'file.rename' || kind === 'file.delete' || kind === 'file.restore' || kind === 'file.revision' || kind === 'file.corpus.set' || kind === 'file.extension.set' || kind === 'file.reorder' ? undefined : 'cell-1',
    parentId: null,
    author: 'alice',
    payload: payloads[kind],
    clientTs: 1000,
  } as unknown as RawEvent<K>

  const token = await makeToken(role)
  const authResult = await authorize(token, raw, SECRET)
  if (!authResult.ok) {
    throw new Error(`authorize failed for kind ${kind}: ${authResult.reason}`)
  }
  return authResult.event
}

function makeNoOpD1(): AquillaDb {
  function makePrepared(sql: string) {
    let boundArgs: unknown[] = []
    const stmt = {
      bind(...args: unknown[]) { boundArgs = args; return this },
      async first() { return null },
      async all() { return { results: [], success: true, meta: {} } },
      async run() { return { success: true, meta: {} } },
      raw: async () => [],
    } as unknown as AquillaStatement
    ;(stmt as any).__sql = sql
    ;(stmt as any).__getArgs = () => boundArgs
    return stmt
  }
  return {
    prepare: makePrepared,
    async batch(ss: AquillaStatement[]) {
      return ss.map(() => ({ success: true, results: [], meta: {} }))
    },
    dump: async () => new ArrayBuffer(0),
    exec: async () => ({ count: 0, duration: 0 }),
  } as unknown as AquillaDb
}

describe('dispatchEvent', () => {
  it('target.cell.create routes to the cell handler, returns events INSERT + cells UPSERT', async () => {
    const authed = await makeAuthorized('target.cell.create', 400)
    const outcome = dispatchEvent(makeNoOpD1(), authed, 9999, { serverSeq: 1, updateProjection: true })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) throw new Error('unreachable')
    // 1 events INSERT
    // + 1 blank-target bridge (AQU-1615; inserts only when the project has no target lane)
    // + 1 grant for that bridge as a project's first lane (AQU-2355; selects
    //   nothing once the project has a target lane)
    // + 1 chain-claim INSERT (AD-2 atomic arbitration)
    // + 1 cells UPSERT + 1 files-counter recompute = 6
    // (Postgres auto-maintains FTS via the value_tsv generated column).
    expect(outcome.result.stmts.length).toBe(6)
    expect(outcome.result.dirtyTables).toContain('events')
    expect(outcome.result.dirtyTables).toContain('cells')
    expect(outcome.result.dirtyTables).toContain('files')
  })

  it('cell.validate routes to the cell handler with validator UPSERT + validated recompute + endorsement_count recompute', async () => {
    const authed = await makeAuthorized('cell.validate', 300)
    const outcome = dispatchEvent(makeNoOpD1(), authed, 9999, { serverSeq: 2, updateProjection: true })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) throw new Error('unreachable')
    // 1 events INSERT + 1 validator UPSERT + 1 ai_drafted clear (AQU-292)
    // + 1 validated recompute + 1 reviewLanes clear (sidebar re-import)
    // + 1 endorsement_count recompute (AD-14 pass 1)
    // + 1 files-counter recompute (approved_count moves) = 7
    expect(outcome.result.stmts.length).toBe(7)
    expect(outcome.result.dirtyTables).toContain('cell_validators')
    expect(outcome.result.dirtyTables).toContain('files')
  })

  it('updateProjection=false produces only the events INSERT (AD-2 stale sibling)', async () => {
    const authed = await makeAuthorized('target.cell.commit', 400)
    const outcome = dispatchEvent(makeNoOpD1(), authed, 9999, { serverSeq: 3, updateProjection: false })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) throw new Error('unreachable')
    expect(outcome.result.stmts.length).toBe(1)
    expect(outcome.result.dirtyTables).toEqual(['events'])
  })

  it('file.create routes to the file handler', async () => {
    const authed = await makeAuthorized('file.create', 500)
    const outcome = dispatchEvent(makeNoOpD1(), authed, 9999, { serverSeq: 4, updateProjection: true })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) throw new Error('unreachable')
    expect(outcome.result.stmts.length).toBe(2) // events INSERT + files UPSERT
    expect(outcome.result.dirtyTables).toContain('files')
  })

  it('file.rename routes to the file handler, returns events INSERT + files UPDATE', async () => {
    // CONTRIBUTOR (400) — label cleanup is normal editing flow, not structural.
    const authed = await makeAuthorized('file.rename', 400)
    const outcome = dispatchEvent(makeNoOpD1(), authed, 9999, { serverSeq: 5, updateProjection: true })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) throw new Error('unreachable')
    expect(outcome.result.stmts.length).toBe(2) // events INSERT + files UPDATE
    expect(outcome.result.dirtyTables).toContain('events')
    expect(outcome.result.dirtyTables).toContain('files')
  })

  it('source.* kinds route to the cell handler (with side=source projection)', async () => {
    const authed = await makeAuthorized('source.cell.create', 500)
    const outcome = dispatchEvent(makeNoOpD1(), authed, 9999, { serverSeq: 6, updateProjection: true })
    expect(outcome.ok).toBe(true)
  })
})
