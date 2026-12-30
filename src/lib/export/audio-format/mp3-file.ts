// AQU-2489 (Sam, Nov 9): the MP3 file around LAME's audio frames.
//
// LAME (mp3-lame.ts) hands back bare MPEG-1 Layer III frames. Played as they
// are, they sound right, but a player cannot tell how long the file is
// without reading all of it, cannot seek in it quickly, and plays the
// encoder's lead-in (576 samples, 12 ms at 48 kHz) and the padding at the end
// as if they were part of the mix. A well-made MP3 says all of that about
// itself, in one silent frame in front of the audio, and this writes it:
//
//   ID3v2 tag    the export's name as the title (only when there is one)
//   Info frame   how many frames follow and how many bytes they take, a table
//                for seeking, and (its LAME part) how many samples at the
//                start are lead-in and how many at the end are padding
//   frames       LAME's, as they come
//
// It goes out first with nothing in it; close() fills it in with one patch,
// once the counts are known. Players that understand it (ffmpeg, so Chrome,
// VLC, Audacity and most Android players; Firefox; Apple's) skip the frame
// itself and take the lead-in and padding off, so the file starts on the
// mix's first sample and its stated length is the mix's. One that does not
// decodes it as a frame of silence, and starts 12 to 51 ms late: the players
// and figures are beside MP3_SYNC_NOTE in formats.ts (review finding 7).
//
// It is named "Info", as LAME names it in every constant-bit-rate file:
// players take "Info" to mean a constant rate and seek in it by arithmetic,
// which is exact. AQU-2489 (review finding 2, Nov 9): for a while it was
// named "Xing", which players take to mean a variable rate; they then seek
// by the 100-point table, which is only as fine as 1/256 of the file, and
// after a jump the sound was seconds away from the clock (measured with
// Apple's AVFoundation: 2 s in a ten-minute file, 3.9 s at 1,000 s into a
// half-hour one; worked out from ffmpeg's source for Chrome: up to 0.37% of
// the length). The price of "Info", on Apple's players only, is in
// formats.ts beside the MP3 formats: some 44.1 kHz files show one frame
// (26 ms) long there and end on 13 to 39 ms of the encoder's padding.
//
// No package for this on purpose: the layout is small and fixed
// (http://gabriel.mp3-tech.org/mp3infotag.html, and the readers in ffmpeg's
// libavformat/mp3dec.c and Firefox's dom/media/mp3/MP3FrameParser.cpp, which
// are what the tests hold it to).

import { AudioFormatError } from "./errors"
import type { AudioChannelCount, AudioSampleRate } from "./formats"
import type { SinkBytes } from "./sink"

/** Samples in one MPEG-1 Layer III frame. Fixed by the format. */
export const MP3_FRAME_SAMPLES = 1152

/**
 * The Info frame's byte count and the LAME part's music length are 32-bit,
 * so, like the other two containers, an MP3 stops at 4 GB (about 74 hours at
 * 128 kbit/s; nothing on offer gets near it).
 */
export const MP3_SIZE_LIMIT = 0xffff_ffff

/** What the Info frame's LAME part says wrote the file. LAME is exactly this
 *  release (THIRD-PARTY-NOTICES beside this file). Nine characters. */
const ENCODER_NAME = "LAME3.100"

/** MPEG-1 Layer III bit rates in kbit/s, by their index in a frame header. */
const BITRATES_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] as const

const SAMPLE_RATE_INDEX: Record<AudioSampleRate, number> = { 44100: 0, 48000: 1 }

/** The facts about the audio stream that every frame header carries. */
export interface Mp3Stream {
  sampleRate: AudioSampleRate
  channels: AudioChannelCount
  /** kbit/s, constant for the whole file. */
  kbps: number
}

/** The bytes of one frame: 144 × bit rate ÷ sample rate, plus one when the
 *  frame's padding bit is set (which is how a 44.1 kHz stream keeps its exact
 *  rate with whole bytes). */
export function mp3FrameBytes(kbps: number, sampleRate: number, padding: 0 | 1 = 0): number {
  return Math.floor((144_000 * kbps) / sampleRate) + padding
}

/** Side information after the 4-byte header: 17 bytes for mono, 32 for
 *  anything with two channels (MPEG-1). The Info tag starts after it. */
function sideInfoBytes(channels: AudioChannelCount): number {
  return channels === 1 ? 17 : 32
}

// "Info" + flags + frames + bytes + 100-entry table + quality, then the
// LAME part: 36 bytes.
const XING_BYTES = 4 + 4 + 4 + 4 + 100 + 4
const LAME_BYTES = 36

/** Bytes an Info frame needs to hold everything it says. */
function infoFrameNeeds(channels: AudioChannelCount): number {
  return 4 + sideInfoBytes(channels) + XING_BYTES + LAME_BYTES
}

/** The bit rate the Info frame itself is written at: the stream's own, unless
 *  a frame that size is too small to hold the tag (only below 64 kbit/s,
 *  which nothing on offer is); then the next one up, as LAME does. */
function infoFrameKbps(stream: Mp3Stream): number {
  for (const kbps of BITRATES_KBPS) {
    if (kbps >= stream.kbps && mp3FrameBytes(kbps, stream.sampleRate) >= infoFrameNeeds(stream.channels)) return kbps
  }
  throw new Error("audio-format: no MP3 frame is large enough for the Info tag")
}

/** The Info frame's length, the same before and after close() fills it in. */
export function mp3InfoFrameBytes(stream: Mp3Stream): number {
  return mp3FrameBytes(infoFrameKbps(stream), stream.sampleRate)
}

// ---------------------------------------------------------------------------
// CRC-16, the kind the LAME part uses (and ffmpeg checks): polynomial 0x8005
// taken bit-reversed (0xA001), starting from 0. Also called CRC-16/ARC.
// ---------------------------------------------------------------------------

const CRC16_TABLE = (() => {
  const table = new Uint16Array(256)
  for (let i = 0; i < 256; i += 1) {
    let crc = i
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1
    table[i] = crc
  }
  return table
})()

/** Carry a CRC-16 on over `bytes`. Start from 0; feed pieces in order. */
export function crc16(bytes: Uint8Array, crc = 0): number {
  let c = crc
  for (let i = 0; i < bytes.length; i += 1) c = (c >>> 8) ^ CRC16_TABLE[(c ^ bytes[i]!) & 0xff]!
  return c
}

// ---------------------------------------------------------------------------
// The Info frame (LAME's name for a constant-rate file's Xing header).
// ---------------------------------------------------------------------------

/** What close() knows by the end, for the Info frame. */
export interface Mp3Counts {
  /** Audio frames after the Info frame (it does not count itself). */
  frames: number
  /** Bytes from the Info frame's first byte to the end of the last audio
   *  frame: the stream, without the ID3 tag. ffmpeg compares this with the
   *  file's own size, and finds the seek points from it. */
  bytes: number
  /** Samples of lead-in at the start, and of padding at the end, that are
   *  not the mix: frames × 1152 = encoderDelay + the mix + padding. */
  encoderDelay: number
  padding: number
  /** CRC-16 of every audio frame's bytes, the Info frame not included. */
  musicCrc: number
  /** The 4th header byte of the first audio frame (channel mode, copyright,
   *  original, emphasis), copied so the Info frame agrees with the audio. */
  modeByte?: number
}

/** The 4th header byte LAME writes for this kind of stream: mono, or joint
 *  stereo; "original" set; no copyright, no emphasis. Measured from LAME
 *  3.100's own frames (0xC4 and 0x44). */
function expectedModeByte(channels: AudioChannelCount): number {
  return channels === 1 ? 0xc4 : 0x44
}

/**
 * The Info frame. Without `counts` it is the stand-in written at open: a
 * valid silent frame that says "Info" and nothing else, so an export cut off
 * half-way is still a plain MP3 that opens and plays. With them it is the
 * real thing, the same length, for close() to patch over the stand-in.
 */
export function mp3InfoFrame(stream: Mp3Stream, counts: Mp3Counts | null): SinkBytes {
  const kbps = infoFrameKbps(stream)
  const size = mp3FrameBytes(kbps, stream.sampleRate)
  const frame = new Uint8Array(size)
  const view = new DataView(frame.buffer)
  frame[0] = 0xff
  // MPEG-1, Layer III, no CRC: as LAME's own frames.
  frame[1] = 0xfb
  frame[2] = (BITRATES_KBPS.indexOf(kbps as (typeof BITRATES_KBPS)[number]) << 4) | (SAMPLE_RATE_INDEX[stream.sampleRate] << 2)
  // The audio's own mode byte, with the joint-stereo detail (mode extension)
  // cleared: it describes how one frame's two channels are coded, and this
  // frame codes none.
  frame[3] = (counts?.modeByte ?? expectedModeByte(stream.channels)) & 0xcf

  let at = 4 + sideInfoBytes(stream.channels)
  const text = (value: string) => {
    for (let i = 0; i < value.length; i += 1) frame[at + i] = value.charCodeAt(i)
    at += value.length
  }
  text("Info")
  if (!counts) return frame

  // Frames, bytes, the seek table and a quality figure, all present. The
  // quality field has to be there even though nothing reads it: Firefox and
  // ffmpeg find the LAME part by stepping over every field the flags list.
  view.setUint32(at, 0x0f)
  view.setUint32(at + 4, counts.frames)
  view.setUint32(at + 8, counts.bytes)
  at += 12
  // The seek table: for each whole percent of the duration, how far into the
  // audio it starts, in 256ths. At a constant bit rate i% of the time is i%
  // of the bytes, so it is a straight line from 0: the table LAME itself
  // writes for such a file (it counts from the audio, not from this frame).
  // Players seek in an "Info" file by the byte count, not by this; it is
  // here because readers find the LAME part by stepping over it.
  for (let i = 0; i < 100; i += 1) frame[at + i] = Math.floor((i * 256) / 100)
  at += 100
  // What LAME itself writes here for its default settings (100 − 10 × its
  // VBR quality 4 − its quality 3). Read by nothing that plays.
  view.setUint32(at, 57)
  at += 4

  // The LAME part.
  text(ENCODER_NAME)
  // Tag revision 0; method 1, constant bit rate.
  frame[at] = 0x01
  // The lowpass, the ReplayGain figures and LAME's tuning flags: not known
  // here (the encoder package does not report them), and 0 is the format's
  // own "not known". Players ignore all of them.
  at += 1 + 1 + 4 + 2 + 2 + 1
  // For a constant bit rate: the bit rate (255 means 255 or more).
  frame[at] = Math.min(255, stream.kbps)
  at += 1
  // The lead-in and the padding, twelve bits each. The one field here that
  // changes what a person hears: it is how players start on the first real
  // sample and stop on the last.
  if (counts.encoderDelay > 0xfff || counts.padding > 0xfff || counts.encoderDelay < 0 || counts.padding < 0) {
    throw new AudioFormatError(
      "encode-failed",
      `audio-format: the MP3's lead-in (${counts.encoderDelay}) and padding (${counts.padding}) do not fit the LAME tag`,
    )
  }
  frame[at] = counts.encoderDelay >> 4
  frame[at + 1] = ((counts.encoderDelay & 0x0f) << 4) | (counts.padding >> 8)
  frame[at + 2] = counts.padding & 0xff
  at += 3
  // Source rate (2 bits: 1 is 44.1 kHz, 2 is 48), unwise settings (none),
  // stereo mode (3 bits: 0 mono, 3 joint stereo), noise shaping (not known).
  frame[at] = ((stream.sampleRate === 44100 ? 1 : 2) << 6) | ((stream.channels === 1 ? 0 : 3) << 2)
  at += 1
  // MP3 gain, then the preset and surround field: none.
  at += 1 + 2
  // The music length: the same bytes as above, Info frame included.
  view.setUint32(at, counts.bytes)
  at += 4
  view.setUint16(at, counts.musicCrc & 0xffff)
  at += 2
  // Last, the tag's own CRC, over every byte of the frame before it.
  view.setUint16(at, crc16(frame.subarray(0, at)))
  return frame
}

// ---------------------------------------------------------------------------
// The ID3v2 tag: the title, and nothing else.
// ---------------------------------------------------------------------------

/**
 * An ID3v2.3 tag holding one title frame, or null when there is no title.
 *
 * Version 2.3, not 2.4: it is the one every reader has (Windows Explorer and
 * older car stereos still skip 2.4), and in it the title is UTF-16 with a
 * byte-order mark, which holds any script a project is in. The tag goes in
 * front of the Info frame, where every player looks for it and skips it by
 * its stated size.
 */
export function id3v2TitleTag(title: string): SinkBytes | null {
  // A NUL ends a text frame early in some readers; nothing else is changed.
  const text = title.split("\u0000").join("")
  if (text.trim().length === 0) return null
  // Encoding 1 (UTF-16 with a byte-order mark), the mark (little-endian),
  // then the text; no terminator, which 2.3 does not need for one string.
  const body = new Uint8Array(1 + 2 + text.length * 2)
  body[0] = 0x01
  body[1] = 0xff
  body[2] = 0xfe
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i)
    body[3 + i * 2] = unit & 0xff
    body[4 + i * 2] = unit >> 8
  }
  const frameBytes = 10 + body.length
  const tag = new Uint8Array(10 + frameBytes)
  const view = new DataView(tag.buffer)
  tag.set([0x49, 0x44, 0x33, 3, 0, 0]) // "ID3", version 2.3.0, no flags
  // The tag's size, after its own 10 bytes, in four 7-bit pieces ("syncsafe").
  for (let i = 0; i < 4; i += 1) tag[6 + i] = (frameBytes >> (7 * (3 - i))) & 0x7f
  tag.set([0x54, 0x49, 0x54, 0x32], 10) // "TIT2"
  // In 2.3 a frame's own size is a plain 32-bit number; its flags are none.
  view.setUint32(14, body.length)
  tag.set(body, 20)
  return tag
}

// ---------------------------------------------------------------------------
// Counting LAME's frames as its bytes go past.
// ---------------------------------------------------------------------------

export interface Mp3FrameCounter {
  /** The next bytes of the stream, in order. Throws `encode-failed` when they
   *  are not this stream's frames. Keeps nothing but counts. */
  push(bytes: Uint8Array): void
  readonly frames: number
  /** The first frame's 4th header byte, once it has been seen. */
  readonly modeByte: number | undefined
  /** True when the bytes so far end exactly where a frame ends. */
  readonly atFrameEnd: boolean
}

/**
 * Follows the frames in LAME's output without holding it. LAME hands its
 * bytes back in pieces that need not end on a frame (a header can be split
 * between two), so only the position of the next header and the few header
 * bytes seen of it are kept. Each header is checked against the stream: a
 * frame that is not MPEG-1 Layer III at this rate and bit rate would make
 * the counts in the Info frame wrong, and fails the file instead.
 */
export function createMp3FrameCounter(stream: Mp3Stream): Mp3FrameCounter {
  const bitrateIndex = BITRATES_KBPS.indexOf(stream.kbps as (typeof BITRATES_KBPS)[number])
  const rateIndex = SAMPLE_RATE_INDEX[stream.sampleRate]
  let consumed = 0
  let frameStart = 0
  let header: number[] = []
  let frames = 0
  let modeByte: number | undefined

  const notAFrame = (why: string): AudioFormatError =>
    new AudioFormatError("encode-failed", `audio-format: LAME returned bytes that are not this MP3's frames (${why}, at byte ${frameStart})`)

  return {
    get frames() {
      return frames
    },
    get modeByte() {
      return modeByte
    },
    get atFrameEnd() {
      return header.length === 0 && frameStart === consumed
    },
    push(bytes) {
      const end = consumed + bytes.length
      while (frameStart + header.length < end) {
        header.push(bytes[frameStart + header.length - consumed]!)
        if (header.length < 4) continue
        const [b0, b1, b2, b3] = header as [number, number, number, number]
        if (b0 !== 0xff || (b1 & 0xfe) !== 0xfa) throw notAFrame("no MPEG-1 Layer III header")
        if (b2 >> 4 !== bitrateIndex) throw notAFrame(`bit rate index ${b2 >> 4}, not ${bitrateIndex}`)
        if (((b2 >> 2) & 0x03) !== rateIndex) throw notAFrame("another sample rate")
        if ((b3 >> 6 === 3) !== (stream.channels === 1)) throw notAFrame("another channel count")
        modeByte ??= b3
        frames += 1
        frameStart += mp3FrameBytes(stream.kbps, stream.sampleRate, ((b2 >> 1) & 1) as 0 | 1)
        header = []
      }
      consumed = end
    },
  }
}
