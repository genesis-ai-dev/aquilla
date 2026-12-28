// Round 3: what areas 7-9 built, against a real local stack (never production). Run with
// AQUILLA_LIVE_IDENTITY=http://127.0.0.1:9301 AQUILLA_LIVE_SYNC=http://127.0.0.1:9302 bun test tests/admin.live.test.ts
// Skipped when those aren't set. Uses the dev seed's `dev` and `alice` (password `dev`) on Dev Project.

import { describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { exportFile } from '../src/data/export'
import { matchTranslation, readTranslation } from '../src/data/importText'

const ID = process.env.AQUILLA_LIVE_IDENTITY
const SYNC = process.env.AQUILLA_LIVE_SYNC
const live = ID && SYNC ? describe : describe.skip
const P = 'dev-project'

const open = async (user: string) => {
  const server = new HttpServer(ID!, SYNC!, 'Local test server')
  await server.signIn(user, 'dev')
  const storage = new MemoryStorage()
  const copy = await server.downloadProject(P, undefined, storage)
  return { server, store: new ProjectStore(copy.data, copy.meId, server.transportFor(P, copy.data, storage), storage) }
}
const lineFor = (store: ProjectStore, cell: string) => Object.keys(store.project.lines).find((id) => id.endsWith(cell))!

live('round 3 on the real servers', () => {
  test('comments: post, reply with a mention, edit, resolve, delete', async () => {
    const { server, store } = await open('dev')
    const line = lineFor(store, 'GEN 1:6')
    const stamp = Date.now()
    expect(store.addComment(line, `Is "firmament" right here? (${stamp})`).ok).toBe(true)
    await store.syncNow()
    const head = store.line(line)!.comments.find((c) => c.text.includes(String(stamp)))!
    expect(store.addComment(line, `@alice what do you think? (${stamp})`, head.id).ok).toBe(true)
    await store.syncNow()
    expect(store.waitingCount).toBe(0)

    const fileId = line.split('|')[0]!
    let records = await server.comments(P, fileId)
    const h = records.find((r) => r.body.includes(`firmament" right here? (${stamp})`))!
    // The website's mention form, so the server notifies alice and the website shows a mention
    const reply = records.find((r) => r.body.startsWith(`@[alice] what do you think? (${stamp})`))!
    expect(h).toBeDefined()
    expect(reply.parentCommentId).toBe(h.commentId)

    // alice sees the mention in her Inbox
    const alice = new HttpServer(ID!, SYNC!, 'other')
    await alice.signIn('alice', 'dev')
    expect((await alice.notices()).some((n) => n.kind === 'mention' && n.sub?.includes('what do you think'))).toBe(true)

    const replyOnPhone = store.line(line)!.comments.find((c) => c.text.startsWith('@alice'))!
    expect(store.editComment(line, replyOnPhone.id, `@alice what do you think now? (${stamp})`).ok).toBe(true)
    expect(store.setThreadResolved(line, head.id, true).ok).toBe(true)
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    records = await server.comments(P, fileId)
    expect(records.find((r) => r.commentId === reply.commentId)!.body).toContain('what do you think now?')
    expect(records.find((r) => r.commentId === h.commentId)!.resolved).toBe(true)

    expect(store.deleteComment(line, replyOnPhone.id).ok).toBe(true)
    await store.syncNow()
    records = await server.comments(P, fileId)
    const gone = records.find((r) => r.commentId === reply.commentId)
    expect(!gone || gone.deletedAt !== null).toBe(true)
  }, 60_000)

  test('people: members, a role change, an invitation link, a personal PIN link that opens', async () => {
    const server = new HttpServer(ID!, SYNC!, 'Local test server')
    await server.signIn('dev', 'dev')
    const admin = server.admin
    const members = await admin.members(P)
    expect(members.some((m) => m.username === 'dev' && m.isMe)).toBe(true)
    const alice = members.find((m) => m.username === 'alice')
    expect(alice).toBeDefined()
    const carol = members.find((m) => m.username === 'carol')!
    await admin.setRole(P, 'carol', 'reviewer')
    expect((await admin.members(P)).find((m) => m.username === 'carol')!.role).toBe('reviewer')
    await admin.setRole(P, 'carol', carol.role)
    // alice is a Maintainer through the organization: a lower project role doesn't change what applies
    expect(alice!.source).toBe('org')
    await admin.setRole(P, 'alice', 'reviewer')
    expect((await admin.members(P)).find((m) => m.username === 'alice')!.role).toBe('maintainer')
    await admin.setRole(P, 'alice', 'contributor')

    const invite = await admin.createInvite(P, { role: 'contributor', days: 7 })
    expect(invite.token.length).toBeGreaterThan(8)
    expect(invite.role).toBe('contributor')
    expect((await admin.invites(P)).some((i) => i.token === invite.token)).toBe(true)
    await admin.revokeInvite(P, invite.token)
    expect((await admin.invites(P)).some((i) => i.token === invite.token)).toBe(false)

    // PIN links sit behind ACCESS_LINKS_ENABLED (off on every deployed server). Off: the phone says so plainly.
    const made = await admin.createPinLink(P, alice!, '4821', 'contributor').catch((e: Error) => e)
    if (made instanceof Error) {
      expect(made.message).toMatch(/switched off on this server|no access anywhere else/)
    } else {
      const phone = new HttpServer(ID!, SYNC!, 'Local test server')
      expect((await phone.redeemPin(made.token, '4821')).account.username).toBe('alice')
      await admin.revokePinLink(made.token)
    }
  }, 30_000)

  test('project settings: versioned save, and a stale version is refused', async () => {
    const server = new HttpServer(ID!, SYNC!, 'Local test server')
    await server.signIn('dev', 'dev')
    const now = await server.admin.settings(P)
    const want = now.settings.allowSelfValidation === true ? false : true
    const saved = await server.admin.saveSettings(P, { ...now.settings, allowSelfValidation: want }, now.version)
    expect(saved.version).toBeGreaterThan(now.version)
    expect((await server.admin.settings(P)).settings.allowSelfValidation).toBe(want)
    await expect(server.admin.saveSettings(P, now.settings, now.version)).rejects.toThrow('Someone changed the settings')
    // Put back exactly what was there (a missing key means the default, which isn't the same as false)
    await server.admin.saveSettings(P, now.settings, saved.version)
  })

  test('preferences round-trip through the website’s per-person store', async () => {
    const server = new HttpServer(ID!, SYNC!, 'Local test server')
    await server.signIn('dev', 'dev')
    const stamp = Date.now() % 2 === 0 ? 'short' : 'normal'
    await server.admin.savePreferences({ 'recorder.countdown': stamp, 'phone.askBeforeAiRewrite': true })
    const prefs = await server.admin.preferences()
    expect(prefs['recorder.countdown']).toBe(stamp)
    expect(prefs['phone.askBeforeAiRewrite']).toBe(true)
  })

  test('a translation imported on the phone reaches the server; export reads it back', async () => {
    const { server, store } = await open('dev')
    const line = lineFor(store, 'GEN 1:7')
    const file = store.file(line.split('|')[0]!)
    const chapters = file.chapterIds.map((id) => store.chapter(id)).map((c) => ({ number: c.number, lines: store.chapterLines(c.id) }))
    const words = `E fez Deus o firmamento (${Date.now()})`
    const read = readTranslation('genesis.usfm', `\\id GEN\n\\c 1\n\\v 7 ${words}\n`)
    const m = matchTranslation(read, chapters, (l) => l.validations.length > 0)
    expect(m.matches.length).toBe(1)
    expect(store.importTranslation(m.matches.map((x) => ({ lineId: x.line.id, text: x.text })), 'genesis.usfm').ok).toBe(true)
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    const cells = await server.fileCells(P, file.id)
    expect(cells.rows.find((r) => r.cellId === 'GEN 1:7' && r.side === 'target')!.value).toBe(words)
    const out = exportFile({ file, chapters: file.chapterIds.map((id) => ({ chapter: store.chapter(id), lines: store.chapterLines(id) })) }, 'usfm')
    expect(out.contents).toContain(`\\v 7 ${words}`)
  }, 30_000)

  test('an invitation link made on the phone opens for someone new (bob), then they are removed again', async () => {
    const dev = new HttpServer(ID!, SYNC!, 'Local test server')
    await dev.signIn('dev', 'dev')
    const invite = await dev.admin.createInvite(P, { role: 'reviewer', days: 7 })
    const { inviteUrl } = await import('../src/data/admin')
    expect(inviteUrl(invite.token)).toBe(`https://aquilla.app/join/${invite.token}`)
    const bob = new HttpServer(ID!, SYNC!, 'Local test server')
    await bob.signIn('bob', 'dev')
    await bob.acceptInvite(invite.token)
    expect((await bob.listProjects()).some((p) => p.id === P)).toBe(true)
    const member = (await dev.admin.members(P)).find((m) => m.username === 'bob')!
    expect(member.role).toBe('reviewer')
    await dev.admin.removeMember(P, member.userId)
    await expect(bob.acceptInvite('no-such-invite')).rejects.toThrow('isn’t known on this server')
  }, 30_000)
})
