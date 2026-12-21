// Against a real local stack (never production): AQUILLA_LIVE_IDENTITY=http://127.0.0.1:9301
// AQUILLA_LIVE_SYNC=http://127.0.0.1:9302 bun test tests/http.live.test.ts. Skipped when those aren't set.
// Signs in as the dev seed's `dev` user, downloads Dev Project, edits and validates a line through the store, and
// checks the server has it; then has `alice` change a line and checks the phone hears about it.

import { describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { request } from '../src/data/net'

const ID = process.env.AQUILLA_LIVE_IDENTITY
const SYNC = process.env.AQUILLA_LIVE_SYNC
const live = ID && SYNC ? describe : describe.skip

const until = async (check: () => boolean, ms = 8000) => {
  const end = Date.now() + ms
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
}

live('the real sync worker', () => {
  test('download, edit, validate, and hear another person’s change', async () => {
    const server = new HttpServer(ID!, SYNC!, 'Local test server')
    const session = await server.signIn('dev', 'dev')
    expect(session.account.username).toBe('dev')
    const orgs = await server.listOrgs()
    expect(orgs.length).toBeGreaterThan(0)
    const projects = await server.listProjects()
    expect(projects.some((p) => p.id === 'dev-project')).toBe(true)
    const files = await server.projectFiles('dev-project')
    expect(files[0]!.lines).toBeGreaterThan(0)

    const storage = new MemoryStorage()
    const progress: number[] = []
    const { data, meId } = await server.downloadProject('dev-project', (p) => progress.push(p.done), storage)
    expect(Object.keys(data.lines).length).toBeGreaterThan(0)
    const transport = server.transportFor('dev-project', data, storage)
    const store = new ProjectStore(data, meId, transport, storage)

    const lineId = Object.keys(data.lines).find((id) => id.endsWith('GEN 1:3'))!
    const words = `Y dijo Dios: Sea la luz (${Date.now()})`
    expect(store.editTarget(lineId, words).ok).toBe(true)
    expect(store.validate([lineId]).ok).toBe(true)
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    expect(store.status.kind).toBe('synced')

    const fileId = lineId.split('|')[0]!
    const cells = await server.fileCells('dev-project', fileId)
    const row = cells.rows.find((r) => r.cellId === 'GEN 1:3' && r.side === 'target')!
    expect(row.value).toBe(words)
    expect(row.validated).toBe(true)

    // Someone else (alice, through her own session) changes GEN 1:4
    const other = new HttpServer(ID!, SYNC!, 'other')
    await other.signIn('alice', 'dev')
    const otherStorage = new MemoryStorage()
    const otherCopy = await other.downloadProject('dev-project', undefined, otherStorage)
    const otherStore = new ProjectStore(otherCopy.data, otherCopy.meId, other.transportFor('dev-project', otherCopy.data, otherStorage), otherStorage)
    const line4 = Object.keys(otherCopy.data.lines).find((id) => id.endsWith('GEN 1:4'))!
    const theirs = `Y vio Dios que la luz era buena (${Date.now()})`
    otherStore.editTarget(line4, theirs)
    await otherStore.syncNow()
    expect(otherStore.waitingCount).toBe(0)

    await store.syncNow()
    await until(() => store.line(line4)?.target === theirs)
    expect(store.line(line4)?.target).toBe(theirs)
    expect(store.line(line4)?.remoteChange?.by).toBe('alice')
    void request
  }, 60_000)

  test('a wrong PIN on a made-up link reads the same as every other failure', async () => {
    const server = new HttpServer(ID!, SYNC!, 'Local test server')
    await expect(server.redeemPin('not-a-real-link', '1234')).rejects.toThrow("That PIN didn't open this link")
  })

  test('another person’s new comment reaches the phone, and the Inbox lists a mention', async () => {
    const open = async (user: string) => {
      const server = new HttpServer(ID!, SYNC!, 'Local test server')
      await server.signIn(user, 'dev')
      const storage = new MemoryStorage()
      const copy = await server.downloadProject('dev-project', undefined, storage)
      return { server, store: new ProjectStore(copy.data, copy.meId, server.transportFor('dev-project', copy.data, storage), storage) }
    }
    const mine = await open('dev')
    const theirs = await open('alice')
    const line = Object.keys(theirs.store.project.lines).find((id) => id.endsWith('GEN 1:5'))!
    const text = `@dev a question about this line (${Date.now()})`
    expect(theirs.store.addComment(line, text).ok).toBe(true)
    await theirs.store.syncNow()
    expect(theirs.store.waitingCount).toBe(0)
    await mine.store.syncNow()
    expect(mine.store.line(line)?.comments.some((c) => c.text === text)).toBe(true)
    // Syncing again doesn't add it twice
    await mine.store.syncNow()
    expect(mine.store.line(line)?.comments.filter((c) => c.text === text).length).toBe(1)
    const notices = await mine.server.notices()
    expect(notices.some((n) => n.kind === 'mention' && n.sub?.includes('a question about this line'))).toBe(true)
  })
})
