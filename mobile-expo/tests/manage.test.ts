import { afterAll, describe, expect, test } from 'bun:test'
import { assignmentEvent, auditCsv, canMakeProjectIn, deadlineString, HttpManage, quickDeadlines, planMove, scopeLabel, type NewAssignment, type TeamDetail } from '../src/data/manage'
import { setFetcher } from '../src/data/net'
import { SampleServer } from '../src/data/sampleServer'

afterAll(() => setFetcher((url, init) => fetch(url, init) as never))

type Call = { url: string; method: string; body?: unknown }
function fake(answer: (c: Call) => unknown) {
  const calls: Call[] = []
  setFetcher(async (url, init) => {
    const c = { url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined }
    calls.push(c)
    const a = answer(c)
    const status = typeof a === 'object' && a && 'status' in (a as object) ? (a as { status: number }).status : 200
    return { status, ok: status < 400, text: async () => JSON.stringify(a ?? {}), headers: { get: () => null } }
  })
  return calls
}
const manage = () => new HttpManage('http://id', 'http://sync', () => 'jwt', () => 'dev', async () => 'sync-token')

const base: NewAssignment = { projectId: 'p1', fileId: 'f1', fileName: 'Psalms', assigneeUserId: '7', chapters: [], deadline: null, kind: 'translate' }

describe('assigning work', () => {
  test('a whole file is a books assignment; the default lane leaves its tag off', () => {
    const e = assignmentEvent({ ...base, lane: { id: 'L1', role: 'target', language: 'Orrin', name: 'Orrin', legacyTag: '' } }, 'dev', { event: 'e1', assignment: 'a1' }, 5)
    expect(e).toMatchObject({ id: 'e1', kind: 'assignment.create', projectId: 'p1', fileId: 'f1', parentId: null, author: 'dev', clientTs: 5 })
    expect(e.payload).toEqual({ assignmentId: 'a1', scopeKind: 'books', scope: [{ fileId: 'f1' }], scopeLabel: 'Psalms', assigneeUserId: 7, laneId: 'L1', deadline: null })
  })
  test('chapters, a named lane, a deadline and validate', () => {
    const e = assignmentEvent({ ...base, chapters: ['1', '23'], kind: 'validate', deadline: '2027-01-08', lane: { id: 'L2', role: 'target', language: 'Easy', name: 'Easy', legacyTag: 'easy' } }, 'dev', { event: 'e', assignment: 'a' }, 1)
    expect(e.payload).toMatchObject({ scopeKind: 'chapters', scope: [{ fileId: 'f1', chapter: '1' }, { fileId: 'f1', chapter: '23' }], scopeLabel: 'Psalms · 1, 23', targetLang: 'easy', laneId: 'L2', deadline: '2027-01-08', kind: 'validate' })
  })
  test('sent to the sync worker with the file’s sync token; a refusal says so in plain words', async () => {
    const calls = fake((c) => ({ accepted: [], rejected: [{ id: (c.body as { events: { id: string }[] }).events[0]!.id, status: 403, reason: 'role too low' }] }))
    await expect(manage().assign(base)).rejects.toThrow('Your role can’t hand out work in this project.')
    expect(calls[0]!.url).toBe('http://sync/events')
    const accepted = fake((c) => ({ accepted: [{ id: (c.body as { events: { id: string }[] }).events[0]!.id }] }))
    expect(await manage().assign(base)).toBeString()
    expect(accepted).toHaveLength(1)
  })
  test('deadline and label words', () => {
    expect(deadlineString(new Date(2027, 0, 8))).toBe('2027-01-08')
    expect(scopeLabel('Ruth', [])).toBe('Ruth')
  })
  test('quick deadlines are calendar days from today, across month and year ends', () => {
    const q = quickDeadlines(new Date(2026, 11, 28, 23, 30))
    expect(q.map((x) => x.label)).toEqual(['In a week', 'In two weeks', 'In a month', 'In three months'])
    expect(q.map((x) => x.day)).toEqual(['2027-01-04', '2027-01-11', '2027-01-27', '2027-03-28'])
  })
})

describe('new project', () => {
  test('who may make one: the org’s Maintainers and Owners, and anyone in their personal space', () => {
    expect(canMakeProjectIn({ id: '1', name: 'A', role: 'maintainer' })).toBe(true)
    expect(canMakeProjectIn({ id: '1', name: 'A', role: 'project_lead' })).toBe(false)
    expect(canMakeProjectIn({ id: '1', name: 'Me', role: 'contributor', personal: true })).toBe(true)
  })
  test('the project, then its languages as lanes, the website’s order', async () => {
    const calls = fake((c) => (c.url.endsWith('/settings') ? { lanes: [{ id: 'S', role: 'source', language: null, name: null, legacyTag: null }] } : { ok: true }))
    const r = await manage().createProject('new-id', { name: 'Mark', orgId: '12', sourceLanguage: 'English', targetLanguage: 'Orrin', delivers: 'both' })
    expect(r.languagesFailed).toBe(false)
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST http://id/api/v2/projects',
      'GET http://id/api/v2/projects/new-id/settings',
      'PATCH http://id/api/v2/projects/new-id/lanes/S',
      'POST http://id/api/v2/projects/new-id/lanes',
    ])
    expect(calls[0]!.body).toEqual({ id: 'new-id', name: 'Mark', orgId: 12 })
    expect(calls[2]!.body).toEqual({ language: 'English' })
    expect(calls[3]!.body).toEqual({ name: '', language: 'Orrin', delivers: 'text_and_audio' })
  })
  test('a refusal reads as plain words', async () => {
    fake(() => ({ status: 403, error: 'org role >= maintainer, or team role >= project lead on every selected team, required' }))
    await expect(manage().createProject('x', { name: 'M', orgId: '1', sourceLanguage: '', targetLanguage: '', delivers: 'text' })).rejects.toThrow('Making a project here needs Maintainer or Owner in the organization.')
  })
  test('the sample keeps what was made, archived and restored', async () => {
    const s = new SampleServer()
    const org = await s.manage.createOrg('River Team')
    await s.manage.createProject('p-new', { name: 'Mark', orgId: org.id, sourceLanguage: 'English', targetLanguage: 'Orrin', delivers: 'text' })
    expect((await s.listOrgs()).some((o) => o.name === 'River Team' && o.role === 'owner')).toBe(true)
    expect((await s.listProjects()).find((p) => p.id === 'p-new')).toMatchObject({ name: 'Mark', orgName: 'River Team', role: 'owner', archived: false })
    await s.manage.archiveProject('p-new')
    expect((await s.listProjects()).find((p) => p.id === 'p-new')?.archived).toBe(true)
    await s.org.restoreProject('p-new')
    expect((await s.listProjects()).find((p) => p.id === 'p-new')?.archived).toBe(false)
  })
})

describe('teams', () => {
  const teams: TeamDetail[] = [
    { id: 'a', name: 'A', projects: [{ id: 'p', name: 'P', roleLevel: 400, laneIds: ['L1'] }] },
    { id: 'b', name: 'B', projects: [] },
  ]
  test('moving keeps the role and languages it had, and leaves the old team after joining the new one', () => {
    expect(planMove('p', teams, 'b')).toEqual({ attach: [{ teamId: 'b', roleLevel: 400, laneIds: ['L1'] }], detach: ['a'] })
    expect(planMove('p', teams, 'a')).toBeNull()
    expect(planMove('p', teams, null)).toEqual({ attach: [], detach: ['a'] })
    expect(planMove('q', teams, 'b')).toEqual({ attach: [{ teamId: 'b', roleLevel: 100 }], detach: [] })
  })
  test('the server calls run attach first', async () => {
    const calls = fake(() => ({ ok: true }))
    await manage().moveProject('9', 'p', 'b', teams)
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST http://id/api/v2/orgs/9/groups/b/projects', 'DELETE http://id/api/v2/orgs/9/groups/a/projects/p'])
    expect(calls[0]!.body).toEqual({ projectId: 'p', roleLevel: 400, laneIds: ['L1'] })
  })
})

describe('people and access', () => {
  test('each way in is removed through the route that owns it', async () => {
    const calls = fake(() => ({ ok: true }))
    const m = manage()
    await m.removeGrant('9', '7', { type: 'org', id: '9' })
    await m.removeGrant('9', '7', { type: 'team', id: '3' })
    await m.removeGrant('9', '7', { type: 'project', id: 'p1' })
    await m.removeGrant('9', '7', { type: 'lane', id: 'L1' })
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'DELETE http://id/api/v2/orgs/9/members/7',
      'DELETE http://id/api/v2/orgs/9/groups/3/members/7',
      'DELETE http://id/api/v2/projects/p1/members/7',
      'DELETE http://id/api/v2/orgs/9/access/lane-grant',
    ])
    expect(calls[3]!.body).toEqual({ laneId: 'L1', userId: '7' })
  })
  test('organization role and languages per person', async () => {
    const calls = fake(() => ({ ok: true, scopes: [] }))
    await manage().setOrgRole('9', 'bob', 'owner')
    await manage().setMemberLanes('p1', '7', ['L1'])
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'http://id/api/v2/orgs/9/members', body: { username: 'bob', role: 700 } })
    expect(calls[2]).toMatchObject({ method: 'PUT', url: 'http://id/api/v2/projects/p1/members/7/scopes', body: { scopes: [{ kind: 'lane', value: 'L1' }] } })
  })
  test('project manager and archive', async () => {
    const calls = fake(() => ({ ok: true }))
    await manage().setManager('p1', '7')
    await manage().archiveProject('p1')
    expect(calls[0]).toMatchObject({ method: 'PATCH', url: 'http://id/api/v2/projects/p1/pm', body: { pmUserId: 7 } })
    expect(calls[1]).toMatchObject({ method: 'POST', url: 'http://id/api/v2/projects/p1/archive' })
  })
})

test('the access audit shares as a spreadsheet, one row per person and project', () => {
  const csv = auditCsv([
    { userId: '1', username: 'ana', name: 'Ana, M.', orgRole: 'owner', teams: ['A'], projects: [{ name: 'Mark', role: 'maintainer' }, { name: 'Ruth', role: 'viewer' }] },
    { userId: '2', username: 'bo', name: 'Bo', orgRole: null, teams: [], projects: [] },
  ])
  expect(csv.split('\n')).toEqual(['Name,Username,Organization role,Teams,Project,Project role', '"Ana, M.",ana,Owner,A,Mark,Maintainer', '"Ana, M.",ana,Owner,A,Ruth,Viewer', 'Bo,bo,,,,'])
})

describe('a person’s languages (finding 12)', () => {
  test('saving languages keeps the file limits set on a computer', async () => {
    const calls = fake((c) => (c.method === 'PUT' ? { scopes: [] } : { scopes: [{ kind: 'lane', value: 'L1' }, { kind: 'file', value: 'f9' }] }))
    await manage().setMemberLanes('p1', '7', ['L2'])
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.url).toBe('http://id/api/v2/projects/p1/members/7/scopes')
    expect(put.body).toEqual({ scopes: [{ kind: 'lane', value: 'L2' }, { kind: 'file', value: 'f9' }] })
  })
})
