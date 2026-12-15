// The agent's two backends. The chat, cards and memory screens are the same for both:
//   - ServerAgent: the website's agent on the identity worker (POST /api/v1/ai/agent/run, the same SSE frames the
//     website reads in src/lib/agent/agent-client.ts). The server reads the project, calls the model and STAGES
//     changes as proposals; nothing is written until a person taps Apply, and Apply goes through the phone's store
//     (normal events, the outbox, one Undo), as the website's apply.ts does. Each chat is one server session
//     (sessionId), so the server keeps the conversation. Memory is the project's agent memory
//     (/api/v2/projects/:id/agent-memory): proposals, approve/turn down (project leads), notes, edits.
//   - The phone's own answers (think() in agent.ts), kept for the sample ("Sample, no server") and the tests.
//
// Streaming: NitroUI's fetch (nitro-networking) gives `response.body` as a ReadableStream that yields chunks while
// the answer downloads, so steps show as the server sends them. When a fetch has no body stream, the whole answer
// is read with text() and the frames are replayed in order.

import { plain, splitLineId, lineIdOf } from './cells'
import { request, uuidv7 } from './net'
import { ServerError } from './server'
import { plural } from './words'

// ---------------------------------------------------------------- the wire (a subset of src/lib/agent/protocol.ts)

export type StagedEvent = {
  kind: string
  fileId?: string
  cellId?: string
  payload: Record<string, unknown>
  display?: { canonicalRef?: string; fileName?: string; before?: string; after?: string }
}
export type WireProposal = { proposalId: string; runId: string; events: StagedEvent[]; summary: string; alternatives?: boolean }

export type AgentFrame =
  | { type: 'run_start'; runId: string; sessionId?: string }
  | { type: 'assistant_delta'; text: string }
  | { type: 'code_start'; step: number; kind: string; summary: string }
  | { type: 'code_result'; step: number; ok: boolean; summary: string }
  | { type: 'proposal'; proposal: WireProposal }
  | { type: 'progress'; label: string; done?: number; total?: number }
  | { type: 'memory.proposed'; memoryId: string; path: string; preview: string }
  | { type: 'changeset.staged'; summary: string; cellCount: number }
  | { type: 'budget.exhausted'; reason?: string }
  | { type: 'done'; runId: string; status: 'ok' | 'capped' | 'error' }
  | { type: 'error'; message: string }
  | { type: string; [k: string]: unknown }

/** Splits an SSE byte stream into frames; lines may break anywhere between chunks. */
export class SseReader {
  private buffer = ''
  constructor(private readonly onFrame: (f: AgentFrame) => void) {}
  push(text: string) {
    this.buffer += text
    let i: number
    while ((i = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, i).replace(/\r$/, '')
      this.buffer = this.buffer.slice(i + 1)
      this.line(line)
    }
  }
  end() {
    if (this.buffer.trim()) this.line(this.buffer.trim())
    this.buffer = ''
  }
  private line(line: string) {
    if (!line.startsWith('data:')) return
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') return
    try {
      this.onFrame(JSON.parse(payload) as AgentFrame)
    } catch {
      // A broken frame never ends a run that is otherwise fine (the website does the same)
    }
  }
}

// ---------------------------------------------------------------- what the screens get

/** One change the agent proposes for one line, ready for the store. */
export type ProposedChange = { lineId: string; ref: string; before: string; text: string; ai: boolean }

export type RunEvent =
  | { kind: 'step'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'proposal'; title: string; changes: ProposedChange[]; alternatives: boolean; notOnPhone: number }
  | { kind: 'memory' }

export type RunResult = { text: string; steps: string[]; proposals: Extract<RunEvent, { kind: 'proposal' }>[]; stopped: boolean; error?: string }

export type ServerMemory = { id: string; path: string; content: string; status: 'proposed' | 'approved' | 'rejected' | 'archived'; createdBy: string | null; humanEdited?: boolean; version?: number; createdAt: string; updatedAt?: string }

const KIND_STEP: Record<string, string> = {
  read: 'Read',
  examples: 'Looked at validated examples for',
  search: 'Searched for',
  draft: 'Drafted',
  emit: 'Prepared changes for',
  sql: 'Looked up',
  docs: 'Read the guide on',
  aquifer: 'Looked in Bible resources for',
}

/** A step in plain words: "Read Genesis 1" rather than "read :file". */
export function stepText(kind: string, summary: string): string {
  const what = summary.replace(/^:file$/, 'this file').replace(/^:cell$/, 'this line').trim()
  const verb = KIND_STEP[kind] ?? 'Worked on'
  return what ? `${verb} ${what}` : verb.replace(/ (for|on)$/, '')
}

/** Turns a staged proposal into changes on lines the phone has. Kinds other than a translation commit are counted. */
export function changesOf(p: WireProposal, hasLine: (lineId: string) => boolean): { changes: ProposedChange[]; notOnPhone: number } {
  const changes: ProposedChange[] = []
  let notOnPhone = 0
  for (const e of p.events) {
    if (e.kind !== 'target.cell.commit' || !e.fileId || !e.cellId) {
      notOnPhone += 1
      continue
    }
    const lineId = lineIdOf(e.fileId, e.cellId)
    if (!hasLine(lineId)) {
      notOnPhone += 1
      continue
    }
    const value = typeof e.payload.value === 'string' ? e.payload.value : e.display?.after ?? ''
    changes.push({
      lineId,
      ref: e.display?.canonicalRef ?? splitLineId(lineId).cellId,
      before: plain(e.display?.before ?? ''),
      text: plain(value),
      ai: e.payload.ai_suggestion === true || e.payload.ai_draft !== undefined,
    })
  }
  return { changes, notOnPhone }
}

/**
 * The card's title in plain words ("Drafts for 10 lines, GEN 1:1 to GEN 1:10"). The server's own summary names event
 * kinds and file names ("Stage 10 events: 10× target.cell.commit …"), so it's used only when nothing here applies.
 */
export function proposalTitle(p: WireProposal, changes: ProposedChange[]): string {
  if (changes.length === 0) return p.summary || 'Changes to check'
  const what = p.alternatives ? 'Other wordings' : changes.every((c) => c.ai) ? 'Drafts' : 'Changes'
  const n = `${changes.length} line${changes.length === 1 ? '' : 's'}`
  const first = changes[0]!.ref
  const last = changes[changes.length - 1]!.ref
  return `${what} for ${changes.length === 1 ? first : `${n}, ${first} to ${last}`}`
}

export interface AgentBackend {
  readonly where: 'server'
  /** Asks one question in a chat; `onEvent` hears steps and cards as they arrive. Rejects only on a failed request. */
  run(o: { text: string; sessionId: string; fileId?: string; cellId?: string; signal?: AbortSignal; hasLine: (lineId: string) => boolean; onEvent?: (e: RunEvent) => void }): Promise<RunResult>
  memories(): Promise<ServerMemory[]>
  propose(path: string, content: string): Promise<ServerMemory>
  review(id: string, action: 'approve' | 'reject'): Promise<ServerMemory>
  edit(id: string, content: string): Promise<ServerMemory>
}

export const newSessionId = () => uuidv7()

type StreamResponse = { ok: boolean; status: number; text(): Promise<string>; body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null }
type StreamFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<StreamResponse>

/** The website's agent, over the identity worker. */
export class ServerAgent implements AgentBackend {
  readonly where = 'server' as const
  constructor(
    private readonly identityBase: string,
    private readonly token: () => string,
    private readonly projectId: string,
    /**
     * The language lane the phone works in (its id, or the legacy tag), sent as the website's context.lane. Without
     * it the server can't find the translations it drafts over: it reads every line as empty.
     */
    private readonly lane: () => string | undefined = () => undefined,
    private readonly fetchImpl: StreamFetch = (url, init) => (globalThis as unknown as { fetch: StreamFetch }).fetch(url, init),
  ) {}

  async run(o: Parameters<AgentBackend['run']>[0]): Promise<RunResult> {
    const result: RunResult = { text: '', steps: [], proposals: [], stopped: false }
    const emit = (e: RunEvent) => {
      if (e.kind === 'step') result.steps.push(e.text)
      if (e.kind === 'text') result.text += e.text
      if (e.kind === 'proposal') result.proposals.push(e)
      o.onEvent?.(e)
    }
    // Text from a later turn (after a step or a card) starts a new paragraph instead of running on ("patterns.I")
    let afterOther = false
    const onFrame = (f: AgentFrame) => {
      if (f.type !== 'assistant_delta') afterOther = afterOther || f.type === 'code_start' || f.type === 'proposal' || f.type === 'progress'
      switch (f.type) {
        case 'assistant_delta': {
          let text = String((f as { text: string }).text ?? '')
          if (afterOther && result.text && !/\s$/.test(result.text) && text && !/^\s/.test(text)) text = `\n\n${text}`
          afterOther = false
          emit({ kind: 'text', text })
          break
        }
        case 'code_start': {
          const c = f as { kind: string; summary: string }
          emit({ kind: 'step', text: stepText(c.kind, c.summary) })
          break
        }
        case 'code_result': {
          const c = f as { ok: boolean; summary: string }
          if (!c.ok) emit({ kind: 'step', text: `That didn’t work: ${c.summary}` })
          break
        }
        case 'progress':
          emit({ kind: 'step', text: String((f as { label: string }).label) })
          break
        case 'proposal': {
          const p = (f as { proposal: WireProposal }).proposal
          const { changes, notOnPhone } = changesOf(p, o.hasLine)
          emit({ kind: 'proposal', title: proposalTitle(p, changes), changes, alternatives: !!p.alternatives, notOnPhone })
          break
        }
        case 'memory.proposed':
          emit({ kind: 'memory' })
          break
        case 'changeset.staged':
          emit({ kind: 'step', text: `Prepared a bigger change (${plural((f as { cellCount: number }).cellCount, 'line')}) to look over on a computer` })
          break
        case 'budget.exhausted':
          result.error = (f as { reason?: string }).reason === 'weekly_allowance' ? 'Your organization’s AI allowance for this week is used up.' : 'This question reached its spending limit, so it stopped.'
          break
        case 'error':
          result.error = String((f as { message: string }).message || 'The agent ran into a problem.')
          break
        case 'done':
          if ((f as { status: string }).status === 'error' && !result.error) result.error = 'The agent ran into a problem.'
          break
      }
    }
    const body = JSON.stringify({
      projectId: this.projectId,
      sessionId: o.sessionId,
      messages: [{ role: 'user', content: o.text }],
      ...(o.fileId || this.lane() ? { context: { ...(o.fileId ? { fileId: o.fileId } : {}), ...(o.cellId ? { cellId: o.cellId } : {}), ...(this.lane() ? { lane: this.lane() } : {}) } } : {}),
    })
    let res: StreamResponse
    try {
      res = await this.fetchImpl(`${this.identityBase}/api/v1/ai/agent/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${this.token()}` },
        body,
        signal: o.signal,
      })
    } catch (e) {
      if (o.signal?.aborted) return { ...result, stopped: true }
      throw new ServerError('The agent needs a connection. Your question is kept and asked when you’re back online.', 'offline')
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      let message = ''
      try {
        const j = JSON.parse(text) as { message?: string; error?: string }
        message = j.message || j.error || ''
      } catch {
        message = text.slice(0, 200)
      }
      if (res.status === 401) throw new ServerError('Sign in again to use the agent.', 'auth', 401)
      if (res.status === 403) throw new ServerError(message && message !== 'forbidden' ? message : 'Your role in this project doesn’t include the agent.', 'refused', 403)
      if (res.status === 402 || res.status === 429) throw new ServerError(message || 'The AI allowance is used up for now.', 'refused', res.status)
      throw new ServerError(message || `The agent couldn’t answer (${res.status}).`, res.status >= 500 ? 'failed' : 'refused', res.status)
    }
    const reader = new SseReader(onFrame)
    try {
      const stream = res.body?.getReader()
      if (stream) {
        const decoder = new TextDecoder()
        while (true) {
          if (o.signal?.aborted) {
            await stream.cancel().catch(() => undefined)
            return { ...result, stopped: true }
          }
          const { done, value } = await stream.read()
          if (done) break
          if (value) reader.push(decoder.decode(value, { stream: true }))
        }
      } else {
        reader.push(await res.text())
      }
      reader.end()
    } catch (e) {
      if (o.signal?.aborted) return { ...result, stopped: true }
      // The answer was cut off: keep what arrived, and say so
      reader.end()
      result.error = result.error ?? 'The connection dropped before the answer finished.'
    }
    return result
  }

  private mem<T>(path: string, o: { method?: 'GET' | 'POST' | 'PATCH'; body?: unknown } = {}) {
    return request<T>(`${this.identityBase}/api/v2/projects/${encodeURIComponent(this.projectId)}/agent-memory${path}`, { token: this.token(), method: o.method, body: o.body })
  }

  async memories(): Promise<ServerMemory[]> {
    const r = await this.mem<{ memories: ServerMemory[] }>('')
    return (r.data.memories ?? []).filter((m) => m.status === 'proposed' || m.status === 'approved')
  }

  async propose(path: string, content: string): Promise<ServerMemory> {
    const r = await this.mem<{ memory: ServerMemory }>('', { method: 'POST', body: { path, content } })
    return r.data.memory
  }

  async review(id: string, action: 'approve' | 'reject'): Promise<ServerMemory> {
    try {
      const r = await this.mem<{ memory: ServerMemory }>(`/${encodeURIComponent(id)}/review`, { method: 'POST', body: { action } })
      return r.data.memory
    } catch (e) {
      if (e instanceof ServerError && e.status === 403) throw new ServerError('Project leads and up decide what the agent remembers.', 'refused', 403)
      if (e instanceof ServerError && e.status === 409) throw new ServerError('Someone already decided on this one. The list is refreshed.', 'refused', 409)
      throw e
    }
  }

  async edit(id: string, content: string): Promise<ServerMemory> {
    try {
      const r = await this.mem<{ memory: ServerMemory }>(`/${encodeURIComponent(id)}`, { method: 'PATCH', body: { content } })
      return r.data.memory
    } catch (e) {
      if (e instanceof ServerError && e.status === 403) throw new ServerError('Project leads edit what the agent remembers (or you, on your own proposal).', 'refused', 403)
      throw e
    }
  }
}

/** A memory path for a note a person writes on the phone (the server keys memory by path). */
export function notePath(text: string, now = Date.now()): string {
  const slug = text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'note'
  return `decisions/${slug}-${now.toString(36)}.md`
}
