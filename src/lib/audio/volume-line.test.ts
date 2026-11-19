// AQU-2668: a take's volume line — the pure model every reader shares.
import { describe, expect, it } from "vitest"
import {
  LINE_MAX_DB,
  LINE_MAX_POINTS,
  LINE_MIN_DB,
  SEAM_RAMP_MS,
  lineAverageDb,
  lineDbAt,
  lineProblem,
  normalizeLine,
  shiftLine,
  splitLineAt,
  stitchLines,
  sameLine,
  settledLevel,
  type GainPoint,
} from "./volume-line"

const L = (...p: [number, number][]): GainPoint[] => p.map(([atMs, db]) => ({ atMs, db }))

describe("reading the line", () => {
  it("is straight in dB between points, and holds its ends outside them", () => {
    const line = L([1000, 0], [2000, -10])
    expect(lineDbAt(line, 0)).toBe(0)
    expect(lineDbAt(line, 1000)).toBe(0)
    expect(lineDbAt(line, 1500)).toBeCloseTo(-5, 9)
    expect(lineDbAt(line, 1900)).toBeCloseTo(-9, 9)
    expect(lineDbAt(line, 5000)).toBe(-10)
  })

  it("has no line without points: the caller's flat volume reads", () => {
    expect(lineDbAt(null, 100, -3)).toBe(-3)
    expect(lineDbAt([], 100)).toBe(0)
  })

  it("averages over a window, time-weighted", () => {
    // 0 dB for 1 s, then a ramp to -10 over 1 s (average -5): -2.5 over 2 s.
    expect(lineAverageDb(L([1000, 0], [2000, -10]), 0, 2000)).toBeCloseTo(-2.5, 9)
    expect(lineAverageDb(L([0, -6]), 0, 1000)).toBe(-6)
    // Only the window counts.
    expect(lineAverageDb(L([0, 0], [1000, -10]), 500, 1000)).toBeCloseTo(-7.5, 9)
    expect(lineAverageDb(null, 0, 1000, 2)).toBe(2)
  })
})

describe("what the server and the client accept", () => {
  it("takes sorted points inside the take, within the volume's limits", () => {
    expect(lineProblem(L([0, 0], [500, -3]), { durationMs: 1000 })).toBeNull()
    expect(lineProblem(L([500, 0], [500, -3]))).toBe("unsorted")
    expect(lineProblem(L([600, 0], [500, -3]))).toBe("unsorted")
    expect(lineProblem(L([-1, 0]))).toBe("outside")
    expect(lineProblem(L([1200, 0]), { durationMs: 1000 })).toBe("outside")
    expect(lineProblem(L([0, LINE_MAX_DB + 0.5]))).toBe("range")
    expect(lineProblem(L([0, LINE_MIN_DB - 0.5]))).toBe("range")
    // Coordinator, Nov 19: points dip to −24 dB (a ducked breath); the top stays +6.
    expect(LINE_MIN_DB).toBe(-24)
    expect(LINE_MAX_DB).toBe(6)
    expect(lineProblem(L([0, -24], [10, -13], [20, 6]))).toBeNull()
    expect(lineProblem(L([0, -24.5]))).toBe("range")
    expect(lineProblem([{ atMs: 0, db: Number.NaN }])).toBe("malformed")
    expect(lineProblem([{ atMs: 1.5, db: 0 }])).toBe("malformed")
    expect(lineProblem(Array.from({ length: LINE_MAX_POINTS + 1 }, (_, i) => ({ atMs: i, db: 0 })))).toBe("too-many")
    expect(lineProblem("nope" as unknown as GainPoint[])).toBe("malformed")
  })

  it("normalizes what a drag gives it: whole ms, sorted, clamped, empty = no line", () => {
    expect(normalizeLine([{ atMs: 20.4, db: 9 }, { atMs: 10, db: -30 }])).toEqual(L([10, LINE_MIN_DB], [20, LINE_MAX_DB]))
    expect(normalizeLine(L([10, -20]))).toEqual(L([10, -20]))
    expect(normalizeLine([])).toBeNull()
    expect(normalizeLine(null)).toBeNull()
    // Two points on the same ms: the later one wins.
    expect(normalizeLine(L([10, 0], [10, -3]))).toEqual(L([10, -3]))
  })

  it("shifts the whole line, held in the limits", () => {
    expect(shiftLine(L([0, 0], [10, 5]), 3)).toEqual(L([0, 3], [10, LINE_MAX_DB]))
  })

  it("compares lines by value", () => {
    expect(sameLine(L([0, 1]), L([0, 1]))).toBe(true)
    expect(sameLine(null, [])).toBe(true)
    expect(sameLine(L([0, 1]), L([0, 2]))).toBe(false)
  })
})

describe("a cut splits the line", () => {
  const line = L([0, 0], [1000, -6], [3000, 0])

  it("adds a point at the cut on both pieces, so each keeps its shape", () => {
    const { first, second } = splitLineAt(line, 2000)
    expect(first).toEqual(L([0, 0], [1000, -6], [2000, -3]))
    expect(second).toEqual(L([2000, -3], [3000, 0]))
    for (const ms of [0, 500, 1000, 1500, 1999]) expect(lineDbAt(first, ms)).toBeCloseTo(lineDbAt(line, ms), 9)
    for (const ms of [2000, 2500, 3000, 4000]) expect(lineDbAt(second, ms)).toBeCloseTo(lineDbAt(line, ms), 9)
  })

  it("has nothing to split without a line", () => {
    expect(splitLineAt(null, 500)).toEqual({ first: null, second: null })
  })

  it("does not double a point that is already on the cut", () => {
    const { first, second } = splitLineAt(line, 1000)
    expect(first).toEqual(L([0, 0], [1000, -6]))
    expect(second).toEqual(L([1000, -6], [3000, 0]))
  })
})

describe("a join stitches the lines", () => {
  it("gives back the line a cut split, exactly, when the pieces still tile it", () => {
    const line = L([0, 0], [1000, -6], [3000, 0])
    const { first, second } = splitLineAt(line, 2000)
    const joined = stitchLines([
      { points: first, flatDb: 0, fromMs: 0, toMs: 2000, atMs: 0 },
      { points: second, flatDb: 0, fromMs: 2000, toMs: 4000, atMs: 2000 },
    ])
    for (const ms of [0, 500, 1000, 1995, 2000, 2005, 2500, 3000, 3999]) expect(lineDbAt(joined.points, ms)).toBeCloseTo(lineDbAt(line, ms), 6)
  })

  it("ramps over 10 ms at a seam where the levels differ, centred on it", () => {
    const joined = stitchLines([
      { points: null, flatDb: -6, fromMs: 0, toMs: 1000, atMs: 0 },
      { points: null, flatDb: 0, fromMs: 0, toMs: 1000, atMs: 1000 },
    ])
    expect(joined.points).toEqual(L([1000 - SEAM_RAMP_MS / 2, -6], [1000 + SEAM_RAMP_MS / 2, 0]))
    expect(lineDbAt(joined.points, 1000)).toBeCloseTo(-3, 9)
    expect(lineDbAt(joined.points, 990)).toBe(-6)
    expect(lineDbAt(joined.points, 1010)).toBe(0)
  })

  it("is a flat volume when every piece plays at one level (no line at all)", () => {
    const joined = stitchLines([
      { points: null, flatDb: -3, fromMs: 0, toMs: 1000, atMs: 0 },
      { points: L([0, -3]), flatDb: 0, fromMs: 0, toMs: 500, atMs: 1000 },
    ])
    expect(joined).toEqual({ points: null, flatDb: -3 })
  })

  it("maps each piece's window onto the joined recording's clock", () => {
    // A piece played from 5 s to 6 s of its recording, rising -6 → 0, lands at 1 s.
    const joined = stitchLines([
      { points: null, flatDb: -6, fromMs: 0, toMs: 1000, atMs: 0 },
      { points: L([5000, -6], [6000, 0]), flatDb: 0, fromMs: 5000, toMs: 6000, atMs: 1000 },
    ])
    expect(lineDbAt(joined.points, 500)).toBe(-6)
    expect(lineDbAt(joined.points, 1500)).toBeCloseTo(-3, 6)
    expect(lineDbAt(joined.points, 2000)).toBeCloseTo(0, 6)
  })

  it("keeps a seam ramp inside very short pieces", () => {
    const joined = stitchLines([
      { points: null, flatDb: -6, fromMs: 0, toMs: 4, atMs: 0 },
      { points: null, flatDb: 0, fromMs: 0, toMs: 1000, atMs: 4 },
    ])
    expect(lineProblem(joined.points)).toBeNull()
    expect(lineDbAt(joined.points, 0)).toBe(-6)
    expect(lineDbAt(joined.points, 50)).toBe(0)
  })
})

describe("a level as it is written", () => {
  it("stores the line's average over the kept part as the flat volume, for copies without the line", () => {
    const lvl = settledLevel({ gainDb: null, fadeInMs: 100, fadeOutMs: null, gainPoints: L([0, 0], [1000, -6]) }, { trimStartMs: 0, trimEndMs: 1000 })
    expect(lvl).toEqual({ gainDb: -3, fadeInMs: 100, fadeOutMs: null, gainPoints: L([0, 0], [1000, -6]) })
  })

  it("an empty line is no line, and the flat volume stays as given", () => {
    expect(settledLevel({ gainDb: -2, fadeInMs: null, fadeOutMs: null, gainPoints: [] }, {})).toEqual({ gainDb: -2, fadeInMs: null, fadeOutMs: null, gainPoints: null })
  })

  it("leaves a level that names no line alone", () => {
    const lvl = { gainDb: -2, fadeInMs: null, fadeOutMs: null }
    expect(settledLevel(lvl, {})).toBe(lvl)
  })

  it("a line that averages to 0 dB stores no flat volume", () => {
    expect(settledLevel({ gainDb: 4, fadeInMs: null, fadeOutMs: null, gainPoints: L([0, 3], [1000, -3]) }, { trimEndMs: 1000 }).gainDb).toBeNull()
  })
})
