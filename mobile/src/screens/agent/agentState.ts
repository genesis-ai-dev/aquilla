// The agent's chat, memory and mode for the open project, kept on the phone with the project (so a question asked
// offline is still there after a restart and is answered when the connection is back). Screens subscribe to it.

import { useSyncExternalStore } from 'react'
import { AGENT_KEY, freshState, think, uid, type AgentMode, type AgentMsg, type AgentState, type Card } from '../../data/agent'
import type { ProjectStore } from '../../data/store'

const STEP_MS = 650

export class AgentController {
  state: AgentState
  /** Steps shown so far while it works; undefined when idle. */
  working: string[] | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<() => void>()
  private rev = 0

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
  ask(text: string, chapterId?: string) {
    const body = text.trim()
    if (!body) return
    const offline = this.store.status.kind === 'offline'
    this.chat.msgs.push({ id: uid(), who: 'me', text: body, at: Date.now(), waiting: offline || this.working !== undefined })
    if (this.chat.title === 'Chat') this.chat.title = body.slice(0, 40)
    this.emit()
    if (!offline && this.working === undefined) this.run(chapterId)
  }

  /** Answers the oldest waiting question (called when the connection comes back, or after an answer). */
  run(chapterId?: string) {
    const q = this.chat.msgs.find((m) => m.who === 'me' && (m.waiting || !this.answered(m)))
    if (!q || this.working !== undefined) return
    if (this.store.status.kind === 'offline') return
    q.waiting = false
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

  private answered(q: AgentMsg) {
    return this.chat.msgs.some((m) => (m as AgentMsg & { replyTo?: string }).replyTo === q.id)
  }

  /** Stop: nothing changes. The question stays in the chat, answered with "Stopped". */
  stop() {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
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

  discard(msgId: string) {
    const card = this.chat.msgs.find((x) => x.id === msgId)?.card
    if (!card || card.state !== 'open') return
    card.state = 'discarded'
    this.emit()
  }

  /** The card's one Undo. Refused when something else changed the project since. */
  undo(msgId: string): string | undefined {
    const card = this.chat.msgs.find((x) => x.id === msgId)?.card
    if (!card || card.state !== 'applied' || !card.undoLabel) return undefined
    if (!this.store.undoIf(card.undoLabel)) return 'Something else changed since, so this can’t be undone here. Use the file’s Undo history.'
    card.state = 'open'
    card.undoLabel = undefined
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

  remember(id: string, accepted: boolean) {
    const m = this.state.memory.find((x) => x.id === id)
    if (!m) return
    if (accepted) m.accepted = true
    else this.state.memory = this.state.memory.filter((x) => x.id !== id)
    this.emit()
  }

  restoreMemory(memory: AgentState['memory']) {
    this.state.memory = memory
    this.emit()
  }

  addNote(text: string, by: string) {
    this.state.memory.push({ id: uid('mem'), text, by, accepted: true, at: Date.now() })
    this.emit()
  }

  editNote(id: string, text: string, by: string) {
    this.state.memory = this.state.memory.map((m) => (m.id === id ? { ...m, text, by } : m))
    this.emit()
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
