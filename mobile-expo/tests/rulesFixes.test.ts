// Review fixes: the phone follows the project's validation rules as the server checks them (finding 5) and reads my
// role and the project's floors again on open and with each pull (finding 14).

import { afterAll, describe, expect, test } from 'bun:test'
import { can } from '../src/data/permissions'
import { HttpServer, rulesFrom } from '../src/data/httpServer'
import { setFetcher } from '../src/data/net'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { AudioStore, emptyAudio } from '../src/data/audio'
import { SampleAudioTransport, SampleTransport } from '../src/data/transport'
import type { Line, ProjectData, Role } from '../src/data/types'

const line = (target: string, author = 'alice'): Line =>
  ({ id: 'l1', chapterId: 'c', kind: 'verse', verse: 1, source: 's', target, isAiDraft: false, validations: [], comments: [], commentsResolved: false, history: target ? [{ id: 'v1', text: target, author, at: 1 }] : [], isHidden: false, rev: 1 }) as Line

function project(role: Role, policy: ProjectData['policy'] = {}, author = 'alice'): ProjectData {
  return {
    id: 'p1',
    name: 'P',
    people: [{ id: 'dev', name: 'dev', role }],
    files: { f1: { id: 'f1', book: 'Genesis', targetBook: 'Genesis', sourceLanguage: 'en', targetLanguage: 'es', chapterIds: ['c'], sizeBytes: 1 } },
    chapters: { c: { id: 'c', fileId: 'f1', number: 1, title: 'Genesis 1', targetTitle: 'Genesis 1', lineIds: ['l1'] } },
    lines: { l1: line('words', author) },
    otherBibles: [],
    policy,
  } as ProjectData
}
const storeFor = (data: ProjectData) => {
  const t = new SampleTransport(data, { latencyMs: 1 })
  t.setOnline(false)
  return new ProjectStore(data, 'dev', t, new MemoryStorage())
}

afterAll(() => setFetcher((url, init) => fetch(url, init) as never))

describe('validation rules (finding 5)', () => {
  test('the project’s validation floor', () => {
    expect(can('reviewer', 'validate', {})).toBe(true)
    expect(can('reviewer', 'validate', { validationRoleFloor: 'project_lead' })).toBe(false)
    expect(can('project_lead', 'validate', { validationRoleFloor: 'project_lead' })).toBe(true)
  })

  test('named validators', () => {
    expect(can('maintainer', 'validate', { validationNamedUsers: ['alice'] }, 'dev')).toBe(false)
    expect(can('reviewer', 'validate', { validationNamedUsers: ['dev'] }, 'dev')).toBe(true)
    expect(can('reviewer', 'validate', { validationNamedUsers: [] }, 'dev')).toBe(true)
    const r = storeFor(project('maintainer', { validationNamedUsers: ['alice'] })).validate(['l1'])
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toMatch(/named validators/)
  })

  test('validating my own text when the project doesn’t allow it', () => {
    const store = storeFor(project('contributor', { allowSelfValidation: false }, 'dev'))
    const r = store.validate(['l1'])
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toMatch(/someone else/)
    // Someone else's text: fine; and my own edit makes it mine
    const other = storeFor(project('contributor', { allowSelfValidation: false }, 'alice'))
    other.editTarget('l1', 'my words')
    expect(other.validate(['l1']).ok).toBe(false)
    expect(storeFor(project('contributor', { allowSelfValidation: false }, 'alice')).validate(['l1']).ok).toBe(true)
    // Unset = allowed, as the server reads it
    expect(storeFor(project('contributor', {}, 'dev')).validate(['l1']).ok).toBe(true)
  })

  test('recordings: floor, named approvers and my own takes, from the audio keys only', () => {
    const conn = new SampleTransport(project('reviewer'), { latencyMs: 1 })
    let role: Role = 'reviewer'
    const audio = new AudioStore(emptyAudio(), 'dev', () => role, new SampleAudioTransport(conn, { latencyMs: 1 }), new MemoryStorage())
    const rec = { file: '/t/a.m4a', format: 'm4a' as const, durationSec: 2, sizeBytes: 10, peaks: [0.1] }
    audio.setPolicy(rulesFrom({}, { allowSelfValidationAudio: false, allowSelfValidation: true }).audio)
    const { take } = audio.keep('l1', rec)
    expect(take.approvals).toEqual([])
    expect(audio.whyNotApprove(take)).toMatch(/someone else/)
    expect(audio.setApproved(take.id, true)).toBe(false)
    audio.setPolicy(rulesFrom({}, { validationRoleFloorAudio: 'maintainer' }).audio)
    const theirs = { ...take, by: 'alice' }
    expect(audio.whyNotApprove(theirs)).toMatch(/Maintainers/)
    role = 'maintainer'
    expect(audio.whyNotApprove(theirs)).toBeUndefined()
    audio.setPolicy(rulesFrom({}, { validationNamedUsersAudio: ['alice'] }).audio)
    expect(audio.whyNotApprove(theirs)).toMatch(/named approvers/)
    // The text key never stands in for the audio one: unset = allowed
    expect(rulesFrom({}, { allowSelfValidation: false }).audio.allowSelf).toBe(true)
  })
})

describe('rules read again (finding 14)', () => {
  test('a role and floors changed on a computer reach the open project', async () => {
    let level = 400
    let settings: Record<string, unknown> = {}
    setFetcher(async (url) => {
      const body = url.endsWith('/settings') ? { settings, version: 1 } : { id: 'p1', name: 'P', orgId: null, archivedAt: null, role: { level, name: level >= 400 ? 'contributor' : 'viewer' }, commentCreateMinRole: 200 }
      return { status: 200, ok: true, text: async () => JSON.stringify(body), headers: { get: () => null } }
    })
    const server = new HttpServer('http://id', 'http://sync', 'T')
    server.resume({ account: { id: '1', username: 'dev', email: '', name: 'Dev' }, token: 'jwt', server: 'http://id', syncBase: 'http://sync' })
    const store = storeFor(project('contributor'))
    const apply = async () => {
      const r = await server.projectRules('p1')
      store.setRules({ role: r.role, policy: r.policy })
    }
    await apply()
    expect(store.can('editTranslation')).toBe(true)
    level = 100
    settings = { sourceTextFloor: 'maintainer', milestoneFloor: 'project_lead', cellLabelFloor: 'project_lead', validationRoleFloor: 'maintainer' }
    await apply()
    expect(store.me.role).toBe('viewer')
    expect(store.can('editTranslation')).toBe(false)
    expect(store.project.policy).toMatchObject({ sourceTextFloor: 'maintainer', milestoneFloor: 'project_lead', cellLabelFloor: 'project_lead', validationRoleFloor: 'maintainer', commentCreateMinRole: 200 })
  })
})
