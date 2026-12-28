// AQU-2668: the Station plays, draws and saves a take's volume LINE. The line
// is on the take's recording clock; the Station's edits (a part deleted, audio
// inserted) move the sound, so the line goes through the same segments
// (`lineThroughEdits`): a deleted part's join is a seam (a 10 ms ramp where
// the levels differ), and inserted audio holds the level where it went in.
import { describe, expect, it } from "vitest"
import { clipFlat, dbToGain, gainAt, lineThroughEdits, placeSegments, segmentsOf, type ClipMix } from "./edit-list"
import { mixWhole, viewPeaks } from "./render"
import { stationClipLevel } from "./station-level"
import { lineAverageDb, lineDbAt, SEAM_RAMP_MS, storedFlatDb } from "@/lib/audio/volume-line"

const clip = (over: Partial<ClipMix> = {}): ClipMix => ({ trimA: 0, trimB: 4, fadeIn: 0, fadeOut: 0, gainDb: 0, ...over })
const ramp = [{ atMs: 0, db: 0 }, { atMs: 4000, db: -12 }]

describe("the line through the Station's edits", () => {
  it("is the take's line when nothing is edited", () => {
    const placed = placeSegments(segmentsOf("base", 4, []))
    expect(lineThroughEdits(ramp, 0, placed, "base")).toEqual({ points: ramp, flatDb: storedFlatDb(ramp, 0, 4000) })
  })

  it("a deleted part closes up with a ramp across the join", () => {
    // Delete 1 s – 3 s: the level steps from -3 to -9 at 1 s of the edited recording.
    const placed = placeSegments(segmentsOf("base", 4, [{ kind: "del", a: 1, b: 3 }]))
    const { points } = lineThroughEdits(ramp, 0, placed, "base")
    // Each side keeps its own part of the line; points are stored to 0.01 dB.
    expect(lineDbAt(points, 500)).toBeCloseTo(lineDbAt(ramp, 500), 2)
    expect(lineDbAt(points, 1000 - SEAM_RAMP_MS / 2)).toBeCloseTo(lineDbAt(ramp, 1000 - SEAM_RAMP_MS / 2), 1)
    expect(lineDbAt(points, 1000 + SEAM_RAMP_MS / 2)).toBeCloseTo(lineDbAt(ramp, 3000 + SEAM_RAMP_MS / 2), 1)
    expect(lineDbAt(points, 1500)).toBeCloseTo(lineDbAt(ramp, 3500), 2)
  })

  it("inserted audio holds the level where it went in, and the rest moves later with its sound", () => {
    const placed = placeSegments(segmentsOf("base", 4, [{ kind: "ins", at: 2, src: "other", len: 1, label: "x" }]))
    const { points } = lineThroughEdits(ramp, 0, placed, "base")
    // Points are stored to 0.01 dB.
    expect(lineDbAt(points, 1000)).toBeCloseTo(lineDbAt(ramp, 1000), 1)
    expect(lineDbAt(points, 2500)).toBeCloseTo(lineDbAt(ramp, 2000), 1)
    expect(lineDbAt(points, 4000)).toBeCloseTo(lineDbAt(ramp, 3000), 1)
    expect(lineDbAt(points, 5000)).toBeCloseTo(-12, 6)
  })

  // Sam, Nov 30: "it should bump the volume automation out of the way."
  it("an insert moves every point after it later by its length; the points before stay put", () => {
    const dip = [{ atMs: 600, db: -3 }, { atMs: 1300, db: -9 }, { atMs: 2100, db: -9 }, { atMs: 2900, db: 3 }]
    const placed = placeSegments(segmentsOf("base", 4, [{ kind: "ins", at: 1, src: "rec", len: 1.5, label: "New recording" }]))
    const { points } = lineThroughEdits(dip, 0, placed, "base")
    // Before the insert: as it was.
    expect(lineDbAt(points, 600)).toBeCloseTo(-3, 6)
    expect(lineDbAt(points, 800)).toBeCloseTo(lineDbAt(dip, 800), 2)
    // Across the new 1.5 s: the level the line had at 1 s, flat.
    const at1 = lineDbAt(dip, 1000)
    for (const ms of [1000, 1500, 2000, 2490]) expect(lineDbAt(points, ms)).toBeCloseTo(at1, 2)
    // After it: every point 1.5 s later.
    for (const p of dip.slice(1)) expect(lineDbAt(points, p.atMs + 1500)).toBeCloseTo(p.db, 2)
    expect(lineDbAt(points, 1150 + 1500)).toBeCloseTo(lineDbAt(dip, 1150), 2)
  })

  it("an insert inside a bent segment splits it; each piece keeps its part of the curve", () => {
    const bent = [{ atMs: 0, db: -12, curve: 0.7 }, { atMs: 2000, db: 0 }]
    const placed = placeSegments(segmentsOf("base", 3, [{ kind: "ins", at: 0.8, src: "rec", len: 1, label: "x" }]))
    const { points } = lineThroughEdits(bent, 0, placed, "base")
    for (const ms of [200, 500, 790]) expect(lineDbAt(points, ms)).toBeCloseTo(lineDbAt(bent, ms), 2)
    for (const ms of [810, 1200, 1500, 1990]) expect(lineDbAt(points, ms + 1000)).toBeCloseTo(lineDbAt(bent, ms), 2)
    expect(points!.filter((p) => p.curve).length).toBe(2)
  })

  it("a delete closes the line up the opposite way: the points after it move earlier by its length", () => {
    const dip = [{ atMs: 600, db: -3 }, { atMs: 1300, db: -9 }, { atMs: 2100, db: -9 }, { atMs: 2900, db: 3 }]
    const placed = placeSegments(segmentsOf("base", 4, [{ kind: "del", a: 1.5, b: 2 }]))
    const { points } = lineThroughEdits(dip, 0, placed, "base")
    for (const p of dip.slice(2)) expect(lineDbAt(points, p.atMs - 500)).toBeCloseTo(p.db, 2)
    // An insert, then deleting exactly what went in, gives the line back.
    const back = placeSegments(segmentsOf("base", 4, [{ kind: "ins", at: 1, src: "rec", len: 1, label: "x" }, { kind: "del", a: 1, b: 2 }]))
    const same = lineThroughEdits(dip, 0, back, "base").points
    for (const ms of [0, 700, 1000, 1700, 2500, 3500]) expect(lineDbAt(same, ms)).toBeCloseTo(lineDbAt(dip, ms), 2)
  })

  it("a take with no line has none through any edit", () => {
    const placed = placeSegments(segmentsOf("base", 4, [{ kind: "del", a: 1, b: 3 }]))
    expect(lineThroughEdits(null, -3, placed, "base")).toEqual({ points: null, flatDb: -3 })
  })
})

describe("the Station plays and draws the shaped level", () => {
  it("the clip's gain follows the line, correction first, fades on top", () => {
    const c = clip({ line: ramp, correctionDb: 2, fadeOut: 1 })
    expect(gainAt(1, c)).toBeCloseTo(dbToGain(2 + lineDbAt(ramp, 1000)), 6)
    expect(gainAt(3.5, c)).toBeCloseTo(dbToGain(2 + lineDbAt(ramp, 3500)) * 0.5, 6)
    expect(clipFlat(c)).toBe(false)
    expect(clipFlat(clip())).toBe(true)
  })

  it("the preview is handed the line (correction included) for the mixer to schedule", () => {
    const l = stationClipLevel(clip({ line: ramp, correctionDb: 2 }))!
    // Raised by the correction, in the shape drawn from the take's own points.
    for (const ms of [0, 1000, 2500, 4000]) expect(lineDbAt(l.line, ms)).toBeCloseTo(2 + lineDbAt(ramp, ms), 2)
    expect(l.gainDb).toBeCloseTo(2 + lineAverageDb(ramp, 0, 4000), 6)
    expect(stationClipLevel(clip())).toBeNull()
  })

  it("the waveform is drawn at the shaped level, outside the kept part too", () => {
    const data = new Float32Array(400).fill(0.5)
    const placed = [{ src: "base", a: 0, b: 4, t0: 0, t1: 4 }]
    const lookup = () => ({ data, rate: 100 })
    const peaks = viewPeaks(placed as never, lookup as never, 0, 4, 4, 1, clip({ line: ramp, trimA: 1, trimB: 3 }))
    // AQU-2664 (board 72): drawn against full scale with its headroom (1.05).
    const H = 1.05
    expect(peaks[0]).toBeCloseTo((0.5 * dbToGain(lineDbAt(ramp, 500))) / H, 4)
    expect(peaks[2]).toBeCloseTo((0.5 * dbToGain(lineDbAt(ramp, 2500))) / H, 4)
    expect(peaks[3]).toBeCloseTo((0.5 * dbToGain(lineDbAt(ramp, 3500))) / H, 4)
    // Sam, Nov 19: a silent stretch is drawn (and played) as nothing at all.
    const hushed = viewPeaks(placed as never, lookup as never, 0, 4, 4, 1, clip({ line: [{ atMs: 0, db: 0 }, { atMs: 1000, db: null }, { atMs: 4000, db: null }] }))
    expect(peaks[0]).toBeGreaterThan(0)
    expect([hushed[2], hushed[3]]).toEqual([0, 0])
    const whole = mixWhole(data, 100, clip({ line: ramp, trimA: 1, trimB: 3 }))
    expect(whole[50]).toBeCloseTo(0.5 * dbToGain(lineDbAt(ramp, 500)), 5)
  })
})
