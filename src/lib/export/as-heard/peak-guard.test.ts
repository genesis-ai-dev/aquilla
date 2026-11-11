// AQU-2488 (review, Nov 9): Play's peak guard, offline. What it must do to the
// same material Play's limiter does (threshold -1 dBFS, ratio 20, hard knee,
// 100 ms release), and what it must never do to anything quieter.

import { describe, expect, it } from "vitest"
import { PeakGuard, guardedLevel } from "./peak-guard"

const RATE = 48_000

/** Run samples through a guard in pieces of `piece`, and flush. */
function guard(input: Float32Array, piece = 4096, opts: { armAbove?: number } = {}): { out: Float32Array; lowestGain: number; firstLowered: number | null } {
  const g = new PeakGuard(RATE, opts)
  const parts: Float32Array[] = []
  for (let at = 0; at < input.length; at += piece) parts.push(g.process(input.subarray(at, at + piece)).slice())
  parts.push(g.flush().slice())
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return { out, lowestGain: g.lowestGain, firstLowered: g.firstLowered }
}

const sine = (amplitude: number, sec: number, hz = 220) =>
  Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / RATE))

describe("PeakGuard", () => {
  it("hands back every sample it was given, in place, bit for bit when nothing passes -1 dBFS", () => {
    const quiet = sine(0.85, 1)
    const { out, lowestGain } = guard(quiet, 1000)
    expect(out.length).toBe(quiet.length)
    expect(out).toEqual(quiet)
    expect(lowestGain).toBe(1)
  })

  it("holds a steady loud level to Play's curve: 1 dB more out for every 20 dB more in", () => {
    const { out } = guard(new Float32Array(RATE).fill(1.3))
    expect(out[RATE / 2]).toBeCloseTo(guardedLevel(1.3), 4)
    // -1 dBFS plus a twentieth of the 3.28 dB over it.
    expect(20 * Math.log10(out[RATE / 2])).toBeCloseTo(-1 + (20 * Math.log10(1.3) + 1) / 20, 3)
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

  it("armed only above full scale (AQU-2488, second review): hot material passes bit for bit, and the guard works from 6 ms before the first sample over", () => {
    const hot = new Float32Array(RATE * 2).fill(0.95)
    hot.fill(1.3, RATE, RATE + RATE / 10)
    const { out, firstLowered } = guard(hot, 1000, { armAbove: 1 })
    expect(out.length).toBe(hot.length)
    // Everything before the 6 ms look-ahead is exactly as it came, at -0.45 dBFS.
    expect(out.subarray(0, RATE - 287)).toEqual(hot.subarray(0, RATE - 287))
    expect(firstLowered).toBe(RATE - 287)
    let loudest = 0
    for (const v of out) loudest = Math.max(loudest, Math.abs(v))
    expect(loudest).toBeLessThan(1)
    // Never armed: nothing at or under full scale is touched.
    const level = new Float32Array(RATE).fill(1)
    expect(guard(level, 777, { armAbove: 1 })).toMatchObject({ out: level, lowestGain: 1, firstLowered: null })
  })

  // AQU-2488 (third review, Nov 10): armed above full scale, it lets go again.
  describe("armed only above full scale, it touches only the stretch around each overload", () => {
    /** 10 s at 0.97 (-0.26 dBFS), over full scale for 20 ms at 1.0 s and at 6.0 s. */
    const hot = () => {
      const x = new Float32Array(RATE * 10).fill(0.97)
      x.fill(1.2, RATE, RATE + RATE / 50)
      x.fill(1.2, 6 * RATE, 6 * RATE + RATE / 50)
      return x
    }
    const run = (input: Float32Array, piece = 4096) => {
      const g = new PeakGuard(RATE, { armAbove: 1 })
      const parts: Float32Array[] = []
      for (let at = 0; at < input.length; at += piece) parts.push(g.process(input.subarray(at, at + piece)).slice())
      parts.push(g.flush().slice())
      const out = new Float32Array(input.length)
      let at = 0
      for (const p of parts) {
        out.set(p, at)
        at += p.length
      }
      return { out, g }
    }

    it("bit for bit before the overload, and bit for bit again once the gain is back at 1", () => {
      const input = hot()
      const { out, g } = run(input)
      expect(g.stretchCount).toBe(2)
      const [first, second] = g.stretches
      // From 6 ms before each overload…
      expect(first.from).toBe(RATE - 287)
      expect(out.subarray(0, first.from)).toEqual(input.subarray(0, first.from))
      // …to where the gain is back at exactly 1, within a couple of seconds.
      expect(first.to).toBeGreaterThan(RATE + RATE / 50)
      expect(first.to).toBeLessThan(4 * RATE)
      expect(out.subarray(first.to, second.from)).toEqual(input.subarray(first.to, second.from))
      // The steady 0.97 is itself again, not 0.7 dB down to the end of the file.
      expect(out[5 * RATE]).toBe(Math.fround(0.97))
      expect(out[RATE * 10 - 1]).toBe(Math.fround(0.97))
      // Never over full scale.
      let loudest = 0
      for (const v of out) loudest = Math.max(loudest, Math.abs(v))
      expect(loudest).toBeLessThan(1)
    })

    it("arms again on the second overload, just as on the first", () => {
      const { out, g } = run(hot(), 777)
      const [first, second] = g.stretches
      expect(second.from).toBe(6 * RATE - 287)
      expect(second.to - second.from).toBe(first.to - first.from)
      expect(out[6 * RATE + 100]).toBeCloseTo(out[RATE + 100], 6)
      // The same in any size of piece.
      expect(run(hot(), 48_000).out).toEqual(out)
    })

    it("no click at either hand-over: the gain moves at most a ramp's step from one sample to the next", () => {
      const input = hot()
      const { out, g } = run(input)
      const gain = (i: number) => out[i] / input[i]
      let biggest = 0
      for (let i = 1; i < out.length; i++) biggest = Math.max(biggest, Math.abs(gain(i) - gain(i - 1)))
      // Down over its 6 ms (288 samples) from 1 to about 0.77, never at once.
      expect(biggest).toBeLessThan(1 / 288)
      for (const st of g.stretches) {
        expect(Math.abs(gain(st.from) - gain(st.from - 1))).toBeLessThan(1 / 288)
        expect(Math.abs(gain(st.to) - gain(st.to - 1))).toBeLessThan(1e-6)
      }
    })

    it("hot speech with short pauses (the reviewer's -0.3 dBFS bursts) lets go too", () => {
      const speech = new Float32Array(RATE * 30)
      for (let i = 0; i < speech.length; i++) speech[i] = i % (RATE / 2) < 0.3 * RATE ? 0.966 * Math.sin((2 * Math.PI * 180 * i) / RATE) : 0
      for (let i = 5 * RATE; i < 5 * RATE + RATE / 50; i++) speech[i] *= 1.4
      const { out, g } = run(speech)
      expect(g.stretchCount).toBe(1)
      const [st] = g.stretches
      expect(out.subarray(0, st.from)).toEqual(speech.subarray(0, st.from))
      expect(st.to).toBeLessThan(8 * RATE)
      expect(out.subarray(st.to)).toEqual(speech.subarray(st.to))
    })
  })

  it("the same in any size of piece", () => {
    const music = sine(1.4, 0.5)
    expect(guard(music, 7).out).toEqual(guard(music, 48_000).out)
  })
})
