// How the phone talks to the server about one downloaded project. The store only ever calls a SyncTransport:
//   - SampleTransport (below): a pretend server for the sample project and the tests.
//   - HttpSyncTransport (httpServer.ts): the real sync worker. It keeps what the server has for each line and turns
//     each waiting change into events (target.cell.commit / create, cell.validate / unvalidate, comment.create),
//     then reads others' changes through the cells delta (?since=…). See httpServer.ts for the wire rules.
//
// Room for audio: the audio half extends this interface with optional members (takes, approvals, uploads), each
// optional so a transport that doesn't have them yet still type-checks and the screens grey the action with a
// reason. Keep new members optional and keep push() the one place waiting changes are sent.

import type { AudioOutboxEntry, Take } from './audio'
import type { Chapter, FileInfo, Line, OutboxEntry, ProjectData } from './types'
import type { AgentBackend } from './agentApi'
import { toOrrin } from './orrin'
import { ServerError } from './server'

/**
 * The part of a change the server refused while it took the rest (textSaved): my validation, the line's new times
 * (a locked timeline), hiding it, its label, where a new line sits, or a split's voice copy.
 */
export type RefusedPart = 'validation' | 'timing' | 'hidden' | 'label' | 'order' | 'voice'

export type PushResult = {
  /** New server revision per line that was accepted. */
  accepted: Record<string, number>
  /**
   * Lines someone else changed since our last sync, with who changed them. A transport may send only the changed
   * fields (with the id); the store keeps the rest of the line. `by: ''` = my own change coming back (no note).
   */
  remote: { line: Line; by: string }[]
  /**
   * Changes the server refused for good (a 403: the person's role doesn't allow it). They are dropped from the
   * outbox with a note, so one refused change never holds up the rest. A failed request (no answer, a 5xx) rejects
   * instead, and everything stays waiting.
   */
  refused?: { lineId: string; reason: string; textSaved?: boolean; part?: RefusedPart }[]
  /**
   * My changes that lost to someone else's change of the same line (the server keeps the first edit on a line's
   * chain and reports a later one made over the same words as stale): `mine` is what I wrote; `theirs` the line as
   * the server has it now. Taken out of the outbox like a sent change; the store keeps my words on the line.
   */
  conflicts?: { lineId: string; kind: 'text' | 'validation'; mine: string; theirs?: ServerLine }[]
  /** My edits the server took (line → its new head and words): a change of the line typed meanwhile builds on it. */
  mine?: Record<string, { head: string | null; target: string }>
}

/** What a change is made over: the server's copy of the line when the change was made (OutboxEntry.baseHead…). */
export type ChangeMadeOver = {
  head: string | null
  target: string
  span?: { startMs: number; endMs: number } | null
  hidden?: boolean
  label?: string
  source?: string
}

/** A line as the server has it: its words, chain head, who wrote them and whether they are validated. */
export type ServerLine = { target: string; headId: string | null; by: string; validated: boolean; isAiDraft: boolean }

/** One file's lines, read from the server after the project opened (SyncTransport.loadFile). */
export type FileLines = { file: FileInfo; chapters: Record<string, Chapter>; lines: Record<string, Line> }

export interface SyncTransport {
  /** False when there is no connection; the store then keeps changes in its outbox. */
  readonly isOnline: boolean
  /**
   * Sends waiting changes and brings back what others changed (`onlyFiles`: just those files' changes, when Live
   * said which). Rejects on a failed request.
   */
  push(entries: OutboxEntry[], onlyFiles?: string[]): Promise<PushResult>
  /** Downloads an extra Bible's verses (Other Bibles → Load). */
  downloadBible(id: string): Promise<Record<string, string>>
  /**
   * An AI draft of a line's translation (`another` = a different version from `current`). Optional: a transport
   * without it means drafting isn't available from the phone, and the store says so.
   */
  draft?(source: string, current: string, another: boolean): string
  /**
   * The server's agent for this project (agentApi.ts). Optional: without it (the sample) the phone answers from its
   * own copy (think() in agent.ts).
   */
  readonly agent?: AgentBackend
  /**
   * What a change made now would be made over: the line's chain head and words on the server. Optional: without it
   * (the sample) changes are sent on whatever the server has when they go.
   */
  baseOf?(lineId: string): ChangeMadeOver | undefined
  /** Lets the store react when the connection comes and goes. Returns an unsubscribe function. */
  onConnectivityChange(listener: (isOnline: boolean) => void): () => void
  /** Asks the server now whether it answers (Retry while offline); resolves to whether it's online now. */
  recheck?(): Promise<boolean>
  /** The project was closed: stop listening to the network (a closed project must never sync again). */
  dispose?(): void
  /**
   * Files in the list whose lines aren't on the phone yet. Optional: a transport without it (the sample) has every
   * line from the start.
   */
  pendingFiles?(data: ProjectData): string[]
  /** Reads one of those files' lines from the server (ProjectStore.loadFile). */
  loadFile?(fileId: string, info: FileInfo): Promise<FileLines>
  /** The translation lane a file's lines sync in (its id, when known, and tag). Optional: the sample has one. */
  laneOf?(fileId?: string): { id: string | null; tag: string } | undefined
}

/**
 * A pretend server for the sample project. It keeps its own copy of the lines, answers after a short delay, and,
 * once, has "carol" change a line so the phone can show "carol changed this". `setOnline(false)` stands in for
 * losing signal.
 */
export class SampleTransport implements SyncTransport {
  private online = true
  private readonly listeners = new Set<(isOnline: boolean) => void>()
  private readonly server: Record<string, Line>
  private carolHasEdited = false

  constructor(
    data: ProjectData,
    private readonly options: {
      latencyMs?: number
      remoteEditLineId?: string
      bibles?: Record<string, Record<string, string>>
      /** The sample's drafting rule (the made-up language's); defaults to Orrin's. */
      draft?: (source: string) => string
      /** Tests: the server's 403 for an entry, as its reason. */
      refuse?: (entry: OutboxEntry) => string | undefined
    } = {},
  ) {
    this.server = JSON.parse(JSON.stringify(data.lines)) as Record<string, Line>
  }

  get isOnline() {
    return this.online
  }

  setOnline(isOnline: boolean) {
    if (this.online === isOnline) return
    this.online = isOnline
    for (const l of this.listeners) l(isOnline)
  }

  onConnectivityChange(listener: (isOnline: boolean) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private wait() {
    return new Promise<void>((resolve) => setTimeout(resolve, this.options.latencyMs ?? 450))
  }

  async push(entries: OutboxEntry[]): Promise<PushResult> {
    await this.wait()
    if (!this.online) throw new Error('No connection')
    const accepted: Record<string, number> = {}
    const refused: NonNullable<PushResult['refused']> = []
    for (const e of entries) {
      const reason = this.options.refuse?.(e)
      if (reason) {
        refused.push({ lineId: e.lineId, reason })
        continue
      }
      const current = this.server[e.lineId]
      const rev = (current?.rev ?? 0) + 1
      if (e.line === null) delete this.server[e.lineId]
      else this.server[e.lineId] = { ...e.line, rev }
      accepted[e.lineId] = rev
    }
    const remote: PushResult['remote'] = []
    const target = this.options.remoteEditLineId
    if (!this.carolHasEdited && target && this.server[target]) {
      this.carolHasEdited = true
      const line = this.server[target]!
      const text = line.target.replace(/\.$/, '') + ', ka ta.'
      const changed: Line = {
        ...line,
        target: text,
        validations: [],
        isAiDraft: false,
        history: [{ id: `${line.id}.remote`, text, author: 'carol', at: Date.now() }, ...line.history],
        rev: line.rev + 1,
      }
      this.server[target] = changed
      remote.push({ line: changed, by: 'carol' })
    }
    return { accepted, remote, refused }
  }

  /**
   * The sample's "AI": the made-up language's own rule, so a draft reads like the rest of the sample. Another version
   * swaps two neighbouring words, the way a second draft differs a little (never the whole line reversed).
   */
  draft(source: string, current: string, another: boolean): string {
    const text = (this.options.draft ?? toOrrin)(source)
    if (!another || text !== current) return text
    const words = text.split(' ')
    if (words.length < 3) return text
    const i = Math.floor(words.length / 2) - 1
    ;[words[i], words[i + 1]] = [words[i + 1]!, words[i]!]
    return words.join(' ')
  }

  async downloadBible(id: string): Promise<Record<string, string>> {
    await this.wait()
    if (!this.online) throw new Error('No connection')
    return this.options.bibles?.[id] ?? {}
  }
}

// ---- Audio (takes, approvals, uploads). The audio store (audio.ts) talks only to this, so the real sync API can
// fill it in without touching the screens. Two calls, in order: the take's file first, then the take itself.
//
// - uploadTake: sends one take's file. The real one should upload in parts and resume after a dropped connection
//   (takes can be 30 minutes long; a chapter reading longer), and reject on a failed request so the store retries.
// - pushTakes: sends take records (name, trim, approvals, which take plays, deletions), like push() does for lines.
//   A take refused for good (a 403) comes back in `refused` and is dropped with a note, never holding up the rest.


export type AudioPushResult = {
  /** Takes the server accepted. */
  accepted: string[]
  refused?: { takeId: string; reason: string }[]
}

/** What the server has for a project's lines: every take (newest first per line) and which one plays. */
export type RemoteTakes = {
  /** Lines the answer covers (whole files): a sent take missing from here was removed on the server. */
  lineIds: string[]
  takes: Take[]
  plays: Record<string, string>
}

export interface AudioTransport {
  readonly isOnline: boolean
  uploadTake(take: Take, file: string): Promise<{ url: string }>
  pushTakes(entries: AudioOutboxEntry[]): Promise<AudioPushResult>
  onConnectivityChange(listener: (isOnline: boolean) => void): () => void
  /** Others' takes and approvals (the real server). Optional: the sample has nobody else. */
  pullTakes?(): Promise<RemoteTakes>
  /** A URL the phone's player can stream a sent take from (the real server adds a short-lived token). */
  playable?(take: Take): string | undefined
  /** The same stream with a fresh token (a long playback outlived the last one). */
  refreshPlayable?(url: string): Promise<string | undefined>
  /** The project was closed: nothing is written to its storage again. */
  dispose?(): void
  /** Asks the server now whether it answers (Retry while offline); resolves to whether it's online now. */
  recheck?(): Promise<boolean>
  /** What a sent take says, heard by the server's speech recognition and written onto the take. Optional. */
  transcribe?(take: Take, lineText: string, onWindow?: (done: number, total: number) => void): Promise<import('./transcribe').TakeTranscript>
  /** A person's own wording of a take's transcript. */
  saveTranscript?(take: Take, words: string): Promise<import('./transcribe').TakeTranscript>
  /** The waveform the server keeps beside a sent recording (the laptop's "AQPK" sidecar), or null. Never throws. */
  fetchPeaks?(clip: { url?: string }): Promise<Uint8Array | null>
  /** Keeps a waveform beside a sent recording for everyone else; 'refused' stands, 'skipped' may be tried later. */
  putPeaks?(clip: { url?: string }, body: Uint8Array): Promise<'stored' | 'refused' | 'skipped'>
}

/** The sample's pretend audio server: it answers after a delay, and nothing is sent while offline. */
export class SampleAudioTransport implements AudioTransport {
  readonly uploaded = new Map<string, Take>()
  constructor(
    private readonly connection: Pick<SampleTransport, 'isOnline' | 'onConnectivityChange'>,
    private readonly options: { latencyMs?: number; refuse?: (e: AudioOutboxEntry) => string | undefined } = {},
  ) {}

  get isOnline() {
    return this.connection.isOnline
  }

  onConnectivityChange(listener: (isOnline: boolean) => void) {
    return this.connection.onConnectivityChange(listener)
  }

  /** The sample's made-up speech recognition: it "hears" the line's words (or says so), after a pause. */
  async transcribe(take: Take, lineText: string, onWindow?: (done: number, total: number) => void): Promise<import('./transcribe').TakeTranscript> {
    if (!this.isOnline) throw new ServerError('Transcribing needs a connection.', 'offline')
    onWindow?.(0, 1)
    await this.wait()
    onWindow?.(1, 1)
    const words = lineText.trim() || 'Words heard in this take (sample)'
    const list = words.split(/\s+/)
    const len = Math.max(0.1, take.trim[1] - take.trim[0])
    let at = 0
    const timings = list.map((w, i) => {
      const start = words.indexOf(w, at)
      at = start + w.length
      return { word: w, start, end: start + w.length, t0: take.trim[0] + (len * i) / list.length, t1: take.trim[0] + (len * (i + 1)) / list.length }
    })
    return { words, heard: words, model: 'sample', timings }
  }

  async saveTranscript(take: Take, words: string): Promise<import('./transcribe').TakeTranscript> {
    if (!this.isOnline) throw new ServerError('Saving a transcript needs a connection.', 'offline')
    await this.wait()
    return { ...(take.transcript ?? { timings: [] }), words, byPerson: true, cleanedUp: false }
  }

  private wait() {
    return new Promise<void>((resolve) => setTimeout(resolve, this.options.latencyMs ?? 500))
  }

  async uploadTake(take: Take, _file: string) {
    await this.wait()
    if (!this.isOnline) throw new Error('No connection')
    return { url: `sample://takes/${take.id}` }
  }

  async pushTakes(entries: AudioOutboxEntry[]): Promise<AudioPushResult> {
    await this.wait()
    if (!this.isOnline) throw new Error('No connection')
    const accepted: string[] = []
    const refused: { takeId: string; reason: string }[] = []
    for (const e of entries) {
      const reason = this.options.refuse?.(e)
      if (reason) refused.push({ takeId: e.takeId, reason })
      else {
        accepted.push(e.takeId)
        if (e.take) this.uploaded.set(e.takeId, e.take)
        else this.uploaded.delete(e.takeId)
      }
    }
    return { accepted, refused }
  }
}
