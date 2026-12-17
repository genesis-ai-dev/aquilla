// Area 7, the agent on the phone. It reads the project copy on the phone and answers; anything it wants to change
// arrives as a card that a person applies or discards (q215), with one Undo on the card afterwards. It never writes
// over a person's words: drafting fills empty lines only, and another wording for a person's line is offered beside
// their words, never in place of them.
//
// What runs here: the counting, the finding of empty lines and passages, and the checks a phone can make on its own
// (length against the source, a line left as the source). The words of a draft come from the transport's drafting
// (the sample has it; on a real server drafting from the phone isn't available yet, and the cards say so plainly).
// On a real server the questions go to the website's agent instead (agentApi.ts, through agentState.ts); think() is
// what answers for the sample ("Sample, no server") and the tests.

import type { ProjectStore } from './store'
import { lineState, shortRef, type Line } from './types'
import type { ProposedChange } from './agentApi'
import { plural } from './words'

export type DraftsCard = { kind: 'drafts'; title: string; lineIds: string[]; refs: string; state: 'open' | 'applied' | 'discarded'; undoLabel?: string; at: number }
export type WordingCard = { kind: 'wording'; lineId: string; current: string; options: string[]; state: 'open' | 'applied' | 'discarded'; chosen?: number; undoLabel?: string; at: number }
/** What the server's agent proposed for lines on the phone (its staged proposal). */
export type ChangesCard = {
  kind: 'changes'
  title: string
  changes: ProposedChange[]
  refs: string
  /** Changes the website applies but this phone doesn't (counted on the card). */
  notOnPhone: number
  /** Changes of a kind neither app applies. */
  unsupported?: number
  state: 'open' | 'applied' | 'discarded'
  undoLabel?: string
  /** Every undo step the Apply made (new words, comments, validations), newest last; one Undo takes them all back. */
  undoLabels?: string[]
  at: number
}
/** A bigger change the agent staged on the server, for a person to approve (changeset.staged). */
export type ChangesetCard = {
  kind: 'changeset'
  changesetId: string
  title: string
  cellCount: number
  /** Approving also applies it (commitsOnApproval); else the agent that staged it applies it once approved. */
  commits?: boolean
  /** 'approved': approved here, waiting for the agent to apply it. */
  state: 'open' | 'approved' | 'applied' | 'discarded' | 'stale'
  /** What happened, in plain words (applied N lines, or why it can't be applied). */
  note?: string
  at: number
}
export type Card = DraftsCard | WordingCard | ChangesCard | ChangesetCard

export type AgentMsg = {
  id: string
  who: 'me' | 'agent'
  text: string
  at: number
  /** What it read and did, for "What it did (N steps)". */
  steps?: string[]
  card?: Card
  follow?: string[]
  /** A question asked offline (or while it was busy): answered when it can be. */
  waiting?: boolean
  /** Files attached to a question (already on the server), sent with it for the agent to read. */
  artifacts?: { artifactId: string; fileName: string }[]
  stopped?: boolean
}

export type Memory = { id: string; text: string; by: string; accepted: boolean; at: number }
export type AgentMode = 'draft' | 'react' | 'checks' | 'manual'
/** `sessionId`: the server's conversation for this chat (real servers keep it, so a follow-up has context). */
export type AgentChat = { id: string; title: string; at: number; msgs: AgentMsg[]; sessionId?: string }
export type AgentState = { chats: AgentChat[]; current: string; memory: Memory[]; mode: AgentMode }

export const AGENT_KEY = 'aquilla.agent.v1'

export const MODE_NAME: Record<AgentMode, string> = { draft: 'Draft when asked', react: 'Draft when asked, answer mentions', checks: 'Checks only', manual: 'Manual' }
export const MODE_LINE: Record<AgentMode, string> = {
  draft: 'It drafts only when someone asks',
  react: 'Also answers when someone @mentions it in a comment',
  checks: 'It checks lines but never drafts',
  manual: 'It does nothing until asked, not even checks',
}

let n = 0
export const uid = (p = 'm') => `${p}${Date.now().toString(36)}${(++n).toString(36)}`

export function freshState(store: ProjectStore): AgentState {
  const chat = { id: uid('chat'), title: 'Chat', at: Date.now(), msgs: [] }
  const memory: Memory[] =
    store.project.id === 'sample'
      ? [
          { id: 'mem1', text: 'Translate “LORD” as “Yahweh” throughout, as the project’s key terms say.', by: 'alice', accepted: true, at: Date.now() - 6 * 86_400_000 },
          { id: 'mem2', text: 'The team prefers short sentences in poetry, even when the source runs long.', by: 'agent', accepted: false, at: Date.now() - 86_400_000 },
        ]
      : []
  return { chats: [chat], current: chat.id, memory, mode: 'draft' }
}

/** What the phone can say about a draft on its own. Undefined = no problems found. */
export function finding(line: Line): string | undefined {
  const s = line.source.trim()
  const t = line.target.trim()
  if (!t) return undefined
  if (t === s) return 'The same words as the source.'
  if (t.length > s.length * 1.8 + 10) return 'Much longer than the source.'
  if (t.length < s.length * 0.4) return 'Much shorter than the source.'
  return undefined
}

function refList(store: ProjectStore, lines: Line[], max = 4) {
  const refs = lines.slice(0, max).map((l) => {
    const ch = store.chapter(l.chapterId)
    return l.kind === 'heading' ? `${ch.title} heading` : `${ch.title}:${l.verse}`
  })
  return refs.join(', ') + (lines.length > max ? ` and ${lines.length - max} more` : '')
}

function allLines(store: ProjectStore) {
  const out: Line[] = []
  for (const f of Object.values(store.project.files)) for (const c of f.chapterIds) out.push(...store.chapterLines(c))
  return out
}

/** The first chapter (from the open one on) with empty lines: the next passage to draft. */
export function nextPassage(store: ProjectStore, fromChapterId?: string) {
  const chapters = Object.values(store.project.files).flatMap((f) => f.chapterIds)
  const start = Math.max(0, fromChapterId ? chapters.indexOf(fromChapterId) : 0)
  for (const c of [...chapters.slice(start), ...chapters.slice(0, start)]) {
    const empty = store.chapterLines(c).filter((l) => lineState(l) === 'empty')
    if (empty.length) return { chapterId: c, empty }
  }
  return undefined
}

export type Reply = { text: string; steps: string[]; card?: Card; follow?: string[] }

/** The agent's answer to a question, from what is on the phone. `chapterId` is where the person was. */
export function think(store: ProjectStore, question: string, chapterId?: string): Reply {
  const q = question.toLowerCase()
  const lines = allLines(store)
  const at = Date.now()
  const chapter = chapterId && store.project.chapters[chapterId] ? store.chapter(chapterId) : store.project.chapters[Object.values(store.project.files)[0]?.chapterIds[0] ?? '']
  const blocked = store.draftBlocked

  if (/next passage/.test(q)) {
    const next = nextPassage(store, chapterId)
    if (!next) return { text: 'There’s no passage left with empty lines. Everything has words for a person to check.', steps: [`Read ${plural(lines.length, 'line')}`] }
    const ch = store.chapter(next.chapterId)
    return {
      text: `The next passage with empty lines is ${ch.title}. Here are its ${next.empty.length} empty line${next.empty.length > 1 ? 's' : ''} to draft; nothing changes until you apply.${blocked ? ` ${blocked}` : ''}`,
      steps: [`Found the next passage: ${ch.title}`, `Found ${plural(next.empty.length, 'empty line')}`],
      card: { kind: 'drafts', title: `Add ${next.empty.length} AI draft${next.empty.length > 1 ? 's' : ''}`, lineIds: next.empty.map((l) => l.id), refs: refList(store, next.empty), state: 'open', at },
      follow: ['Check these drafts for consistent wording', 'What’s left to do in this project?'],
    }
  }

  if (/draft|untranslated|empty/.test(q)) {
    const empty = lines.filter((l) => lineState(l) === 'empty')
    if (!empty.length) {
      return { text: 'Every line here already has words, so there’s nothing for me to draft. I never write over a person’s translation; to see another wording for a line, ask about that line.', steps: [`Read ${plural(lines.length, 'line')}`] }
    }
    return {
      text: `I found ${empty.length} empty line${empty.length > 1 ? 's' : ''}. If you apply, each gets an AI draft (violet) for a person to check; nothing is validated. Lines that already have words are left alone.${blocked ? ` ${blocked}` : ''}`,
      steps: [`Read ${plural(lines.length, 'line')} in ${store.project.name}`, `Found ${plural(empty.length, 'empty line')}`, 'Left every line with words alone'],
      card: { kind: 'drafts', title: `Add ${empty.length} AI draft${empty.length > 1 ? 's' : ''}`, lineIds: empty.map((l) => l.id), refs: refList(store, empty), state: 'open', at },
      follow: ['Check these drafts for consistent wording', 'Start the next passage'],
    }
  }

  if (/other ways|another way|wording for|reword/.test(q)) {
    const m = /(\d+):(\d+)/.exec(q)
    const target =
      (m && chapter ? store.chapterLines(chapter.id).find((l) => String(l.verse) === m[2]) : undefined) ??
      (chapter ? store.chapterLines(chapter.id).find((l) => l.target && l.kind === 'verse') : undefined)
    if (!target) return { text: 'Which line? Ask with its place, such as “other ways to say 1:6”.', steps: ['Looked for the line'] }
    const ref = `${store.chapter(target.chapterId).title}:${target.verse}`
    if (blocked) return { text: `I can’t make new wordings for ${ref} here: ${blocked}`, steps: [`Read ${ref}`] }
    const draft = (another: boolean, current: string) => store.wordingFor(target.id, current, another)
    const a = draft(true, target.target)
    const b = draft(true, a)
    const options = [...new Set([a, b])].filter((x) => x && x !== target.target)
    if (!options.length) return { text: `I couldn’t find a different wording for ${ref}; the current words stay.`, steps: [`Read ${ref}`] }
    return {
      text: `Here ${options.length === 1 ? 'is another way' : `are ${options.length} other ways`} to say ${ref}. The current words stay unless you choose one.`,
      steps: [`Read ${ref} and its source`, `Wrote ${options.length} other wording${options.length > 1 ? 's' : ''}`],
      card: { kind: 'wording', lineId: target.id, current: target.target, options, state: 'open', at },
    }
  }

  if (/check|consisten/.test(q)) {
    const scope = chapter ? store.chapterLines(chapter.id) : lines
    const flagged = scope.filter((l) => finding(l))
    const name = chapter?.title ?? store.project.name
    return {
      text: flagged.length
        ? `I checked ${plural(scope.length, 'line')} in ${name}. ${flagged.length} may need a look: ${flagged.slice(0, 3).map((l) => `${shortRef(store.chapter(l.chapterId), l)} (${finding(l)!.replace(/\.$/, '').toLowerCase()})`).join('; ')}. Nothing was changed.`
        : `I checked ${plural(scope.length, 'line')} in ${name} and found nothing that stands out: no line left as the source, none much longer or shorter than its source. Nothing was changed.`,
      steps: [`Read ${name} (${plural(scope.length, 'line')})`, 'Compared each translation’s length with its source', `Found ${flagged.length} line${flagged.length === 1 ? '' : 's'} to look at`],
      follow: ['Show other ways to say ' + (flagged[0] ? shortRef(store.chapter(flagged[0].chapterId), flagged[0]) : '1:1'), 'What’s left to do in this project?'],
    }
  }

  if (/summar/.test(q)) {
    const book = /book/.test(q)
    const scope = book || !chapter ? lines : store.chapterLines(chapter.id)
    const name = book || !chapter ? store.project.name : chapter.title
    const v = scope.filter((l) => lineState(l) === 'validated').length
    const e = scope.filter((l) => lineState(l) === 'empty').length
    return {
      text: `A summary of what ${name} says needs the AI’s reading, which runs on a computer for now. What I can tell from here: ${name} has ${plural(scope.length, 'line')}; ${v} are validated and ${e} are still empty.`,
      steps: [`Read ${name} (${plural(scope.length, 'line')})`],
      follow: ['What’s left to do in this project?'],
    }
  }

  if (/left|status|progress|to do/.test(q)) {
    const count = (s: string) => lines.filter((l) => lineState(l) === s).length
    const parts = [`${count('validated')} of ${plural(lines.length, 'line')} are validated`, `${count('translated')} are translated but not validated yet`, `${count('ai')} are AI drafts to check`, `${count('empty')} are empty`]
    return {
      text: `Here’s where ${store.project.name} stands. ${parts.join('; ')}. The quickest win is checking the lines that are translated but not validated yet.`,
      steps: [`Counted every line in ${Object.keys(store.project.files).length} file${Object.keys(store.project.files).length === 1 ? '' : 's'}`],
      follow: count('empty') ? ['Draft the untranslated lines'] : undefined,
    }
  }

  return {
    text: 'I can draft empty lines, check wording, offer other wordings for a line, or tell you what’s left. I change things only when you tap Apply, and anything I do can be undone.',
    steps: ['Read your question'],
  }
}
