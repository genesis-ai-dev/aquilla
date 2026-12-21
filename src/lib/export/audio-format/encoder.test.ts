// AQU-2489 (Sam, Nov 9): the one door the exporters use: open, write, close.
//
// The pieces have their own tests. These are about the whole: the audio the
// app has (mono, 48 kHz, in chunks) going in, and the file a person asked for
// coming out, right in level, length, pitch and channels, whatever the format
// and however the chunks fell.

import { describe, it, expect } from "vitest"
import { encodeWavPcm16 } from "@/lib/audio/wav-encode"
import { wavSamples } from "@/lib/audio/blob-peaks"
import { readWavFormat } from "@/lib/export/audio-bwf"
import { AUDIO_FORMATS, type AudioFileFormat } from "./formats"
import { maxAudioSeconds, openAudioEncoder, type AudioEncoderOptions } from "./encoder"
import { createBlobSink } from "./sink"
import {
  HAS_CORE_AUDIO,
  coreAudioDecode,
  db,
  fakeAudioCodecs,
  inChunks,
  memorySink,
  mp4Boxes,
  noise,
  riffChunks,
  rms,
  sine,
} from "./__test__/helpers"

async function encode(
  format: AudioFileFormat | string,
  chunks: readonly (readonly Float32Array[])[],
  options?: AudioEncoderOptions,
) {
  const sink = memorySink()
  const file = await openAudioEncoder(format, sink, options)
  for (const chunk of chunks) await file.write(chunk)
  const result = await file.close()
  return { bytes: sink.bytes(), result }
}

/** The 16-bit samples of a WAV, one array per channel. */
function pcm16(bytes: Uint8Array): Int16Array[] {
  const channels = readWavFormat(bytes)!.channels
  const data = riffChunks(bytes).find((c) => c.id === "data")!
  const view = new DataView(data.body.buffer, data.body.byteOffset, data.body.byteLength)
  const frames = data.size / 2 / channels
  return Array.from({ length: channels }, (_, c) =>
    Int16Array.from({ length: frames }, (_, f) => view.getInt16((f * channels + c) * 2, true)),
  )
}

function zeroCrossings(samples: ArrayLike<number>, from: number, to: number): number {
  let count = 0
  for (let i = from + 1; i < to; i += 1) if (samples[i - 1]! < 0 && samples[i]! >= 0) count += 1
  return count
}

const WAVS = AUDIO_FORMATS.filter((f) => f.format.container === "wav")

describe("openAudioEncoder: WAV", () => {
  it("today's format, by its id, is byte for byte today's file", async () => {
    const audio = noise(48_000 * 2 + 17, 12)
    const { bytes, result } = await encode("wav-16-48k-mono", inChunks(audio, [4800, 1, 999]).map((c) => [c]))
    expect(bytes).toEqual(new Uint8Array(await encodeWavPcm16(audio, 48000).arrayBuffer()))
    expect(result).toEqual({ frames: audio.length, durationSeconds: audio.length / 48000, byteLength: bytes.length, silencedSamples: 0 })
  })

  it.each(WAVS.map((f) => [f.name, f.id] as const))(
    "%s: uneven pieces, and one piece bigger than the working block, give the same file as one write",
    async (_name, id) => {
      const audio = noise(50_021, 6)
      const whole = await encode(id, [[audio]])
      const pieces = await encode(id, inChunks(audio, [1, 7, 480, 20_000, 333]).map((c) => [c]))
      expect(pieces.bytes).toEqual(whole.bytes)
      expect(pieces.result).toEqual(whole.result)
    },
  )

  it.each(WAVS.map((f) => [f.name, f.id, f.format] as const))(
    "%s: one second in is one second out, and the header says so",
    async (_name, id, format) => {
      const { bytes, result } = await encode(id, [[sine(1000, 48000, 48_000)]])
      expect(result.frames).toBe(format.sampleRate)
      expect(result.durationSeconds).toBe(1)
      expect(result.byteLength).toBe(bytes.length)
      const fmt = readWavFormat(bytes)!
      expect([fmt.sampleRate, fmt.channels, fmt.bitsPerSample]).toEqual([
        format.sampleRate,
        format.channels,
        format.container === "wav" ? format.bitDepth : 0,
      ])
      expect(riffChunks(bytes).find((c) => c.id === "data")!.size).toBe(format.sampleRate * fmt.blockAlign)
    },
  )

  it("44.1 kHz: a 1 kHz tone is still 1 kHz and still the same level, read back by the app's own WAV reader", async () => {
    const tone = sine(1000, 48000, 48_000 * 2, 0.5)
    const { bytes } = await encode("wav-16-44k-mono", inChunks(tone, [4800, 777]).map((c) => [c]))
    const decoded = wavSamples(bytes.slice().buffer)!
    expect(decoded.sampleRate).toBe(44100)
    expect(decoded.samples.length).toBe(88_200)
    // The middle second: 1000 cycles in 44,100 samples (give or take the one
    // that sits exactly on the edge of the window).
    expect(Math.abs(zeroCrossings(decoded.samples, 22_050, 66_150) - 1000)).toBeLessThanOrEqual(1)
    expect(Math.abs(db(rms(decoded.samples, 22_050, 66_150) / (0.5 / Math.SQRT2)))).toBeLessThan(0.01)
  })

  it("stereo from the app's mono: both channels are the same samples", async () => {
    for (const id of ["wav-16-48k-stereo", "wav-16-44k-stereo"]) {
      const [left, right] = pcm16((await encode(id, [[noise(10_000, 2)]])).bytes)
      expect(left!.length).toBeGreaterThan(9000)
      expect(right).toEqual(left)
    }
  })

  it("real two-channel input stays left and right, through the rate change too", async () => {
    const low = sine(500, 48000, 48_000, 0.5)
    const high = sine(2000, 48000, 48_000, 0.5)
    for (const [id, rate] of [["wav-16-48k-stereo", 48000], ["wav-16-44k-stereo", 44100]] as const) {
      const [left, right] = pcm16((await encode(id, inChunks(low, [4801]).map((c, i) => [c, inChunks(high, [4801])[i]!]))).bytes)
      expect(left!.length).toBe(rate)
      expect(Math.abs(zeroCrossings(left!, 0, rate) - 500)).toBeLessThanOrEqual(1)
      expect(Math.abs(zeroCrossings(right!, 0, rate) - 2000)).toBeLessThanOrEqual(1)
    }
  })

  it("two channels into a mono file are averaged", async () => {
    const left = new Float32Array(1000).fill(0.5)
    const right = new Float32Array(1000).fill(-0.25)
    const [mono] = pcm16((await encode("wav-16-48k-mono", [[left, right]])).bytes)
    expect(new Set(mono)).toEqual(new Set([Math.round(0.125 * 32767)]))
  })

  it("the input can be at another rate, said at open", async () => {
    const { result } = await encode("wav-16-48k-mono", [[sine(1000, 44100, 44_100)]], { inputSampleRate: 44100 })
    expect(result.frames).toBe(48_000)
  })

  it("a broadcast stamp counts in the FILE's samples: 90 seconds in is 3,969,000 at 44.1 kHz", async () => {
    const stamp = { description: "Mix", originator: "Aquilla", originatorRef: "p1", timelineStartSeconds: 90 }
    for (const [id, expected] of [["wav-24-44k-stereo", 3_969_000], ["wav-24-48k-stereo", 4_320_000]] as const) {
      const { bytes, result } = await encode(id, [[noise(4800)]], { broadcastStamp: stamp })
      const chunks = riffChunks(bytes)
      expect(chunks.map((c) => c.id)).toEqual(["fmt ", "bext", "data"])
      const bext = chunks[1]!.body
      expect(bext.length).toBe(602)
      expect(String.fromCharCode(...bext.subarray(0, 3))).toBe("Mix")
      // TimeReference: 64 bits, low word first, after the three text fields and the blank date and time.
      const view = new DataView(bext.buffer, bext.byteOffset)
      expect([view.getUint32(338, true), view.getUint32(342, true)]).toEqual([expected, 0])
      expect(result.byteLength).toBe(bytes.length)
    }
  })

  it("dither is off unless asked for", async () => {
    const quiet = new Float32Array(4800).fill(0.3 / 32767)
    expect(pcm16((await encode("wav-16-48k-mono", [[quiet]])).bytes)[0]!.some((v) => v !== 0)).toBe(false)
    expect(pcm16((await encode("wav-16-48k-mono", [[quiet]], { dither: "tpdf" })).bytes)[0]!.some((v) => v !== 0)).toBe(true)
  })

  it("an empty file is a valid file", async () => {
    const { bytes, result } = await encode("wav-24-44k-stereo", [])
    expect(result).toEqual({ frames: 0, durationSeconds: 0, byteLength: 44, silencedSamples: 0 })
    expect(readWavFormat(bytes)?.sampleRate).toBe(44100)
  })

  it("works the same into the Blob sink, which is what keeps a long file out of memory", async () => {
    const audio = noise(30_000, 4)
    const sink = createBlobSink()
    const file = await openAudioEncoder("wav-24-44k-stereo", sink)
    for (const chunk of inChunks(audio, [4800])) await file.write([chunk])
    const result = await file.close()
    const blob = sink.toBlob("audio/wav")
    expect(blob.size).toBe(result.byteLength)
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual((await encode("wav-24-44k-stereo", [[audio]])).bytes)
  })

  describe.skipIf(!HAS_CORE_AUDIO)("through macOS's own decoder (Mac only)", () => {
    it("24-bit, 44.1 kHz, stereo from 48 kHz mono chunks: rate, length, pitch and level all right", async () => {
      const tone = sine(1000, 48000, 48_000 * 2, 0.5)
      const { bytes } = await encode("wav-24-44k-stereo", inChunks(tone, [4800, 333]).map((c) => [c]))
      const decoded = coreAudioDecode(bytes, "wav")
      expect(decoded.sampleRate).toBe(44100)
      expect(decoded.channels.length).toBe(2)
      for (const channel of decoded.channels) {
        expect(channel.length).toBe(88_200)
        expect(Math.abs(zeroCrossings(channel, 22_050, 66_150) - 1000)).toBeLessThanOrEqual(1)
        expect(Math.abs(db(rms(channel, 22_050, 66_150) / (0.5 / Math.SQRT2)))).toBeLessThan(0.001)
      }
    })
  })
})

describe("openAudioEncoder: the rules of use", () => {
  it("refuses a channel count that changes part-way, three channels, and ragged channels", async () => {
    const file = await openAudioEncoder("wav-16-48k-stereo", memorySink())
    await file.write([noise(100)])
    await expect(file.write([noise(100), noise(100)])).rejects.toMatchObject({ code: "bad-input" })
    const three = await openAudioEncoder("wav-16-48k-stereo", memorySink())
    await expect(three.write([noise(10), noise(10), noise(10)])).rejects.toMatchObject({ code: "bad-input" })
    const ragged = await openAudioEncoder("wav-16-48k-stereo", memorySink())
    await expect(ragged.write([noise(10), noise(11)])).rejects.toMatchObject({ code: "bad-input" })
  })

  it("refuses anything after close", async () => {
    const file = await openAudioEncoder("wav-16-44k-mono", memorySink())
    await file.write([noise(40_000)])
    await file.close()
    await expect(file.write([noise(10)])).rejects.toMatchObject({ code: "bad-input" })
    await expect(file.close()).rejects.toMatchObject({ code: "bad-input" })
  })

  // AQU-2489 (review, Nov 9): writes fired without waiting for each one used
  // to drop the extra chunks and still close as a good, shorter file.
  it.each(["wav-16-48k-mono", "m4a-48k-mono"])(
    "%s: three writes fired without waiting never pass as a finished file",
    async (id) => {
      const sink = memorySink()
      const file = await openAudioEncoder(id, sink, { codecs: fakeAudioCodecs().codecs })
      const results = await Promise.allSettled([
        file.write([noise(1000, 1)]),
        file.write([noise(1000, 2)]),
        file.write([noise(1000, 3)]),
      ])
      // The two that overlapped are refused, as before...
      expect(results[1]).toMatchObject({ status: "rejected", reason: { name: "AudioFormatError", code: "bad-input" } })
      expect(results[2]).toMatchObject({ status: "rejected", reason: { name: "AudioFormatError", code: "bad-input" } })
      // ...and now the file is failed for good: the write that was going is
      // refused too, and close cannot hand back a file with a third of its audio.
      expect(results[0]).toMatchObject({ status: "rejected", reason: { code: "bad-input" } })
      const closed = await file.close().catch((e: unknown) => e)
      expect(closed).toMatchObject({ name: "AudioFormatError", code: "bad-input" })
      expect((closed as Error).message).toMatch(/discard/)
      await expect(file.write([noise(10)])).rejects.toMatchObject({ code: "bad-input" })
      file.abort()
    },
  )

  it("an overlapping write stops the one in flight: no more of a failed file is written", async () => {
    const sink = memorySink()
    const file = await openAudioEncoder("wav-16-48k-mono", sink)
    // Three working blocks' worth; the overlap arrives during the first.
    const first = file.write([noise(40_000)])
    await expect(file.write([noise(10)])).rejects.toMatchObject({ code: "bad-input" })
    await expect(first).rejects.toMatchObject({ code: "bad-input" })
    expect(sink.bytes().length).toBe(44 + 16_384 * 2)
    // The sizes were never filled in: nothing on the sink claims to be whole.
    expect(new DataView(sink.bytes().buffer).getUint32(4, true)).toBe(0xffff_ffff)
  })

  it("a write that arrives while close is finishing fails the file too: close does not report success", async () => {
    const file = await openAudioEncoder("wav-16-44k-mono", memorySink())
    await file.write([noise(4800)])
    const closing = file.close()
    await expect(file.write([noise(10)])).rejects.toMatchObject({ code: "bad-input" })
    await expect(closing).rejects.toMatchObject({ code: "bad-input" })
  })

  it("an unknown format id is refused by name", async () => {
    await expect(openAudioEncoder("mp3", memorySink())).rejects.toThrow(/"mp3"/)
  })

  it("past the size limit, write says too large and the file is finished with", async () => {
    // Room for 1000 frames of 16-bit mono.
    const file = await openAudioEncoder("wav-16-48k-mono", memorySink(), { sizeLimit: 36 + 2000 })
    await file.write([noise(900)])
    await expect(file.write([noise(200)])).rejects.toMatchObject({ name: "AudioFormatError", code: "too-large" })
    await expect(file.write([noise(1)])).rejects.toMatchObject({ code: "bad-input" })
    file.abort()
  })

  // AQU-2489 (review, Nov 9): a file that runs into the limit is not a
  // shorter good file: it cannot be closed. The refusal has to say so, and
  // point at the check that avoids it.
  it("a file that hits the size limit cannot be finished: the refusal says to discard it, and close refuses", async () => {
    const wav = await openAudioEncoder("wav-16-48k-mono", memorySink(), { sizeLimit: 36 + 2000 })
    await wav.write([noise(900)])
    const refused = await wav.write([noise(200)]).catch((e: unknown) => e)
    expect(refused).toMatchObject({ name: "AudioFormatError", code: "too-large" })
    expect((refused as Error).message).toMatch(/cannot be finished: discard it/)
    expect((refused as Error).message).toMatch(/maxAudioSeconds/)
    const closed = await wav.close().catch((e: unknown) => e)
    expect(closed).toMatchObject({ code: "bad-input" })
    expect((closed as Error).message).toMatch(/discard/)

    const m4a = await openAudioEncoder("m4a-48k-mono", memorySink(), { codecs: fakeAudioCodecs().codecs, sizeLimit: 36 + 40 })
    const outcome = await (async () => {
      for (let i = 0; i < 20; i += 1) await m4a.write([noise(4800, i)])
      return m4a.close()
    })().catch((e: unknown) => e)
    expect(outcome).toMatchObject({ name: "AudioFormatError", code: "too-large" })
    expect((outcome as Error).message).toMatch(/cannot be finished: discard it/)
    await expect(m4a.close()).rejects.toMatchObject({ code: "bad-input" })
  })

  it("asked first, maxAudioSeconds says whether a planned length fits, to the frame", async () => {
    // 1000 frames of room: a 1000-frame file closes, and 1001 would not.
    const options = { sizeLimit: 36 + 2000 }
    const fits = await openAudioEncoder("wav-16-48k-mono", memorySink(), options)
    await fits.write([noise(1000)])
    expect((await fits.close()).frames).toBe(1000)
    const over = await openAudioEncoder("wav-16-48k-mono", memorySink(), options)
    await expect(over.write([noise(1001)])).rejects.toMatchObject({ code: "too-large" })
    // The real limits, for the longest and the shortest WAV on offer.
    expect(Math.floor(maxAudioSeconds("wav-16-48k-mono") * 48000)).toBe(Math.floor((0xffff_ffff - 36) / 2))
    expect(Math.floor(maxAudioSeconds("wav-24-48k-stereo") * 48000)).toBe(Math.floor((0xffff_ffff - 36) / 6))
  })

  it("every format can hold the 3.5-hour mix, and says how much more", () => {
    for (const info of AUDIO_FORMATS) expect(maxAudioSeconds(info.id) / 3600).toBeGreaterThan(3.5)
    expect(maxAudioSeconds("wav-16-48k-mono") / 3600).toBeCloseTo(12.43, 2)
    expect(maxAudioSeconds("wav-24-48k-stereo") / 3600).toBeCloseTo(4.14, 2)
    expect(maxAudioSeconds("wav-24-48k-stereo", { broadcastStamp: true })).toBeLessThan(maxAudioSeconds("wav-24-48k-stereo"))
    // M4A: its index counts about 24 hours of samples.
    expect(maxAudioSeconds("m4a-48k-mono") / 3600).toBeCloseTo(24.86, 1)
  })
})

describe("openAudioEncoder: M4A", () => {
  it("where the browser cannot write it, the answer is 'cannot-write' and the sink is untouched", async () => {
    const sink = memorySink()
    // No stand-in given: this is Node, which has no audio encoder, like Safari before 26.
    await expect(openAudioEncoder("m4a-48k-mono", sink)).rejects.toMatchObject({
      name: "AudioFormatError",
      code: "cannot-write",
    })
    expect(sink.bytes().length).toBe(0)
  })

  it("mono chunks in, an M4A out: every frame the encoder made is in the file, and the length is the mix's", async () => {
    const fake = fakeAudioCodecs()
    const audio = noise(48_000 * 3, 9)
    const { bytes, result } = await encode("m4a-48k-stereo", inChunks(audio, [4800, 1234]).map((c) => [c]), {
      codecs: fake.codecs,
    })
    expect(mp4Boxes(bytes).map((b) => b.type)).toEqual(["ftyp", "mdat", "moov"])
    expect(result).toEqual({ frames: 144_000, durationSeconds: 3, byteLength: bytes.length, silencedSamples: 0 })
    expect(fake.log.configured[0]).toMatchObject({ codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 128_000 })
    expect(fake.log.frames.length).toBe(Math.ceil(144_000 / 1024))
    // The app's mono went to both sides.
    expect(fake.log.fed[0]!.planes[1]).toEqual(fake.log.fed[0]!.planes[0])
  })

  it("a 44.1 kHz M4A is resampled on the way to the encoder", async () => {
    const fake = fakeAudioCodecs()
    const format = { container: "m4a", sampleRate: 44100, channels: 1, bitrate: 96_000 } as const
    const { result } = await encode(format, [[sine(1000, 48000, 48_000)]], { codecs: fake.codecs })
    expect(result.frames).toBe(44_100)
    expect(fake.log.fed.reduce((n, f) => n + f.frames, 0)).toBe(44_100)
    expect(fake.log.fed.every((f) => f.sampleRate === 44100)).toBe(true)
  })

  it("abort after a failure lets go of the browser's encoder", async () => {
    const fake = fakeAudioCodecs({ failAfterFrames: 3 })
    const file = await openAudioEncoder("m4a-48k-mono", memorySink(), { codecs: fake.codecs })
    const outcome = await (async () => {
      for (let i = 0; i < 10; i += 1) await file.write([noise(4800, i)])
      return file.close()
    })().catch((e: unknown) => e)
    expect(outcome).toMatchObject({ code: "encode-failed" })
    file.abort()
    expect(fake.log.encoderState()).toBe("closed")
  })
})

// AQU-2489 (review, Nov 9): a full disk is the failure most likely on a
// multi-hour export, and it must reach the Export window with a code it can
// word, on every path and at every stage of the file.
describe("openAudioEncoder: when the file cannot be written", () => {
  /** A sink that behaves like storage running out: its nth call fails the way
   *  a browser's does, with a DOMException named QuotaExceededError. */
  function fullDiskSink(failOn: { write?: number; patch?: number }) {
    const inner = memorySink()
    const quota = new DOMException("The quota has been exceeded.", "QuotaExceededError")
    let writes = 0
    let patches = 0
    return {
      quota,
      async write(bytes: Parameters<typeof inner.write>[0]) {
        writes += 1
        if (writes === failOn.write) throw quota
        inner.write(bytes)
      },
      async patch(position: number, bytes: Parameters<typeof inner.write>[0]) {
        patches += 1
        if (patches === failOn.patch) throw quota
        inner.patch(position, bytes)
      },
    }
  }

  const writeFailed = (sink: { quota: DOMException }) => ({
    name: "AudioFormatError",
    code: "write-failed",
    cause: sink.quota,
  })

  it("WAV: storage running out part-way is 'write-failed', with the browser's own error kept as the cause", async () => {
    const sink = fullDiskSink({ write: 3 })
    const file = await openAudioEncoder("wav-24-48k-stereo", sink)
    await file.write([noise(4800, 1)])
    const refused = await file.write([noise(4800, 2)]).catch((e: unknown) => e)
    expect(refused).toMatchObject(writeFailed(sink))
    expect((refused as Error).message).toMatch(/could not be written/)
    expect((refused as Error).message).toMatch(/quota has been exceeded/)
    // The file is finished with: it cannot be closed as if it were whole.
    await expect(file.close()).rejects.toMatchObject({ code: "bad-input" })
  })

  it("WAV: the same when the very first bytes fail, and when going back to fill in the sizes fails", async () => {
    const atOpen = fullDiskSink({ write: 1 })
    await expect(openAudioEncoder("wav-16-48k-mono", atOpen)).rejects.toMatchObject(writeFailed(atOpen))
    const atClose = fullDiskSink({ patch: 1 })
    const file = await openAudioEncoder("wav-16-48k-mono", atClose)
    await file.write([noise(4800)])
    await expect(file.close()).rejects.toMatchObject(writeFailed(atClose))
  })

  it("M4A: storage running out is 'write-failed' too, not an encoder failure and not a bare error", async () => {
    // Sink writes on this path: the opening boxes, then the audio in batches,
    // then the index. The second is the first batch of audio.
    const sink = fullDiskSink({ write: 2 })
    const file = await openAudioEncoder("m4a-48k-mono", sink, { codecs: fakeAudioCodecs().codecs })
    const outcome = await (async () => {
      for (let i = 0; i < 10; i += 1) await file.write([noise(4800, i)])
      return file.close()
    })().catch((e: unknown) => e)
    expect(outcome).toMatchObject(writeFailed(sink))
    file.abort()

    const atOpen = fullDiskSink({ write: 1 })
    await expect(
      openAudioEncoder("m4a-48k-mono", atOpen, { codecs: fakeAudioCodecs().codecs }),
    ).rejects.toMatchObject(writeFailed(atOpen))
  })

  it("a sink that throws straight away (not through a promise) is reported the same way", async () => {
    const sink = memorySink()
    const file = await openAudioEncoder("wav-16-48k-mono", sink)
    const boom = new Error("drive unplugged")
    sink.write = () => {
      throw boom
    }
    await expect(file.write([noise(100)])).rejects.toMatchObject({ code: "write-failed", cause: boom })
  })
})

// AQU-2489 (review, Nov 9): cancelling. abort() used to flip a flag that the
// write in flight never looked at: the rest of the chunk still went to the
// file, the writer then reopened itself, took more audio and "finished" the
// cancelled file.
describe("openAudioEncoder: cancelling with abort()", () => {
  /** A sink that takes a while over each write, like a real file, and can
   *  run something the moment its nth write starts. */
  function slowSink(msPerWrite: number) {
    const inner = memorySink()
    const sink = {
      started: 0,
      onWriteStart: null as ((n: number) => void) | null,
      async write(bytes: Parameters<typeof inner.write>[0]) {
        sink.started += 1
        sink.onWriteStart?.(sink.started)
        await new Promise((resolve) => setTimeout(resolve, msPerWrite))
        inner.write(bytes)
      },
      async patch(position: number, bytes: Parameters<typeof inner.write>[0]) {
        inner.patch(position, bytes)
      },
      bytes: inner.bytes,
      patches: inner.patches,
    }
    return sink
  }

  const ABORTED = { name: "AudioFormatError", code: "aborted" }

  it("WAV: abort during a ten-block write stops it there; nothing more reaches the file and the write does not resolve", async () => {
    const sink = slowSink(5)
    const file = await openAudioEncoder("wav-16-48k-mono", sink)
    let startedAtAbort = -1
    // Writes: 1 is the header, 2 the first block. Cancel while the third is going.
    sink.onWriteStart = (n) => {
      if (n === 3) {
        file.abort()
        startedAtAbort = sink.started
      }
    }
    const inFlight = file.write([noise(16_384 * 10, 3)])
    await expect(inFlight).rejects.toMatchObject(ABORTED)
    expect(startedAtAbort).toBe(3)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(sink.started).toBe(3)

    // And it stays cancelled: no more audio is taken, and the cancelled file
    // is never "finished" with a whole header.
    await expect(file.write([noise(100)])).rejects.toMatchObject(ABORTED)
    await expect(file.close()).rejects.toMatchObject(ABORTED)
    expect(sink.started).toBe(3)
    expect(sink.patches).toEqual([])
    expect(new DataView(sink.bytes().buffer).getUint32(4, true)).toBe(0xffff_ffff)
  })

  it("abort between writes: the next write and close are refused as cancelled, and nothing is sent", async () => {
    const sink = memorySink()
    const file = await openAudioEncoder("wav-24-44k-stereo", sink)
    await file.write([noise(4800)])
    const before = sink.bytes().length
    file.abort()
    await expect(file.write([noise(4800)])).rejects.toMatchObject(ABORTED)
    await expect(file.close()).rejects.toMatchObject(ABORTED)
    expect(sink.bytes().length).toBe(before)
    expect(sink.patches).toEqual([])
  })

  it("abort while close is finishing: close is refused as cancelled and the sizes are not filled in", async () => {
    const sink = slowSink(5)
    const file = await openAudioEncoder("wav-16-44k-mono", sink)
    await file.write([noise(4800)])
    // At 44.1 kHz close first writes the resampler's tail; cancel during that.
    const startedBeforeClose = sink.started
    sink.onWriteStart = (n) => {
      if (n === startedBeforeClose + 1) file.abort()
    }
    await expect(file.close()).rejects.toMatchObject(ABORTED)
    expect(sink.patches).toEqual([])
  })

  it("one very large chunk into a sink that never waits can still be cancelled part-way", async () => {
    // Two minutes in one array, to a memory sink: nothing in the write ever
    // waits on its own, so the timer below can only run if the writer steps
    // aside for it. It used to run after the whole chunk had been written.
    const sink = memorySink()
    const file = await openAudioEncoder("wav-16-44k-mono", sink)
    const chunk = noise(48_000 * 120, 5)
    setTimeout(() => file.abort(), 0)
    await expect(file.write([chunk])).rejects.toMatchObject(ABORTED)
    const whole = 44 + 44_100 * 120 * 2
    expect(sink.bytes().length).toBeLessThan(whole / 2)
  })

  it("M4A: abort during a write is the same 'cancelled', the batch waiting behind the one in flight never reaches the file, and the encoder is let go", async () => {
    // Frames padded to 140 KB: every two fill a batch, so one piece of audio
    // (four frames) queues two sink writes, the second behind the first.
    const fake = fakeAudioCodecs({ frameBytes: 140_000 })
    const sink = slowSink(15)
    const file = await openAudioEncoder("m4a-48k-mono", sink, { codecs: fake.codecs })
    // Writes: 1 is the opening boxes, 2 the first batch of audio.
    sink.onWriteStart = (n) => {
      if (n === 2) file.abort()
    }
    const inFlight = file.write([noise(48_000, 7)])
    await expect(inFlight).rejects.toMatchObject(ABORTED)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(sink.started).toBe(2)
    expect(fake.log.encoderState()).toBe("closed")
    await expect(file.write([noise(100)])).rejects.toMatchObject(ABORTED)
    await expect(file.close()).rejects.toMatchObject(ABORTED)
    expect(sink.started).toBe(2)
  })

  it("abort after a finished file changes nothing", async () => {
    const sink = memorySink()
    const file = await openAudioEncoder("wav-16-48k-mono", sink)
    await file.write([noise(100)])
    const result = await file.close()
    file.abort()
    expect(sink.bytes().length).toBe(result.byteLength)
  })
})

// AQU-2489 (review, Nov 9): an exporter that only catches the error (and never
// calls abort) must not leave the browser's AAC encoder held.
describe("openAudioEncoder: a failed file lets go of the encoder by itself", () => {
  it("an encoder failure, with no abort() from the caller", async () => {
    const fake = fakeAudioCodecs({ failAfterFrames: 3 })
    const file = await openAudioEncoder("m4a-48k-mono", memorySink(), { codecs: fake.codecs })
    const outcome = await (async () => {
      for (let i = 0; i < 10; i += 1) await file.write([noise(4800, i)])
      return file.close()
    })().catch((e: unknown) => e)
    expect(outcome).toMatchObject({ code: "encode-failed" })
    expect(fake.log.encoderState()).toBe("closed")
  })

  it("the size limit, a failed file write, and overlapping writes, the same", async () => {
    const tooLarge = fakeAudioCodecs()
    const small = await openAudioEncoder("m4a-48k-mono", memorySink(), { codecs: tooLarge.codecs, sizeLimit: 36 + 40 })
    const outcome = await (async () => {
      for (let i = 0; i < 20; i += 1) await small.write([noise(4800, i)])
      return small.close()
    })().catch((e: unknown) => e)
    expect(outcome).toMatchObject({ code: "too-large" })
    expect(tooLarge.log.encoderState()).toBe("closed")

    const diskFull = fakeAudioCodecs({ frameBytes: 140_000 })
    const sink = memorySink()
    const file = await openAudioEncoder("m4a-48k-mono", sink, { codecs: diskFull.codecs })
    sink.write = () => {
      throw new Error("disk full")
    }
    await expect(file.write([noise(48_000)])).rejects.toMatchObject({ code: "write-failed" })
    expect(diskFull.log.encoderState()).toBe("closed")

    const overlap = fakeAudioCodecs()
    const twice = await openAudioEncoder("m4a-48k-mono", memorySink(), { codecs: overlap.codecs })
    await Promise.allSettled([twice.write([noise(4800)]), twice.write([noise(4800)])])
    expect(overlap.log.encoderState()).toBe("closed")
  })
})
