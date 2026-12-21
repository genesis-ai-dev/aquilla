// AQU-2489 (Sam, Nov 9): MP3 files, written with the real encoder.
//
// Everything here runs LAME itself (the WebAssembly the app ships, served
// from the installed package in place of the app's server), so the bytes are
// the ones a browser would make. Each file is read back by a reader written
// apart from the writer (`parseMp3` in the helpers); on a Mac it is also
// decoded by macOS's own MP3 decoder, which reads the LAME tag the way
// players do. Nothing is ever played.

import { afterEach, beforeAll, beforeEach, describe, it, expect, vi } from "vitest"
import { readFileSync } from "node:fs"
// Tests only: the package's own wrapper, to hold the module's calls to it.
import { createEncoder } from "wasm-media-encoders"
import { AUDIO_FORMATS, type Mp3FileFormat } from "./formats"
import { maxAudioSeconds, openAudioEncoder, type AudioEncoderOptions } from "./encoder"
import { lameLevelScale, openLameEncoder } from "./mp3-lame"
import { mp3MaxSeconds } from "./mp3-writer"
import { resampledLength } from "./resample"
import type { SinkBytes } from "./sink"
import {
  HAS_CORE_AUDIO,
  HAS_SWIFT,
  LAME_WASM_PATH,
  appleSeekRead,
  compileAppleSeekReader,
  coreAudioDecode,
  coreAudioInfo,
  crc16Reference,
  db,
  inChunks,
  lameFromDisk,
  locate,
  memorySink,
  noise,
  parseMp3,
  rms,
  sine,
} from "./__test__/helpers"

const lame = lameFromDisk()
beforeEach(() => {
  lame.fail = false
  vi.stubGlobal("fetch", lame.fetch)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const MP3S = AUDIO_FORMATS.filter((f) => f.format.container === "mp3").map((f) => [f.id, f.format as Mp3FileFormat] as const)

async function encode(id: string | Mp3FileFormat, chunks: readonly (readonly Float32Array[])[], options?: AudioEncoderOptions) {
  const sink = memorySink()
  const file = await openAudioEncoder(id, sink, options)
  for (const chunk of chunks) await file.write(chunk)
  const result = await file.close()
  return { bytes: sink.bytes(), result, sink }
}

function zeroCrossings(samples: ArrayLike<number>, from: number, to: number): number {
  let count = 0
  for (let i = from + 1; i < to; i += 1) if (samples[i - 1]! < 0 && samples[i]! >= 0) count += 1
  return count
}

/**
 * AQU-2489 (review finding 2, Nov 9): how long Apple's decoder makes this
 * file. Apple works the frame count out from the bytes (rounded up); when
 * that comes out one frame long (only at 44.1 kHz, some lengths) it plays
 * the encoder's padding at the end instead of dropping it. Otherwise the
 * mix's own length. See formats.ts.
 */
function appleLength(bytes: Uint8Array, format: Mp3FileFormat, samples: number): { length: number; extra: number } {
  const file = parseMp3(bytes)
  const audioBytes = file.audio.reduce((n, f) => n + f.size, 0)
  const counted = Math.ceil(audioBytes / (((format.bitrate / 8) * 1152) / format.sampleRate) - 1e-9)
  const extra = counted - file.audio.length
  return { length: extra === 0 ? samples : file.audio.length * 1152 - 576, extra }
}

function peakAt(samples: Float32Array): number {
  let at = 0
  for (let i = 1; i < samples.length; i += 1) if (Math.abs(samples[i]!) > Math.abs(samples[at]!)) at = i
  return at
}

describe("an MP3 is the frames LAME made, with an Info frame in front that tells the truth about them", () => {
  it.each(MP3S)("%s", async (_id, format) => {
    const input = 48_000 + 12_345
    const { bytes, result } = await encode(format, inChunks(noise(input, 4, 0.5), [4800, 777]).map((c) => [c]))
    const samples = resampledLength(input, 48000, format.sampleRate)
    expect(result).toEqual({ frames: samples, durationSeconds: samples / format.sampleRate, byteLength: bytes.length, silencedSamples: 0 })

    const file = parseMp3(bytes)
    expect(file.id3).toBeNull()
    const kbps = format.bitrate / 1000
    for (const frame of [file.infoFrame!, ...file.audio]) {
      expect([frame.kbps, frame.sampleRate, frame.mode === 3]).toEqual([kbps, format.sampleRate, format.channels === 1])
    }
    // The counts: every audio frame, and every byte from the Info frame on.
    const audioBytes = file.audio.reduce((n, f) => n + f.size, 0)
    expect(file.info).toMatchObject({ tag: "Info", flags: 15, frames: file.audio.length, bytes: file.infoFrame!.size + audioBytes })
    expect(file.infoFrame!.size + audioBytes).toBe(bytes.length)
    // The lead-in and padding add up to the frames exactly: what a player
    // takes off to land on the mix's first and last samples.
    const tag = file.info!.lame!
    expect(tag).toMatchObject({ encoder: "LAME3.100", method: 1, kbps, delay: 576, musicLength: bytes.length })
    expect(576 + samples + tag.padding).toBe(file.audio.length * 1152)
    // At least LAME's own end-of-stream run-out, so the last sample decodes.
    expect(tag.padding).toBeGreaterThanOrEqual(529)
    expect(tag.musicCrc).toBe(crc16Reference(bytes.subarray(file.infoFrame!.size)))
    expect(tag.tagCrc).toBe(tag.tagCrcOfBytes)
  })
})

describe("MP3: chunks in, chunks out", () => {
  it.each(MP3S)("%s: uneven pieces, and one piece bigger than the working block, make the same file as one write", async (id) => {
    const audio = noise(50_021, 6, 0.6)
    const whole = await encode(id, [[audio]])
    const pieces = await encode(id, inChunks(audio, [1, 7, 480, 20_000, 333]).map((c) => [c]))
    expect(pieces.bytes).toEqual(whole.bytes)
    expect(pieces.result).toEqual(whole.result)
  })

  it("an empty file is a valid file: one frame of LAME's, all of it lead-in and padding", async () => {
    const { bytes, result } = await encode("mp3-64-48k-mono", [])
    expect(result).toEqual({ frames: 0, durationSeconds: 0, byteLength: bytes.length, silencedSamples: 0 })
    const file = parseMp3(bytes)
    expect(file.info).toMatchObject({ frames: 1, bytes: bytes.length })
    expect(file.info!.lame).toMatchObject({ delay: 576, padding: 576 })
  })

  it("the title goes in an ID3v2.3 tag in front, and the Info frame and its counts follow it", async () => {
    const { bytes } = await encode("mp3-128-44k-stereo", [[noise(9600)]], { title: "Episode 3 — Ishmael's story" })
    const file = parseMp3(bytes)
    expect(file.id3).toEqual({ size: expect.any(Number), version: 3, title: "Episode 3 — Ishmael's story" })
    expect(file.infoFrame!.offset).toBe(file.id3!.size)
    // The stream's byte count starts at the Info frame, without the tag.
    expect(file.info!.bytes).toBe(bytes.length - file.id3!.size)
    // An empty title is no tag.
    expect(parseMp3((await encode("mp3-128-44k-stereo", [[noise(9600)]], { title: " " })).bytes).id3).toBeNull()
  })

  it("LAME is never handed more than a third of a second at a time, its memory never grows, and the sink sees a few large writes", async () => {
    // Ten minutes of mono in ONE array, the hardest case: the working block
    // is the only thing that keeps LAME's buffers small. The encoder's own
    // exports are watched by standing in for the instance it is made into.
    const seen = { largest: 0, calls: 0, memory: new Set<number>() }
    const instantiate = WebAssembly.instantiate.bind(WebAssembly) as (m: WebAssembly.Module, i: WebAssembly.Imports) => Promise<WebAssembly.Instance>
    vi.spyOn(WebAssembly, "instantiate").mockImplementation((async (module: WebAssembly.Module, imports: WebAssembly.Imports) => {
      const real = (await instantiate(module, imports)).exports as Record<string, unknown> & { memory: WebAssembly.Memory }
      const encode = real.enc_encode as (cfg: number, samples: number) => number
      return {
        exports: {
          ...real,
          enc_encode(cfg: number, samples: number) {
            seen.calls += 1
            seen.largest = Math.max(seen.largest, samples)
            const out = encode(cfg, samples)
            seen.memory.add(real.memory.buffer.byteLength)
            return out
          },
        },
      }
    }) as unknown as typeof WebAssembly.instantiate)
    const writes: number[] = []
    const sink = {
      write(bytes: SinkBytes) {
        writes.push(bytes.byteLength)
      },
      patch() {},
    }
    const minutes = 10
    const file = await openAudioEncoder("mp3-64-48k-mono", sink)
    await file.write([sine(440, 48000, 48_000 * 60 * minutes, 0.3)])
    const { byteLength } = await file.close()
    expect(seen.largest).toBe(16_384)
    expect(seen.calls).toBe(Math.ceil((48_000 * 60 * minutes) / 16_384))
    // One size of memory, from the first block to the last.
    expect(seen.memory.size).toBe(1)
    // About 4.8 MB in batches of a quarter of a megabyte, not thousands of
    // small writes.
    expect(writes.reduce((n, w) => n + w, 0)).toBe(byteLength)
    expect(writes.length).toBeLessThan(25)
    expect(Math.max(...writes)).toBeLessThan(256 * 1024 + 8 * 1024)
  })

  // AQU-2489 (review findings 9 and 10, Nov 9): the module drives the
  // WebAssembly itself instead of through the package's JavaScript. It must
  // make exactly what the package's own wrapper makes.
  it.each(MP3S)("%s: the same bytes as the package's own wrapper makes from the same audio", async (_id, format) => {
    const audio = noise(37_777, 9, 0.6)
    const left = audio
    const right = noise(37_777, 10, 0.6)
    const theirs = await createEncoder("audio/mpeg", new Uint8Array(readFileSync(LAME_WASM_PATH)))
    theirs.configure({ channels: format.channels, sampleRate: format.sampleRate, bitrate: (format.bitrate / 1000) as 64, outputSampleRate: format.sampleRate })
    const input = format.channels === 1 ? [left] : [left, right]
    const parts: Uint8Array[] = []
    for (let at = 0; at < audio.length; at += 16_384) parts.push(theirs.encode(input.map((c) => c.subarray(at, at + 16_384))).slice())
    parts.push(theirs.finalize().slice())
    const expected = Uint8Array.from(parts.flatMap((p) => [...p]))

    const ours = await openLameEncoder({ channels: format.channels, sampleRate: format.sampleRate, kbps: format.bitrate / 1000 })
    const mine: Uint8Array[] = []
    for (let at = 0; at < audio.length; at += 16_384) mine.push(ours.encode(input.map((c) => c.subarray(at, at + 16_384))).slice())
    mine.push(ours.finalize().slice())
    ours.release()
    expect(Uint8Array.from(mine.flatMap((p) => [...p]))).toEqual(expected)
  })

  it("an encoder that has been let go refuses work instead of reading freed memory", async () => {
    const lame = await openLameEncoder({ channels: 1, sampleRate: 48000, kbps: 64 })
    lame.release()
    expect(() => lame.encode([noise(10)])).toThrow(/let go/)
    expect(() => lame.finalize()).toThrow(/let go/)
  })
})

// AQU-2489 (review finding 8, Nov 9): one bad sample (not a number, or
// infinite) used to go to LAME as it was, and wiped out about 40 ms around
// it. Now it is silence for that one sample, as in a WAV, and counted.
describe("a sample that is not a number", () => {
  const withBad = (audio: Float32Array, at: number[], value: number) => {
    const bad = audio.slice()
    for (const i of at) bad[i] = value
    return bad
  }

  it.each([
    ["one NaN", [24_000], Number.NaN],
    ["one infinity", [24_000], Number.POSITIVE_INFINITY],
    ["a hundred NaNs in a row", Array.from({ length: 100 }, (_, i) => 30_000 + i), Number.NaN],
  ] as const)("%s costs exactly those samples: the file is the one made with silence there", async (_name, at, value) => {
    const tone = sine(1000, 48000, 48_000, 0.5)
    const bad = withBad(tone, [...at], value)
    for (const id of ["mp3-128-48k-stereo", "mp3-64-44k-mono"]) {
      const made = await encode(id, inChunks(bad, [4800]).map((c) => [c]))
      const clean = await encode(id, inChunks(withBad(tone, [...at], 0), [4800]).map((c) => [c]))
      expect(made.bytes).toEqual(clean.bytes)
      expect(made.result.silencedSamples).toBe(at.length)
      expect(clean.result.silencedSamples).toBe(0)
    }
    // The caller's audio is left as it was.
    expect(Number.isFinite(bad[at[0]!]!)).toBe(false)
  })

  it("the same for a WAV at 44.1 kHz, where the rate converter used to spread one NaN over a hundred and more samples", async () => {
    const tone = sine(1000, 48000, 48_000, 0.5)
    const made = await encode("wav-16-44k-mono", [[withBad(tone, [24_000], Number.NaN)]])
    const clean = await encode("wav-16-44k-mono", [[withBad(tone, [24_000], 0)]])
    expect(made.bytes).toEqual(clean.bytes)
    expect(made.result.silencedSamples).toBe(1)
  })

  it("two channels are counted sample by sample, and a clean mix counts none", async () => {
    const left = withBad(noise(9600, 1), [10, 20], Number.NaN)
    const right = withBad(noise(9600, 2), [10], Number.NEGATIVE_INFINITY)
    expect((await encode("mp3-128-48k-stereo", [[left, right]])).result.silencedSamples).toBe(3)
    expect((await encode("mp3-128-48k-stereo", [[noise(9600, 1), noise(9600, 2)]])).result.silencedSamples).toBe(0)
  })
})

describe("MP3: the rules of use, as for WAV and M4A", () => {
  const ABORTED = { name: "AudioFormatError", code: "aborted" }

  function slowSink(msPerWrite: number) {
    const inner = memorySink()
    const sink = {
      started: 0,
      onWriteStart: null as ((n: number) => void) | null,
      async write(bytes: SinkBytes) {
        sink.started += 1
        sink.onWriteStart?.(sink.started)
        await new Promise((resolve) => setTimeout(resolve, msPerWrite))
        inner.write(bytes)
      },
      async patch(position: number, bytes: SinkBytes) {
        inner.patch(position, bytes)
      },
      bytes: inner.bytes,
      patches: inner.patches,
    }
    return sink
  }

  it("three writes fired without waiting never pass as a finished file", async () => {
    const file = await openAudioEncoder("mp3-64-48k-mono", memorySink())
    const results = await Promise.allSettled([file.write([noise(1000, 1)]), file.write([noise(1000, 2)]), file.write([noise(1000, 3)])])
    for (const r of results) expect(r).toMatchObject({ status: "rejected", reason: { name: "AudioFormatError", code: "bad-input" } })
    const closed = await file.close().catch((e: unknown) => e)
    expect(closed).toMatchObject({ code: "bad-input" })
    expect((closed as Error).message).toMatch(/discard/)
  })

  it("abort during a long write stops it: nothing more reaches the file, and it is never finished", async () => {
    // 192 kbit/s stereo: a batch to the sink every 11 s or so of audio.
    const sink = slowSink(5)
    const file = await openAudioEncoder("mp3-192-48k-stereo", sink)
    // Writes: 1 is the Info frame, 2 the first batch of audio. Cancel then.
    sink.onWriteStart = (n) => {
      if (n === 2) file.abort()
    }
    await expect(file.write([noise(48_000 * 40, 3)])).rejects.toMatchObject(ABORTED)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(sink.started).toBe(2)
    await expect(file.write([noise(100)])).rejects.toMatchObject(ABORTED)
    await expect(file.close()).rejects.toMatchObject(ABORTED)
    expect(sink.started).toBe(2)
    // The Info frame was never filled in: nothing on the sink claims to be
    // whole. (Stereo: the tag is 36 bytes in; its flags still say nothing.)
    expect(sink.patches).toEqual([])
    const head = sink.bytes()
    expect(String.fromCharCode(...head.subarray(36, 40))).toBe("Info")
    expect(new DataView(head.buffer).getUint32(40)).toBe(0)
  })

  it("abort between writes: the next write and close are refused as cancelled, and nothing is sent", async () => {
    const sink = memorySink()
    const file = await openAudioEncoder("mp3-128-44k-stereo", sink)
    await file.write([noise(4800)])
    const before = sink.bytes().length
    file.abort()
    await expect(file.write([noise(4800)])).rejects.toMatchObject(ABORTED)
    await expect(file.close()).rejects.toMatchObject(ABORTED)
    expect(sink.bytes().length).toBe(before)
    expect(sink.patches).toEqual([])
  })

  it("one very large chunk into a sink that never waits can still be cancelled part-way", async () => {
    const sink = memorySink()
    const file = await openAudioEncoder("mp3-64-48k-mono", sink)
    const chunk = noise(48_000 * 180, 5)
    setTimeout(() => file.abort(), 0)
    await expect(file.write([chunk])).rejects.toMatchObject(ABORTED)
    // Three minutes at 64 kbit/s would be 1.44 MB; it stopped long before.
    expect(sink.bytes().length).toBeLessThan(720_000)
  })

  it("past the size limit, write says too large, the file cannot be finished, and the message says so", async () => {
    const file = await openAudioEncoder("mp3-64-48k-mono", memorySink(), { sizeLimit: 4000 })
    const refused = await (async () => {
      for (let i = 0; i < 10; i += 1) await file.write([noise(4800, i)])
      return file.close()
    })().catch((e: unknown) => e)
    expect(refused).toMatchObject({ name: "AudioFormatError", code: "too-large" })
    expect((refused as Error).message).toMatch(/cannot be finished: discard it/)
    await expect(file.close()).rejects.toMatchObject({ code: "bad-input" })
  })

  it("maxAudioSeconds is exact enough to trust: a file of that length fits, and a little more does not", async () => {
    const format = MP3S.find(([id]) => id === "mp3-128-44k-stereo")![1]
    const limit = 300_000
    const seconds = mp3MaxSeconds(format, limit)
    const fits = await openAudioEncoder(format, memorySink(), { sizeLimit: limit, title: "A title" })
    await fits.write([noise(Math.floor(seconds * 48000), 2)])
    expect((await fits.close()).byteLength).toBeLessThanOrEqual(limit)
    // A few frames past what the bytes can hold.
    const over = await openAudioEncoder(format, memorySink(), { sizeLimit: limit })
    const tooLong = Math.ceil(((limit / 417 + 3) * 1152 * 48000) / 44100)
    await expect(
      (async () => {
        await over.write([noise(tooLong, 2)])
        return over.close()
      })(),
    ).rejects.toMatchObject({ code: "too-large" })
    // The real limits: tens of hours for everything on offer.
    expect(maxAudioSeconds("mp3-192-48k-stereo") / 3600).toBeGreaterThan(49)
    expect(maxAudioSeconds("mp3-64-44k-mono") / 3600).toBeGreaterThan(149)
  })

  it("a format the encoder does not take is refused before anything is written", async () => {
    for (const format of [
      { container: "mp3", sampleRate: 48000, channels: 1, bitrate: 32_000 },
      { container: "mp3", sampleRate: 48000, channels: 2, bitrate: 100_000 },
      { container: "mp3", sampleRate: 32000, channels: 1, bitrate: 64_000 },
    ] as const) {
      const sink = memorySink()
      await expect(openAudioEncoder(format as unknown as Mp3FileFormat, sink)).rejects.toMatchObject({ code: "bad-input" })
      expect(sink.bytes().length).toBe(0)
    }
  })

  it("where WebAssembly is switched off, the answer is 'cannot-write' and the sink is untouched", async () => {
    vi.stubGlobal("WebAssembly", undefined)
    const sink = memorySink()
    await expect(openAudioEncoder("mp3-64-48k-mono", sink)).rejects.toMatchObject({ name: "AudioFormatError", code: "cannot-write" })
    expect(sink.bytes().length).toBe(0)
  })

  // AQU-2489 (review finding 1, Nov 9): the desktop app's own policy blocked
  // the encoder, and the refusal blamed the browser.
  it("where a security policy blocks it, 'cannot-write' says the app does not let it run, not that the browser cannot", async () => {
    const { CompileError } = WebAssembly
    vi.stubGlobal("WebAssembly", {
      Module: class {
        constructor() {
          throw new CompileError("Refused to compile or instantiate WebAssembly module because 'wasm-unsafe-eval' is not allowed")
        }
      },
    })
    const sink = memorySink()
    const refused = await openAudioEncoder("mp3-64-48k-mono", sink).catch((e: unknown) => e)
    expect(refused).toMatchObject({ name: "AudioFormatError", code: "cannot-write" })
    expect((refused as Error).message).toMatch(/doesn't let the MP3 encoder run/)
    expect((refused as Error).message).not.toMatch(/browser/i)
    expect(sink.bytes().length).toBe(0)
  })
})

describe("MP3: when the file cannot be written", () => {
  function fullDiskSink(failOn: { write?: number; patch?: number }) {
    const inner = memorySink()
    const quota = new DOMException("The quota has been exceeded.", "QuotaExceededError")
    let writes = 0
    let patches = 0
    return {
      quota,
      async write(bytes: SinkBytes) {
        writes += 1
        if (writes === failOn.write) throw quota
        inner.write(bytes)
      },
      async patch(position: number, bytes: SinkBytes) {
        patches += 1
        if (patches === failOn.patch) throw quota
        inner.patch(position, bytes)
      },
    }
  }

  it("at the first bytes, part-way, and when filling in the Info frame: 'write-failed', with the browser's error as the cause", async () => {
    const atOpen = fullDiskSink({ write: 1 })
    await expect(openAudioEncoder("mp3-64-48k-mono", atOpen)).rejects.toMatchObject({ code: "write-failed", cause: atOpen.quota })

    // Write 2 is the first quarter-megabyte of audio: 33 s at 64 kbit/s.
    const partWay = fullDiskSink({ write: 2 })
    const file = await openAudioEncoder("mp3-64-48k-mono", partWay)
    await expect(file.write([noise(48_000 * 40)])).rejects.toMatchObject({ code: "write-failed", cause: partWay.quota })
    await expect(file.close()).rejects.toMatchObject({ code: "bad-input" })

    const atClose = fullDiskSink({ patch: 1 })
    const last = await openAudioEncoder("mp3-64-48k-mono", atClose)
    await last.write([noise(4800)])
    await expect(last.close()).rejects.toMatchObject({ code: "write-failed", cause: atClose.quota })
  })
})

// AQU-2489 (review finding 2, Nov 9): named "Xing", the frame made Apple's
// players (and Chrome's) seek by the 100-point table, 1/256 of the file at
// best: after a jump the sound was seconds away from the clock. Named "Info"
// they seek by arithmetic, which a constant bit rate makes exact.
describe.skipIf(!HAS_SWIFT)("MP3: jumping part-way in, as Apple's players do (Mac only)", () => {
  beforeAll(() => {
    compileAppleSeekReader()
  }, 120_000)

  it.each([
    ["mp3-64-48k-mono", 97],
    ["mp3-128-44k-stereo", 151],
  ] as const)("%s, three minutes: decoded from %i s, the sound there is the sound the clock says, within one frame", async (id, at) => {
    const { bytes } = await encode(id, [[noise(48_000 * 180, 11, 0.3)]])
    const whole = coreAudioDecode(bytes, "mp3").channels[0]!
    const read = appleSeekRead(bytes, "mp3", at, 2)
    const clock = Math.round(read.presentationSeconds * read.sampleRate)
    expect(Math.abs(read.presentationSeconds - at)).toBeLessThan(0.05)
    const found = locate(whole, read.samples, clock, read.sampleRate * 5)
    expect(found).toBeGreaterThanOrEqual(0)
    expect(Math.abs(found - clock)).toBeLessThanOrEqual(1152)
  })
})

describe.skipIf(!HAS_CORE_AUDIO)("MP3 through macOS's own decoder (Mac only)", () => {
  // The level is the mix's times LAME's own scale (lameLevelScale: 0.45 dB
  // down up to 160 kbit/s, 0.26 dB at 192), and nothing else.
  it.each(MP3S)("%s: the rate, the channels, the length to the sample, the pitch and the level", async (_id, format) => {
    const tone = sine(1000, 48000, 48_000 * 2, 0.5)
    const { bytes } = await encode(format, inChunks(tone, [4800, 333]).map((c) => [c]))
    const decoded = coreAudioDecode(bytes, "mp3")
    expect(decoded.sampleRate).toBe(format.sampleRate)
    expect(decoded.channels.length).toBe(format.channels)
    const rate = format.sampleRate
    for (const channel of decoded.channels) {
      // The mix's length exactly: the lead-in and padding are taken off
      // (save Apple's one-frame quirk at some 44.1 kHz lengths, formats.ts).
      expect(channel.length).toBe(appleLength(bytes, format, rate * 2).length)
      expect(Math.abs(zeroCrossings(channel, rate / 2, rate * 1.5) - 1000)).toBeLessThanOrEqual(1)
      const level = (0.5 / Math.SQRT2) * lameLevelScale(format.bitrate / 1000)
      expect(Math.abs(db(rms(channel, rate / 2, rate * 1.5) / level))).toBeLessThan(0.05)
    }
  })

  it.each(MP3S)("%s: the file starts on the mix's first sample: a click lands where it was", async (_id, format) => {
    const audio = new Float32Array(48_000)
    audio[4800] = 0.9
    const { bytes } = await encode(format, [[audio]])
    const decoded = coreAudioDecode(bytes, "mp3")
    // 4,800 at 48 kHz is 4,410 at 44.1.
    const expected = format.sampleRate === 48000 ? 4800 : 4410
    for (const channel of decoded.channels) expect(Math.abs(peakAt(channel) - expected)).toBeLessThanOrEqual(1)
  })

  it("the decoder reads the counts and the LAME tag: the mix's frames, 576 of lead-in, the rest padding", async () => {
    const { bytes } = await encode("mp3-64-48k-mono", [[noise(48_000 * 3 + 7, 1, 0.4)]], { title: "Probe" })
    const info = coreAudioInfo(bytes, "mp3")
    const file = parseMp3(bytes)
    expect(info).toContain(`audio ${48_000 * 3 + 7} valid frames + 576 priming + ${file.info!.lame!.padding} remainder = ${file.audio.length * 1152}`)
    expect(info).toMatch(/1 ch,\s+48000 Hz, \.mp3/)
    expect(info).toContain("bit rate: 64000 bits per second")
  })

  it("real two-channel input stays left and right; two channels into a mono file are averaged", async () => {
    const low = sine(500, 48000, 48_000, 0.5)
    const high = sine(2000, 48000, 48_000, 0.5)
    const stereo = coreAudioDecode((await encode("mp3-128-48k-stereo", [[low, high]])).bytes, "mp3")
    expect(Math.abs(zeroCrossings(stereo.channels[0]!, 0, 48_000) - 500)).toBeLessThanOrEqual(1)
    expect(Math.abs(zeroCrossings(stereo.channels[1]!, 0, 48_000) - 2000)).toBeLessThanOrEqual(1)

    const loud = sine(1000, 48000, 48_000, 0.6)
    const quiet = sine(1000, 48000, 48_000, 0.2)
    const mono = coreAudioDecode((await encode("mp3-64-48k-mono", [[loud, quiet]])).bytes, "mp3")
    expect(mono.channels.length).toBe(1)
    expect(Math.abs(db(rms(mono.channels[0]!, 12_000, 36_000) / ((0.4 / Math.SQRT2) * lameLevelScale(64))))).toBeLessThan(0.05)
  })

  // AQU-2489 (review finding 2, Nov 9): with the frame named "Info", as LAME
  // names it in a constant-rate file, Apple's reader works the frame count
  // out from the bytes (audio bytes / the average frame, rounded up) instead
  // of reading it. At 44.1 kHz, where frames differ by a byte, that comes out
  // one frame long at some lengths. Recorded here, so the doc in formats.ts
  // stays true: at most one frame long, never short, the start exact, and
  // never at 48 kHz or at 64 kbit/s.
  it.each(MP3S)("%s: Apple counts ceil(audio bytes / average frame): at most one frame long, never short", async (_id, format) => {
    let long = 0
    for (let k = 0; k < 20; k += 1) {
      const { bytes, result } = await encode(format, [[noise(10_000 + k * 1254, k + 1, 0.3)]])
      const file = parseMp3(bytes)
      const { length, extra } = appleLength(bytes, format, result.frames)
      expect(extra === 0 || extra === 1).toBe(true)
      const info = coreAudioInfo(bytes, "mp3")
      expect(info).toContain(`audio packets: ${file.audio.length + extra}`)
      // The length it states: one frame (26 ms) over when it miscounts...
      expect(info).toContain(`audio ${result.frames + extra * 1152} valid frames + 576 priming`)
      // ...and what it plays: the mix, plus the encoder's padding (576 to
      // 1,727 samples) when it miscounts. The start is exact either way.
      const decoded = coreAudioDecode(bytes, "mp3").channels[0]!
      expect(decoded.length).toBe(length)
      if (extra) expect(decoded.length - result.frames).toBe(file.info!.lame!.padding)
      long += extra
    }
    if (format.sampleRate === 48000 || format.bitrate === 64_000) expect(long).toBe(0)
    if (format.sampleRate === 44100 && format.bitrate === 96_000) expect(long).toBeGreaterThan(0)
  })

  it("an empty MP3 opens, and says it holds nothing", async () => {
    const { bytes } = await encode("mp3-128-44k-stereo", [])
    expect(coreAudioInfo(bytes, "mp3")).toContain("audio 0 valid frames + 576 priming + 576 remainder = 1152")
  })
})
