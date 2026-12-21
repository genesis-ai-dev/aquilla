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

import { fromWireMentions, plain, splitLineId, lineIdOf } from './cells'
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
  | { type: 'changeset.staged'; changesetId: string; summary: string; cellCount: number; digest?: string; kinds?: string[] }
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

/**
 * One change the agent proposes for one line, ready for the store. No `kind` (or 'text'): new words for the line
 * (target.cell.commit, or target.cell.create on a line with no translation yet). 'comment': a comment on the line
 * (comment.create; `text` is its body). 'validate': a validation of the line's words (cell.validate).
 */
export type ProposedChange = {
  kind?: 'text' | 'comment' | 'validate'
  lineId: string
  ref: string
  before: string
  text: string
  ai: boolean
  /**
   * A validation's edit: the translation version the agent checked (cell.validate's editEventId). Applied only while
   * the line still has those words, so a validation never lands on words nobody reviewed (the website's apply.ts pins
   * the validation to the same edit).
   */
  editEventId?: string
}

/**
 * A bigger change the agent staged for a person to approve (changeset.staged). `live`: the frame carried a digest, so
 * approving also applies it (the website's LiveChangesetCard); without one, the agent applies it itself once a person
 * approves (the website's legacy card), and the phone must not commit it too.
 */
export type StagedChangeset = { changesetId: string; summary: string; cellCount: number; live?: boolean }

export type RunEvent =
  | { kind: 'step'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'proposal'; title: string; changes: ProposedChange[]; alternatives: boolean; notOnPhone: number; unsupported?: number; wire?: WireProposal }
  | { kind: 'changeset'; changeset: StagedChangeset }
  | { kind: 'memory' }

export type RunResult = { text: string; steps: string[]; proposals: Extract<RunEvent, { kind: 'proposal' }>[]; changesets?: StagedChangeset[]; stopped: boolean; error?: string }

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

/** The kinds the website's Apply supports (src/lib/agent/role-floors.ts SUPPORTED_APPLY_KINDS). */
export const WEBSITE_APPLY_KINDS = ['target.cell.commit', 'target.cell.create', 'source.cell.create', 'comment.create', 'cell.validate'] as const

/**
 * Turns a staged proposal into changes the phone applies through its store: new words (commit or create), comments
 * on a line, and validations. Counted instead:
 *   - `notOnPhone`: kinds the website applies but the phone doesn't (a new source line; a comment on a whole file or
 *     the project), and lines the phone doesn't have;
 *   - `unsupported`: kinds neither app applies (the website blocks those too);
 *   - `missingFiles`: files whose lines the phone hasn't loaded yet (load them and ask again to apply those too).
 */
export function changesOf(
  p: WireProposal,
  hasLine: (lineId: string) => boolean,
): { changes: ProposedChange[]; notOnPhone: number; unsupported?: number; missingFiles?: string[] } {
  const changes: ProposedChange[] = []
  let notOnPhone = 0
  let unsupported = 0
  const missing = new Set<string>()
  for (const e of p.events) {
    if (!(WEBSITE_APPLY_KINDS as readonly string[]).includes(e.kind)) {
      unsupported += 1
      continue
    }
    const scope = e.payload.scope as { kind?: string; fileId?: string; cellId?: string } | undefined
    const fileId = e.fileId ?? scope?.fileId
    const cellId = e.cellId ?? scope?.cellId
    if (e.kind === 'source.cell.create' || !fileId || !cellId || (e.kind === 'comment.create' && scope && scope.kind !== 'cell')) {
      notOnPhone += 1
      continue
    }
    const lineId = lineIdOf(fileId, cellId)
    if (!hasLine(lineId)) {
      notOnPhone += 1
      missing.add(fileId)
      continue
    }
    const ref = e.display?.canonicalRef ?? splitLineId(lineId).cellId
    if (e.kind === 'comment.create') {
      const body = typeof e.payload.body === 'string' ? fromWireMentions(e.payload.body) : ''
      if (!body.trim()) {
        notOnPhone += 1
        continue
      }
      changes.push({ kind: 'comment', lineId, ref, before: '', text: body, ai: true })
      continue
    }
    if (e.kind === 'cell.validate') {
      const editEventId = typeof e.payload.editEventId === 'string' ? e.payload.editEventId : undefined
      changes.push({ kind: 'validate', lineId, ref, before: '', text: '', ai: false, ...(editEventId ? { editEventId } : {}) })
      continue
    }
    const value = typeof e.payload.value === 'string' ? e.payload.value : e.display?.after ?? ''
    changes.push({
      lineId,
      ref,
      before: plain(e.display?.before ?? ''),
      text: plain(value),
      ai: e.payload.ai_suggestion === true || e.payload.ai_draft !== undefined,
    })
  }
  return { changes, notOnPhone, ...(unsupported ? { unsupported } : {}), ...(missing.size ? { missingFiles: [...missing] } : {}) }
}

/** What the card says about the changes it can't apply here, or undefined when there are none. */
export function notAppliedWords(notOnPhone: number, unsupported = 0): string | undefined {
  const parts: string[] = []
  if (notOnPhone > 0) parts.push(`${notOnPhone} more change${notOnPhone === 1 ? '' : 's'} (a new source line, or a note on a whole file) can be applied on a computer.`)
  if (unsupported > 0) parts.push(`${unsupported} change${unsupported === 1 ? '' : 's'} of a kind Aquilla can’t apply yet, here or on a computer; ask the agent another way.`)
  return parts.length ? parts.join(' ') : undefined
}

/**
 * The card's title in plain words ("Drafts for 10 lines, GEN 1:1 to GEN 1:10"). The server's own summary names event
 * kinds and file names ("Stage 10 events: 10× target.cell.commit …"), so it's used only when nothing here applies.
 */
export function proposalTitle(p: WireProposal, changes: ProposedChange[]): string {
  if (changes.length === 0) return p.summary || 'Changes to check'
  const what = p.alternatives ? 'Other wordings' : changes.every((c) => c.kind === 'comment') ? 'Comments' : changes.every((c) => c.kind === 'validate') ? 'Validations' : changes.every((c) => c.ai && !c.kind) ? 'Drafts' : 'Changes'
  const n = `${changes.length} line${changes.length === 1 ? '' : 's'}`
  const first = changes[0]!.ref
  const last = changes[changes.length - 1]!.ref
  return `${what} for ${changes.length === 1 ? first : `${n}, ${first} to ${last}`}`
}

export interface AgentBackend {
  readonly where: 'server'
  /** Asks one question in a chat; `onEvent` hears steps and cards as they arrive. Rejects only on a failed request. */
  run(o: { text: string; sessionId: string; fileId?: string; cellId?: string; artifacts?: AgentArtifact[]; signal?: AbortSignal; hasLine: (lineId: string) => boolean; onEvent?: (e: RunEvent) => void }): Promise<RunResult>
  /** A file for the agent to read (POST /api/v2/projects/:id/agent-artifacts, raw bytes). */
  uploadArtifact?(fileName: string, mimeType: string, bytes: Uint8Array): Promise<AgentArtifact>
  changeset?(id: string): Promise<ChangesetApproval>
  /** Approves; commits too only when `commit` (commitsOnApproval). Not committed: status 'approved'. */
  approveAndCommit?(id: string, digest: string, commit?: boolean): Promise<ChangesetCommit>
  rejectChangeset?(id: string): Promise<void>
  autopilot?(): Promise<AutopilotOverview | undefined>
  startAutopilot?(): Promise<AutopilotStart>
  controlRun?(runId: string, action: 'pause' | 'resume' | 'terminate'): Promise<void>
  memories(): Promise<ServerMemory[]>
  propose(path: string, content: string): Promise<ServerMemory>
  review(id: string, action: 'approve' | 'reject'): Promise<ServerMemory>
  edit(id: string, content: string): Promise<ServerMemory>
}

export type AgentArtifact = { artifactId: string; fileName: string; sizeBytes?: number }

/** The most files one question may carry (the server's limit) and the largest one (25 MB). */
export const MAX_ARTIFACTS = 10
export const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024

/** A staged changeset as the approval page reads it (GET /api/v2/changesets/:id/approval). */
export type ChangesetApproval = {
  changesetId: string
  status: string
  /** Who staged it: 'session' = a person's own session (nobody else will commit it); else an agent's credential. */
  credentialId?: string
  digest: string
  summary?: {
    events?: { kind: string; count: number; label?: string; testimony?: boolean }[]
    testimony?: { kind: string; fileId: string; cellId: string; text: string }[]
    warnings?: { message: string }[]
    structure?: { cellsAdded: number; cellsRemoved: number }
    membershipChanges?: string[]
    settingsChanges?: Record<string, string>
  } | null
  changes?: { items?: { cellId: string }[] } | null
  expiresAt?: string
}
export type ChangesetCommit = { status: string; appliedCount?: number; staleCount?: number }

/**
 * Whether approving a changeset also has to commit it (the website's needsCommitOnApproval and LiveChangesetCard):
 * a plan staged from a person's session has nobody else to commit it, and a live chat card owns its commit. An agent's
 * plan otherwise is committed by the agent, which waits for the approval: committing it here too would race it.
 */
export function commitsOnApproval(o: { live?: boolean; credentialId?: string }): boolean {
  return !!o.live || o.credentialId === 'session'
}

/** One line per kind of change in a changeset, in the server's own words where it gives them. */
export function changesetLines(a: ChangesetApproval): string[] {
  const s = a.summary ?? {}
  const out: string[] = []
  for (const e of s.events ?? []) out.push(e.label ?? `${e.count} × ${e.kind}`)
  for (const m of s.membershipChanges ?? []) out.push(m)
  for (const [k, v] of Object.entries(s.settingsChanges ?? {})) out.push(`Setting ${k}: ${v}`)
  if (s.structure) out.push(`${plural(s.structure.cellsAdded, 'line')} added, ${plural(s.structure.cellsRemoved, 'line')} removed`)
  return out
}

/** Each validation in a changeset needs its own tick before Approve (the website's testimony rule). */
export function testimonyKey(t: { kind: string; fileId: string; cellId: string }) {
  return `${t.kind}|${t.fileId}|${t.cellId}`
}

export type AutopilotFile = { fileId: string; runId: string; status: string; doneSpans: number; totalSpans: number; failedSpans: number; proposedDrafts: number; appliedDrafts: number; lastError?: string | null; currentSpanLabel?: string | null }
export type AutopilotOverview = { files: AutopilotFile[]; activeRuns: number; doneSpans: number; totalSpans: number; failedSpans: number; proposedDrafts: number; appliedDrafts: number }
export type AutopilotStart = { started: { runId: string; fileId: string }[]; skipped: { fileId: string; reason: string }[]; deferred?: { count: number } }

/** Whether any file is still working (the overview is read again every 4 s while one is). */
export function autopilotBusy(o: AutopilotOverview | undefined): boolean {
  return !!o?.files.some((f) => /^(running|pausing|queued|starting)$/.test(f.status))
}

/** The overview in one line ("12 of 40 passages done · 30 drafts waiting for a person"). */
export function autopilotWords(o: AutopilotOverview | undefined): string {
  if (!o || o.files.length === 0) return 'Not running'
  const parts = [`${o.doneSpans} of ${plural(o.totalSpans, 'passage')} done`]
  if (o.proposedDrafts) parts.push(`${plural(o.proposedDrafts, 'draft')} waiting for a person`)
  if (o.failedSpans) parts.push(`${o.failedSpans} failed`)
  return parts.join(' · ')
}

export const newSessionId = () => uuidv7()

type StreamResponse = { ok: boolean; status: number; text(): Promise<string>; body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null }
type BytesFetch = (url: string, init: { method: string; headers: Record<string, string>; body: Uint8Array | ArrayBuffer; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>

/** How long attaching one file may take before the phone gives up and says so (25 MB on a slow network). */
export const ARTIFACT_TIMEOUT_MS = 120_000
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
    /** The sync worker, for committing an approved changeset with a project sync token. */
    private readonly sync?: { base: string; token: (fileId: string) => Promise<string> },
    private readonly bytesFetch: BytesFetch = (url, init) => (globalThis as unknown as { fetch: BytesFetch }).fetch(url, init),
  ) {}

  /** How long attaching a file may take (ARTIFACT_TIMEOUT_MS; shorter in tests). */
  artifactTimeoutMs = ARTIFACT_TIMEOUT_MS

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
          const { changes, notOnPhone, unsupported } = changesOf(p, o.hasLine)
          emit({ kind: 'proposal', title: proposalTitle(p, changes), changes, alternatives: !!p.alternatives, notOnPhone, ...(unsupported ? { unsupported } : {}), wire: p })
          break
        }
        case 'memory.proposed':
          emit({ kind: 'memory' })
          break
        case 'changeset.staged': {
          const c = f as { changesetId?: string; summary?: string; cellCount?: number; digest?: string }
          if (c.changesetId) {
            const changeset: StagedChangeset = { changesetId: c.changesetId, summary: c.summary ?? '', cellCount: c.cellCount ?? 0, ...(c.digest !== undefined ? { live: true } : {}) }
            result.changesets = [...(result.changesets ?? []), changeset]
            emit({ kind: 'changeset', changeset })
          }
          break
        }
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
      ...(o.artifacts?.length ? { artifacts: o.artifacts.slice(0, MAX_ARTIFACTS).map((a) => ({ artifactId: a.artifactId, fileName: a.fileName })) } : {}),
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

  private v2<T>(path: string, o: { method?: 'GET' | 'POST'; body?: unknown } = {}) {
    return request<T>(`${this.identityBase}/api/v2${path}`, { token: this.token(), method: o.method, body: o.body, timeoutMs: 30_000 })
  }
  private get project() {
    return `/projects/${encodeURIComponent(this.projectId)}`
  }

  async uploadArtifact(fileName: string, mimeType: string, bytes: Uint8Array): Promise<AgentArtifact> {
    if (bytes.byteLength === 0) throw new ServerError('That file is empty.', 'refused', 400)
    if (bytes.byteLength > MAX_ARTIFACT_BYTES) throw new ServerError('That file is over 25 MB, the most the agent reads.', 'refused', 413)
    let res: { ok: boolean; status: number; text(): Promise<string> }
    let text: string
    // A file that never finishes going up (a dropped network) ends with a message instead of spinning forever
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort()
        reject(new ServerError('Attaching the file took too long. Check the connection and try again.', 'offline'))
      }, this.artifactTimeoutMs)
    })
    try {
      try {
        res = await Promise.race([
          this.bytesFetch(`${this.identityBase}/api/v2${this.project}/agent-artifacts`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${this.token()}`, 'x-artifact-name': encodeURIComponent(fileName), 'Content-Type': mimeType || 'application/octet-stream' },
            body: bytes,
            signal: abort.signal,
          }),
          timedOut,
        ])
      } catch (e) {
        if (e instanceof ServerError) throw e
        throw new ServerError('Attaching a file needs a connection.', 'offline')
      }
      text = await Promise.race([res.text().catch(() => ''), timedOut])
    } finally {
      clearTimeout(timer)
    }
    let data: { artifactId?: string; fileName?: string; sizeBytes?: number; error?: { code?: string; message?: string } | string; message?: string } = {}
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      data = {}
    }
    if (!res.ok || !data.artifactId) {
      const message = typeof data.error === 'object' ? data.error?.message : data.message || (typeof data.error === 'string' ? data.error : undefined)
      if (res.status === 401) throw new ServerError('Sign in again to attach a file.', 'auth', 401)
      if (res.status === 403) throw new ServerError('Contributors and up attach files for the agent.', 'refused', 403)
      throw new ServerError(message || `The file couldn’t be attached (${res.status}).`, res.status >= 500 ? 'failed' : 'refused', res.status)
    }
    return { artifactId: data.artifactId, fileName: data.fileName ?? fileName, sizeBytes: data.sizeBytes }
  }

  async changeset(id: string): Promise<ChangesetApproval> {
    const r = await this.v2<ChangesetApproval>(`/changesets/${encodeURIComponent(id)}/approval`)
    return r.data
  }

  /**
   * Approve with the digest the approval page read, then (when `commit`) commit it, as the website's Approve & apply
   * does. Without `commit` the agent that staged it commits it (it is waiting for this approval).
   */
  async approveAndCommit(id: string, digest: string, commit = true): Promise<ChangesetCommit> {
    if (commit && !this.sync) throw new ServerError('This server can’t apply bigger changes from the phone.', 'refused')
    await this.v2(`/changesets/${encodeURIComponent(id)}/approve`, { method: 'POST', body: { digest } })
    if (!commit || !this.sync) return { status: 'approved' }
    const token = await this.sync.token('__project__')
    const r = await request<{ status?: string; receipt?: { appliedCount?: number; staleCount?: number }; changeset?: { status?: string; receipt?: { appliedCount?: number; staleCount?: number } } }>(
      `${this.sync.base}/api/v1/changesets/${encodeURIComponent(this.projectId)}/${encodeURIComponent(id)}/commit?analytics=off`,
      { method: 'POST', token, timeoutMs: 60_000 },
    )
    const c = r.data.changeset ?? r.data
    return { status: c.status ?? 'committed', appliedCount: c.receipt?.appliedCount, staleCount: c.receipt?.staleCount }
  }

  async rejectChangeset(id: string): Promise<void> {
    await this.v2(`/changesets/${encodeURIComponent(id)}/reject`, { method: 'POST' })
  }

  /** Undefined when this server has no Autopilot (404/501). */
  async autopilot(): Promise<AutopilotOverview | undefined> {
    try {
      const r = await this.v2<Partial<AutopilotOverview>>(`${this.project}/contextual/overview`)
      const d = r.data ?? {}
      return { files: d.files ?? [], activeRuns: d.activeRuns ?? 0, doneSpans: d.doneSpans ?? 0, totalSpans: d.totalSpans ?? 0, failedSpans: d.failedSpans ?? 0, proposedDrafts: d.proposedDrafts ?? 0, appliedDrafts: d.appliedDrafts ?? 0 }
    } catch (e) {
      if (e instanceof ServerError && (e.status === 404 || e.status === 501)) return undefined
      throw e
    }
  }

  async startAutopilot(): Promise<AutopilotStart> {
    try {
      const r = await this.v2<Partial<AutopilotStart>>(`${this.project}/contextual/runs`, { method: 'POST', body: { scope: 'project' } })
      return { started: r.data.started ?? [], skipped: r.data.skipped ?? [], deferred: r.data.deferred }
    } catch (e) {
      if (e instanceof ServerError && /start_throttled/.test(e.message)) throw new ServerError('Autopilot was started a moment ago. Try again in a minute.', 'refused', e.status)
      if (e instanceof ServerError && e.status === 403) throw new ServerError('Contributors and up start Autopilot.', 'refused', 403)
      throw e
    }
  }

  async controlRun(runId: string, action: 'pause' | 'resume' | 'terminate'): Promise<void> {
    await this.v2(`${this.project}/contextual/runs/${encodeURIComponent(runId)}/${action}`, { method: 'POST' })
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
