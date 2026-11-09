// AQU-2489 (Sam, Nov 9): the M4A file around the AAC frames.
//
// A wrong byte here does not give a quiet or a short file, it gives one a
// phone will not open at all. So: every size and every offset in the file is
// read back and checked against the frames that went in, and (on a Mac) real
// AAC is put through it and played back by the system's own decoder, which is
// the one an iPhone uses.

import { describe, it, expect } from "vitest"
import { AudioFormatError } from "./errors"
import { AAC_FRAME_SAMPLES, aacAudioSpecificConfig, openM4aMuxer, type M4aTrack } from "./m4a-muxer"
import { openWavWriter } from "./wav-writer"
import {
  HAS_CORE_AUDIO,
  be32,
  coreAudioAacFrames,
  coreAudioDecode,
  db,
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
    const own = new Uint8Array([0x11, 0x90, 0x56, 0xe5, 0x00])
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
