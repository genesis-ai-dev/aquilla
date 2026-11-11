// AQU-2488 / AQU-2489 (review, Nov 9): HOW EVERY EXPORTED AUDIO FILE IS
// WRITTEN. The writers (./write) mix in floating point and hand the samples to
// the format module (lib/export/audio-format) a few seconds at a time:
//
//   openAudioEncoder(format, sink) → write([chunk]) … → close()
//
// The sink is ./silence-sharing-sink, so no file is ever held in memory and a
// stem's silence costs nothing. The format is an argument: WAV, 16-bit,
// 48 kHz, mono unless the caller says otherwise, which writes exactly the
// bytes every export wrote before for the same samples.
//
//   - The broadcast-wave time stamp (where the file sits on the export's
//     clock) is written for WAV and simply absent for M4A, which has no field
//     for it; its place is in manifest.csv either way.
//   - "Stereo" is the same signal on both sides: every recording is decoded to
//     mono (decode-mono), and the encoder copies one channel across.
//   - A cancel reaches the encoder at any moment: its abort() is called the
//     instant the export's signal fires, and what was written is dropped.
//   - AQU-2488 / AQU-2489 (Nov 9, with sam/export-formats merged): an MP3 is
//     written the same way, fed in the same blocks (LAME never sees more than
//     the piece in hand), titled with the file's own name, and its encoder is
//     loaded before any recording is read (`prepareExportFormat`).

import {
  AudioFormatError,
  DEFAULT_AUDIO_FORMAT_ID,
  audioFileType,
  audioFormatName,
  maxAudioSeconds,
  openAudioEncoder,
  prepareAudioFormat,
  type AudioFileFormat,
  type BroadcastStamp,
} from "@/lib/export/audio-format"
import { cannotWriteMessage } from "@/lib/export/audio-format/support-reasons"
import { resolveAudioFormat } from "@/lib/export/audio-format/formats"
import type { AudioCodecs } from "@/lib/export/audio-format/m4a-writer"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { PeakGuard } from "./peak-guard"
import { silenceSharingSink } from "./silence-sink"

/** A format as the writers take it: one from the format module's list (by
 *  id, e.g. "wav-24-48k-stereo") or the format itself. */
export type ExportFormat = AudioFileFormat | string

/** Today's format, every export's until now: WAV, 16-bit, 48 kHz, mono. */
export const DEFAULT_EXPORT_FORMAT: ExportFormat = DEFAULT_AUDIO_FORMAT_ID

export function exportFormatOf(format: ExportFormat | undefined): AudioFileFormat {
  return resolveAudioFormat(format ?? DEFAULT_EXPORT_FORMAT)
}

/**
 * A file this export would write is longer than its format can hold. Raised
 * before anything is written, so a person is told at once rather than an hour
 * in (`maxAudioSeconds` is the format module's own figure).
 *
 * AQU-2488 (second review, Nov 9): and before anything is fetched whenever
 * the lengths already stored are enough to say so. The one case that fetches
 * first is a take nobody has measured: it is fetched and decoded to learn
 * its length, and the export is checked again before a byte is written
 * (lib/export/as-heard/run, `exportAsHeard`).
 */
export class ExportTooLongError extends Error {
  readonly seconds: number
  readonly maxSeconds: number
  readonly formatName: string
  constructor(seconds: number, maxSeconds: number, format: AudioFileFormat) {
    const hours = (s: number) => `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
    super(
      `This export would make a file ${hours(seconds)} long, and a ${audioFormatName(format)} file holds at most ` +
        `${hours(maxSeconds)}. Export fewer lines at a time.`,
    )
    this.name = "ExportTooLongError"
    this.seconds = seconds
    this.maxSeconds = maxSeconds
    this.formatName = audioFormatName(format)
  }
}

/**
 * AQU-2488 / AQU-2489 (second review, Nov 9): CAN THIS FORMAT BE WRITTEN, here
 * and now? Asked once per export, before any recording is read
 * (`exportAsHeard`), through the format module's `prepareAudioFormat`: for an
 * MP3 that also loads the encoder, so an MP3 export made offline (the encoder
 * never loaded in this page) is refused at once, with nothing read. Refused
 * plainly: the error's code is "cannot-load" when the encoder's file could
 * not be loaded and "cannot-write" otherwise, its message is the module's
 * plain sentence for the reason (`cannotWriteMessage`), and it carries the
 * reason and the format's short name for the Export window.
 */
export async function prepareExportFormat(
  format: AudioFileFormat,
  /** AQU-2488 (third review, Nov 10): the export's Cancel. Pressed while an
   *  MP3's encoder is still loading, the export stops at once rather than
   *  waiting for the load to end (the load goes on, for the next export). */
  opts: { codecs?: AudioCodecs | null; signal?: AbortSignal } = {},
): Promise<void> {
  const { signal } = opts
  if (signal?.aborted) throw abortReason(signal)
  const support = await untilAborted(prepareAudioFormat(format, opts.codecs), signal)
  if (!support.canWrite) {
    throw Object.assign(
      new AudioFormatError(support.reason === "encoder-unavailable" ? "cannot-load" : "cannot-write", cannotWriteMessage(support.reason)),
      { formatName: audioFormatName(format), shortName: audioFileType(format).shortName, reason: support.reason },
    )
  }
}

/**
 * Refuse plainly, before writing, an export the format cannot hold.
 * `longestSec` is the longest file the export will write; `stamped` says
 * whether its WAVs carry a time stamp (a little room).
 */
export function checkExportLength(format: AudioFileFormat, longestSec: number, opts: { stamped?: boolean } = {}): void {
  const max = maxAudioSeconds(format, { broadcastStamp: Boolean(opts.stamped) && format.container === "wav" })
  if (longestSec > max) throw new ExportTooLongError(longestSec, max, format)
}

function abortReason(signal: AbortSignal): unknown {
  return (signal.reason as unknown) ?? new DOMException("Aborted", "AbortError")
}

/** `work`, or the signal's reason the moment it fires, whichever is first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortReason(signal))
    signal.addEventListener("abort", onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort)
        resolve(value)
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort)
        reject(err)
      },
    )
  })
}

/**
 * AQU-2488 (Sam, Nov 10): A DAMAGED SAMPLE COSTS THAT ONE SAMPLE, in every
 * file kind. A sample that is not a number, or one more than 16 times full
 * scale (+24 dBFS), is damage, not sound: the app raises a take by 6 dB at
 * most, so a take at full scale reaches 2, and no file of speech sums its
 * takes to 16. It is written as silence and counted before anything measures
 * the file or guards it, so it neither ducks the sound around it nor decides
 * how far a file is turned down.
 */
export const DAMAGED_ABOVE = 16

/** `block` with each damaged sample silenced (a copy, when it has one), and how many there were. */
export function withoutDamage(block: Float32Array): { block: Float32Array; damaged: number } {
  let damaged = 0
  let out = block
  for (let i = 0; i < block.length; i++) {
    const v = block[i]
    // A NaN fails both.
    if (v <= DAMAGED_ABOVE && v >= -DAMAGED_ABOVE) continue
    if (out === block) out = block.slice()
    out[i] = 0
    damaged++
  }
  return { block: out, damaged }
}

/** AQU-2488 (third review, Nov 10): where a file was turned down. */
export interface LimitedStretches {
  /** The first stretches, in seconds of the file, in order. */
  first: { fromSec: number; toSec: number }[]
  /** How many stretches in all. */
  count: number
}

export interface EncodeArgs {
  format: AudioFileFormat
  /** Where the file sits on the export's clock. WAV only: an M4A gets none. */
  stamp?: BroadcastStamp
  /** AQU-2488 (review, Nov 9): put the file through Play's peak guard
   *  (./peak-guard) on its way to the encoder.
   *
   *  AQU-2488 (second review, Nov 9): "over-full-scale" leaves the file as it
   *  is unless its own sound would pass full scale: up to 6 ms before the
   *  first sample that would, it is handed on bit for bit; from there the
   *  guard works as for `true`. A stem, a one-voice chapter file and a raised
   *  Clip are guarded this way; a Mix, as Play is, always. AQU-2488 (third
   *  review, Nov 10): and once the gain is back at 1 after each such moment,
   *  the file is handed on bit for bit again (./peak-guard, `armAbove`). */
  limit?: boolean | "over-full-scale"
  /** Told where the guard turned the file down, in seconds from its start,
   *  when it did. AQU-2488 (third review, Nov 10): each stretch it turned
   *  down, from where to where (the first few, and how many in all), now
   *  that a guard working only above full scale lets go after each one. */
  onLimited?: (limited: LimitedStretches) => void
  /** AQU-2488 / AQU-2489 (Nov 9): the file's own name, as the person sees
   *  it, for a format that can carry a title (an MP3's ID3 tag). */
  title?: string
  /** Told how many damaged samples (`withoutDamage`) were written as
   *  silence, when there were any. */
  onSilenced?: (samples: number) => void
  signal?: AbortSignal
  /** For tests: stand-ins for the browser's AAC encoder. */
  codecs?: AudioCodecs | null
}

/**
 * Write one file. `render` hands the file's samples (48 kHz mono floats, any
 * size of piece) to `write`, awaiting each; nothing is kept here but the piece
 * in hand.
 */
export async function encodeAudioFile(
  args: EncodeArgs,
  render: (write: (chunk: Float32Array) => Promise<void>) => Promise<void>,
): Promise<Blob> {
  const { format, signal } = args
  if (signal?.aborted) throw abortReason(signal)
  const sink = silenceSharingSink()
  const encoder = await openAudioEncoder(format, sink, {
    ...(format.container === "wav" && args.stamp ? { broadcastStamp: args.stamp } : {}),
    ...(args.title && audioFileType(format).canWriteTitle ? { title: args.title } : {}),
    ...(args.codecs !== undefined ? { codecs: args.codecs } : {}),
  })
  // The export's Cancel reaches the encoder the moment it is pressed, even in
  // the middle of a long write.
  const onAbort = (): void => encoder.abort()
  signal?.addEventListener("abort", onAbort)
  const guard = args.limit ? new PeakGuard(TARGET_RATE, args.limit === "over-full-scale" ? { armAbove: 1 } : {}) : null
  let damaged = 0
  try {
    await render(async (chunk) => {
      if (signal?.aborted) throw abortReason(signal)
      const clean = withoutDamage(chunk)
      damaged += clean.damaged
      const out = guard ? guard.process(clean.block) : clean.block
      if (out.length > 0) await encoder.write([out])
    })
    if (signal?.aborted) throw abortReason(signal)
    const tail = guard?.flush()
    if (tail && tail.length > 0) await encoder.write([tail])
    const result = await encoder.close()
    if (guard && guard.stretchCount > 0) {
      args.onLimited?.({
        first: guard.stretches.map((st) => ({ fromSec: st.from / TARGET_RATE, toSec: st.to / TARGET_RATE })),
        count: guard.stretchCount,
      })
    }
    if (damaged + result.silencedSamples > 0) args.onSilenced?.(damaged + result.silencedSamples)
  } catch (err) {
    encoder.abort()
    // A cancel is a cancel, whatever the encoder was doing when it came.
    if (signal?.aborted) throw abortReason(signal)
    throw err
  } finally {
    signal?.removeEventListener("abort", onAbort)
  }
  return sink.toBlob(audioFileType(format).mimeType)
}
