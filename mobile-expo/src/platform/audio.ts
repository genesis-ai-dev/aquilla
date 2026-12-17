// The phone's audio (modules/aquilla-audio, the NitroUI app's AudioNative ported to an Expo module), wrapped so
// screens never crash on a phone without it: no module means "can't record on this phone" and playback says it
// couldn't. One player for the whole app (`player`), which screens follow through usePlayback(): what is playing (by
// key), where, and whether it is playing.

import { useSyncExternalStore } from 'react'
import { AquillaAudio, onPlaybackEnded, type MicAccess, type PickedAudio, type RecordFormat } from '../../modules/aquilla-audio'

export type { MicAccess, PickedAudio, RecordFormat }

export function audio() {
  return AquillaAudio
}

export function micAccess(): MicAccess {
  try {
    return AquillaAudio?.micAccess() ?? 'unavailable'
  } catch {
    return 'unavailable'
  }
}

export function recordingsDir(): string {
  try {
    return AquillaAudio?.recordingsDir() ?? ''
  } catch {
    return ''
  }
}

/**
 * Transcription's glue: WAVs cut from recordings (native renderWav, missing on an app built before it: transcribing
 * then says to update), read back as base64 (expo-file-system), in the cache folder.
 */
export function transcribeGlue(): { render?: (parts: { source: string; fromSec: number; toSec: number }[], rate: number, out: string) => Promise<number>; base64?: (path: string) => Promise<string>; tempDir?: () => string; remove?: (path: string) => void } {
  const m = AquillaAudio as (typeof AquillaAudio & { renderWav?: (parts: string, rate: number, out: string) => Promise<number> }) | null
  if (!m?.renderWav) return {}
  let fs: typeof import('expo-file-system') | undefined
  try {
    fs = require('expo-file-system')
  } catch {
    fs = undefined
  }
  if (!fs) return {}
  const files = fs
  return {
    render: (parts: { source: string; fromSec: number; toSec: number }[], rate: number, out: string) => m.renderWav!(JSON.stringify(parts), rate, out),
    base64: (path: string) => new files.File(`file://${path}`).base64(),
    tempDir: () => files.Paths.cache.uri.replace(/^file:\/\//, '').replace(/\/$/, ''),
    remove: deleteFile,
  }
}

export function deleteFile(path: string) {
  try {
    AquillaAudio?.deleteFile(path)
  } catch {
    // a leftover file is harmless
  }
}

/**
 * Each project's recordings go in their own folder (takes/<project>/), so a sweep or a removal of one project's
 * files can never touch another project's unsent take.
 */
export function projectRecordingsDir(projectId: string | undefined): string {
  const root = recordingsDir()
  if (!projectId) return root
  return `${root}/${projectId.replace(/[^A-Za-z0-9._-]/g, '_')}`
}

function listFiles(dir: string): string[] {
  try {
    return (AquillaAudio as unknown as { listFiles?: (d: string) => string[] } | null)?.listFiles?.(dir) ?? []
  } catch {
    return []
  }
}

/** The project opened: the recorder's files in its folder that nothing uses go (AudioStore.sweepFiles). */
export function sweepProjectRecordings(projectId: string, audio: { sweepFiles(files: string[]): number }): number {
  if (!recordingsDir()) return 0
  return audio.sweepFiles(listFiles(projectRecordingsDir(projectId)))
}

/**
 * Keep on this phone → off (after the copy was removed, which is refused while anything waits to send): the project's
 * recordings folder goes with it.
 */
export function removeProjectRecordings(projectId: string) {
  if (!recordingsDir()) return
  const dir = projectRecordingsDir(projectId)
  for (const f of listFiles(dir)) deleteFile(f)
  deleteFile(dir)
}

export function freeSpace(): number {
  try {
    return AquillaAudio?.freeSpace() ?? Number.POSITIVE_INFINITY
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

export function fileSize(path: string): number {
  try {
    return AquillaAudio?.fileSize(path) ?? 0
  } catch {
    return 0
  }
}

/** Peaks for drawing a take; undefined when the file can't be read (the take's saved peaks stay). */
export async function filePeaks(path: string, count: number): Promise<number[] | undefined> {
  try {
    return (await AquillaAudio?.peaks(path, count)) ?? undefined
  } catch {
    return undefined
  }
}

// ---- The one player

export type PlayRequest = {
  /** Who asked, so a screen can tell its own playback ("review|take-1", "listen|ps1.3"). */
  key: string
  source: string
  from: number
  /** 0 = to the end. */
  to: number
  rate?: number
  label?: string
  /** The Station's edits, applied as it plays (data/audio.ts playEdits). */
  edits?: { skip?: [number, number]; gainDb: number; fadeIn: number; fadeOut: number }
}

export type Playback = {
  key?: string
  label?: string
  isPlaying: boolean
  isBuffering: boolean
  /** Seconds into the file. */
  position: number
  from: number
  to: number
  failed?: string
  /** Bumped when a request finishes on its own (reached `to`). */
  endedNonce: number
}

class Player {
  private state: Playback = { isPlaying: false, isBuffering: false, position: 0, from: 0, to: 0, endedNonce: 0 }
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | undefined
  private onEnd: (() => void) | undefined
  private req: PlayRequest | undefined
  private refresher: ((source: string) => Promise<string | undefined>) | undefined
  private endedSub: (() => void) | undefined
  private retried = false

  /** How a server stream gets a new token when the old one runs out mid-play (the app's audio store). */
  setRefresher(f: (source: string) => Promise<string | undefined>) {
    this.refresher = f
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }

  get = () => this.state

  private set(patch: Partial<Playback>) {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l()
  }

  private poll() {
    if (this.timer !== undefined) return
    this.timer = setInterval(() => {
      const a = AquillaAudio
      if (!a) return
      try {
        const s = a.playbackState()
        const st = this.state
        if (Math.abs(s.positionSec - st.position) > 0.01 || s.isPlaying !== st.isPlaying || s.isBuffering !== st.isBuffering) {
          this.set({ position: s.positionSec, isPlaying: s.isPlaying, isBuffering: s.isBuffering })
        }
      } catch {
        // keep the last known position
      }
    }, 100)
  }

  private stopPolling() {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  private ended(failed: boolean) {
    this.stopPolling()
    if (failed) {
      // A server stream can stop because its 15-minute token ran out: once, ask for a new one and carry on
      const was = this.req
      if (!this.retried && was && this.refresher && /^https?:/.test(was.source)) {
        const at = this.state.position
        void this.refresher(was.source).then((fresh) => {
          if (fresh && this.req === was) void this.play({ ...was, source: fresh, from: Math.max(was.from, at) }, this.onEnd, true)
          else this.set({ isPlaying: false, isBuffering: false, failed: 'That recording couldn’t be played.' })
        })
        return
      }
      this.set({ isPlaying: false, isBuffering: false, failed: 'That recording couldn’t be played.' })
      return
    }
    this.set({ isPlaying: false, isBuffering: false, position: this.state.to || this.state.position, endedNonce: this.state.endedNonce + 1 })
    const next = this.onEnd
    this.onEnd = undefined
    next?.()
  }

  /** Plays a request; `onEnd` runs when it reaches its end by itself (Listen's "play next"). */
  async play(req: PlayRequest, onEnd?: () => void, retried = false): Promise<boolean> {
    const a = AquillaAudio
    this.onEnd = onEnd
    this.req = req
    this.retried = retried
    this.set({ key: req.key, label: req.label, from: req.from, to: req.to, position: req.from, isPlaying: true, isBuffering: true, failed: undefined })
    if (!a) {
      this.set({ isPlaying: false, isBuffering: false, failed: 'This phone can’t play audio in the app yet.' })
      return false
    }
    try {
      this.endedSub ??= onPlaybackEnded((failed) => this.ended(failed))
      await a.play(req.source, req.from, req.to, req.rate ?? 1)
      if (this.req !== req) return false
      const e = req.edits
      if (e && (e.skip || e.gainDb !== 0 || e.fadeIn > 0 || e.fadeOut > 0)) a.setEdits(e.skip?.[0] ?? 0, e.skip?.[1] ?? 0, e.gainDb, e.fadeIn, e.fadeOut)
      this.set({ isBuffering: false })
      this.poll()
      return true
    } catch {
      this.stopPolling()
      this.set({ isPlaying: false, isBuffering: false, failed: req.source.startsWith('sample://') ? 'This sample take has no sound file on this phone.' : 'That recording isn’t on this phone, and it couldn’t be streamed.' })
      return false
    }
  }

  pause() {
    AquillaAudio?.pause()
    this.set({ isPlaying: false })
  }

  resume() {
    AquillaAudio?.resume()
    this.set({ isPlaying: true })
    this.poll()
  }

  seek(sec: number) {
    AquillaAudio?.seek(sec)
    this.set({ position: sec })
  }

  setRate(rate: number) {
    AquillaAudio?.setRate(rate)
  }

  stop() {
    this.onEnd = undefined
    this.req = undefined
    this.stopPolling()
    try {
      AquillaAudio?.stop()
    } catch {
      // nothing playing
    }
    this.set({ key: undefined, isPlaying: false, isBuffering: false })
  }
}

export const player = new Player()

export function usePlayback(): Playback {
  return useSyncExternalStore(player.subscribe, player.get)
}

/** Sends a file from this phone as one streamed PUT (data/net.ts `setFileUploader`). Status 0 = no answer, -1 = the file is missing. */
export async function uploadFile(url: string, path: string, contentType: string, authorization: string): Promise<{ status: number; body: string }> {
  const a = AquillaAudio
  if (!a) return { status: 0, body: 'This phone can’t send recordings' }
  try {
    return await a.uploadFile(url, path, contentType, authorization)
  } catch (e) {
    return { status: 0, body: e instanceof Error ? e.message : 'This phone can’t send recordings' }
  }
}

/** Sends bytes [offset, offset + length) of a file as one request's body (one part of a multipart upload). Never throws. */
export async function uploadFilePart(url: string, method: string, path: string, offset: number, length: number, contentType: string, authorization: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  const a = AquillaAudio
  if (!a) return { status: 0, body: 'This phone can’t send recordings' }
  try {
    return await a.uploadFilePart(url, method, path, offset, length, contentType, authorization, JSON.stringify(headers))
  } catch (e) {
    return { status: 0, body: e instanceof Error ? e.message : 'This phone can’t send recordings' }
  }
}

/** A recording the app didn't live to finish (killed, or the phone died mid-take). */
export type OrphanRecording = { path: string; format: 'wav' | 'compressed'; startedAt: number; sizeBytes: number }

/** The next recording left behind by a killed app, or undefined. Call again after clearOrphanRecording() until undefined. */
export function orphanRecording(): OrphanRecording | undefined {
  try {
    const json = AquillaAudio?.orphanRecording() ?? ''
    if (!json) return undefined
    const o = JSON.parse(json) as Partial<OrphanRecording>
    if (typeof o.path !== 'string' || !o.path) return undefined
    return { path: o.path, format: o.format === 'wav' ? 'wav' : 'compressed', startedAt: Number(o.startedAt) || 0, sizeBytes: Number(o.sizeBytes) || 0 }
  } catch {
    return undefined
  }
}

export function clearOrphanRecording() {
  try {
    AquillaAudio?.clearOrphanRecording()
  } catch {
    // nothing to forget
  }
}
