// AQU-2501 (Sam, Nov 10), stage 1 of the playback rebuild: a recording over a
// minute played from memory a WINDOW at a time, so a take of any length starts
// on its sample without the whole recording decoded at once
// (_scratch-keep/review-1109/playback-simpler-model-study.md, §1, "In windows").
//
//   - A WAV is cut by its bytes. Its audio is its samples, so a window is a
//     slice of them behind the file's own header, read from the device or
//     fetched as a range: nothing else of the file is read.
//   - An MP3 is cut on its frames, which decode on their own (mp3-chunks.ts,
//     AQU-1857). Its frames can only be found by reading it, so it is kept as
//     its bytes — about a tenth of its decoded size — and decoded a window at
//     a time from them.
//   - Anything else cannot be cut here, and is decoded whole (memory-clips.ts).
//
// Pure: what to read for a window and how to make a clip a decoder takes. The
// cache, the decoding and the playing are memory-clips.ts's.

import { id3v2Length, parseMp3FrameHeader } from "./mp3-chunks"
import { wavLayout } from "./tail-cut"

/**
 * Every window is read with this much of the recording on either side of it,
 * which is never played. A decoder and a resampler need the audio around an
 * edge to make the samples at it: an MP3 frame leans on the frames before it
 * (MP3_EDGE_FRAMES, below), and a file at another rate than the audio
 * context's is resampled with a filter a few samples wide. So where one window
 * hands over to the next, both hold the recording's own samples, and nothing
 * is heard at the join.
 */
export const WINDOW_EDGE_SEC = 0.1

/**
 * AQU-2501 (stage 1 review, finding 4): an MP3 window's edge is counted in
 * FRAMES as well, and is never fewer than this. A decoder settles over frames,
 * not seconds: a frame leans on the bytes of the frames before it (its bit
 * reservoir reaches back up to 511 bytes — up to four frames at the lowest
 * speech bitrates), and the filter bank's overlap needs one or two more. At
 * 8-16 kHz a frame is 36-72 ms, so a tenth of a second was under three frames,
 * and the joins clicked every 8 s (up to 117 ms of wrong samples at 8 kHz).
 * Four for the reservoir, two for the filter bank, two spare.
 */
export const MP3_EDGE_FRAMES = 8

/** How much of a WAV is read to find its header: every chunk before its audio. */
export const WAV_HEAD_BYTES = 64 * 1024

/** WAV format codes whose frames are plain samples: PCM, float, A-law, µ-law
 *  (an extensible header's sub-format, as `wavLayout` reads it). */
const WAV_SAMPLE_FORMATS: ReadonlySet<number> = new Set([1, 3, 6, 7, 0xfffe])

/** One window of a recording, ready to be read. */
export interface WindowRead {
  /** The recording second its decoded clip's first sample is. */
  fromSec: number
  /** A clip the browser decodes by itself; null when it could not be read. */
  clip(): Promise<Uint8Array | null>
}

/** How a long recording is read a window at a time. */
export interface WindowCutter {
  /** The recording's length, by its own header or frames. */
  durationSec: number
  /** What it keeps in memory to cut windows: an MP3's bytes, a WAV's header. */
  heldBytes: number
  /** Window `k`: [k·windowSec, (k+1)·windowSec) of the recording, with the
   *  edges either side. Null past its end. */
  read(k: number, windowSec: number): WindowRead | null
}

/**
 * A WAV read a window at a time. `head` is its first bytes (WAV_HEAD_BYTES):
 * every chunk before its audio, which each window's clip carries as it is.
 * `measuredSec` stands in for a header written before the length was known.
 * `range` reads bytes [start, end) of the file. Null when it is not a WAV
 * this can read.
 */
export function wavWindows(
  head: Uint8Array,
  measuredSec: number | null,
  range: (start: number, end: number) => Promise<Uint8Array | null>,
): WindowCutter | null {
  const w = wavLayout(head, Infinity)
  // (Stage 1 review, finding 5): only a WAV whose frames are its samples —
  // PCM, float, A-law, µ-law — can be cut by its bytes. A compressed one
  // (ADPCM, MP3 inside a WAV) packs many frames in a block: read as one frame
  // a block, it was a few milliseconds long.
  if (!w || !WAV_SAMPLE_FORMATS.has(w.format)) return null
  const declared = Number.isFinite(w.dataBytes) ? Math.floor(w.dataBytes / w.blockAlign) : null
  const frames = declared ?? (measuredSec != null && measuredSec > 0 ? Math.round(measuredSec * w.sampleRate) : null)
  if (!frames || frames <= 0) return null
  const header = head.slice(0, w.dataStart)
  const rate = w.sampleRate
  const durationSec = frames / rate
  return {
    durationSec,
    heldBytes: header.byteLength,
    read(k, windowSec) {
      if (k < 0 || k * windowSec >= durationSec) return null
      // (Stage 1 review, finding 9): whole frames, from integers — a float
      // floored put a quarter of the joins between two samples of the clock.
      const edge = Math.round(WINDOW_EDGE_SEC * rate)
      const s0 = Math.max(0, Math.round(k * windowSec * rate) - edge)
      const s1 = Math.min(frames, Math.round((k + 1) * windowSec * rate) + edge)
      if (s1 <= s0) return null
      return {
        fromSec: s0 / rate,
        async clip() {
          const got = await range(w.dataStart + s0 * w.blockAlign, w.dataStart + s1 * w.blockAlign)
          if (!got || got.byteLength < w.blockAlign) return null
          const data = got.byteLength - (got.byteLength % w.blockAlign)
          const out = new Uint8Array(header.byteLength + data)
          out.set(header)
          out.set(got.subarray(0, data), header.byteLength)
          const dv = new DataView(out.buffer)
          dv.setUint32(4, out.byteLength - 8, true)
          dv.setUint32(w.sizeAt, data, true)
          return out
        },
      }
    },
  }
}

/** Samples a gapless decoder takes off an MP3's start besides its encoder's
 *  delay: the MPEG synthesis filter's own (528 + 1, as LAME documents). */
const MP3_DECODER_DELAY = 529

/**
 * An MP3 read a window at a time, from its bytes (kept). Its frames are found
 * once, by their headers (mp3-chunks.ts): each window is the frames that cover
 * it, which decode on their own. Null when it is not a frame-aligned MPEG
 * stream at one rate.
 *
 * Where its time starts: a file with a LAME tag (in an empty first frame) is
 * played gaplessly by browsers, from its first real sample — its encoder's
 * delay and the decoder's own are not heard — so that is second 0 here too,
 * and that tag frame is never handed to a decoder (which would trim a window
 * by it as if it were the file). Without one, second 0 is its first sample.
 */
export function mp3Windows(bytes: Uint8Array): WindowCutter | null {
  let at = id3v2Length(bytes)
  // The first frame: a header whose length lands on another (as mp3-chunks).
  let first: ReturnType<typeof parseMp3FrameHeader> = null
  for (const limit = Math.min(bytes.length, at + (1 << 16)); at + 4 <= limit; at++) {
    const f = parseMp3FrameHeader(bytes, at)
    const next = f ? parseMp3FrameHeader(bytes, at + f.length) : null
    if (f && next && next.sampleRate === f.sampleRate) {
      first = f
      break
    }
  }
  if (!first) return null
  const rate = first.sampleRate
  const spf = first.samples
  let origin = 0
  let tail = 0
  const tag = lameTag(bytes, at, first.length)
  if (tag) {
    // Its delays are only taken off where it says what they are.
    if (tag.gapless) {
      origin = tag.delay + MP3_DECODER_DELAY
      tail = Math.max(0, tag.padding - MP3_DECODER_DELAY)
    }
    at += first.length
  }
  // Every frame's bytes, [starts[i], ends[i]). (Stage 1 review, finding 6): a
  // file joined from parts has a tag, or junk, between its frames: it is
  // stepped over to the next frame that is followed by another, as a decoder
  // resyncs, and a window is made of its frames alone.
  const starts: number[] = []
  const ends: number[] = []
  const frameAt = (p: number) => {
    const f = parseMp3FrameHeader(bytes, p)
    return f && p + f.length <= bytes.length ? f : null
  }
  while (at + 4 <= bytes.length) {
    let f = frameAt(at)
    if (!f) {
      // A trailing ID3v1 tag (its last 128 bytes) carries no audio.
      if (bytes.length - at === 128 && bytes[at] === 0x54 && bytes[at + 1] === 0x41 && bytes[at + 2] === 0x47) break
      const tag = id3v2Length(bytes.subarray(at))
      let next = tag > 0 ? at + tag : at + 1
      for (; next + 4 <= bytes.length; next++) {
        const g = frameAt(next)
        if (!g) continue
        const after = frameAt(next + g.length)
        if ((after && after.sampleRate === g.sampleRate) || next + g.length === bytes.length) break
      }
      if (next + 4 > bytes.length) break // nothing more that is audio
      at = next
      f = frameAt(at)!
    }
    if (f.sampleRate !== rate || f.samples !== spf) return null
    starts.push(at)
    ends.push(at + f.length)
    at += f.length
  }
  if (starts.length === 0) return null
  const frames = starts.length
  const durationSec = Math.max(0, frames * spf - origin - tail) / rate
  /** Frames [a, b) as one clip: a view where they touch, else joined. */
  const clipOf = (a: number, b: number): Uint8Array => {
    let size = 0
    let touching = true
    for (let i = a; i < b; i++) {
      size += ends[i] - starts[i]
      if (i > a && starts[i] !== ends[i - 1]) touching = false
    }
    if (touching) return bytes.subarray(starts[a], ends[b - 1])
    const out = new Uint8Array(size)
    for (let i = a, p = 0; i < b; p += ends[i] - starts[i], i++) out.set(bytes.subarray(starts[i], ends[i]), p)
    return out
  }
  const edge = Math.max(MP3_EDGE_FRAMES, Math.ceil((WINDOW_EDGE_SEC * rate) / spf))
  return {
    durationSec,
    heldBytes: bytes.byteLength,
    read(k, windowSec) {
      if (k < 0 || k * windowSec >= durationSec) return null
      const a = Math.max(0, Math.floor((k * windowSec * rate + origin) / spf) - edge)
      const b = Math.min(frames, Math.ceil(((k + 1) * windowSec * rate + origin) / spf) + edge)
      if (b <= a) return null
      return {
        fromSec: (a * spf - origin) / rate,
        clip: async () => clipOf(a, b),
      }
    },
  }
}

/** A "Xing"/"Info" tag in the frame at `at` (null: the frame is audio), and
 *  the encoder delay and padding its LAME extension gives (`gapless`). */
function lameTag(bytes: Uint8Array, at: number, length: number): { delay: number; padding: number; gapless: boolean } | null {
  const b1 = bytes[at + 1]
  const b3 = bytes[at + 3]
  const mpeg1 = ((b1 >> 3) & 3) === 3
  const mono = ((b3 >> 6) & 3) === 3
  const crc = (b1 & 1) === 0 ? 2 : 0
  const side = mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17
  const x = at + 4 + crc + side
  if (x + 8 > at + length) return null
  const id = String.fromCharCode(bytes[x], bytes[x + 1], bytes[x + 2], bytes[x + 3])
  if (id !== "Xing" && id !== "Info") return null
  const flags = (bytes[x + 4] << 24) | (bytes[x + 5] << 16) | (bytes[x + 6] << 8) | bytes[x + 7]
  const ext = x + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0)
  // The extension opens with its encoder's name ("LAME3.100", "Lavc58…");
  // its delay and padding sit 21 bytes in, 12 bits each.
  const d = ext + 21
  const named = d + 3 <= at + length && [0, 1, 2, 3].every((i) => /[A-Za-z]/.test(String.fromCharCode(bytes[ext + i])))
  if (!named) return { delay: 0, padding: 0, gapless: false }
  const delay = (bytes[d] << 4) | (bytes[d + 1] >> 4)
  const padding = ((bytes[d + 1] & 0x0f) << 8) | bytes[d + 2]
  return { delay, padding, gapless: true }
}

// ── A recording decoded whole, kept as 16-bit ───────────────────────────────

/** Decoded audio kept as 16-bit samples: half a Float32 buffer's size. */
export interface Pcm16 {
  channels: Int16Array[]
  sampleRate: number
  length: number
}

/** What it costs: `length × channels × 2`. */
export function pcm16Bytes(pcm: Pcm16): number {
  return pcm.length * pcm.channels.length * 2
}

/** A decoded buffer as 16-bit samples (the buffer itself can then go). */
export function toPcm16(buffer: AudioBuffer): Pcm16 {
  const channels: Int16Array[] = []
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch)
    const out = new Int16Array(src.length)
    for (let i = 0; i < src.length; i++) {
      const s = src[i]
      out[i] = s >= 1 ? 32767 : s <= -1 ? -32768 : Math.round(s * 32767)
    }
    channels.push(out)
  }
  return { channels, sampleRate: buffer.sampleRate, length: buffer.length }
}

/** Frames [from, from + frames) of it as a buffer to play. Null when the
 *  context cannot make one. */
export function pcm16Window(ctx: BaseAudioContext, pcm: Pcm16, from: number, frames: number): AudioBuffer | null {
  const n = Math.min(frames, pcm.length - from)
  if (n <= 0 || typeof ctx.createBuffer !== "function") return null
  const buffer = ctx.createBuffer(pcm.channels.length, n, pcm.sampleRate)
  pcm.channels.forEach((src, ch) => {
    const out = buffer.getChannelData(ch)
    for (let i = 0; i < n; i++) out[i] = src[from + i] / 32767
  })
  return buffer
}
