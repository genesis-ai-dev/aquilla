// AQU-2489 (Sam, Nov 9): writing an M4A through the browser's AAC encoder.
//
// Node has no AudioEncoder, so these run against a stand-in (see
// `fakeAudioCodecs`). They prove everything AROUND the codec: the question put
// to the browser, the "this browser can't" answer, what the encoder is fed,
// that every frame it returns is in the file, and what a failure looks like.
// Whether a real browser's AAC sounds right can only be checked in a browser.

import { describe, it, expect } from "vitest"
import type { M4aFileFormat } from "./formats"
import { browserAudioCodecs, m4aWriteSupport, openM4aWriter } from "./m4a-writer"
import { openWavWriter } from "./wav-writer"
import {
  HAS_CORE_AUDIO,
  SAFARI_AAC_DESCRIPTION_48K_MONO,
  be32,
  coreAudioAacFrames,
  coreAudioDecode,
  coreAudioInfo,
  db,
  fakeAudioCodecs,
  inChunks,
  m4aTiming,
  memorySink,
  mp4Boxes,
  mp4Find,
  noise,
  rms,
  sine,
} from "./__test__/helpers"

const MONO: M4aFileFormat = { container: "m4a", sampleRate: 48000, channels: 1, bitrate: 96_000 }
const STEREO: M4aFileFormat = { container: "m4a", sampleRate: 48000, channels: 2, bitrate: 128_000 }

describe("can this browser write M4A?", () => {
  it("Node has no audio encoder, and says so instead of throwing", async () => {
    expect(browserAudioCodecs()).toBeNull()
    expect(await m4aWriteSupport(MONO)).toEqual({ canWrite: false, reason: "no-audio-encoder" })
  })

  it("asks the browser about exactly the file it would write: AAC-LC, the rate, the channels, the bit rate", async () => {
    const { codecs, log } = fakeAudioCodecs()
    expect(await m4aWriteSupport(STEREO, codecs)).toEqual({ canWrite: true })
    expect(log.asked).toEqual([{ codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 128_000 }])
  })

  it("an encoder with no AAC (Firefox, Linux) is a plain 'no', whether it answers or throws", async () => {
    expect(await m4aWriteSupport(MONO, fakeAudioCodecs({ supported: false }).codecs)).toEqual({
      canWrite: false,
      reason: "no-aac-encoder",
    })
    expect(await m4aWriteSupport(MONO, fakeAudioCodecs({ supportThrows: true }).codecs)).toEqual({
      canWrite: false,
      reason: "no-aac-encoder",
    })
  })

  it("opening a file a browser cannot write is refused before anything is written", async () => {
    for (const codecs of [null, fakeAudioCodecs({ supported: false }).codecs]) {
      const sink = memorySink()
      await expect(openM4aWriter(MONO, sink, { codecs })).rejects.toMatchObject({
        name: "AudioFormatError",
        code: "cannot-write",
      })
      expect(sink.bytes().length).toBe(0)
    }
  })
})

async function writeM4a(format: M4aFileFormat, chunks: readonly (readonly Float32Array[])[], options: Parameters<typeof fakeAudioCodecs>[0] = {}) {
  const fake = fakeAudioCodecs(options)
  const sink = memorySink()
  const writer = await openM4aWriter(format, sink, { codecs: fake.codecs })
  for (const chunk of chunks) await writer.write(chunk)
  const result = await writer.close()
  return { bytes: sink.bytes(), result, log: fake.log }
}

describe("M4A writer", () => {
  it("feeds the encoder a tenth of a second at a time, in order, and lets go of each piece", async () => {
    const audio = noise(48_000 + 100, 21)
    const { log } = await writeM4a(MONO, [[audio]])
    expect(log.configured).toEqual([{ codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 1, bitrate: 96_000 }])
    expect(log.fed.map((f) => f.frames)).toEqual([...Array<number>(10).fill(4800), 100])
    expect(log.fed.every((f) => f.format === "f32-planar" && f.sampleRate === 48000 && f.channels === 1 && f.closed)).toBe(true)
    expect(log.fed.map((f) => f.timestamp).slice(0, 3)).toEqual([0, 100_000, 200_000])
    // Put back together, what the encoder was given is the audio.
    const joined = new Float32Array(audio.length)
    let at = 0
    for (const f of log.fed) {
      joined.set(f.planes[0]!, at)
      at += f.frames
    }
    expect(joined).toEqual(audio)
  })

  it("one stream into a stereo file goes to both channels; two go left and right", async () => {
    const left = sine(440, 48000, 4800, 0.5)
    const right = sine(880, 48000, 4800, 0.25)
    const dual = await writeM4a(STEREO, [[left]])
    expect(dual.log.fed[0]!.channels).toBe(2)
    expect(dual.log.fed[0]!.planes[0]).toEqual(left)
    expect(dual.log.fed[0]!.planes[1]).toEqual(left)
    const real = await writeM4a(STEREO, [[left, right]])
    expect(real.log.fed[0]!.planes[0]).toEqual(left)
    expect(real.log.fed[0]!.planes[1]).toEqual(right)
  })

  it("every frame the encoder hands back is in the file, in order, and in its index", async () => {
    const { bytes, result, log } = await writeM4a(MONO, [[noise(48_000, 5)]])
    // 48,000 samples is 46 full AAC frames and one part-frame the encoder pads.
    expect(log.frames.length).toBe(47)
    expect(result).toEqual({ frames: 48_000, byteLength: bytes.length })
    const [, mdat] = mp4Boxes(bytes)
    expect([...mdat!.body]).toEqual(log.frames.flatMap((f) => [...f]))
    const stsz = mp4Find(bytes, "moov/trak/mdia/minf/stbl/stsz").body
    expect(Array.from({ length: 47 }, (_, i) => be32(stsz, 12 + i * 4))).toEqual(log.frames.map((f) => f.length))
    expect(log.encoderState()).toBe("closed")
  })

  it("written in uneven pieces is the same file as written at once", async () => {
    const left = noise(30_011, 3)
    const right = noise(30_011, 4)
    const whole = await writeM4a(STEREO, [[left, right]])
    const l = inChunks(left, [1, 7, 480, 4096, 333, 5000])
    const r = inChunks(right, [1, 7, 480, 4096, 333, 5000])
    const pieces = await writeM4a(STEREO, l.map((chunk, i) => [chunk, r[i]!]))
    expect(pieces.bytes).toEqual(whole.bytes)
  })

  it("the encoder's own description of the audio goes into the file; without one, the standard one does", async () => {
    const find = (bytes: Uint8Array, wanted: number[]) =>
      [...bytes].some((_, i) => wanted.every((b, k) => bytes[i + k] === b))
    const own = await writeM4a(MONO, [[noise(2048)]], { description: new Uint8Array([0x11, 0x88, 0x56, 0xe5]) })
    expect(find(own.bytes, [0x05, 4, 0x11, 0x88, 0x56, 0xe5])).toBe(true)
    const none = await writeM4a(STEREO, [[noise(2048)]], { description: null })
    expect(find(none.bytes, [0x05, 2, 0x11, 0x90])).toBe(true)
  })

  it("an encoder that fails part-way stops the export with a clear error", async () => {
    const fake = fakeAudioCodecs({ failAfterFrames: 10 })
    const writer = await openM4aWriter(MONO, memorySink(), { codecs: fake.codecs })
    const outcome = await (async () => {
      for (let i = 0; i < 20; i += 1) await writer.write([noise(4800, i)])
      return writer.close()
    })().catch((e: unknown) => e)
    expect(outcome).toMatchObject({ name: "AudioFormatError", code: "encode-failed" })
    expect((outcome as Error).message).toMatch(/gave up/)
    // And it stays stopped.
    await expect(writer.write([noise(10)])).rejects.toMatchObject({ code: "encode-failed" })
    writer.abort()
    expect(fake.log.encoderState()).toBe("closed")
  })

  it("the size limit is reported as too large, from whichever call comes next", async () => {
    const fake = fakeAudioCodecs()
    const writer = await openM4aWriter(MONO, memorySink(), { codecs: fake.codecs, sizeLimit: 36 + 40 })
    const outcome = await (async () => {
      for (let i = 0; i < 20; i += 1) await writer.write([noise(4800, i)])
      return writer.close()
    })().catch((e: unknown) => e)
    expect(outcome).toMatchObject({ name: "AudioFormatError", code: "too-large" })
  })

  it("a slow encoder is waited for: its queue stays short however much audio is handed over at once", async () => {
    // Six seconds in one write is 60 pieces; without waiting they would all queue.
    const { log, result } = await writeM4a(MONO, [[noise(48_000 * 6, 8)]], { slowMs: 1 })
    expect(log.fed.length).toBe(60)
    expect(log.maxQueued).toBeLessThanOrEqual(17)
    expect(log.maxQueued).toBeGreaterThan(10)
    expect(result.frames).toBe(48_000 * 6)
    expect(log.frames.length).toBe(Math.ceil((48_000 * 6) / 1024))
  })

  it("wrong channel counts and writes after the end are refused", async () => {
    const writer = await openM4aWriter(MONO, memorySink(), { codecs: fakeAudioCodecs().codecs })
    await expect(writer.write([noise(10), noise(10)])).rejects.toMatchObject({ code: "bad-input" })
    await writer.close()
    await expect(writer.write([noise(10)])).rejects.toMatchObject({ code: "bad-input" })
  })

  it("abort lets go of the browser's encoder", async () => {
    const fake = fakeAudioCodecs()
    const writer = await openM4aWriter(MONO, memorySink(), { codecs: fake.codecs })
    await writer.write([noise(4800)])
    writer.abort()
    expect(fake.log.encoderState()).toBe("closed")
  })
})

// AQU-2489 (review, Nov 9): what a real encoder can hand back that the writer
// used to pass straight into the file.
describe("M4A writer: what the encoder returns is checked", () => {
  const find = (bytes: Uint8Array, wanted: number[]) => [...bytes].some((_, i) => wanted.every((b, k) => bytes[i + k] === b))

  it("Safari's 39-byte description (WebKit bug 302253) is unwrapped: the file states the two bytes, not the wrapper", async () => {
    const { bytes } = await writeM4a(MONO, [[noise(4800)]], { description: SAFARI_AAC_DESCRIPTION_48K_MONO })
    expect(find(bytes, [0x05, 2, 0x11, 0x88, 0x06, 1, 0x02])).toBe(true)
    expect(find(bytes, [...SAFARI_AAC_DESCRIPTION_48K_MONO.subarray(0, 8)])).toBe(false)
  })

  it("a description for some other audio, an empty one, or none at all: the file states the format it was asked for", async () => {
    for (const description of [new Uint8Array([0x12, 0x10]), new Uint8Array(0), new Uint8Array(39).fill(0x55), null]) {
      const { bytes } = await writeM4a(MONO, [[noise(4800)]], { description })
      expect(find(bytes, [0x05, 2, 0x11, 0x88, 0x06, 1, 0x02])).toBe(true)
    }
  })

  it("the description may be handed over as an ArrayBuffer or as a view into a larger one", async () => {
    const padded = new Uint8Array(60)
    padded.set(SAFARI_AAC_DESCRIPTION_48K_MONO, 11)
    for (const description of [
      SAFARI_AAC_DESCRIPTION_48K_MONO.slice().buffer as unknown as Uint8Array,
      new DataView(padded.buffer, 11, 39) as unknown as Uint8Array,
    ]) {
      const { bytes } = await writeM4a(MONO, [[noise(4800)]], { description })
      expect(find(bytes, [0x05, 2, 0x11, 0x88, 0x06, 1, 0x02])).toBe(true)
    }
  })

  it("ADTS frames for some other audio than the file was opened for stop the export as an encoder failure", async () => {
    // A 44.1 kHz stereo ADTS header on every frame, into a 48 kHz mono file.
    const frame = new Uint8Array(57)
    frame.set([0xff, 0xf1, 0x50, 0x80, (57 >> 3) & 0xff, ((57 & 7) << 5) | 0x1f, 0xfc])
    const fake = fakeAudioCodecs({ realFrames: Array.from({ length: 8 }, () => frame) })
    const writer = await openM4aWriter(MONO, memorySink(), { codecs: fake.codecs })
    const outcome = await (async () => {
      await writer.write([noise(4800)])
      return writer.close()
    })().catch((e: unknown) => e)
    expect(outcome).toMatchObject({ name: "AudioFormatError", code: "encode-failed" })
    expect((outcome as Error).message).toMatch(/44100 Hz, 2 channel/)
    writer.abort()
  })

  // The whole path a Safari export takes, with everything real but the
  // browser: Core Audio's AAC (the encoder Safari uses), the description
  // Safari gives with it, our writer and container, and macOS's own tools to
  // open and decode the result. Nothing is played.
  describe.skipIf(!HAS_CORE_AUDIO)("opened by macOS's own tools (Mac only)", () => {
    async function realAac() {
      const tone = sine(1000, 48000, 96_000, 0.5)
      const wavSink = memorySink()
      const wav = await openWavWriter({ container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 }, wavSink)
      await wav.write([tone])
      await wav.close()
      return { tone, aac: coreAudioAacFrames(wavSink.bytes(), 96_000) }
    }

    it.each([
      ["Safari's 39-byte description and bare frames", "frames", SAFARI_AAC_DESCRIPTION_48K_MONO],
      ["no description and ADTS-framed frames", "adtsFrames", null],
      ["Safari's description AND ADTS-framed frames", "adtsFrames", SAFARI_AAC_DESCRIPTION_48K_MONO],
    ] as const)("%s: afinfo opens it as 48 kHz mono AAC and afconvert decodes the tone", async (_what, which, description) => {
      const { tone, aac } = await realAac()
      const { bytes } = await writeM4a(MONO, inChunks(tone, [4800, 1111]).map((c) => [c]), {
        realFrames: aac[which],
        description,
      })
      const info = coreAudioInfo(bytes, "m4a")
      expect(info).toMatch(/1 ch,\s+48000 Hz,\s+aac/)
      expect(info).toMatch(new RegExp(`audio packets: ${aac.frames.length}\\b`))
      const decoded = coreAudioDecode(bytes, "m4a")
      expect(decoded.sampleRate).toBe(48000)
      expect(decoded.channels.length).toBe(1)
      expect(Math.abs(db(rms(decoded.channels[0]!, 24_000, 72_000) / (0.5 / Math.SQRT2)))).toBeLessThan(0.2)
    })
  })
})

// AQU-2489 (review, Nov 9): the encoder's lead-in. The file used to say
// nothing about it, so Apple's players (which assume 2,112 samples when a
// file is silent on it) played the mix in place while everything built on
// ffmpeg played the lead-in too and put the mix 44 ms late; and the stated
// length counted the lead-in and the padding of the last frame.
describe("M4A writer: the lead-in and the real length are written into the file", () => {
  const frames = (count: number) => Array.from({ length: count }, (_, i) => new Uint8Array(30).fill(i + 1))

  it("an encoder that does not report its lead-in gets the standard 2,112 samples, and the stated length is the mix's", async () => {
    // 48,000 samples from an encoder with a 2,112 lead-in: 49 frames (50,176).
    const { bytes, result } = await writeM4a(MONO, [[noise(48_000)]], { realFrames: frames(49) })
    expect(result.frames).toBe(48_000)
    const timing = m4aTiming(bytes)
    expect(timing.edit).toEqual({ duration: 48_000, mediaTime: 2112, rate: 1 })
    expect(timing.movieDuration).toBe(48_000)
    expect(timing.trackDuration).toBe(48_000)
    expect(timing.mediaDuration).toBe(49 * 1024)
    // Lead-in 0x840, padding 64 (0x40), length 0xBB80.
    expect(timing.iTunSMPB).toMatch(/^ 00000000 00000840 00000040 000000000000BB80 /)
  })

  it("an encoder that reports its lead-in (a first frame stamped before zero) is taken at its word", async () => {
    // One frame of lead-in: the first frame is stamped 1024 samples early.
    const { bytes } = await writeM4a(MONO, [[noise(48_000)]], {
      realFrames: frames(49),
      firstTimestamp: -Math.round((1024 * 1_000_000) / 48000),
    })
    const timing = m4aTiming(bytes)
    expect(timing.edit).toEqual({ duration: 48_000, mediaTime: 1024, rate: 1 })
    expect(timing.iTunSMPB).toMatch(/^ 00000000 00000400 00000480 000000000000BB80 /)
  })

  it("frames stamped from zero report nothing: the standard lead-in still applies", async () => {
    const { bytes } = await writeM4a(MONO, [[noise(48_000)]], { realFrames: frames(49), firstTimestamp: 0 })
    expect(m4aTiming(bytes).edit).toEqual({ duration: 48_000, mediaTime: 2112, rate: 1 })
  })

  it("when the frames returned leave no room for 2,112, the lead-in is the whole frames that do fit, so no real audio is cut", async () => {
    // 48 frames is 1,152 more than the mix: room for one frame of lead-in.
    const one = await writeM4a(MONO, [[noise(48_000)]], { realFrames: frames(48) })
    expect(m4aTiming(one.bytes).edit).toEqual({ duration: 48_000, mediaTime: 1024, rate: 1 })
    // The stand-in encoder has no lead-in at all: 47 frames, 128 of padding.
    const none = await writeM4a(STEREO, [[noise(48_000)]])
    const timing = m4aTiming(none.bytes)
    expect(timing.edit).toEqual({ duration: 48_000, mediaTime: 0, rate: 1 })
    expect(timing.movieDuration).toBe(48_000)
    expect(timing.iTunSMPB).toMatch(/^ 00000000 00000000 00000080 000000000000BB80 /)
  })

  it("an empty file has no edit to make", async () => {
    const { bytes } = await writeM4a(MONO, [])
    expect(m4aTiming(bytes)).toMatchObject({ edit: null, movieDuration: 0 })
  })

  // Real AAC from Core Audio (2,112 samples of lead-in, as in Safari and in
  // Chrome on a Mac), measured with Apple's own reader. Nothing is played.
  describe.skipIf(!HAS_CORE_AUDIO)("measured by macOS's own tools (Mac only)", () => {
    /** Something with no repeats, so there is one place it lines up: noise
     *  with the top rolled off (AAC keeps the low end faithfully). */
    function program(samples: number): Float32Array {
      const raw = noise(samples, 31, 1)
      const out = new Float32Array(samples)
      let y = 0
      for (let i = 0; i < samples; i += 1) {
        y += 0.08 * (raw[i]! - y)
        out[i] = y * 1.5
      }
      return out
    }

    /** How many samples late `decoded` is against `source` (negative: early). */
    function offsetOf(decoded: Float32Array, source: Float32Array): number {
      const from = 40_000
      const length = 20_000
      let best = 0
      let bestScore = -Infinity
      for (let lag = -3000; lag <= 3000; lag += 1) {
        let score = 0
        for (let i = 0; i < length; i += 1) score += source[from + i]! * (decoded[from + i + lag] ?? 0)
        if (score > bestScore) {
          bestScore = score
          best = lag
        }
      }
      return best
    }

    it("a 144,000-sample mix: Apple's reader reports exactly 144,000 real samples, and the audio is at offset 0", async () => {
      const source = program(144_000)
      const wavSink = memorySink()
      const wav = await openWavWriter({ container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 }, wavSink)
      await wav.write([source])
      await wav.close()
      const aac = coreAudioAacFrames(wavSink.bytes(), 96_000)
      expect(aac.frames.length).toBe(143)

      const { bytes } = await writeM4a(MONO, inChunks(source, [4800]).map((c) => [c]), { realFrames: aac.frames })
      expect(m4aTiming(bytes).edit).toEqual({ duration: 144_000, mediaTime: 2112, rate: 1 })

      // Before: "144320 valid frames + 2112 priming + 0 remainder".
      expect(coreAudioInfo(bytes, "m4a")).toMatch(/144000 valid frames \+ 2112 priming \+ 320 remainder = 146432/)
      const decoded = coreAudioDecode(bytes, "m4a").channels[0]!
      expect(decoded.length).toBe(144_000)
      expect(offsetOf(decoded, source)).toBe(0)
    })
  })
})
