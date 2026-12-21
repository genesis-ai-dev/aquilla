// AQU-2488 (review, Nov 9): Play's peak guard, offline. What it must do to the
// same material Play's limiter does (threshold -1 dBFS, ratio 20, hard knee,
// 100 ms release), and what it must never do to anything quieter.

import { describe, expect, it } from "vitest"
import { CEILING_KNEE, PeakGuard, ceiling, guardedLevel } from "./peak-guard"

const RATE = 48_000

/** Run samples through a guard in pieces of `piece`, and flush. */
function guard(input: Float32Array, piece = 4096): { out: Float32Array } {
  const g = new PeakGuard(RATE)
  const parts: Float32Array[] = []
  for (let at = 0; at < input.length; at += piece) parts.push(g.process(input.subarray(at, at + piece)).slice())
  parts.push(g.flush().slice())
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return { out }
}

const sine = (amplitude: number, sec: number, hz = 220) =>
  Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / RATE))

describe("PeakGuard", () => {
  it("hands back every sample it was given, in place, bit for bit when nothing passes -1 dBFS", () => {
    const quiet = sine(0.85, 1)
    const { out } = guard(quiet, 1000)
    expect(out.length).toBe(quiet.length)
    expect(out).toEqual(quiet)
  })

  it("holds a steady loud level to Play's curve: 1 dB more out for every 20 dB more in", () => {
    const { out } = guard(new Float32Array(RATE).fill(1.3))
    expect(out[RATE / 2]).toBeCloseTo(guardedLevel(1.3), 4)
    // -1 dBFS plus a twentieth of the 3.28 dB over it.
    expect(20 * Math.log10(out[RATE / 2])).toBeCloseTo(-1 + (20 * Math.log10(1.3) + 1) / 20, 3)
  })

  // AQU-2668 (Sam, Nov 30): a volume line raises a take +24 dB. Past +19 dBFS
  // the look-ahead alone no longer holds a peak under full scale; the last
  // safety rounds it off, where a hard clip used to flatten it at 1.
  it("never clips a +24 dBFS sine: every sample under full scale, its peaks rounded, not flattened", () => {
    const hot = sine(Math.pow(10, 24 / 20), 0.5)
    const { out } = guard(hot, 777)
    let loudest = 0
    let atOne = 0
    for (const v of out) {
      loudest = Math.max(loudest, Math.abs(v))
      if (Math.abs(v) >= 1) atOne++
    }
    expect(loudest).toBeLessThan(1)
    expect(atOne).toBe(0)
    expect(loudest).toBeGreaterThan(0.95)
  })

  it("its last safety is a knee: unchanged up to CEILING_KNEE, smooth and rising past it, never over full scale", () => {
    for (const v of [0, 0.5, -0.9, CEILING_KNEE, -CEILING_KNEE]) expect(ceiling(v)).toBe(v)
    let prev = CEILING_KNEE
    // What the guard can hand on: up to guardedLevel(+60 dBFS) ≈ 1.27.
    for (let a = CEILING_KNEE + 0.001; a < 1.3; a += 0.002) {
      const y = ceiling(a)
      expect(y).toBeGreaterThan(prev)
      expect(y).toBeLessThan(1)
      expect(ceiling(-a)).toBe(-y)
      prev = y
    }
    expect(ceiling(1e9)).toBeLessThanOrEqual(1)
  })

  it("a sudden +6 dBFS onset never passes full scale: the gain is down before the first loud sample", () => {
    const step = new Float32Array(RATE)
    step.fill(2, RATE / 2)
    const { out } = guard(step, 333)
    let loudest = 0
    for (const v of out) loudest = Math.max(loudest, Math.abs(v))
    expect(loudest).toBeLessThanOrEqual(guardedLevel(2) + 1e-6)
    expect(loudest).toBeLessThan(1)
  })

  it("lets go at Play's 100 ms release, and is untouched again once it has", () => {
    const burst = new Float32Array(RATE * 3).fill(0.5)
    burst.fill(1.2, RATE, RATE + RATE / 10)
    const { out } = guard(burst)
    const after = (ms: number) => out[RATE + RATE / 10 + Math.round((ms / 1000) * RATE)]
    // One release time after the loud part, the gain has come back all but
    // e^-1 of the way; a couple of seconds later the bed is itself exactly.
    const lowered = 1 - guardedLevel(1.2) / 1.2
    expect(after(100)).toBeCloseTo(0.5 * (1 - lowered * Math.exp(-1)), 2)
    expect(out[RATE * 3 - 1]).toBe(Math.fround(0.5))
  })

  it("the same in any size of piece", () => {
    const music = sine(1.4, 0.5)
    expect(guard(music, 7).out).toEqual(guard(music, 48_000).out)
  })
})
