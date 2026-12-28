// AQU-2489 (Sam, Nov 9): the sample-rate converter between 48 kHz and 44.1 kHz.
//
// What a person would hear if it were wrong: the file running long or short
// (length), everything a shade sharp or flat (pitch), a tick wherever two
// chunks met (joins), a dulled top end or false tones (quality). Each has its
// own test here.

import { describe, it, expect } from "vitest"
import { createResampler, resampledLength } from "./resample"
import { db, inChunks, noise, rms, sine } from "./__test__/helpers"

function resample(input: Float32Array, fromRate: number, toRate: number, sizes: readonly number[] = [input.length || 1]): Float32Array {
  const resampler = createResampler(fromRate, toRate)
  const parts = inChunks(input, sizes).map((chunk) => resampler.process(chunk))
  parts.push(resampler.flush())
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** How far `actual` is from a pure tone of `frequency`, in dB below the tone.
 *  The ends are left out: there the filter is half over silence, as it is at
 *  the start and end of any file. */
function errorAgainstTone(actual: Float32Array, frequency: number, sampleRate: number, amplitude: number, skip = 200): number {
  let sum = 0
  for (let i = skip; i < actual.length - skip; i += 1) {
    const ideal = amplitude * Math.sin((2 * Math.PI * frequency * i) / sampleRate)
    sum += (actual[i]! - ideal) ** 2
  }
  return db(Math.sqrt(sum / (actual.length - 2 * skip)) / (amplitude / Math.SQRT2))
}

/** The level of what is left of `samples` once the tone at `frequency` is
 *  taken out of it, whatever that tone's level and phase (a least-squares fit
 *  of a sine and a cosine). */
function rmsWithoutTone(samples: Float32Array, frequency: number, sampleRate: number, skip: number): number {
  const from = skip
  const to = samples.length - skip
  let ss = 0
  let cc = 0
  let sc = 0
  let ys = 0
  let yc = 0
  for (let i = from; i < to; i += 1) {
    const s = Math.sin((2 * Math.PI * frequency * i) / sampleRate)
    const c = Math.cos((2 * Math.PI * frequency * i) / sampleRate)
    ss += s * s
    cc += c * c
    sc += s * c
    ys += samples[i]! * s
    yc += samples[i]! * c
  }
  const det = ss * cc - sc * sc
  const a = (ys * cc - yc * sc) / det
  const b = (yc * ss - ys * sc) / det
  let sum = 0
  for (let i = from; i < to; i += 1) {
    const rest = samples[i]! - a * Math.sin((2 * Math.PI * frequency * i) / sampleRate) - b * Math.cos((2 * Math.PI * frequency * i) / sampleRate)
    sum += rest * rest
  }
  return Math.sqrt(sum / (to - from))
}

/** A tone's frequency from how often it crosses zero going up. */
function frequencyByZeroCrossings(samples: Float32Array, sampleRate: number): number {
  let first = -1
  let last = -1
  let count = 0
  for (let i = 1; i < samples.length; i += 1) {
    if (samples[i - 1]! < 0 && samples[i]! >= 0) {
      // Where between the two samples the line crosses zero.
      const at = i - 1 + -samples[i - 1]! / (samples[i]! - samples[i - 1]!)
      if (first < 0) first = at
      last = at
      count += 1
    }
  }
  return ((count - 1) * sampleRate) / (last - first)
}

describe("resampler length", () => {
  it("one second is one second: 48,000 samples in, 44,100 out, and back", () => {
    expect(resample(noise(48_000), 48000, 44100).length).toBe(44_100)
    expect(resample(noise(44_100), 44100, 48000).length).toBe(48_000)
  })

  it("any length comes out as every output instant that falls inside the input", () => {
    for (const frames of [0, 1, 2, 159, 160, 161, 4_801, 100_003]) {
      const expected = Math.ceil((frames * 147) / 160)
      expect(resampledLength(frames, 48000, 44100)).toBe(expected)
      expect(resample(noise(frames), 48000, 44100, [977]).length).toBe(expected)
    }
  })

  it("a 3.5-hour mix is the right number of samples (the arithmetic stays exact that far out)", () => {
    const frames = 3.5 * 3600 * 48000
    expect(resampledLength(frames, 48000, 44100)).toBe(3.5 * 3600 * 44100)
    expect(resampledLength(frames + 1, 48000, 44100)).toBe(3.5 * 3600 * 44100 + 1)
  })

  it("the same rate in and out hands the samples back untouched, as a copy", () => {
    const input = noise(1000)
    const resampler = createResampler(48000, 48000)
    const out = resampler.process(input)
    expect(out).toEqual(input)
    expect(out).not.toBe(input)
    expect(resampler.flush().length).toBe(0)
  })
})

describe("resampler pitch and level", () => {
  it("a 1 kHz tone is still 1 kHz, at the same level, and has not moved in time", () => {
    const out = resample(sine(1000, 48000, 48_000, 0.5), 48000, 44100)
    expect(frequencyByZeroCrossings(out.subarray(200, out.length - 200), 44100)).toBeCloseTo(1000, 2)
    expect(Math.abs(db(rms(out, 200, out.length - 200) / (0.5 / Math.SQRT2)))).toBeLessThan(0.001)
    // Sample for sample it is the tone a 44.1 kHz recorder would have captured:
    // the difference is over 100 dB down, which also means no delay was added.
    expect(errorAgainstTone(out, 1000, 44100, 0.5)).toBeLessThan(-100)
  })

  it("the same going up: 44.1 kHz to 48 kHz", () => {
    const out = resample(sine(1000, 44100, 44_100, 0.5), 44100, 48000)
    expect(frequencyByZeroCrossings(out.subarray(200, out.length - 200), 48000)).toBeCloseTo(1000, 2)
    expect(errorAgainstTone(out, 1000, 48000, 0.5)).toBeLessThan(-100)
  })

  it("the top of the range survives: tones up to 20 kHz come through whole", () => {
    for (const frequency of [100, 5_000, 15_000, 20_000]) {
      const out = resample(sine(frequency, 48000, 48_000, 0.5), 48000, 44100)
      expect(errorAgainstTone(out, frequency, 44100, 0.5, 2000)).toBeLessThan(-95)
    }
  })

  // AQU-2489 (review, Nov 9): the one tone this used to test, 23.7 kHz, sat
  // just past where the old filter's slope ended. Between the limit and
  // there, tones came back as false tones only 10 to 37 dB down.
  it("what 44.1 kHz cannot carry is removed, not folded back as a false tone: everything from the limit up is 100 dB down", () => {
    // A tone at f above 22.05 kHz comes back from a lazy converter as a
    // whistle at 44.1 kHz minus f: 22.3 kHz as 21.8 kHz, 23.7 as 20.4.
    const tones = [22_051, 22_060, 22_100, 22_200, 22_300, 22_450, 22_600, 22_800, 23_000, 23_250, 23_500, 23_700, 23_900, 23_990]
    for (const frequency of tones) {
      const out = resample(sine(frequency, 48000, 48_000, 0.5), 48000, 44100)
      const left = db(rms(out, 2000, out.length - 2000) / (0.5 / Math.SQRT2))
      expect(left, `${frequency} Hz`).toBeLessThan(-100)
    }
  })

  it("and the pass band is flat to 20 kHz: level within a thousandth of a dB", () => {
    for (const frequency of [10_000, 18_000, 19_000, 19_500, 20_000]) {
      for (const [fromRate, toRate] of [[48000, 44100], [44100, 48000]] as const) {
        const out = resample(sine(frequency, fromRate, fromRate, 0.5), fromRate, toRate)
        expect(Math.abs(db(rms(out, 2000, out.length - 2000) / (0.5 / Math.SQRT2))), `${frequency} Hz, ${fromRate} to ${toRate}`).toBeLessThan(0.001)
        expect(errorAgainstTone(out, frequency, toRate, 0.5, 2000), `${frequency} Hz, ${fromRate} to ${toRate}`).toBeLessThan(-100)
      }
    }
  })

  it("the same claim going up to 48 kHz: a tone near the top of a 44.1 kHz stream leaves no mirror image above 22.05 kHz", () => {
    // Going up, a tone at f has a mirror image at 44.1 kHz minus f, which a
    // 48 kHz stream CAN carry: 21 kHz would leave a false tone at 23.1 kHz.
    for (const frequency of [20_200, 20_600, 21_000, 21_500, 21_900, 22_040]) {
      const out = resample(sine(frequency, 44100, 44_100, 0.5), 44100, 48000)
      expect(db(rmsWithoutTone(out, frequency, 48000, 2000) / (0.5 / Math.SQRT2)), `${frequency} Hz`).toBeLessThan(-100)
    }
  })

  it("a steady level stays exactly that level, and silence stays silence", () => {
    const steady = resample(new Float32Array(10_000).fill(0.5), 48000, 44100)
    for (let i = 200; i < steady.length - 200; i += 1) expect(Math.abs(steady[i]! - 0.5)).toBeLessThan(1e-6)
    expect(resample(new Float32Array(10_000), 48000, 44100).every((v) => v === 0)).toBe(true)
  })

  it("a click stays where it was in time", () => {
    const input = new Float32Array(48_000)
    input[24_000] = 1
    const out = resample(input, 48000, 44100)
    let peak = 0
    for (let i = 0; i < out.length; i += 1) if (Math.abs(out[i]!) > Math.abs(out[peak]!)) peak = i
    expect(peak).toBe(22_050)
  })
})

describe("resampler chunk joins", () => {
  const SIZES: readonly (readonly number[])[] = [[1], [7], [160], [147, 13], [480], [4096], [1, 9973, 3, 311]]

  it.each([
    [48000, 44100],
    [44100, 48000],
  ])("%i to %i: fed in pieces of any size, the output is bit for bit the output of one piece", (fromRate, toRate) => {
    const input = noise(30_011, 11)
    const whole = resample(input, fromRate, toRate)
    for (const sizes of SIZES) {
      const pieces = resample(input, fromRate, toRate, sizes)
      expect(pieces.length).toBe(whole.length)
      expect(pieces).toEqual(whole)
    }
  })

  it("a tone fed in ragged pieces has no tick at any join: it never strays from the pure tone", () => {
    const out = resample(sine(440, 48000, 96_000, 0.5), 48000, 44100, [1, 4800, 333, 7, 4096])
    let worst = 0
    for (let i = 200; i < out.length - 200; i += 1) {
      worst = Math.max(worst, Math.abs(out[i]! - 0.5 * Math.sin((2 * Math.PI * 440 * i) / 44100)))
    }
    // The loudest departure anywhere, joins included, is 100 dB under the tone.
    expect(db(worst / 0.5)).toBeLessThan(-100)
  })

  it("two channels fed the same chunk lengths stay in step at every call", () => {
    const left = createResampler(48000, 44100)
    const right = createResampler(48000, 44100)
    for (const size of [1, 480, 4097, 33, 4800]) {
      expect(right.process(noise(size, 2)).length).toBe(left.process(noise(size, 1)).length)
    }
    expect(right.flush().length).toBe(left.flush().length)
  })

  it("a long run in fixed chunks comes out at exactly the right total", () => {
    const resampler = createResampler(48000, 44100)
    let out = 0
    for (let i = 0; i < 500; i += 1) out += resampler.process(new Float32Array(4800)).length
    out += resampler.flush().length
    expect(out).toBe(resampledLength(500 * 4800, 48000, 44100))
  })
})
