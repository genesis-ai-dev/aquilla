// AQU-2489 (Sam, Nov 9): the chunked WAV writer.
//
// What has to hold: every one of the eight shapes has exactly the header the
// format says it must; the audio that comes back out is the audio that went
// in, at the same level and the same length; writing in pieces gives the same
// file as writing at once; and a file that would pass 4 GB is refused in
// words, not written broken.

import { describe, it, expect } from "vitest"
import { encodeWavPcm16 } from "@/lib/audio/wav-encode"
import { wavSamples } from "@/lib/audio/blob-peaks"
import { wavLengthMs } from "@/lib/audio/bulk-upload/read-length"
import { buildBextPayload, readWavFormat, trimWav, withBwfTimestamp } from "@/lib/export/audio-bwf"
import { AudioFormatError } from "./errors"
import type { WavFileFormat } from "./formats"
import { RIFF_SIZE_LIMIT, openWavWriter, wavHeader, wavMaxFrames, type WavWriterOptions } from "./wav-writer"
import { HAS_CORE_AUDIO, coreAudioDecode, db, inChunks, memorySink, noise, riffChunks, rms, sine } from "./__test__/helpers"

const VARIANTS: WavFileFormat[] = []
for (const bitDepth of [16, 24] as const) {
  for (const sampleRate of [44100, 48000] as const) {
    for (const channels of [1, 2] as const) VARIANTS.push({ container: "wav", bitDepth, sampleRate, channels })
  }
}
const label = (f: WavFileFormat) => `${f.bitDepth}-bit ${f.sampleRate} Hz ${f.channels === 1 ? "mono" : "stereo"}`

async function writeWav(
  format: WavFileFormat,
  chunks: readonly (readonly Float32Array[])[],
  options?: WavWriterOptions,
): Promise<Uint8Array> {
  const sink = memorySink()
  const writer = await openWavWriter(format, sink, options)
  for (const chunk of chunks) await writer.write(chunk)
  await writer.close()
  return sink.bytes()
}

const ascii = (text: string) => [...text].map((ch) => ch.charCodeAt(0))
const u16 = (n: number) => [n & 0xff, (n >>> 8) & 0xff]
const u32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]

/** The canonical 44-byte PCM header, written out field by field from the
 *  format's definition (not from the writer's code). */
function expectedHeader(format: WavFileFormat, frames: number): number[] {
  const blockAlign = (format.bitDepth / 8) * format.channels
  const dataBytes = frames * blockAlign
  const pad = dataBytes % 2
  return [
    ...ascii("RIFF"),
    ...u32(4 + 24 + 8 + dataBytes + pad), // "WAVE" + fmt chunk + data head + audio + pad
    ...ascii("WAVE"),
    ...ascii("fmt "),
    ...u32(16),
    ...u16(1), // PCM
    ...u16(format.channels),
    ...u32(format.sampleRate),
    ...u32(format.sampleRate * blockAlign), // bytes a second
    ...u16(blockAlign),
    ...u16(format.bitDepth),
    ...ascii("data"),
    ...u32(dataBytes),
  ]
}

describe("WAV headers", () => {
  it.each(VARIANTS.map((f) => [label(f), f] as const))("%s: the 44 header bytes are exact", async (_name, format) => {
    // 5 frames: odd on purpose, so 24-bit mono owes a pad byte.
    const frames = 5
    const bytes = await writeWav(format, [[sine(1000, format.sampleRate, frames)]])
    const blockAlign = (format.bitDepth / 8) * format.channels
    const pad = (frames * blockAlign) % 2

    expect([...bytes.subarray(0, 44)]).toEqual(expectedHeader(format, frames))
    expect(bytes.length).toBe(44 + frames * blockAlign + pad)
    // The readers already in the repo agree with what was written.
    expect(readWavFormat(bytes)).toEqual({
      audioFormat: 1,
      channels: format.channels,
      sampleRate: format.sampleRate,
      bitsPerSample: format.bitDepth,
      blockAlign,
    })
    expect(wavLengthMs(bytes)).toBe(Math.round((frames / format.sampleRate) * 1000))
  })

  it("spot check against bytes typed out by hand: 24-bit, 44.1 kHz, stereo, 2 frames", async () => {
    const bytes = await writeWav({ container: "wav", bitDepth: 24, sampleRate: 44100, channels: 2 }, [
      [new Float32Array([1, -1])],
    ])
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")
    expect(hex).toBe(
      "52494646" + "30000000" + "57415645" + // RIFF, 48, WAVE
        "666d7420" + "10000000" + "0100" + "0200" + // fmt , 16, PCM, 2 channels
        "44ac0000" + "98090400" + "0600" + "1800" + // 44100, 264600 bytes/s, 6, 24
        "64617461" + "0c000000" + // data, 12
        "ffff7f" + "ffff7f" + "000080" + "000080", // +full scale L R, -full scale L R
    )
  })

  it("an odd number of audio bytes gets a pad byte the RIFF size counts and the data size does not", async () => {
    const bytes = await writeWav({ container: "wav", bitDepth: 24, sampleRate: 48000, channels: 1 }, [
      [new Float32Array([0.25, 0.25, 0.25])],
    ])
    const view = new DataView(bytes.buffer)
    expect(bytes.length).toBe(44 + 9 + 1)
    expect(view.getUint32(4, true)).toBe(bytes.length - 8)
    expect(view.getUint32(40, true)).toBe(9)
    expect(bytes[53]).toBe(0)
  })

  it("while open the sizes read 'not known yet'; close fills them in with one patch", async () => {
    const sink = memorySink()
    const writer = await openWavWriter({ container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 }, sink)
    await writer.write([new Float32Array(100)])
    const open = sink.bytes()
    expect(new DataView(open.buffer).getUint32(4, true)).toBe(0xffff_ffff)
    expect(new DataView(open.buffer).getUint32(40, true)).toBe(0xffff_ffff)
    // A file cut off here still reads as 100 frames by our own length reader.
    expect(wavLengthMs(open)).toBe(Math.round((100 / 48000) * 1000))

    const result = await writer.close()
    expect(result).toEqual({ frames: 100, byteLength: 244 })
    expect(sink.patches).toEqual([{ position: 0, length: 44 }])
    expect(new DataView(sink.bytes().buffer).getUint32(40, true)).toBe(200)
  })

  it("at the true 4 GB ceiling the size fields still hold the real numbers", () => {
    const format: WavFileFormat = { container: "wav", bitDepth: 24, sampleRate: 48000, channels: 2 }
    const frames = wavMaxFrames(format)
    const view = new DataView(wavHeader(format, frames * 6).buffer)
    expect(view.getUint32(40, true)).toBe(frames * 6)
    expect(view.getUint32(4, true)).toBe(36 + frames * 6)
    expect(36 + frames * 6).toBeLessThanOrEqual(RIFF_SIZE_LIMIT)
    expect(36 + (frames + 1) * 6).toBeGreaterThan(RIFF_SIZE_LIMIT)
  })
})

describe("WAV samples", () => {
  it("16-bit, 48 kHz, mono is byte for byte what every export writes today", async () => {
    const samples = noise(4801, 7, 1.2) // past full scale in places, so clamping is covered
    samples[10] = Number.NaN
    samples[11] = Number.POSITIVE_INFINITY
    const ours = await writeWav({ container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 }, [[samples]])
    const todays = new Uint8Array(await encodeWavPcm16(samples, 48000).arrayBuffer())
    expect(ours).toEqual(todays)
  })

  it("full scale, half scale, silence and nonsense land on the right values", async () => {
    const input = new Float32Array([1, -1, 0.5, -0.5, 0, 2, -2, Number.NaN])
    const b16 = await writeWav({ container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 }, [[input]])
    const v16 = new DataView(b16.buffer)
    expect(Array.from({ length: 8 }, (_, i) => v16.getInt16(44 + i * 2, true))).toEqual([
      32767, -32768, 16384, -16384, 0, 32767, -32768, 0,
    ])

    const b24 = await writeWav({ container: "wav", bitDepth: 24, sampleRate: 48000, channels: 1 }, [[input]])
    const read24 = (i: number) => {
      const at = 44 + i * 3
      const v = b24[at]! | (b24[at + 1]! << 8) | (b24[at + 2]! << 16)
      return v & 0x80_0000 ? v - 0x100_0000 : v
    }
    expect(Array.from({ length: 8 }, (_, i) => read24(i))).toEqual([
      8388607, -8388608, 4194304, -4194304, 0, 8388607, -8388608, 0,
    ])
  })

  it("one stream into a stereo file is on both channels; two streams go left then right", async () => {
    const format: WavFileFormat = { container: "wav", bitDepth: 16, sampleRate: 48000, channels: 2 }
    const left = new Float32Array([0.25, 0.5, -0.25])
    const right = new Float32Array([-1, 0, 1])
    const frame = (bytes: Uint8Array) => {
      const v = new DataView(bytes.buffer)
      return Array.from({ length: 6 }, (_, i) => v.getInt16(44 + i * 2, true))
    }
    expect(frame(await writeWav(format, [[left]]))).toEqual([8192, 8192, 16384, 16384, -8192, -8192])
    expect(frame(await writeWav(format, [[left, right]]))).toEqual([8192, -32768, 16384, 0, -8192, 32767])
  })

  it("a channel count the file cannot take is refused", async () => {
    const writer = await openWavWriter({ container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 }, memorySink())
    await expect(writer.write([new Float32Array(4), new Float32Array(4)])).rejects.toMatchObject({ code: "bad-input" })
  })

  it.each(VARIANTS.map((f) => [label(f), f] as const))(
    "%s: written in uneven pieces is the same file as written at once",
    async (_name, format) => {
      const left = noise(20_011, 3)
      const right = noise(20_011, 4)
      const streams = format.channels === 2 ? [left, right] : [left]
      const whole = await writeWav(format, [streams], { dither: "tpdf" })

      const sizes = [1, 7, 480, 4096, 333, 2]
      const pieces = streams.map((s) => inChunks(s, sizes))
      const chunked = await writeWav(
        format,
        pieces[0]!.map((_, i) => pieces.map((p) => p[i]!)),
        { dither: "tpdf" },
      )
      expect(chunked.length).toBe(whole.length)
      expect(chunked).toEqual(whole)
    },
  )
})

describe("WAV dither (16-bit, optional)", () => {
  const format: WavFileFormat = { container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 }
  const values = (bytes: Uint8Array) => {
    const v = new DataView(bytes.buffer)
    return Array.from({ length: (bytes.length - 44) / 2 }, (_, i) => v.getInt16(44 + i * 2, true))
  }

  it("keeps a level too quiet to round: a third of one step survives as an average", async () => {
    const quiet = new Float32Array(48_000).fill(0.3 / 32767)
    expect(values(await writeWav(format, [[quiet]])).every((v) => v === 0)).toBe(true)
    const dithered = values(await writeWav(format, [[quiet]], { dither: "tpdf" }))
    const mean = dithered.reduce((a, b) => a + b, 0) / dithered.length
    expect(mean).toBeGreaterThan(0.27)
    expect(mean).toBeLessThan(0.33)
    expect(Math.max(...dithered.map(Math.abs))).toBeLessThanOrEqual(1)
  })

  it("moves no sample by more than one step, never wraps at full scale, and is the same every time", async () => {
    const loud = sine(997, 48000, 9_600, 1)
    const plain = values(await writeWav(format, [[loud]]))
    const a = values(await writeWav(format, [[loud]], { dither: "tpdf" }))
    const b = values(await writeWav(format, [[loud]], { dither: "tpdf" }))
    expect(a).toEqual(b)
    expect(a).not.toEqual(plain)
    expect(Math.max(...a.map((v, i) => Math.abs(v - plain[i]!)))).toBe(1)
  })

  it("is ignored for 24-bit, which has nothing to gain from it", async () => {
    const f24: WavFileFormat = { ...format, bitDepth: 24 }
    const samples = noise(1000, 5)
    expect(await writeWav(f24, [[samples]], { dither: "tpdf" })).toEqual(await writeWav(f24, [[samples]]))
  })
})

describe("WAV broadcast timestamp", () => {
  const info = { description: "MIX", originator: "Aquilla", originatorRef: "cell-1", timeReferenceSamples: 44100 * 90 }

  it.each(VARIANTS.map((f) => [label(f), f] as const))(
    "%s: a bext chunk given at open is the file withBwfTimestamp would have made",
    async (_name, format) => {
      const streams = [sine(440, format.sampleRate, 101)]
      const plain = await writeWav(format, [streams])
      const stamped = await writeWav(format, [streams], { bext: buildBextPayload(info) })
      expect(stamped).toEqual(withBwfTimestamp(plain, info))
      // And the audio is where the chunk list says it is.
      const data = riffChunks(stamped).find((c) => c.id === "data")!
      expect(data.body).toEqual(plain.subarray(44, 44 + data.size))
      expect(riffChunks(stamped).map((c) => c.id)).toEqual(["fmt ", "bext", "data"])
    },
  )

  it("the existing tools still work on a finished file: stamp it afterwards, trim it by bytes", async () => {
    const format: WavFileFormat = { container: "wav", bitDepth: 24, sampleRate: 48000, channels: 2 }
    const plain = await writeWav(format, [[sine(440, 48000, 4800)]])
    const stamped = withBwfTimestamp(plain, info)
    expect(riffChunks(stamped).map((c) => c.id)).toEqual(["fmt ", "bext", "data"])
    const trimmed = trimWav(stamped, { trimStartMs: 10, trimEndMs: 60 })
    expect(riffChunks(trimmed).find((c) => c.id === "data")!.size).toBe(2400 * 6)
  })
})

describe("WAV size limit", () => {
  it("the real ceilings: every format holds the 3.5-hour mix, and the tightest stops just past 4 hours", () => {
    const hours = (f: WavFileFormat) => wavMaxFrames(f) / f.sampleRate / 3600
    for (const f of VARIANTS) expect(hours(f)).toBeGreaterThan(3.5)
    expect(wavMaxFrames({ container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 })).toBe(2_147_483_629)
    expect(wavMaxFrames({ container: "wav", bitDepth: 24, sampleRate: 48000, channels: 2 })).toBe(715_827_876)
    expect(hours({ container: "wav", bitDepth: 24, sampleRate: 48000, channels: 2 })).toBeCloseTo(4.14, 2)
    // A bext chunk is 610 bytes of the same budget.
    expect(wavMaxFrames({ container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 }, { bextBytes: 602 })).toBe(
      2_147_483_629 - 305,
    )
    // 24-bit mono: the last frame that fits must leave room for its pad byte.
    const mono24: WavFileFormat = { container: "wav", bitDepth: 24, sampleRate: 48000, channels: 1 }
    const top = wavMaxFrames(mono24)
    expect(36 + top * 3 + ((top * 3) % 2)).toBeLessThanOrEqual(RIFF_SIZE_LIMIT)
  })

  it("the chunk that would cross the limit is refused whole, and the file so far closes as a valid WAV", async () => {
    const format: WavFileFormat = { container: "wav", bitDepth: 16, sampleRate: 48000, channels: 2 }
    // Room for exactly 250 frames: 36 bytes of header after the size field, 4 bytes a frame.
    const riffSizeLimit = 36 + 250 * 4
    const sink = memorySink()
    const writer = await openWavWriter(format, sink, { riffSizeLimit })
    await writer.write([new Float32Array(200).fill(0.5)])
    const before = sink.bytes().length

    const refused = await writer.write([new Float32Array(51).fill(0.5)]).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(AudioFormatError)
    expect((refused as AudioFormatError).code).toBe("too-large")
    expect((refused as AudioFormatError).message).toMatch(/4 GB/)
    expect(sink.bytes().length).toBe(before)

    // Exactly up to the limit is fine.
    await writer.write([new Float32Array(50).fill(0.5)])
    const result = await writer.close()
    expect(result.frames).toBe(250)
    const bytes = sink.bytes()
    expect(new DataView(bytes.buffer).getUint32(4, true)).toBe(riffSizeLimit)
    expect(readWavFormat(bytes)?.channels).toBe(2)
    expect(riffChunks(bytes).find((c) => c.id === "data")!.size).toBe(1000)
  })
})

describe("WAV round trip", () => {
  it("16-bit through the app's own WAV reader: same length, same level, every sample within a step and a half", async () => {
    for (const sampleRate of [44100, 48000] as const) {
      const input = sine(1000, sampleRate, sampleRate, 0.5)
      const bytes = await writeWav({ container: "wav", bitDepth: 16, sampleRate, channels: 1 }, [[input]])
      const decoded = wavSamples(bytes.slice().buffer)!
      expect(decoded.sampleRate).toBe(sampleRate)
      expect(decoded.samples.length).toBe(input.length)
      expect(Math.abs(db(rms(decoded.samples) / rms(input)))).toBeLessThan(0.001)
      let worst = 0
      for (let i = 0; i < input.length; i += 1) worst = Math.max(worst, Math.abs(decoded.samples[i]! - input[i]!))
      expect(worst).toBeLessThan(1.5 / 32768)
    }
  })

  // Core Audio is the decoder a Mac or an iPhone would use. Mac only.
  describe.skipIf(!HAS_CORE_AUDIO)("through macOS's own decoder (Mac only)", () => {
    it.each(VARIANTS.map((f) => [label(f), f] as const))(
      "%s: rate, channels, length and level all come back, every sample within a step and a half",
      async (_name, format) => {
        const left = sine(1000, format.sampleRate, format.sampleRate / 2, 0.5)
        const right = sine(3000, format.sampleRate, format.sampleRate / 2, 0.25)
        const streams = format.channels === 2 ? [left, right] : [left]
        const decoded = coreAudioDecode(await writeWav(format, [streams]), "wav")

        expect(decoded.sampleRate).toBe(format.sampleRate)
        expect(decoded.channels.length).toBe(format.channels)
        const step = 1 / (format.bitDepth === 16 ? 32768 : 8388608)
        streams.forEach((input, c) => {
          const out = decoded.channels[c]!
          expect(out.length).toBe(input.length)
          expect(Math.abs(db(rms(out) / rms(input)))).toBeLessThan(0.001)
          let worst = 0
          for (let i = 0; i < input.length; i += 1) worst = Math.max(worst, Math.abs(out[i]! - input[i]!))
          expect(worst).toBeLessThan(1.5 * step)
        })
      },
    )
  })
})
