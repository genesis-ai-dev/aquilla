// Lane D (Dec 16): the agent's "computer only" items on the phone. Applying comment / validate / create changes,
// files the phone hasn't loaded, staged changesets, attached files, the instructions with their conflict rule,
// Autopilot's presets and overview, and where drafts come from.

import { afterAll, describe, expect, test } from 'bun:test'
import { makeSampleProject, SAMPLE_ME } from '../src/data/sample'
import { ProjectStore } from '../src/data/store'
import { MemoryStorage } from '../src/data/storage'
import { SampleTransport } from '../src/data/transport'
import { ServerAgent, commitsOnApproval, autopilotBusy, autopilotWords, changesOf, changesetLines, notAppliedWords, testimonyKey, type AgentBackend, type RunResult } from '../src/data/agentApi'
import { AGENT_PRESETS, agentModeOf, draftingOf, draftingWords, endpointProblem, presetName, presetOf, saveInstructions, withDrafting, writableSettings, type SettingsApi } from '../src/data/agentSettings'
import { AgentController, validationStillFits } from '../src/state/agentState'
import { ServerError } from '../src/data/server'
import { setFetcher } from '../src/data/net'

// Other test files use the real fetch: put it back
afterAll(() => setFetcher((url, init) => (globalThis as unknown as { fetch: Parameters<typeof setFetcher>[0] }).fetch(url, init)))

const proposal = (events: object[]) => ({ proposalId: 'p', runId: 'r', summary: 'S', events: events as never })

describe('what a proposal applies on the phone', () => {
  test('commit and create are words; comments and validations are their own kinds; the rest is counted honestly', () => {
    const has = (id: string) => id.startsWith('f1|')
    const r = changesOf(
      proposal([
        { kind: 'target.cell.create', fileId: 'f1', cellId: 'GEN 1:1', payload: { value: 'Al principio', ai_suggestion: true }, display: { canonicalRef: 'GEN 1:1' } },
        { kind: 'comment.create', fileId: 'f1', cellId: 'GEN 1:2', payload: { body: 'Check @[bea] here', scope: { kind: 'cell', fileId: 'f1', cellId: 'GEN 1:2' } } },
        { kind: 'comment.create', fileId: '__project__', payload: { body: 'Whole project', scope: { kind: 'project' } } },
        { kind: 'cell.validate', fileId: 'f1', cellId: 'GEN 1:3', payload: { editEventId: 'e' } },
        { kind: 'source.cell.create', fileId: 'f1', cellId: 'GEN 1:4', payload: { value: 'x' } },
        { kind: 'target.cell.commit', fileId: 'f2', cellId: 'EXO 1:1', payload: { value: 'y' } },
        { kind: 'cell.audio.trim', fileId: 'f1', cellId: 'GEN 1:1', payload: {} },
      ]),
      has,
    )
    expect(r.changes).toEqual([
      { lineId: 'f1|GEN 1:1', ref: 'GEN 1:1', before: '', text: 'Al principio', ai: true },
      { kind: 'comment', lineId: 'f1|GEN 1:2', ref: 'GEN 1:2', before: '', text: 'Check @bea here', ai: true },
      { kind: 'validate', lineId: 'f1|GEN 1:3', ref: 'GEN 1:3', before: '', text: '', ai: false, editEventId: 'e' },
    ])
    // the project comment, the new source line and the line in f2 the phone hasn't loaded
    expect(r.notOnPhone).toBe(3)
    expect(r.unsupported).toBe(1)
    expect(r.missingFiles).toEqual(['f2'])
    expect(notAppliedWords(r.notOnPhone, r.unsupported)).toContain('can’t apply yet, here or on a computer')
    expect(notAppliedWords(0, 0)).toBeUndefined()
  })
})

function withBackend(run: AgentBackend['run'], extra: Partial<AgentBackend> = {}) {
  const data = makeSampleProject(1_000_000)
  const transport = new SampleTransport(data, { latencyMs: 1 }) as SampleTransport & { agent: AgentBackend }
  transport.agent = { where: 'server', run, memories: async () => [], propose: async () => ({}) as never, review: async () => ({}) as never, edit: async () => ({}) as never, ...extra }
  const store = new ProjectStore(data, SAMPLE_ME, transport, new MemoryStorage())
  store.setRole(SAMPLE_ME, 'maintainer')
  return { store, agent: new AgentController(store) }
}
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
}

describe('applying a card with words, a comment and a validation', () => {
  test('all three land through the store, and the card’s one Undo takes all three back', async () => {
    let lines: { id: string; target: string }[] = []
    const { store, agent } = withBackend(async () => {
      lines = store.chapterLines('ps1').slice(0, 3)
      const filled = store.chapterLines('ps1').find((l) => l.target.trim() && !l.validations.length)!
      return {
        text: 'Done.',
        steps: [],
        stopped: false,
        proposals: [
          {
            kind: 'proposal',
            title: 'Changes',
            alternatives: false,
            notOnPhone: 0,
            changes: [
              { lineId: lines[0]!.id, ref: 'a', before: lines[0]!.target, text: 'nuevo', ai: true },
              { kind: 'comment', lineId: lines[1]!.id, ref: 'b', before: '', text: 'Look at this word', ai: true },
              { kind: 'validate', lineId: filled.id, ref: 'c', before: '', text: '', ai: false },
            ],
          },
        ],
      } satisfies RunResult
    })
    const before = JSON.stringify(store.project.lines)
    agent.ask('Fix it', 'ps1')
    await until(() => agent.working === undefined && agent.msgs.length === 2)
    const reply = agent.msgs[1]!
    expect(agent.apply(reply.id)).toBeUndefined()
    expect(store.line(lines[0]!.id)!.target).toBe('nuevo')
    expect(store.line(lines[1]!.id)!.comments.some((c) => c.text === 'Look at this word')).toBe(true)
    expect(store.undoEntries.length).toBeGreaterThanOrEqual(3)
    expect(agent.undo(reply.id)).toBeUndefined()
    expect(JSON.stringify(store.project.lines)).toBe(before)
  })
})

describe('staged changesets', () => {
  test('a changeset frame becomes a card; approving reads the digest, commits, and settles the card', async () => {
    const calls: string[] = []
    const { agent } = withBackend(async () => ({ text: 'Prepared it.', steps: [], proposals: [], stopped: false, changesets: [{ changesetId: 'cs1', summary: 'Rename a term in 40 lines', cellCount: 40 }] }), {
      changeset: async (id) => {
        calls.push(`get ${id}`)
        return { changesetId: id, status: 'staged', digest: 'd1', summary: { events: [{ kind: 'target.cell.commit', count: 40, label: 'Change 40 translations' }], testimony: [{ kind: 'cell.validate', fileId: 'f', cellId: 'c', text: 'x' }] } }
      },
      approveAndCommit: async (id, digest) => {
        calls.push(`approve ${id} ${digest}`)
        return { status: 'committed', appliedCount: 38, staleCount: 2 }
      },
    })
    agent.ask('Rename it')
    await until(() => agent.working === undefined && agent.msgs.length === 2)
    const msg = agent.msgs[1]!
    expect(msg.card?.kind).toBe('changeset')
    const plan = await agent.loadChangeset(msg.id)
    if (typeof plan === 'string') throw new Error(plan)
    expect(changesetLines(plan)).toEqual(['Change 40 translations'])
    expect(testimonyKey(plan.summary!.testimony![0]!)).toBe('cell.validate|f|c')
    expect(await agent.approveChangeset(msg.id, plan.digest)).toContain('2 lines had changed')
    expect(calls).toEqual(['get cs1', 'approve cs1 d1'])
    const card = agent.msgs[1]!.card!
    expect(card.kind === 'changeset' && card.state).toBe('applied')
    expect(card.kind === 'changeset' && card.note).toBe('Applied to 38 lines.')
  })

  test('the server agent approves with the digest, then commits on the sync worker with a project token', async () => {
    const seen: string[] = []
    setFetcher(async (url, init) => {
      seen.push(`${init.method} ${url} ${init.headers.Authorization}${init.body ? ` ${init.body}` : ''}`)
      const body = url.includes('/commit') ? { changeset: { status: 'committed', receipt: { appliedCount: 3 } } } : { confirmationId: 'x' }
      return { ok: true, status: 200, text: async () => JSON.stringify(body), headers: { get: () => null } } as never
    })
    const a = new ServerAgent('http://id', () => 'jwt', 'p1', undefined, undefined, { base: 'http://sync', token: async (f) => `sync-${f}` })
    const r = await a.approveAndCommit('cs9', 'dig')
    expect(r).toEqual({ status: 'committed', appliedCount: 3, staleCount: undefined })
    expect(seen[0]).toBe('POST http://id/api/v2/changesets/cs9/approve Bearer jwt {"digest":"dig"}')
    expect(seen[1]).toBe('POST http://sync/api/v1/changesets/p1/cs9/commit?analytics=off Bearer sync-__project__')
  })
})

describe('attached files', () => {
  test('raw bytes with the file name header; the run sends their ids', async () => {
    let upload: { url: string; headers: Record<string, string>; size: number } | undefined
    const bytesFetch = async (url: string, init: { headers: Record<string, string>; body: Uint8Array | ArrayBuffer }) => {
      upload = { url, headers: init.headers, size: (init.body as Uint8Array).byteLength }
      return { ok: true, status: 201, text: async () => JSON.stringify({ artifactId: 'art1', fileName: 'notes.pdf', sizeBytes: 3 }) }
    }
    let runBody = ''
    const runFetch = async (_u: string, init: { body: string }) => {
      runBody = init.body
      return { ok: true, status: 200, text: async () => 'data: {"type":"done","status":"ok"}\n\n', body: null }
    }
    const a = new ServerAgent('http://id', () => 'jwt', 'p1', undefined, runFetch as never, undefined, bytesFetch as never)
    const art = await a.uploadArtifact('notes ü.pdf', 'application/pdf', new Uint8Array([1, 2, 3]))
    expect(art.artifactId).toBe('art1')
    expect(upload!.url).toBe('http://id/api/v2/projects/p1/agent-artifacts')
    expect(upload!.headers['x-artifact-name']).toBe(encodeURIComponent('notes ü.pdf'))
    expect(upload!.headers.Authorization).toBe('Bearer jwt')
    expect(upload!.size).toBe(3)
    await a.run({ text: 'Read it', sessionId: 's', artifacts: [art], hasLine: () => true })
    expect(JSON.parse(runBody).artifacts).toEqual([{ artifactId: 'art1', fileName: 'notes.pdf' }])
    await expect(a.uploadArtifact('empty', '', new Uint8Array())).rejects.toBeInstanceOf(ServerError)
  })
})

describe('the instructions (the agent’s working document)', () => {
  function api(start: string) {
    const db = { settings: { translationInstructions: start, targetLanes: ['es'], smartQuotes: true } as Record<string, unknown>, version: 4 }
    const writes: Record<string, unknown>[] = []
    const a: SettingsApi = {
      settings: async () => ({ settings: { ...db.settings }, version: db.version }),
      saveSettings: async (_p, settings, version) => {
        if (version !== db.version) throw Object.assign(new Error('conflict'), { status: 409 })
        writes.push(settings)
        db.settings = settings
        db.version += 1
        return { settings, version: db.version }
      },
    }
    return { a, db, writes }
  }
  test('saves the whole blob without the retired lane keys', async () => {
    const { a, writes } = api('Old')
    const r = await saveInstructions(a, 'p', 'New words', 'Old')
    expect(r).toEqual({ kind: 'saved', text: 'New words', version: 5 })
    expect(writes[0]).toEqual({ translationInstructions: 'New words', smartQuotes: true })
  })
  test('someone else saved meanwhile: theirs comes back, nothing is written; Save mine anyway writes', async () => {
    const { a, db, writes } = api('Theirs now')
    expect(await saveInstructions(a, 'p', 'Mine', 'What I started from')).toEqual({ kind: 'conflict', theirs: 'Theirs now', version: 4 })
    expect(writes).toHaveLength(0)
    expect((await saveInstructions(a, 'p', 'Mine', 'What I started from', true)).kind).toBe('saved')
    expect(db.settings.translationInstructions).toBe('Mine')
  })
  test('writableSettings drops only the retired lane keys', () => {
    expect(writableSettings({ sourceLanguage: 'en', targetLanguage: 'es', targetLanes: [], archivedLanes: [], a: 1 })).toEqual({ a: 1 })
  })
})

describe('Autopilot and the AI model', () => {
  test('presets read the stored mode; an odd combination is Custom, not forced', () => {
    expect(agentModeOf(undefined)).toEqual({ initiative: false, react: false, scope: 'full' })
    expect(presetOf(agentModeOf({ agentMode: { initiative: true, react: true, scope: 'full' } }))).toBe('fullAutopilot')
    expect(presetOf(agentModeOf({ agentMode: { initiative: false, react: true, scope: 'qa' } }))).toBe('qaOnly')
    expect(presetOf({ initiative: true, react: false, scope: 'qa' })).toBe('custom')
    expect(presetName({ initiative: true, react: false, scope: 'qa' })).toBe('Custom: takes on work')
    expect(AGENT_PRESETS.map((p) => p.name)).toEqual(['Autopilot', 'Reacting', 'QA only', 'Draft only', 'Manual'])
  })
  test('the overview in words, and when to read it again', () => {
    const o = { files: [{ fileId: 'f', runId: 'r', status: 'running', doneSpans: 3, totalSpans: 10, failedSpans: 0, proposedDrafts: 5, appliedDrafts: 0 }], activeRuns: 1, doneSpans: 3, totalSpans: 10, failedSpans: 0, proposedDrafts: 5, appliedDrafts: 0 }
    expect(autopilotBusy(o)).toBe(true)
    expect(autopilotWords(o)).toBe('3 of 10 passages done · 5 drafts waiting for a person')
    expect(autopilotBusy({ ...o, files: [{ ...o.files[0]!, status: 'done' }] })).toBe(false)
    expect(autopilotWords(undefined)).toBe('Not running')
  })
  test('the overview: 404 means this server has no Autopilot', async () => {
    setFetcher(async () => ({ ok: false, status: 404, text: async () => '{"error":"not found"}', headers: { get: () => null } }) as never)
    const a = new ServerAgent('http://id', () => 'jwt', 'p1')
    expect(await a.autopilot()).toBeUndefined()
  })
  test('where drafts come from: only the changed fields, other drafting fields kept, blank removes', () => {
    const stored = { draftingSettings: { provider: 'frontier', model: 'old', temperature: 0.4 } }
    expect(draftingOf(stored)).toEqual({ provider: 'frontier', model: 'old', endpoint: '' })
    expect(withDrafting(stored, { provider: 'custom', model: ' gpt ', endpoint: 'https://x.test/v1' })).toEqual({ provider: 'custom', model: 'gpt', endpoint: 'https://x.test/v1', temperature: 0.4 })
    expect(withDrafting(stored, { model: '' })).toEqual({ provider: 'frontier', temperature: 0.4 })
    expect(draftingWords({ provider: 'frontier', model: '', endpoint: '' })).toBe('Aquilla AI')
    expect(endpointProblem('api.x.test')).toBe('Start the address with https://')
    expect(endpointProblem('https://api.x.test/v1')).toBeUndefined()
  })
})

describe('review fixes Dec 16: approving an agent’s plan, and validations pinned to the words checked', () => {
  test('only a live card or a session-staged plan is committed on approval (#10)', async () => {
    expect(commitsOnApproval({ live: true })).toBe(true)
    expect(commitsOnApproval({ credentialId: 'session' })).toBe(true)
    expect(commitsOnApproval({ credentialId: 'cred-agent-1' })).toBe(false)
    expect(commitsOnApproval({})).toBe(false)
    const seen: string[] = []
    setFetcher(async (url, init) => {
      seen.push(`${init.method} ${url}`)
      return { ok: true, status: 200, text: async () => '{}', headers: { get: () => null } } as never
    })
    const a = new ServerAgent('http://id', () => 'jwt', 'p1', undefined, undefined, { base: 'http://sync', token: async (f) => `sync-${f}` })
    expect(await a.approveAndCommit('cs9', 'dig', false)).toEqual({ status: 'approved' })
    expect(seen).toEqual(['POST http://id/api/v2/changesets/cs9/approve'])
  })

  test('an agent’s plan (no digest on the frame) is approved, not committed; the card waits for the agent', async () => {
    const calls: string[] = []
    const { agent } = withBackend(async () => ({ text: 'Prepared it.', steps: [], proposals: [], stopped: false, changesets: [{ changesetId: 'cs2', summary: 'Rename', cellCount: 4 }] }), {
      changeset: async (id) => ({ changesetId: id, status: 'staged', digest: 'd2', credentialId: 'cred-9' }),
      approveAndCommit: async (id, digest, commit) => {
        calls.push(`approve ${id} ${digest} commit=${commit}`)
        return { status: commit ? 'committed' : 'approved' }
      },
    })
    agent.ask('Rename it')
    await until(() => agent.working === undefined && agent.msgs.length === 2)
    const msg = agent.msgs[1]!
    const plan = await agent.loadChangeset(msg.id)
    if (typeof plan === 'string') throw new Error(plan)
    expect(await agent.approveChangeset(msg.id, plan.digest)).toBeUndefined()
    expect(calls).toEqual(['approve cs2 d2 commit=false'])
    const card = agent.msgs[1]!.card!
    expect(card.kind === 'changeset' && card.state).toBe('approved')
  })

  test('a validation applies only while the line still has the words the agent checked (#11)', () => {
    const { store } = withBackend(async () => ({ text: '', steps: [], proposals: [], stopped: false }))
    const line = store.chapterLines('ps1').find((l) => l.target.trim())!
    let head = 'e1'
    store.transportRef = { baseOf: () => ({ head, target: line.target }) }
    const v = { kind: 'validate' as const, lineId: line.id, ref: 'x', before: '', text: '', ai: false, editEventId: 'e1' }
    expect(validationStillFits(v, store)).toBe(true)
    head = 'e2'
    expect(validationStillFits(v, store)).toBe(false)
    // the same card gives the line new words: the validation is of those
    expect(validationStillFits(v, store, [{ lineId: line.id, ref: 'x', before: '', text: 'nuevo', ai: true }])).toBe(true)
    // an unsent edit of mine on the line
    head = 'e1'
    store.transportRef = { baseOf: () => ({ head, target: 'older words' }) }
    expect(validationStillFits(v, store)).toBe(false)
    // no edit id (an older server): as before
    expect(validationStillFits({ ...v, editEventId: undefined }, store)).toBe(true)
  })
})

describe('slow networks (review #26, #27)', () => {
  test('attaching a file that never finishes ends with a message', async () => {
    let aborted = false
    const bytesFetch = (_u: string, init: { signal?: AbortSignal }) =>
      new Promise<never>(() => {
        init.signal?.addEventListener('abort', () => (aborted = true))
      })
    const a = new ServerAgent('http://id', () => 'jwt', 'p1', undefined, undefined, undefined, bytesFetch as never)
    a.artifactTimeoutMs = 20
    await expect(a.uploadArtifact('a.txt', 'text/plain', new Uint8Array([1]))).rejects.toThrow('took too long')
    expect(aborted).toBe(true)
  })

  test('Autopilot’s overview: a timed read waits for the last one, and an old answer never replaces a newer one', async () => {
    const { newestOnly } = await import('../src/data/poll')
    const answers: ((v: string) => void)[] = []
    const shown: string[] = []
    const read = newestOnly(() => new Promise<string>((r) => answers.push(r)), (v) => shown.push(v), () => undefined)
    void read({ timed: true })
    void read({ timed: true }) // skipped: the first is still on the way
    expect(answers.length).toBe(1)
    void read() // after an action: asked anyway
    expect(answers.length).toBe(2)
    answers[1]!('newer')
    await new Promise((r) => setTimeout(r, 1))
    answers[0]!('older')
    await new Promise((r) => setTimeout(r, 1))
    expect(shown).toEqual(['newer'])
  })
})
