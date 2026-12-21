// AQU-2489 (Sam, Nov 9): one way to write an audio file, whatever the format.
//
//   const file = await openAudioEncoder("wav-24-44k-stereo", sink)
//   for (const chunk of mix) await file.write([chunk])   // 48 kHz mono floats
//   const { durationSeconds } = await file.close()
//
// The caller hands over the audio the app already has (mono, 48 kHz, in pieces
// of any size) and this does whatever the chosen format needs on the way to
// the sink: the mono signal onto both channels of a stereo file, 48 kHz down
// to 44.1, floats to 16 or 24-bit, into the browser's AAC encoder, or into
// LAME for an MP3. Nothing here ever holds more than the piece in hand, so the
// length of the mix does not matter.

import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { buildBextPayload } from "@/lib/export/audio-bwf"
import { AudioFormatError } from "./errors"
import { resolveAudioFormat, type AudioFileFormat } from "./formats"
import { AAC_FRAME_SAMPLES, M4A_SIZE_LIMIT } from "./m4a-muxer"
import { openM4aWriter, type AudioCodecs } from "./m4a-writer"
import { mp3MaxSeconds, openMp3Writer } from "./mp3-writer"
import { createResampler, resampledLength, type StreamResampler } from "./resample"
import type { ByteSink } from "./sink"
import { openWavWriter, wavMaxFrames, type WavDither } from "./wav-writer"

/** Where on the timeline the file starts, for a broadcast-wave stamp. The
 *  same fields as `BextInfo` in `audio-bwf.ts`, but the position is given in
 *  seconds: the stamp counts samples of the FILE, and a 44.1 kHz file of a
 *  48 kHz timeline must not be stamped in 48 kHz samples. */
export interface BroadcastStamp {
  description: string
  originator: string
  originatorRef: string
  timelineStartSeconds: number
}

export interface AudioEncoderOptions {
  /** The rate of the samples given to write(). 48 kHz, the app's decode rate,
   *  unless said otherwise. */
  inputSampleRate?: number
  /** WAV only: stamp the file with its place on the timeline. */
  broadcastStamp?: BroadcastStamp
  /** WAV 16-bit only. Off unless asked for, so today's files do not change. */
  dither?: WavDither
  /** MP3 only: the title written into the file's ID3 tag, the export's name.
   *  Left out, the file has no tag. (A WAV has the broadcast stamp's
   *  description for text; an M4A is written with no tags.) */
  title?: string
  /** For tests: stand-ins for the browser's encoder, and a lower size limit. */
  codecs?: AudioCodecs | null
  sizeLimit?: number
}

export interface AudioFileResult {
  /** Frames of audio in the file, at the file's own rate. */
  frames: number
  durationSeconds: number
  /** The file's size. */
  byteLength: number
  /**
   * AQU-2489 (review finding 8, Nov 9): samples that were not numbers (NaN,
   * or infinite) and were written as silence, each on its own, counted per
   * channel. 0 for a clean mix; more is worth telling a person about (a
   * broken effect or a damaged recording upstream).
   */
  silencedSamples: number
}

/**
 * AQU-2489 (review finding 8, Nov 9): a sample that is not a number becomes
 * silence for that one sample, before any rate change or encoder, for every
 * format. The WAV writer already did this at 48 kHz, but at 44.1 the rate
 * converter spread one NaN over its whole filter (some 160 samples), and
 * LAME turned one into about 40 ms of dropout. The caller's array is never
 * changed: a block with a bad sample is copied first. Returns the block to
 * use and how many were silenced.
 */
function silenceNonFinite(block: Float32Array): { block: Float32Array; silenced: number } {
  let silenced = 0
  let out = block
  for (let i = 0; i < block.length; i += 1) {
    const v = block[i]!
    // NaN and the infinities are the only values for which v - v is not 0.
    if (v - v !== 0) {
      if (out === block) out = block.slice()
      out[i] = 0
      silenced += 1
    }
  }
  return { block: out, silenced }
}

export interface AudioFileEncoder {
  readonly format: AudioFileFormat
  /**
   * Add the next piece of audio: one Float32Array per channel, all the same
   * length, any length. One channel is the normal case (a stereo file gets it
   * on both sides); two are taken as left and right (a mono file gets their
   * average). The count must stay the same for the whole file. Wait for each
   * write before the next; the arrays are the caller's again once it resolves.
   * A write started before the last call finished fails the whole file (it,
   * the call in flight and close() all reject with "bad-input"): its audio
   * would be missing, and a short file must never pass as a finished one.
   */
  write(channels: readonly Float32Array[]): Promise<void>
  /** Finish the file. Nothing is valid on the sink until this resolves. */
  close(): Promise<AudioFileResult>
  /**
   * Give up after an error or a cancel. Releases the encoder (the browser's
   * AAC encoder, or LAME's memory for an MP3); the
   * bytes already on the sink are an unfinished file to throw away.
   *
   * AQU-2489 (review, Nov 9): a cancel sticks. Nothing more is sent to the
   * sink from the moment this is called (a sink write already under way
   * cannot be recalled). A write or close that is going stops within one
   * working block (a third of a second of audio) and rejects with the code
   * "aborted", as does every later write and close. Safe to call at any time
   * and more than once; after a finished close() it does nothing.
   */
  abort(): void
}

/** Samples worked on at a time, however large a piece the caller hands over. */
const BLOCK_FRAMES = 16_384

/**
 * AQU-2489 (review, Nov 9): every byte goes to the caller's sink through
 * this, so a sink that fails (a full disk, a storage quota, an unplugged
 * drive) reaches the exporter as "write-failed" with the sink's own error as
 * its cause, on both paths and at every stage: the first bytes, the audio,
 * and the sizes filled in at close. Before this it came up as the browser's
 * raw error with no code, which the Export window had no words for.
 */
function cancelledError(): AudioFormatError {
  return new AudioFormatError("aborted", "audio-format: the file was cancelled with abort(); what was written is not a finished file: discard it")
}

/** AQU-2489 (review, Nov 9): how long the writer works before it steps aside
 *  for the rest of the page. */
const YIELD_EVERY_MS = 50

const now = (): number => (typeof performance === "undefined" ? Date.now() : performance.now())

/**
 * AQU-2489 (review, Nov 9): let the page's other work run (a click on Cancel
 * above all). With a sink that never waits (the Blob sink) a write of a whole
 * mix is one unbroken run: the click that calls abort() could not even be
 * delivered until the last block was written. A message to ourselves, not a
 * timer: browsers slow timers in a background tab to one a second, which
 * would make a long export crawl whenever the tab is not in front.
 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel !== "function") {
      setTimeout(resolve, 0)
      return
    }
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })
}

function reportingSink(sink: ByteSink, cancelled: () => boolean): ByteSink {
  // AQU-2489 (review, Nov 9): and nothing passes once the file is cancelled.
  // Checked here, at the last step before the caller's sink, so it holds for
  // every writer and for bytes that were already queued behind a slow write.
  const refuseIfCancelled = (): void => {
    if (cancelled()) throw cancelledError()
  }
  const writeFailed = (error: unknown): AudioFormatError =>
    error instanceof AudioFormatError
      ? error
      : new AudioFormatError(
          "write-failed",
          `audio-format: the file could not be written: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
  return {
    async write(bytes) {
      refuseIfCancelled()
      try {
        await sink.write(bytes)
      } catch (error) {
        throw writeFailed(error)
      }
    },
    async patch(position, bytes) {
      refuseIfCancelled()
      try {
        await sink.patch(position, bytes)
      } catch (error) {
        throw writeFailed(error)
      }
    },
  }
}

/**
 * The longest file a format can hold, in seconds, so an exporter that knows
 * its length can refuse before it starts instead of an hour in. Exact for WAV
 * (the 4 GB limit of its size fields). For M4A it is the lower of 4 GB at the
 * stated bit rate and the roughly 24 hours its index can count; the encoder
 * decides the real size, so treat that one as approximate. For MP3 it is
 * exact: 4 GB at its constant bit rate (50 hours and more for everything on
 * offer).
 *
 * AQU-2489 (review, Nov 9): ASK THIS BEFORE STARTING. It is the only way to
 * keep a too-long export from being lost: a file that runs into the limit
 * while it is being written cannot be closed. The write that would cross it
 * rejects with "too-large", the file is failed from then on (close() refuses
 * it), and what is on the sink is an unfinished file whose sizes were never
 * filled in. Discard it; there is no shorter good file to keep. Compare the
 * planned length in seconds, at the file's own rate, with what this returns
 * (pass `broadcastStamp: true` if the WAV will carry one).
 */
export function maxAudioSeconds(format: AudioFileFormat | string, options: { broadcastStamp?: boolean } = {}): number {
  const f = resolveAudioFormat(format)
  if (f.container === "wav") {
    return wavMaxFrames(f, options.broadcastStamp ? { bextBytes: 602 } : {}) / f.sampleRate
  }
  // AQU-2489 (Sam, Nov 9): MP3 is a constant bit rate, so this is exact.
  if (f.container === "mp3") return mp3MaxSeconds(f)
  const byIndex = (Math.floor(M4A_SIZE_LIMIT / AAC_FRAME_SAMPLES) * AAC_FRAME_SAMPLES) / f.sampleRate
  const bySize = (M4A_SIZE_LIMIT * 8) / f.bitrate
  return Math.min(byIndex, bySize)
}

/**
 * Start writing an audio file to `sink`.
 *
 * Rejects with an `AudioFormatError` whose code is "cannot-write" when this
 * browser has no encoder for the format, or (MP3) "encode-failed" when the
 * app's encoder could not be loaded; nothing has been written then. From
 * here on, a sink that fails rejects with the code "write-failed".
 */
export async function openAudioEncoder(
  format: AudioFileFormat | string,
  target: ByteSink,
  options: AudioEncoderOptions = {},
): Promise<AudioFileEncoder> {
  const fileFormat = resolveAudioFormat(format)
  type State = "open" | "busy" | "closed" | "failed" | "aborted"
  let state: State = "open"
  // Read through a function wherever another call may have changed it while
  // this one was waiting: abort() and an overlapping write both do.
  const stateNow = (): State => state
  const sink = reportingSink(target, () => stateNow() === "aborted")
  const inputRate = options.inputSampleRate ?? TARGET_RATE
  const outputRate = fileFormat.sampleRate

  let writer: {
    write(streams: readonly Float32Array[]): Promise<void>
    close(): Promise<{ frames: number; byteLength: number }>
    abort?(): void
  }
  if (fileFormat.container === "wav") {
    const stamp = options.broadcastStamp
    writer = await openWavWriter(fileFormat, sink, {
      dither: options.dither,
      riffSizeLimit: options.sizeLimit,
      bext: stamp
        ? buildBextPayload({
            description: stamp.description,
            originator: stamp.originator,
            originatorRef: stamp.originatorRef,
            timeReferenceSamples: stamp.timelineStartSeconds * outputRate,
          })
        : undefined,
    })
  } else if (fileFormat.container === "mp3") {
    writer = await openMp3Writer(fileFormat, sink, { title: options.title, sizeLimit: options.sizeLimit })
  } else {
    writer = await openM4aWriter(fileFormat, sink, { codecs: options.codecs, sizeLimit: options.sizeLimit })
  }

  // Set by the first write: how many channels the caller is giving, and one
  // resampler for each stream that goes on to the file.
  let inputChannels = 0
  let resamplers: StreamResampler[] = []
  let inputFrames = 0
  let silencedSamples = 0
  let lastYield = now()

  const begin = (channels: number): void => {
    if (channels !== 1 && channels !== 2) {
      throw new AudioFormatError("bad-input", `audio-format: write() takes one or two channels, not ${channels}`)
    }
    inputChannels = channels
    // Two channels into a mono file are averaged BEFORE the rate change, so
    // only one stream is ever resampled; one channel into a stereo file is
    // resampled once and copied across by the writer.
    const streams = fileFormat.channels === 1 ? 1 : channels
    resamplers = Array.from({ length: streams }, () => createResampler(inputRate, outputRate))
  }

  /** The streams that go on to the file for this block: the input as it is,
   *  or the average of left and right for a mono file. */
  const toStreams = (block: readonly Float32Array[]): Float32Array[] => {
    if (block.length === 2 && fileFormat.channels === 1) {
      const left = block[0]!
      const right = block[1]!
      const mono = new Float32Array(left.length)
      for (let i = 0; i < mono.length; i += 1) mono[i] = (left[i]! + right[i]!) / 2
      return [mono]
    }
    return [...block]
  }

  const overlapped = (): AudioFormatError =>
    new AudioFormatError(
      "bad-input",
      "audio-format: write() called before the last call finished, so audio was dropped; the file cannot be finished: discard it",
    )

  /** Why a call that was going must stop: the file was cancelled or failed
   *  from outside while it waited. */
  const interrupted = (): AudioFormatError => (stateNow() === "aborted" ? cancelledError() : overlapped())

  /**
   * AQU-2489 (review, Nov 9): what every failed write or close does. The file
   * is finished with, and the browser's encoder is let go here, not left for
   * the caller's abort(): an exporter that only catches the error and shows
   * it used to keep one AAC encoder held for every failed export. After a
   * cancel the caller is told "aborted" whatever the call in flight tripped
   * over (a closed encoder, a stream the exporter had already closed).
   */
  const failWith = (error: unknown): unknown => {
    if (stateNow() === "aborted") return cancelledError()
    state = "failed"
    writer.abort?.()
    // AQU-2489 (review, Nov 9): the size limit, said in full. Through this
    // door a file that hits it cannot be closed, so the refusal must not
    // leave a caller thinking a shorter file can still be saved.
    if (error instanceof AudioFormatError && error.code === "too-large") {
      return new AudioFormatError(
        "too-large",
        `${error.message}. The file cannot be finished: discard it. Check the planned length against maxAudioSeconds() before starting.`,
        { cause: error },
      )
    }
    return error
  }

  return {
    format: fileFormat,

    async write(channels) {
      if (state === "busy") {
        // AQU-2489 (review, Nov 9): a write that arrives while another call is
        // still going was refused and nothing else: its audio was dropped, the
        // rest of the file carried on, and close() handed back a good, shorter
        // file. Now the overlap fails the file: this write, the call in
        // flight and close() all reject, so a missed `await` cannot ship an
        // export with part of its audio.
        state = "failed"
        throw overlapped()
      }
      if (state === "aborted") throw cancelledError()
      if (state !== "open") {
        throw new AudioFormatError(
          "bad-input",
          "audio-format: write after close or after an error; a file that failed cannot be finished: discard it",
        )
      }
      if (inputChannels === 0) begin(channels.length)
      if (channels.length !== inputChannels) {
        throw new AudioFormatError("bad-input", "audio-format: the number of channels changed part-way through a file")
      }
      const count = channels[0]!.length
      for (const c of channels) {
        if (c.length !== count) throw new AudioFormatError("bad-input", "audio-format: channels differ in length")
      }

      state = "busy"
      try {
        for (let from = 0; from < count; from += BLOCK_FRAMES) {
          // Looked at before every block: once the file has been cancelled or
          // failed from outside, no more of this chunk is worked on or sent.
          // (AQU-2489 review, Nov 9: abort() used to be noticed only by the
          // NEXT write, and this one set the state back to "open" when it
          // ended, so a cancelled file went on to be finished.)
          if (stateNow() !== "busy") throw interrupted()
          const to = Math.min(count, from + BLOCK_FRAMES)
          const streams = toStreams(
            channels.map((c) => {
              const { block, silenced } = silenceNonFinite(c.subarray(from, to))
              silencedSamples += silenced
              return block
            }),
          )
          const out = inputRate === outputRate ? streams : streams.map((s, i) => resamplers[i]!.process(s))
          if (out[0]!.length > 0) await writer.write(out)
          if (now() - lastYield >= YIELD_EVERY_MS) {
            await yieldToEventLoop()
            lastYield = now()
          }
        }
        if (stateNow() !== "busy") throw interrupted()
        inputFrames += count
        state = "open"
      } catch (error) {
        throw failWith(error)
      }
    },

    async close() {
      if (state === "aborted") throw cancelledError()
      if (state !== "open") {
        throw new AudioFormatError(
          "bad-input",
          "audio-format: close() on a file that is busy, closed or failed; a file that failed cannot be finished: discard it",
        )
      }
      state = "busy"
      try {
        if (inputRate !== outputRate && resamplers.length > 0) {
          const tail = resamplers.map((r) => r.flush())
          if (tail[0]!.length > 0) await writer.write(tail)
        }
        if (stateNow() !== "busy") throw interrupted()
        const { byteLength } = await writer.close()
        // A write that arrived while this was finishing was dropped, or the
        // file was cancelled: what is on the sink is not what the caller
        // meant, so it is not a success.
        if (stateNow() !== "busy") throw interrupted()
        state = "closed"
        const frames = resampledLength(inputFrames, inputRate, outputRate)
        return { frames, durationSeconds: frames / outputRate, byteLength, silencedSamples }
      } catch (error) {
        throw failWith(error)
      }
    },

    abort() {
      // A finished file stays finished; a failed one stays failed.
      if (state === "open" || state === "busy") state = "aborted"
      writer.abort?.()
    },
  }
}
