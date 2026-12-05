// AQU-2471 (Sam, Nov 9): short clips played from memory, on the app's one mixer.
//
// Every clip the timeline sounds used to need a browser audio player of its
// own, and browsers start pausing or refusing players somewhere in the dozens
// (phones and iPads far sooner). A fresh player is also slow to make a sound —
// about a fifth of a second in Safari — so a clip fired on time was heard late.
//
// A SHORT clip — a take, an effect, a footstep — is decoded into memory here
// instead, and played straight into the mixer from a buffer, with no player:
//
//     buffer ─▶ take gain (its volume, its fades) ─▶ [its volume line] ─▶ track gain ─▶ main volume ─▶ peak guard ─▶ out
//
// the same graph a routed player feeds (mixer.ts), so it sounds the same.
// AQU-2668: a take whose volume is a LINE gets the second gain node a routed
// player gets, carrying the line (mixer.ts `scheduleClipLevel`); where it
// can't be made, the take plays flat at its line's average, never silent. A
// buffer costs nothing to start, so hundreds can sound at once, and each starts
// on the context clock, on the very sample it is due.
//
// LONG CLIPS STAY ON PLAYERS: played from memory, a three-minute music bed
// costs 30–70 MB. So does anything whose bytes cannot be fetched (a stream),
// and any clip that is not decoded by the time it is due, or that the browser
// will not decode (Safari refuses some formats): the queue plays those on a
// player exactly as before, so nothing ever goes silent.
//
// The arithmetic and the guards this shares with the chip's play button
// (clip-preview.ts) come from clip-preview-window.ts. Like clip-preview, IT MUST
// NOT IMPORT `play-queue`: that module is enormous and mocked across half the
// suite.

import { isHandheldDevice } from "@/lib/platform"
import { SCHEDULE_AHEAD_SEC } from "./clip-preview-window"
import { micIsHeld } from "./mic-hold"
import { mixerInput, partsLine, scheduleClipLevel, type ClipLevels } from "./mixer"
import { getOutputContext, peekOutputContext } from "./output-context"

/**
 * AQU-2471 (Sam, Nov 9): the longest RECORDING that is played from memory.
 * Takes, effects and footsteps are well under it; a music bed, the source
 * recording and the film are over it, and stay on players.
 *
 * (Review, Nov 9): it is the whole file's length, not the part that is played
 * — decoding gives the whole file, so a one-second piece cut from a 110 s
 * recording would cost 110 s of memory (20–40 MB) for its second. Such a piece
 * stays on a player, as every piece did before.
 */
export const MEMORY_CLIP_MAX_SEC = 60

/**
 * AQU-2471 (review, Nov 9): a recording nobody measured can only be judged by
 * its file, and a compressed file says little: at a voice bitrate the chip
 * preview's 12 MB is most of an hour, which decoded to hundreds of MB before
 * it could be refused. Half a megabyte is a take of a few seconds to half a
 * minute at the bitrates browsers record at, and at the very lowest it is
 * under three minutes — tens of MB at worst, once. A bigger unmeasured file
 * plays on a player, as it did before.
 */
export const MEMORY_UNMEASURED_MAX_BYTES = 512 * 1024

/** May a recording of this measured length — or, unmeasured, of this file
 *  size — be decoded into memory at all? */
function mayDecode(durationSec: number | null, byteLength?: number): boolean {
  if (measured(durationSec)) return durationSec <= MEMORY_CLIP_MAX_SEC
  return byteLength == null || byteLength <= MEMORY_UNMEASURED_MAX_BYTES
}

function measured(durationSec: number | null): durationSec is number {
  return durationSec != null && Number.isFinite(durationSec) && durationSec > 0
}

/**
 * How much decoded audio is kept, least recently used evicted first: about
 * 256 MB on a computer, 64 MB on a phone or an iPad (Sam, Nov 9). A decoded
 * buffer is far bigger than its file — 48 kHz stereo is 384 KB a second — so
 * this is counted in bytes, never in clips.
 */
export const MEMORY_BUDGET_COMPUTER_BYTES = 256 * 1024 * 1024
export const MEMORY_BUDGET_HANDHELD_BYTES = 64 * 1024 * 1024

/** A fetch that failed (offline, a missing clip) is tried again after this,
 *  not on every beat of the transport. A clip the browser will not decode is
 *  never tried again. */
const RETRY_AFTER_MS = 30_000

/** What one decoded clip costs: `length × channels × 4` (Float32). */
export function bufferBytes(buffer: Pick<AudioBuffer, "length" | "numberOfChannels">): number {
  return buffer.length * buffer.numberOfChannels * 4
}

let budgetMemo: number | null = null

/** The budget for this device, read once. */
export function memoryBudgetBytes(): number {
  budgetMemo ??= isHandheldDevice() ? MEMORY_BUDGET_HANDHELD_BYTES : MEMORY_BUDGET_COMPUTER_BYTES
  return budgetMemo
}

// ── The decoded-clip cache ──────────────────────────────────────────────────

interface Decoded {
  buffer: AudioBuffer
  bytes: number
}
/** Map iterates in insertion order, so the first key is the least recently used. */
const decoded = new Map<string, Decoded>()
let decodedBytes = 0
const decoding = new Map<string, Promise<AudioBuffer | null>>()
/** key → when it may be tried again (Infinity: never — the browser refused it). */
const refused = new Map<string, number>()

function remember(key: string, buffer: AudioBuffer): void {
  forget(key)
  const bytes = bufferBytes(buffer)
  decoded.set(key, { buffer, bytes })
  decodedBytes += bytes
  // A buffer that is playing keeps its own reference, so evicting it here
  // never cuts a clip off: the cache just stops holding it.
  while (decodedBytes > memoryBudgetBytes() && decoded.size > 1) {
    const oldest = decoded.keys().next().value as string | undefined
    if (oldest == null || oldest === key) break
    forget(oldest)
  }
}

function forget(key: string): void {
  const had = decoded.get(key)
  if (!had) return
  decoded.delete(key)
  decodedBytes -= had.bytes
}

/** The clip's decoded audio, if it is in memory — touched, as the most recently used. */
export function decodedClip(key: string): AudioBuffer | null {
  const had = decoded.get(key)
  if (!had) return null
  decoded.delete(key)
  decoded.set(key, had)
  return had.buffer
}

/** The context, or null. The chip preview's rule (clip-preview.ts): use the one
 *  that exists; never be the first to open the device while a take is possible. */
function memoryContext(): AudioContext | null {
  const existing = peekOutputContext()
  if (existing) return existing
  if (micIsHeld()) return null
  return getOutputContext()
}

/** How often a context that is not running is asked to wake. */
const WAKE_EVERY_MS = 1_000
let wokeAtMs = -Infinity

/**
 * AQU-2471 (review, Nov 9): can a clip be played from memory RIGHT NOW? Only on
 * a context that is running. Safari keeps a context that was first opened
 * outside a tap suspended (and decoding ahead, from a timer, can be what opens
 * it), and iOS reports one cut off by a phone call or a tab switch as
 * "interrupted": a clip scheduled on either is silent, or starts late when the
 * clock wakes and stays late for its whole length. So a context that is not
 * running counts as "not ready", like a clip not decoded yet: the queue plays
 * the clip on a player, which keeps its place, and the context is asked to
 * wake so later clips can use it.
 */
export function memoryPlaybackReady(): boolean {
  const ctx = peekOutputContext()
  if (!ctx) return false
  if (ctx.state === "running") return true
  const now = Date.now()
  if (now - wokeAtMs >= WAKE_EVERY_MS && typeof ctx.resume === "function") {
    wokeAtMs = now
    void ctx.resume().catch(() => { /* needs a tap: a player plays it meanwhile */ })
  }
  return false
}

/**
 * Decode a clip into memory ahead of its turn. Idempotent and cheap to call on
 * every beat: a clip in memory, being decoded, or refused returns at once.
 *
 * `durationSec` is its measured length, when known, so a clip too long to hold
 * is refused before a byte moves; an unmeasured one is judged by its file
 * before it is decoded, and by its decoded length before it is kept
 * (review, Nov 9: nothing is decoded, or held, that will not be played from
 * here). Resolves with the
 * buffer, or null when it will be played on a player instead. `onDecoded` is
 * told only when THIS call's decode lands — not by a clip already in memory.
 */
export function decodeClipAhead(
  key: string,
  load: () => Promise<Uint8Array | null>,
  opts: { durationSec: number | null; onDecoded?: () => void },
): Promise<AudioBuffer | null> {
  const have = decoded.get(key)
  if (have) return Promise.resolve(have.buffer)
  const running = decoding.get(key)
  if (running) return running
  const until = refused.get(key)
  if (until != null && Date.now() < until) return Promise.resolve(null)
  const ctx = memoryContext()
  if (!ctx || typeof ctx.decodeAudioData !== "function") return Promise.resolve(null)
  if (!mayDecode(opts.durationSec)) {
    refused.set(key, Infinity)
    return Promise.resolve(null)
  }
  const task = (async (): Promise<AudioBuffer | null> => {
    let bytes: Uint8Array | null
    try {
      bytes = await load()
    } catch {
      refused.set(key, Date.now() + RETRY_AFTER_MS)
      return null
    }
    if (!bytes || !mayDecode(opts.durationSec, bytes.byteLength)) {
      refused.set(key, Infinity)
      return null
    }
    try {
      // `decodeAudioData` DETACHES its input, and these bytes are shared with
      // the waveform, the transcriber and the byte cache: hand it a copy.
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      const buffer = await ctx.decodeAudioData(copy.buffer as ArrayBuffer)
      // One clip that would take half the budget would push everything else
      // out on every turn: it plays on a player instead. So does an unmeasured
      // one that turns out longer than the rule allows.
      const tooLong = !measured(opts.durationSec) && buffer.duration > MEMORY_CLIP_MAX_SEC
      if (tooLong || bufferBytes(buffer) > memoryBudgetBytes() / 2) {
        refused.set(key, Infinity)
        return null
      }
      remember(key, buffer)
      opts.onDecoded?.()
      return buffer
    } catch {
      // The browser will not decode this format (Safari refuses some): a player can.
      refused.set(key, Infinity)
      return null
    } finally {
      decoding.delete(key)
    }
  })()
  decoding.set(key, task)
  return task
}

// ── One clip sounding from memory ───────────────────────────────────────────

/**
 * A clip played from memory: what a pool entry's player was, without the
 * player. The queue drives it the way it drives an element — play, pause,
 * where it is — and hears `onended` when it reaches its trim end or its last
 * sample. It always plays at normal speed: a buffer cannot change speed and
 * keep its pitch, as a player does, so at any other speed the queue uses a
 * player instead.
 */
export interface MemoryVoice {
  /** Start, or resume, from where it is, at context time `when` (as soon as
   *  possible when absent or already past). */
  play(when?: number): void
  /** Stop sounding and hold the place; `play` resumes from it. */
  pause(): void
  /** Let it go for good. Never fires `onended`. */
  stop(): void
  /** Where it is on its own clip's clock, in seconds. */
  positionSec(): number
  readonly paused: boolean
  /** Scheduled for a moment still to come, and not sounding yet. */
  pending(): boolean
  readonly muted: boolean
  setMuted(muted: boolean): void
  onended: (() => void) | null
}

/**
 * A clip ready to play from memory, positioned at `atSec` on its own clock and
 * paused. Null when there is no context to play it on (the caller uses a
 * player). It goes into the mixer on `trackKey`'s gain, with the take's level.
 */
export function createMemoryVoice(opts: {
  buffer: AudioBuffer
  trackKey: string
  level: ClipLevels | null
  atSec: number
  /** Its trim end on its clip's clock; null = its last sample. */
  stopAtSec: number | null
  muted: boolean
}): MemoryVoice | null {
  const ctx = peekOutputContext()
  if (!ctx || typeof ctx.createBufferSource !== "function") return null
  const out = mixerInput(opts.trackKey)
  if (!out) return null
  const { buffer, level } = opts
  const end = Math.min(opts.stopAtSec ?? buffer.duration, buffer.duration)
  const gain = ctx.createGain()
  // AQU-2668: a level with a volume line gets its line node after the fades.
  let lineGain: GainNode | null = null
  if (level && partsLine(level)) {
    try {
      lineGain = ctx.createGain()
      gain.connect(lineGain)
      lineGain.connect(out)
    } catch {
      try { lineGain?.disconnect() } catch { /* never wired */ }
      try { gain.disconnect() } catch { /* never wired */ }
      lineGain = null
    }
  }
  if (!lineGain) gain.connect(out)

  let pos = Math.max(0, Math.min(opts.atSec, end))
  let muted = opts.muted
  let source: AudioBufferSourceNode | null = null
  let startedAt = 0
  let startPos = pos
  let done = false

  const position = (): number =>
    source ? Math.min(end, startPos + Math.max(0, ctx.currentTime - startedAt)) : pos

  const reschedule = (): void => {
    const now = source ? Math.max(ctx.currentTime, startedAt) : ctx.currentTime
    scheduleClipLevel(gain.gain, { now, pos: position(), rate: 1, paused: source == null, muted }, level, lineGain?.gain ?? null)
  }

  const release = (src: AudioBufferSourceNode): void => {
    src.onended = null
    try { src.stop() } catch { /* never started, or already over */ }
    try { src.disconnect() } catch { /* already gone */ }
  }

  const voice: MemoryVoice = {
    play(when) {
      if (done || source) return
      // Not running: "suspended", or iOS's "interrupted" (review, Nov 9).
      if (ctx.state !== "running") void ctx.resume().catch(() => { /* user-driven */ })
      const left = end - pos
      if (left <= 0.001) {
        // Nothing left to sound: over, as a player at its end would be.
        queueMicrotask(() => {
          if (done || source) return
          done = true
          try { gain.disconnect() } catch { /* already gone */ }
          try { lineGain?.disconnect() } catch { /* already gone */ }
          voice.onended?.()
        })
        return
      }
      const t = Math.max(when ?? 0, ctx.currentTime + SCHEDULE_AHEAD_SEC)
      const src = ctx.createBufferSource()
      src.buffer = buffer
      src.connect(gain)
      src.onended = () => {
        if (source !== src) return
        source = null
        pos = end
        done = true
        try { src.disconnect() } catch { /* already gone */ }
        try { gain.disconnect() } catch { /* already gone */ }
        try { lineGain?.disconnect() } catch { /* already gone */ }
        voice.onended?.()
      }
      source = src
      startedAt = t
      startPos = pos
      reschedule()
      // The duration is buffer time, so it stops ON its trim end.
      src.start(t, pos, left)
    },
    pause() {
      if (done || !source) return
      pos = position()
      release(source)
      source = null
      reschedule()
    },
    stop() {
      if (done) return
      done = true
      if (source) {
        pos = position()
        release(source)
        source = null
      }
      try { gain.disconnect() } catch { /* already gone */ }
      try { lineGain?.disconnect() } catch { /* already gone */ }
    },
    positionSec: position,
    get paused() {
      return source == null
    },
    pending: () => source != null && ctx.currentTime < startedAt,
    get muted() {
      return muted
    },
    setMuted(next) {
      if (muted === next) return
      muted = next
      if (!done) reschedule()
    },
    onended: null,
  }
  reschedule()
  return voice
}

/** @internal — test isolation. */
export function __resetMemoryClipsForTests(): void {
  decoded.clear()
  decodedBytes = 0
  decoding.clear()
  refused.clear()
  budgetMemo = null
  wokeAtMs = -Infinity
}

/** @internal — what the cache holds, oldest first. */
export function __decodedClipKeysForTests(): string[] {
  return [...decoded.keys()]
}
