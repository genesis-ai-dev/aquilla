// Review S1 (AQU-2668): the chip's play button follows the take's volume line
// between the window's edges, through the one level rule (`levelAt`), as the
// mixer and every export do: a dip in the middle of a take is heard.
import { describe, expect, it } from "vitest"
import { windowRamps } from "./clip-preview"
import { clipLevelOf, levelAt } from "./mixer"

const amp = (db: number) => Math.pow(10, db / 20)

describe("the chip preview's ramps", () => {
  const level = clipLevelOf({ gainPoints: [{ atMs: 0, db: 0 }, { atMs: 1000, db: -12 }, { atMs: 2000, db: 0 }], trimEndMs: 2000 })!

  it("ramps to each point of the line, straight in dB between them", () => {
    const ramps = windowRamps(level, 0, 5, 7, 0.01, 1)
    const dip = ramps.find((r) => Math.abs(r.t - 6) < 1e-9)!
    expect(dip).toEqual({ t: 6, v: expect.closeTo(amp(-12), 9), kind: "exp" })
    // Every key lands on the level rule's value there.
    for (const r of ramps.slice(1, -1)) expect(r.v).toBeCloseTo(levelAt(r.t - 5, level), 9)
  })

  it("starts from a real zero and ends at one, linearly", () => {
    const ramps = windowRamps(level, 0, 5, 7, 0.01, 1)
    expect(ramps[0]).toEqual({ t: 5, v: 0, kind: "set" })
    expect(ramps.at(-1)).toEqual({ t: 7, v: 0, kind: "lin" })
    expect(ramps[1].kind).toBe("lin")
  })

  it("ramps linearly into and out of silence (an exponential ramp can't reach 0)", () => {
    const hush = clipLevelOf({ gainPoints: [{ atMs: 0, db: 0 }, { atMs: 1000, db: null }, { atMs: 2000, db: 0 }], trimEndMs: 2000 })!
    const ramps = windowRamps(hush, 0, 5, 7, 0.01, 1)
    const silent = ramps.find((r) => Math.abs(r.t - 6) < 1e-9)!
    expect(silent.v).toBe(0)
    expect(silent.kind).toBe("lin")
  })

  it("is the old fade-edge plan for a take with no line", () => {
    const flat = clipLevelOf({ gainDb: -6, fadeInMs: 500, trimEndMs: 2000 })!
    const ramps = windowRamps(flat, 0, 5, 7, 0.01, 1)
    expect(ramps.map((r) => r.kind)).toEqual(["set", "lin", "lin", "lin", "lin"])
  })
})
