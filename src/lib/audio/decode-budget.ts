// AQU-2835: one honest answer to "can this device decode that much audio at
// once?", for Even out, the Station, Join and film transcription.
//
// What one decode holds: the decoded Float32 samples of every channel
// (4 bytes x channels x rate x seconds) plus one copy of the source bytes.
// The old Even out check counted the mono result alone (a 30-minute stereo
// sermon passed at ~345 MB), and the Station and Join had no check at all.
// An earlier version of this check also counted the mono result and the
// bytes a second time, which put an ordinary 3-minute take over an iPad's
// budget; each is counted once now.
//
// The budget: 384 MB on a computer, 256 MB on a phone or an iPad (Safari kills
// an iPad tab well before a Mac's would). Where a decode won't fit, each caller
// has its own fallback: Even out decodes an MP3 a window at a time or skips
// the take as before, and the Station and Join say plainly that it's too long.

import { id3v2Length, parseMp3FrameHeader } from "./mp3-chunks"

/** A computer's budget for one decode. */
export const DECODE_BUDGET_BYTES = 384 * 1024 * 1024
/** A phone's or an iPad's. 256 MB is the pending pick for Sam's question
 *  q236 on Work Review; q236 decides the value. */
export const TOUCH_DECODE_BUDGET_BYTES = 256 * 1024 * 1024
/** A recording of unknown length is taken at its kind's TYPICAL bitrate
 *  (`typicalBitsPerSecond`), not the lowest one could be: the lowest refused
 *  ordinary imports (an 8 MB m4a counted as 35 minutes). This is the rate
 *  when nothing else is known. */
export const TYPICAL_BITS_PER_SEC = 128_000

interface NavigatorLike {
  userAgent?: string
  maxTouchPoints?: number
}

/** A phone or a tablet, including an iPad that asks for desktop pages. */
export function isTouchDevice(nav: NavigatorLike | undefined = typeof navigator === "undefined" ? undefined : navigator): boolean {
  try {
    const ua = nav?.userAgent ?? ""
    if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true
    // iPadOS says "Macintosh" but has a touch screen.
    return /Macintosh/.test(ua) && (nav?.maxTouchPoints ?? 0) > 1
  } catch {
    return false
  }
}

/** This device's budget for one decode, bytes. */
export function decodeBudgetBytes(nav?: NavigatorLike): number {
  return isTouchDevice(nav ?? (typeof navigator === "undefined" ? undefined : navigator)) ? TOUCH_DECODE_BUDGET_BYTES : DECODE_BUDGET_BYTES
}

export interface DecodeCost {
  /** Seconds decoded; null = unknown (estimated from `compressedBytes`). */
  seconds: number | null
  /** The rate it decodes at. */
  rate: number
  /** The source's channels; unknown counts as stereo. */
  channels?: number | null
  /** The stored bytes, held while decoding (and copied for the decoder). */
  compressedBytes?: number
  /** With `seconds` unknown: the bitrate to estimate it at from
   *  `compressedBytes` (`typicalBitsPerSecond`). Default 128 kbps. */
  bitsPerSecond?: number
}

/** About the most memory one decode holds at once, bytes. */
export function decodePeakBytes(c: DecodeCost): number {
  const compressed = c.compressedBytes ?? 0
  const seconds = c.seconds ?? estimatedSeconds(compressed, c.bitsPerSecond)
  const channels = c.channels && c.channels > 0 ? c.channels : 2
  // The decoded channels as Float32, plus one copy of the source bytes.
  return seconds * c.rate * 4 * channels + compressed
}

/** Does this decode fit the budget (this device's, unless given)? */
export function fitsDecodeBudget(c: DecodeCost, budget: number = decodeBudgetBytes()): boolean {
  return decodePeakBytes(c) <= budget
}

/** What a WAV's or an MP3's header says, read without decoding. */
export interface AudioShape {
  channels: number
  /** Length, when the header says (WAV exactly; MP3 as constant bitrate). */
  seconds: number | null
}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n))

/** A WAV's or an MP3's channels and length; null for anything else. */
export function sniffAudioShape(bytes: Uint8Array): AudioShape | null {
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let channels = 0
    let byteRate = 0
    for (let at = 12; at + 8 <= bytes.length; ) {
      const id = ascii(bytes, at, 4)
      const size = view.getUint32(at + 4, true)
      if (id === "fmt " && at + 20 <= bytes.length) {
        channels = view.getUint16(at + 10, true)
        byteRate = view.getUint32(at + 16, true)
      } else if (id === "data") {
        if (!channels) return null
        // A streamed WAV may say 0 or 0xFFFFFFFF: then the bytes that are here.
        const dataBytes = size === 0 || size === 0xffffffff ? bytes.length - at - 8 : size
        return { channels, seconds: byteRate > 0 ? dataBytes / byteRate : null }
      }
      at += 8 + size + (size % 2)
    }
    return channels ? { channels, seconds: null } : null
  }
  const at = id3v2Length(bytes)
  const h = parseMp3FrameHeader(bytes, at)
  if (!h || !parseMp3FrameHeader(bytes, at + h.length)) return null
  const mono = ((bytes[at + 3]! >> 6) & 0x03) === 3
  const frames = (bytes.length - at) / h.length
  return { channels: mono ? 1 : 2, seconds: (frames * h.samples) / h.sampleRate }
}

/** The rate transcription decodes at (Whisper's). */
const TRANSCRIBE_RATE = 16_000

/**
 * AQU-2837: can Import and transcribe… read this film on this device? Its
 * sound is decoded whole (only an MP3 is read a minute at a time), while the
 * film's own bytes are held. A 1.2 GB, one-hour film is over every budget:
 * an iPad's tab is killed. Asked before anything is uploaded or downloaded,
 * from the picked file's size and length (an unknown length is estimated from
 * the size at 128 kbps, which runs long for a film: most of it is picture).
 */
export function fitsTranscribeOnImport(file: { sizeBytes: number; durationMs?: number | null }, budget: number = decodeBudgetBytes()): boolean {
  return fitsDecodeBudget({
    seconds: file.durationMs != null && file.durationMs > 0 ? file.durationMs / 1000 : null,
    rate: TRANSCRIBE_RATE,
    channels: null,
    compressedBytes: file.sizeBytes,
  }, budget)
}

/** Seconds of audio in `bytes` at `bitsPerSecond` (default: typical). */
export function estimatedSeconds(bytes: number, bitsPerSecond: number = TYPICAL_BITS_PER_SEC): number {
  return (bytes * 8) / (bitsPerSecond > 0 ? bitsPerSecond : TYPICAL_BITS_PER_SEC)
}

/**
 * The usual bitrate of the kind of recording these bytes are, to estimate a
 * length no header gives: AAC in an m4a/mp4 at 128 kbps, Opus in webm or Ogg
 * (the app's own takes) at 64 kbps, FLAC at 800 kbps, anything else at 128.
 * A film's mp4 is mostly picture, so its estimate runs long; callers pass the
 * film's known length instead wherever they have it.
 */
export function typicalBitsPerSecond(bytes: Uint8Array): number {
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === "ftyp") return 128_000
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 64_000
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === "OggS") return 64_000
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === "fLaC") return 800_000
  return TYPICAL_BITS_PER_SEC
}
