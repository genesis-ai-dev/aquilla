// AQU-2835 review: the Station refuses only what a phone or an iPad can't
// hold. A computer opens any length (over 10 minutes in the long mode), and
// an imported line is never refused for its whole recording's length there.
import { describe, expect, it } from "vitest"
import { assertStationCanOpen, StationTooLongError } from "./load"

const MB = 1024 * 1024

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

/** An m4a's first bytes ("ftyp"), padded to `size`. */
function m4a(size: number): Uint8Array {
  const b = new Uint8Array(size)
  b.set([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20], 0)
  return b
}

describe("opening in the Station", () => {
  it("a computer opens any length, as dev does (over 10 minutes in the long mode)", () => {
    expect(() => assertStationCanOpen(null, 60 * 60_000, { touch: false })).not.toThrow()
    expect(() => assertStationCanOpen(wav(30 * 60, 2), null, { touch: false })).not.toThrow()
  })

  it("an imported line of a long recording opens on a computer, whatever the recording's length", () => {
    // The take's durationMs is the whole hour-long recording; the line is 20 s of it.
    expect(() => assertStationCanOpen(m4a(57 * MB), 60 * 60_000, { touch: false })).not.toThrow()
  })

  it("a phone or an iPad refuses a decode past its memory, before downloading when the length is known", () => {
    expect(() => assertStationCanOpen(null, 60 * 60_000, { touch: true, budget: 256 * MB })).toThrow(StationTooLongError)
    expect(() => assertStationCanOpen(null, 5 * 60_000, { touch: true, budget: 256 * MB })).not.toThrow()
    expect(() => assertStationCanOpen(wav(30 * 60, 2), null, { touch: true, budget: 256 * MB })).toThrow(StationTooLongError)
    expect(() => assertStationCanOpen(wav(5 * 60, 1), null, { touch: true, budget: 256 * MB })).not.toThrow()
  })

  it("on a phone or an iPad, an ordinary 12-minute take opens (in the long mode)", () => {
    expect(() => assertStationCanOpen(wav(12 * 60, 1), null, { touch: true })).not.toThrow()
    expect(() => assertStationCanOpen(wav(4 * 60, 1), null, { touch: true })).not.toThrow()
  })
})
