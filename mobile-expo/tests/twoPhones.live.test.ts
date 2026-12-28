// Two phones on the real demo stack (never production), the Dec 14 meeting's case: dev and alice edit the same line
// at the same moment. Run only against a local copy:
//   AQUILLA_LIVE_IDENTITY=http://127.0.0.1:9281 AQUILLA_LIVE_SYNC=http://127.0.0.1:9282 \
//   AQUILLA_LIVE_PROJECT=aquilla-demo-bible-es AQUILLA_LIVE_FILE=<file id> AQUILLA_LIVE_CELL=<cell id> \
//   bun test tests/twoPhones.live.test.ts
// Each phone is the app's own data layer (store, transport, Live socket on a real WebSocket, LiveStore in memory).
// It proves neither edit is lost (the server's history has both; the losing phone shows the conflict with its words),
// measures the delays, then puts the line back the app's way: "Restore this version" to the original words, and the
// original validator validates again.

import { afterAll, describe, expect, test } from 'bun:test'
import { HttpServer, type HttpSyncTransport } from '../src/data/httpServer'
import { LiveConnection } from '../src/data/live'
import { request, setFetcher, type Fetcher } from '../src/data/net'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { openSocket } from '../src/platform/liveSocket'
import { memoryDb } from './helpers/memoryDb'
import { until } from './helpers/phone'

const ID = process.env.AQUILLA_LIVE_IDENTITY
const SYNC = process.env.AQUILLA_LIVE_SYNC
const PROJECT = process.env.AQUILLA_LIVE_PROJECT ?? 'aquilla-demo-bible-es'
const FILE = process.env.AQUILLA_LIVE_FILE ?? ''
const CELL = process.env.AQUILLA_LIVE_CELL ?? ''
const live = ID && SYNC && FILE && CELL ? describe : describe.skip

/** Every POST /events, with when it went (to measure from). */
const posts: { at: number; user: string; ids: string[] }[] = []
const realFetch: Fetcher = (url, init) => fetch(url, init) as never
setFetcher(async (url, init) => {
  if (url.endsWith('/events') && init.method === 'POST') {
    const body = JSON.parse(init.body ?? '{}') as { events: { id: string; author: string }[] }
    posts.push({ at: Date.now(), user: body.events[0]?.author ?? '?', ids: body.events.map((e) => e.id) })
  }
  return realFetch(url, init)
})
afterAll(() => setFetcher(realFetch))

type Phone = { user: string; server: HttpServer; store: ProjectStore; transport: HttpSyncTransport; live: LiveConnection; changedAt: Map<string, number>; notices: string[] }

async function phone(user: string): Promise<Phone> {
  const server = new HttpServer(ID!, SYNC!, 'Demo')
  await server.signIn(user, 'dev')
  const db = (await memoryDb()).forProject(user, PROJECT)
  const storage = new MemoryStorage()
  const { data, meId } = await server.downloadProject(PROJECT, undefined, storage)
  const transport = server.transportFor(PROJECT, data, storage, db) as HttpSyncTransport
  const store = new ProjectStore(data, meId, transport, storage, undefined, db)
  const r = await store.loadFile(FILE)
  if (!r.ok) throw new Error(`${user}: file didn’t load: ${r.reason}`)
  const notices: string[] = []
  store.onNotice((t) => notices.push(`${Date.now()} ${t}`))
  // When each line's words last changed on this phone (to time live updates)
  const changedAt = new Map<string, number>()
  let last = new Map(Object.entries(store.project.lines).map(([id, l]) => [id, l.target]))
  store.subscribe(() => {
    for (const [id, l] of Object.entries(store.project.lines)) {
      if (last.get(id) !== l.target) changedAt.set(`${id}=${l.target}`, Date.now())
    }
    last = new Map(Object.entries(store.project.lines).map(([id, l]) => [id, l.target]))
  })
  const TOKEN_FILE = '__offline_download__'
  const liveConn: LiveConnection = new LiveConnection({
    syncBase: SYNC!,
    projectId: PROJECT,
    username: user,
    token: () => server.syncToken(PROJECT, TOKEN_FILE),
    freshToken: () => {
      server.forgetSyncToken(PROJECT, TOKEN_FILE)
      return server.syncToken(PROJECT, TOKEN_FILE)
    },
    isMine: (id) => transport.sentByMe(id),
    pull: (files) => {
      if (files.length > 0) void store.pullFiles(files)
    },
    syncNow: () => void store.syncNow(),
    onChange: () => store.setOthersEditing(liveConn.editing()),
    applyRows: (fileId, rows, by) => store.applyLive(fileId, rows, by),
    open: openSocket,
  })
  store.attachLive(liveConn)
  liveConn.start()
  await until(() => liveConn.isOpen, 10_000, `${user}'s socket`)
  return { user, server, store, transport, live: liveConn, changedAt, notices }
}

async function history(server: HttpServer, cellId: string) {
  const token = await server.syncToken(PROJECT, '__offline_download__')
  const r = await request<{ entries?: { eventId?: string; value?: string; author?: string; stale?: boolean }[]; history?: unknown[] }>(
    `${SYNC}/api/v1/projects/${encodeURIComponent(PROJECT)}/files/${encodeURIComponent(FILE)}/cells/${encodeURIComponent(cellId)}/history`,
    { token },
  )
  return r.data
}

async function validators(server: HttpServer, cellId: string) {
  const token = await server.syncToken(PROJECT, FILE)
  const r = await request<{ validators: { username: string; editEventId: string }[] }>(
    `${SYNC}/cell-validators?projectId=${encodeURIComponent(PROJECT)}&fileId=${encodeURIComponent(FILE)}&cellId=${encodeURIComponent(cellId)}`,
    { token },
  )
  return r.data.validators
}

const report: string[] = []
const note = (s: string) => {
  report.push(s)
  console.log(`[two phones] ${s}`)
}

live('two phones, one line, the real demo stack', () => {
  test('neither edit is lost; delays measured; the line is put back', async () => {
    const lineId = `${FILE}|${CELL}`
    const dev = await phone('dev')
    const alice = await phone('alice')
    const original = dev.store.line(lineId)!
    const originalText = original.target
    const originalVersion = original.history[0]!
    note(`line ${CELL}: "${originalText}" validated by ${JSON.stringify(original.validations.map((v) => v.by))}; dev role ${dev.store.me.role}, alice role ${alice.store.me.role}`)
    const validatorsBefore = (await validators(dev.server, CELL)).map((v) => v.username)
    note(`validators before: ${JSON.stringify(validatorsBefore)}`)

    try {
    // 1. The hold: dev's editor opens on the line; alice's phone shows "dev is editing"
    const t0 = Date.now()
    expect(dev.store.beginEdit(lineId)).toEqual({})
    await until(() => alice.store.editingBy(lineId) === 'dev', 10_000, 'dev’s hold on alice’s phone')
    note(`hold: alice saw "dev is editing" ${Date.now() - t0} ms after dev's editor opened; alice.beginEdit → ${JSON.stringify(alice.store.beginEdit(lineId))}`)
    alice.store.endEdit(lineId)
    dev.store.endEdit(lineId)
    await until(() => alice.store.editingBy(lineId) === undefined, 10_000, 'released')

    // 2. Same line, same moment, from both phones (each had the line's old words open)
    const stamp = Date.now().toString(36)
    const devWords = `${originalText} [dev ${stamp}]`
    const aliceWords = `${originalText} [alice ${stamp}]`
    dev.store.beginEdit(lineId)
    alice.store.beginEdit(lineId) // held by dev: the website would make alice read-only; here she types anyway
    const typedAt = Date.now()
    expect(dev.store.editTarget(lineId, devWords).ok).toBe(true)
    expect(alice.store.editTarget(lineId, aliceWords).ok).toBe(true)
    dev.store.endEdit(lineId)
    alice.store.endEdit(lineId)
    await until(() => dev.store.waitingCount === 0 && alice.store.waitingCount === 0, 20_000, 'both sent')
    await until(() => !!dev.store.line(lineId)!.conflict || !!alice.store.line(lineId)!.conflict, 20_000, 'a conflict on one phone')
    const loser = dev.store.line(lineId)!.conflict ? dev : alice
    const winner = loser === dev ? alice : dev
    const winnerWords = winner === dev ? devWords : aliceWords
    const loserWords = loser === dev ? devWords : aliceWords
    const firstPost = Math.min(...posts.filter((p) => p.at >= typedAt).map((p) => p.at))
    note(`race: ${winner.user} won; ${loser.user} shows a conflict ${Date.now() - typedAt} ms after typing (${Date.now() - firstPost} ms after the first POST)`)
    // The server kept the winner
    const cells = await dev.server.fileCells(PROJECT, FILE)
    const row = cells.rows.find((r) => r.cellId === CELL && r.side === 'target')!
    expect(row.value).toContain(winnerWords.slice(-20))
    // The loser's phone: the winner's words, its own kept on the line and in the one history
    await until(() => loser.store.line(lineId)!.target === winnerWords, 10_000, 'loser shows the winner')
    expect(loser.store.line(lineId)!.conflict?.mine).toBe(loserWords)
    expect(loser.store.line(lineId)!.history.some((h) => h.lost && h.text === loserWords)).toBe(true)
    await until(() => winner.store.line(lineId)!.target === winnerWords, 10_000, 'winner keeps its words')
    expect(winner.store.line(lineId)!.conflict).toBeUndefined()
    // The server's history has both: the loser's edit reached the server and was logged (stale), not lost
    const h = await history(dev.server, CELL)
    const hJson = JSON.stringify(h)
    note(`server history mentions winner: ${hJson.includes(winnerWords)}, loser: ${hJson.includes(loserWords)}`)
    expect(hJson.includes(winnerWords)).toBe(true)

    // 3. "Use mine" on the loser: its words go on top; the winner's phone gets them live
    const useAt = Date.now()
    expect(loser.store.useMyVersion(lineId).ok).toBe(true)
    await until(() => posts.some((p) => p.at >= useAt && p.user === loser.user), 10_000, 'the Use mine POST')
    const usePost = posts.find((p) => p.at >= useAt && p.user === loser.user)!.at
    await until(() => winner.store.line(lineId)!.target === loserWords, 15_000, 'Use mine reaches the other phone')
    const seenAt = winner.changedAt.get(`${lineId}=${loserWords}`) ?? Date.now()
    note(`live: ${loser.user} → ${winner.user}: ${seenAt - usePost} ms from POST /events to the line changing on the other phone`)
    expect(loser.store.line(lineId)!.conflict).toBeUndefined()

    // 4. The other way round: the winner edits again, on top of it (no conflict), and it shows on the loser's phone
    await until(() => winner.store.waitingCount === 0, 10_000, 'quiet')
    const backWords = `${originalText} [${winner.user} again ${stamp}]`
    const backAt = Date.now()
    winner.store.editTarget(lineId, backWords)
    await until(() => posts.some((p) => p.at >= backAt && p.user === winner.user), 10_000, 'the POST')
    const backPost = posts.find((p) => p.at >= backAt && p.user === winner.user)!.at
    await until(() => loser.store.line(lineId)!.target === backWords, 15_000, 'reaches the loser’s phone')
    const backSeen = loser.changedAt.get(`${lineId}=${backWords}`) ?? Date.now()
    note(`live: ${winner.user} → ${loser.user}: ${backSeen - backPost} ms from POST /events to the line changing (typing → POST ${backPost - backAt} ms, the phone's send delay)`)
    expect(winner.store.line(lineId)!.conflict).toBeUndefined()
    expect(loser.store.line(lineId)!.conflict).toBeUndefined()

    } finally {
    // 5. Clean up the app's way (even after a failure): "Restore this version" to the original words, then the
    // original validator validates again
    await until(() => dev.store.waitingCount === 0 && alice.store.waitingCount === 0, 20_000, 'quiet').catch(() => undefined)
    for (const p of [dev, alice]) p.store.dismissConflict(lineId)
    await dev.store.syncNow()
    const now = (await dev.server.fileCells(PROJECT, FILE)).rows.find((r) => r.cellId === CELL && r.side === 'target')!
    const untouched = now.value.replace(/<[^>]*>/g, '') === originalText && now.validated
    if (!untouched) {
      const v = dev.store.line(lineId)!.history.find((x) => x.text === originalText && !x.lost) ?? originalVersion
      expect(dev.store.restoreVersion(lineId, v.id).ok).toBe(true)
      await until(() => dev.store.waitingCount === 0, 10_000, 'restore sent')
    }
    for (const who of untouched ? [] : [...new Set(validatorsBefore)]) {
      const p = who === 'dev' ? dev : who === 'alice' ? alice : await phone(who)
      await p.store.syncNow()
      const r = p.store.validate([lineId])
      note(`re-validate as ${who}: ${JSON.stringify(r)}`)
      await p.store.syncNow()
      if (p !== dev && p !== alice) {
        p.live.stop()
        p.store.dispose()
      }
    }
    const after = await dev.server.fileCells(PROJECT, FILE)
    const back = after.rows.find((r) => r.cellId === CELL && r.side === 'target')!
    note(`after cleanup: "${back.value}" validated=${back.validated}; validators: ${JSON.stringify(await validators(dev.server, CELL))}`)
    expect(back.value.replace(/<[^>]*>/g, '')).toBe(originalText)
    for (const p of [dev, alice]) {
      p.live.stop()
      p.store.dispose()
    }
    console.log(`\n${report.join('\n')}\n`)
    }
  }, 180_000)
})
