// Listening (area 4): which line Listen is on, playing a chapter line after line, Repeat line, and approving then
// going on (q205). It lives outside the Listen screen so playing carries on when the screen is left: the slim
// player above the dock (m-work-mini) shows the same queue. One player for the whole app (q5), so this only says
// what to play next; the player itself is native (native/audio.ts) and is passed in, so tests use a fake one.

import { playEdits, type AudioStore, type Take } from './audio'
import type { ProjectStore } from './store'
import type { Line } from './types'

export type PlayerLike = {
  play(req: { key: string; source: string; from: number; to: number; rate?: number; label?: string; edits?: ReturnType<typeof playEdits> }, onEnd?: () => void): Promise<boolean>
  pause(): void
  resume(): void
  seek(sec: number): void
  stop(): void
  setRate(rate: number): void
  get(): { key?: string; isPlaying: boolean; position: number; from: number; to: number; failed?: string }
}

/** What the switch at the top of Listen plays: the translation's takes, the source's sound, or both in turn. */
export type ListenMode = 'takes' | 'source' | 'both'

export type ListenState = {
  lineId?: string
  /** True from the first Play until × on the slim player (or Stop): the slim player shows while this is set. */
  active: boolean
  /** Play the next line when one ends. Off for a card's own play button (one line only). */
  playOn: boolean
  repeat: boolean
  mode: ListenMode
}

export const listenKey = (lineId: string) => `listen|${lineId}`

/** A line's state words for the list and the player's first line (plum = audio, q206). */
export function recordingWords(audio: AudioStore, take: Take | undefined, names: (id: string) => string): { words: string; tone: 'approved' | 'check' | 'none' } {
  if (!take) return { words: 'Not recorded yet', tone: 'none' }
  if (take.approvals.length === 0) return { words: 'Recording not approved yet', tone: 'check' }
  const who = take.approvals.map((a) => (a.by === audio.me ? 'you' : names(a.by)))
  const list = who.length === 1 ? who[0]! : `${who.slice(0, -1).join(', ')} and ${who[who.length - 1]}`
  if (!audio.isApproved(take)) return { words: `${take.approvals.length} of ${audio.policy.approvalsNeeded} approvals`, tone: 'check' }
  return { words: `Approved by ${list}`, tone: 'approved' }
}

/**
 * The wide button under Play (m-listen, m-listen-dark, m-listen-commenter): what it says and whether it approves,
 * takes back, records, or only explains.
 */
export function approveButton(
  audio: AudioStore,
  take: Take | undefined,
  hasNext: boolean,
): { label: string; kind: 'approve' | 'remove' | 'record' | 'blocked'; why?: string } {
  if (!take) return audio.canRecord ? { label: 'Record this line', kind: 'record' } : { label: 'Nothing recorded yet', kind: 'blocked', why: 'Recording is for Contributors and up.' }
  if (!audio.canApprove) return { label: 'Only Reviewers and up approve', kind: 'blocked', why: 'Approving recordings is for Reviewers, Maintainers and Project leads.' }
  if (audio.approvedByMe(take)) return { label: 'Remove my approval', kind: 'remove' }
  if (take.by === audio.me && !audio.policy.selfApprove) return { label: 'Your own recording', kind: 'blocked', why: 'This project asks someone else to approve your recordings.' }
  const others = take.approvals.length > 0
  if (audio.settings.approveThenNext && hasNext) return { label: others ? 'Add my approval, play next' : 'Approve, play next', kind: 'approve' }
  return { label: others ? 'Add my approval' : 'Approve recording', kind: 'approve' }
}

export class ListenQueue {
  private state: ListenState = { active: false, playOn: true, repeat: false, mode: 'takes' }
  private listeners = new Set<() => void>()
  /** Takes played in this session, for "Approve without listening?" (m-approve-unheard). */
  private heard = new Set<string>()

  constructor(
    private readonly project: ProjectStore,
    private readonly audio: AudioStore,
    private readonly player: PlayerLike,
    private readonly say: (text: string) => void = () => {},
  ) {}

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }

  get = () => this.state

  private set(patch: Partial<ListenState>) {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l()
  }

  private lines(lineId: string): Line[] {
    const line = this.project.line(lineId)
    return line ? this.project.chapterLines(line.chapterId) : []
  }

  take(lineId: string): Take | undefined {
    return this.audio.playing(lineId)
  }

  hasHeard(takeId: string) {
    return this.heard.has(takeId)
  }

  /** The line after (or before) this one; with `skipEmpty`, the next one that has a recording. */
  neighbour(lineId: string, delta: 1 | -1, skipEmpty = false): Line | undefined {
    const lines = this.lines(lineId)
    let i = lines.findIndex((l) => l.id === lineId) + delta
    while (i >= 0 && i < lines.length) {
      const l = lines[i]!
      if (!skipEmpty || this.take(l.id)) return l
      i += delta
    }
    return undefined
  }

  /** Opens Listen on a line without playing it (Listen from a line's ⋯ or More). */
  open(lineId: string) {
    if (this.state.lineId === lineId) return
    const playing = this.state.lineId && this.player.get().key === listenKey(this.state.lineId) && this.player.get().isPlaying
    if (playing) this.player.stop()
    this.set({ lineId })
  }

  setMode(mode: ListenMode) {
    this.set({ mode })
  }

  setRepeat(repeat: boolean) {
    this.set({ repeat })
  }

  isPlaying(lineId = this.state.lineId) {
    const s = this.player.get()
    return !!lineId && s.key === listenKey(lineId) && s.isPlaying
  }

  /**
   * Plays a line's take from its start (or from `from`). The mode decides the sound: this sample has no source
   * recordings, so Source and Both say so and play the take.
   */
  async play(lineId: string, opts: { playOn?: boolean; from?: number } = {}): Promise<boolean> {
    const take = this.take(lineId)
    this.set({ lineId, active: true, playOn: opts.playOn ?? this.state.playOn })
    if (!take) {
      this.player.stop()
      this.say('Nothing recorded on this line yet.')
      return false
    }
    const source = this.audio.source(take)
    if (!source) {
      this.say('This take isn’t on this phone, and there is no connection to stream it.')
      return false
    }
    this.heard.add(take.id)
    const line = this.project.line(lineId)
    const ref = line ? refOf(this.project, line) : ''
    const ok = await this.player.play(
      { key: listenKey(lineId), source, from: opts.from ?? take.trim[0], to: take.trim[1], rate: this.audio.settings.speed, label: `${ref} · ${take.name}`, edits: playEdits(take) },
      () => this.ended(lineId),
    )
    if (!ok) this.say(this.player.get().failed ?? 'That recording couldn’t be played.')
    return ok
  }

  private ended(lineId: string) {
    if (this.state.lineId !== lineId) return
    if (this.state.repeat) {
      void this.play(lineId)
      return
    }
    if (!this.state.playOn || !this.audio.settings.playOn) return
    const skip = this.audio.settings.skipEmpty
    const next = this.neighbour(lineId, 1, skip)
    if (!next) {
      this.say('That was the last line of the chapter.')
      return
    }
    // Off: playing stops at the first line with nothing, so it can be recorded
    if (!this.take(next.id)) {
      this.set({ lineId: next.id })
      return
    }
    void this.play(next.id)
  }

  /** The big Play: pause, resume, or start the line on top. */
  toggle() {
    const id = this.state.lineId
    if (!id) return
    const s = this.player.get()
    if (s.key === listenKey(id)) {
      if (s.isPlaying) {
        this.player.pause()
        return
      }
      const take = this.take(id)
      if (take && s.position < take.trim[1] - 0.05) {
        this.player.resume()
        this.set({ active: true })
        return
      }
    }
    void this.play(id, { playOn: true })
  }

  /** ⏭ (and swiping the card left): the next line; it starts if something was playing. */
  next() {
    this.step(1)
  }

  /** ⏮: just after a line starts it goes to the line before; later, back to this line's start. */
  prev() {
    const id = this.state.lineId
    const s = this.player.get()
    if (id && s.key === listenKey(id) && s.position - s.from > 1.5) {
      this.player.seek(s.from)
      return
    }
    this.step(-1)
  }

  private step(delta: 1 | -1) {
    const id = this.state.lineId
    if (!id) return
    const to = this.neighbour(id, delta)
    if (!to) return
    const wasPlaying = this.isPlaying(id)
    if (wasPlaying) void this.play(to.id)
    else {
      if (this.player.get().key === listenKey(id)) this.player.stop()
      this.set({ lineId: to.id })
    }
  }

  /** Jumps within the line (tapping the waveform), as a fraction of the part that plays. */
  seekTo(fraction: number) {
    const id = this.state.lineId
    const take = id ? this.take(id) : undefined
    if (!id || !take) return
    const at = take.trim[0] + Math.max(0, Math.min(1, fraction)) * (take.trim[1] - take.trim[0])
    if (this.player.get().key === listenKey(id)) this.player.seek(at)
    else void this.play(id, { from: at })
  }

  setSpeed(rate: number) {
    this.audio.setSettings({ speed: rate })
    this.player.setRate(rate)
  }

  /**
   * Approves the take that plays and, with "Approve, play next" on, plays the next line. Returns an undo, or
   * undefined when nothing changed.
   */
  approve(lineId: string): { undo: () => void; movedOn: boolean } | undefined {
    const take = this.take(lineId)
    if (!take || !this.audio.setApproved(take.id, true)) return undefined
    const next = this.neighbour(lineId, 1, this.audio.settings.skipEmpty)
    const movedOn = this.audio.settings.approveThenNext && !!next
    if (movedOn && next) {
      if (this.take(next.id)) void this.play(next.id, { playOn: true })
      else {
        this.player.stop()
        this.set({ lineId: next.id })
      }
    }
    return {
      movedOn,
      undo: () => {
        this.audio.setApproved(take.id, false)
        if (movedOn) {
          this.player.stop()
          this.set({ lineId })
        }
      },
    }
  }

  removeApproval(lineId: string): (() => void) | undefined {
    const take = this.take(lineId)
    if (!take || !this.audio.setApproved(take.id, false)) return undefined
    return () => void this.audio.setApproved(take.id, true)
  }

  /** × on the slim player: stops and hides it. */
  close() {
    this.player.stop()
    this.set({ active: false })
  }
}

function refOf(project: ProjectStore, line: Line) {
  const chapter = project.chapter(line.chapterId)
  return line.kind === 'heading' ? `${chapter.title}, heading` : `${chapter.title}:${line.verse}`
}
