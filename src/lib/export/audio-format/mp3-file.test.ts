// AQU-2489 (Sam, Nov 9): the MP3 file around LAME's frames: the Info frame,
// the title tag, the CRC, and following LAME's bytes frame by frame. Plain
// arithmetic, checked against bytes worked out by hand and against a reader
// written apart from the writer (`parseMp3` in the helpers), which reads the
// fields where ffmpeg and Firefox read them.

import { describe, it, expect } from "vitest"
import { AUDIO_FORMATS, type Mp3FileFormat } from "./formats"
import {
  createMp3FrameCounter,
  crc16,
  id3v2TitleTag,
  mp3FrameBytes,
  mp3InfoFrame,
  mp3InfoFrameBytes,
  type Mp3Counts,
  type Mp3Stream,
} from "./mp3-file"
import { crc16Reference, noise, parseMp3 } from "./__test__/helpers"

const MP3S = AUDIO_FORMATS.filter((f) => f.format.container === "mp3").map((f) => [f.id, f.format as Mp3FileFormat] as const)

const streamOf = (f: Mp3FileFormat): Mp3Stream => ({ sampleRate: f.sampleRate, channels: f.channels, kbps: f.bitrate / 1000 })

/** Made-up audio frames with real headers: what LAME's would look like to
 *  anything that only reads headers. 44.1 kHz pads every so often, as LAME
 *  does, to keep the exact rate. */
function fakeFrames(stream: Mp3Stream, count: number): Uint8Array[] {
  const rateIndex = stream.sampleRate === 44100 ? 0 : 1
  const kbpsIndex = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320].indexOf(stream.kbps)
  const frames: Uint8Array[] = []
  for (let i = 0; i < count; i += 1) {
    const padding = stream.sampleRate === 44100 && i % 3 === 1 ? 1 : 0
    const bytes = Uint8Array.from(noise(mp3FrameBytes(stream.kbps, stream.sampleRate, padding as 0 | 1), i + 1), (v) => Math.floor((v + 1) * 100))
    bytes.set([0xff, 0xfb, (kbpsIndex << 4) | (rateIndex << 2) | (padding << 1), stream.channels === 1 ? 0xc4 : 0x44])
    frames.push(bytes)
  }
  return frames
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

describe("CRC-16 (the LAME tag's)", () => {
  it("gives the standard check value, and the same as a bit-by-bit reference however the bytes are cut", () => {
    expect(crc16(new TextEncoder().encode("123456789"))).toBe(0xbb3d)
    const bytes = Uint8Array.from(noise(10_007, 3), (v) => Math.floor((v + 1) * 127))
    expect(crc16(bytes)).toBe(crc16Reference(bytes))
    expect(crc16(bytes.subarray(5000), crc16(bytes.subarray(1, 5000), crc16(bytes.subarray(0, 1))))).toBe(crc16(bytes))
  })
})

describe("MP3 frame sizes", () => {
  it("144 x bit rate / sample rate, and one more byte when padded", () => {
    expect([mp3FrameBytes(64, 48000), mp3FrameBytes(96, 48000), mp3FrameBytes(128, 48000), mp3FrameBytes(192, 48000)]).toEqual([
      192, 288, 384, 576,
    ])
    expect([mp3FrameBytes(64, 44100), mp3FrameBytes(64, 44100, 1), mp3FrameBytes(128, 44100), mp3FrameBytes(192, 44100, 1)]).toEqual([
      208, 209, 417, 627,
    ])
  })
})

describe("the Info frame", () => {
  const counts = (over: Partial<Mp3Counts> = {}): Mp3Counts => ({
    frames: 2501,
    bytes: 480_384,
    encoderDelay: 576,
    padding: 576,
    musicCrc: 0x1234,
    ...over,
  })

  it("64 kbit/s, 48 kHz, mono, against bytes worked out by hand", () => {
    const stream: Mp3Stream = { sampleRate: 48000, channels: 1, kbps: 64 }
    const frame = mp3InfoFrame(stream, counts())
    expect(frame.length).toBe(192)
    // FF FB: MPEG-1 Layer III, no CRC. 0x54: 64 kbit/s (index 5), 48 kHz
    // (index 1), no padding. 0xC4: mono, original.
    expect([...frame.subarray(0, 4)]).toEqual([0xff, 0xfb, 0x54, 0xc4])
    // The side information (17 bytes for mono) is silence.
    expect(frame.subarray(4, 21).every((b) => b === 0)).toBe(true)
    // "Info" where ffmpeg looks for it in a mono MPEG-1 frame: 4 + 17.
    expect(String.fromCharCode(...frame.subarray(21, 25))).toBe("Info")
    const view = new DataView(frame.buffer)
    expect([view.getUint32(25), view.getUint32(29), view.getUint32(33)]).toEqual([0x0f, 2501, 480_384])
    // Table 37..136, quality 137..140, then the LAME part from 141.
    expect(String.fromCharCode(...frame.subarray(141, 150))).toBe("LAME3.100")
    expect(frame[150]).toBe(0x01) // revision 0, constant bit rate
    expect(frame[161]).toBe(64) // the bit rate
    // 576 and 576 as twelve bits each: 0x240 0x240.
    expect([...frame.subarray(162, 165)]).toEqual([0x24, 0x02, 0x40])
    expect(frame[165]).toBe(0x80) // source 48 kHz (2 << 6), mono (0 << 2)
    expect(view.getUint32(169)).toBe(480_384) // music length
    expect(view.getUint16(173)).toBe(0x1234) // music CRC
    expect(view.getUint16(175)).toBe(crc16Reference(frame.subarray(0, 175)))
    // Nothing after the tag.
    expect(frame.subarray(177).every((b) => b === 0)).toBe(true)
  })

  it.each(MP3S)("%s: what close() writes reads back field for field, and is exactly as long as the stand-in", (_id, format) => {
    const stream = streamOf(format)
    const placeholder = mp3InfoFrame(stream, null)
    const real = mp3InfoFrame(stream, counts({ frames: 99, bytes: 12_345, padding: 1700, encoderDelay: 576, musicCrc: 0xbeef }))
    expect(real.length).toBe(placeholder.length)
    expect(real.length).toBe(mp3InfoFrameBytes(stream))
    // The frame is at the file's own rate, bit rate and channel layout.
    expect(real.length).toBe(mp3FrameBytes(stream.kbps, stream.sampleRate))
    const parsed = parseMp3(real)
    expect(parsed.infoFrame).toMatchObject({ kbps: stream.kbps, sampleRate: stream.sampleRate, mode: stream.channels === 1 ? 3 : 1 })
    expect(parsed.info).toMatchObject({ tag: "Info", flags: 15, frames: 99, bytes: 12_345, quality: 57 })
    expect(parsed.info!.lame).toMatchObject({
      encoder: "LAME3.100",
      method: 1,
      kbps: stream.kbps,
      delay: 576,
      padding: 1700,
      musicLength: 12_345,
      musicCrc: 0xbeef,
    })
    expect(parsed.info!.lame!.tagCrc).toBe(parsed.info!.lame!.tagCrcOfBytes)
    // Source rate in the top two bits (1 = 44.1, 2 = 48), stereo mode in
    // bits 2 to 4 (0 mono, 3 joint stereo).
    expect(parsed.info!.lame!.misc).toBe(((stream.sampleRate === 44100 ? 1 : 2) << 6) | ((stream.channels === 1 ? 0 : 3) << 2))
    // The seek table: a straight line from 0, the shape LAME writes for a
    // constant rate.
    expect(parsed.info!.toc).toEqual(Array.from({ length: 100 }, (_, i) => Math.floor((i * 256) / 100)))
  })

  it("the stand-in written at open is a silent frame that says Info and nothing more", () => {
    for (const [, format] of MP3S) {
      const frame = mp3InfoFrame(streamOf(format), null)
      const parsed = parseMp3(frame)
      expect(parsed.info).toEqual({ tag: "Info", flags: 0 })
      const tagAt = format.channels === 1 ? 21 : 36
      expect(frame.subarray(4, tagAt).every((b) => b === 0)).toBe(true)
      expect(frame.subarray(tagAt + 4).every((b) => b === 0)).toBe(true)
    }
  })

  it("copies the audio's own mode byte, without the joint-stereo detail", () => {
    const frame = mp3InfoFrame({ sampleRate: 44100, channels: 2, kbps: 128 }, counts({ modeByte: 0x6c }))
    expect(frame[3]).toBe(0x4c)
  })

  it("a lead-in or padding that does not fit twelve bits is refused, not written wrong", () => {
    const stream: Mp3Stream = { sampleRate: 48000, channels: 2, kbps: 128 }
    expect(() => mp3InfoFrame(stream, counts({ padding: 4096 }))).toThrow(expect.objectContaining({ code: "encode-failed" }))
    expect(() => mp3InfoFrame(stream, counts({ padding: -1 }))).toThrow(expect.objectContaining({ code: "encode-failed" }))
    expect(() => mp3InfoFrame(stream, counts({ padding: 4095, encoderDelay: 4095 }))).not.toThrow()
  })
})

describe("the title tag (ID3v2.3)", () => {
  it("holds the title in any script, in UTF-16 with a byte-order mark", () => {
    for (const title of ["Episode 12 mix", "Ndebele — Ångström", "عربي", "日本語のタイトル", "Mix 🎙️ final"]) {
      const tag = id3v2TitleTag(title)!
      expect([...tag.subarray(0, 6)]).toEqual([0x49, 0x44, 0x33, 3, 0, 0])
      expect(tag.subarray(6, 10).every((b) => b < 0x80)).toBe(true)
      expect(parseMp3(tag)).toEqual({ id3: { size: tag.length, version: 3, title }, infoFrame: null, info: null, audio: [] })
    }
  })

  it("states its size in 7-bit pieces, right for a title longer than 127 bytes", () => {
    const tag = id3v2TitleTag("x".repeat(300))!
    // Frame head 10 + encoding 1 + mark 2 + 600 bytes of text = 613.
    expect(tag.length).toBe(10 + 613)
    expect([...tag.subarray(6, 10)]).toEqual([0, 0, 613 >> 7, 613 & 0x7f])
    expect(new DataView(tag.buffer).getUint32(14)).toBe(603)
  })

  it("no title, an empty one, or only spaces: no tag at all; a NUL inside is taken out", () => {
    expect(id3v2TitleTag("")).toBeNull()
    expect(id3v2TitleTag("   ")).toBeNull()
    expect(parseMp3(id3v2TitleTag("a\u0000b")!).id3!.title).toBe("ab")
  })
})

describe("following LAME's frames", () => {
  it.each(MP3S)("%s: counts every frame however the bytes are cut, a header split between two pieces included", (_id, format) => {
    const stream = streamOf(format)
    const frames = fakeFrames(stream, 12)
    const all = concat(frames)
    for (const cut of [1, 2, 3, 5, 191, 1000, all.length]) {
      const counter = createMp3FrameCounter(stream)
      for (let at = 0; at < all.length; at += cut) {
        const end = Math.min(all.length, at + cut)
        counter.push(all.subarray(at, end))
        expect(counter.atFrameEnd).toBe(isFrameEnd(frames, end))
      }
      expect(counter.frames).toBe(12)
      expect(counter.atFrameEnd).toBe(true)
      expect(counter.modeByte).toBe(stream.channels === 1 ? 0xc4 : 0x44)
    }
  })

  it("part-way through a frame is not the end", () => {
    const stream: Mp3Stream = { sampleRate: 48000, channels: 1, kbps: 64 }
    const counter = createMp3FrameCounter(stream)
    const [first] = fakeFrames(stream, 1)
    counter.push(first!.subarray(0, 100))
    expect(counter.atFrameEnd).toBe(false)
    counter.push(first!.subarray(100))
    expect(counter.atFrameEnd).toBe(true)
  })

  it("refuses bytes that are not this stream's frames: no header, another bit rate, rate or channel count", () => {
    const stream: Mp3Stream = { sampleRate: 48000, channels: 1, kbps: 64 }
    const refuse = (bytes: Uint8Array, s: Mp3Stream = stream) => {
      const counter = createMp3FrameCounter(s)
      expect(() => counter.push(bytes)).toThrow(expect.objectContaining({ code: "encode-failed" }))
    }
    refuse(new Uint8Array(400))
    refuse(concat(fakeFrames({ ...stream, kbps: 96 }, 2)))
    refuse(concat(fakeFrames({ ...stream, sampleRate: 44100 }, 2)))
    refuse(concat(fakeFrames({ ...stream, channels: 2 }, 2)))
    // And a second frame that is wrong, after a good one.
    const good = fakeFrames(stream, 1)[0]!
    const bad = fakeFrames({ ...stream, kbps: 128 }, 1)[0]!
    refuse(concat([good, bad]))
  })
})

function isFrameEnd(frames: readonly Uint8Array[], position: number): boolean {
  let at = 0
  for (const f of frames) {
    if (at === position) return true
    at += f.length
  }
  return at === position
}
