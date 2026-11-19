// AQU-2664: the ONE rule for how loud a take plays, read by the playback
// mixer and by every export, in Sam's stage order (Nov 19): the recording,
// then the evening-out correction (its own stage, like Logic's region gain),
// then the take's own volume and fades, then the track, main and peak guard.
// The correction depends on the recording and the target ALONE, so a user's
// volume reads relative to the evened level: 0 dB means "as evened".
import { describe, expect, it } from "vitest"
import { DEFAULT_EVEN_TARGET_LUFS, MAX_EVEN_CUT_DB, MAX_EVEN_RAISE_DB, PEAK_CEILING_DBTP, takeGain, takeGainDb, takeFlatDb, takeGainAt, takeLineDbAt } from "./take-gain"
import { SILENT_LUFS } from "./loudness"
import { lineAverageDb } from "./volume-line"

describe("a take's gain", () => {
  it("is its own volume when it isn't evened out", () => {
    expect(takeGainDb({})).toBe(0)
    expect(takeGainDb({ gainDb: -4 })).toBe(-4)
    expect(takeGainDb({ gainDb: -4, loudnessLufs: -30, truePeakDb: -20 })).toBe(-4)
  })

  it("defaults the target to -16 LUFS", () => {
    expect(DEFAULT_EVEN_TARGET_LUFS).toBe(-16)
  })

  it("adds target minus measured loudness when evened out", () => {
    const g = takeGain({ loudnessLufs: -24, truePeakDb: -12, evenTargetLufs: -16 })
    expect(g.correctionDb).toBeCloseTo(8, 6)
    expect(g.gainDb).toBeCloseTo(8, 6)
    expect(g.held).toBeNull()
  })

  it("turns a loud take down to the target", () => {
    const g = takeGain({ loudnessLufs: -9, truePeakDb: -0.2, evenTargetLufs: -16 })
    expect(g.gainDb).toBeCloseTo(-7, 6)
    expect(g.held).toBeNull()
  })

  it("keeps the take's own volume on top of the correction", () => {
    expect(takeGainDb({ gainDb: -3, loudnessLufs: -24, truePeakDb: -12, evenTargetLufs: -16 })).toBeCloseTo(5, 6)
    expect(takeGainDb({ gainDb: 2, loudnessLufs: -10, truePeakDb: -3, evenTargetLufs: -16 })).toBeCloseTo(-4, 6)
  })

  it("does nothing until the take is measured", () => {
    const g = takeGain({ gainDb: -2, evenTargetLufs: -16 })
    expect(g.gainDb).toBe(-2)
    expect(g.correctionDb).toBe(0)
    expect(g.measured).toBe(false)
  })

  it("does nothing for a silent take (nothing above the -70 LUFS gate)", () => {
    const g = takeGain({ loudnessLufs: SILENT_LUFS, truePeakDb: -90, evenTargetLufs: -16 })
    expect(g.gainDb).toBe(0)
    expect(g.correctionDb).toBe(0)
  })

  it("never raises a take by more than +12 dB, nor cuts it by more than 20", () => {
    expect(MAX_EVEN_RAISE_DB).toBe(12)
    expect(MAX_EVEN_CUT_DB).toBe(20)
    const up = takeGain({ loudnessLufs: -50, truePeakDb: -45, evenTargetLufs: -16 })
    expect(up.correctionDb).toBe(12)
    expect(up.wantedDb).toBeCloseTo(34, 6)
    expect(up.held).toBe("range")
    const down = takeGain({ loudnessLufs: 8, truePeakDb: 0, evenTargetLufs: -16 })
    expect(down.correctionDb).toBe(-20)
    expect(down.held).toBe("range")
  })

  it("the +12 cap is the correction's alone: the take's own volume goes on top of it", () => {
    const g = takeGain({ gainDb: 6, loudnessLufs: -50, truePeakDb: -45, evenTargetLufs: -16 })
    expect(g.correctionDb).toBe(12)
    expect(g.gainDb).toBe(18)
  })

  it("raises a take only as far as the recording's true peak stays under -1 dBTP", () => {
    expect(PEAK_CEILING_DBTP).toBe(-1)
    // Wants +8, but its peak is at -4: only 3 dB of room.
    const g = takeGain({ loudnessLufs: -24, truePeakDb: -4, evenTargetLufs: -16 })
    expect(g.wantedDb).toBeCloseTo(8, 6)
    expect(g.correctionDb).toBeCloseTo(3, 6)
    expect(g.held).toBe("peak")
  })

  it("the correction never depends on the take's own volume: 0 dB means as evened", () => {
    const base = { loudnessLufs: -24, truePeakDb: -6, evenTargetLufs: -16 }
    for (const gainDb of [-12, -3, 0, 2, 6]) {
      const g = takeGain({ ...base, gainDb })
      expect(g.correctionDb).toBeCloseTo(5, 6) // room: -1 - (-6)
      expect(g.gainDb).toBeCloseTo(5 + gainDb, 6)
      expect(g.ownDb).toBe(gainDb)
    }
  })

  it("lists the stages in the order they apply", () => {
    const g = takeGain({ gainDb: -3, loudnessLufs: -24, truePeakDb: -12, evenTargetLufs: -16 })
    expect(g.stages).toEqual([{ stage: "evenOut", db: 8 }, { stage: "ownVolume", db: -3 }])
  })

  it("doesn't raise a take whose peak is unknown", () => {
    const g = takeGain({ loudnessLufs: -24, evenTargetLufs: -16 })
    expect(g.correctionDb).toBe(0)
    expect(takeGain({ loudnessLufs: -10, evenTargetLufs: -16 }).correctionDb).toBeCloseTo(-6, 6)
  })

  it("reads stored nulls as absent", () => {
    expect(takeGainDb({ gainDb: null, loudnessLufs: null, truePeakDb: null, evenTargetLufs: null })).toBe(0)
  })
})

// AQU-2668: the take's volume is a line. The helper gives the gain at any
// moment of the take: the evening-out correction, plus the line, with the
// fades on top — the one rule the mixer, every export and the Station read.
describe("a take's volume line", () => {
  const line = [{ atMs: 1000, db: 0 }, { atMs: 2000, db: -10 }]

  it("without points is the flat volume, exactly as before", () => {
    expect(takeLineDbAt({ gainDb: -3 }, 1500)).toBe(-3)
    expect(takeGainAt({ gainDb: -6 }, 500)).toBeCloseTo(Math.pow(10, -6 / 20), 9)
    expect(takeFlatDb({ gainDb: -6 })).toBe(-6)
  })

  it("with points plays the line, and the stored flat volume is only for copies that can't", () => {
    expect(takeLineDbAt({ gainDb: -3, gainPoints: line }, 1500)).toBeCloseTo(-5, 9)
    expect(takeLineDbAt({ gainDb: -3, gainPoints: line }, 0)).toBe(0)
  })

  it("adds the evening-out correction before the line, which it never changes", () => {
    const evened = { loudnessLufs: -24, truePeakDb: -12, evenTargetLufs: -16, gainPoints: line }
    expect(takeLineDbAt(evened, 1500)).toBeCloseTo(8 - 5, 9)
    expect(takeLineDbAt(evened, 2500)).toBeCloseTo(8 - 10, 9)
    expect(takeGain(evened).correctionDb).toBeCloseTo(8, 9)
  })

  it("puts the fades on top, inside the kept part", () => {
    const att = { gainPoints: line, trimStartMs: 1000, trimEndMs: 3000, fadeInMs: 500, fadeOutMs: 1000 }
    expect(takeGainAt(att, 1000)).toBe(0)
    expect(takeGainAt(att, 1250)).toBeCloseTo(0.5 * Math.pow(10, -2.5 / 20), 9)
    expect(takeGainAt(att, 2500)).toBeCloseTo(0.5 * Math.pow(10, -10 / 20), 9)
    expect(takeGainAt(att, 3000)).toBe(0)
  })

  it("falls back to the line's average over the kept part, correction included", () => {
    // Sam, Nov 19: the average of the GAIN, so silence counts without sinking it.
    expect(takeFlatDb({ gainPoints: line, trimStartMs: 1000, trimEndMs: 2000 })).toBeCloseTo(lineAverageDb(line, 1000, 2000), 9)
    expect(takeFlatDb({ gainPoints: line, trimStartMs: 0, trimEndMs: 2000, loudnessLufs: -24, truePeakDb: -12, evenTargetLufs: -16 })).toBeCloseTo(8 + lineAverageDb(line, 0, 2000), 9)
    // A silent line falls back to silence, not to a flat volume.
    expect(takeFlatDb({ gainPoints: [{ atMs: 0, db: null }], trimEndMs: 1000 })).toBe(-Infinity)
    // Its end unknown: from its start to the line's last point.
    expect(takeFlatDb({ gainPoints: line })).toBeCloseTo(lineAverageDb(line, 0, 2000), 9)
  })

  it("reports the line and its average as the take's own volume stage", () => {
    const g = takeGain({ gainPoints: line, trimStartMs: 1000, trimEndMs: 2000 })
    expect(g.line).toEqual(line)
    expect(g.ownDb).toBeCloseTo(lineAverageDb(line, 1000, 2000), 9)
    expect(g.stages[1]).toEqual({ stage: "ownVolume", db: g.ownDb })
    expect(takeGain({ gainDb: -2 }).line).toBeNull()
  })
})
