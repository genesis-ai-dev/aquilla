// AQU-2489 (Sam, Nov 9): the M4A file around the AAC frames.
//
// A wrong byte here does not give a quiet or a short file, it gives one a
// phone will not open at all. So: every size and every offset in the file is
// read back and checked against the frames that went in, and (on a Mac) real
// AAC is put through it and played back by the system's own decoder, which is
// the one an iPhone uses.

import { describe, it, expect } from "vitest"
import { AudioFormatError } from "./errors"
import {
  AAC_FRAME_SAMPLES,
  aacAudioSpecificConfig,
  openM4aMuxer,
  readAacAudioSpecificConfig,
  readAdtsHeader,
  usableAacConfig,
  type M4aTrack,
} from "./m4a-muxer"
import { openWavWriter } from "./wav-writer"
import {
  HAS_CORE_AUDIO,
  SAFARI_AAC_DESCRIPTION_48K_MONO,
  be32,
  coreAudioAacFrames,
  coreAudioDecode,
  coreAudioInfo,
  db,
  m4aTiming,
  memorySink,
  mp4Boxes,
  mp4Find,
  rms,
  sine,
} from "./__test__/helpers"

const TRACK: M4aTrack = { sampleRate: 48000, channels: 1, bitrate: 96_000 }

/** Frames of differing sizes whose bytes say which frame they are. */
function testFrames(count: number): Uint8Array[] {
  return Array.from({ length: count }, (_, i) => new Uint8Array(20 + (i % 9)).fill(i & 0xff))
}

async function mux(frames: readonly Uint8Array[], track: M4aTrack = TRACK, config?: Uint8Array) {
  const sink = memorySink()
  const muxer = await openM4aMuxer(sink, track)
  if (config) muxer.setDecoderConfig(config)
  for (const frame of frames) muxer.addFrame(frame)
  const result = await muxer.close()
  return { bytes: sink.bytes(), result, sink }
}

const flat = (frames: readonly Uint8Array[]) => frames.flatMap((f) => [...f])

describe("M4A layout", () => {
  it("is three boxes that fill the file exactly: what it is, the audio, the index", async () => {
    const frames = testFrames(100)
    const { bytes, result } = await mux(frames)
    const top = mp4Boxes(bytes)
    expect(top.map((b) => b.type)).toEqual(["ftyp", "mdat", "moov"])
    expect(result).toEqual({ frames: 100, byteLength: bytes.length })
    expect(String.fromCharCode(...top[0]!.body.subarray(0, 4))).toBe("M4A ")
    // The audio box holds the frames end to end and nothing else.
    expect([...top[1]!.body]).toEqual(flat(frames))
  })

  it("every box inside the index nests exactly, down to the last table", async () => {
    const { bytes } = await mux(testFrames(100))
    const kids = (path: string) => {
      const parent = mp4Find(bytes, path)
      return mp4Boxes(bytes, parent.offset + 8, parent.offset + parent.size).map((b) => b.type)
    }
    expect(kids("moov")).toEqual(["mvhd", "trak"])
    expect(kids("moov/trak")).toEqual(["tkhd", "mdia"])
    expect(kids("moov/trak/mdia")).toEqual(["mdhd", "hdlr", "minf"])
    expect(kids("moov/trak/mdia/minf")).toEqual(["smhd", "dinf", "stbl"])
    expect(kids("moov/trak/mdia/minf/stbl")).toEqual(["stsd", "stts", "stsc", "stsz", "stco"])
    // The fixed-size boxes are the sizes the format gives them.
    expect(mp4Find(bytes, "moov/mvhd").size).toBe(108)
    expect(mp4Find(bytes, "moov/trak/tkhd").size).toBe(92)
    expect(mp4Find(bytes, "moov/trak/mdia/mdhd").size).toBe(32)
  })

  it("the index lists every frame's size, and each group's offset lands on that group's first frame", async () => {
    const frames = testFrames(100) // 47 + 47 + 6
    const { bytes } = await mux(frames)
    const stbl = "moov/trak/mdia/minf/stbl"

    const stsz = mp4Find(bytes, `${stbl}/stsz`).body
    expect(be32(stsz, 4)).toBe(0) // sizes differ, so they are listed
    expect(be32(stsz, 8)).toBe(100)
    expect(Array.from({ length: 100 }, (_, i) => be32(stsz, 12 + i * 4))).toEqual(frames.map((f) => f.length))

    const stco = mp4Find(bytes, `${stbl}/stco`).body
    expect(be32(stco, 4)).toBe(3)
    const offsets = [0, 1, 2].map((i) => be32(stco, 8 + i * 4))
    expect(offsets[0]).toBe(28 + 8)
    offsets.forEach((offset, group) => {
      const first = frames[group * 47]!
      expect([...bytes.subarray(offset, offset + first.length)]).toEqual([...first])
    })

    // Groups of 47 from the first, then the last group of 6.
    const stsc = mp4Find(bytes, `${stbl}/stsc`).body
    expect(Array.from({ length: 7 }, (_, i) => be32(stsc, 4 + i * 4))).toEqual([2, 1, 47, 1, 3, 6, 1])

    // Every frame lasts 1024 samples.
    const stts = mp4Find(bytes, `${stbl}/stts`).body
    expect([be32(stts, 4), be32(stts, 8), be32(stts, 12)]).toEqual([1, 100, 1024])
  })

  it.each<[number, number[]]>([
    [1, [1, 1, 1, 1]],
    [47, [1, 1, 47, 1]],
    [48, [2, 1, 47, 1, 2, 1, 1]],
    [94, [1, 1, 47, 1]],
  ])("%i frames: the grouping table is right at the edges", async (count, expected) => {
    const { bytes } = await mux(testFrames(count))
    const stsc = mp4Find(bytes, "moov/trak/mdia/minf/stbl/stsc").body
    expect(Array.from({ length: expected.length }, (_, i) => be32(stsc, 4 + i * 4))).toEqual(expected)
    expect(stsc.length).toBe(4 + expected.length * 4)
  })

  it("says how long it is, in samples of its own rate, in all three places a player looks", async () => {
    const { bytes } = await mux(testFrames(100), { sampleRate: 44100, channels: 2, bitrate: 128_000 })
    const mvhd = mp4Find(bytes, "moov/mvhd").body
    const tkhd = mp4Find(bytes, "moov/trak/tkhd").body
    const mdhd = mp4Find(bytes, "moov/trak/mdia/mdhd").body
    expect([be32(mvhd, 12), be32(mvhd, 16)]).toEqual([44100, 100 * AAC_FRAME_SAMPLES])
    expect(be32(tkhd, 20)).toBe(100 * AAC_FRAME_SAMPLES)
    expect([be32(mdhd, 12), be32(mdhd, 16)]).toEqual([44100, 100 * AAC_FRAME_SAMPLES])
  })

  it("describes the audio: AAC, its channels, its rate, and the decoder's two bytes", async () => {
    const { bytes } = await mux(testFrames(3), { sampleRate: 44100, channels: 2, bitrate: 128_000 })
    const stsd = mp4Find(bytes, "moov/trak/mdia/minf/stbl/stsd")
    // stsd: version/flags, entry count, then the one entry.
    const [mp4a] = mp4Boxes(bytes, stsd.offset + 16, stsd.offset + stsd.size)
    expect(mp4a!.type).toBe("mp4a")
    const view = new DataView(mp4a!.body.buffer, mp4a!.body.byteOffset)
    expect(view.getUint16(6)).toBe(1) // data reference
    expect(view.getUint16(16)).toBe(2) // channels
    expect(view.getUint16(18)).toBe(16)
    expect(view.getUint32(24)).toBe(44100 * 65536)
    const [esds] = mp4Boxes(bytes, mp4a!.offset + 8 + 28, mp4a!.offset + mp4a!.size)
    expect(esds!.type).toBe("esds")
    expect([...esds!.body]).toEqual([
      0, 0, 0, 0, // version, flags
      0x03, 25, 0, 0, 0, // the stream: 25 bytes follow
      0x04, 17, 0x40, 0x15, 0, 0, 0, // how to decode it: MPEG-4 audio, an audio stream
      0, 0x01, 0xf4, 0x00, 0, 0x01, 0xf4, 0x00, // 128,000 bits a second, twice
      0x05, 2, 0x12, 0x10, // AAC-LC, 44.1 kHz, 2 channels
      0x06, 1, 0x02,
    ])
  })

  it("uses the encoder's own description of the audio when it gives one", async () => {
    // AAC-LC, 48 kHz, mono, with the optional "and no SBR" note on the end.
    const own = new Uint8Array([0x11, 0x88, 0x56, 0xe5, 0x00])
    const { bytes } = await mux(testFrames(3), TRACK, own)
    const stsd = mp4Find(bytes, "moov/trak/mdia/minf/stbl/stsd")
    const text = [...bytes.subarray(stsd.offset, stsd.offset + stsd.size)]
    const at = text.findIndex((_, i) => text[i] === 0x05 && text[i + 1] === 5)
    expect(text.slice(at + 2, at + 7)).toEqual([...own])
  })

  it("the decoder's two bytes, for the rates and channel counts on offer", () => {
    expect([...aacAudioSpecificConfig(48000, 1)]).toEqual([0x11, 0x88])
    expect([...aacAudioSpecificConfig(48000, 2)]).toEqual([0x11, 0x90])
    expect([...aacAudioSpecificConfig(44100, 1)]).toEqual([0x12, 0x08])
    expect([...aacAudioSpecificConfig(44100, 2)]).toEqual([0x12, 0x10])
    expect(() => aacAudioSpecificConfig(12345, 1)).toThrow(/12345/)
  })

  it("a file with no audio is still a file that opens", async () => {
    const { bytes } = await mux([])
    expect(mp4Boxes(bytes).map((b) => b.type)).toEqual(["ftyp", "mdat", "moov"])
    expect(be32(mp4Find(bytes, "moov/trak/mdia/minf/stbl/stsz").body, 8)).toBe(0)
  })
})

/** The decoder's config as the file states it: the body of the `0x05`
 *  descriptor inside `esds`. */
function configInFile(bytes: Uint8Array): number[] {
  const stsd = mp4Find(bytes, "moov/trak/mdia/minf/stbl/stsd")
  const [mp4a] = mp4Boxes(bytes, stsd.offset + 16, stsd.offset + stsd.size)
  const [esds] = mp4Boxes(bytes, mp4a!.offset + 8 + 28, mp4a!.offset + mp4a!.size)
  const body = esds!.body
  // version/flags (4), 0x03 + length (2) + 3, 0x04 + length (2) + 13, then 0x05.
  const at = 4 + 2 + 3 + 2 + 13
  expect(body[at]).toBe(0x05)
  return [...body.subarray(at + 2, at + 2 + body[at + 1]!)]
}

/** A stream descriptor around `config`, with one-byte lengths (the short
 *  form; Safari's uses the four-byte form). */
function esDescriptor(config: readonly number[]): Uint8Array {
  const decoder = [0x04, 13 + 2 + config.length, 0x40, 0x15, 0, 0, 0, 0, 1, 0x77, 0, 0, 1, 0x77, 0, 0x05, config.length, ...config]
  return new Uint8Array([0x03, 3 + decoder.length + 3, 0, 0, 0, ...decoder, 0x06, 1, 0x02])
}

// AQU-2489 (review, Nov 9): the encoder's "description" is written where a
// decoder reads its first two bytes, so a wrong one is a file that will not
// open anywhere. Safari's is wrong (WebKit bug 302253): it is never trusted
// as it comes.
describe("M4A: what the encoder says about the audio is checked, never trusted", () => {
  const MONO_48K = [0x11, 0x88]

  it("reads a config: the kind of AAC, the rate, the channels", () => {
    expect(readAacAudioSpecificConfig(new Uint8Array([0x11, 0x88]))).toMatchObject({ objectType: 2, sampleRate: 48000, channels: 1, frameSamples: 1024 })
    expect(readAacAudioSpecificConfig(new Uint8Array([0x12, 0x10]))).toMatchObject({ objectType: 2, sampleRate: 44100, channels: 2 })
    // Object type 5 is HE-AAC; 0x2b is 22.05 kHz... a different thing entirely.
    expect(readAacAudioSpecificConfig(new Uint8Array([0x2b, 0x92, 0x08, 0x00]))).toMatchObject({ objectType: 5 })
    // A rate written out in full (index 15, then 24 bits of 48000) reads the same.
    expect(readAacAudioSpecificConfig(new Uint8Array([0x17, 0x80, 0x5d, 0xc0, 0x08]))).toMatchObject({ objectType: 2, sampleRate: 48000, channels: 1 })
    expect(readAacAudioSpecificConfig(new Uint8Array([0x11]))).toBeNull()
    expect(readAacAudioSpecificConfig(new Uint8Array(0))).toBeNull()
  })

  it("Safari's 39-byte wrapper is opened and the two bytes inside it are used", async () => {
    expect(SAFARI_AAC_DESCRIPTION_48K_MONO.length).toBe(39)
    expect([...usableAacConfig(SAFARI_AAC_DESCRIPTION_48K_MONO, TRACK)!]).toEqual(MONO_48K)
    const { bytes } = await mux(testFrames(3), TRACK, SAFARI_AAC_DESCRIPTION_48K_MONO)
    expect(configInFile(bytes)).toEqual(MONO_48K)
  })

  it("the same wrapper in its other shapes: short lengths, a whole esds box, or starting part-way in", async () => {
    const short = esDescriptor(MONO_48K)
    const esdsBox = new Uint8Array([0, 0, 0, 12 + short.length, 0x65, 0x73, 0x64, 0x73, 0, 0, 0, 0, ...short])
    const fromDecoderConfig = short.subarray(5, short.length - 3)
    const fromSpecificInfo = new Uint8Array([0x05, 2, ...MONO_48K])
    for (const wrapped of [short, esdsBox, fromDecoderConfig, fromSpecificInfo]) {
      expect([...usableAacConfig(wrapped, TRACK)!]).toEqual(MONO_48K)
      expect(configInFile((await mux(testFrames(3), TRACK, wrapped)).bytes)).toEqual(MONO_48K)
    }
    // An inner config with the optional tail is kept whole.
    expect([...usableAacConfig(esDescriptor([0x11, 0x88, 0x56, 0xe5, 0x00]), TRACK)!]).toEqual([0x11, 0x88, 0x56, 0xe5, 0x00])
  })

  it.each<[string, number[]]>([
    ["a config for stereo", [0x11, 0x90]],
    ["a config for 44.1 kHz", [0x12, 0x08]],
    ["a config for another kind of AAC (HE-AAC)", [0x2b, 0x92, 0x08, 0x00]],
    ["a config for 960-sample frames", [0x11, 0x8c]],
    ["a wrapper around the wrong config", [...esDescriptor([0x12, 0x10])]],
    ["a wrapper cut off before the config", [...SAFARI_AAC_DESCRIPTION_48K_MONO.subarray(0, 28)]],
    ["a wrapper with nothing in it", [0x03, 0x00]],
    ["one byte", [0x11]],
    ["nothing", []],
    ["39 bytes of anything", Array.from({ length: 39 }, (_, i) => (i * 37 + 11) & 0xff)],
    ["a plausible start with far too much after it", [0x11, 0x88, ...Array<number>(30).fill(0)]],
  ])("%s is not used: the file gets the writer's own two bytes for the format it was asked for", async (_what, description) => {
    expect(usableAacConfig(new Uint8Array(description), TRACK)).toBeNull()
    const { bytes } = await mux(testFrames(3), TRACK, new Uint8Array(description))
    expect(configInFile(bytes)).toEqual(MONO_48K)
  })

  it("a good description after a bad one is used, and a bad one after a good one changes nothing", async () => {
    const sink = memorySink()
    const muxer = await openM4aMuxer(sink, TRACK)
    muxer.setDecoderConfig(new Uint8Array([0x11, 0x88, 0x56, 0xe5, 0x00]))
    muxer.setDecoderConfig(new Uint8Array([0x12, 0x10]))
    muxer.addFrame(new Uint8Array(20))
    await muxer.close()
    expect(configInFile(sink.bytes())).toEqual([0x11, 0x88, 0x56, 0xe5, 0x00])
  })
})

// AQU-2489 (review, Nov 9): the other AAC framing. Not seen from any browser,
// but if an encoder ever hands back frames with ADTS headers on, they used to
// go into the file as they were: it opened, showed the right length, and
// failed the moment it was played.
describe("M4A: frames that arrive with ADTS headers on", () => {
  /** An ADTS header for AAC-LC around `payload`. */
  function adts(payload: Uint8Array, o: { rateIndex?: number; channels?: number; profile?: number; checksum?: boolean; blocks?: number } = {}): Uint8Array {
    const head = o.checksum ? 9 : 7
    const length = head + payload.length
    const out = new Uint8Array(length)
    out[0] = 0xff
    out[1] = 0xf0 | (o.checksum ? 0 : 1)
    out[2] = ((o.profile ?? 1) << 6) | ((o.rateIndex ?? 3) << 2) | ((o.channels ?? 1) >> 2)
    out[3] = (((o.channels ?? 1) & 3) << 6) | (length >> 11)
    out[4] = (length >> 3) & 0xff
    out[5] = ((length & 7) << 5) | 0x1f
    out[6] = 0xfc | (o.blocks ?? 0)
    out.set(payload, head)
    return out
  }

  it("reads an ADTS header, and says no to a frame that only looks a little like one", () => {
    const payload = new Uint8Array(100).fill(9)
    expect(readAdtsHeader(adts(payload))).toEqual({ headerBytes: 7, objectType: 2, sampleRate: 48000, channels: 1, blocks: 1 })
    expect(readAdtsHeader(adts(payload, { checksum: true, rateIndex: 4, channels: 2 }))).toEqual({
      headerBytes: 9, objectType: 2, sampleRate: 44100, channels: 2, blocks: 1,
    })
    // The length a header states must be the frame's own length.
    expect(readAdtsHeader(adts(payload).subarray(0, 50))).toBeNull()
    expect(readAdtsHeader(new Uint8Array([0xff, 0xf1, 0x4c, 0x40, 0x00, 0x1f, 0xfc, 1, 2, 3]))).toBeNull()
    expect(readAdtsHeader(new Uint8Array([0x21, 0x1b, 0x8c, 0x00, 0x00, 0x00, 0x00, 0x00]))).toBeNull()
    expect(readAdtsHeader(new Uint8Array(3))).toBeNull()
  })

  it("the headers are taken off: the file holds the bare frames, with and without the checksum", async () => {
    const payloads = testFrames(60)
    const plain = await mux(payloads)
    const framed = await mux(payloads.map((p, i) => adts(p, { checksum: i % 2 === 1 })))
    expect(framed.bytes).toEqual(plain.bytes)
  })

  it.each<[string, Parameters<typeof adts>[1]]>([
    ["another rate", { rateIndex: 4 }],
    ["another channel count", { channels: 2 }],
    ["another kind of AAC", { profile: 0 }],
    ["more than one block of audio to a frame", { blocks: 1 }],
  ])("ADTS frames for %s than the file was opened for are refused as an encoder failure", async (_what, options) => {
    const muxer = await openM4aMuxer(memorySink(), TRACK)
    expect(() => muxer.addFrame(adts(new Uint8Array(50), options))).toThrow(
      expect.objectContaining({ name: "AudioFormatError", code: "encode-failed" }),
    )
  })

  it("a stream that starts with ADTS headers and then drops them is refused; one that starts bare is never searched for headers", async () => {
    const framed = await openM4aMuxer(memorySink(), TRACK)
    framed.addFrame(adts(new Uint8Array(50)))
    expect(() => framed.addFrame(new Uint8Array(50))).toThrow(expect.objectContaining({ code: "encode-failed" }))

    const lookalike = adts(new Uint8Array(50).fill(3))
    const bare = await mux([new Uint8Array(40).fill(1), lookalike])
    expect([...mp4Boxes(bare.bytes)[1]!.body]).toEqual([...new Uint8Array(40).fill(1), ...lookalike])
  })
})

// AQU-2489 (review, Nov 9): an AAC encoder puts a short lead-in before the
// audio and pads the last frame. The file used to say nothing about either.
describe("M4A: where the real audio starts and ends", () => {
  async function muxTimed(frameCount: number, timing: { audioSamples: number; primingSamples: number }, track: M4aTrack = TRACK) {
    const sink = memorySink()
    const muxer = await openM4aMuxer(sink, track)
    for (const frame of testFrames(frameCount)) muxer.addFrame(frame)
    const result = await muxer.close(timing)
    return { bytes: sink.bytes(), result }
  }

  it("an edit list says: start after the lead-in, play exactly the mix; and the stated length is the mix's", async () => {
    // 144,000 samples through Apple's encoder: 143 frames, 2,112 of lead-in, 320 of padding.
    const { bytes, result } = await muxTimed(143, { audioSamples: 144_000, primingSamples: 2112 })
    expect(result.byteLength).toBe(bytes.length)
    const timing = m4aTiming(bytes)
    expect(timing.edit).toEqual({ duration: 144_000, mediaTime: 2112, rate: 1 })
    expect(timing.movieDuration).toBe(144_000)
    expect(timing.trackDuration).toBe(144_000)
    // The frames themselves are still all counted where the frames are counted.
    expect(timing.mediaDuration).toBe(143 * AAC_FRAME_SAMPLES)
    const kids = (path: string) => {
      const parent = mp4Find(bytes, path)
      return mp4Boxes(bytes, parent.offset + 8, parent.offset + parent.size).map((b) => b.type)
    }
    expect(kids("moov")).toEqual(["mvhd", "trak", "udta"])
    expect(kids("moov/trak")).toEqual(["tkhd", "edts", "mdia"])
    expect(kids("moov/trak/edts")).toEqual(["elst"])
  })

  it("the iTunSMPB note says the same, in the form Apple's own writer uses: lead-in, padding, real length", async () => {
    const { bytes } = await muxTimed(143, { audioSamples: 144_000, primingSamples: 2112 })
    expect(m4aTiming(bytes).iTunSMPB).toBe(
      " 00000000 00000840 00000140 0000000000023280 00000000 00000000 00000000 00000000 00000000 00000000 00000000 00000000",
    )
  })

  it("no lead-in is said as plainly: start at the first sample", async () => {
    const { bytes } = await muxTimed(47, { audioSamples: 48_000, primingSamples: 0 }, { sampleRate: 44100, channels: 2, bitrate: 128_000 })
    const timing = m4aTiming(bytes)
    expect(timing.edit).toEqual({ duration: 48_000, mediaTime: 0, rate: 1 })
    expect(timing.iTunSMPB).toMatch(/^ 00000000 00000000 00000080 000000000000BB80 /)
  })

  it("never points past the frames it has: a lead-in or a length that does not fit is cut to what is there", async () => {
    const { bytes } = await muxTimed(10, { audioSamples: 20_000, primingSamples: 2112 })
    const timing = m4aTiming(bytes)
    expect(timing.edit).toEqual({ duration: 10 * 1024 - 2112, mediaTime: 2112, rate: 1 })
    expect(timing.movieDuration).toBe(10 * 1024 - 2112)
    const empty = await muxTimed(0, { audioSamples: 0, primingSamples: 2112 })
    expect(m4aTiming(empty.bytes)).toMatchObject({ edit: null, movieDuration: 0, mediaDuration: 0 })
  })

  it("closed without being told, the file is as before: no edit list, no note, every frame counted", async () => {
    const { bytes } = await mux(testFrames(10))
    expect(m4aTiming(bytes)).toEqual({ edit: null, movieDuration: 10_240, trackDuration: 10_240, mediaDuration: 10_240, iTunSMPB: null })
  })
})

describe("M4A streaming", () => {
  it("frames reach the sink in batches as they come, and close goes back once for the audio's size", async () => {
    const sink = memorySink()
    const muxer = await openM4aMuxer(sink, TRACK)
    expect(sink.writes).toBe(1) // the opening boxes
    const frame = () => new Uint8Array(1000).fill(7)
    for (let i = 0; i < 300; i += 1) muxer.addFrame(frame())
    await muxer.settled()
    // 300,000 bytes: one full 256 KB batch has gone, the rest is waiting.
    expect(sink.writes).toBe(2)
    expect(sink.bytes().length).toBe(36 + 263_000)
    // Until close, the audio box says "to the end of the file".
    expect(be32(sink.bytes(), 28)).toBe(0)

    await muxer.close()
    expect(sink.patches).toEqual([{ position: 28, length: 4 }])
    expect(be32(sink.bytes(), 28)).toBe(8 + 300_000)
    expect(mp4Boxes(sink.bytes()).map((b) => b.type)).toEqual(["ftyp", "mdat", "moov"])
  })

  it("a 3.5-hour mix keeps about 2.4 MB of index and nothing else", async () => {
    // 3.5 h at 48 kHz is 590,625 frames. Sizes only, one byte of audio each.
    const sink = memorySink()
    const muxer = await openM4aMuxer(sink, TRACK)
    const one = new Uint8Array(1)
    const count = Math.ceil((3.5 * 3600 * 48000) / AAC_FRAME_SAMPLES)
    for (let i = 0; i < count; i += 1) muxer.addFrame(one)
    const result = await muxer.close()
    expect(result.frames).toBe(590_625)
    const moov = mp4Boxes(sink.bytes())[2]!
    expect(moov.size).toBeGreaterThan(2_300_000)
    expect(moov.size).toBeLessThan(2_500_000)
    expect(be32(mp4Find(sink.bytes(), "moov/mvhd").body, 16)).toBe(590_625 * 1024)
  })

  it("a sink that fails is reported, not swallowed", async () => {
    const sink = memorySink()
    const muxer = await openM4aMuxer(sink, TRACK)
    sink.write = () => {
      throw new Error("disk full")
    }
    for (let i = 0; i < 300; i += 1) muxer.addFrame(new Uint8Array(1000))
    await expect(muxer.settled()).rejects.toThrow("disk full")
    await expect(muxer.close()).rejects.toThrow("disk full")
  })

  it("past the size limit the frame is refused in words", async () => {
    const sink = memorySink()
    const muxer = await openM4aMuxer(sink, TRACK, { sizeLimit: 36 + 100 })
    muxer.addFrame(new Uint8Array(60))
    muxer.addFrame(new Uint8Array(40))
    let refused: unknown
    try {
      muxer.addFrame(new Uint8Array(1))
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(AudioFormatError)
    expect((refused as AudioFormatError).code).toBe("too-large")
    // What fitted is still a whole file.
    const result = await muxer.close()
    expect(result.frames).toBe(2)
    expect(mp4Boxes(sink.bytes())[1]!.size).toBe(108)
  })
})

// Real AAC, made by Core Audio's encoder (the one Safari and Chrome use on a
// Mac), put in OUR file, and read back by Core Audio's decoder. This is the
// nearest thing to "does a phone play it" that runs without a browser.
describe.skipIf(!HAS_CORE_AUDIO)("M4A played back by macOS's own decoder (Mac only)", () => {
  it.each([
    [48000, 1, 96_000],
    [48000, 2, 128_000],
    [44100, 1, 96_000],
    [44100, 2, 128_000],
  ] as const)("%i Hz, %i channel(s): opens, and the tone is there at its level and length", async (sampleRate, channels, bitrate) => {
    const seconds = 2
    const tone = sine(1000, sampleRate, sampleRate * seconds, 0.5)
    const wavSink = memorySink()
    const wav = await openWavWriter({ container: "wav", bitDepth: 16, sampleRate, channels }, wavSink)
    await wav.write([tone])
    await wav.close()

    const aac = coreAudioAacFrames(wavSink.bytes(), bitrate)
    expect(aac.channels).toBe(channels)
    const { bytes } = await mux(aac.frames, { sampleRate, channels, bitrate })
    const decoded = coreAudioDecode(bytes, "m4a")

    expect(decoded.sampleRate).toBe(sampleRate)
    expect(decoded.channels.length).toBe(channels)
    // Every frame that went in is decoded: nothing lost to a wrong index.
    const length = decoded.channels[0]!.length
    expect(length).toBeGreaterThanOrEqual(tone.length)
    expect(length).toBeLessThanOrEqual(aac.frames.length * AAC_FRAME_SAMPLES)
    for (const channel of decoded.channels) {
      // The middle second, clear of the encoder's lead-in and tail.
      const from = Math.floor(sampleRate / 2)
      const to = from + sampleRate
      expect(Math.abs(db(rms(channel, from, to) / (0.5 / Math.SQRT2)))).toBeLessThan(0.2)
      let crossings = 0
      for (let i = from + 1; i < to; i += 1) if (channel[i - 1]! < 0 && channel[i]! >= 0) crossings += 1
      expect(Math.abs(crossings - 1000)).toBeLessThanOrEqual(1)
    }
  })
})

// AQU-2489 (review, Nov 9): the reviewer's probe, kept. Real AAC from Core
// Audio, with the exact description Safari gives (WebKit bug 302253), used to
// make a file `afinfo` could not open ("AudioFileOpenURL failed").
describe.skipIf(!HAS_CORE_AUDIO)("M4A from what Safari's encoder hands back, opened by macOS's own tools (Mac only)", () => {
  async function realAac() {
    const tone = sine(1000, 48000, 96_000, 0.5)
    const wavSink = memorySink()
    const wav = await openWavWriter({ container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 }, wavSink)
    await wav.write([tone])
    await wav.close()
    return coreAudioAacFrames(wavSink.bytes(), 96_000)
  }

  function expectTheTone(bytes: Uint8Array) {
    const decoded = coreAudioDecode(bytes, "m4a")
    expect(decoded.sampleRate).toBe(48000)
    expect(decoded.channels.length).toBe(1)
    const channel = decoded.channels[0]!
    expect(channel.length).toBeGreaterThanOrEqual(96_000)
    expect(Math.abs(db(rms(channel, 24_000, 72_000) / (0.5 / Math.SQRT2)))).toBeLessThan(0.2)
  }

  it("Safari's 39-byte description: afinfo opens the file as 48 kHz mono AAC, and afconvert decodes the tone", async () => {
    const aac = await realAac()
    const { bytes } = await mux(aac.frames, TRACK, SAFARI_AAC_DESCRIPTION_48K_MONO)
    const info = coreAudioInfo(bytes, "m4a")
    expect(info).toMatch(/1 ch,\s+48000 Hz,\s+aac/)
    expect(info).toMatch(new RegExp(`audio packets: ${aac.frames.length}\\b`))
    expectTheTone(bytes)
  })

  it("frames with ADTS headers on: the file still decodes to the tone (it used to open and then fail to play)", async () => {
    const aac = await realAac()
    const { bytes } = await mux(aac.adtsFrames, TRACK)
    expect(coreAudioInfo(bytes, "m4a")).toMatch(/1 ch,\s+48000 Hz,\s+aac/)
    expectTheTone(bytes)
    expect(bytes).toEqual((await mux(aac.frames, TRACK)).bytes)
  })
})
