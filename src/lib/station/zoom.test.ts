// AQU-2670 (board 84): the Station's zoom arithmetic.
import { describe, expect, it } from "vitest"
import {
  formatSampleNumber,
  formatStationTimeMs,
  rulerStepFor,
  rulerTicksFor,
  sliderOf,
  readsMs,
  snapStep,
  spanAtSlider,
  spanLimits,
  spanReading,
  waveModeFor,
  zoomedView,
} from "./zoom"
import { formatStationTime } from "./time"

const R = 48_000
const LANE = 534 // board 84's lane at 560 px

describe("the Station's zoom (AQU-2670)", () => {
  it("goes from the whole take down to 20 px a sample", () => {
    const { minW, maxW } = spanLimits(6.58, LANE, R)
    expect(maxW).toBe(6.58)
    expect(minW * R).toBeCloseTo(LANE / 20, 6)
    // About 2 500× on board 84's take (spec b2): far past today's 16×.
    expect(maxW / minW).toBeGreaterThan(10_000)
  })

  it("keeps the time under the pointer where it was (board 84 H, I)", () => {
    const before = { va: 4.94, w: 0.4 }
    const frac = (5.125 - before.va) / before.w
    const after = zoomedView(5.125, frac, before.w / 8, 6.58)
    expect(after.va + frac * after.w).toBeCloseTo(5.125, 9)
    expect(after.w).toBeCloseTo(0.05, 9)
  })

  it("never shows past the take's ends", () => {
    expect(zoomedView(0.01, 0.9, 1, 6.58).va).toBe(0)
    expect(zoomedView(6.57, 0.1, 1, 6.58).va).toBeCloseTo(5.58, 9)
  })

  it("moves its slider on the gestures' exponential scale, both ways", () => {
    const { minW, maxW } = spanLimits(6.58, LANE, R)
    expect(sliderOf(maxW, minW, maxW)).toBe(0)
    expect(sliderOf(minW, minW, maxW)).toBe(1)
    for (const p of [0.1, 0.5, 0.9]) expect(sliderOf(spanAtSlider(p, minW, maxW), minW, maxW)).toBeCloseTo(p, 9)
  })

  it("names the span as board 84 does", () => {
    expect(spanReading(6.58, R)).toEqual({ unit: "s", value: "6.58" })
    expect(spanReading(0.4, R)).toEqual({ unit: "ms", value: "400" })
    expect(spanReading(0.02, R)).toEqual({ unit: "ms", value: "20" })
    expect(spanReading(48 / R, R)).toEqual({ unit: "samples", value: "48" })
  })

  it("steps its ruler from seconds to ms to sample numbers, labels at least 64 px apart", () => {
    expect(rulerStepFor(6.58, LANE, R)).toEqual({ step: 1, unit: "s" })
    expect(rulerStepFor(0.4, LANE, R)).toEqual({ step: 0.05, unit: "ms" })
    expect(rulerStepFor(0.02, LANE, R)).toEqual({ step: 0.005, unit: "ms" })
    const deep = rulerStepFor(48 / R, LANE, R)
    expect(deep.unit).toBe("sample")
    expect(Math.round(deep.step * R)).toBe(10)
    const ticks = rulerTicksFor(245_979 / R, 246_027 / R, LANE, R, formatStationTime)
    expect(ticks.map((t) => t.label)).toEqual(["245 980", "245 990", "246 000", "246 010", "246 020"])
    expect(rulerTicksFor(4.94, 5.34, LANE, R, formatStationTime)[0].label).toBe("0:04.950")
    expect(rulerTicksFor(0, 6.58, LANE, R, formatStationTime)[1].label).toBe("0:01.00")
  })

  it("writes times to the ms, and between samples one digit more", () => {
    expect(formatStationTimeMs(5.125)).toBe("0:05.125")
    expect(formatStationTimeMs(246_003.4 / R, true)).toBe("0:05.125 1")
    expect(formatStationTimeMs(62.5)).toBe("1:02.500")
    expect(formatSampleNumber(246_003)).toBe("246 003")
  })

  it("snaps a dragged time to 10 ms, then 1 ms, then not at all (board 84 G: Snap off)", () => {
    expect(snapStep(6.58, LANE)).toBe(0.01)
    expect(snapStep(0.4, LANE)).toBe(0.001)
    expect(snapStep(0.02, LANE)).toBeNull()
    expect(snapStep(48 / R, LANE)).toBeNull()
  })

  it("reads the transport to the ms once 10 ms is wider than 3 px (q193), not at normal zoom", () => {
    expect(readsMs(6.58, LANE)).toBe(false)
    expect(readsMs(0.4, LANE)).toBe(true)
    expect(readsMs(48 / R, LANE)).toBe(true)
    expect(readsMs(0.4, 0)).toBe(false)
  })

  it("draws peaks, then the signed shape, then the samples themselves", () => {
    expect(waveModeFor(6.58, LANE, R)).toBe("peaks")
    expect(waveModeFor(0.02, LANE, R)).toBe("signed")
    expect(waveModeFor(48 / R, LANE, R)).toBe("samples")
  })
})
