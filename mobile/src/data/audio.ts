// The phone's audio: takes on lines, which one plays, approvals, and the takes waiting to be sent. Kept apart from
// the text store (store.ts) so either can change without the other, but built the same way: local first, every
// change lands on the phone at once and waits in an outbox, and a background sync sends it when there is a
// connection. Recording works offline (Sam, Dec 7: Come and See wants phone recording): a take is a file on the
// phone the moment Stop is tapped, and its upload waits in the outbox until the phone is back online.

import type { KeyValueStorage } from './storage'
import type { AudioPushResult, AudioTransport } from './transport'
import { roleRank } from './permissions'
import type { Role } from './types'

export type TakeFormat = 'm4a' | 'wav'

export type TakeEvent = { what: string; by: string; at: number }

export type Take = {
  id: string
  lineId: string
  /** "Take 2", "Chapter reading, verse 9", or what the person renamed it to. */
  name: string
  /** A person's id, or 'ai'. */
  by: string
  at: number
  /** The file on this phone (absent once only the server has it). */
  file?: string
  /** Where the server keeps it, once sent. Played by streaming, never downloaded whole. */
  url?: string
  format: TakeFormat
  durationSec: number
  sizeBytes: number
  /** The part that plays, in seconds into the file. */
  trim: [number, number]
  /** A small waveform (about 64–120 levels, 0–1) for drawing; a sharper one is read from the file when needed. */
  peaks: number[]
  approvals: { by: string; at: number }[]
  /** 'main', or an added track's id. */
  track: string
  /** The line's text when this was recorded, to say "Text changed since this was recorded". */
  textWhenRecorded?: string
  /** A chapter reading cut into verses: every piece shares the same file and id. */
  pieceOf?: string
  history: TakeEvent[]
  /** The Station's edits, applied as it plays (the file never changes): a part taken out, volume, fades. */
  cut?: [number, number]
  gainDb?: number
  fadeIn?: boolean
  fadeOut?: boolean
  /** Bumped by each saved edit ("version 2"). */
  version?: number
  /** Where it starts in its line, in seconds from the line's start (moved on the timeline); 0 when absent. */
  offset?: number
}

/** A file's film: playback only. A still and a strip of small pictures load without the film (q214). */
export type FilmInfo = {
  name: string
  /** The film on this phone, or where it streams from. */
  file?: string
  url?: string
  /** A still picture (a file on the phone), shown until the film is loaded. */
  still?: string
  /** A strip of small pictures, one every `thumbEvery` seconds, side by side in one image. */
  thumbs?: string
  thumbEvery: number
  thumbCount: number
  durationSec: number
  sizeBytes: number
}

export type TakeEdits = Pick<Take, 'trim' | 'cut' | 'gainDb' | 'fadeIn' | 'fadeOut'>

/** Seconds of a fade in or out. */
export const FADE_SEC = 0.5

/** How long a take plays: its trim, less a part taken out. */
export function playedLength(take: Pick<Take, 'trim' | 'cut'>): number {
  const cut = take.cut ? Math.max(0, Math.min(take.cut[1], take.trim[1]) - Math.max(take.cut[0], take.trim[0])) : 0
  return Math.max(0, take.trim[1] - take.trim[0] - cut)
}

/** What the native player applies while a take plays (native/audio.ts PlayRequest.edits). */
export function playEdits(take: Partial<TakeEdits>) {
  return { skip: take.cut, gainDb: take.gainDb ?? 0, fadeIn: take.fadeIn ? FADE_SEC : 0, fadeOut: take.fadeOut ? FADE_SEC : 0 }
}

export type TakeSendState = 'phone' | 'sending' | 'sent'

/** One change waiting to be sent. One per take: later changes to a waiting take replace the earlier one. */
export type AudioOutboxEntry = {
  takeId: string
  lineId: string
  /** The take as it should be on the server; `null` = deleted. */
  take: Take | null
  /** The file still has to be uploaded before the take itself can be sent. */
  needsUpload: boolean
  /** The take that plays for the line after this change, when it changed. */
  plays?: string
  queuedAt: number
}

export type Countdown = 'off' | 'fast' | 'normal' | 'slow'

/** Recording and listening settings ("Yours, on every device"; here, this phone's copy). */
export type AudioSettings = {
  countdown: Countdown
  countBeep: boolean
  /** "Keep, next line" (q208). */
  nextAfterKeep: boolean
  /** Full-quality WAV instead of compressed AAC. */
  wav: boolean
  showFilm: boolean
  filmSound: boolean
  /** "Approve, play next" (q205). */
  approveThenNext: boolean
  /** Listen goes on to the next line when a take ends. */
  playOn: boolean
  speed: number
  /** Listen skips lines that are approved already. */
  skipApproved: boolean
  /** Listen goes straight to the next recorded line; off, playing stops at a line with nothing so it can be recorded. */
  skipEmpty: boolean
  /** Listen keeps the line that plays at the top of its list. */
  follow: boolean
  /** Original-quality voices; off plays the smaller compressed copy (faster on a weak connection). */
  fullQuality: boolean
  /** The timeline snaps a moved or trimmed clip to line edges, the playhead and other clips. */
  snap: boolean
}

export const defaultAudioSettings: AudioSettings = {
  countdown: 'normal',
  countBeep: false,
  nextAfterKeep: true,
  wav: false,
  showFilm: true,
  filmSound: false,
  approveThenNext: true,
  playOn: true,
  speed: 1,
  skipApproved: false,
  skipEmpty: true,
  follow: true,
  fullQuality: false,
  snap: true,
}

export type AudioPolicy = {
  /** "My own takes count as approved" (set by a project lead). */
  selfApprove: boolean
  /** Approvals a recording needs. */
  approvalsNeeded: number
}

export type AudioData = {
  /** Newest first, per line. */
  takes: Record<string, Take[]>
  /** The take that plays for each line. */
  plays: Record<string, string>
  tracks: { id: string; name: string }[]
  policy: AudioPolicy
  /**
   * Timed lines (a sermon, a film): where each line sits in the film, in seconds. A take should fit its window;
   * the recorder shows a bar that fills as it records and says how much too long a take is.
   */
  windows?: Record<string, [number, number]>
  /** Films by chapter id (a sermon or a read-along film). */
  films?: Record<string, FilmInfo>
}

export const AUDIO_KEY = 'aquilla.audio.v1'
export const AUDIO_OUTBOX_KEY = 'aquilla.audio.outbox.v1'
export const AUDIO_SETTINGS_KEY = 'aquilla.audio.settings.v1'

/** Seconds per count in the 3-2-1. */
export function countdownStep(c: Countdown): number {
  return c === 'off' ? 0 : c === 'fast' ? 0.5 : c === 'slow' ? 1.4 : 0.9
}

/** One take stops by itself here: 15 minutes for WAV, 30 compressed. */
export function lengthLimitSec(wav: boolean): number {
  return wav ? 15 * 60 : 30 * 60
}

/** "0:03.2" */
export function clock(sec: number): string {
  const s = Math.max(0, sec)
  const m = Math.floor(s / 60)
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`
}

/** "134 KB", "2.4 MB" */
export function sizeWords(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** Squeezes or stretches levels to `count` bars (max of each span), for drawing. */
export function resample(levels: number[], count: number): number[] {
  if (levels.length === 0) return new Array(count).fill(0.04)
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const a = Math.floor((i / count) * levels.length)
    const b = Math.max(a + 1, Math.floor(((i + 1) / count) * levels.length))
    let m = 0
    for (let k = a; k < b && k < levels.length; k++) m = Math.max(m, levels[k]!)
    out.push(m)
  }
  return out
}

/**
 * Moves a tapped verse mark to the quietest moment within `within` seconds (q209: marks snap to the nearest
 * pause). `levels` are evenly spread over `durationSec`.
 */
export function snapToPause(levels: number[], durationSec: number, at: number, within = 0.6): number {
  if (levels.length === 0 || durationSec <= 0) return at
  const per = durationSec / levels.length
  const from = Math.max(0, Math.floor((at - within) / per))
  const to = Math.min(levels.length - 1, Math.ceil((at + within) / per))
  let best = Math.min(levels.length - 1, Math.max(0, Math.round(at / per)))
  for (let i = from; i <= to; i++) {
    const quieter = levels[i]! < levels[best]! - 0.01
    const sameButCloser = Math.abs(levels[i]! - levels[best]!) <= 0.01 && Math.abs(i * per - at) < Math.abs(best * per - at)
    if (quieter || sameButCloser) best = i
  }
  return Math.round(best * per * 100) / 100
}

/** Turns taps (seconds into one recording) into verse boundaries [0, …marks, end], each snapped and kept apart. */
export function verseBounds(levels: number[], durationSec: number, taps: number[], minGap = 0.5): number[] {
  const marks: number[] = []
  for (const t of taps) {
    const snapped = snapToPause(levels, durationSec, Math.min(t, durationSec - 0.3))
    const floor = (marks[marks.length - 1] ?? 0) + minGap
    marks.push(Math.min(durationSec - 0.1, Math.max(snapped, floor)))
  }
  return [0, ...marks, durationSec]
}

let idCounter = 0
function newId(prefix: string) {
  idCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function read<T>(storage: KeyValueStorage, key: string): T | undefined {
  try {
    const raw = storage.get(key)
    if (raw === undefined) return undefined
    const parsed = JSON.parse(raw) as { v?: number; data?: T }
    if (parsed && typeof parsed === 'object' && parsed.v === 1) return parsed.data
    storage.set(`${key}.kept.unreadable.${Date.now()}`, raw)
    return undefined
  } catch {
    return undefined
  }
}

function write(storage: KeyValueStorage, key: string, data: unknown) {
  storage.set(key, JSON.stringify({ v: 1, data }))
}

export type NewRecording = {
  file: string
  format: TakeFormat
  durationSec: number
  sizeBytes: number
  peaks: number[]
}

export type AudioStatus = { waiting: number; sending: boolean; failure?: string; online: boolean }

export type AudioUndo = { label: string; run: () => void }

const SYNC_DELAY_MS = 600
const RETRY_MS = [2000, 5000, 15000, 30000, 60000]

export class AudioStore {
  private data: AudioData
  private outbox: AudioOutboxEntry[]
  settings: AudioSettings
  private listeners = new Set<() => void>()
  private revision = 0
  private syncTimer: ReturnType<typeof setTimeout> | undefined
  private isSyncing = false
  private failures = 0
  private failure: string | undefined
  private sendingId: string | undefined
  /** Which track the recorder puts new takes on (the header's "main track ▾"); for this session only. */
  private track = 'main'
  /** Files that can be deleted once nothing waits on them (a thrown-away take). */
  private readonly deleteFile: (path: string) => void

  constructor(
    initial: AudioData,
    private meId: string,
    private role: () => Role,
    private readonly transport: AudioTransport,
    private readonly storage: KeyValueStorage,
    options: { deleteFile?: (path: string) => void; now?: () => number } = {},
  ) {
    this.deleteFile = options.deleteFile ?? (() => {})
    if (options.now) this.now = options.now
    this.data = read<AudioData>(storage, AUDIO_KEY) ?? clone(initial)
    const outbox = read<AudioOutboxEntry[]>(storage, AUDIO_OUTBOX_KEY)
    this.outbox = Array.isArray(outbox) ? outbox : []
    this.settings = { ...defaultAudioSettings, ...read<Partial<AudioSettings>>(storage, AUDIO_SETTINGS_KEY) }
    transport.onConnectivityChange((online) => {
      this.bump()
      if (online) {
        this.failures = 0
        this.scheduleSync(0)
      }
    })
    if (this.outbox.length > 0) this.scheduleSync(SYNC_DELAY_MS)
  }

  private now: () => number = () => Date.now()

  // ---- Subscribing (useSyncExternalStore)

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }

  getRevision = () => this.revision

  private bump() {
    this.revision += 1
    for (const l of this.listeners) l()
  }

  private persist() {
    write(this.storage, AUDIO_KEY, this.data)
    write(this.storage, AUDIO_OUTBOX_KEY, this.outbox)
  }

  // ---- Reading

  get me() {
    return this.meId
  }

  /** Who may record: Contributors and above (the desktop's audio.record floor). */
  get canRecord() {
    return roleRank(this.role()) >= roleRank('contributor')
  }

  /** Who may approve a recording: Reviewers and above. */
  get canApprove() {
    return roleRank(this.role()) >= roleRank('reviewer')
  }

  get policy(): AudioPolicy {
    return this.data.policy
  }

  get tracks() {
    return this.data.tracks
  }

  /** The line's window in the film, for timed files; undefined for untimed lines. */
  window(lineId: string): [number, number] | undefined {
    return this.data.windows?.[lineId]
  }

  takes(lineId: string): Take[] {
    return this.data.takes[lineId] ?? []
  }

  take(takeId: string): Take | undefined {
    for (const list of Object.values(this.data.takes)) {
      const t = list.find((x) => x.id === takeId)
      if (t) return t
    }
    return undefined
  }

  /** The take that plays for the line (on the main track), if any. */
  playing(lineId: string): Take | undefined {
    const id = this.data.plays[lineId]
    return this.takes(lineId).find((t) => t.id === id)
  }

  isApproved(take: Take): boolean {
    return take.approvals.length >= this.data.policy.approvalsNeeded
  }

  approvedByMe(take: Take): boolean {
    return take.approvals.some((a) => a.by === this.meId)
  }

  /** 'phone' until the take (and its file) have reached the server. */
  sendState(takeId: string): TakeSendState {
    if (this.sendingId === takeId) return 'sending'
    return this.outbox.some((e) => e.takeId === takeId) ? 'phone' : 'sent'
  }

  get status(): AudioStatus {
    return { waiting: this.outbox.length, sending: this.isSyncing, failure: this.failure, online: this.transport.isOnline }
  }

  /** What a take sounds like: the file on the phone when it is here, else the server's URL (streamed). */
  source(take: Take): string | undefined {
    return take.file ?? take.url
  }

  get recordTrack() {
    return this.track
  }

  setRecordTrack(track: string) {
    this.track = track
    this.bump()
  }

  // ---- Changing

  private queue(take: Take, opts: { needsUpload?: boolean; plays?: string; deleted?: boolean } = {}) {
    const existing = this.outbox.find((e) => e.takeId === take.id)
    const entry: AudioOutboxEntry = {
      takeId: take.id,
      lineId: take.lineId,
      take: opts.deleted ? null : clone(take),
      needsUpload: (existing?.needsUpload ?? false) || !!opts.needsUpload,
      plays: opts.plays ?? existing?.plays,
      queuedAt: this.now(),
    }
    if (existing) this.outbox[this.outbox.indexOf(existing)] = entry
    else this.outbox.push(entry)
  }

  private commit() {
    this.persist()
    this.bump()
    this.scheduleSync(SYNC_DELAY_MS)
  }

  /**
   * Keeps a new recording on a line: it becomes the take that plays (on the main track), counts as approved by its
   * maker when the project allows it, and waits to be uploaded. Returns an undo.
   */
  keep(lineId: string, rec: NewRecording, opts: { trim?: [number, number]; track?: string; name?: string; text?: string; pieceOf?: string; peaks?: number[]; unapproved?: boolean } = {}): { take: Take; approvedByMe: boolean; undo: AudioUndo } {
    const list = this.takes(lineId)
    const at = this.now()
    // A chapter reading's verses are saved unapproved: the marks were placed by the phone, so a person checks each
    const autoApprove = this.data.policy.selfApprove && this.canApprove && !opts.unapproved
    const take: Take = {
      id: newId('take'),
      lineId,
      name: opts.name ?? `Take ${list.length + 1}`,
      by: this.meId,
      at,
      file: rec.file,
      format: rec.format,
      durationSec: rec.durationSec,
      sizeBytes: rec.sizeBytes,
      trim: opts.trim ?? [0, rec.durationSec],
      peaks: opts.peaks ?? rec.peaks,
      approvals: autoApprove ? [{ by: this.meId, at }] : [],
      track: opts.track ?? 'main',
      textWhenRecorded: opts.text,
      pieceOf: opts.pieceOf,
      history: [{ what: opts.pieceOf ? 'Recorded in a chapter reading' : 'Recorded on a phone', by: this.meId, at }],
    }
    const before = this.data.plays[lineId]
    this.data.takes[lineId] = [take, ...list]
    const isMain = take.track === 'main'
    if (isMain) this.data.plays[lineId] = take.id
    this.queue(take, { needsUpload: true, plays: isMain ? take.id : undefined })
    this.commit()
    const undo = {
      label: 'Undo',
      run: () => {
        this.data.takes[lineId] = this.takes(lineId).filter((t) => t.id !== take.id)
        if (isMain) {
          if (before) this.data.plays[lineId] = before
          else delete this.data.plays[lineId]
        }
        const waiting = this.outbox.find((e) => e.takeId === take.id)
        // Never sent: forget it entirely. Already sent: send its removal.
        if (waiting?.needsUpload && this.sendingId !== take.id) this.outbox = this.outbox.filter((e) => e !== waiting)
        else this.queue(take, { deleted: true, plays: before })
        this.commit()
      },
    }
    return { take, approvedByMe: autoApprove, undo }
  }

  /** "Use this take": it plays for its line. */
  choose(takeId: string): AudioUndo | undefined {
    const take = this.take(takeId)
    if (!take || !this.canRecord) return undefined
    const before = this.data.plays[take.lineId]
    this.data.plays[take.lineId] = take.id
    this.queue(take, { plays: take.id })
    this.commit()
    return {
      label: 'Undo',
      run: () => {
        if (before) this.data.plays[take.lineId] = before
        else delete this.data.plays[take.lineId]
        this.queue(take, { plays: before ?? '' })
        this.commit()
      },
    }
  }

  /** Approves (or takes back my approval of) a take. Changing a take's sound later clears approvals. */
  setApproved(takeId: string, approve: boolean): boolean {
    const take = this.take(takeId)
    if (!take || !this.canApprove) return false
    const mine = this.approvedByMe(take)
    if (approve === mine) return true
    const at = this.now()
    take.approvals = approve ? [...take.approvals, { by: this.meId, at }] : take.approvals.filter((a) => a.by !== this.meId)
    take.history.unshift({ what: approve ? 'Approved' : 'Approval taken back', by: this.meId, at })
    this.queue(take)
    this.commit()
    return true
  }

  rename(takeId: string, name: string) {
    const take = this.take(takeId)
    const clean = name.trim()
    if (!take || !clean || !this.canRecord) return
    take.history.unshift({ what: `Renamed from “${take.name}”`, by: this.meId, at: this.now() })
    take.name = clean
    this.queue(take)
    this.commit()
  }

  /** Sets the part that plays. A changed sound needs approving again. */
  setTrim(takeId: string, trim: [number, number]) {
    const take = this.take(takeId)
    if (!take || !this.canRecord) return
    const a = Math.max(0, Math.min(trim[0], take.durationSec))
    const b = Math.max(a + 0.1, Math.min(trim[1], take.durationSec))
    take.trim = [Math.round(a * 100) / 100, Math.round(b * 100) / 100]
    take.approvals = []
    take.history.unshift({ what: `Trimmed to ${take.trim[0].toFixed(1)}–${take.trim[1].toFixed(1)} s`, by: this.meId, at: this.now() })
    this.queue(take)
    this.commit()
  }

  /**
   * Saves the Station's edits. In place, the take's sound changed, so its approvals are cleared and its version
   * goes up; "Save as new" leaves it as it was and adds an edited copy that plays. Returns an undo.
   */
  saveEdits(takeId: string, edits: TakeEdits, asNew: boolean): { take: Take; undo: AudioUndo } | undefined {
    const take = this.take(takeId)
    if (!take || !this.canRecord) return undefined
    const at = this.now()
    const what = describeEdits(take, edits)
    if (asNew) {
      const list = this.takes(take.lineId)
      const copy: Take = {
        ...clone(take),
        ...clone(edits),
        id: newId('take'),
        name: `${take.name}, edited`,
        by: this.meId,
        at,
        approvals: [],
        version: 1,
        history: [{ what: `Made from ${take.name}: ${what}`, by: this.meId, at }],
      }
      const before = this.data.plays[take.lineId]
      this.data.takes[take.lineId] = [copy, ...list]
      if (copy.track === 'main') this.data.plays[take.lineId] = copy.id
      this.queue(copy, { plays: copy.track === 'main' ? copy.id : undefined })
      this.commit()
      return {
        take: copy,
        undo: {
          label: 'Undo',
          run: () => {
            this.data.takes[take.lineId] = this.takes(take.lineId).filter((t) => t.id !== copy.id)
            if (before) this.data.plays[take.lineId] = before
            this.queue(copy, { deleted: true, plays: before })
            this.commit()
          },
        },
      }
    }
    const old = clone(take)
    Object.assign(take, clone(edits))
    take.approvals = []
    take.version = (take.version ?? 1) + 1
    take.history.unshift({ what, by: this.meId, at })
    this.queue(take)
    this.commit()
    return {
      take,
      undo: {
        label: 'Undo',
        run: () => {
          const live = this.take(takeId)
          if (!live) return
          Object.assign(live, old)
          if (old.cut === undefined) delete live.cut
          this.queue(live)
          this.commit()
        },
      },
    }
  }

  /** Deletes a take. If it played, the newest other take on the main track plays instead. Returns an undo. */
  remove(takeId: string): AudioUndo | undefined {
    const take = this.take(takeId)
    if (!take || !this.canRecord) return undefined
    const list = this.takes(take.lineId)
    const at = list.indexOf(take)
    const wasPlaying = this.data.plays[take.lineId] === take.id
    this.data.takes[take.lineId] = list.filter((t) => t !== take)
    let next: string | undefined
    if (wasPlaying) {
      next = this.data.takes[take.lineId]!.find((t) => t.track === 'main')?.id
      if (next) this.data.plays[take.lineId] = next
      else delete this.data.plays[take.lineId]
    }
    const waiting = this.outbox.find((e) => e.takeId === take.id)
    if (waiting?.needsUpload && this.sendingId !== take.id) this.outbox = this.outbox.filter((e) => e !== waiting)
    else this.queue(take, { deleted: true, plays: wasPlaying ? next ?? '' : undefined })
    this.commit()
    return {
      label: 'Undo',
      run: () => {
        const now = this.takes(take.lineId)
        now.splice(Math.min(at, now.length), 0, take)
        this.data.takes[take.lineId] = now
        if (wasPlaying) this.data.plays[take.lineId] = take.id
        this.queue(take, { needsUpload: !take.url, plays: wasPlaying ? take.id : undefined })
        this.commit()
      },
    }
  }

  /** The chapter's film, when it has one. */
  film(chapterId: string): FilmInfo | undefined {
    return this.data.films?.[chapterId]
  }

  /** The other parts of a cut take on the same line (they play in their own places). */
  pieces(take: Take): Take[] {
    if (!take.pieceOf) return []
    return this.takes(take.lineId).filter((t) => t !== take && t.pieceOf === take.pieceOf && t.track === take.track && t.file === take.file)
  }

  /** Puts back a take's trim, place and approvals (the undo for timeline edits). */
  private restorer(take: Take, label = 'Undo'): AudioUndo {
    const trim: [number, number] = [take.trim[0], take.trim[1]]
    const offset = take.offset
    const approvals = take.approvals.slice()
    return {
      label,
      run: () => {
        take.trim = trim
        take.offset = offset
        take.approvals = approvals
        take.history.unshift({ what: 'Change undone', by: this.meId, at: this.now() })
        this.queue(take)
        this.commit()
      },
    }
  }

  /**
   * Moves where a take starts in its line (the timeline's drag and Move…). The sound is the same, so approvals stay.
   * Returns an undo.
   */
  setPlacement(takeId: string, offset: number): AudioUndo | undefined {
    const take = this.take(takeId)
    if (!take || !this.canRecord) return undefined
    const undo = this.restorer(take)
    take.offset = Math.round(offset * 100) / 100 || undefined
    take.history.unshift({ what: `Moved to ${(take.offset ?? 0).toFixed(1)} s into its line`, by: this.meId, at: this.now() })
    this.queue(take)
    this.commit()
    return undo
  }

  /**
   * A trim from the timeline's grips: the part that plays and where it starts change together, so the sound under
   * the other edge stays where it was. A changed sound needs approving again. Returns an undo (approvals come back).
   */
  trimInPlace(takeId: string, trim: [number, number], offset: number): AudioUndo | undefined {
    const take = this.take(takeId)
    if (!take || !this.canRecord) return undefined
    const undo = this.restorer(take)
    take.offset = Math.round(offset * 100) / 100 || undefined
    this.setTrim(takeId, trim)
    return undo
  }

  /**
   * Cuts a take in two at a moment in its file. Both parts stay on the line, share the one file (sent once), play in
   * their own places, and both need approving (Sam, Oct 12). Returns the new part and an undo.
   */
  split(takeId: string, atFileSec: number): { piece: Take; undo: AudioUndo } | undefined {
    const take = this.take(takeId)
    if (!take || !this.canRecord) return undefined
    const cut = Math.round(atFileSec * 100) / 100
    if (cut <= take.trim[0] + 0.2 || cut >= take.trim[1] - 0.2) return undefined
    const undoTake = this.restorer(take)
    const pieceOfBefore = take.pieceOf
    const at = this.now()
    const group = take.pieceOf ?? take.id
    const piece: Take = {
      ...take,
      id: `${take.id}-p${Math.round(at % 1e6)}`,
      name: `${take.name}, second part`,
      at,
      trim: [cut, take.trim[1]],
      offset: Math.round(((take.offset ?? 0) + (cut - take.trim[0])) * 100) / 100,
      approvals: [],
      pieceOf: group,
      history: [{ what: `Cut from ${take.name}`, by: this.meId, at }],
    }
    take.pieceOf = group
    take.trim = [take.trim[0], cut]
    take.approvals = []
    take.history.unshift({ what: `Cut in two at ${cut.toFixed(1)} s`, by: this.meId, at })
    const list = this.takes(take.lineId)
    list.splice(list.indexOf(take), 0, piece)
    this.data.takes[take.lineId] = list
    this.queue(take)
    this.queue(piece)
    this.commit()
    return {
      piece,
      undo: {
        label: 'Undo',
        run: () => {
          this.data.takes[take.lineId] = this.takes(take.lineId).filter((t) => t !== piece)
          this.queue(piece, { deleted: true })
          take.pieceOf = pieceOfBefore
          undoTake.run()
        },
      },
    }
  }

  /** A take thrown away before it was kept (Retake): only its file goes. */
  discard(file: string) {
    this.deleteFile(file)
  }

  setSettings(patch: Partial<AudioSettings>) {
    this.settings = { ...this.settings, ...patch }
    write(this.storage, AUDIO_SETTINGS_KEY, this.settings)
    this.bump()
  }

  // ---- Sending

  private scheduleSync(delay: number) {
    if (this.syncTimer !== undefined) clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => {
      this.syncTimer = undefined
      void this.sync()
    }, delay)
  }

  /**
   * Sends what waits, oldest first: each take's file is uploaded (resumable on the real server), then the take
   * itself. One failed upload stops the round and retries later with a growing wait; nothing is lost meanwhile.
   */
  async sync(): Promise<void> {
    if (this.isSyncing || this.outbox.length === 0) return
    if (!this.transport.isOnline) {
      this.bump()
      return
    }
    this.isSyncing = true
    this.bump()
    let refused: string | undefined
    try {
      while (this.outbox.length > 0) {
        const entry = this.outbox[0]!
        if (entry.needsUpload && entry.take?.file) {
          this.sendingId = entry.takeId
          this.bump()
          // The verses of one chapter reading share one file: it is uploaded once and every piece points at it
          const file = entry.take.file
          const already = Object.values(this.data.takes).flat().find((t) => t.file === file && t.url)?.url
          const { url } = already ? { url: already } : await this.transport.uploadTake(entry.take, file)
          this.sendingId = undefined
          // The take may have changed while its file was on the way: the newest entry gets the URL
          const live = this.take(entry.takeId)
          if (live) live.url = url
          const now = this.outbox.find((e) => e.takeId === entry.takeId)
          if (now) {
            now.needsUpload = false
            if (now.take) now.take.url = url
          }
          this.persist()
        }
        const batch = this.outbox.filter((e) => !e.needsUpload)
        if (batch.length === 0) break
        const result: AudioPushResult = await this.transport.pushTakes(batch)
        const done = new Set([...result.accepted, ...(result.refused ?? []).map((r) => r.takeId)])
        this.outbox = this.outbox.filter((e) => !(done.has(e.takeId) && batch.some((b) => b.takeId === e.takeId && b.queuedAt === e.queuedAt)))
        this.persist()
        if (result.refused?.length) refused = result.refused[0]!.reason
        if (done.size === 0) break
      }
      this.failures = 0
      // A refused take (the person's role doesn't allow it) is dropped with a note; it never holds up the rest
      this.failure = refused
    } catch (e) {
      this.sendingId = undefined
      this.failures += 1
      this.failure = this.transport.isOnline ? (e instanceof Error ? e.message : 'Couldn’t send') : undefined
      if (this.transport.isOnline) this.scheduleSync(RETRY_MS[Math.min(this.failures - 1, RETRY_MS.length - 1)]!)
    } finally {
      this.isSyncing = false
      this.bump()
    }
  }
}

/** "Trimmed to 0.4–5.1 s, a part taken out (2.0–2.6 s), +3 dB, fade in" for a take's history. */
export function describeEdits(take: TakeEdits, edits: TakeEdits): string {
  const out: string[] = []
  if (edits.trim[0] !== take.trim[0] || edits.trim[1] !== take.trim[1]) out.push(`Trimmed to ${edits.trim[0].toFixed(1)}–${edits.trim[1].toFixed(1)} s`)
  if (edits.cut && (edits.cut[0] !== take.cut?.[0] || edits.cut[1] !== take.cut?.[1])) out.push(`a part taken out (${edits.cut[0].toFixed(1)}–${edits.cut[1].toFixed(1)} s)`)
  if (!edits.cut && take.cut) out.push('the taken-out part put back')
  if ((edits.gainDb ?? 0) !== (take.gainDb ?? 0)) out.push(`${(edits.gainDb ?? 0) > 0 ? '+' : ''}${edits.gainDb ?? 0} dB`)
  if (!!edits.fadeIn !== !!take.fadeIn) out.push(edits.fadeIn ? 'fade in' : 'no fade in')
  if (!!edits.fadeOut !== !!take.fadeOut) out.push(edits.fadeOut ? 'fade out' : 'no fade out')
  const s = out.join(', ') || 'Saved unchanged'
  return s[0]!.toUpperCase() + s.slice(1)
}
