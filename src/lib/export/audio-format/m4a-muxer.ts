// AQU-2489 (Sam, Nov 9): the M4A file around the AAC audio.
//
// The browser's encoder hands back bare AAC frames. A phone needs them in an
// MP4 audio file: the frames end to end, and after them an index (`moov`) that
// says what they are, how long each one lasts and where each one starts. That
// is all this writes, and it writes it as the frames arrive:
//
//   ftyp   "this is an M4A"
//   mdat   the AAC frames, appended as they come
//   moov   the index, written at close, when the sizes are known
//
// The index going last is what lets a 3.5-hour mix be written without holding
// it: only each frame's size is kept (4 bytes a frame, about 2.4 MB for that
// mix). A file laid out this way plays from disk on every phone; it is only
// streaming over the web without a download that wants the index first, and a
// file sent to a phone is not that.
//
// No package for this on purpose: the one the repo's `webm-muxer` author made
// for MP4 is retired in favour of a much larger library under a different
// licence (MPL-2.0), and an audio-only M4A is small enough to write exactly.

import { AudioFormatError } from "./errors"
import type { ByteSink, SinkBytes } from "./sink"

/** Samples in one AAC-LC frame. Fixed by the codec. */
export const AAC_FRAME_SAMPLES = 1024

/** Box sizes and frame offsets in this layout are 32-bit. */
export const M4A_SIZE_LIMIT = 0xffff_ffff

/** AAC frames grouped per index entry: about a second. Players seek by these
 *  groups, and it keeps the offset table to a line a second. */
const FRAMES_PER_GROUP = 47

/** Frames are small (a few hundred bytes). They are gathered into pieces this
 *  size before going to the sink, so a long file is thousands of writes and
 *  not half a million. */
const WRITE_BATCH_BYTES = 256 * 1024

const FTYP_BYTES = 28
const MDAT_HEAD_BYTES = 8

function concat(parts: readonly Uint8Array[]): SinkBytes {
  let total = 0
  for (const p of parts) total += p.byteLength
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

/** Big-endian fields, in the order given: MP4 is big-endian throughout. */
function fields(...items: readonly (readonly [bytes: 1 | 2 | 3 | 4, value: number] | string | Uint8Array)[]): SinkBytes {
  let total = 0
  for (const item of items) total += typeof item === "string" ? item.length : item instanceof Uint8Array ? item.byteLength : item[0]
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  let at = 0
  for (const item of items) {
    if (typeof item === "string") {
      for (let i = 0; i < item.length; i += 1) out[at + i] = item.charCodeAt(i)
      at += item.length
    } else if (item instanceof Uint8Array) {
      out.set(item, at)
      at += item.byteLength
    } else {
      const [bytes, value] = item
      if (bytes === 1) view.setUint8(at, value)
      else if (bytes === 2) view.setUint16(at, value)
      else if (bytes === 3) {
        view.setUint8(at, (value >>> 16) & 0xff)
        view.setUint16(at + 1, value & 0xffff)
      } else view.setUint32(at, value)
      at += bytes
    }
  }
  return out
}

function box(type: string, ...content: readonly Uint8Array[]): SinkBytes {
  const body = concat(content)
  return concat([fields([4, 8 + body.byteLength], type), body])
}

/** A box that starts with a version byte and three flag bytes. */
function fullBox(type: string, version: number, flags: number, ...content: readonly Uint8Array[]): SinkBytes {
  return box(type, fields([1, version], [3, flags]), ...content)
}

const UNITY_MATRIX = fields([4, 0x0001_0000], [4, 0], [4, 0], [4, 0], [4, 0x0001_0000], [4, 0], [4, 0], [4, 0], [4, 0x4000_0000])

const AAC_RATE_INDEX: Readonly<Record<number, number>> = {
  96000: 0, 88200: 1, 64000: 2, 48000: 3, 44100: 4, 32000: 5, 24000: 6, 22050: 7, 16000: 8, 12000: 9, 11025: 10, 8000: 11,
}

/**
 * The two bytes that tell a decoder what the AAC is: plain AAC (LC), its
 * sample rate and its channel count. The browser's encoder normally supplies
 * these itself; this is the same thing built by hand for one that does not.
 */
export function aacAudioSpecificConfig(sampleRate: number, channels: number): Uint8Array {
  const rateIndex = AAC_RATE_INDEX[sampleRate]
  if (rateIndex == null) throw new Error(`audio-format: AAC has no ${sampleRate} Hz`)
  const value = (2 << 11) | (rateIndex << 7) | (channels << 3)
  return new Uint8Array([value >> 8, value & 0xff])
}

export interface M4aTrack {
  sampleRate: number
  channels: number
  /** Bits a second, written into the file as its stated rate. */
  bitrate: number
}

export interface M4aMuxer {
  /** What the decoder needs to know about the AAC (the encoder's
   *  "description"). Optional: without it the standard one for the track's
   *  rate and channels is written. */
  setDecoderConfig(config: Uint8Array): void
  /** Add one bare AAC frame (no ADTS header). Copies nothing: the muxer keeps
   *  `frame` only until its batch is written. */
  addFrame(frame: Uint8Array): void
  /** Resolves when everything added so far has reached the sink. Rejects if a
   *  write failed. */
  settled(): Promise<void>
  /** Write the index and the sizes. */
  close(): Promise<{ frames: number; byteLength: number }>
}

export async function openM4aMuxer(
  sink: ByteSink,
  track: M4aTrack,
  options: { sizeLimit?: number } = {},
): Promise<M4aMuxer> {
  const sizeLimit = options.sizeLimit ?? M4A_SIZE_LIMIT
  // Durations in the index are 32-bit counts of samples: about 24 hours.
  const maxFrames = Math.floor(M4A_SIZE_LIMIT / AAC_FRAME_SAMPLES)

  let decoderConfig: Uint8Array | null = null
  let sizes = new Uint32Array(4096)
  let frameCount = 0
  const groupOffsets: number[] = []
  let audioBytes = 0
  let batch: Uint8Array[] = []
  let batchBytes = 0
  let writing: Promise<void> = Promise.resolve()
  let closed = false

  await sink.write(
    concat([
      // "M4A " is what marks the file as audio for Apple's players; the other
      // two names are the general MP4 kinds every other player looks for.
      box("ftyp", fields("M4A ", [4, 0], "M4A ", "mp42", "isom")),
      // Size 0 means "to the end of the file" until close fills in the real one.
      fields([4, 0], "mdat"),
    ]),
  )

  const flushBatch = (): void => {
    if (batchBytes === 0) return
    const bytes = concat(batch)
    batch = []
    batchBytes = 0
    writing = writing.then(() => sink.write(bytes))
    // A failed write is reported to whoever next awaits settled() or close();
    // this only stops it being flagged as unhandled in the meantime.
    writing.catch(() => {})
  }

  return {
    setDecoderConfig(config) {
      decoderConfig = config.slice()
    },

    addFrame(frame) {
      if (closed) throw new AudioFormatError("bad-input", "audio-format: frame added after close")
      const offset = FTYP_BYTES + MDAT_HEAD_BYTES + audioBytes
      if (offset + frame.byteLength > sizeLimit || frameCount + 1 > maxFrames) {
        throw new AudioFormatError(
          "too-large",
          "audio-format: an M4A cannot be larger than 4 GB or longer than about 24 hours",
        )
      }
      if (frameCount === sizes.length) {
        const grown = new Uint32Array(sizes.length * 2)
        grown.set(sizes)
        sizes = grown
      }
      if (frameCount % FRAMES_PER_GROUP === 0) groupOffsets.push(offset)
      sizes[frameCount] = frame.byteLength
      frameCount += 1
      audioBytes += frame.byteLength
      batch.push(frame)
      batchBytes += frame.byteLength
      if (batchBytes >= WRITE_BATCH_BYTES) flushBatch()
    },

    settled() {
      return writing
    },

    async close() {
      if (closed) throw new AudioFormatError("bad-input", "audio-format: closed twice")
      closed = true
      flushBatch()
      await writing

      const duration = frameCount * AAC_FRAME_SAMPLES
      const config = decoderConfig ?? aacAudioSpecificConfig(track.sampleRate, track.channels)

      // The descriptors inside `esds` are an older, nested format: a tag byte,
      // a length byte, then the content.
      const descriptor = (tag: number, ...content: readonly Uint8Array[]) => {
        const body = concat(content)
        return concat([fields([1, tag], [1, body.byteLength]), body])
      }
      const esds = fullBox(
        "esds",
        0,
        0,
        descriptor(
          0x03, // the stream
          fields([2, 0], [1, 0]),
          descriptor(
            0x04, // how to decode it
            fields(
              [1, 0x40], // MPEG-4 audio
              [1, 0x15], // an audio stream
              [3, 0], // buffer size: not stated
              [4, track.bitrate], // peak rate
              [4, track.bitrate], // average rate
            ),
            descriptor(0x05, config),
          ),
          descriptor(0x06, fields([1, 0x02])),
        ),
      )
      const mp4a = box(
        "mp4a",
        fields(
          [4, 0], [2, 0], // reserved
          [2, 1], // uses the one data reference below
          [4, 0], [4, 0], // reserved
          [2, track.channels],
          [2, 16], // nominal sample size
          [4, 0], // reserved
          [4, track.sampleRate * 0x1_0000], // 16.16 fixed point
        ),
        esds,
      )

      const groups = groupOffsets.length
      const inLastGroup = frameCount - (groups - 1) * FRAMES_PER_GROUP
      // "Frames per group": every group is full except, maybe, the last.
      const groupRuns: Uint8Array[] = []
      if (groups > 0) {
        if (groups > 1 || inLastGroup === FRAMES_PER_GROUP) groupRuns.push(fields([4, 1], [4, FRAMES_PER_GROUP], [4, 1]))
        if (inLastGroup !== FRAMES_PER_GROUP) groupRuns.push(fields([4, groups], [4, inLastGroup], [4, 1]))
      }
      const sizeTable = new Uint8Array(frameCount * 4)
      const sizeView = new DataView(sizeTable.buffer)
      for (let i = 0; i < frameCount; i += 1) sizeView.setUint32(i * 4, sizes[i]!)
      const offsetTable = new Uint8Array(groups * 4)
      const offsetView = new DataView(offsetTable.buffer)
      for (let i = 0; i < groups; i += 1) offsetView.setUint32(i * 4, groupOffsets[i]!)

      const stbl = box(
        "stbl",
        fullBox("stsd", 0, 0, fields([4, 1]), mp4a),
        // Every frame lasts the same 1024 samples.
        fullBox("stts", 0, 0, frameCount > 0 ? fields([4, 1], [4, frameCount], [4, AAC_FRAME_SAMPLES]) : fields([4, 0])),
        fullBox("stsc", 0, 0, fields([4, groupRuns.length]), ...groupRuns),
        fullBox("stsz", 0, 0, fields([4, 0], [4, frameCount]), sizeTable),
        fullBox("stco", 0, 0, fields([4, groups]), offsetTable),
      )
      const minf = box(
        "minf",
        fullBox("smhd", 0, 0, fields([2, 0], [2, 0])),
        // "The audio is in this same file."
        box("dinf", fullBox("dref", 0, 0, fields([4, 1]), fullBox("url ", 0, 1))),
        stbl,
      )
      const mdia = box(
        "mdia",
        // Times are left at zero, as the bext chunk leaves its date blank: an
        // export is not a recording session, and it keeps the bytes the same
        // for the same audio. 0x55c4 is the language "undetermined".
        fullBox("mdhd", 0, 0, fields([4, 0], [4, 0], [4, track.sampleRate], [4, duration], [2, 0x55c4], [2, 0])),
        fullBox("hdlr", 0, 0, fields([4, 0], "soun", [4, 0], [4, 0], [4, 0], "SoundHandler\0")),
        minf,
      )
      const trak = box(
        "trak",
        fullBox(
          "tkhd",
          0,
          0x7, // on, and part of the film
          fields([4, 0], [4, 0], [4, 1], [4, 0], [4, duration], [4, 0], [4, 0], [2, 0], [2, 0], [2, 0x0100], [2, 0]),
          UNITY_MATRIX,
          fields([4, 0], [4, 0]),
        ),
        mdia,
      )
      const moov = box(
        "moov",
        fullBox(
          "mvhd",
          0,
          0,
          // The film's clock ticks once a sample, so its length is exact.
          fields([4, 0], [4, 0], [4, track.sampleRate], [4, duration], [4, 0x0001_0000], [2, 0x0100], [2, 0], [4, 0], [4, 0]),
          UNITY_MATRIX,
          fields([4, 0], [4, 0], [4, 0], [4, 0], [4, 0], [4, 0], [4, 2]),
        ),
        trak,
      )

      await sink.write(moov)
      await sink.patch(FTYP_BYTES, fields([4, MDAT_HEAD_BYTES + audioBytes]))
      return { frames: frameCount, byteLength: FTYP_BYTES + MDAT_HEAD_BYTES + audioBytes + moov.byteLength }
    },
  }
}
