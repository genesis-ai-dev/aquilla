// Round 3: the organization pages against a real local stack (never production). Skipped unless
// AQUILLA_LIVE_IDENTITY / AQUILLA_LIVE_SYNC are set. `dev` owns Dev Org (id 1) in the dev seed.

import { describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { request, uuidv7 } from '../src/data/net'

const ID = process.env.AQUILLA_LIVE_IDENTITY
const SYNC = process.env.AQUILLA_LIVE_SYNC
const live = ID && SYNC ? describe : describe.skip

live('the organization on the real server', () => {
  test('people, an email invitation, teams, workload, a person’s projects', async () => {
    const s = new HttpServer(ID!, SYNC!, 'Local test server')
    await s.signIn('dev', 'dev')
    const org = (await s.listOrgs()).find((o) => o.name === 'Dev Org')!
    const members = await s.org.members(org.id)
    expect(members.find((m) => m.isMe)?.role).toBe('owner')
    const alice = members.find((m) => m.username === 'alice')!
    expect((await s.org.memberProjects(org.id, alice.userId)).length).toBeGreaterThan(0)
    const email = `esther+${Date.now()}@example.org`
    const inv = await s.org.invite(org.id, { email, role: 'contributor' })
    expect((await s.org.invites(org.id)).some((i) => i.token === inv.token && i.email === email)).toBe(true)
    await s.org.cancelInvite(org.id, inv.token)
    expect((await s.org.invites(org.id)).some((i) => i.token === inv.token)).toBe(false)
    expect((await s.org.teams(org.id)).length).toBeGreaterThan(0)
    expect(Array.isArray(await s.org.workload(org.id))).toBe(true)
    expect(Array.isArray(await s.assignments())).toBe(true)
  })

  test('settings: a who-can floor saves whole and versioned, a stale version is refused, project overrides reset', async () => {
    const s = new HttpServer(ID!, SYNC!, 'Local test server')
    await s.signIn('dev', 'dev')
    const orgId = (await s.listOrgs()).find((o) => o.name === 'Dev Org')!.id
    const now = await s.org.settings(orgId)
    const want = now.settings.commentResolveMinRole === 300 ? 400 : 300
    const saved = await s.org.saveSettings(orgId, { ...now.settings, commentResolveMinRole: want }, now.version)
    expect(saved.settings.commentResolveMinRole).toBe(want)
    expect(saved.settings.rosterViewMinRole).toBe(now.settings.rosterViewMinRole)
    await expect(s.org.saveSettings(orgId, now.settings, now.version)).rejects.toThrow('Someone changed these settings')
    await s.org.saveSettings(orgId, now.settings, saved.version)
    await s.org.resetOverrides(orgId, 'countStructuralCells')
    expect((await s.org.settings(orgId)).overrides.countStructuralCells ?? 0).toBe(0)
  })

  test('an archived project is restored by the Owner', async () => {
    const s = new HttpServer(ID!, SYNC!, 'Local test server')
    const session = await s.signIn('dev', 'dev')
    void session
    const token = (s as unknown as { token: string }).token
    await request(`${ID}/api/v2/projects/dev-project-numbers/archive`, { method: 'POST', token, body: {} })
    expect((await s.listProjects()).find((p) => p.id === 'dev-project-numbers')?.archived).toBe(true)
    await s.org.restoreProject('dev-project-numbers')
    expect((await s.listProjects()).find((p) => p.id === 'dev-project-numbers')?.archived).toBe(false)
  })

  test('a new source text from the phone: verses in order, named by the book, then removed', async () => {
    const s = new HttpServer(ID!, SYNC!, 'Local test server')
    await s.signIn('dev', 'dev')
    const name = `Ruth ${Date.now()}`
    const r = await s.importSource('dev-project-numbers', { name, bookCode: 'RUT', format: 'usfm', verses: [{ chapter: 1, verse: 1, text: 'In the days when the judges ruled' }, { chapter: 1, verse: 2, text: 'The name of the man was Elimelech' }, { chapter: 2, verse: 1, text: 'Naomi had a relative' }] })
    expect(r.count).toBe(3)
    const files = await s.projectFiles('dev-project-numbers')
    expect(files.find((f) => f.id === r.fileId)?.lines).toBe(3)
    // Clean up: the file goes again
    const token = await s.syncToken('dev-project-numbers', r.fileId)
    const del = await request<{ rejected: unknown[] }>(`${SYNC}/events`, { method: 'POST', token, body: { events: [{ id: uuidv7(), schemaVersion: 1, kind: 'file.delete', projectId: 'dev-project-numbers', fileId: r.fileId, cellId: null, parentId: null, author: 'dev', payload: {}, clientTs: Date.now() }] } })
    expect(del.data.rejected).toEqual([])
  })
})
