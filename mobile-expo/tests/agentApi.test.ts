// The server's agent on the phone: SSE frames read in any chunking, proposals become cards, Apply goes through the
// store with one Undo, Stop aborts, and no connection keeps the question waiting.

import { describe, expect, test } from 'bun:test'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { ProjectStore } from '../src/data/store'
import { MemoryStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'
import { ServerAgent, SseReader, changesOf, notePath, stepText, type AgentBackend, type AgentFrame, type RunResult } from '../src/data/agentApi'
import { AgentController } from '../src/state/agentState'
import { ServerError } from '../src/data/server'

const frames = (...f: object[]) => f.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('')

/** A fetch whose body arrives in small pieces, cut mid-frame. */
function streamingFetch(text: string, piece = 7, seen?: { body?: string; url?: string }) {
  return async (url: string, init: { body: string }) => {
    if (seen) {
      seen.body = init.body
      seen.url = url
    }
    const bytes = new TextEncoder().encode(text)
    let i = 0
    return {
      ok: true,
      status: 200,
      text: async () => text,
      body: {
        getReader: () => ({
          read: async () => (i >= bytes.length ? { done: true } : { done: false, value: bytes.slice(i, (i += piece)) }),
          cancel: async () => undefined,
        }),
      },
    }
  }
}

describe('agent over the server', () => {
  test('SSE frames survive any chunk boundary', () => {
    const got: AgentFrame[] = []
    const r = new SseReader((f) => got.push(f))
    const s = frames({ type: 'assistant_delta', text: 'Hé' }, { type: 'done', runId: 'r', status: 'ok' })
    for (const ch of s) r.push(ch)
    r.end()
    expect(got.map((f) => f.type)).toEqual(['assistant_delta', 'done'])
  })

  test('a run streams steps, text and a proposal for lines the phone has', async () => {
    const seen: { body?: string; url?: string } = {}
    const body = frames(
      { type: 'run_start', runId: 'r1' },
      { type: 'assistant_delta', text: 'Drafting the untranslated cells.' },
      { type: 'code_start', step: 1, kind: 'draft', summary: ':file' },
      { type: 'progress', label: 'Drafting 2 cells (pass 2 of 2)' },
      {
        type: 'proposal',
        proposal: {
          proposalId: 'p1',
          runId: 'r1',
          summary: 'Draft 2 cells',
          events: [
            { kind: 'target.cell.commit', fileId: 'f1', cellId: 'GEN 1:1', payload: { value: '<p>En el principio</p>', ai_suggestion: true }, display: { canonicalRef: 'GEN 1:1', before: '' } },
            { kind: 'target.cell.commit', fileId: 'f1', cellId: 'GEN 1:2', payload: { value: 'x' }, display: {} },
            { kind: 'cell.label', fileId: 'f1', cellId: 'GEN 1:1', payload: {} },
          ],
        },
      },
      { type: 'done', runId: 'r1', status: 'ok' },
    )
    const agent = new ServerAgent('http://id', () => 'tok', 'proj', undefined, streamingFetch(body, 5, seen) as never)
    const steps: string[] = []
    const r = await agent.run({ text: 'Draft', sessionId: 's1', fileId: 'f1', hasLine: (id) => id === 'f1|GEN 1:1', onEvent: (e) => e.kind === 'step' && steps.push(e.text) })
    expect(seen.url).toBe('http://id/api/v1/ai/agent/run')
    expect(JSON.parse(seen.body!)).toMatchObject({ projectId: 'proj', sessionId: 's1', messages: [{ role: 'user', content: 'Draft' }], context: { fileId: 'f1' } })
    expect(steps).toEqual(['Drafted this file', 'Drafting 2 cells (pass 2 of 2)'])
    expect(r.text).toBe('Drafting the untranslated cells.')
    expect(r.proposals).toHaveLength(1)
    expect(r.proposals[0]!.changes).toEqual([{ lineId: 'f1|GEN 1:1', ref: 'GEN 1:1', before: '', text: 'En el principio', ai: true }])
    // the line the phone doesn't have is counted; cell.label is a kind neither app applies
    expect(r.proposals[0]!.notOnPhone).toBe(1)
    expect(r.proposals[0]!.unsupported).toBe(1)
  })

  test('no body stream: the whole answer is read and replayed', async () => {
    const text = frames({ type: 'assistant_delta', text: 'Hi' }, { type: 'error', message: 'Model busy' })
    const agent = new ServerAgent('http://id', () => 't', 'p', undefined, (async () => ({ ok: true, status: 200, text: async () => text, body: null })) as never)
    const r = await agent.run({ text: 'x', sessionId: 's', hasLine: () => true })
    expect(r.text).toBe('Hi')
    expect(r.error).toBe('Model busy')
  })

  test('refusals and a dropped connection read plainly', async () => {
    const refused = new ServerAgent('http://id', () => 't', 'p', undefined, (async () => ({ ok: false, status: 403, text: async () => '{"error":"forbidden","message":"No access to this project"}' })) as never)
    await expect(refused.run({ text: 'x', sessionId: 's', hasLine: () => true })).rejects.toThrow('No access to this project')
    const down = new ServerAgent('http://id', () => 't', 'p', undefined, (async () => {
      throw new TypeError('Network request failed')
    }) as never)
    const e = await down.run({ text: 'x', sessionId: 's', hasLine: () => true }).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(ServerError)
    expect((e as ServerError).kind).toBe('offline')
  })

  test('plain words for steps and note paths the server accepts', () => {
    expect(stepText('read', 'Genesis 1')).toBe('Read Genesis 1')
    expect(stepText('search', 'firmament')).toBe('Searched for firmament')
    expect(notePath('Use “Yahweh” for LORD!', 0)).toMatch(/^decisions\/[a-z0-9-]+\.md$/)
    expect(changesOf({ proposalId: 'p', runId: 'r', summary: '', events: [] }, () => true)).toEqual({ changes: [], notOnPhone: 0 })
  })
})

/** A sample project whose transport has a stand-in for the server's agent. */
function withBackend(run: AgentBackend['run']) {
  const data = makeSampleProject(1_000_000)
  const transport = new SampleTransport(data, { latencyMs: 1 }) as SampleTransport & { agent: AgentBackend }
  const memories: { id: string; path: string; content: string; status: 'proposed' | 'approved'; createdBy: string; createdAt: string }[] = [
    { id: 'm1', path: 'observations/short-lines.md', content: 'Short lines in poetry', status: 'proposed', createdBy: 'alice', createdAt: new Date().toISOString() },
  ]
  transport.agent = {
    where: 'server',
    run,
    memories: async () => memories,
    propose: async (path, content) => {
      const m = { id: `m${memories.length + 1}`, path, content, status: 'proposed' as const, createdBy: 'alice', createdAt: new Date().toISOString() }
      memories.push(m)
      return m
    },
    review: async (id, action) => {
      const m = memories.find((x) => x.id === id)!
      if (action === 'approve') m.status = 'approved'
      return m
    },
    edit: async (id, content) => ({ ...memories.find((x) => x.id === id)!, content }),
  }
  const store = new ProjectStore(data, SAMPLE_ME, transport, new MemoryStorage())
  store.setRole(SAMPLE_ME, 'maintainer')
  return { store, agent: new AgentController(store) }
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
}

describe('the agent panel with the server’s agent', () => {
  test('a proposal is a card; Apply writes through the store; one Undo puts it back', async () => {
    const { store, agent } = withBackend(async (o) => {
      o.onEvent?.({ kind: 'step', text: 'Read Psalms 1' })
      const empty = store.chapterLines('ps1').filter((l) => !l.target.trim()).slice(0, 2)
      const target = empty.length ? empty : store.chapterLines('ps1').slice(1, 3)
      return {
        text: 'Here are drafts.',
        steps: ['Read Psalms 1'],
        stopped: false,
        proposals: [{ kind: 'proposal', title: 'Draft 2 lines', alternatives: false, notOnPhone: 0, changes: target.map((l) => ({ lineId: l.id, ref: `1:${l.verse}`, before: l.target, text: `nuevo ${l.verse}`, ai: true })) }],
      } satisfies RunResult
    })
    const before = JSON.stringify(store.project.lines)
    agent.ask('Draft the untranslated lines', 'ps1')
    await until(() => agent.working === undefined && agent.msgs.length === 2)
    const reply = agent.msgs[1]!
    expect(reply.text).toBe('Here are drafts.')
    expect(reply.steps).toEqual(['Read Psalms 1'])
    expect(reply.card?.kind).toBe('changes')
    expect(JSON.stringify(store.project.lines)).toBe(before)
    expect(agent.apply(reply.id)).toBeUndefined()
    const card = reply.card!
    if (card.kind !== 'changes') throw new Error('card')
    for (const c of card.changes) {
      expect(store.line(c.lineId)!.target).toBe(c.text)
      expect(store.line(c.lineId)!.isAiDraft).toBe(true)
    }
    expect(store.waitingCount).toBeGreaterThan(0)
    expect(agent.undo(reply.id)).toBeUndefined()
    expect(JSON.stringify(store.project.lines)).toBe(before)
  })

  test('a line changed since the agent read it is left alone', () => {
    const { store } = withBackend(async () => ({ text: '', steps: [], proposals: [], stopped: false }))
    const l = store.chapterLines('ps1').find((x) => x.target.trim())!
    const r = store.applyAgentChanges([{ lineId: l.id, before: 'something older', text: 'new', ai: true }], 'x')
    expect(r.ok).toBe(false)
  })

  test('Stop aborts the request and nothing changes', async () => {
    let aborted = false
    const { agent } = withBackend(
      (o) =>
        new Promise((resolve) => {
          o.signal?.addEventListener('abort', () => {
            aborted = true
            resolve({ text: '', steps: [], proposals: [], stopped: true })
          })
        }),
    )
    agent.ask('Draft')
    await until(() => agent.working !== undefined)
    agent.stop()
    expect(aborted).toBe(true)
    await until(() => agent.working === undefined)
    expect(agent.msgs.at(-1)!.text).toBe('Stopped. Nothing was changed.')
    expect(agent.msgs.filter((m) => m.who === 'agent')).toHaveLength(1)
  })

  test('no connection: the question waits, and is not answered with an error', async () => {
    const { agent } = withBackend(async () => {
      throw new ServerError('The agent needs a connection.', 'offline')
    })
    agent.ask('Draft')
    await until(() => agent.working === undefined && agent.msgs[0]!.waiting === true)
    expect(agent.msgs).toHaveLength(1)
    expect(agent.msgs[0]!.waiting).toBe(true)
  })

  test('memory comes from the server; a lead’s note is remembered at once', async () => {
    const { agent } = withBackend(async () => ({ text: '', steps: [], proposals: [], stopped: false }))
    await agent.loadMemory()
    expect(agent.state.memory.map((m) => [m.text, m.by, m.accepted])).toEqual([['Short lines in poetry', 'agent', false]])
    expect(await agent.remember('m1', true)).toBeUndefined()
    expect(agent.state.memory[0]!.accepted).toBe(true)
    expect(await agent.addNote('Use Yahweh for LORD', SAMPLE_ME)).toBeUndefined()
    expect(agent.state.memory.at(-1)).toMatchObject({ text: 'Use Yahweh for LORD', accepted: true })
    expect(agent.canUndoMemory).toBe(false)
  })
})

import { proposalTitle } from '../src/data/agentApi'

test('a card title says what and where in plain words, not the server’s event summary', () => {
  const p = { proposalId: 'p', runId: 'r', events: [], summary: 'Stage 2 events: 2× target.cell.commit (GEN 1:1 – GEN 1:2) in x.md' }
  const c = (ref: string, ai = true) => ({ lineId: ref, ref, before: '', text: 'x', ai })
  expect(proposalTitle(p, [c('GEN 1:1'), c('GEN 1:2')])).toBe('Drafts for 2 lines, GEN 1:1 to GEN 1:2')
  expect(proposalTitle(p, [c('GEN 1:1', false)])).toBe('Changes for GEN 1:1')
  expect(proposalTitle(p, [])).toBe(p.summary)
})
