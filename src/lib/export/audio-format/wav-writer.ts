// AQU-2489 (Sam, Nov 9): a WAV written a chunk at a time.
//
// The WAV writers in `lib/audio/wav-encode.ts` make one shape (16-bit mono)
// from samples that are all in hand. This one makes any of the eight (16 or
// 24-bit, 44.1 or 48 kHz, mono or stereo) from samples that arrive in pieces,
// and holds only the piece it was just given: the header goes out first with
// its sizes unknown, the audio follows, and close() goes back and fills the
// sizes in.
//
// For 16-bit, 48 kHz, mono with no dither the bytes are identical to
// `encodeWavPcm16`, so switching an exporter over changes nothing a person
// could measure. wav-writer.test.ts holds that.

import { quantisePcm16 } from "@/lib/audio/wav-encode"
import { AudioFormatError } from "./errors"
import type { WavFileFormat } from "./formats"
import type { ByteSink, SinkBytes } from "./sink"

/** A RIFF size field is 32 bits and counts everything after itself. */
export const RIFF_SIZE_LIMIT = 0xffff_ffff

/** "RIFF" + size + "WAVE", then "fmt " + size + 16 bytes of format. */
const RIFF_AND_FMT_BYTES = 12 + 8 + 16
const CHUNK_HEAD_BYTES = 8

/** While the file is open the two sizes read "unknown". It is what a streaming
 *  writer is expected to leave, and readers (ours included: `wavLengthMs`)
 *  fall back to the file's real length for it, so an export cut off half-way
 *  is still a WAV that opens. */
const SIZE_NOT_KNOWN_YET = 0xffff_ffff

/** How 16-bit files are reduced from the float samples. */
export type WavDither = "none" | "tpdf"

export interface WavWriterOptions {
  /** A ready 602-byte `bext` payload (from `buildBextPayload` in
   *  `audio-bwf.ts`), written before the audio like `withBwfTimestamp` does. */
  bext?: Uint8Array
  /** 16-bit only. "none" (the default) rounds, exactly as every export has
   *  until now. "tpdf" adds the standard two-random-number dither first. */
  dither?: WavDither
  /** For tests: a lower ceiling than 4 GB, so the refusal can be reached
   *  without writing 4 GB. */
  riffSizeLimit?: number
}

function bytesPerFrame(format: WavFileFormat): number {
  return (format.bitDepth / 8) * format.channels
}

function headerBytes(hasBext: boolean, bextBytes: number): number {
  return RIFF_AND_FMT_BYTES + (hasBext ? CHUNK_HEAD_BYTES + bextBytes + (bextBytes % 2) : 0) + CHUNK_HEAD_BYTES
}

/**
 * The most frames a WAV of this format can hold before its 32-bit sizes run
 * out. An exporter that knows its length up front checks this before it
 * starts, so a person is told at once instead of after an hour of writing.
 * (The shortest ceiling, 24-bit 48 kHz stereo, is a little over four hours.)
 */
export function wavMaxFrames(format: WavFileFormat, options: { bextBytes?: number; riffSizeLimit?: number } = {}): number {
  const limit = options.riffSizeLimit ?? RIFF_SIZE_LIMIT
  const head = headerBytes(options.bextBytes != null, options.bextBytes ?? 0)
  const perFrame = bytesPerFrame(format)
  let frames = Math.floor((limit - (head - 8)) / perFrame)
  // An odd number of audio bytes (24-bit mono, odd frames) costs a pad byte.
  if (frames > 0 && (frames * perFrame) % 2 === 1 && head - 8 + frames * perFrame + 1 > limit) frames -= 1
  return Math.max(0, frames)
}

/**
 * Everything in the file before the audio: RIFF, `fmt `, the optional `bext`,
 * and the `data` chunk's own head. `dataBytes` is the audio's size, or null
 * while it is not known yet.
 */
export function wavHeader(format: WavFileFormat, dataBytes: number | null, bext?: Uint8Array): SinkBytes {
  const total = headerBytes(bext != null, bext?.byteLength ?? 0)
  const bytes = new Uint8Array(total)
  const view = new DataView(bytes.buffer)
  const tag = (at: number, text: string) => {
    for (let i = 0; i < 4; i += 1) view.setUint8(at + i, text.charCodeAt(i))
  }
  const blockAlign = bytesPerFrame(format)

  tag(0, "RIFF")
  view.setUint32(4, dataBytes == null ? SIZE_NOT_KNOWN_YET : total - 8 + dataBytes + (dataBytes % 2), true)
  tag(8, "WAVE")
  tag(12, "fmt ")
  view.setUint32(16, 16, true)
  // Plain PCM (format 1) for 24-bit too. It is what DAWs write for mono and
  // stereo, and what every reader in this repo expects (`readWavFormat`,
  // `trimWav`); the "extensible" header only earns its keep past two channels.
  view.setUint16(20, 1, true)
  view.setUint16(22, format.channels, true)
  view.setUint32(24, format.sampleRate, true)
  view.setUint32(28, format.sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, format.bitDepth, true)

  let at = RIFF_AND_FMT_BYTES
  if (bext) {
    tag(at, "bext")
    view.setUint32(at + 4, bext.byteLength, true)
    bytes.set(bext, at + CHUNK_HEAD_BYTES)
    at += CHUNK_HEAD_BYTES + bext.byteLength + (bext.byteLength % 2)
  }
  tag(at, "data")
  view.setUint32(at + 4, dataBytes ?? SIZE_NOT_KNOWN_YET, true)
  return bytes
}

/** Float sample → signed 24-bit, with the same shape as `quantisePcm16`:
 *  silence for a non-finite value, clamped, and full scale at ±1. */
function quantisePcm24(value: number): number {
  const s = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0
  return Math.round(s * (s < 0 ? 0x80_0000 : 0x7f_ffff))
}

/** A small seeded generator (mulberry32). Seeded, not `Math.random`, so the
 *  same audio always dithers to the same bytes: an export can be re-made and
 *  compared, and a file does not depend on how its chunks happened to fall. */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000
  }
}

export interface WavWriter {
  /**
   * Add audio. `streams` holds samples at the file's own rate: one array per
   * channel, or a single array, which a stereo file gets on both channels.
   */
  write(streams: readonly Float32Array[]): Promise<void>
  /** Finish the file: pad byte if owed, then the sizes. */
  close(): Promise<{ frames: number; byteLength: number }>
}

export async function openWavWriter(
  format: WavFileFormat,
  sink: ByteSink,
  options: WavWriterOptions = {},
): Promise<WavWriter> {
  const { bext } = options
  const limit = options.riffSizeLimit ?? RIFF_SIZE_LIMIT
  const head = headerBytes(bext != null, bext?.byteLength ?? 0)
  const perFrame = bytesPerFrame(format)
  const maxFrames = wavMaxFrames(format, { bextBytes: bext?.byteLength, riffSizeLimit: limit })
  // One generator per channel, each used in sample order, so what a sample
  // gets does not depend on how the audio was cut into chunks.
  const dither =
    options.dither === "tpdf" && format.bitDepth === 16 ? [seededRandom(0x2489), seededRandom(0x9e37_79b9)] : null

  let frames = 0
  let closed = false

  await sink.write(wavHeader(format, null, bext))

  /** One 16-bit value. Dither is one LSB of triangular noise added before the
   *  rounding, which turns the rounding error from distortion that follows the
   *  signal into a steady, very quiet hiss. */
  const to16 = (value: number, random: (() => number) | null): number => {
    if (!random) return quantisePcm16(value)
    const s = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0
    const dithered = Math.round(s * (s < 0 ? 0x8000 : 0x7fff) + random() - random())
    return Math.max(-0x8000, Math.min(0x7fff, dithered))
  }

  return {
    async write(streams) {
      if (closed) throw new AudioFormatError("bad-input", "audio-format: write after close")
      if (streams.length !== 1 && streams.length !== format.channels) {
        throw new AudioFormatError(
          "bad-input",
          `audio-format: a ${format.channels}-channel WAV was given ${streams.length} channels`,
        )
      }
      const count = streams[0]!.length
      for (const s of streams) {
        if (s.length !== count) throw new AudioFormatError("bad-input", "audio-format: channels differ in length")
      }
      if (count === 0) return
      if (frames + count > maxFrames) {
        // Refused before a byte of this chunk is written, so the file is still
        // whole up to here: THIS writer's close() would finish it as a valid,
        // shorter WAV. AQU-2489 (review, Nov 9): that is not what an exporter
        // gets. `openAudioEncoder` fails the file on any refused write and
        // will not close it, so there the file is to be discarded (see
        // `maxAudioSeconds`, which is how an exporter avoids getting here).
        throw new AudioFormatError(
          "too-large",
          `audio-format: a WAV cannot be larger than 4 GB; this format holds at most ${maxFrames} frames`,
        )
      }

      const bytes = new Uint8Array(count * perFrame)
      const view = new DataView(bytes.buffer)
      const channels = format.channels
      // One stream into a stereo file is written once and copied across, so
      // both channels are the same bytes (dither included): true dual mono.
      const copyAcross = streams.length === 1 && channels === 2
      if (format.bitDepth === 16) {
        for (let c = 0; c < streams.length; c += 1) {
          const samples = streams[c]!
          const random = dither ? dither[c]! : null
          let at = c * 2
          for (let i = 0; i < count; i += 1) {
            const v = to16(samples[i]!, random)
            view.setInt16(at, v, true)
            if (copyAcross) view.setInt16(at + 2, v, true)
            at += perFrame
          }
        }
      } else {
        for (let c = 0; c < streams.length; c += 1) {
          const samples = streams[c]!
          let at = c * 3
          for (let i = 0; i < count; i += 1) {
            const v = quantisePcm24(samples[i]!)
            bytes[at] = v & 0xff
            bytes[at + 1] = (v >> 8) & 0xff
            bytes[at + 2] = (v >> 16) & 0xff
            if (copyAcross) {
              bytes[at + 3] = bytes[at]!
              bytes[at + 4] = bytes[at + 1]!
              bytes[at + 5] = bytes[at + 2]!
            }
            at += perFrame
          }
        }
      }
      frames += count
      await sink.write(bytes)
    },

    async close() {
      if (closed) throw new AudioFormatError("bad-input", "audio-format: closed twice")
      closed = true
      const dataBytes = frames * perFrame
      // Chunks are word-aligned: an odd number of audio bytes owes a pad byte
      // that the RIFF size counts and the data size does not.
      if (dataBytes % 2 === 1) await sink.write(new Uint8Array(1))
      await sink.patch(0, wavHeader(format, dataBytes, bext))
      return { frames, byteLength: head + dataBytes + (dataBytes % 2) }
    },
  }
}
