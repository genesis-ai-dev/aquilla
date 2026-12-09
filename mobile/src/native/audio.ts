// The phone's audio (Modules/AudioNative), wrapped so screens never crash on a phone without it: no module means
// "can't record on this phone" and playback says it couldn't. One player for the whole app (`player`), which the
// screens follow through usePlayback(): what is playing (by key), where, and whether it is playing.

import { useSyncExternalStore } from 'react'
import { AudioNative, MicAccess, RecordFormat, type RecordingResult } from 'app-audionative'

let native: AudioNative | null | undefined

export function audio(): AudioNative | null {
  if (native === undefined) {
    try {
      native = new AudioNative()
    } catch {
      native = null
    }
  }
  return native
}

export { MicAccess, RecordFormat, type RecordingResult }

export function micAccess(): MicAccess {
  try {
    return audio()?.micAccess() ?? MicAccess.Unavailable
  } catch {
    return MicAccess.Unavailable
  }
}

export function recordingsDir(): string {
  try {
    return audio()?.recordingsDir() ?? ''
  } catch {
    return ''
  }
}

export function deleteFile(path: string) {
  try {
    audio()?.deleteFile(path)
  } catch {
    // a leftover file is harmless
  }
}

export function freeSpace(): number {
  try {
    return audio()?.freeSpace() ?? Number.POSITIVE_INFINITY
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/** Peaks for drawing a take; undefined when the file can't be read (the take's saved peaks stay). */
export async function filePeaks(path: string, count: number): Promise<number[] | undefined> {
  try {
    return (await audio()?.peaks(path, count)) ?? undefined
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
      const a = audio()
      if (!a) return
      try {
        const s = a.playbackState()
        this.set({ position: s.positionSec, isPlaying: s.isPlaying, isBuffering: s.isBuffering })
      } catch {
        // keep the last known position
      }
    }, 100)
  }

  private stopPolling() {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  /** Plays a request; `onEnd` runs when it reaches its end by itself (Listen's "play next"). */
  async play(req: PlayRequest, onEnd?: () => void): Promise<boolean> {
    const a = audio()
    this.onEnd = onEnd
    this.set({ key: req.key, label: req.label, from: req.from, to: req.to, position: req.from, isPlaying: true, isBuffering: true, failed: undefined })
    if (!a) {
      this.set({ isPlaying: false, isBuffering: false, failed: 'This phone can’t play audio in the app yet.' })
      return false
    }
    try {
      a.setOnPlaybackEnded((failed) => {
        this.stopPolling()
        if (failed) {
          this.set({ isPlaying: false, isBuffering: false, failed: 'That recording couldn’t be played.' })
          return
        }
        this.set({ isPlaying: false, isBuffering: false, position: this.state.to || this.state.position, endedNonce: this.state.endedNonce + 1 })
        const next = this.onEnd
        this.onEnd = undefined
        next?.()
      })
      await a.play(req.source, req.from, req.to, req.rate ?? 1)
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
    audio()?.pause()
    this.set({ isPlaying: false })
  }

  resume() {
    audio()?.resume()
    this.set({ isPlaying: true })
    this.poll()
  }

  seek(sec: number) {
    audio()?.seek(sec)
    this.set({ position: sec })
  }

  setRate(rate: number) {
    audio()?.setRate(rate)
  }

  stop() {
    this.onEnd = undefined
    this.stopPolling()
    try {
      audio()?.stop()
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

/** Sends a file from this phone as one streamed PUT (data/net.ts `setFileUploader`). Status 0 = no answer. */
export async function uploadFile(url: string, path: string, contentType: string, authorization: string): Promise<{ status: number; body: string }> {
  const a = audio()
  if (!a) return { status: 0, body: 'This phone can’t send recordings' }
  return a.uploadFile(url, path, contentType, authorization)
}
