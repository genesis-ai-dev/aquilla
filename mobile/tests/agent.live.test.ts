// The agent panel against a real local stack (never production): the website's agent route answers, its proposal
// becomes a card, Apply sends normal events, and memory notes go to the project's agent memory. Run with
// AQUILLA_LIVE_IDENTITY=http://127.0.0.1:9301 AQUILLA_LIVE_SYNC=http://127.0.0.1:9302 bun test tests/agent.live.test.ts
// (the dev stack's scripted mock model answers). Skipped when those aren't set.

import { describe, expect, test } from 'bun:test'
import { HttpServer } from '../src/data/httpServer'
import { MemoryStorage } from '../src/data/storage'
import { ProjectStore } from '../src/data/store'
import { splitLineId } from '../src/data/cells'
import { AgentController } from '../src/screens/agent/agentState'

const ID = process.env.AQUILLA_LIVE_IDENTITY
const SYNC = process.env.AQUILLA_LIVE_SYNC
const live = ID && SYNC ? describe : describe.skip
const P = 'dev-project'

const until = async (check: () => boolean, ms = 60_000) => {
  const end = Date.now() + ms
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
}

live('the agent on the real server', () => {
  test('ask, see steps, apply the proposal, and the server has the drafts', async () => {
    const server = new HttpServer(ID!, SYNC!, 'Local test server')
    await server.signIn('dev', 'dev')
    const storage = new MemoryStorage()
    const copy = await server.downloadProject(P, undefined, storage)
    const store = new ProjectStore(copy.data, copy.meId, server.transportFor(P, copy.data, storage), storage)
    // Make sure there is an empty line to draft
    const empty = Object.values(store.project.lines).find((l) => l.kind !== 'heading' && l.source.trim() && !l.target.trim())
    const line = empty ?? Object.values(store.project.lines).find((l) => l.source.trim())!
    if (!empty) {
      store.editTarget(line.id, '')
      await store.syncNow()
    }
    const agent = new AgentController(store)
    expect(agent.backend?.where).toBe('server')
    const steps: string[][] = []
    agent.subscribe(() => agent.working && steps.push([...agent.working]))
    agent.ask('Draft the untranslated lines', line.chapterId)
    await until(() => agent.working === undefined && agent.msgs.some((m) => m.who === 'agent'))
    const reply = agent.msgs.find((m) => m.who === 'agent')!
    expect(reply.stopped).toBeFalsy()
    expect(steps.length).toBeGreaterThan(1)
    expect(reply.card?.kind).toBe('changes')
    const card = reply.card!
    if (card.kind !== 'changes') throw new Error('card')
    expect(card.changes.length).toBeGreaterThan(0)
    // Lines that already had words when the scripted model drafted them are left alone (and counted)
    const said = agent.apply(reply.id)
    expect(said === undefined || /left alone/.test(said)).toBe(true)
    expect(card.state).toBe('applied')
    await store.syncNow()
    expect(store.waitingCount).toBe(0)
    const first = card.changes.find((c) => c.lineId === line.id) ?? card.changes.find((c) => store.line(c.lineId)!.target === c.text)!
    const { fileId, cellId } = splitLineId(first.lineId)
    const cells = await server.fileCells(P, fileId)
    const row = cells.rows.find((r) => r.cellId === cellId && r.side === 'target')!
    expect(row.value).toContain(first.text.slice(0, 20))
  }, 120_000)

  test('a project lead’s note is remembered on the server', async () => {
    const server = new HttpServer(ID!, SYNC!, 'Local test server')
    await server.signIn('dev', 'dev')
    const storage = new MemoryStorage()
    const copy = await server.downloadProject(P, undefined, storage)
    const store = new ProjectStore(copy.data, copy.meId, server.transportFor(P, copy.data, storage), storage)
    const agent = new AgentController(store)
    const text = `Keep “firmament” for raqia (${Date.now()})`
    expect(await agent.addNote(text, store.me.id)).toBeUndefined()
    const list = await server.agentFor(P).memories()
    expect(list.some((m) => m.content === text && m.status === 'approved')).toBe(true)
    await agent.loadMemory()
    expect(agent.state.memory.some((m) => m.text === text && m.accepted)).toBe(true)
  }, 30_000)
})
