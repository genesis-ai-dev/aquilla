// AQU-2489 (Sam, Nov 9): an MP3 written with LAME, which ships with the app.
//
// WHY MP3, AND WHY THIS WAY. No browser can write MP3 itself (WebCodecs has
// no MP3 encoder anywhere), and M4A, which uses the browser's own AAC
// encoder, cannot be written in Firefox, in Chrome or Edge on Linux and
// ChromeOS, on a Windows "N" edition, or in Safari before 26. Sam decided
// (Nov 9) to ship an encoder so that one small format can be written in
// every browser, and MP3 is the one everyone can open. The encoder is LAME,
// under the LGPL; how it is kept separate and replaceable is in mp3-lame.ts
// and THIRD-PARTY-NOTICES.
//
// So MP3 works everywhere WebAssembly does, which is every browser the app
// supports, short of one that has it switched off. M4A works only where the
// browser has an AAC encoder.
//
// It runs on the page, not in a Worker, like the rest of this module: the
// caller's loop in encoder.ts hands it at most a third of a second of audio
// at a time and steps aside every 50 ms, so Cancel lands. Measured on the
// development Mac, LAME takes 0.4 s for a minute of 64 kbit/s mono and 0.8 s
// for a minute of 128 kbit/s stereo (about 1.5 and 3 minutes for a 3.5-hour
// mix). Its memory is the same for a minute or for four hours: LAME works in
// a fixed 16 MB, and this keeps only counts and one batch of bytes.

import { AudioFormatError } from "./errors"
import type { Mp3FileFormat } from "./formats"
import {
  MP3_FRAME_SAMPLES,
  MP3_SIZE_LIMIT,
  createMp3FrameCounter,
  crc16,
  id3v2TitleTag,
  mp3FrameBytes,
  mp3InfoFrame,
  mp3InfoFrameBytes,
  type Mp3Stream,
} from "./mp3-file"
import { LAME_ENCODER_DELAY, loadLame, openLameEncoder, type LameEncoder } from "./mp3-lame"
import type { ByteSink, SinkBytes } from "./sink"
import { cannotWriteMessage, type WriteSupport } from "./support-reasons"

/** The constant bit rates an MP3 can be written at, kbit/s: MPEG-1's, from
 *  64 up. Lower ones are left out because their frames are too small for the
 *  Info frame to share the audio's rate, and they are no use for these mixes. */
export const MP3_KBPS = [64, 80, 96, 112, 128, 160, 192, 224, 256, 320] as const

/** Samples LAME is given at a time, however much a caller hands over: its
 *  working buffers are sized by this, so they never grow with the file. */
const LAME_BLOCK_FRAMES = 16_384

/** LAME's bytes are gathered into pieces this size before going to the sink
 *  (about 16 s of 128 kbit/s), so a long file is hundreds of writes, not tens
 *  of thousands. */
const WRITE_BATCH_BYTES = 256 * 1024

/** Room kept for the title tag when working out the longest file: a title of
 *  up to 32,000 characters. */
const TAG_ROOM_BYTES = 64 * 1024

/** The most samples of padding LAME adds at the end, with room to spare
 *  (measured: 576 to 1,727). */
const MAX_PADDING_SAMPLES = 2048

/** An 8-byte WebAssembly module that does nothing: the smallest one a
 *  browser will compile. */
const EMPTY_WASM_MODULE = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])

/**
 * Can this browser write MP3? It can wherever it can run WebAssembly, so the
 * question asked is exactly that: is WebAssembly there, and will the page let
 * it compile something. The answer is no where it has been switched off, as
 * Apple's Lockdown Mode does ("no-webassembly"), or where it is there but a
 * security policy forbids compiling it ("webassembly-blocked": the page's or
 * the app's own policy, not the browser; AQU-2489 review finding 1, the
 * desktop app's policy did exactly this). Never throws.
 */
export function mp3WriteSupport(): WriteSupport {
  const wasm = (globalThis as { WebAssembly?: typeof WebAssembly }).WebAssembly
  if (typeof wasm !== "object" || wasm === null || typeof wasm.Module !== "function") {
    return { canWrite: false, reason: "no-webassembly" }
  }
  try {
    new wasm.Module(EMPTY_WASM_MODULE)
    return { canWrite: true }
  } catch {
    return { canWrite: false, reason: "webassembly-blocked" }
  }
}

/**
 * AQU-2489 (review finding 4, Nov 9): can an MP3 be written RIGHT NOW? The
 * same question as mp3WriteSupport(), and then the encoder is loaded (once a
 * page; about 133 KB), so an exporter asking before it reads any recording
 * learns at once if it cannot, and the export then opens with nothing more
 * to fetch. "encoder-unavailable" when the load fails; asked again, it tries
 * again. Never throws.
 */
export async function prepareMp3(): Promise<WriteSupport> {
  const support = mp3WriteSupport()
  if (!support.canWrite) return support
  try {
    await loadLame()
    return { canWrite: true }
  } catch {
    return { canWrite: false, reason: "encoder-unavailable" }
  }
}

function encodeFailedToStart(error: unknown): AudioFormatError {
  return new AudioFormatError(
    "encode-failed",
    `audio-format: the MP3 encoder could not be started: ${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  )
}

/** The longest MP3 of this format, in seconds. Exact for a constant bit
 *  rate, allowing for the title tag and the encoder's lead-in and padding. */
export function mp3MaxSeconds(format: Mp3FileFormat, sizeLimit = MP3_SIZE_LIMIT): number {
  const stream = mp3Stream(format)
  const room = sizeLimit - TAG_ROOM_BYTES - mp3InfoFrameBytes(stream)
  // Every frame counted as a padded one, so the answer never overstates.
  const frames = Math.floor(room / mp3FrameBytes(stream.kbps, stream.sampleRate, 1))
  return Math.max(0, frames * MP3_FRAME_SAMPLES - LAME_ENCODER_DELAY - MAX_PADDING_SAMPLES) / stream.sampleRate
}

function mp3Stream(format: Mp3FileFormat): Mp3Stream {
  return { sampleRate: format.sampleRate, channels: format.channels, kbps: format.bitrate / 1000 }
}

export interface Mp3WriterOptions {
  /** The title for the file's ID3 tag: the export's name. None, no tag. */
  title?: string
  /** For tests: a lower ceiling than 4 GB. */
  sizeLimit?: number
}

export interface Mp3Writer {
  /** Add audio at the file's own rate: one array per channel, or a single
   *  array, which a stereo file gets on both channels. */
  write(streams: readonly Float32Array[]): Promise<void>
  close(): Promise<{ frames: number; byteLength: number }>
  /** Give up: let go of the encoder. The file is not finished. */
  abort(): void
}

export async function openMp3Writer(format: Mp3FileFormat, sink: ByteSink, options: Mp3WriterOptions = {}): Promise<Mp3Writer> {
  const support = mp3WriteSupport()
  if (!support.canWrite) throw new AudioFormatError("cannot-write", cannotWriteMessage(support.reason))
  const stream = mp3Stream(format)
  if (!(MP3_KBPS as readonly number[]).includes(stream.kbps) || (format.sampleRate !== 44100 && format.sampleRate !== 48000)) {
    throw new AudioFormatError(
      "bad-input",
      `audio-format: an MP3 is written at 44.1 or 48 kHz and ${MP3_KBPS.join(", ")} kbit/s, not ${format.sampleRate} Hz and ${format.bitrate} bit/s`,
    )
  }
  const limit = options.sizeLimit ?? MP3_SIZE_LIMIT

  // Loaded before a byte is written: a browser that cannot get the encoder
  // (offline, and it never fetched it) is told so with nothing on the sink.
  // AQU-2489 (review finding 4, Nov 9): its own code and plain sentence; it
  // used to say "encode-failed", as if the encoder had stopped part-way.
  try {
    await loadLame()
  } catch (error) {
    throw new AudioFormatError("cannot-load", cannotWriteMessage("encoder-unavailable"), { cause: error })
  }
  let lame: LameEncoder | null
  try {
    lame = await openLameEncoder({ sampleRate: format.sampleRate, channels: format.channels, kbps: stream.kbps })
  } catch (error) {
    throw encodeFailedToStart(error)
  }

  const tag = options.title == null ? null : id3v2TitleTag(options.title)
  const infoAt = tag?.byteLength ?? 0
  const infoBytes = mp3InfoFrameBytes(stream)
  const head = new Uint8Array(infoAt + infoBytes)
  if (tag) head.set(tag)
  head.set(mp3InfoFrame(stream, null), infoAt)
  await sink.write(head)

  const counter = createMp3FrameCounter(stream)
  let byteLength = head.byteLength
  let audioBytes = 0
  let musicCrc = 0
  let samples = 0
  let ended = false
  let batch: SinkBytes[] = []
  let batchBytes = 0

  const encodeFailed = (error: unknown): AudioFormatError =>
    error instanceof AudioFormatError
      ? error
      : new AudioFormatError("encode-failed", `audio-format: the MP3 encoder failed: ${error instanceof Error ? error.message : String(error)}`, {
          cause: error,
        })

  const flushBatch = async (): Promise<void> => {
    if (batchBytes === 0) return
    const out = new Uint8Array(batchBytes)
    let at = 0
    for (const part of batch) {
      out.set(part, at)
      at += part.byteLength
    }
    batch = []
    batchBytes = 0
    await sink.write(out)
  }

  /** Take what LAME just returned. It is a view into LAME's memory, so it is
   *  copied before anything else is asked of the encoder. */
  const take = async (lameBytes: Uint8Array): Promise<void> => {
    if (lameBytes.byteLength === 0) return
    if (byteLength + lameBytes.byteLength > limit) {
      throw new AudioFormatError("too-large", `audio-format: an MP3 cannot be larger than 4 GB; this one would pass ${limit} bytes`)
    }
    const bytes = lameBytes.slice()
    counter.push(bytes)
    musicCrc = crc16(bytes, musicCrc)
    byteLength += bytes.byteLength
    audioBytes += bytes.byteLength
    batch.push(bytes)
    batchBytes += bytes.byteLength
    if (batchBytes >= WRITE_BATCH_BYTES) await flushBatch()
  }

  const release = (): void => {
    ended = true
    // LAME's own working memory is freed now; the instance goes when nothing
    // holds it.
    lame?.release()
    lame = null
    batch = []
    batchBytes = 0
  }

  return {
    async write(streams) {
      if (ended || !lame) throw new AudioFormatError("bad-input", "audio-format: write after close")
      if (streams.length !== 1 && streams.length !== format.channels) {
        throw new AudioFormatError("bad-input", `audio-format: a ${format.channels}-channel MP3 was given ${streams.length} channels`)
      }
      const count = streams[0]!.length
      for (const s of streams) {
        if (s.length !== count) throw new AudioFormatError("bad-input", "audio-format: channels differ in length")
      }
      for (let from = 0; from < count; from += LAME_BLOCK_FRAMES) {
        // abort() while this write waited on the sink: stop, and never call
        // the encoder that was let go.
        if (!lame) throw new AudioFormatError("bad-input", "audio-format: the file was given up while a write was going")
        const to = Math.min(count, from + LAME_BLOCK_FRAMES)
        const block = streams.map((s) => s.subarray(from, to))
        // One stream into a stereo file: the same samples on both sides.
        const input = block.length === format.channels ? block : [block[0]!, block[0]!]
        let out: Uint8Array
        try {
          out = lame.encode(input)
        } catch (error) {
          throw encodeFailed(error)
        }
        samples += to - from
        await take(out)
      }
    },

    async close() {
      if (ended || !lame) throw new AudioFormatError("bad-input", "audio-format: closed twice")
      let tail: Uint8Array
      try {
        tail = lame.finalize()
      } catch (error) {
        throw encodeFailed(error)
      }
      await take(tail)
      await flushBatch()
      if (!counter.atFrameEnd) {
        throw new AudioFormatError("encode-failed", "audio-format: the MP3 encoder's output ended part-way through a frame")
      }
      const frames = counter.frames
      // frames × 1152 = lead-in + the mix + padding. LAME always hands back
      // at least one frame, even for no audio at all.
      const padding = frames * MP3_FRAME_SAMPLES - LAME_ENCODER_DELAY - samples
      const encoderDelay = frames === 0 ? 0 : LAME_ENCODER_DELAY
      const info = mp3InfoFrame(stream, {
        frames,
        bytes: infoBytes + audioBytes,
        encoderDelay,
        padding: frames === 0 ? 0 : padding,
        musicCrc,
        modeByte: counter.modeByte,
      })
      release()
      await sink.patch(infoAt, info)
      return { frames: samples, byteLength }
    },

    abort() {
      release()
    },
  }
}
