// The agent's chat, memory and mode for the open project, kept on the phone with the project (so a question asked
// offline is still there after a restart and is answered when the connection is back). Screens subscribe to it.
//
// Who answers: on a real server, the website's agent (store.agentBackend, agentApi.ts): steps arrive as the server
// sends them, its staged proposals become cards, and Apply goes through the store like any edit. For the sample, the
// phone answers from its own copy (think()).

import { useSyncExternalStore } from 'react'
import { AGENT_KEY, freshState, think, uid, type AgentMode, type AgentMsg, type AgentState, type Card, type Memory } from '../data/agent'
import { changesOf, commitsOnApproval, newSessionId, notePath, proposalTitle, type AgentArtifact, type AgentBackend, type ChangesetApproval, type ProposedChange, type RunEvent, type ServerMemory } from '../data/agentApi'
import { ServerError, atLeast } from '../data/server'
import type { ProjectStore } from '../data/store'

const sayError = (e: unknown) => (e instanceof ServerError ? e.message : 'The agent couldn’t be reached. Try again in a moment.')

/** Server memory as the Memory tab shows it. A note's first line is its text; the path stays the server's key. */
export function memoryOf(m: ServerMemory): Memory & { path: string; version?: number } {
  return { id: m.id, path: m.path, version: m.version, text: m.content.replace(/^#+\s*/, '').trim(), by: m.path.startsWith('observations/') || !m.createdBy ? 'agent' : m.createdBy, accepted: m.status === 'approved', at: Date.parse(m.updatedAt ?? m.createdAt) || Date.now() }
}

const STEP_MS = 650

export class AgentController {
  state: AgentState
  /** Steps shown so far while it works; undefined when idle. */
  working: string[] | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<() => void>()
  private rev = 0
  private abort: AbortController | undefined
  /** A note for the screen (a failed memory write, a refused question); the screen shows it once. */
  memoryError: string | undefined
  memoryLoading = false
  /** After the server couldn't be reached, the next try waits a little (no retry storm on a weak network). */
  private retryAt = 0

  constructor(readonly store: ProjectStore) {
    this.state = store.readExtra<AgentState>(AGENT_KEY) ?? freshState(store)
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }
  getRev = () => this.rev
  private emit() {
    this.rev += 1
    this.store.writeExtra(AGENT_KEY, this.state)
    for (const l of this.listeners) l()
  }

  get chat() {
    return this.state.chats.find((c) => c.id === this.state.current) ?? this.state.chats[0]!
  }
  get msgs() {
    return this.chat.msgs
  }

  /** Asks a question. Offline, or while it works, the question waits its turn. */
  ask(text: string, chapterId?: string, artifacts?: AgentArtifact[]) {
    const body = text.trim()
    if (!body) return
    const offline = this.store.status.kind === 'offline'
    this.chat.msgs.push({ id: uid(), who: 'me', text: body, at: Date.now(), waiting: offline || this.working !== undefined, ...(artifacts?.length ? { artifacts: artifacts.map((a) => ({ artifactId: a.artifactId, fileName: a.fileName })) } : {}) })
    if (this.chat.title === 'Chat') this.chat.title = body.slice(0, 40)
    this.emit()
    if (!offline && this.working === undefined) this.run(chapterId)
  }

  /** The server's agent, or undefined for the sample (the phone answers itself). */
  get backend(): AgentBackend | undefined {
    return this.store.agentBackend
  }

  /** Answers the oldest waiting question (called when the connection comes back, or after an answer). */
  run(chapterId?: string) {
    const q = this.chat.msgs.find((m) => m.who === 'me' && (m.waiting || !this.answered(m)))
    if (!q || this.working !== undefined) return
    if (this.store.status.kind === 'offline') return
    if (Date.now() < this.retryAt) return
    q.waiting = false
    const backend = this.backend
    if (backend) {
      void this.runOnServer(backend, q, chapterId)
      return
    }
    const reply = think(this.store, q.text, chapterId)
    let i = 0
    this.working = [reply.steps[0] ?? 'Reading']
    this.emit()
    const step = () => {
      i += 1
      if (i < reply.steps.length) {
        this.working = reply.steps.slice(0, i + 1)
        this.emit()
        this.timer = setTimeout(step, STEP_MS)
        return
      }
      this.working = undefined
      this.chat.msgs.push({ id: uid(), who: 'agent', text: reply.text, at: Date.now(), steps: reply.steps, card: reply.card, follow: reply.follow, replyTo: q.id } as AgentMsg & { replyTo: string })
      this.emit()
      this.run(chapterId)
    }
    this.timer = setTimeout(step, STEP_MS)
  }

  /** One question to the website's agent: steps as they arrive, then the answer and a card per proposal. */
  private async runOnServer(backend: AgentBackend, q: AgentMsg, chapterId?: string) {
    const chat = this.chat
    chat.sessionId ??= newSessionId()
    const abort = new AbortController()
    this.abort = abort
    this.working = ['Reading your question']
    this.emit()
    const fileId = chapterId && this.store.project.chapters[chapterId] ? this.store.chapter(chapterId).fileId : undefined
    const at = Date.now()
    const onEvent = (e: RunEvent) => {
      if (abort.signal.aborted || this.abort !== abort) return
      if (e.kind === 'step') {
        this.working = [...(this.working ?? []), e.text].slice(-6)
        this.emit()
      }
      if (e.kind === 'memory') void this.loadMemory()
    }
    try {
      const r = await backend.run({ text: q.text, sessionId: chat.sessionId, fileId, artifacts: q.artifacts, signal: abort.signal, hasLine: (id) => !!this.store.line(id), onEvent })
      if (this.abort !== abort || r.stopped) return
      // Lines in files the phone hasn't loaded yet: load those files, then read the proposals again, so their changes
      // can be applied here instead of only being counted
      const missing = new Set(r.proposals.flatMap((p) => (p.wire ? (changesOf(p.wire, (id) => !!this.store.line(id)).missingFiles ?? []) : [])))
      const loadable = [...missing].filter((f) => this.store.pendingFiles().includes(f))
      if (loadable.length) {
        this.working = [...(this.working ?? []), `Loading ${loadable.length === 1 ? 'a file' : `${loadable.length} files`} the changes are in`]
        this.emit()
        for (const f of loadable) await this.store.loadFile(f)
        if (this.abort !== abort) return
        for (const p of r.proposals) {
          if (!p.wire) continue
          const again = changesOf(p.wire, (id) => !!this.store.line(id))
          p.changes = again.changes
          p.notOnPhone = again.notOnPhone
          p.unsupported = again.unsupported
          p.title = proposalTitle(p.wire, again.changes)
        }
      }
      const cards: Card[] = r.proposals.map((p) => {
        if (p.alternatives && p.changes.length) {
          const first = p.changes[0]!
          const line = this.store.line(first.lineId)
          return { kind: 'wording', lineId: first.lineId, current: line?.target ?? first.before, options: p.changes.map((c) => c.text).filter((t) => t && t !== line?.target), state: 'open', at }
        }
        const refs = [...new Set(p.changes.map((c) => c.ref))]
        const refWords = refs.slice(0, 4).join(', ') + (refs.length > 4 ? ` and ${refs.length - 4} more` : '')
        return { kind: 'changes', title: p.title, changes: p.changes, refs: refWords || 'Nothing on this phone', notOnPhone: p.notOnPhone, ...(p.unsupported ? { unsupported: p.unsupported } : {}), state: 'open', at }
      })
      for (const c of r.changesets ?? []) cards.push({ kind: 'changeset', changesetId: c.changesetId, title: c.summary || `A bigger change to ${c.cellCount} line${c.cellCount === 1 ? '' : 's'}`, cellCount: c.cellCount, commits: commitsOnApproval(c), state: 'open', at })
      const text = r.text.trim() || r.error || (cards.length ? 'Here is what I suggest. Nothing changes until you apply.' : 'I have nothing to add.')
      const reply = { replyTo: q.id }
      chat.msgs.push({ id: uid(), who: 'agent', text: r.error && r.text.trim() ? `${r.text.trim()}\n\n${r.error}` : text, at: Date.now(), steps: r.steps.length ? r.steps : undefined, card: cards[0], ...reply } as AgentMsg & { replyTo: string })
      // Every further proposal gets its own message, so each card has its own Apply and Undo
      for (const card of cards.slice(1)) chat.msgs.push({ id: uid(), who: 'agent', text: 'And another suggestion:', at: Date.now(), card, replyTo: q.id } as AgentMsg & { replyTo: string })
    } catch (e) {
      if (this.abort !== abort) return
      const offline = e instanceof ServerError && e.kind === 'offline'
      if (offline) {
        q.waiting = true
        this.retryAt = Date.now() + 15_000
        setTimeout(() => this.run(chapterId), 15_500)
      }
      else chat.msgs.push({ id: uid(), who: 'agent', text: sayError(e), at: Date.now(), stopped: true, replyTo: q.id } as AgentMsg & { replyTo: string })
    } finally {
      if (this.abort === abort) {
        this.abort = undefined
        this.working = undefined
        this.emit()
        if (!q.waiting) this.run(chapterId)
      }
    }
  }

  private answered(q: AgentMsg) {
    return this.chat.msgs.some((m) => (m as AgentMsg & { replyTo?: string }).replyTo === q.id)
  }

  /** Stop: nothing changes. The question stays in the chat, answered with "Stopped". */
  stop() {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    this.abort?.abort()
    this.abort = undefined
    const q = [...this.chat.msgs].reverse().find((m) => m.who === 'me' && !this.answered(m) && !m.waiting)
    this.working = undefined
    this.chat.msgs.push({ id: uid(), who: 'agent', text: 'Stopped. Nothing was changed.', at: Date.now(), stopped: true, replyTo: q?.id } as AgentMsg & { replyTo?: string })
    for (const m of this.chat.msgs) if (m.waiting) m.waiting = false
    this.emit()
  }

  /** Apply a card: the only way the agent changes the project. */
  apply(msgId: string, option = 0): string | undefined {
    const m = this.chat.msgs.find((x) => x.id === msgId)
    const card = m?.card
    if (!card || card.state !== 'open') return undefined
    if (card.kind === 'drafts') {
      const r = this.store.draftWithAI(card.lineIds, 'empty-only')
      if (!r.ok) return r.reason
    } else if (card.kind === 'changes') {
      const r = this.applyChanges(card.changes)
      if (!r.ok) return r.reason
      card.state = 'applied'
      card.undoLabels = r.labels
      card.undoLabel = r.labels[r.labels.length - 1]
      this.emit()
      return r.note
    } else if (card.kind === 'changeset') {
      return 'Look at this change first, then approve it.'
    } else {
      const text = card.options[option]
      if (text === undefined) return 'That wording is gone.'
      if (this.store.line(card.lineId)?.target !== card.current) return 'The line changed since this was suggested. Refresh it first.'
      const r = this.store.useWording(card.lineId, text)
      if (!r.ok) return r.reason
      card.chosen = option
    }
    card.state = 'applied'
    card.undoLabel = this.store.undoEntries[0]?.label
    this.emit()
    return undefined
  }

  /**
   * Applies a card's changes through the store, the way the website's apply.ts does: new words first (as AI drafts
   * when the agent drafted them; a line whose words changed since the agent read it is left alone), then comments,
   * then validations (each only where the project's rules allow it). Each part is its own undo step; the card keeps
   * them all for its one Undo.
   */
  private applyChanges(changes: ProposedChange[]): { ok: true; labels: string[]; note?: string } | { ok: false; reason: string } {
    const text = changes.filter((c) => !c.kind || c.kind === 'text')
    const comments = changes.filter((c) => c.kind === 'comment')
    const validate = changes.filter((c) => c.kind === 'validate')
    const labels: string[] = []
    const notes: string[] = []
    const top = () => this.store.undoEntries[0]?.label
    if (text.length) {
      const r = this.store.applyAgentChanges(text, text.length === 1 ? `Applied the agent’s change to ${text[0]!.ref}` : `Applied the agent’s ${text.length} changes`)
      if (!r.ok) {
        if (!comments.length && !validate.length) return r
        notes.push(r.reason)
      } else {
        labels.push(top()!)
        if (r.skipped) notes.push(`${r.skipped} line${r.skipped === 1 ? '' : 's'} changed since the agent read ${r.skipped === 1 ? 'it' : 'them'}, so ${r.skipped === 1 ? 'it was' : 'they were'} left alone.`)
      }
    }
    let commented = 0
    for (const c of comments) {
      const r = this.store.addComment(c.lineId, c.text)
      if (r.ok) {
        labels.push(top()!)
        commented += 1
      } else notes.push(r.reason)
    }
    // A validation is of the words the agent checked (its editEventId): a line whose words changed since, or that
    // has an edit of mine still waiting, is left alone, so a validation never lands on words nobody reviewed
    const unchecked = validate.filter((v) => !validationStillFits(v, this.store, text))
    if (unchecked.length) notes.push(`${unchecked.length} line${unchecked.length === 1 ? '' : 's'} changed since the agent checked ${unchecked.length === 1 ? 'it' : 'them'}, so ${unchecked.length === 1 ? 'it wasn’t' : 'they weren’t'} validated.`)
    const toValidate = validate.filter((v) => !unchecked.includes(v))
    if (toValidate.length) {
      const r = this.store.validate(toValidate.map((v) => v.lineId))
      if (r.ok) {
        labels.push(top()!)
        if ((r.count ?? 0) < toValidate.length) notes.push(`${toValidate.length - (r.count ?? 0)} line${toValidate.length - (r.count ?? 0) === 1 ? ' wasn’t' : 's weren’t'} validated (empty, or already validated by you).`)
      } else notes.push(r.reason)
    }
    if (!labels.length) return { ok: false, reason: notes[0] ?? 'There’s nothing here the phone can apply.' }
    if (commented && commented < comments.length) notes.push(`${comments.length - commented} comment${comments.length - commented === 1 ? '' : 's'} couldn’t be added.`)
    return { ok: true, labels, note: notes.length ? `Applied. ${[...new Set(notes)].join(' ')}` : undefined }
  }

  /** The changeset as the approval page shows it (needs a connection). */
  async loadChangeset(msgId: string): Promise<ChangesetApproval | string> {
    const card = this.chat.msgs.find((x) => x.id === msgId)?.card
    const backend = this.backend
    if (!card || card.kind !== 'changeset') return 'This change is gone.'
    if (!backend?.changeset) return 'This server can’t show bigger changes on the phone.'
    if (this.store.status.kind === 'offline') return 'Looking at this change needs a connection.'
    try {
      const a = await backend.changeset(card.changesetId)
      // The server says who staged it: a plan from a person's session is applied by whoever approves it
      card.commits = commitsOnApproval({ live: card.commits, credentialId: a.credentialId })
      if (a.status !== 'staged') this.settleChangeset(card, a.status)
      return a
    } catch (e) {
      return sayError(e)
    }
  }

  private settleChangeset(card: Extract<Card, { kind: 'changeset' }>, status: string, applied?: number) {
    if (status === 'approved') {
      card.state = 'approved'
      card.note = 'Approved. The agent that prepared it applies it now; the lines change when it has.'
    } else if (status === 'committed') {
      card.state = 'applied'
      card.note = applied !== undefined ? `Applied to ${applied} line${applied === 1 ? '' : 's'}.` : 'Applied.'
    } else if (status === 'discarded') {
      card.state = 'discarded'
      card.note = 'Turned down. Nothing changed.'
    } else if (status === 'superseded') {
      card.state = 'applied'
      card.note = 'Someone already did this by hand.'
    } else if (status === 'stale' || status === 'expired') {
      card.state = 'stale'
      card.note = status === 'expired' ? 'Nobody approved it in time, so it expired. Ask again.' : 'The lines changed since it was prepared. Ask again.'
    }
    this.emit()
  }

  /** Approve & apply (the person read the plan and ticked each validation). Returns a refusal in plain words. */
  async approveChangeset(msgId: string, digest: string): Promise<string | undefined> {
    const card = this.chat.msgs.find((x) => x.id === msgId)?.card
    const backend = this.backend
    if (!card || card.kind !== 'changeset' || !backend?.approveAndCommit) return 'This change is gone.'
    if (this.store.status.kind === 'offline') return 'Approving needs a connection.'
    try {
      const r = await backend.approveAndCommit(card.changesetId, digest, !!card.commits)
      this.settleChangeset(card, r.status, r.appliedCount)
      // The changed lines come back with the next sync
      void this.store.syncNow()
      return r.staleCount ? `${r.staleCount} line${r.staleCount === 1 ? '' : 's'} had changed, so ${r.staleCount === 1 ? 'it was' : 'they were'} left alone.` : undefined
    } catch (e) {
      if (e instanceof ServerError && (e.status === 409 || e.status === 428)) return 'The plan changed since you opened it. Close it and look again.'
      return sayError(e)
    }
  }

  async rejectChangeset(msgId: string): Promise<string | undefined> {
    const card = this.chat.msgs.find((x) => x.id === msgId)?.card
    const backend = this.backend
    if (!card || card.kind !== 'changeset' || !backend?.rejectChangeset) return 'This change is gone.'
    if (this.store.status.kind === 'offline') return 'Turning it down needs a connection.'
    try {
      await backend.rejectChangeset(card.changesetId)
      this.settleChangeset(card, 'discarded')
      return undefined
    } catch (e) {
      return sayError(e)
    }
  }

  discard(msgId: string) {
    const card = this.chat.msgs.find((x) => x.id === msgId)?.card
    if (!card || card.state !== 'open') return
    card.state = 'discarded'
    this.emit()
  }

  /** The card's one Undo. Refused when something else changed the project since. */
  undo(msgId: string): string | undefined {
    const card = this.chat.msgs.find((x) => x.id === msgId)?.card
    if (!card || card.state !== 'applied' || card.kind === 'changeset' || !card.undoLabel) return undefined
    const labels = card.kind === 'changes' && card.undoLabels?.length ? [...card.undoLabels].reverse() : [card.undoLabel]
    // Only when the card's own steps are the newest ones (a card's Undo never undoes someone's later work)
    if (labels.some((l, i) => this.store.undoEntries[i]?.label !== l)) return 'Something else changed since, so this can’t be undone here. Use the file’s Undo history.'
    for (const l of labels) this.store.undoIf(l)
    card.state = 'open'
    card.undoLabel = undefined
    if (card.kind === 'changes') card.undoLabels = undefined
    this.emit()
    return undefined
  }

  /** "The line changed since": the wording card asks again from the line's words now. */
  refresh(msgId: string) {
    const m = this.chat.msgs.find((x) => x.id === msgId)
    const card = m?.card
    if (!m || !card || card.kind !== 'wording') return
    const line = this.store.line(card.lineId)
    if (!line) return
    if (this.backend) {
      // The server's agent words it again from the line as it is now
      card.state = 'discarded'
      const ch = this.store.chapter(line.chapterId)
      this.ask(`Show other ways to say ${ch.title}:${line.verse ?? ''}. The line now reads: “${line.target}”`, line.chapterId)
      return
    }
    const a = this.store.wordingFor(card.lineId, line.target, true)
    m.card = { ...card, current: line.target, options: a && a !== line.target ? [a] : [], state: 'open', at: Date.now() } satisfies Card
    this.emit()
  }

  newChat() {
    const chat = { id: uid('chat'), title: 'Chat', at: Date.now(), msgs: [] as AgentMsg[] }
    this.state.chats.unshift(chat)
    this.state.current = chat.id
    this.emit()
  }

  openChat(id: string) {
    this.state.current = id
    this.emit()
  }

  setMode(mode: AgentMode) {
    this.state.mode = mode
    this.emit()
  }

  /** Real servers: reads the project's agent memory (proposed and remembered). The last copy stays offline. */
  async loadMemory() {
    const backend = this.backend
    if (!backend || this.store.status.kind === 'offline') return
    this.memoryLoading = true
    this.emit()
    try {
      this.state.memory = (await backend.memories()).map(memoryOf)
      this.memoryError = undefined
    } catch (e) {
      this.memoryError = sayError(e)
    } finally {
      this.memoryLoading = false
      this.emit()
    }
  }

  /** Whether turning down a proposal can be undone here (on the phone's own memory only; the server keeps a record). */
  get canUndoMemory() {
    return !this.backend
  }

  /** Remember it / turn it down. Real servers: project leads and up decide (the server's rule). Returns a refusal. */
  async remember(id: string, accepted: boolean): Promise<string | undefined> {
    const m = this.state.memory.find((x) => x.id === id)
    if (!m) return undefined
    const backend = this.backend
    if (backend) {
      if (this.store.status.kind === 'offline') return 'Deciding what the agent remembers needs a connection.'
      if (!atLeast(this.store.me.role, 'project_lead')) return 'Project leads and up decide what the agent remembers.'
      try {
        await backend.review(id, accepted ? 'approve' : 'reject')
      } catch (e) {
        void this.loadMemory()
        return sayError(e)
      }
    }
    if (accepted) m.accepted = true
    else this.state.memory = this.state.memory.filter((x) => x.id !== id)
    this.emit()
    return undefined
  }

  restoreMemory(memory: AgentState['memory']) {
    this.state.memory = memory
    this.emit()
  }

  /** A note for the agent. Real servers: proposed under decisions/, and remembered at once when a project lead adds it. */
  async addNote(text: string, by: string): Promise<string | undefined> {
    const backend = this.backend
    if (!backend) {
      this.state.memory.push({ id: uid('mem'), text, by, accepted: true, at: Date.now() })
      this.emit()
      return undefined
    }
    if (this.store.status.kind === 'offline') return 'Adding a note for the agent needs a connection.'
    try {
      let saved = await backend.propose(notePath(text), text)
      const lead = atLeast(this.store.me.role, 'project_lead')
      if (lead) saved = await backend.review(saved.id, 'approve')
      this.state.memory.push(memoryOf(saved))
      this.emit()
      return lead ? undefined : 'Added as a proposal. A project lead decides whether the agent remembers it.'
    } catch (e) {
      return sayError(e)
    }
  }

  async editNote(id: string, text: string, by: string): Promise<string | undefined> {
    const backend = this.backend
    if (backend) {
      if (this.store.status.kind === 'offline') return 'Changing a note needs a connection.'
      try {
        const saved = await backend.edit(id, text)
        this.state.memory = this.state.memory.map((m) => (m.id === id ? memoryOf(saved) : m))
        this.emit()
        return undefined
      } catch (e) {
        return sayError(e)
      }
    }
    this.state.memory = this.state.memory.map((m) => (m.id === id ? { ...m, text, by } : m))
    this.emit()
    return undefined
  }
}

const controllers = new WeakMap<ProjectStore, AgentController>()

export function agentFor(store: ProjectStore) {
  let c = controllers.get(store)
  if (!c) {
    c = new AgentController(store)
    controllers.set(store, c)
  }
  return c
}

export function useAgent(store: ProjectStore) {
  const c = agentFor(store)
  useSyncExternalStore(c.subscribe, c.getRev)
  return c
}

/**
 * Whether an agent's validation still names the words on the line: the server copy's head is the edit the agent
 * checked, and the phone has no unsent words of its own on the line. A validation of a line the same card gives new
 * words is of those words (the person reviewed them on the card). Without an edit id, or with a transport that
 * can't say (the sample), it is applied as before.
 */
export function validationStillFits(v: ProposedChange, store: ProjectStore, sameCard: ProposedChange[] = []): boolean {
  if (!v.editEventId || sameCard.some((c) => c.lineId === v.lineId)) return true
  const base = (store.transportRef as { baseOf?: (lineId: string) => { head: string | null; target: string } | undefined } | undefined)?.baseOf?.(v.lineId)
  if (!base) return true
  const line = store.line(v.lineId)
  return base.head === v.editEventId && !!line && line.target === base.target
}
