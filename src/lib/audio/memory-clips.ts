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
// AQU-2501 (Sam, Nov 10), stage 1 of the playback rebuild: EVERY take plays
// from here at 1× — short or long, cut or whole, on the device or not — so it
// starts on the very sample the timeline draws it at, with its volume and its
// fades (_scratch-keep/review-1109/playback-simpler-model-study.md):
//
//   - A take is STRETCHES of its recording placed on its own clock
//     (`SoundSpan`): a take never cut is its whole recording, and a CUT take is
//     one stretch per piece, placed where its joined copy places it — a gap
//     between pieces is silence, and pieces dragged over each other mix, both
//     at full volume (AQU-2432). Each stretch sounds from a buffer of its own,
//     on the context clock: there is no joined copy to make.
//   - A recording of a minute or less is decoded whole, as before. A longer
//     WAV or MP3 is decoded a WINDOW at a time, just ahead of where it plays
//     (memory-windows.ts), so a take of any length holds only what is due. A
//     longer file in any other format is decoded whole and kept as 16-bit, up
//     to half the budget; past that it stays on a player.
//
// What stays on players: anything whose bytes cannot be fetched (not one of
// the app's clips), what the browser will not decode (Safari refuses some
// formats), a long file in another format past the budget, every clip at a
// speed other than 1× (a buffer cannot change speed and keep its pitch), and —
// until the playback rebuild's stage 2 holds for it — a take not in memory by
// the time it is due, so nothing ever goes silent.
//
// The arithmetic and the guards this shares with the chip's play button
// (clip-preview.ts) come from clip-preview-window.ts. Like clip-preview, IT MUST
// NOT IMPORT `play-queue`: that module is enormous and mocked across half the
// suite.

import { isHandheldDevice } from "@/lib/platform"
import { SCHEDULE_AHEAD_SEC } from "./clip-preview-window"
import { micIsHeld } from "./mic-hold"
import { EDGE_FADE_SEC, mixerInput, partsLine, scheduleClipLevel, type ClipLevels } from "./mixer"
import { getOutputContext, peekOutputContext } from "./output-context"
import { mp3Windows, pcm16Bytes, pcm16Window, toPcm16, WAV_HEAD_BYTES, wavWindows, type Pcm16, type WindowCutter } from "./memory-windows"

/**
 * AQU-2471 (Sam, Nov 9): the longest RECORDING that is decoded WHOLE. Takes,
 * effects and footsteps are well under it.
 *
 * (Review, Nov 9): it is the whole file's length, not the part that is played
 * — decoding gives the whole file, so a one-second piece cut from a 110 s
 * recording would cost 110 s of memory (20–40 MB) for its second.
 *
 * AQU-2501 (stage 1): a longer recording no longer goes to a player for it. A
 * WAV or an MP3 is decoded a window at a time instead; any other format is
 * decoded whole and kept as 16-bit (`holdingFor`).
 */
export const MEMORY_CLIP_MAX_SEC = 60

/**
 * How far ahead of the clock clips are decoded into memory, and — AQU-2501
 * (stage 1) — the length of one WINDOW of a long recording. So the window a
 * take is playing and the one after it are what is held of it, and each window
 * is asked for (from the device, or over the network) as the one before it
 * starts to play: on any connection as fast as the audio itself it is there
 * before it is due. (Moved here from play-queue.ts, which reads it.)
 */
export const DECODE_AHEAD_SEC = 8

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

// AQU-2501 (stage 2 review, finding 1): a read that was aborted (Stop, a jump,
// a file switch, a load that ran out of patience) or that failed (offline, a
// network blip, a clip not in the store) leaves NOTHING behind here: the next
// need reads it again. What it says about the clip is the queue's to judge —
// a hold waits for it by its patience; one known missing is moved past. Only
// what the FILE is decides for good: a format the browser will not decode, a
// recording too long to hold, a window past the end of its file.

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

/**
 * What memory holds, by key: a clip decoded whole (`buffer`), or — AQU-2501
 * (stage 1) — one window of a long recording (`buffer`, its first sample at
 * `fromSec` of the recording), a long recording decoded whole as 16-bit
 * (`pcm`), or what a long recording is cut into windows with (an MP3's bytes:
 * `bytes` only, and `onForget` lets go of how it was cut).
 */
interface Decoded {
  buffer?: AudioBuffer
  fromSec?: number
  pcm?: Pcm16
  bytes: number
  onForget?: () => void
}
/** Map iterates in insertion order, so the first key is the least recently used. */
const decoded = new Map<string, Decoded>()
let decodedBytes = 0
const decoding = new Map<string, Promise<AudioBuffer | null>>()
/** Keys memory will never hold, for what the file is: a format the browser
 *  will not decode, too long to hold, a window past its file's end. */
const refused = new Set<string>()

function remember(key: string, buffer: AudioBuffer): void {
  keep(key, { buffer, bytes: bufferBytes(buffer) })
}

function keep(key: string, entry: Decoded): void {
  forget(key)
  decoded.set(key, entry)
  decodedBytes += entry.bytes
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
  had.onForget?.()
}

/** The entry for `key`, touched, as the most recently used. */
function touch(key: string): Decoded | null {
  const had = decoded.get(key)
  if (!had) return null
  decoded.delete(key)
  decoded.set(key, had)
  return had
}

/** AQU-2501 (stage 2 review, finding 10): what is left of the budget — for
 *  bytes held in memory for later (a take fetched ahead), which count against
 *  it but never push out what is decoded. */
export function memoryBytesFree(): number {
  return Math.max(0, memoryBudgetBytes() - decodedBytes)
}

/** The clip's decoded audio, if it is in memory — touched, as the most recently used. */
export function decodedClip(key: string): AudioBuffer | null {
  return touch(key)?.buffer ?? null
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
  const have = decoded.get(key)?.buffer
  if (have) return Promise.resolve(have)
  const running = decoding.get(key)
  if (running) return running
  if (refused.has(key)) return Promise.resolve(null)
  const ctx = memoryContext()
  if (!ctx || typeof ctx.decodeAudioData !== "function") return Promise.resolve(null)
  if (!mayDecode(opts.durationSec)) {
    refused.add(key)
    return Promise.resolve(null)
  }
  // AQU-2471 (browser pass, Nov 9): the mixer is made now, seconds ahead of the
  // clip, not with its first sample: its peak guard needs a moment of running
  // before it guards (mixer.ts, `settleGuard`), and has it long before then.
  mixerInput()
  const task: Promise<AudioBuffer | null> = (async (): Promise<AudioBuffer | null> => {
    let bytes: Uint8Array | null
    try {
      bytes = await load()
    } catch {
      return null // aborted or failed: nothing left behind (above)
    }
    if (!bytes || !mayDecode(opts.durationSec, bytes.byteLength)) {
      refused.add(key)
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
        refused.add(key)
        return null
      }
      remember(key, buffer)
      opts.onDecoded?.()
      return buffer
    } catch {
      // The browser will not decode this format (Safari refuses some): a player can.
      refused.add(key)
      return null
    }
    // (Stage 2 review, finding 1): however it ends — its load aborted or
    // failed included — the task is let go, so the next ask starts afresh. It
    // used to stay here, settled to nothing, when its load failed: every later
    // ask got that nothing back for the rest of the page's life.
  })().finally(() => { if (decoding.get(key) === task) decoding.delete(key) })
  decoding.set(key, task)
  return task
}

// ── AQU-2501 (stage 1): what a take plays, and where it comes from ─────────

/**
 * A stretch of a recording a take plays — [fromSec, toSec) on the recording's
 * clock — placed at `atSec` on the take's own clock. A take never cut is its
 * whole recording, at 0 on a clock that is the recording's (`WHOLE_RECORDING`);
 * a cut take is one stretch per piece, placed where its joined copy places it.
 */
export interface SoundSpan {
  fromSec: number
  toSec: number
  atSec: number
}

export const WHOLE_RECORDING: readonly SoundSpan[] = [{ fromSec: 0, toSec: Infinity, atSec: 0 }]

/** Where a recording's bytes come from. The queue says; this module never fetches. */
export interface ClipSource {
  /** Its file's extension: a long WAV or MP3 is decoded a window at a time. */
  ext: string
  /** Its measured length (the whole file); null when nobody measured it. */
  durationSec: number | null
  /** Every byte: the device's copy, or a download written through to it. */
  whole(): Promise<Uint8Array | null>
  /** Bytes [start, end): the device's copy, or that range fetched. Absent:
   *  the file can only be read whole (a long WAV is then decoded whole). */
  range?(start: number, end: number): Promise<Uint8Array | null>
}

/**
 * How memory holds a recording: decoded whole (a minute or less, or one
 * nobody measured — the rules above), as 16-bit decoded whole (longer, in a
 * format that cannot be cut), or a window at a time (a longer WAV or MP3).
 * Null: memory cannot hold it, and a player plays it.
 */
type Holding = { kind: "whole" } | { kind: "pcm16" } | { kind: "windows"; cutter: WindowCutter }

const holdings = new Map<string, Holding | null>()
const holdingTasks = new Map<string, Promise<Holding | null>>()
/** Windows, and 16-bit decodes, being read. */
const loading = new Map<string, Promise<boolean>>()
/** The voices waiting for part of their sound to land in memory. */
const feeders = new Set<() => void>()

const windowKey = (key: string, k: number) => `${key}\u0000w${k}`
const pcmKey = (key: string) => `${key}\u0000pcm`
const cutKey = (key: string) => `${key}\u0000cut`

function isLong(durationSec: number | null): durationSec is number {
  return measured(durationSec) && durationSec > MEMORY_CLIP_MAX_SEC
}

/** The audio context's rate (every file is decoded to it). */
function contextRate(): number {
  return peekOutputContext()?.sampleRate || 48000
}

/** What a recording's holding comes down to, before a byte moves. */
export interface ClipKind {
  ext: string
  durationSec: number | null
  /** Its bytes can be read a range at a time (`ClipSource.range`). */
  ranged: boolean
}

/** Can a recording this long, in this format, be held? (Before a byte moves.) */
function predictHolding(source: ClipKind): "whole" | "pcm16" | "windows" | null {
  if (!isLong(source.durationSec)) return "whole"
  const ext = source.ext.toLowerCase()
  if ((ext === "wav" && source.ranged) || ext === "mp3") return "windows"
  return pcm16Fits(source) ? "pcm16" : null
}

/** Can a long recording decoded whole be kept as 16-bit, up to half the budget? */
function pcm16Fits(source: Pick<ClipKind, "durationSec">): boolean {
  // Mono at the context's rate, as 16-bit: what a voice recording decodes to.
  return measured(source.durationSec) && source.durationSec * contextRate() * 2 <= memoryBudgetBytes() / 2
}

/** How memory holds `key`, worked out once (a long WAV's header, an MP3's frames). */
function holdingFor(key: string, source: ClipSource): Holding | null | Promise<Holding | null> {
  if (holdings.has(key)) return holdings.get(key)!
  const running = holdingTasks.get(key)
  if (running) return running
  const kind = predictHolding({ ext: source.ext, durationSec: source.durationSec, ranged: source.range != null })
  if (kind !== "windows") {
    const h: Holding | null = kind ? { kind } : null
    holdings.set(key, h)
    return h
  }
  const ext = source.ext.toLowerCase()
  const task = (async (): Promise<Holding | null> => {
    let cutter: WindowCutter | null
    try {
      if (ext === "wav") {
        const range = source.range!
        const head = await range(0, WAV_HEAD_BYTES)
        cutter = head ? wavWindows(head, source.durationSec, range) : null
      } else {
        // An MP3's frames can only be found by reading it: it is kept as its
        // bytes, about a tenth of its decoded size, up to half the budget.
        const bytes = await source.whole()
        cutter = bytes && bytes.byteLength <= memoryBudgetBytes() / 2 ? mp3Windows(bytes) : null
      }
    } catch {
      return null // aborted or failed: nothing left behind, read again when next asked
    } finally {
      holdingTasks.delete(key)
    }
    // (Stage 1 review, finding 5): a WAV that cannot be cut by its bytes (a
    // compressed one) is a format that cannot be windowed: decoded whole.
    const h: Holding | null = cutter ? { kind: "windows", cutter } : ext === "wav" && pcm16Fits(source) ? { kind: "pcm16" } : null
    holdings.set(key, h)
    // What is kept to cut it counts against the budget; let go of, it is cut
    // again from the device's copy when next asked.
    if (cutter) {
      keep(cutKey(key), {
        bytes: cutter.heldBytes,
        onForget: () => {
          if (holdings.get(key) === h) holdings.delete(key)
          forgetWindows(key)
        },
      })
    }
    return h
  })()
  holdingTasks.set(key, task)
  return task
}

/** A stretch of one span inside one window: its place on both clocks. */
interface Stretch {
  id: string
  k: number
  recFrom: number
  recTo: number
  atSec: number
}

/** The stretches of `spans` that sound in [fromSec, toSec) of the take's
 *  clock, window by window (`windowSec`: Infinity for one whole buffer). */
function stretchesIn(spans: readonly SoundSpan[], recEnd: number, windowSec: number, fromSec: number, toSec: number): Stretch[] {
  const out: Stretch[] = []
  spans.forEach((s, i) => {
    const sTo = Math.min(s.toSec, recEnd)
    const len = sTo - s.fromSec
    if (len <= 0 || s.atSec >= toSec || s.atSec + len <= fromSec) return
    if (!Number.isFinite(windowSec)) {
      out.push({ id: `${i}`, k: 0, recFrom: s.fromSec, recTo: sTo, atSec: s.atSec })
      return
    }
    // Only the windows this part of the take reaches.
    const r0 = s.fromSec + Math.max(0, fromSec - s.atSec)
    const r1 = s.fromSec + Math.min(len, toSec - s.atSec)
    for (let k = Math.floor(r0 / windowSec); k * windowSec < r1; k++) {
      const w0 = Math.max(s.fromSec, k * windowSec)
      const w1 = Math.min(sTo, (k + 1) * windowSec)
      if (w1 > w0) out.push({ id: `${i}:${k}`, k, recFrom: w0, recTo: w1, atSec: s.atSec + (w0 - s.fromSec) })
    }
  })
  return out
}

/** What a take sounds like on its own clock: parts of decoded audio, each
 *  placed where it plays. */
export interface MemorySound {
  /** Where its sound ends on its clock. */
  readonly endSec: number
  /** The parts in memory that sound in [fromSec, toSec) — each whole, with a
   *  stable `id`; the voice plays what it needs of each. */
  parts(fromSec: number, toSec: number): MemoryPart[]
  /** The first stretch in [fromSec, toSec) not in memory yet, on the take's
   *  clock; null when all of it is. */
  missing(fromSec: number, toSec: number): { atSec: number; endSec: number } | null
  /** Ask for what sounds in [fromSec, toSec) to be read and decoded. */
  want(fromSec: number, toSec: number): void
  /** AQU-2501 (stage 2): the read of something in [fromSec, toSec) failed, or
   *  the browser would not decode it — it will not come within a hold. */
  failed(fromSec: number, toSec: number): boolean
}

/** One stretch of decoded audio: `lenSec` of `buffer` from `offsetSec`,
 *  sounding from `atSec` on the take's clock. */
export interface MemoryPart {
  id: string
  buffer: AudioBuffer
  offsetSec: number
  atSec: number
  lenSec: number
}

/** A take of one buffer decoded whole: `spans` of it (the whole of it by default). */
export function wholeSound(buffer: AudioBuffer, spans: readonly SoundSpan[] = WHOLE_RECORDING): MemorySound {
  const all = stretchesIn(spans, buffer.duration, Infinity, -Infinity, Infinity)
  const endSec = all.reduce((e, s) => Math.max(e, s.atSec + (s.recTo - s.recFrom)), 0)
  return {
    endSec,
    parts: (fromSec, toSec) =>
      stretchesIn(spans, buffer.duration, Infinity, fromSec, toSec).map((s) => ({
        id: s.id, buffer, offsetSec: s.recFrom, atSec: s.atSec, lenSec: s.recTo - s.recFrom,
      })),
    missing: () => null,
    want: () => {},
    failed: () => false,
  }
}

/** A take of a long recording, held a window at a time (or made into windows
 *  from its 16-bit decode). */
function windowedSound(key: string, h: Holding, spans: readonly SoundSpan[]): MemorySound | null {
  const pcm = h.kind === "pcm16" ? decoded.get(pcmKey(key))?.pcm ?? null : null
  if (h.kind === "pcm16" && !pcm) return null
  const recEnd = h.kind === "windows" ? h.cutter.durationSec : pcm!.length / pcm!.sampleRate
  const all = stretchesIn(spans, recEnd, Infinity, -Infinity, Infinity)
  const endSec = all.reduce((e, s) => Math.max(e, s.atSec + (s.recTo - s.recFrom)), 0)
  /** Window `k` made from the 16-bit decode (it stays the one copy). */
  const makeFromPcm = (k: number): boolean => {
    const ctx = peekOutputContext()
    const rate = pcm!.sampleRate
    // (Stage 1 review, tests): frames from integer arithmetic, so a window
    // starts on the very frame its second names.
    const from = k * Math.round(DECODE_AHEAD_SEC * rate)
    const buffer = ctx ? pcm16Window(ctx, pcm!, from, Math.round(DECODE_AHEAD_SEC * rate)) : null
    if (!buffer) return false
    keep(windowKey(key, k), { buffer, fromSec: from / rate, bytes: bufferBytes(buffer) })
    touchHolding(key)
    return true
  }
  return {
    endSec,
    parts(fromSec, toSec) {
      const out: MemoryPart[] = []
      for (const s of stretchesIn(spans, recEnd, DECODE_AHEAD_SEC, fromSec, toSec)) {
        const w = touch(windowKey(key, s.k))
        if (!w?.buffer) continue
        touchHolding(key)
        out.push({ id: s.id, buffer: w.buffer, offsetSec: s.recFrom - (w.fromSec ?? 0), atSec: s.atSec, lenSec: s.recTo - s.recFrom })
      }
      return out
    },
    missing(fromSec, toSec) {
      for (const s of stretchesIn(spans, recEnd, DECODE_AHEAD_SEC, fromSec, toSec)) {
        if (!decoded.has(windowKey(key, s.k))) return { atSec: s.atSec, endSec: s.atSec + (s.recTo - s.recFrom) }
      }
      return null
    },
    failed(fromSec, toSec) {
      return stretchesIn(spans, recEnd, DECODE_AHEAD_SEC, fromSec, toSec).some((s) => refused.has(windowKey(key, s.k)))
    },
    want(fromSec, toSec) {
      // (Stage 1 review, finding 3): a 16-bit decode's windows are made as
      // they are wanted, like any other window — never all of them at Play.
      let made = false
      for (const s of stretchesIn(spans, recEnd, DECODE_AHEAD_SEC, fromSec, toSec)) {
        if (h.kind === "windows") void decodeWindow(key, h.cutter, s.k)
        else if (!decoded.has(windowKey(key, s.k)) && makeFromPcm(s.k)) made = true
      }
      if (made) queueMicrotask(landed)
    },
  }
}

/**
 * (Stage 1 review, finding 7): a long take's parts are let go of together,
 * its holding last — the header a WAV is cut with, an MP3's bytes, or its
 * 16-bit decode. It is touched whenever one of its windows is, so it is never
 * older than they are; and when it goes, they go with it (without it the take
 * reads "not in memory" whatever windows are left).
 */
function touchHolding(key: string): void {
  if (touch(cutKey(key)) == null) touch(pcmKey(key))
}

function forgetWindows(key: string): void {
  const prefix = `${key}\u0000w`
  for (const k of [...decoded.keys()]) if (k.startsWith(prefix)) forget(k)
}

/** Something landed in memory: every voice waiting for part of its sound looks again. */
function landed(): void {
  for (const feed of [...feeders]) feed()
}

/** Read and decode window `k` of a long recording. True once it is in memory. */
function decodeWindow(key: string, cutter: WindowCutter, k: number): Promise<boolean> {
  const wk = windowKey(key, k)
  if (decoded.has(wk)) return Promise.resolve(true)
  const running = loading.get(wk)
  if (running) return running
  if (refused.has(wk)) return Promise.resolve(false)
  const read = cutter.read(k, DECODE_AHEAD_SEC)
  const ctx = memoryContext()
  if (!read || !ctx || typeof ctx.decodeAudioData !== "function") return Promise.resolve(false)
  const task = (async (): Promise<boolean> => {
    let clip: Uint8Array | null
    try {
      clip = await read.clip()
    } catch {
      return false // aborted or failed: nothing left behind, read again when next asked
    }
    if (!clip) {
      // Nothing there: the window is past the end of its file (a file shorter
      // than its header says). That is the file, not the network.
      refused.add(wk)
      return false
    }
    try {
      const copy = new Uint8Array(clip.byteLength)
      copy.set(clip)
      const buffer = await ctx.decodeAudioData(copy.buffer as ArrayBuffer)
      keep(wk, { buffer, fromSec: read.fromSec, bytes: bufferBytes(buffer) })
      touchHolding(key)
      return decoded.has(wk)
    } catch {
      refused.add(wk)
      return false
    }
  })().finally(() => loading.delete(wk))
  loading.set(wk, task)
  void task.then((ok) => { if (ok) landed() })
  return task
}

/**
 * How many channels a file says it has, from its own header — Opus, Vorbis,
 * an MP4's audio entry, FLAC, a WAV's format chunk — or 2 when it does not say
 * where this looks: a guess that can only refuse a file, never overrun the
 * budget. (Stage 1 review, finding 3: a check that assumed mono passed a
 * stereo file, decoded it whole, and only then refused it.)
 */
export function channelsOf(bytes: Uint8Array): number {
  const n = bytes.length
  // Its first 64 KB, and its last 512 KB (an MP4 may keep its header at its end).
  const tail = Math.max(1 << 16, n - (1 << 19))
  const at = (s: string): number => {
    outer: for (let i = 0; i + s.length <= n; i = i + 1 === 1 << 16 ? tail : i + 1) {
      for (let j = 0; j < s.length; j++) if (bytes[i + j] !== s.charCodeAt(j)) continue outer
      return i
    }
    return -1
  }
  const sane = (c: number) => (c >= 1 && c <= 8 ? c : 2)
  if (n >= 12 && at("RIFF") === 0) {
    const f = at("fmt ")
    if (f >= 0 && f + 12 <= n) return sane(bytes[f + 10] | (bytes[f + 11] << 8))
  }
  let i = at("OpusHead")
  if (i >= 0 && i + 10 <= n) return sane(bytes[i + 9])
  i = at("\u0001vorbis")
  if (i >= 0 && i + 12 <= n) return sane(bytes[i + 11])
  i = at("mp4a")
  if (i >= 0 && i + 22 <= n) return sane((bytes[i + 20] << 8) | bytes[i + 21])
  i = at("fLaC")
  if (i >= 0 && i + 21 <= n) return ((bytes[i + 20] >> 1) & 7) + 1
  return 2
}

/** Decode a long recording in a format that cannot be cut WHOLE, and keep it
 *  as 16-bit — up to half the budget, as any one clip. */
function decodePcm16(key: string, source: ClipSource): Promise<boolean> {
  const pk = pcmKey(key)
  if (decoded.has(pk)) return Promise.resolve(true)
  const running = loading.get(pk)
  if (running) return running
  if (refused.has(pk)) return Promise.resolve(false)
  const ctx = memoryContext()
  if (!ctx || typeof ctx.decodeAudioData !== "function") return Promise.resolve(false)
  const task = (async (): Promise<boolean> => {
    let bytes: Uint8Array | null
    try {
      bytes = await source.whole()
    } catch {
      return false // aborted or failed: nothing left behind, read again when next asked
    }
    if (!bytes) {
      refused.add(pk)
      return false
    }
    // (Stage 1 review, finding 3): judged by its own channel count BEFORE it
    // is decoded — decoding allocates the whole file as Float32, twice what
    // its 16-bit copy costs, so one that will not be kept is never decoded.
    if (measured(source.durationSec) && source.durationSec * contextRate() * channelsOf(bytes) * 2 > memoryBudgetBytes() / 2) {
      refused.add(pk)
      holdings.set(key, null)
      return false
    }
    try {
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      const buffer = await ctx.decodeAudioData(copy.buffer as ArrayBuffer)
      const pcmBytes = buffer.length * buffer.numberOfChannels * 2
      if (pcmBytes > memoryBudgetBytes() / 2) {
        refused.add(pk)
        holdings.set(key, null)
        return false
      }
      const pcm = toPcm16(buffer)
      keep(pk, { pcm, bytes: pcm16Bytes(pcm), onForget: () => forgetWindows(key) })
      return true
    } catch {
      refused.add(pk)
      return false
    }
  })().finally(() => loading.delete(pk))
  loading.set(pk, task)
  void task.then((ok) => { if (ok) landed() })
  return task
}

/**
 * Make a take ready to play from memory from `fromSec` on its own clock: its
 * recording decoded whole, or the windows its first DECODE_AHEAD_SEC sounds
 * from, short of its trim end `stopSec` (the voice asks for the rest as it
 * plays). Idempotent and cheap to call on every beat. Resolves true once it is
 * ready; `onDecoded` is told only when THIS call made it so.
 */
export function decodeSoundAhead(
  key: string,
  source: ClipSource,
  spans: readonly SoundSpan[],
  fromSec: number,
  opts: { stopSec?: number | null; onDecoded?: () => void } = {},
): Promise<boolean> {
  if (decoded.get(key)?.buffer) return Promise.resolve(true)
  const ready = (h: Holding | null): Promise<boolean> => {
    if (!h) return Promise.resolve(false)
    if (h.kind === "whole") {
      return decodeClipAhead(key, () => source.whole(), { durationSec: source.durationSec, onDecoded: opts.onDecoded }).then((b) => b != null)
    }
    // As decodeClipAhead: the mixer is made seconds ahead of the take.
    mixerInput()
    if (h.kind === "pcm16") {
      if (decoded.has(pcmKey(key))) return Promise.resolve(true)
      return decodePcm16(key, source).then((ok) => { if (ok) opts.onDecoded?.(); return ok })
    }
    const sound = windowedSound(key, h, spans)
    if (!sound) return Promise.resolve(false)
    const toSec = Math.min(sound.endSec, opts.stopSec ?? Infinity, fromSec + DECODE_AHEAD_SEC)
    if (sound.missing(fromSec, toSec) == null) return Promise.resolve(true)
    const ks = new Set(stretchesIn(spans, h.cutter.durationSec, DECODE_AHEAD_SEC, fromSec, toSec).map((s) => s.k))
    return Promise.all([...ks].map((k) => decodeWindow(key, h.cutter, k))).then(() => {
      const ok = sound.missing(fromSec, toSec) == null
      if (ok) opts.onDecoded?.()
      return ok
    })
  }
  const h = holdingFor(key, source)
  return h instanceof Promise ? h.then(ready) : ready(h)
}

/**
 * The take, ready to play from memory from `fromSec` on its own clock — its
 * recording in memory, or the window it starts in (decoded ahead with the one
 * after it, `decodeSoundAhead`; the voice asks for each next one as it plays)
 * — or null (not yet, or never: a player plays it).
 */
export function memorySound(key: string, spans: readonly SoundSpan[], fromSec: number): MemorySound | null {
  const whole = decodedClip(key)
  if (whole) return wholeSound(whole, spans)
  const h = holdings.get(key)
  if (!h || h.kind === "whole") return null
  const sound = windowedSound(key, h, spans)
  if (!sound) return null
  // A 16-bit decode in memory: the window it starts in is made now.
  if (h.kind === "pcm16") sound.want(fromSec, fromSec + 0.001)
  // Ready when what it starts on is in memory: nothing missing until later.
  const gap = sound.missing(fromSec, sound.endSec)
  return gap == null || gap.atSec > fromSec + 0.001 ? sound : null
}

/**
 * AQU-2501 (stage 2): will what this take plays from `fromSec` never come —
 * its window past the end of its file, or the browser would not decode it?
 * Then a hold does not wait the patience for it: it is known. (A read that
 * failed is not this: it is read again when next asked, finding 1.)
 */
export function memoryFailedAt(key: string, spans: readonly SoundSpan[], fromSec: number): boolean {
  const h = holdings.get(key)
  if (!h || h.kind === "whole") return false
  const sound = windowedSound(key, h, spans)
  return sound != null && sound.failed(fromSec, Math.min(sound.endSec, fromSec + 0.001))
}

/**
 * Can memory hold this recording, as far as is known? False once it is known
 * it cannot — the browser would not decode it, a long file in a format that
 * cannot be cut is past the budget — or when that is plain before a byte
 * moves. A load that failed or was aborted changes nothing here (finding 1).
 * The queue makes a player ready ahead only for a take memory cannot hold.
 */
export function memoryMayHold(key: string, source: ClipKind): boolean {
  // A context that can neither decode nor play a buffer holds nothing.
  const ctx = peekOutputContext()
  if (!ctx || typeof ctx.decodeAudioData !== "function" || typeof ctx.createBufferSource !== "function") return false
  if (decoded.get(key)?.buffer) return true
  if (refused.has(key) || refused.has(pcmKey(key))) return false
  if (holdings.has(key)) return holdings.get(key) != null
  return predictHolding(source) != null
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
  /** Stop sounding and hold the place; `play` resumes from it. AQU-2501
   *  (stage 2): `atTime` — the place held is where it is at that moment of the
   *  audio clock, and a moment still to come is where it stops, on that very
   *  sample: a hold pauses every voice on one sample, so they carry on
   *  together. */
  pause(atTime?: number): void
  /** Let it go for good. Never fires `onended`. */
  stop(): void
  /** Where it is on its own clip's clock, in seconds. */
  positionSec(): number
  readonly paused: boolean
  /** Scheduled for a moment still to come, and not sounding yet. */
  pending(): boolean
  readonly muted: boolean
  setMuted(muted: boolean): void
  /** AQU-2501 (stage 3 fix review, finding 6): its take's volume and fades
   *  changed: heard from now, this time through. */
  setLevel(level: ClipLevels | null): void
  onended: (() => void) | null
  /**
   * AQU-2501 (stage 2): what it plays next has not come by its moment (a
   * window of a long take still on its way): told once, at that second of its
   * own clock, and it sounds nothing past it. Without a listener it joins
   * where it is when the part lands.
   */
  onstarved: ((clipSec: number) => void) | null
  /** Is what it plays from where it is in memory ("ready"), on its way
   *  ("loading"), or failed to come ("failed")? */
  needs(): "ready" | "loading" | "failed"
}

/**
 * A clip ready to play from memory, positioned at `atSec` on its own clock and
 * paused. Null when there is no context to play it on (the caller uses a
 * player). It goes into the mixer on `trackKey`'s gain, with the take's level.
 *
 * AQU-2501 (stage 1): it plays its `sound` part by part — every part on the
 * context clock where the take's clock puts it, so a cut take's pieces, and a
 * long take's windows, each start on their own sample, joined to the sample.
 * A window still on its way when its moment comes is asked for, and joined
 * where the take is when it lands (until stage 2 holds for it).
 */
export function createMemoryVoice(opts: {
  sound: MemorySound
  trackKey: string
  level: ClipLevels | null
  atSec: number
  /** Its trim end on its clip's clock; null = its last sample. */
  stopAtSec: number | null
  muted: boolean
  /** AQU-2501 (stage 2 review, finding 12): it starts partway into its take
   *  (a hold or a seek opened its line mid-take, a layer joined late): its
   *  first start fades in over EDGE_FADE_SEC, so the join does not click. */
  joins?: boolean
}): MemoryVoice | null {
  const ctx = peekOutputContext()
  if (!ctx || typeof ctx.createBufferSource !== "function") return null
  const out = mixerInput(opts.trackKey)
  if (!out) return null
  const { sound } = opts
  let level = opts.level
  const end = Math.min(opts.stopAtSec ?? sound.endSec, sound.endSec)
  const gain = ctx.createGain()
  // AQU-2668: a level with a volume line gets its line node after the fades
  // (… ─▶ fades ─▶ line ─▶ track). It is made the first time a level needs
  // one — here, or when `setLevel` gives the take a line while it plays
  // (AQU-2501) — as a routed player's is (mixer.ts `lineNodeOf`). Where it
  // can't be made the fades go straight back on the track and the take plays
  // flat at its line's average, never silent; it isn't tried again.
  let lineGain: GainNode | null = null
  let lineFailed = false
  /** The fades feed something already (never while the voice is being made). */
  let wired = false
  const lineNode = (): GainNode | null => {
    if (lineGain || lineFailed || !level || !partsLine(level)) return lineGain
    let n: GainNode | null = null
    try {
      n = ctx.createGain()
      if (wired) gain.disconnect()
      gain.connect(n)
      n.connect(out)
      lineGain = n
    } catch {
      lineFailed = true
      try { n?.disconnect() } catch { /* never wired */ }
      try {
        gain.disconnect()
        gain.connect(out)
      } catch {
        // Nothing more can be done for it: it keeps what it has.
      }
    }
    wired = true
    return lineGain
  }
  lineNode()
  if (!wired) gain.connect(out)
  wired = true
  // (Finding 12): its parts go through a gain of their own for its EDGES —
  // the short fade out at a pause and in at a resume — so the take's own
  // level and fades (`gain`) are never disturbed by them.
  const edge = ctx.createGain()
  edge.connect(gain)
  /** Its next start fades in: it was paused, or it joins its take partway. */
  let fadeInNext = opts.joins === true
  /** When its last start's fade in began (null: it started at full level). */
  let fadeInAt: number | null = null

  let pos = Math.max(0, Math.min(opts.atSec, end))
  let muted = opts.muted
  let playing = false
  let startedAt = 0
  let startPos = pos
  let done = false
  /** What is sounding, or due, by the part it plays. */
  const sources = new Map<string, AudioBufferSourceNode>()
  /** How far on its clock its parts have played out, by themselves. */
  let heardTo = -Infinity
  let feedTimer: ReturnType<typeof setTimeout> | null = null
  /** The gap it last said it was starved at (`onstarved`), said once. */
  let starvedAt: number | null = null

  const position = (): number =>
    playing ? Math.min(end, startPos + Math.max(0, ctx.currentTime - startedAt)) : pos

  const reschedule = (): void => {
    const now = playing ? Math.max(ctx.currentTime, startedAt) : ctx.currentTime
    scheduleClipLevel(gain.gain, { now, pos: position(), rate: 1, paused: !playing, muted }, level, lineNode()?.gain ?? null)
  }

  const release = (src: AudioBufferSourceNode): void => {
    src.onended = null
    try { src.stop() } catch { /* never started, or already over */ }
    try { src.disconnect() } catch { /* already gone */ }
  }

  const quiet = (): void => {
    for (const src of sources.values()) release(src)
    sources.clear()
    try { edge.disconnect() } catch { /* already gone */ }
    if (feedTimer != null) clearTimeout(feedTimer)
    feedTimer = null
    feeders.delete(feed)
  }

  /** Over: as a player at its end would be. */
  const finish = (): void => {
    if (done) return
    done = true
    playing = false
    pos = end
    quiet()
    try { gain.disconnect() } catch { /* already gone */ }
    try { lineGain?.disconnect() } catch { /* already gone */ }
    voice.onended?.()
  }

  /** Look again when the take reaches second `takeSec` of its own clock. */
  const wakeAt = (takeSec: number): void => {
    if (feedTimer != null) clearTimeout(feedTimer)
    const inSec = startedAt + (takeSec - startPos) - ctx.currentTime
    feedTimer = setTimeout(() => {
      feedTimer = null
      feed()
    }, Math.max(0, inSec) * 1000)
  }

  /** Start every part in memory from where it is to its end, each on its own
   *  sample; and keep asking for what is still to come. */
  function feed(): void {
    if (done || !playing) return
    const now = ctx!.currentTime
    const from = position()
    if (from >= end - 0.001 && sources.size === 0) {
      finish()
      return
    }
    // (Stage 1 review, finding 3): what sounds in the next two windows is
    // handed over, never the whole rest of a long take — a source holds its
    // buffer, so the take's memory is what it is playing and what comes next.
    const horizon = Math.min(end, from + 2 * DECODE_AHEAD_SEC)
    for (const p of sound.parts(from, horizon)) {
      if (sources.has(p.id)) continue
      const partEnd = Math.min(p.atSec + p.lenSec, end)
      let at = Math.max(p.atSec, startPos)
      let when = startedAt + (at - startPos)
      const soonest = now + SCHEDULE_AHEAD_SEC
      if (when < soonest) {
        // Its audio landed after its moment: joined where the take is.
        at += soonest - when
        when = soonest
      }
      if (partEnd - at <= 0.001) continue
      const src = ctx!.createBufferSource()
      src.buffer = p.buffer
      src.connect(edge)
      src.onended = () => {
        if (sources.get(p.id) !== src) return
        sources.delete(p.id)
        try { src.disconnect() } catch { /* already gone */ }
        // A source that ends by itself has played all it was given.
        heardTo = Math.max(heardTo, partEnd)
        if (sources.size > 0) return
        if (end - heardTo <= 0.001) finish()
        // Nothing sounding, and the take not over: what comes next is still on
        // its way (a window), or a gap ends it (a cut take stopped in a gap).
        else wakeAt(sound.missing(position(), end) ? position() : end)
      }
      sources.set(p.id, src)
      // The duration is buffer time, so it stops ON its own end.
      src.start(when, p.offsetSec + (at - p.atSec), partEnd - at)
    }
    // Looked at again a window on, to hand over the window after.
    let wake = horizon < end ? from + DECODE_AHEAD_SEC : Infinity
    const gap = sound.missing(from, end)
    if (!gap) feeders.delete(feed)
    else {
      // A window still to come: asked for when it is DECODE_AHEAD_SEC away, and
      // looked at again when it lands, or when its moment has passed.
      feeders.add(feed)
      if (gap.atSec - from > DECODE_AHEAD_SEC) wake = Math.min(wake, gap.atSec - DECODE_AHEAD_SEC)
      else {
        sound.want(gap.atSec, Math.min(end, Math.max(gap.endSec, from + DECODE_AHEAD_SEC)))
        if (!voice.onstarved) wake = Math.min(wake, gap.endSec)
        else if (gap.atSec > from + 0.001) wake = Math.min(wake, gap.atSec)
        else if (starvedAt !== gap.atSec) {
          // AQU-2501 (stage 2): its moment has come and it is not here — said
          // once; the queue holds everything there until it is.
          starvedAt = gap.atSec
          queueMicrotask(() => { if (!done && playing) voice.onstarved?.(gap.atSec) })
        }
      }
    }
    if (Number.isFinite(wake)) wakeAt(wake)
  }

  const voice: MemoryVoice = {
    play(when) {
      if (done || playing) return
      // Not running: "suspended", or iOS's "interrupted" (review, Nov 9).
      if (ctx.state !== "running") void ctx.resume().catch(() => { /* user-driven */ })
      if (end - pos <= 0.001) {
        // Nothing left to sound: over, as a player at its end would be.
        queueMicrotask(() => {
          if (done || playing) return
          done = true
          try { gain.disconnect() } catch { /* already gone */ }
          try { lineGain?.disconnect() } catch { /* already gone */ }
          voice.onended?.()
        })
        return
      }
      playing = true
      startedAt = Math.max(when ?? 0, ctx.currentTime + SCHEDULE_AHEAD_SEC)
      startPos = pos
      // (Finding 12): from its own sample, a fade in after a pause or at a join.
      const g = edge.gain
      g.cancelScheduledValues(startedAt)
      if (fadeInNext) {
        g.setValueAtTime(0, startedAt)
        g.linearRampToValueAtTime(1, startedAt + EDGE_FADE_SEC)
      } else g.setValueAtTime(1, startedAt)
      fadeInAt = fadeInNext ? startedAt : null
      fadeInNext = false
      reschedule()
      feed()
    },
    pause(atTime) {
      if (done || !playing) return
      const now = ctx.currentTime
      const at = atTime != null && Number.isFinite(atTime) ? atTime : now
      pos = Math.min(end, startPos + Math.max(0, at - startedAt))
      playing = false
      starvedAt = null
      const g = edge.gain
      // (Stage 2 fix review, finding 4): paused before it has made a sound —
      // handed to the mixer ahead, and held at its own start: it never sounds
      // (its few ms used to be heard before the hold), and it is played again
      // from where it was to start, as it would have started.
      const silentAt = now < startedAt && at <= startedAt ? now : Math.max(at, now + EDGE_FADE_SEC)
      if (silentAt <= startedAt) g.cancelScheduledValues(now)
      else {
        fadeInNext = true
        // (Finding 12): every part fades out and stops — on the very sample of
        // a moment still far enough ahead (the hold's), or over the next few
        // ms (a Pause now, a hold noticed late). Where it is held stays `at`.
        // (Fix review, finding 4): from the level it has reached — inside its
        // own fade in, partway up it, never a step to full and a burst.
        const fadeFrom = silentAt - EDGE_FADE_SEC
        const reached = fadeInAt != null && fadeFrom < fadeInAt + EDGE_FADE_SEC ? Math.max(0, (fadeFrom - fadeInAt) / EDGE_FADE_SEC) : 1
        g.cancelScheduledValues(fadeFrom)
        if (reached < 1) g.linearRampToValueAtTime(reached, fadeFrom)
        else g.setValueAtTime(1, fadeFrom)
        g.linearRampToValueAtTime(0, silentAt)
      }
      for (const src of sources.values()) {
        src.onended = null
        try { src.stop(silentAt) } catch { /* never started */ }
      }
      sources.clear()
      if (feedTimer != null) clearTimeout(feedTimer)
      feedTimer = null
      feeders.delete(feed)
      reschedule()
    },
    stop() {
      if (done) return
      done = true
      if (playing) pos = position()
      playing = false
      quiet()
      try { gain.disconnect() } catch { /* already gone */ }
      try { lineGain?.disconnect() } catch { /* already gone */ }
    },
    positionSec: position,
    get paused() {
      return !playing
    },
    pending: () => playing && ctx.currentTime < startedAt,
    get muted() {
      return muted
    },
    setMuted(next) {
      if (muted === next) return
      muted = next
      if (!done) reschedule()
    },
    setLevel(next) {
      level = next
      if (!done) reschedule()
    },
    onended: null,
    onstarved: null,
    needs() {
      const at = position()
      const to = Math.min(end, at + 0.001)
      if (to <= at || sound.missing(at, to) == null) return "ready"
      return sound.failed(at, to) ? "failed" : "loading"
    },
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
  holdings.clear()
  holdingTasks.clear()
  loading.clear()
  feeders.clear()
  budgetMemo = null
  wokeAtMs = -Infinity
}

/** @internal — what the cache holds, oldest first. */
export function __decodedClipKeysForTests(): string[] {
  return [...decoded.keys()]
}
