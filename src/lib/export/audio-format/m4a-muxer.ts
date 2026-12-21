// AQU-2489 (Sam, Nov 9): the M4A file around the AAC audio.
//
// The browser's encoder hands back bare AAC frames (and if one ever hands
// back ADTS-framed ones, their headers are taken off here). A phone needs
// them in an MP4 audio file: the frames end to end, and after them an index (`moov`) that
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

const AAC_RATES: readonly number[] = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]

/** AAC-LC, the plain kind: the only one this module asks an encoder for. */
const AAC_LC = 2

/** What the start of an AudioSpecificConfig says. */
export interface AacConfigFacts {
  /** 2 is AAC-LC; 5 and 29 are the HE-AAC kinds. */
  objectType: number
  sampleRate: number
  channels: number
  /** Samples a frame. Only read for AAC-LC, where it is 1024 or (rarely) 960. */
  frameSamples?: 1024 | 960
  /** AAC-LC only: flags that are never set in a plain file. */
  plain?: boolean
}

/**
 * AQU-2489 (review, Nov 9): read an AudioSpecificConfig, the few bytes a
 * decoder reads first: which kind of AAC, the sample rate, the channels.
 * Null when there are too few bytes or they name a rate that does not exist.
 */
export function readAacAudioSpecificConfig(bytes: Uint8Array): AacConfigFacts | null {
  let at = 0
  let short = false
  const bits = (count: number): number => {
    let value = 0
    for (let i = 0; i < count; i += 1) {
      const byte = bytes[at >> 3]
      if (byte === undefined) {
        short = true
        return 0
      }
      value = value * 2 + ((byte >> (7 - (at & 7))) & 1)
      at += 1
    }
    return value
  }
  let objectType = bits(5)
  if (objectType === 31) objectType = 32 + bits(6)
  const rateIndex = bits(4)
  const sampleRate = rateIndex === 15 ? bits(24) : AAC_RATES[rateIndex]
  const channels = bits(4)
  if (short || objectType === 0 || sampleRate === undefined || sampleRate === 0) return null
  if (objectType !== AAC_LC) return { objectType, sampleRate, channels }
  const shortFrames = bits(1) === 1
  const dependsOnCoreCoder = bits(1) === 1
  const extension = bits(1) === 1
  if (short) return null
  return { objectType, sampleRate, channels, frameSamples: shortFrames ? 960 : 1024, plain: !dependsOnCoreCoder && !extension }
}

/** A config for plain AAC-LC is 2 bytes, or 5 to 7 with an optional note on
 *  the end about SBR. Anything much longer is not a config. */
const MAX_AAC_CONFIG_BYTES = 8

function isConfigFor(config: Uint8Array, track: { sampleRate: number; channels: number }): boolean {
  if (config.byteLength < 2 || config.byteLength > MAX_AAC_CONFIG_BYTES) return false
  const facts = readAacAudioSpecificConfig(config)
  return (
    facts != null &&
    facts.objectType === AAC_LC &&
    facts.sampleRate === track.sampleRate &&
    facts.channels === track.channels &&
    facts.frameSamples === AAC_FRAME_SAMPLES &&
    facts.plain === true
  )
}

/**
 * The decoder's config from inside an MPEG-4 stream descriptor: the nested
 * tag-and-length format that `esds` holds (0x03 the stream, 0x04 how to
 * decode it, 0x05 the config itself). Lengths may be one byte or the padded
 * four-byte form Apple writes. Takes the descriptor from any of the three
 * levels, or a whole `esds` box. Null when it is not one, or is cut short.
 */
function configInsideDescriptor(bytes: Uint8Array): Uint8Array | null {
  let b = bytes
  if (b.byteLength >= 12 && b[4] === 0x65 && b[5] === 0x73 && b[6] === 0x64 && b[7] === 0x73) b = b.subarray(12)

  /** The descriptor with this tag among those laid end to end in [from, to). */
  const find = (tag: number, from: number, to: number): { start: number; end: number } | null => {
    let at = from
    while (at + 2 <= to) {
      const found = b[at]!
      at += 1
      let length = 0
      for (let i = 0; i < 4; i += 1) {
        if (at >= to) return null
        const byte = b[at]!
        at += 1
        length = length * 128 + (byte & 0x7f)
        if ((byte & 0x80) === 0) break
      }
      if (at + length > to) return null
      if (found === tag) return { start: at, end: at + length }
      at += length
    }
    return null
  }

  let from = 0
  let to = b.byteLength
  if (b[0] === 0x03) {
    const stream = find(0x03, from, to)
    if (!stream || stream.end - stream.start < 3) return null
    const flags = b[stream.start + 2]!
    // After the id and the flags come up to three optional fields.
    from = stream.start + 3
    if (flags & 0x80) from += 2
    if (flags & 0x40) from += 1 + (b[from] ?? 0)
    if (flags & 0x20) from += 2
    to = stream.end
  }
  if (from < to && b[from] !== 0x05) {
    const decoder = find(0x04, from, to)
    // Thirteen fixed bytes (the kind of stream, buffer size, bit rates) first.
    if (!decoder || decoder.end - decoder.start < 13) return null
    from = decoder.start + 13
    to = decoder.end
  }
  const config = find(0x05, from, to)
  return config ? b.subarray(config.start, config.end) : null
}

/**
 * AQU-2489 (review, Nov 9): the encoder's "description", checked before it
 * goes anywhere near the file.
 *
 * It is meant to be the AudioSpecificConfig, and it is written where a
 * decoder reads its first two bytes, so a wrong one is a file that opens
 * nowhere. Safari's IS wrong: its AAC encoder hands back a 39-byte stream
 * descriptor with the two bytes wrapped inside it (WebKit bug 302253: Safari
 * 26 and 27; fixed in WebKit on Oct 22 2026, and every iPhone on an older
 * version keeps the bug). Chrome on a Mac gets the same block from the
 * system and unwraps it itself.
 *
 * So: a plain config is taken as it is; a descriptor (or a whole `esds` box)
 * is opened and the config inside it taken; and either one is used only if it
 * says exactly what the file was opened as: plain AAC-LC, 1024-sample frames,
 * the track's rate and channel count. Returns the bytes to write, or null
 * when nothing usable was found: the caller then writes
 * `aacAudioSpecificConfig`, which is right for the format by construction.
 */
export function usableAacConfig(description: Uint8Array, track: { sampleRate: number; channels: number }): Uint8Array | null {
  if (isConfigFor(description, track)) return description
  const inner = configInsideDescriptor(description)
  return inner && isConfigFor(inner, track) ? inner : null
}

/** What an ADTS header says about the frame it sits on. */
export interface AdtsHeader {
  /** 7, or 9 when the header carries a checksum. */
  headerBytes: number
  objectType: number
  sampleRate: number
  channels: number
  /** Blocks of 1024 samples in the frame: 1 in every ADTS file made today. */
  blocks: number
}

/**
 * AQU-2489 (review, Nov 9): is this frame wrapped in an ADTS header (the
 * other AAC framing, the one .aac files and broadcast use)? Only when it
 * starts with the ADTS marker AND the length the header states is the
 * frame's own length, so a bare frame cannot be mistaken for one.
 */
export function readAdtsHeader(frame: Uint8Array): AdtsHeader | null {
  if (frame.byteLength < 7) return null
  // Twelve set bits, then the "layer", which is always 0.
  if (frame[0] !== 0xff || (frame[1]! & 0xf6) !== 0xf0) return null
  const headerBytes = (frame[1]! & 0x01) === 1 ? 7 : 9
  const length = ((frame[3]! & 0x03) << 11) | (frame[4]! << 3) | (frame[5]! >> 5)
  const sampleRate = AAC_RATES[(frame[2]! >> 2) & 0x0f]
  if (length !== frame.byteLength || length <= headerBytes || sampleRate === undefined) return null
  return {
    headerBytes,
    objectType: (frame[2]! >> 6) + 1,
    sampleRate,
    channels: ((frame[2]! & 0x01) << 2) | (frame[3]! >> 6),
    blocks: (frame[6]! & 0x03) + 1,
  }
}

export interface M4aTrack {
  sampleRate: number
  channels: number
  /** Bits a second, written into the file as its stated rate. */
  bitrate: number
}

/**
 * AQU-2489 (review, Nov 9): where the real audio sits among the frames. An
 * AAC encoder puts a short lead-in ("priming") in front of the audio and pads
 * the last frame with silence; a file has to say so, or a player that takes
 * it at its word plays the lead-in and runs long.
 */
export interface M4aAudioTiming {
  /** Samples of real audio: the length of the mix. */
  audioSamples: number
  /** Samples of lead-in before the first real one. */
  primingSamples: number
}

export interface M4aMuxer {
  /** What the decoder needs to know about the AAC (the encoder's
   *  "description"). Optional: without it the standard one for the track's
   *  rate and channels is written. AQU-2489 (review, Nov 9): and never
   *  trusted. It is used only if it is, or wraps, a config for exactly this
   *  track (see `usableAacConfig`); one that is not is passed over, and the
   *  last usable one given wins. */
  setDecoderConfig(config: Uint8Array): void
  /** Add one AAC frame. Copies nothing: the muxer keeps `frame` only until
   *  its batch is written. AQU-2489 (review, Nov 9): the file holds BARE
   *  frames. If the first frame arrives with an ADTS header on, the stream is
   *  taken to be ADTS and every frame's header is taken off; a frame whose
   *  header names another rate, channel count or kind of AAC than the track,
   *  or that has no header where the others did, is refused with the code
   *  "encode-failed". */
  addFrame(frame: Uint8Array): void
  /** Resolves when everything added so far has reached the sink. Rejects if a
   *  write failed. */
  settled(): Promise<void>
  /**
   * Write the index and the sizes.
   *
   * AQU-2489 (review, Nov 9): told the `timing`, the file also says where the
   * real audio starts and how long it is, in the two ways players look for:
   * an edit list ("start at this sample, play this many"), which makes the
   * stated length the mix's own, and the `iTunSMPB` note Apple's writer adds
   * (lead-in, padding, real length). Without it the file is every frame from
   * the first, as before. Values that point past the frames are cut to fit.
   */
  close(timing?: M4aAudioTiming): Promise<{ frames: number; byteLength: number }>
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
  /** Decided by the first frame: do this encoder's frames carry ADTS headers? */
  let adtsFramed: boolean | null = null

  /** The frame without its ADTS header, or a refusal if the header does not
   *  describe the audio this file says it holds. */
  const withoutAdtsHeader = (frame: Uint8Array): Uint8Array => {
    const header = readAdtsHeader(frame)
    const wrong = !header
      ? "a frame without the ADTS header the frames before it had"
      : header.objectType !== AAC_LC || header.sampleRate !== track.sampleRate || header.channels !== track.channels
        ? `ADTS frames of AAC type ${header.objectType}, ${header.sampleRate} Hz, ${header.channels} channel(s), not the AAC-LC, ${track.sampleRate} Hz, ${track.channels} channel(s) asked for`
        : header.blocks !== 1
          ? `ADTS frames holding ${header.blocks} blocks of audio each, which an M4A's index cannot describe`
          : null
    if (!header || wrong) {
      throw new AudioFormatError("encode-failed", `audio-format: the browser's AAC encoder returned ${wrong}`)
    }
    return frame.subarray(header.headerBytes)
  }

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
      const usable = usableAacConfig(config, track)
      if (usable) decoderConfig = usable.slice()
    },

    addFrame(given) {
      if (closed) throw new AudioFormatError("bad-input", "audio-format: frame added after close")
      if (adtsFramed === null && given.byteLength > 0) adtsFramed = readAdtsHeader(given) != null
      const frame = adtsFramed ? withoutAdtsHeader(given) : given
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

    async close(timing) {
      if (closed) throw new AudioFormatError("bad-input", "audio-format: closed twice")
      closed = true
      flushBatch()
      await writing

      // Everything the frames decode to, lead-in and padding included.
      const mediaDuration = frameCount * AAC_FRAME_SAMPLES
      const within = (value: number, most: number) => Math.max(0, Math.min(most, Math.round(value)))
      const priming = timing ? within(timing.primingSamples, mediaDuration) : 0
      // What a player should play, and so what the file states as its length.
      const duration = timing ? within(timing.audioSamples, mediaDuration - priming) : mediaDuration
      const padding = mediaDuration - priming - duration
      const edited = timing != null && frameCount > 0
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
        // The one length that counts every frame: it is the frames' own.
        fullBox("mdhd", 0, 0, fields([4, 0], [4, 0], [4, track.sampleRate], [4, mediaDuration], [2, 0x55c4], [2, 0])),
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
        // AQU-2489 (review, Nov 9): the edit list. One edit: `duration`
        // samples of the film's time, taken from the frames starting at
        // sample `priming`, at normal speed. (The film's clock and the
        // track's both tick once a sample, so both numbers are samples.)
        ...(edited ? [box("edts", fullBox("elst", 0, 0, fields([4, 1], [4, duration], [4, priming], [4, 0x0001_0000])))] : []),
        mdia,
      )
      // AQU-2489 (review, Nov 9): the same facts as the note Apple's own M4A
      // writer leaves, which iTunes-family and many other players read in
      // preference to the edit list: twelve hex numbers, of which the second
      // is the lead-in, the third the padding and the fourth the real length.
      const hex = (value: number, digits: number) => value.toString(16).toUpperCase().padStart(digits, "0")
      const gapless = ` 00000000 ${hex(priming, 8)} ${hex(padding, 8)} ${hex(duration, 16)}${" 00000000".repeat(8)}`
      const udta = box(
        "udta",
        fullBox(
          "meta",
          0,
          0,
          // "What follows is iTunes-style tags."
          fullBox("hdlr", 0, 0, fields([4, 0], "mdir", "appl", [4, 0], [4, 0], [1, 0])),
          box(
            "ilst",
            box(
              "----", // a free-form tag: whose it is, its name, its value
              fullBox("mean", 0, 0, fields("com.apple.iTunes")),
              fullBox("name", 0, 0, fields("iTunSMPB")),
              box("data", fields([4, 1], [4, 0], gapless)), // 1: the value is text
            ),
          ),
        ),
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
        ...(edited ? [udta] : []),
      )

      await sink.write(moov)
      await sink.patch(FTYP_BYTES, fields([4, MDAT_HEAD_BYTES + audioBytes]))
      return { frames: frameCount, byteLength: FTYP_BYTES + MDAT_HEAD_BYTES + audioBytes + moov.byteLength }
    },
  }
}
