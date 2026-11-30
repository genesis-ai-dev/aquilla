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
    // Points are stored to 0.01 dB, so the ramp's edge rounds a hair.
    expect(lineDbAt(points, 500)).toBeCloseTo(-1.5, 2)
    expect(lineDbAt(points, 1000 - SEAM_RAMP_MS / 2)).toBeCloseTo(-2.98, 6)
    expect(lineDbAt(points, 1000 + SEAM_RAMP_MS / 2)).toBeCloseTo(-9.01, 6)
    expect(lineDbAt(points, 1500)).toBeCloseTo(-10.5, 2)
  })

  it("inserted audio holds the level where it went in, and the rest moves later with its sound", () => {
    const placed = placeSegments(segmentsOf("base", 4, [{ kind: "ins", at: 2, src: "other", len: 1, label: "x" }]))
    const { points } = lineThroughEdits(ramp, 0, placed, "base")
    expect(lineDbAt(points, 1000)).toBeCloseTo(-3, 6)
    expect(lineDbAt(points, 2500)).toBeCloseTo(-6, 6)
    expect(lineDbAt(points, 4000)).toBeCloseTo(-9, 6)
    expect(lineDbAt(points, 5000)).toBeCloseTo(-12, 6)
  })

  it("a take with no line has none through any edit", () => {
    const placed = placeSegments(segmentsOf("base", 4, [{ kind: "del", a: 1, b: 3 }]))
    expect(lineThroughEdits(null, -3, placed, "base")).toEqual({ points: null, flatDb: -3 })
  })
})

describe("the Station plays and draws the shaped level", () => {
  it("the clip's gain follows the line, correction first, fades on top", () => {
    const c = clip({ line: ramp, correctionDb: 2, fadeOut: 1 })
    expect(gainAt(1, c)).toBeCloseTo(dbToGain(2 - 3), 6)
    expect(gainAt(3.5, c)).toBeCloseTo(dbToGain(2 - 10.5) * 0.5, 6)
    expect(clipFlat(c)).toBe(false)
    expect(clipFlat(clip())).toBe(true)
  })

  it("the preview is handed the line (correction included) for the mixer to schedule", () => {
    const l = stationClipLevel(clip({ line: ramp, correctionDb: 2 }))!
    expect(l.line).toEqual([{ atMs: 0, db: 2 }, { atMs: 4000, db: -10 }])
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
