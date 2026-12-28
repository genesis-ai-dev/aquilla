// AQU-2670 (spec b7): the peak levels give every column its loudest sample,
// at any zoom, without rescanning the samples; on a weak device only the
// coarse levels are kept and short spans read the samples.
import { describe, expect, it } from "vitest"
import { maxAbsIn, peakLevelsOf } from "./peaks"

function noise(n: number, seed = 7): Float32Array {
  const out = new Float32Array(n)
  let s = seed
  for (let i = 0; i < n; i++) {
    s = (s * 16807) % 2147483647
    out[i] = ((s / 2147483647) * 2 - 1) * (0.2 + 0.8 * Math.abs(Math.sin(i / 3000)))
  }
  return out
}
const rawMax = (d: Float32Array, a: number, b: number) => {
  let m = 0
  for (let i = a; i < b; i++) m = Math.max(m, Math.abs(d[i]))
  return m
}

describe("the Station's peak levels", () => {
  const data = noise(48_000 * 5)

  it("keeps four levels, 256 to 16 384 samples a bin", () => {
    expect(peakLevelsOf(data, false).map((l) => l.bin)).toEqual([256, 1024, 4096, 16384])
  })

  it("never draws a column lower than its loudest sample, and never louder than the bins around it", () => {
    const levels = peakLevelsOf(noise(48_000 * 5, 11), false)
    const d = noise(48_000 * 5, 11)
    for (const [a, b] of [[0, 600], [1000, 9000], [12_345, 80_000], [100_000, 239_000], [5, 9]]) {
      const got = maxAbsIn(d, a, b, levels)
      expect(got).toBeGreaterThanOrEqual(rawMax(d, a, b) - 1e-7)
      expect(got).toBeLessThanOrEqual(rawMax(d, Math.max(0, a - 16384), Math.min(d.length, b + 16384)) + 1e-7)
    }
  })

  it("on a weak device keeps only the coarse levels; a short span reads the samples, exactly", () => {
    const d = noise(48_000 * 5, 3)
    const levels = peakLevelsOf(d, true)
    expect(levels.map((l) => l.bin)).toEqual([4096, 16384])
    expect(maxAbsIn(d, 1000, 3000, levels)).toBeCloseTo(rawMax(d, 1000, 3000), 7)
  })
})
