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

import {
  AUDIO_FORMATS,
  AudioFormatError,
  DEFAULT_AUDIO_FORMAT_ID,
  audioFormatName,
  audioFormatSupport,
  maxAudioSeconds,
  openAudioEncoder,
  type AudioFileFormat,
  type AudioFormatInfo,
  type BroadcastStamp,
} from "@/lib/export/audio-format"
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

/** What a format's file is called and typed: the return shape of the format
 *  module's `audioFileType` on sam/export-formats, field for field. */
export interface ExportFileType {
  /** Without the dot. */
  extension: AudioFormatInfo["extension"]
  mimeType: AudioFormatInfo["mimeType"]
  /** The format's short name for messages: "WAV", "M4A" (and "MP3"). */
  shortName: string
  /** Whether the file can carry a title (an MP3's ID3 tag). */
  canWriteTitle: boolean
}

/**
 * AQU-2488 / AQU-2489 (second review, Nov 9): WHAT A FORMAT'S FILE IS CALLED
 * AND TYPED, in one place: every writer names and types its files from this,
 * and every message names the format from it. Every non-WAV file used to be
 * named `.m4a` and typed as MP4 here, so an MP3 would have been written as an
 * "M4A". Read off the format module's own description of the format.
 *
 * MERGE NOTE: replaced by the format module's `audioFileType` when
 * sam/export-formats is merged (same name, same arguments, same return
 * shape): delete this function and `ExportFileType`, and import
 * `audioFileType` from "@/lib/export/audio-format" instead. Its MP3 entry can
 * carry a title; nothing here can, so `canWriteTitle` is false until then.
 */
export function audioFileType(format: ExportFormat): ExportFileType {
  const f = exportFormatOf(format)
  const info = AUDIO_FORMATS.find((entry) => entry.format.container === f.container)
  if (!info) throw new Error(`audio-format: no format describes "${String(f.container)}" files`)
  return { extension: info.extension, mimeType: info.mimeType, shortName: String(f.container).toUpperCase(), canWriteTitle: false }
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
 * (`exportAsHeard`), and refused plainly: the error carries the format's
 * short name for the Export window's message.
 *
 * MERGE NOTE: when sam/export-formats is merged, this asks the format
 * module's `prepareAudioFormat` instead of `audioFormatSupport` (it also loads
 * the MP3 encoder, and refuses with the new reasons "encoder-unavailable" and
 * "webassembly-blocked"); this is the one place that call goes.
 */
export async function prepareExportFormat(format: AudioFileFormat, opts: { codecs?: AudioCodecs | null } = {}): Promise<void> {
  const support = await audioFormatSupport(format, opts.codecs)
  if (!support.canWrite) {
    throw Object.assign(
      new AudioFormatError("cannot-write", `audio-format: this browser cannot write ${audioFormatName(format)} (${support.reason})`),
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
   *  Clip are guarded this way; a Mix, as Play is, always. */
  limit?: boolean | "over-full-scale"
  /** Told where the guard first turned the file down, in seconds from its
   *  start, when it did. */
  onLimited?: (fromSec: number) => void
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
    ...(args.codecs !== undefined ? { codecs: args.codecs } : {}),
  })
  // The export's Cancel reaches the encoder the moment it is pressed, even in
  // the middle of a long write.
  const onAbort = (): void => encoder.abort()
  signal?.addEventListener("abort", onAbort)
  const guard = args.limit ? new PeakGuard(TARGET_RATE, args.limit === "over-full-scale" ? { armAbove: 1 } : {}) : null
  try {
    await render(async (chunk) => {
      if (signal?.aborted) throw abortReason(signal)
      const out = guard ? guard.process(chunk) : chunk
      if (out.length > 0) await encoder.write([out])
    })
    if (signal?.aborted) throw abortReason(signal)
    const tail = guard?.flush()
    if (tail && tail.length > 0) await encoder.write([tail])
    await encoder.close()
    if (guard?.firstLowered != null) args.onLimited?.(guard.firstLowered / TARGET_RATE)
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
