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
} from "./decode-budget"
import { assertStationCanOpen, STATION_MAX_SEC, StationTooLongError } from "@/lib/station/load"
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
  it("is 384 MB on a computer and 96 MB on a phone or an iPad (even one asking for desktop pages)", () => {
    expect(decodeBudgetBytes(MAC)).toBe(DECODE_BUDGET_BYTES)
    expect(decodeBudgetBytes(IPAD)).toBe(TOUCH_DECODE_BUDGET_BYTES)
    expect(decodeBudgetBytes(IPHONE)).toBe(96 * MB)
    expect(isTouchDevice(MAC)).toBe(false)
    expect(isTouchDevice(IPAD)).toBe(true)
  })

  it("counts every decoded channel plus the mono result (about 3x mono for stereo), and the bytes twice", () => {
    const monoPcm = 60 * 48_000 * 4
    expect(decodePeakBytes({ seconds: 60, rate: 48_000, channels: 2 })).toBe(3 * monoPcm)
    expect(decodePeakBytes({ seconds: 60, rate: 48_000, channels: 1 })).toBe(2 * monoPcm)
    expect(decodePeakBytes({ seconds: 60, rate: 48_000, channels: 1, compressedBytes: 1000 })).toBe(2 * monoPcm + 2000)
    // Unknown channels count as stereo.
    expect(decodePeakBytes({ seconds: 60, rate: 48_000 })).toBe(3 * monoPcm)
  })

  it("the review's case: a 30-minute stereo sermon no longer passes as 345 MB", () => {
    const sermon = { seconds: 30 * 60, rate: 48_000, channels: 2 }
    expect(decodePeakBytes(sermon)).toBeGreaterThan(900 * MB)
    expect(fitsDecodeBudget(sermon, DECODE_BUDGET_BYTES)).toBe(false)
  })

  it("a length nobody knows is taken from the bytes at 32 kbps (generous, never slips past)", () => {
    // 200 KB at 32 kbps = 50 s.
    expect(decodePeakBytes({ seconds: null, rate: 48_000, channels: 1, compressedBytes: 200_000 })).toBe(50 * 48_000 * 4 * 2 + 400_000)
  })

  it("a 3-minute mono take fits an iPad; a 10-minute stereo one doesn't", () => {
    expect(fitsDecodeBudget({ seconds: 180, rate: 48_000, channels: 1 }, TOUCH_DECODE_BUDGET_BYTES)).toBe(true)
    expect(fitsDecodeBudget({ seconds: 600, rate: 48_000, channels: 2 }, TOUCH_DECODE_BUDGET_BYTES)).toBe(false)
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

describe("the Station's limit", () => {
  it("refuses anything over 10 minutes, before downloading when the length is known", () => {
    expect(() => assertStationCanOpen(null, (STATION_MAX_SEC + 1) * 1000)).toThrow(StationTooLongError)
    expect(() => assertStationCanOpen(null, 60_000)).not.toThrow()
  })

  it("refuses a recording over this device's budget, read from its header", () => {
    expect(() => assertStationCanOpen(wav(300, 2), null, TOUCH_DECODE_BUDGET_BYTES)).toThrow(StationTooLongError)
    expect(() => assertStationCanOpen(wav(300, 2), null, DECODE_BUDGET_BYTES)).not.toThrow()
  })
})

describe("film transcription's whole decode", () => {
  it("refuses a recording over the budget instead of crashing the tab", async () => {
    let decoded = false
    const decodeWhole = async () => {
      decoded = true
      return new Float32Array(0)
    }
    await expect(decodeSharedClipPcm(new Uint8Array(1000), decodeWhole, { budgetBytes: 1000 })).rejects.toBeInstanceOf(DecodeTooLargeError)
    expect(decoded).toBe(false)
    await expect(decodeSharedClipPcm(new Uint8Array(1000), decodeWhole, { budgetBytes: 100 * MB })).resolves.toBeInstanceOf(Float32Array)
  })
})

// AQU-2837: Import and transcribe… on a film, asked before any byte moves.
describe("fitsTranscribeOnImport (AQU-2837)", () => {
  it("refuses a one-hour, 1.2 GB film everywhere: its bytes alone are held twice", () => {
    expect(fitsTranscribeOnImport({ sizeBytes: 1200 * MB, durationMs: 60 * 60_000 }, DECODE_BUDGET_BYTES)).toBe(false)
  })
  it("a short film fits a computer, and not an iPad", () => {
    const film = { sizeBytes: 60 * MB, durationMs: 8 * 60_000 }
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
