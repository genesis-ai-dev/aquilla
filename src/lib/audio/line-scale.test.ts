// AQU-2668 (Sam, Nov 30): the volume line's scale — 0 dB in the middle, +24 at
// the top, −∞ at the bottom, most of the lower half 0 to −20 dB.
import { describe, expect, it } from "vitest"
import { LINE_SCALE_MAX_DB, LINE_SCALE_TICKS, lineDb, linePos } from "./line-scale"

describe("the volume line's scale", () => {
  it("puts 0 dB in the middle, +24 at the top and −∞ at the bottom", () => {
    expect(linePos(0)).toBe(0.5)
    expect(linePos(24)).toBe(1)
    expect(linePos(40)).toBe(1)
    expect(linePos(-Infinity)).toBe(0)
    expect(lineDb(0.5)).toBe(0)
    expect(lineDb(1)).toBe(LINE_SCALE_MAX_DB)
    expect(lineDb(0)).toBe(-Infinity)
  })

  it("is straight in dB above 0, a quarter of the half per 6 dB", () => {
    expect(linePos(6)).toBeCloseTo(0.625, 9)
    expect(linePos(12)).toBeCloseTo(0.75, 9)
    expect(linePos(18)).toBeCloseTo(0.875, 9)
  })

  it("gives most of the lower half to 0 … −20 dB, and still reaches −∞", () => {
    expect(0.5 - linePos(-20)).toBeGreaterThanOrEqual(0.25)
    expect(linePos(-60)).toBeLessThan(0.03)
    expect(linePos(-120)).toBeGreaterThan(0)
    expect(linePos(-120)).toBeLessThan(linePos(-60))
  })

  it("rises with the level, and dB ↔ position round-trips", () => {
    const dbs = [24, 20, 12, 6, 0.5, 0, -0.5, -3, -6, -12, -20, -30, -40, -50, -60, -80, -120]
    for (let i = 1; i < dbs.length; i++) expect(linePos(dbs[i])).toBeLessThan(linePos(dbs[i - 1]))
    for (const db of dbs) expect(lineDb(linePos(db))).toBeCloseTo(db, 6)
  })

  it("has its ticks top to bottom, +24 to −∞", () => {
    expect(LINE_SCALE_TICKS[0]).toBe(24)
    expect(LINE_SCALE_TICKS.at(-1)).toBe(-Infinity)
    expect(LINE_SCALE_TICKS).toContain(0)
    for (let i = 1; i < LINE_SCALE_TICKS.length; i++) expect(linePos(LINE_SCALE_TICKS[i])).toBeLessThan(linePos(LINE_SCALE_TICKS[i - 1]))
  })
})
