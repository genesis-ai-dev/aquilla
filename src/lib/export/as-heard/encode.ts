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

/**
 * AQU-2488 (Sam, Nov 10): A FILE OF ONE VOICE THAT WOULD PASS FULL SCALE IS
 * TURNED DOWN WHOLE, by one amount, as Logic's "Overload Protection Only"
 * does. The amount is in dB, rounded UP to a tenth, so it is exactly what the
 * list says: a studio that adds it back has the recordings at their own
 * level, every take in the same balance. Its loudest sample then lands at
 * full scale or up to 0.1 dB under it. 0 when the file fits as it is.
 */
export function turnDownDb(peak: number): number {
  if (!(peak > 1)) return 0
  // (The slack keeps a float's rounding from adding a tenth.)
  return Math.max(1, Math.ceil(200 * Math.log10(peak) - 1e-9)) / 10
}

/**
 * AQU-2488 (fifth review, Nov 10): THE BROWSER RAN OUT OF ROOM: memory (an
 * array that could not be made) or the storage it keeps the export's pieces
 * in (a piece that can no longer be read back, a quota). Said in one plain
 * sentence, as the format module's "write-failed", not in the browser's own
 * words ("The requested file could not be read, typically due to permission
 * problems…").
 */
function outOfRoom(err: unknown): AudioFormatError | null {
  const ranOut = err instanceof RangeError || (err instanceof DOMException && (err.name === "NotReadableError" || err.name === "QuotaExceededError"))
  return ranOut
    ? new AudioFormatError("write-failed", "The browser ran out of memory or storage while writing the audio, so the export stopped.", { cause: err })
    : null
}

export interface EncodeArgs {
  format: AudioFileFormat
  /** Where the file sits on the export's clock. WAV only: an M4A gets none. */
  stamp?: BroadcastStamp
  /**
   * AQU-2488 (Sam, Nov 10): how its level is kept under full scale.
   *   "guard": through Play's peak guard (./peak-guard), as Play's own mix
   *            is. A Mix.
   *   "fit":   the recordings, untouched, unless the file would pass full
   *            scale; then the whole file is turned down by `turnDownDb` of
   *            its loudest sample (`onTurnedDown`). A file of one voice: a
   *            stem, a one-voice chapter file, a Clip.
   */
  level: "guard" | "fit"
  /** Told how far a "fit" file was turned down, in dB, when it was. */
  onTurnedDown?: (db: number) => void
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
 *
 * AQU-2488 (fifth review, Nov 10): A "FIT" FILE IS WRITTEN ONCE, AS IT IS, its
 * loudest sample found on the way. Most never pass full scale, and are done:
 * one pass, nothing held but the file. Only one that passes it is written
 * again, turned down (`turnDownDb`): `render` is then called a second time,
 * with `again` true, and hands over the same samples. The first file is let
 * go the moment a sample passes full scale; the rest of that pass only
 * measures.
 */
export async function encodeAudioFile(
  args: EncodeArgs,
  render: (write: (chunk: Float32Array) => Promise<void>, again: boolean) => Promise<void>,
): Promise<Blob> {
  if (args.signal?.aborted) throw abortReason(args.signal)
  try {
    const first = await writeOnce(args, 0, render)
    if (first.blob) return first.blob
    const db = turnDownDb(first.peak)
    const second = await writeOnce(args, db, render)
    args.onTurnedDown?.(db)
    return second.blob!
  } catch (err) {
    throw outOfRoom(err) ?? err
  }
}

/** One pass of `encodeAudioFile`: the file turned down by `db`, or, for a
 *  "fit" file written as it is that passes full scale, no file (null) and
 *  its loudest sample. */
async function writeOnce(
  args: EncodeArgs,
  db: number,
  render: (write: (chunk: Float32Array) => Promise<void>, again: boolean) => Promise<void>,
): Promise<{ blob: Blob | null; peak: number }> {
  const { format, signal } = args
  const scale = 10 ** (-db / 20)
  const measuring = args.level === "fit" && db === 0
  const sink = silenceSharingSink()
  let encoder: Awaited<ReturnType<typeof openAudioEncoder>> | null = await openAudioEncoder(format, sink, {
    ...(format.container === "wav" && args.stamp ? { broadcastStamp: args.stamp } : {}),
    ...(args.title && audioFileType(format).canWriteTitle ? { title: args.title } : {}),
    ...(args.codecs !== undefined ? { codecs: args.codecs } : {}),
  })
  // The export's Cancel reaches the encoder the moment it is pressed, even in
  // the middle of a long write.
  const onAbort = (): void => encoder?.abort()
  signal?.addEventListener("abort", onAbort)
  const guard = args.level === "guard" ? new PeakGuard(TARGET_RATE) : null
  let peak = 0
  let damaged = 0
  try {
    await render(async (chunk) => {
      if (signal?.aborted) throw abortReason(signal)
      const clean = withoutDamage(chunk)
      damaged += clean.damaged
      if (measuring) {
        for (let i = 0; i < clean.block.length; i++) {
          const v = clean.block[i] < 0 ? -clean.block[i] : clean.block[i]
          if (v > peak) peak = v
        }
        // Too loud to be the file: what was written is let go now.
        if (peak > 1 && encoder) {
          encoder.abort()
          encoder = null
        }
      }
      if (!encoder) return
      const block = scale === 1 ? clean.block : clean.block.map((v) => v * scale)
      const out = guard ? guard.process(block) : block
      if (out.length > 0) await encoder.write([out])
    }, !measuring && args.level === "fit")
    if (signal?.aborted) throw abortReason(signal)
    if (!encoder) return { blob: null, peak }
    const tail = guard?.flush()
    if (tail && tail.length > 0) await encoder.write([tail])
    const result = await encoder.close()
    if (damaged + result.silencedSamples > 0) args.onSilenced?.(damaged + result.silencedSamples)
  } catch (err) {
    encoder?.abort()
    // A cancel is a cancel, whatever the encoder was doing when it came.
    if (signal?.aborted) throw abortReason(signal)
    throw err
  } finally {
    signal?.removeEventListener("abort", onAbort)
  }
  return { blob: sink.toBlob(audioFileType(format).mimeType), peak }
}
