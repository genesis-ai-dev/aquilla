// The phone's audio: takes on lines, which one plays, approvals, and the takes waiting to be sent. Kept apart from
// the text store (store.ts) so either can change without the other, but built the same way: local first, every
// change lands on the phone at once and waits in an outbox, and a background sync sends it when there is a
// connection. Recording works offline (Sam, Dec 7: Come and See wants phone recording): a take is a file on the
// phone the moment Stop is tapped, and its upload waits in the outbox until the phone is back online.

import { cantTranscribe, type TakeTranscript } from './transcribe'
import type { KeyValueStorage } from './storage'
import type { AudioPushResult, AudioTransport, RemoteTakes } from './transport'
import { onNamedList, roleRank } from './permissions'
import type { Role } from './types'
import { peaksCache, type PeaksClip, type PeaksSources } from './peaks'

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
  /**
   * A free clip (Unlink on the timeline): it stays at this place on the file's clock and counts for no line. It is
   * kept in its old line's list only so it has a home; it never plays for that line and never needs approving.
   */
  free?: { at: number }
  /** "Even out loudness" from a track's sheet, in dB, on top of the Station's own volume; Clear removes it. */
  evenedDb?: number
  /** Placed from the Library: which Library recording it came from ("Where it is used"). */
  libraryId?: string
  /**
   * A new version made on this phone from an earlier take (Record over): the take it replaces, so the server is told
   * (the website's referenceAudioId + versionChanges) and the earlier one is removed.
   */
  replaces?: string
  /** What the take says (Transcribe), as the server keeps it on the take. */
  transcript?: import('./transcribe').TakeTranscript
  /**
   * The server refused it (a role, a project rule, a file too big or missing): why. The take stays on this phone,
   * visible with the reason, like refused text; it is never dropped by a later read of the server's takes.
   */
  refused?: string
}

/**
 * The Library (area 7): recordings and voices kept for the whole organization, not one file. A recording counts
 * for nothing until a person places it on a line, where it becomes a take that needs approving there (q218).
 */
export type LibraryRecording = {
  id: string
  name: string
  by: string
  at: number
  file?: string
  url?: string
  format: TakeFormat
  durationSec: number
  sizeBytes: number
  peaks: number[]
}

/** A voice: always an AI voice, said so everywhere, with whose recordings made it. */
export type LibraryVoice = {
  id: string
  name: string
  /** "Narrator", "Shepherd" (a character), or none. */
  role?: string
  /** The person whose recordings it was made from, when it was. */
  from?: string
  /** A short sample of how it sounds (a file on the phone or a URL). */
  sample?: string
  speed: 'Slower' | 'Normal' | 'Faster'
  delivery: 'Calm' | 'Balanced' | 'Lively'
  quality: 'Standard' | 'High'
  language: string
  /** "Trained from 14 approved takes", or what it was described as. */
  description: string
}

export type Library = { recordings: LibraryRecording[]; voices: LibraryVoice[] }

/** A recording of the source (the original language), one per line: the timeline's second audio track. */
export type SourceRecording = {
  file?: string
  url?: string
  durationSec: number
  peaks: number[]
}

/** One timeline track's mix, on this phone: mute, solo, volume (0–100 %) and hidden. */
export type TrackMix = { mute: boolean; solo: boolean; volume: number; hidden: boolean }
export const defaultMix: TrackMix = { mute: false, solo: false, volume: 100, hidden: false }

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
export function playEdits(take: Partial<TakeEdits> & { evenedDb?: number }, extraDb = 0) {
  return { skip: take.cut, gainDb: (take.gainDb ?? 0) + (take.evenedDb ?? 0) + extraDb, fadeIn: take.fadeIn ? FADE_SEC : 0, fadeOut: take.fadeOut ? FADE_SEC : 0 }
}

/** A track volume in per cent as dB for the player (0 % is silence, handled by muting). */
export function volumeDb(percent: number): number {
  return percent >= 100 ? 0 : 20 * Math.log10(Math.max(1, percent) / 100)
}

/** Loudness from a take's levels (the mean of its louder half), to even takes out against each other. */
export function loudness(t: Pick<Take, 'peaks'>): number {
  if (t.peaks.length === 0) return 0
  const v = [...t.peaks].sort((a, b) => b - a).slice(0, Math.max(1, Math.floor(t.peaks.length / 2)))
  return v.reduce((s, x) => s + x, 0) / v.length
}

/**
 * The change that brings a take to a target loudness (LUFS), estimated from its levels: −16 LUFS sits at a level
 * of 0.5 and every 20 dB is a factor of ten. At most ±9 dB, in whole dB.
 */
export function evenOutDb(t: Pick<Take, 'peaks' | 'gainDb'>, lufs: number): number {
  const target = 0.5 * Math.pow(10, (lufs + 16) / 20)
  const now = loudness(t) * Math.pow(10, (t.gainDb ?? 0) / 20)
  return Math.max(-9, Math.min(9, Math.round(20 * Math.log10(target / Math.max(0.01, now)))))
}

export type TakeSendState = 'phone' | 'sending' | 'sent' | 'refused'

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
  /**
   * A removal that waits for another take (Record over: the old version goes only once the server has the new one).
   * If the new one is refused, the removal is dropped and the old take comes back (review Dec 16, #8).
   */
  after?: string
  /** The removed take as it was, to bring it back if the take it waits for is refused. */
  removed?: Take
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
  /** Each timeline track's mute, solo, volume and hidden ('dub', 'src', 'lines', 'film'), on this phone. */
  mix: Record<string, TrackMix>
  /** The timeline's Source audio lane: off on a phone until turned on in the Media menu (Sam, Dec 12). */
  sourceLane: boolean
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
  mix: {},
  sourceLane: false,
}

export type AudioPolicy = {
  /** "My own takes count as approved" (set by a project lead). */
  selfApprove: boolean
  /** Approvals a recording needs. */
  approvalsNeeded: number
  /** The server's audio validation rules (AQU-490; absent = unrestricted): may I approve my own takes, */
  allowSelf?: boolean
  /** the lowest role that approves, */
  roleFloor?: 'reviewer' | 'project_lead' | 'maintainer'
  /** and the named approvers (empty or absent = anyone with the role). */
  namedApprovers?: string[]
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
  /** Recordings of the source, by line id (the timeline's original-language track). */
  sources?: Record<string, SourceRecording>
  /** The organization's Library (kept on this phone too, so it works offline). */
  library?: Library
}

/** A project with no recordings yet (a real project before its takes are read from the server). */
export function emptyAudio(): AudioData {
  return { takes: {}, plays: {}, tracks: [{ id: 'main', name: 'Main track' }], policy: { selfApprove: false, approvalsNeeded: 1 } }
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

/** Storage of a closed project's audio store: nothing is written there again (a reopened project owns it now). */
const closedStorage = new WeakSet<KeyValueStorage>()

function write(storage: KeyValueStorage, key: string, data: unknown) {
  if (closedStorage.has(storage)) return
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
/**
 * How long a thrown-away recording's file stays on the phone after its take goes (Undo on Keep, Delete): long enough
 * for the toast's Undo to bring it back; then the file is deleted if nothing uses it any more. A file left by an app
 * killed inside the window is swept the next time the project opens (sweepFiles).
 */
export const FILE_UNDO_WINDOW_MS = 60_000

/** Every file path a value mentions (a take's `file`, a Library recording's, a source's, a voice's `sample`). */
function collectFiles(value: unknown, into: Set<string>) {
  if (Array.isArray(value)) {
    for (const v of value) collectFiles(v, into)
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if ((k === 'file' || k === 'sample') && typeof v === 'string' && v) into.add(v)
      else if (v && typeof v === 'object') collectFiles(v, into)
    }
  }
}

/** The recorder's own files (rec-<time>.wav|aac); the only ones a sweep may delete. */
export function isRecorderFile(path: string) {
  return /(^|\/)rec-[0-9a-z]+\.(wav|aac|m4a)$/.test(path)
}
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
    options: { deleteFile?: (path: string) => void; now?: () => number; fileUndoWindowMs?: number; span?: (lineId: string) => [number, number] | undefined; film?: (chapterId: string) => FilmInfo | null | undefined } = {},
  ) {
    this.deleteFile = options.deleteFile ?? (() => {})
    this.span = options.span
    this.filmOf = options.film
    this.fileUndoWindowMs = options.fileUndoWindowMs ?? FILE_UNDO_WINDOW_MS
    if (options.now) this.now = options.now
    this.data = read<AudioData>(storage, AUDIO_KEY) ?? clone(initial)
    const outbox = read<AudioOutboxEntry[]>(storage, AUDIO_OUTBOX_KEY)
    this.outbox = Array.isArray(outbox) ? outbox : []
    this.settings = { ...defaultAudioSettings, ...read<Partial<AudioSettings>>(storage, AUDIO_SETTINGS_KEY) }
    this.unConnectivity = transport.onConnectivityChange((online) => {
      this.bump()
      if (online) {
        this.failures = 0
        this.scheduleSync(0)
      }
    })
    if (this.outbox.length > 0) this.scheduleSync(SYNC_DELAY_MS)
    // a waveform worked out in the background redraws the screens that show it
    this.unPeaks = peaksCache().subscribe(() => this.bump())
  }

  private unPeaks: (() => void) | undefined
  /** Where waveforms come from for this project: the server's stored copy beside each recording, and its stream. */
  private get peaksSources(): PeaksSources {
    const t = this.transport
    return {
      online: () => t.isOnline,
      fetchStored: t.fetchPeaks ? (clip) => t.fetchPeaks!(clip) : undefined,
      putStored: t.putPeaks && this.canRecord ? (clip, body) => t.putPeaks!(clip, body) : undefined,
      // a take's stream needs its line's file token; a Library recording without a line streams as it is
      streamUrl: (clip) => {
        const take = clip as Partial<Take>
        if (!clip.url) return undefined
        return t.playable && take.lineId ? t.playable(take as Take) : clip.url.startsWith('frontier-audio://') ? undefined : clip.url
      },
    }
  }

  /**
   * A recording's FULL waveform for drawing (Sam, Dec 12): worked out once and kept on this phone (data/peaks.ts),
   * from its file, the server's stored copy, or, when allowed, the recording itself. Until it lands, the take's own
   * small saved levels; the screens redraw when it does.
   */
  waveform(rec: PeaksClip & { peaks?: number[] }): number[] {
    const cache = peaksCache()
    const have = cache.get(rec)
    void cache.load(rec, this.peaksSources)
    return have ?? rec.peaks ?? []
  }

  private now: () => number = () => Date.now()
  private unConnectivity: (() => void) | undefined
  private disposed = false

  /** The project was closed: its takes stay on disk as they are, and it never sends, reads or writes again. */
  dispose() {
    if (this.disposed) return
    // the Undo toasts go with the project: files waiting out their window go now (if still unused)
    this.deleteUnusedNow()
    this.persist()
    this.disposed = true
    closedStorage.add(this.storage)
    this.unConnectivity?.()
    this.unConnectivity = undefined
    this.unPeaks?.()
    this.unPeaks = undefined
    if (this.syncTimer !== undefined) clearTimeout(this.syncTimer)
    this.syncTimer = undefined
    this.transport.dispose?.()
  }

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

  /** Who may approve a recording: Reviewers and above, raised by the project's audio floor and its named approvers. */
  get canApprove() {
    const floor = this.data.policy.roleFloor
    if (roleRank(this.role()) < Math.max(roleRank('reviewer'), floor ? roleRank(floor) : 0)) return false
    return onNamedList(this.data.policy.namedApprovers, this.meId)
  }

  /** Why I can't approve this take, when the project's rules say so (as the server checks them); else undefined. */
  whyNotApprove(take: Take): string | undefined {
    const { roleFloor, namedApprovers } = this.data.policy
    if (!onNamedList(namedApprovers, this.meId)) return `On this project only its named approvers approve recordings: ${namedApprovers!.join(', ')}.`
    if (!this.canApprove) return roleFloor && roleFloor !== 'reviewer' ? `Approving recordings here is for ${roleFloor === 'maintainer' ? 'Maintainers' : 'Project leads and up'}.` : 'Approving recordings is for Reviewers and up.'
    if (take.by === this.meId && this.data.policy.allowSelf === false) return 'This project asks someone else to approve your recordings.'
    return undefined
  }

  get policy(): AudioPolicy {
    return this.data.policy
  }

  get tracks() {
    return this.data.tracks
  }

  /** The line's own times (a timed file's start and end, in seconds), when the project has them. */
  private readonly span: ((lineId: string) => [number, number] | undefined) | undefined

  /**
   * The line's window in the film, for timed files; undefined for untimed lines. The line's own times win (a subtitle
   * file's cells, which Edit timestamps changes); the audio data's windows are the fallback.
   */
  window(lineId: string): [number, number] | undefined {
    return this.span?.(lineId) ?? this.data.windows?.[lineId]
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

  /** Recording numbers for some lines: recorded (a take plays), approved, and recorded but not approved yet. */
  stats(lineIds: string[]): { recorded: number; approved: number; toCheck: number } {
    let recorded = 0
    let approved = 0
    for (const id of lineIds) {
      const t = this.playing(id)
      if (!t) continue
      recorded += 1
      if (this.isApproved(t)) approved += 1
    }
    return { recorded, approved, toCheck: recorded - approved }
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
    if (this.outbox.some((e) => e.takeId === takeId)) return 'phone'
    return this.take(takeId)?.refused ? 'refused' : 'sent'
  }

  get status(): AudioStatus {
    return { waiting: this.outbox.length, sending: this.isSyncing, failure: this.failure, online: this.transport.isOnline }
  }

  /** A stream that stopped because its token ran out, with a new token (undefined: not a server stream). */
  refreshSource(url: string): Promise<string | undefined> {
    return this.transport.refreshPlayable?.(url).catch(() => undefined) ?? Promise.resolve(undefined)
  }

  /** What a take sounds like: the file on the phone when it is here, else the server's URL (streamed). */
  source(take: Take): string | undefined {
    return take.file ?? (this.transport.playable ? this.transport.playable(take) : take.url)
  }

  get recordTrack() {
    return this.track
  }

  setRecordTrack(track: string) {
    this.track = track
    this.bump()
  }

  // ---- Changing

  private queue(take: Take, opts: { needsUpload?: boolean; plays?: string; deleted?: boolean; after?: string } = {}) {
    const existing = this.outbox.find((e) => e.takeId === take.id)
    // A change to a refused take is a new try: its file goes again if it never got there
    const retryUpload = !!take.refused && !take.url && !!take.file
    delete take.refused
    const entry: AudioOutboxEntry = {
      takeId: take.id,
      lineId: take.lineId,
      take: opts.deleted ? null : clone(take),
      needsUpload: (existing?.needsUpload ?? false) || !!opts.needsUpload || retryUpload,
      plays: opts.plays ?? existing?.plays,
      queuedAt: this.now(),
      ...(opts.deleted && opts.after ? { after: opts.after, removed: clone(take) } : {}),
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
    const autoApprove = this.data.policy.selfApprove && this.data.policy.allowSelf !== false && this.canApprove && !opts.unapproved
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
        // nothing brings this take back: its file goes once an upload reading it has had time to stop
        if (take.file) this.deleteLater(take.file)
      },
    }
    return { take, approvedByMe: autoApprove, undo }
  }

  /**
   * Record over (the Station): `rec` is the take made again (its start kept, the new recording from `fromSec`, and
   * its end when only a part was recorded over), rendered on the phone. It becomes a new version: same name, track,
   * place, volume and fades, a fresh approval (the sound changed), and it plays where the old one played. The old
   * take is removed (sent as its removal after the new one), and Undo brings it back. Works offline: the new file is
   * on the phone and uploads like any take.
   */
  recordOver(takeId: string, rec: NewRecording, what: string): { take: Take; undo: AudioUndo } | undefined {
    const old = this.take(takeId)
    if (!old || !this.canRecord) return undefined
    const at = this.now()
    const autoApprove = this.data.policy.selfApprove && this.data.policy.allowSelf !== false && this.canApprove
    const take: Take = {
      id: newId('take'),
      lineId: old.lineId,
      name: old.name,
      by: this.meId,
      at,
      file: rec.file,
      format: rec.format,
      durationSec: rec.durationSec,
      sizeBytes: rec.sizeBytes,
      trim: [0, rec.durationSec],
      peaks: rec.peaks,
      approvals: autoApprove ? [{ by: this.meId, at }] : [],
      track: old.track,
      textWhenRecorded: old.textWhenRecorded,
      history: [{ what, by: this.meId, at }, ...old.history],
      ...(old.gainDb ? { gainDb: old.gainDb } : {}),
      ...(old.fadeIn ? { fadeIn: true } : {}),
      ...(old.fadeOut ? { fadeOut: true } : {}),
      ...(old.offset ? { offset: old.offset } : {}),
      version: (old.version ?? 1) + 1,
      replaces: old.id,
    }
    const list = this.takes(old.lineId)
    const wasPlaying = this.data.plays[old.lineId] === old.id
    this.data.takes[old.lineId] = [take, ...list.filter((t) => t.id !== old.id)]
    if (wasPlaying || (take.track === 'main' && !this.data.plays[old.lineId])) this.data.plays[old.lineId] = take.id
    this.queue(take, { needsUpload: true, plays: this.data.plays[old.lineId] === take.id ? take.id : undefined })
    // The old take: forgotten if it never left the phone, else its removal goes once the server has the new version
    const waiting = this.outbox.find((e) => e.takeId === old.id)
    if (waiting?.needsUpload && this.sendingId !== old.id) {
      this.outbox = this.outbox.filter((e) => e !== waiting)
      // Recorded over twice before the first new version was sent: an earlier take's removal now waits for this one
      for (const e of this.outbox) if (e.after === old.id) e.after = take.id
    } else this.queue(old, { deleted: true, after: take.id })
    this.commit()
    return {
      take,
      undo: {
        label: 'Undo',
        run: () => {
          const now = this.takes(old.lineId).filter((t) => t.id !== take.id)
          this.data.takes[old.lineId] = [old, ...now]
          if (wasPlaying) this.data.plays[old.lineId] = old.id
          const w = this.outbox.find((e) => e.takeId === take.id)
          if (w?.needsUpload && this.sendingId !== take.id) this.outbox = this.outbox.filter((e) => e !== w)
          else this.queue(take, { deleted: true })
          this.queue(old, { needsUpload: !old.url, plays: wasPlaying ? old.id : undefined })
          this.commit()
        },
      },
    }
  }

  /** "Use this take": it plays for its line. */
  choose(takeId: string): AudioUndo | undefined {
    const take = this.take(takeId)
    if (!take || !this.canRecord) return undefined
    const before = this.data.plays[take.lineId]
    const wasFree = take.free
    // "Use this" on a free clip ties it back to its line
    delete take.free
    this.data.plays[take.lineId] = take.id
    this.queue(take, { plays: take.id })
    this.commit()
    return {
      label: 'Undo',
      run: () => {
        if (before) this.data.plays[take.lineId] = before
        else delete this.data.plays[take.lineId]
        if (wasFree) take.free = wasFree
        this.queue(take, { plays: before ?? '' })
        this.commit()
      },
    }
  }

  /** Approves (or takes back my approval of) a take. Changing a take's sound later clears approvals. */
  setApproved(takeId: string, approve: boolean): boolean {
    const take = this.take(takeId)
    if (!take) return false
    const mine = this.approvedByMe(take)
    if (approve === mine) return true
    // Taking my approval back is always allowed; giving one follows the project's rules
    if (approve && this.whyNotApprove(take)) return false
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
      next = this.data.takes[take.lineId]!.find((t) => t.track === 'main' && !t.free)?.id
      if (next) this.data.plays[take.lineId] = next
      else delete this.data.plays[take.lineId]
    }
    const waiting = this.outbox.find((e) => e.takeId === take.id)
    if (waiting?.needsUpload && this.sendingId !== take.id) this.outbox = this.outbox.filter((e) => e !== waiting)
    else this.queue(take, { deleted: true, plays: wasPlaying ? next ?? '' : undefined })
    this.commit()
    // kept through the Undo window, then deleted unless Undo brought the take (or a piece sharing it) back
    if (take.file) this.deleteLater(take.file)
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

  /** The file's film as the server has it (null: none, or one that can't play here); undefined: use the audio data's. */
  private readonly filmOf: ((chapterId: string) => FilmInfo | null | undefined) | undefined

  /** The chapter's film, when it has one. */
  film(chapterId: string): FilmInfo | undefined {
    const set = this.filmOf?.(chapterId)
    if (set !== undefined) return set ?? undefined
    return this.data.films?.[chapterId]
  }

  /** The other parts of a cut take on the same line (they play in their own places). */
  pieces(take: Take): Take[] {
    if (!take.pieceOf) return []
    return this.takes(take.lineId).filter((t) => t !== take && !t.free && t.pieceOf === take.pieceOf && t.track === take.track && t.file === take.file)
  }

  /** The free clips among these lines' takes (they count for no line; they sit at their own place on the clock). */
  freeTakes(lineIds: string[]): Take[] {
    return lineIds.flatMap((id) => this.takes(id).filter((t) => !!t.free))
  }

  /** The line's recording of the source, as a take-shaped thing the timeline and player can use. */
  original(lineId: string): Take | undefined {
    const s = this.data.sources?.[lineId]
    if (!s) return undefined
    let t = this.originals.get(lineId)
    if (!t || t.durationSec !== s.durationSec || t.file !== s.file) {
      t = { id: `src-${lineId}`, lineId, name: 'Original', by: 'source', at: 0, file: s.file, url: s.url, format: 'm4a', durationSec: s.durationSec, sizeBytes: 0, trim: [0, s.durationSec], peaks: s.peaks, approvals: [], track: 'source', history: [] }
      this.originals.set(lineId, t)
    }
    return t
  }

  private originals = new Map<string, Take>()

  /**
   * Unlink (the timeline): the take becomes a free clip that stays where it is (`at`, on the file's clock) but no
   * longer counts for its line. If it played for the line, the newest other linked take plays instead. Returns an undo.
   */
  unlink(takeId: string, at: number): AudioUndo | undefined {
    const take = this.take(takeId)
    if (!take || take.free || !this.canRecord) return undefined
    const wasPlaying = this.data.plays[take.lineId] === take.id
    const before = { offset: take.offset, pieceOf: take.pieceOf }
    take.free = { at: Math.round(at * 100) / 100 }
    take.history.unshift({ what: 'Unlinked: a free clip that counts for no line', by: this.meId, at: this.now() })
    let next: string | undefined
    if (wasPlaying) {
      // a cut take's other part takes over, else the newest other take
      const others = this.takes(take.lineId).filter((t) => t !== take && !t.free && t.track === 'main')
      next = (others.find((t) => !!take.pieceOf && t.pieceOf === take.pieceOf) ?? others[0])?.id
      if (next) this.data.plays[take.lineId] = next
      else delete this.data.plays[take.lineId]
    }
    this.queue(take, { plays: wasPlaying ? next ?? '' : undefined })
    this.commit()
    return {
      label: 'Undo',
      run: () => {
        delete take.free
        take.offset = before.offset
        take.pieceOf = before.pieceOf
        if (wasPlaying) this.data.plays[take.lineId] = take.id
        this.queue(take, { plays: wasPlaying ? take.id : undefined })
        this.commit()
      },
    }
  }

  /**
   * Link: a free clip is tied to the line under it, starting `offset` seconds into that line. It becomes the take
   * that plays there and starts unapproved, like any recording placed on a line (q218); the line's other takes stay.
   */
  link(takeId: string, lineId: string, offset: number): AudioUndo | undefined {
    const take = this.take(takeId)
    if (!take || !take.free || !this.canRecord) return undefined
    const from = take.lineId
    const old = { free: take.free, offset: take.offset, approvals: take.approvals.slice(), pieceOf: take.pieceOf }
    const playedBefore = this.data.plays[lineId]
    this.data.takes[from] = this.takes(from).filter((t) => t !== take)
    delete take.free
    take.pieceOf = undefined
    take.lineId = lineId
    take.offset = Math.round(offset * 100) / 100 || undefined
    take.approvals = []
    take.history.unshift({ what: 'Linked to a line', by: this.meId, at: this.now() })
    this.data.takes[lineId] = [take, ...this.takes(lineId)]
    if (take.track === 'main') this.data.plays[lineId] = take.id
    this.queue(take, { plays: take.track === 'main' ? take.id : undefined })
    this.commit()
    return {
      label: 'Undo',
      run: () => {
        this.data.takes[lineId] = this.takes(lineId).filter((t) => t !== take)
        if (playedBefore) this.data.plays[lineId] = playedBefore
        else if (this.data.plays[lineId] === take.id) delete this.data.plays[lineId]
        take.lineId = from
        take.free = old.free
        take.offset = old.offset
        take.approvals = old.approvals
        take.pieceOf = old.pieceOf
        this.data.takes[from] = [take, ...this.takes(from)]
        this.queue(take, { plays: playedBefore ?? '' })
        this.commit()
      },
    }
  }

  /** Moves a free clip on the file's clock. The sound is the same. Returns an undo. */
  setFreePlace(takeId: string, at: number): AudioUndo | undefined {
    const take = this.take(takeId)
    if (!take?.free || !this.canRecord) return undefined
    const undo = this.restorer(take)
    take.free = { at: Math.max(0, Math.round(at * 100) / 100) }
    take.history.unshift({ what: `Moved to ${take.free.at.toFixed(1)} s`, by: this.meId, at: this.now() })
    this.queue(take)
    this.commit()
    return undo
  }

  /**
   * Even out loudness (a track's sheet): each take gets the change that brings it to the target, on top of its own
   * volume. The words are the same, so approvals stay. Returns how many changed and an undo.
   */
  evenOut(takeIds: string[], lufs: number): { changed: number; undo: AudioUndo } | undefined {
    if (!this.canRecord) return undefined
    const before = new Map<string, number | undefined>()
    for (const id of takeIds) {
      const t = this.take(id)
      if (!t) continue
      before.set(id, t.evenedDb)
      const db = evenOutDb(t, lufs)
      t.evenedDb = db || undefined
      t.history.unshift({ what: `Evened out to ${lufs} LUFS (${db > 0 ? '+' : ''}${db} dB)`, by: this.meId, at: this.now() })
      this.queue(t)
    }
    this.commit()
    return { changed: before.size, undo: this.evenUndo(before) }
  }

  /** Takes evening out off again. */
  clearEvenOut(takeIds: string[]): AudioUndo | undefined {
    if (!this.canRecord) return undefined
    const before = new Map<string, number | undefined>()
    for (const id of takeIds) {
      const t = this.take(id)
      if (!t || t.evenedDb === undefined) continue
      before.set(id, t.evenedDb)
      delete t.evenedDb
      t.history.unshift({ what: 'Evening out cleared', by: this.meId, at: this.now() })
      this.queue(t)
    }
    this.commit()
    return this.evenUndo(before)
  }

  private evenUndo(before: Map<string, number | undefined>): AudioUndo {
    return {
      label: 'Undo',
      run: () => {
        for (const [id, db] of before) {
          const t = this.take(id)
          if (!t) continue
          if (db === undefined) delete t.evenedDb
          else t.evenedDb = db
          this.queue(t)
        }
        this.commit()
      },
    }
  }

  /** A timeline track's mix on this phone. */
  mix(track: string): TrackMix {
    return { ...defaultMix, ...this.settings.mix?.[track] }
  }

  setMix(track: string, patch: Partial<TrackMix>) {
    this.setSettings({ mix: { ...this.settings.mix, [track]: { ...this.mix(track), ...patch } } })
  }

  /** Puts back a take's trim, place and approvals (the undo for timeline edits). */
  private restorer(take: Take, label = 'Undo'): AudioUndo {
    const trim: [number, number] = [take.trim[0], take.trim[1]]
    const offset = take.offset
    const free = take.free
    const approvals = take.approvals.slice()
    return {
      label,
      run: () => {
        take.trim = trim
        take.offset = offset
        if (free) take.free = free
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
    // a free clip has no line: its place on the clock moves instead
    if (take.free) take.free = { at: Math.max(0, Math.round(offset * 100) / 100) }
    else take.offset = Math.round(offset * 100) / 100 || undefined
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
      free: take.free ? { at: Math.round((take.free.at + (cut - take.trim[0])) * 100) / 100 } : undefined,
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

  // ---- The Library (area 7)

  get library(): Library {
    return this.data.library ?? { recordings: [], voices: [] }
  }

  private lib(): Library {
    if (!this.data.library) this.data.library = { recordings: [], voices: [] }
    return this.data.library
  }

  libraryRecording(id: string): LibraryRecording | undefined {
    return this.library.recordings.find((r) => r.id === id)
  }

  /** Where a Library recording is used: the takes placed from it, on any line. */
  usesOf(libraryId: string): Take[] {
    return Object.values(this.data.takes).flatMap((list) => list.filter((t) => t.libraryId === libraryId))
  }

  /** The lines a voice speaks (AI takes made with it). */
  voiceLines(voiceId: string): Take[] {
    return Object.values(this.data.takes).flatMap((list) => list.filter((t) => t.by === 'ai' && t.track === `voice:${voiceId}`))
  }

  /** Keeps a recording in the Library (Record now, or a file from this phone). Returns it and an undo. */
  addToLibrary(rec: Omit<NewRecording, 'file'> & { file?: string; url?: string }, name: string): { recording: LibraryRecording; undo: AudioUndo } | undefined {
    if (!this.canRecord) return undefined
    const recording: LibraryRecording = { id: newId('lib'), name: name.trim() || 'Recording', by: this.meId, at: this.now(), file: rec.file, url: rec.url, format: rec.format, durationSec: rec.durationSec, sizeBytes: rec.sizeBytes, peaks: rec.peaks }
    this.lib().recordings.unshift(recording)
    this.persist()
    this.bump()
    return {
      recording,
      undo: {
        label: 'Undo',
        run: () => {
          this.lib().recordings = this.lib().recordings.filter((r) => r !== recording)
          this.persist()
          this.bump()
        },
      },
    }
  }

  renameLibrary(id: string, name: string) {
    const r = this.libraryRecording(id)
    if (!r || !name.trim() || !this.canRecord) return
    r.name = name.trim()
    this.persist()
    this.bump()
  }

  /** Deletes a recording from the Library; lines it was placed on keep their takes. Returns an undo. */
  deleteFromLibrary(id: string): AudioUndo | undefined {
    const lib = this.lib()
    const at = lib.recordings.findIndex((r) => r.id === id)
    if (at < 0 || !this.canRecord) return undefined
    const [gone] = lib.recordings.splice(at, 1)
    this.persist()
    this.bump()
    return {
      label: 'Undo',
      run: () => {
        lib.recordings.splice(Math.min(at, lib.recordings.length), 0, gone!)
        this.persist()
        this.bump()
      },
    }
  }

  /**
   * Places a Library recording on a line: a new take there, unapproved, approved on the line and never in the
   * Library. `plays`: it becomes the take that plays (always, when the line has no approved take playing; the
   * screen asks first when it has one). The line's other takes stay. Returns the take and an undo.
   */
  placeFromLibrary(libraryId: string, lineId: string, plays: boolean): { take: Take; undo: AudioUndo } | undefined {
    const r = this.libraryRecording(libraryId)
    if (!r || !this.canRecord) return undefined
    const playing = this.playing(lineId)
    const makePlay = plays || !playing || !this.isApproved(playing)
    const list = this.takes(lineId)
    const at = this.now()
    const take: Take = {
      id: newId('take'),
      lineId,
      name: r.name,
      by: r.by,
      at,
      file: r.file,
      url: r.url,
      format: r.format,
      durationSec: r.durationSec,
      sizeBytes: r.sizeBytes,
      trim: [0, r.durationSec],
      peaks: r.peaks.slice(),
      approvals: [],
      track: 'main',
      libraryId,
      history: [{ what: 'Placed from the Library', by: this.meId, at }],
    }
    const before = this.data.plays[lineId]
    this.data.takes[lineId] = [take, ...list]
    if (makePlay) this.data.plays[lineId] = take.id
    this.queue(take, { needsUpload: !r.url, plays: makePlay ? take.id : undefined })
    this.commit()
    return {
      take,
      undo: {
        label: 'Undo',
        run: () => {
          this.data.takes[lineId] = this.takes(lineId).filter((t) => t !== take)
          if (makePlay) {
            if (before) this.data.plays[lineId] = before
            else delete this.data.plays[lineId]
          }
          const waiting = this.outbox.find((e) => e.takeId === take.id)
          if (waiting && this.sendingId !== take.id) this.outbox = this.outbox.filter((e) => e !== waiting)
          else this.queue(take, { deleted: true, plays: before })
          this.commit()
        },
      },
    }
  }

  /** Deletes a voice; lines keep the recordings it made. Returns an undo. */
  deleteVoice(id: string): AudioUndo | undefined {
    const lib = this.lib()
    const at = lib.voices.findIndex((v) => v.id === id)
    if (at < 0 || !this.canRecord) return undefined
    const [gone] = lib.voices.splice(at, 1)
    this.persist()
    this.bump()
    return {
      label: 'Undo',
      run: () => {
        lib.voices.splice(Math.min(at, lib.voices.length), 0, gone!)
        this.persist()
        this.bump()
      },
    }
  }

  /** A sharper waveform read from the file after the take was kept (the sound is the same). */
  setPeaks(takeId: string, peaks: number[]) {
    const take = this.take(takeId)
    if (!take || peaks.length === 0) return
    take.peaks = peaks
    peaksCache().put(take, peaks)
    this.persist()
    this.bump()
  }

  /**
   * A recording the app didn't live to finish (killed, or the phone died mid-take; the native recorder keeps its file
   * playable). It comes back unapproved as "Recovered take" on the line it was recorded for, or into the Library when
   * that line isn't known here. Never approved by itself: a person listens first.
   */
  recover(o: { path: string; format: 'wav' | 'compressed'; startedAt: number; sizeBytes: number; lineId?: string }): Take | LibraryRecording | undefined {
    const durationSec = o.format === 'wav' ? Math.max(0, o.sizeBytes - 44) / 96_000 : o.sizeBytes / 8_000
    if (durationSec < 0.4) return undefined
    const rec = { file: o.path, format: (o.format === 'wav' ? 'wav' : 'm4a') as TakeFormat, durationSec, sizeBytes: o.sizeBytes, peaks: Array.from({ length: 48 }, () => 0.3) }
    const when = new Date(o.startedAt || this.now()).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    if (o.lineId) {
      const { take } = this.keep(o.lineId, rec, { name: 'Recovered take', unapproved: true })
      take.history.unshift({ what: `Recovered after the app closed mid-recording (${when})`, by: this.meId, at: this.now() })
      this.persist()
      return take
    }
    return this.addToLibrary(rec, `Recovered recording, ${when}`)?.recording
  }

  /** Try a refused take again (the reason may be gone: a role raised, a rule changed, space freed on the server). */
  sendAgain(takeId: string) {
    const take = this.take(takeId)
    if (!take?.refused) return
    this.queue(take)
    this.commit()
  }

  /** A take thrown away before it was kept (Retake): only its file goes. */
  discard(file: string) {
    this.deleteFile(file)
  }

  // ---- Files on the phone

  private readonly fileUndoWindowMs: number
  private deleting = new Map<string, ReturnType<typeof setTimeout>>()

  /** Every file this project's takes, Library, sources and waiting changes still use. */
  filesInUse(): Set<string> {
    const used = new Set<string>()
    collectFiles(this.data, used)
    collectFiles(this.outbox, used)
    return used
  }

  /** Deletes the file after the Undo window, if nothing uses it then. */
  private deleteLater(file: string) {
    const old = this.deleting.get(file)
    if (old !== undefined) clearTimeout(old)
    this.deleting.set(
      file,
      setTimeout(() => {
        this.deleting.delete(file)
        if (!this.filesInUse().has(file)) this.deleteFile(file)
      }, this.fileUndoWindowMs),
    )
  }

  private deleteUnusedNow() {
    if (this.deleting.size === 0) return
    const used = this.filesInUse()
    for (const [file, timer] of this.deleting) {
      clearTimeout(timer)
      if (!used.has(file)) this.deleteFile(file)
    }
    this.deleting.clear()
  }

  /**
   * When the project opens: the recorder's files in this project's folder that nothing uses (a take thrown away just
   * before the app was killed, a Retake whose delete didn't run) are deleted. Only the recorder's own files
   * (isRecorderFile), never one waiting out its Undo window. Returns how many went.
   */
  sweepFiles(files: string[]): number {
    const used = this.filesInUse()
    let n = 0
    for (const f of files) {
      if (!isRecorderFile(f) || used.has(f) || this.deleting.has(f)) continue
      this.deleteFile(f)
      n++
    }
    return n
  }

  setSettings(patch: Partial<AudioSettings>) {
    this.settings = { ...this.settings, ...patch }
    write(this.storage, AUDIO_SETTINGS_KEY, this.settings)
    this.bump()
  }

  /** The project's recording rules from the server (self-approval, approvals needed). */
  setPolicy(policy: Partial<AudioPolicy>) {
    this.data.policy = { ...this.data.policy, ...policy }
    write(this.storage, AUDIO_KEY, this.data)
    this.bump()
  }

  // ---- Others' takes

  /** Reads what the server has (others' takes and approvals) when the transport can; never throws. */
  async pull(): Promise<void> {
    if (!this.transport.pullTakes || !this.transport.isOnline || this.disposed) return
    try {
      const remote = await this.transport.pullTakes()
      if (!this.disposed) this.applyRemote(remote)
    } catch {
      // Tried again on the next round; what the phone has stays
    }
  }

  /**
   * Brings the server's takes in. A take with a change still waiting on this phone keeps the phone's version, and a
   * line with a waiting change keeps the phone's choice of what plays; everything else follows the server. A sent
   * take the server no longer has was removed there. A take's file on this phone is kept (it plays without the
   * network).
   */
  applyRemote(remote: RemoteTakes) {
    const waitingTakes = new Set(this.outbox.map((e) => e.takeId))
    const waitingLines = new Set(this.outbox.map((e) => e.lineId))
    const byLine = new Map<string, Take[]>()
    for (const t of remote.takes) byLine.set(t.lineId, [...(byLine.get(t.lineId) ?? []), t])
    let changed = false
    for (const lineId of remote.lineIds) {
      const local = this.data.takes[lineId] ?? []
      const server = byLine.get(lineId) ?? []
      if (local.length === 0 && server.length === 0) continue
      const localById = new Map(local.map((t) => [t.id, t]))
      const serverIds = new Set(server.map((t) => t.id))
      const next: Take[] = []
      for (const t of server) {
        const mine = localById.get(t.id)
        if (mine && waitingTakes.has(t.id)) next.push(mine)
        else if (mine) next.push({ ...mine, ...t, file: mine.file, peaks: t.peaks.length ? t.peaks : mine.peaks, history: mine.history.length ? mine.history : t.history, free: mine.free, cut: mine.cut, evenedDb: mine.evenedDb, libraryId: mine.libraryId, refused: undefined })
        else next.push(t)
      }
      // Waiting or never-sent takes, refused ones (a person's recording is never dropped silently) and free clips
      // (which the server doesn't know) stay
      for (const t of local) if (!serverIds.has(t.id) && (waitingTakes.has(t.id) || t.free || t.refused)) next.push(t)
      next.sort((a, b) => b.at - a.at)
      const before = JSON.stringify(local)
      if (JSON.stringify(next) !== before) changed = true
      if (next.length) this.data.takes[lineId] = next
      else delete this.data.takes[lineId]
      if (!waitingLines.has(lineId)) {
        const plays = remote.plays[lineId]
        if (plays !== this.data.plays[lineId]) {
          changed = true
          if (plays) this.data.plays[lineId] = plays
          else delete this.data.plays[lineId]
        }
      }
    }
    if (changed) {
      write(this.storage, AUDIO_KEY, this.data)
      this.bump()
    }
  }

  // ---- Transcribe

  /** Whether this server can transcribe (the sample pretends to). */
  get canTranscribe() {
    return !!this.transport.transcribe
  }

  /**
   * What a take says, from the server's speech recognition, written onto the take (never into the translation).
   * Resolves with why not when it can't run. An approved take keeps its words; a person's transcript is replaced
   * only when `replacingPerson` (the screen asks first).
   */
  async transcribe(takeId: string, lineText: string, o: { replacingPerson?: boolean; onWindow?: (done: number, total: number) => void } = {}): Promise<{ ok: true } | { ok: false; reason: string }> {
    const take = this.take(takeId)
    if (!take) return { ok: false, reason: 'This take isn’t here any more.' }
    if (!this.canRecord) return { ok: false, reason: 'Transcribing is for Contributors and up.' }
    const no = cantTranscribe(take, { replacingPerson: !!o.replacingPerson })
    if (no) return { ok: false, reason: no }
    if (!this.transport.transcribe) return { ok: false, reason: 'This server can’t transcribe from the phone.' }
    try {
      const transcript = await this.transport.transcribe(take, lineText, o.onWindow)
      this.setTranscript(takeId, transcript)
      return { ok: true }
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : 'Transcribing failed.' }
    }
  }

  /** A person's own wording of a take's transcript (marked as theirs, so a later Transcribe asks first). */
  async saveTranscript(takeId: string, words: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const take = this.take(takeId)
    if (!take) return { ok: false, reason: 'This take isn’t here any more.' }
    if (!this.canRecord) return { ok: false, reason: 'Editing a transcript is for Contributors and up.' }
    if (!this.transport.saveTranscript) return { ok: false, reason: 'This server can’t take transcripts from the phone.' }
    try {
      this.setTranscript(takeId, await this.transport.saveTranscript(take, words.trim()))
      return { ok: true }
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : 'The transcript didn’t save.' }
    }
  }

  private setTranscript(takeId: string, transcript: TakeTranscript) {
    for (const [lineId, list] of Object.entries(this.data.takes)) {
      if (!list.some((t) => t.id === takeId)) continue
      this.data.takes[lineId] = list.map((t) => (t.id === takeId ? { ...t, transcript } : t))
    }
    this.persist()
    this.bump()
  }

  // ---- Sending

  /**
   * The take a removal waited for was refused (Record over's new version): the removal isn't sent, and the old take
   * is back on its line, as the server still has it.
   */
  private dropWaitingOn(takeId: string) {
    for (const e of this.outbox.filter((x) => x.after === takeId)) {
      this.outbox = this.outbox.filter((x) => x !== e)
      const old = e.removed
      if (!old || this.take(old.id)) continue
      this.data.takes[old.lineId] = [...this.takes(old.lineId), old]
      if (!this.data.plays[old.lineId] || this.data.plays[old.lineId] === takeId) this.data.plays[old.lineId] = old.id
    }
  }

  /** A removal still waiting for the take it follows (that take hasn't reached the server yet). */
  private held(e: AudioOutboxEntry): boolean {
    return !!e.after && this.outbox.some((x) => x.takeId === e.after)
  }

  /** A take the server refused: kept on the phone, marked with why (the takes sheet shows it, with Send again). */
  private markRefused(takeId: string, reason: string) {
    this.dropWaitingOn(takeId)
    const take = this.take(takeId)
    if (!take) return
    take.refused = reason
    take.history.unshift({ what: `Not sent: ${reason}`, by: this.meId, at: this.now() })
  }

  private scheduleSync(delay: number) {
    if (this.disposed) return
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
    if (this.isSyncing || this.outbox.length === 0 || this.disposed) return
    if (!this.transport.isOnline) {
      this.bump()
      // Retry really asks: the server may be back although nothing has said so yet
      if (!this.transport.recheck || !(await this.transport.recheck()) || this.isSyncing || this.disposed) return
    }
    this.isSyncing = true
    this.bump()
    let refused: string | undefined
    try {
      while (this.outbox.length > 0) {
        // The oldest change not waiting on another take (a held removal never blocks the take it waits for)
        const entry = this.outbox.find((e) => !this.held(e))
        if (!entry) break
        if (entry.needsUpload && entry.take?.file) {
          this.sendingId = entry.takeId
          this.bump()
          // The verses of one chapter reading share one file: it is uploaded once and every piece points at it
          const file = entry.take.file
          // (on the real server a file's bytes live under one text file, so only takes in that file share them)
          const fileOf = (lineId: string) => (lineId.includes('|') ? lineId.slice(0, lineId.indexOf('|')) : '')
          const already = Object.values(this.data.takes).flat().find((t) => t.file === file && t.url && fileOf(t.lineId) === fileOf(entry.lineId))?.url
          let url: string
          try {
            url = already ?? (await this.transport.uploadTake(entry.take, file)).url
          } catch (e) {
            // Refused for good (too big, the file gone, a role): retrying can't help. The take stays, with why.
            if ((e as { kind?: string }).kind !== 'refused') throw e
            this.sendingId = undefined
            const reason = uploadRefusal(e as { status?: number; message?: string })
            this.markRefused(entry.takeId, reason)
            this.outbox = this.outbox.filter((x) => x.takeId !== entry.takeId)
            this.persist()
            refused = reason
            continue
          }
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
        const batch = this.outbox.filter((e) => !e.needsUpload && !this.held(e))
        if (batch.length === 0) break
        const result: AudioPushResult = await this.transport.pushTakes(batch)
        const done = new Set([...result.accepted, ...(result.refused ?? []).map((r) => r.takeId)])
        this.outbox = this.outbox.filter((e) => !(done.has(e.takeId) && batch.some((b) => b.takeId === e.takeId && b.queuedAt === e.queuedAt)))
        for (const r of result.refused ?? []) if (!this.outbox.some((e) => e.takeId === r.takeId)) this.markRefused(r.takeId, r.reason)
        // A removal that waited on a take that left the outbox without being refused (sent) goes on the next pass
        for (const e of this.outbox) if (e.after && !this.outbox.some((x) => x.takeId === e.after)) delete e.after
        this.persist()
        if (result.refused?.length) refused = result.refused[0]!.reason
        if (done.size === 0) break
      }
      this.failures = 0
      // A refused take leaves the outbox with a note (it never holds up the rest) and stays on the phone with why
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

/** Why an upload was refused, as the person reads it. */
export function uploadRefusal(e: { status?: number; message?: string }): string {
  if (e.status === 413) return 'the recording is too big for the server.'
  if (e.status === 0 || /missing/i.test(e.message ?? '')) return 'its sound file is missing on this phone.'
  if (e.status === 403) return 'your role here does not allow it.'
  return e.message ? `${e.message.replace(/\.$/, '')}.` : 'the server refused it.'
}
