// AQU-2489 (Sam, Nov 9): an M4A written with the browser's own AAC encoder.
//
// WHY M4A AND NOT MP3. No browser can write MP3: WebCodecs has no MP3 encoder
// anywhere (MDN's codec table lists 0%). The only way to make one is to ship
// LAME, and LAME is LGPL; every package that goes into the app's bundle today
// is MIT/Apache/BSD-style, so that would be a first, for a format with no
// advantage on a phone. AAC, on the other hand, is already inside Chrome and
// Edge (on Windows, macOS and Android) and Safari 26 (Mac, iPhone, iPad): the
// encoder is the operating system's, so it costs the bundle nothing, is fast,
// and is licensed by whoever shipped the browser.
//
// WHERE IT CANNOT BE WRITTEN. Firefox has no AAC encoder on any system (and
// Firefox for Android no audio encoder at all), no browser has one on desktop
// Linux or ChromeOS, Windows "N" editions ship without the system's media
// codecs so Chrome and Edge have none there, and Safari before 26 has no
// audio encoder at all. There is no fallback for those on purpose (a bundled
// AAC encoder is the same licence question as LAME, plus AAC's patents). The
// check below asks the browser itself, and a browser that cannot is told so
// before a byte is written.
//
// AQU-2489 (review, Nov 9): the table above was checked against the browsers'
// own source and corrected (Chrome on Android can; Windows "N" cannot). Two
// more things the review found about the encoders that CAN:
//   - On Windows the system's encoder takes only four bit rates: 96, 128, 160
//     and 192 kbit/s. The two in formats.ts (96 mono, 128 stereo) are on the
//     list; a new one has to be too.
//   - Safari's encoder describes its audio wrongly (WebKit bug 302253) and
//     no encoder is trusted on that: see `usableAacConfig` in m4a-muxer.ts.

import { AudioFormatError } from "./errors"
import type { M4aFileFormat } from "./formats"
import { AAC_FRAME_SAMPLES, M4A_SIZE_LIMIT, openM4aMuxer, type M4aAudioTiming } from "./m4a-muxer"
import type { ByteSink } from "./sink"

/** The two WebCodecs classes this uses. Passed in by tests; the browser's own
 *  otherwise. */
export interface AudioCodecs {
  AudioEncoder: typeof AudioEncoder
  AudioData: typeof AudioData
}

/** This browser's audio encoder, or null when it has none (Safari before 26,
 *  Firefox for Android, Node). */
export function browserAudioCodecs(): AudioCodecs | null {
  const g = globalThis as unknown as Partial<AudioCodecs>
  return typeof g.AudioEncoder === "function" && typeof g.AudioData === "function"
    ? { AudioEncoder: g.AudioEncoder, AudioData: g.AudioData }
    : null
}

export type CannotWriteReason =
  /** The browser has no audio encoder at all. */
  | "no-audio-encoder"
  /** It has one, but not for AAC (Firefox; any browser on desktop Linux or
   *  ChromeOS; Chrome and Edge on a Windows "N" edition). */
  | "no-aac-encoder"

export type WriteSupport = { canWrite: true } | { canWrite: false; reason: CannotWriteReason }

/** "mp4a.40.2" is AAC-LC, the plain kind every player has. */
function encoderConfig(format: M4aFileFormat): AudioEncoderConfig {
  return {
    codec: "mp4a.40.2",
    sampleRate: format.sampleRate,
    numberOfChannels: format.channels,
    bitrate: format.bitrate,
  }
}

/** Ask the browser whether it can write this M4A. Never throws. */
export async function m4aWriteSupport(
  format: M4aFileFormat,
  codecs: AudioCodecs | null = browserAudioCodecs(),
): Promise<WriteSupport> {
  if (!codecs) return { canWrite: false, reason: "no-audio-encoder" }
  try {
    const answer = await codecs.AudioEncoder.isConfigSupported(encoderConfig(format))
    return answer.supported === true ? { canWrite: true } : { canWrite: false, reason: "no-aac-encoder" }
  } catch {
    return { canWrite: false, reason: "no-aac-encoder" }
  }
}

/** Samples handed to the encoder at a time: a tenth of a second, as
 *  `opus-encode.ts` does. The encoder copies each piece, so this is what keeps
 *  its queue small. */
const ENCODE_BLOCK_SECONDS = 0.1

/** Pieces the encoder may have waiting before more are held back. */
const MAX_QUEUED = 16

/**
 * AQU-2489 (review, Nov 9): the lead-in ("priming") written into the file
 * when the encoder does not report its own: 2,112 samples, 44 ms at 48 kHz.
 *
 * It is the standard figure for AAC-LC: what Apple's encoder adds (the one
 * behind Safari, and behind Chrome and Edge on a Mac), and what Apple's
 * players assume of any M4A that says nothing, so with it stated every player
 * agrees with what Apple's already did. No browser reports the figure today
 * (WebCodecs has no field for it), so in practice this is what is used.
 *
 * Players do act on what is written (measured with Apple's reader: the same
 * frames stated as 1,024 come out 1,088 samples late, stated as 2,112 exactly
 * in place), so the figure has to be the encoder's real one.
 *
 * NOT MEASURED: the encoders behind Chrome and Edge on Windows and on
 * Android. If theirs is shorter, a file made there starts that much into the
 * mix in every player (before this, only in Apple's). That needs a run in
 * those browsers; `audioTiming` below catches the one case that can be seen
 * from here, frames too few to hold 2,112.
 */
export const AAC_LC_STANDARD_PRIMING = 2112

export interface M4aWriter {
  /** Add audio at the file's own rate: one array per channel, or a single
   *  array, which a stereo file gets on both channels. */
  write(streams: readonly Float32Array[]): Promise<void>
  close(): Promise<{ frames: number; byteLength: number }>
  /** Give up: release the encoder. The file is not finished. */
  abort(): void
}

export async function openM4aWriter(
  format: M4aFileFormat,
  sink: ByteSink,
  options: { codecs?: AudioCodecs | null; sizeLimit?: number } = {},
): Promise<M4aWriter> {
  const codecs = options.codecs === undefined ? browserAudioCodecs() : options.codecs
  const support = await m4aWriteSupport(format, codecs)
  if (!codecs || !support.canWrite) {
    throw new AudioFormatError("cannot-write", "audio-format: this browser cannot write M4A (AAC) files")
  }

  const muxer = await openM4aMuxer(sink, format, { sizeLimit: options.sizeLimit ?? M4A_SIZE_LIMIT })
  let failure: AudioFormatError | null = null
  let frames = 0
  let ended = false
  /** Frames the encoder has handed back and the muxer has taken. */
  let encodedFrames = 0
  let seenFirstChunk = false
  /** The lead-in the encoder itself reported, in samples, if it did. */
  let reportedPriming: number | null = null

  /**
   * AQU-2489 (review, Nov 9): where the real audio sits among the frames.
   *
   * The lead-in is the encoder's own figure when it gives one. The only way a
   * WebCodecs encoder can is by stamping its first frame before time zero, so
   * that is what is read. Otherwise it is the standard 2,112 samples.
   *
   * Either way it has to FIT: the frames must hold the lead-in and the whole
   * mix. If they do not, the encoder's real lead-in is shorter than the
   * figure, and using the figure would cut real audio off the start; it is
   * lowered to the whole frames that do fit (encoders that are not Apple's
   * mostly lead in by whole frames). An encoder with no lead-in at all, like
   * the tests' stand-in, comes out as 0.
   */
  const audioTiming = (): M4aAudioTiming => {
    const room = encodedFrames * AAC_FRAME_SAMPLES - frames
    let primingSamples = reportedPriming ?? AAC_LC_STANDARD_PRIMING
    if (primingSamples > room) primingSamples = Math.max(0, Math.floor(room / AAC_FRAME_SAMPLES)) * AAC_FRAME_SAMPLES
    return { audioSamples: frames, primingSamples }
  }

  const fail = (error: unknown): void => {
    if (failure) return
    failure =
      error instanceof AudioFormatError
        ? error
        : new AudioFormatError(
            "encode-failed",
            `audio-format: the browser's AAC encoder failed: ${error instanceof Error ? error.message : String(error)}`,
          )
  }

  const encoder = new codecs.AudioEncoder({
    output: (chunk, metadata) => {
      // Runs outside any caller's stack, so nothing may escape it: a refusal
      // here (the size limit) is kept and thrown from the next write or close.
      // AQU-2489 (review, Nov 9): and nothing is added once the file has been
      // given up: a frame that arrives after abort() is dropped.
      if (failure || ended) return
      // AQU-2489 (review, Nov 9): the description is offered to the muxer,
      // which checks it and only uses it if it is right for this file.
      // Safari's is not (a 39-byte wrapper, WebKit bug 302253); an encoder
      // that gives none, or gives it late, is fine either way.
      const description = metadata?.decoderConfig?.description
      if (description) {
        muxer.setDecoderConfig(
          ArrayBuffer.isView(description)
            ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
            : new Uint8Array(description),
        )
      }
      if (!seenFirstChunk) {
        seenFirstChunk = true
        // A first frame stamped before zero is the encoder saying how much
        // lead-in it put in front of the audio.
        const stamp = (chunk as { timestamp?: number }).timestamp
        if (typeof stamp === "number" && stamp < 0) {
          reportedPriming = Math.round((-stamp * format.sampleRate) / 1_000_000)
        }
      }
      const frame = new Uint8Array(chunk.byteLength)
      chunk.copyTo(frame)
      if (frame.byteLength === 0) return
      try {
        muxer.addFrame(frame)
        encodedFrames += 1
      } catch (error) {
        fail(error)
      }
    },
    error: fail,
  })
  encoder.configure(encoderConfig(format))

  const blockFrames = Math.max(1, Math.round(format.sampleRate * ENCODE_BLOCK_SECONDS))

  /** Wait until the encoder has worked through some of what it was given. */
  const encoderHasRoom = async (): Promise<void> => {
    while (!failure && !ended && encoder.encodeQueueSize > MAX_QUEUED) {
      await new Promise<void>((resolve) => {
        // Whichever comes first: the encoder says it took one, or a short
        // wait, so a missed event can never stall an export.
        const timer = setTimeout(done, 50)
        function done() {
          clearTimeout(timer)
          encoder.removeEventListener("dequeue", done)
          resolve()
        }
        encoder.addEventListener("dequeue", done)
      })
    }
  }

  const stop = (): void => {
    ended = true
    if (encoder.state !== "closed") encoder.close()
  }

  return {
    async write(streams) {
      if (ended) throw new AudioFormatError("bad-input", "audio-format: write after close")
      if (failure) throw failure
      if (streams.length !== 1 && streams.length !== format.channels) {
        throw new AudioFormatError(
          "bad-input",
          `audio-format: a ${format.channels}-channel M4A was given ${streams.length} channels`,
        )
      }
      const count = streams[0]!.length
      for (const s of streams) {
        if (s.length !== count) throw new AudioFormatError("bad-input", "audio-format: channels differ in length")
      }

      for (let from = 0; from < count; from += blockFrames) {
        // AQU-2489 (review, Nov 9): abort() while this write is going stops it
        // at the next tenth of a second, before the closed encoder is handed
        // anything more.
        if (ended) throw new AudioFormatError("bad-input", "audio-format: the file was given up while a write was going")
        const length = Math.min(blockFrames, count - from)
        // "Planar": the whole of channel 1, then the whole of channel 2.
        const planes = new Float32Array(length * format.channels)
        for (let c = 0; c < format.channels; c += 1) {
          planes.set((streams[c] ?? streams[0]!).subarray(from, from + length), c * length)
        }
        try {
          const data = new codecs.AudioData({
            format: "f32-planar",
            sampleRate: format.sampleRate,
            numberOfFrames: length,
            numberOfChannels: format.channels,
            timestamp: Math.round((frames / format.sampleRate) * 1_000_000),
            data: planes,
          })
          encoder.encode(data)
          data.close()
        } catch (error) {
          fail(error)
        }
        if (failure) throw failure
        frames += length
        await encoderHasRoom()
        await muxer.settled()
      }
      if (failure) throw failure
    },

    async close() {
      if (ended) throw new AudioFormatError("bad-input", "audio-format: closed twice")
      if (failure) {
        stop()
        throw failure
      }
      try {
        await encoder.flush()
      } catch (error) {
        fail(error)
      }
      stop()
      if (failure) throw failure
      const { byteLength } = await muxer.close(audioTiming())
      return { frames, byteLength }
    },

    abort() {
      stop()
    },
  }
}
