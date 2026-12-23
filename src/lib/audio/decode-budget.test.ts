// AQU-2835: one decode-memory budget that counts channels and copies, lower
// on phones and iPads.
import { describe, expect, it, vi } from "vitest"
import {
  DECODE_BUDGET_BYTES,
  decodeBudgetBytes,
  decodePeakBytes,
  fitsDecodeBudget,
  fitsTranscribeOnImport,
  isTouchDevice,
  sniffAudioShape,
  TOUCH_DECODE_BUDGET_BYTES,
  typicalBitsPerSecond,
} from "./decode-budget"
import { decodeSharedClipPcm, DecodeTooLargeError } from "./shared-clip-decode"
import { keepForTranscription } from "./transcribe-on-import"

const MB = 1024 * 1024
const IPAD = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15", maxTouchPoints: 5 }
const MAC = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15", maxTouchPoints: 0 }
const IPHONE = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)", maxTouchPoints: 5 }

function wav(seconds: number, channels: number, rate = 48_000): Uint8Array {
  const dataBytes = Math.round(seconds * rate) * channels * 2
  const b = new Uint8Array(44)
  const v = new DataView(b.buffer)
  b.set([82, 73, 70, 70], 0) // RIFF
  v.setUint32(4, 36 + dataBytes, true)
  b.set([87, 65, 86, 69], 8) // WAVE
  b.set([102, 109, 116, 32], 12) // "fmt "
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, channels, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * channels * 2, true)
  v.setUint16(32, channels * 2, true)
  v.setUint16(34, 16, true)
  b.set([100, 97, 116, 97], 36) // data
  v.setUint32(40, dataBytes, true)
  return b
}

describe("the budget", () => {
  it("is 384 MB on a computer and 256 MB on a phone or an iPad (even one asking for desktop pages)", () => {
    expect(decodeBudgetBytes(MAC)).toBe(DECODE_BUDGET_BYTES)
    expect(decodeBudgetBytes(IPAD)).toBe(TOUCH_DECODE_BUDGET_BYTES)
    expect(decodeBudgetBytes(IPHONE)).toBe(256 * MB)
    expect(isTouchDevice(MAC)).toBe(false)
    expect(isTouchDevice(IPAD)).toBe(true)
  })

  it("counts every decoded channel as Float32, plus one copy of the bytes (nothing twice)", () => {
    const monoPcm = 60 * 48_000 * 4
    expect(decodePeakBytes({ seconds: 60, rate: 48_000, channels: 2 })).toBe(2 * monoPcm)
    expect(decodePeakBytes({ seconds: 60, rate: 48_000, channels: 1 })).toBe(monoPcm)
    expect(decodePeakBytes({ seconds: 60, rate: 48_000, channels: 1, compressedBytes: 1000 })).toBe(monoPcm + 1000)
    // Unknown channels count as stereo.
    expect(decodePeakBytes({ seconds: 60, rate: 48_000 })).toBe(2 * monoPcm)
  })

  it("the review's case: a 30-minute stereo sermon no longer passes as 345 MB", () => {
    const sermon = { seconds: 30 * 60, rate: 48_000, channels: 2 }
    expect(decodePeakBytes(sermon)).toBeGreaterThan(600 * MB)
    expect(fitsDecodeBudget(sermon, DECODE_BUDGET_BYTES)).toBe(false)
  })

  it("a length nobody knows is estimated from the bytes at a typical bitrate, not the lowest", () => {
    // 200 KB at 128 kbps = 12.5 s; at 64 kbps (webm, Ogg) = 25 s.
    expect(decodePeakBytes({ seconds: null, rate: 48_000, channels: 1, compressedBytes: 200_000 })).toBe(
      decodePeakBytes({ seconds: 12.5, rate: 48_000, channels: 1, compressedBytes: 200_000 }),
    )
    expect(decodePeakBytes({ seconds: null, rate: 48_000, channels: 1, compressedBytes: 200_000, bitsPerSecond: 64_000 })).toBe(
      decodePeakBytes({ seconds: 25, rate: 48_000, channels: 1, compressedBytes: 200_000 }),
    )
  })

  it("an ordinary take over 3 minutes fits an iPad (it was refused past about 2:55)", () => {
    // A 48 kHz mono WAV, as the recorder makes: 96 KB of source a second.
    const take = (seconds: number, channels = 1) => ({ seconds, rate: 48_000, channels, compressedBytes: seconds * 48_000 * 2 * channels })
    expect(fitsDecodeBudget(take(5 * 60), TOUCH_DECODE_BUDGET_BYTES)).toBe(true)
    expect(fitsDecodeBudget(take(15 * 60), TOUCH_DECODE_BUDGET_BYTES)).toBe(true)
    expect(fitsDecodeBudget(take(16 * 60), TOUCH_DECODE_BUDGET_BYTES)).toBe(false)
    expect(fitsDecodeBudget(take(7 * 60, 2), TOUCH_DECODE_BUDGET_BYTES)).toBe(true)
    expect(fitsDecodeBudget(take(8 * 60, 2), TOUCH_DECODE_BUDGET_BYTES)).toBe(false)
  })
})

describe("sniffAudioShape", () => {
  it("reads a WAV's channels and length from its header", () => {
    expect(sniffAudioShape(wav(2, 2))).toEqual({ channels: 2, seconds: 2 })
    expect(sniffAudioShape(wav(1.5, 1))).toEqual({ channels: 1, seconds: 1.5 })
  })

  it("is null for what it can't read", () => {
    expect(sniffAudioShape(new Uint8Array([1, 2, 3, 4, 5]))).toBeNull()
  })
})

/** An m4a's first bytes ("ftyp"), padded to `size`. */
function m4a(size: number): Uint8Array {
  const b = new Uint8Array(size)
  b.set([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20], 0) // ....ftypM4A
  return b
}

describe("film and import transcription's whole decode (AQU-2835 review)", () => {
  const pcmOf = (seconds: number) => async () => new Float32Array(seconds * 16_000)

  it("on a computer an m4a of unknown length is decoded as before, not refused up front", async () => {
    // 10 MB at the old 32 kbps guess was 42 minutes: refused. A 30-minute import transcribes.
    const decodeWhole = vi.fn(pcmOf(30 * 60))
    await expect(decodeSharedClipPcm(m4a(10 * MB), decodeWhole, { touch: false })).resolves.toHaveLength(30 * 60 * 16_000)
    expect(decodeWhole).toHaveBeenCalledOnce()
  })

  it("on a computer only a decode whose result is past the budget is refused", async () => {
    await expect(decodeSharedClipPcm(m4a(1000), pcmOf(10), { touch: false, budgetBytes: 1000 })).rejects.toBeInstanceOf(DecodeTooLargeError)
  })

  it("on a touch device the caller's known length decides, before the decode", async () => {
    const decodeWhole = vi.fn(pcmOf(1))
    await expect(decodeSharedClipPcm(m4a(10 * MB), decodeWhole, { touch: true, budgetBytes: 256 * MB, clipDurationMs: 10 * 60_000 })).resolves.toBeInstanceOf(Float32Array)
    await expect(decodeSharedClipPcm(m4a(10 * MB), decodeWhole, { touch: true, budgetBytes: 256 * MB, clipDurationMs: 3 * 60 * 60_000 })).rejects.toBeInstanceOf(DecodeTooLargeError)
    expect(decodeWhole).toHaveBeenCalledOnce()
  })

  it("on a touch device an unknown length is estimated at the kind's usual bitrate", async () => {
    // 10 MB of m4a at 128 kbps is about 11 minutes: it fits.
    await expect(decodeSharedClipPcm(m4a(10 * MB), pcmOf(1), { touch: true, budgetBytes: 256 * MB })).resolves.toBeInstanceOf(Float32Array)
    // 100 MB is about 1 h 49 min: refused before decoding.
    await expect(decodeSharedClipPcm(m4a(100 * MB), pcmOf(1), { touch: true, budgetBytes: 256 * MB })).rejects.toBeInstanceOf(DecodeTooLargeError)
  })

  it("knows the usual bitrate of each kind", () => {
    expect(typicalBitsPerSecond(m4a(16))).toBe(128_000)
    expect(typicalBitsPerSecond(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0]))).toBe(64_000)
    expect(typicalBitsPerSecond(new TextEncoder().encode("OggS...."))).toBe(64_000)
    expect(typicalBitsPerSecond(new TextEncoder().encode("fLaC...."))).toBe(800_000)
    expect(typicalBitsPerSecond(new Uint8Array(8))).toBe(128_000)
  })
})

// AQU-2837: Import and transcribe… on a film, asked before any byte moves.
describe("fitsTranscribeOnImport (AQU-2837)", () => {
  it("refuses a one-hour, 1.2 GB film everywhere: its bytes alone are over the budget", () => {
    expect(fitsTranscribeOnImport({ sizeBytes: 1200 * MB, durationMs: 60 * 60_000 }, DECODE_BUDGET_BYTES)).toBe(false)
  })
  it("a short film fits both; a bigger one fits a computer, and not an iPad", () => {
    const short = { sizeBytes: 60 * MB, durationMs: 8 * 60_000 }
    expect(fitsTranscribeOnImport(short, DECODE_BUDGET_BYTES)).toBe(true)
    expect(fitsTranscribeOnImport(short, TOUCH_DECODE_BUDGET_BYTES)).toBe(true)
    const film = { sizeBytes: 180 * MB, durationMs: 12 * 60_000 }
    expect(fitsTranscribeOnImport(film, DECODE_BUDGET_BYTES)).toBe(true)
    expect(fitsTranscribeOnImport(film, TOUCH_DECODE_BUDGET_BYTES)).toBe(false)
  })
  it("a film of unknown length is taken as long", () => {
    expect(fitsTranscribeOnImport({ sizeBytes: 60 * MB }, DECODE_BUDGET_BYTES)).toBe(false)
  })
})

describe("keepForTranscription (AQU-2837)", () => {
  it("keeps the picked file under its stored name, so the run never downloads it", async () => {
    const put = vi.fn(async () => {})
    const file = new Blob([new Uint8Array(1024)])
    expect(await keepForTranscription(file, { audioId: "f1-audio", ext: "mp4" }, 60_000, put)).toBe(true)
    expect(put).toHaveBeenCalledWith("f1-audio", "mp4", file)
  })
  it("keeps nothing it couldn't decode here", async () => {
    const put = vi.fn(async () => {})
    const big = { size: 1200 * MB } as Blob
    expect(await keepForTranscription(big, { audioId: "a", ext: "mp4" }, 60 * 60_000, put)).toBe(false)
    expect(put).not.toHaveBeenCalled()
  })
})
