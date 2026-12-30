// AQU-2668: a take's volume line — the pure model every reader shares.
import { describe, expect, it } from "vitest"
import { lineDbOpen, linePos, linePosOpen } from "./line-scale"
import {
  insertPoint,
  sampledLine,
  segmentFrac,
  LINE_MAX_DB,
  LINE_MAX_POINTS,
  FLAT_MAX_DB,
  LINE_MAX_MS,
  FLAT_MIN_DB,
  SEAM_RAMP_MS,
  SILENCE_FLOOR_DB,
  storedFlatDb,
  lineAverageDb,
  lineDbAt,
  lineProblem,
  normalizeLine,
  shiftLine,
  splitLineAt,
  stitchLines,
  sameLine,
  settledLevel,
  withFlatEdit,
  type GainPoint,
} from "./volume-line"

/** Points; `null` dB is silence (−∞), the one stored form (JSON has no −Infinity). */
const L = (...p: [number, number | null][]): GainPoint[] => p.map(([atMs, db]) => ({ atMs, db }))
/** Sam, Nov 30: a segment is straight ON SCREEN — in the line scale's
 *  position — so the level `u` of the way from `a` to `b` dB is this. */
const onScale = (a: number, b: number, u: number) => lineDbOpen(linePosOpen(a) + (linePosOpen(b) - linePosOpen(a)) * u)
/** The average gain over [a, b] as a dense sum, in dB — the check on the closed form. */
const ampAvgDb = (line: GainPoint[], a: number, b: number) => {
  let sum = 0
  const n = 20000
  for (let i = 0; i < n; i++) sum += Math.pow(10, lineDbAt(line, a + ((i + 0.5) * (b - a)) / n) / 20)
  return 20 * Math.log10(sum / n)
}

describe("reading the line", () => {
  it("is straight on screen between points (in the scale's position), and holds its ends outside them", () => {
    const line = L([1000, 0], [2000, -10])
    expect(lineDbAt(line, 0)).toBe(0)
    expect(lineDbAt(line, 1000)).toBe(0)
    expect(lineDbAt(line, 1500)).toBeCloseTo(onScale(0, -10, 0.5), 9)
    expect(lineDbAt(line, 1900)).toBeCloseTo(onScale(0, -10, 0.9), 9)
    expect(lineDbAt(line, 5000)).toBe(-10)
    // Above 0 dB the scale is straight in dB, so the line is too.
    expect(lineDbAt(L([0, 0], [1000, 12]), 500)).toBeCloseTo(6, 9)
  })

  // Sam, Nov 30: "why is this line curved when I've not used the curve tool?"
  it("a 0 → −40 segment's middle is the middle of the screen positions", () => {
    const line = L([0, 0], [1000, -40])
    const mid = lineDbAt(line, 500)
    expect(linePos(mid)).toBeCloseTo((linePos(0) + linePos(-40)) / 2, 9)
    // Not the old straight-in-dB −20, which drew as a sweeping curve.
    expect(mid).toBeGreaterThan(-20)
    // A player sampling it, and the gain it renders, read the same level.
    expect(lineDbAt(sampledLine(line), 500)).toBeCloseTo(mid, 6)
  })

  it("has no line without points: the caller's flat volume reads", () => {
    expect(lineDbAt(null, 100, -3)).toBe(-3)
    expect(lineDbAt([], 100)).toBe(0)
  })

  // Sam, Nov 19: silence counts, so the average is of the GAIN (amplitude),
  // time-weighted, given back in dB.
  it("averages the gain over a window, time-weighted, in amplitude", () => {
    const line = L([1000, 0], [2000, -10])
    expect(lineAverageDb(line, 0, 2000)).toBeCloseTo(ampAvgDb(line, 0, 2000), 3)
    expect(lineAverageDb(L([0, -6]), 0, 1000)).toBeCloseTo(-6, 9)
    // Only the window counts.
    expect(lineAverageDb(L([0, 0], [1000, -10]), 500, 1000)).toBeCloseTo(ampAvgDb(L([0, 0], [1000, -10]), 500, 1000), 3)
    expect(lineAverageDb(null, 0, 1000, 2)).toBe(2)
  })

})

// Sam, Nov 19: a point goes from +6 dB down to −∞ (silence). Silence is stored
// as `db: null`; the line ramps toward it straight in dB to SILENCE_FLOOR_DB
// (−80 dB, board 75's floor) and is exactly silent at the point.
describe("silence", () => {
  it("is exactly silent at a silent point and between two of them", () => {
    const line = L([0, 0], [1000, null], [2000, null], [3000, -6])
    expect(lineDbAt(line, 1000)).toBe(-Infinity)
    expect(lineDbAt(line, 1500)).toBe(-Infinity)
    expect(lineDbAt(line, 2000)).toBe(-Infinity)
    expect(lineDbAt(L([0, null]), 50)).toBe(-Infinity)
  })

  it("ramps toward and away from it straight on screen, all the way down to the scale's bottom", () => {
    const line = L([0, 0], [1000, null], [2000, -6])
    expect(SILENCE_FLOOR_DB).toBe(-80)
    expect(lineDbAt(line, 500)).toBeCloseTo(onScale(0, -Infinity, 0.5), 9)
    expect(lineDbAt(line, 999)).toBeLessThan(-60)
    expect(lineDbAt(line, 1500)).toBeCloseTo(onScale(-Infinity, -6, 0.5), 9)
    // A player's sampled ramp stops at the floor, then is 0 at the point.
    expect(Math.min(...sampledLine(line).filter((p) => p.db != null).map((p) => p.db as number))).toBeGreaterThanOrEqual(SILENCE_FLOOR_DB)
  })

  it("averages in amplitude, so a silent stretch lowers the average and doesn't sink it", () => {
    const line = L([0, 0], [900, 0], [1000, null])
    expect(lineAverageDb(line, 0, 1000)).toBeCloseTo(ampAvgDb(line, 0, 1000), 2)
    expect(lineAverageDb(line, 0, 1000)).toBeGreaterThan(-1)
    expect(lineAverageDb(L([0, null]), 0, 1000)).toBe(-Infinity)
  })

  it("the flat volume stored for older copies is that average, held in −12…+6", () => {
    expect([FLAT_MIN_DB, FLAT_MAX_DB]).toEqual([-12, 6])
    expect(storedFlatDb(L([0, null]), 0, 1000)).toBe(FLAT_MIN_DB)
    expect(storedFlatDb(L([0, -6], [1000, -6]), 0, 1000)).toBe(-6)
    expect(storedFlatDb(L([0, -30]), 0, 1000)).toBe(FLAT_MIN_DB)
  })

  it("a cut at a silent stretch splits silence on both pieces", () => {
    const { first, second } = splitLineAt(L([0, 0], [1000, null], [2000, null]), 1500)
    expect(first).toEqual(L([0, 0], [1000, null], [1500, null]))
    expect(second).toEqual(L([1500, null], [2000, null]))
  })

  it("moves with the line and stays silence", () => {
    expect(shiftLine(L([0, null], [10, 0]), -3)).toEqual(L([0, null], [10, -3]))
    expect(normalizeLine([{ atMs: 0, db: -Infinity }])).toEqual(L([0, null]))
  })

  it("a join into or out of silence ramps through the floor at the seam", () => {
    const joined = stitchLines([
      { points: L([0, null]), flatDb: 0, fromMs: 0, toMs: 1000, atMs: 0 },
      { points: null, flatDb: 0, fromMs: 0, toMs: 1000, atMs: 1000 },
    ])
    expect(joined.points).toEqual(L([1000 - SEAM_RAMP_MS / 2, null], [1000 + SEAM_RAMP_MS / 2, 0]))
    expect(lineDbAt(joined.points, 1000)).toBeCloseTo(onScale(-Infinity, 0, 0.5), 6)
    expect(lineDbAt(joined.points, 500)).toBe(-Infinity)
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
    // Sam, Nov 19 / Nov 30: from +24 down to −∞, silence stored as null; no floor.
    expect(LINE_MAX_DB).toBe(24)
    expect(lineProblem(L([0, null], [10, -60], [20, -13], [30, 6], [40, 20], [50, 24]))).toBeNull()
    expect(lineProblem(L([0, 24.5]))).toBe("range")
    expect(lineProblem([{ atMs: 0, db: -Infinity }])).toBe("malformed")
    expect(lineProblem([{ atMs: 0, db: "-inf" }])).toBe("malformed")
    expect(lineProblem([{ atMs: 0 }])).toBe("malformed")
    expect(lineProblem([{ atMs: 0, db: Number.NaN }])).toBe("malformed")
    // Sam, Nov 19 (sample-level zoom): times to the microsecond, never whole ms only.
    expect(lineProblem([{ atMs: 1.5, db: 0 }])).toBeNull()
    expect(lineProblem([{ atMs: 1234.567, db: 0 }])).toBeNull()
    expect(lineProblem([{ atMs: 1234.5674, db: 0 }])).toBe("malformed")
    expect(lineProblem([{ atMs: Number.NaN, db: 0 }])).toBe("malformed")
    // A ceiling on time (24 h), so no point overflows the server's arithmetic.
    expect(LINE_MAX_MS).toBe(86_400_000)
    expect(lineProblem([{ atMs: LINE_MAX_MS, db: 0 }])).toBeNull()
    expect(lineProblem([{ atMs: LINE_MAX_MS + 1, db: 0 }])).toBe("outside")
    expect(lineProblem([{ atMs: 1e21, db: 0 }])).toBe("outside")
    expect(lineProblem(Array.from({ length: LINE_MAX_POINTS + 1 }, (_, i) => ({ atMs: i, db: 0 })))).toBe("too-many")
    expect(lineProblem("nope" as unknown as GainPoint[])).toBe("malformed")
  })

  it("normalizes what a drag gives it: to the microsecond, sorted, clamped, empty = no line", () => {
    expect(normalizeLine([{ atMs: 20.4, db: 30 }, { atMs: 10, db: -80 }])).toEqual(L([10, -80], [20.4, LINE_MAX_DB]))
    expect(normalizeLine(L([1234.5674, 0], [1234.5676, -3]))).toEqual(L([1234.567, 0], [1234.568, -3]))
    expect(normalizeLine(L([1234.567, 0]))).toEqual(L([1234.567, 0]))
    expect(normalizeLine([])).toBeNull()
    expect(normalizeLine(null)).toBeNull()
    // Two points on the same ms: the later one wins.
    expect(normalizeLine(L([10, 0], [10, -3]))).toEqual(L([10, -3]))
  })

  it("shifts the whole line, held in the limits", () => {
    expect(shiftLine(L([0, 0], [10, 23]), 3)).toEqual(L([0, 3], [10, LINE_MAX_DB]))
    expect(shiftLine(L([0, 0], [10, 5]), 3)).toEqual(L([0, 3], [10, 8]))
  })

  it("compares lines by value", () => {
    expect(sameLine(L([0, 1]), L([0, 1]))).toBe(true)
    expect(sameLine(null, [])).toBe(true)
    expect(sameLine(L([0, 1]), L([0, 2]))).toBe(false)
  })
})

describe("a cut splits the line", () => {
  const line = L([0, 0], [1000, -6], [3000, 0])

  it("splits at a fraction of a ms, kept to the microsecond", () => {
    const { first, second } = splitLineAt(L([0, 0], [2000, -6]), 1234.567)
    expect(first!.at(-1)!.atMs).toBe(1234.567)
    expect(second![0].atMs).toBe(1234.567)
  })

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
    expect(lvl).toEqual({ gainDb: storedFlatDb(L([0, 0], [1000, -6]), 0, 1000), fadeInMs: 100, fadeOutMs: null, gainPoints: L([0, 0], [1000, -6]) })
    expect(lvl.gainDb).toBeCloseTo(-2.8, 9)
    // A silent line stores the quietest flat volume an older copy can hold.
    expect(settledLevel({ gainDb: null, fadeInMs: null, fadeOutMs: null, gainPoints: L([0, null]) }, { trimEndMs: 1000 }).gainDb).toBe(FLAT_MIN_DB)
  })

  it("an empty line is no line, and the flat volume stays as given", () => {
    expect(settledLevel({ gainDb: -2, fadeInMs: null, fadeOutMs: null, gainPoints: [] }, {})).toEqual({ gainDb: -2, fadeInMs: null, fadeOutMs: null, gainPoints: null })
  })

  it("leaves a level that names no line alone", () => {
    const lvl = { gainDb: -2, fadeInMs: null, fadeOutMs: null }
    expect(settledLevel(lvl, {})).toBe(lvl)
  })

  it("a line that averages to 0 dB stores no flat volume", () => {
    expect(settledLevel({ gainDb: 4, fadeInMs: null, fadeOutMs: null, gainPoints: L([0, 0], [1000, 0]) }, { trimEndMs: 1000 }).gainDb).toBeNull()
  })
})

// Review M1: on a take with a line, the Station's flat controls (the volume
// drag, − and +) and its Save move the WHOLE LINE, so the change is heard;
// they never just rewrite the stored average.
describe("a flat-volume edit on a take with a line", () => {
  const take = { gainDb: -2.8, gainPoints: L([0, 0], [1000, -6], [1500, null]) }

  it("moves every point by the change, silence staying silence", () => {
    const lvl = withFlatEdit(take, { gainDb: -5.8, fadeInMs: null, fadeOutMs: null })
    expect(lvl.gainPoints).toEqual(L([0, -3], [1000, -9], [1500, null]))
  })

  it("names no line when nothing about the flat volume changed, or the take has none", () => {
    expect(withFlatEdit(take, { gainDb: -2.8, fadeInMs: 100, fadeOutMs: null }).gainPoints).toBeUndefined()
    expect(withFlatEdit({ gainDb: -3 }, { gainDb: 0, fadeInMs: null, fadeOutMs: null }).gainPoints).toBeUndefined()
  })

  it("leaves a level that already names a line alone", () => {
    const lvl = { gainDb: 0, fadeInMs: null, fadeOutMs: null, gainPoints: L([0, 2]) }
    expect(withFlatEdit(take, lvl)).toBe(lvl)
  })

  it("a stored flat volume of none counts as 0 dB", () => {
    expect(withFlatEdit({ gainDb: null, gainPoints: L([0, 0]) }, { gainDb: 3, fadeInMs: null, fadeOutMs: null }).gainPoints).toEqual(L([0, 3]))
  })
})

// Review S3: a line over LINE_MAX_POINTS is THINNED to it — the points that
// change the line least go first — never cut off at the tail, and never
// rounded to whole ms (sample-level zoom).
describe("a line with too many points", () => {
  const wavy = (n: number, t0 = 0) => Array.from({ length: n }, (_, i) => ({ atMs: t0 + i * 10.125, db: -6 + 6 * Math.sin(i / 15) }))

  it("is thinned to the limit, keeping its ends and its shape", () => {
    const dense = [...wavy(550), ...Array.from({ length: 50 }, (_, i) => ({ atMs: 6000 + i * 10, db: -12 }))]
    const thin = normalizeLine(dense)!
    expect(thin).toHaveLength(LINE_MAX_POINTS)
    expect(thin[0].atMs).toBe(0)
    expect(thin.at(-1)!.atMs).toBe(6490)
    // The tail at −12 is still there (no truncation).
    expect(lineDbAt(thin, 6200)).toBeCloseTo(-12, 6)
    // And it still draws the same curve, to a few hundredths of a dB.
    let worst = 0
    for (let t = 0; t < 6490; t += 3) worst = Math.max(worst, Math.abs(lineDbAt(thin, t) - lineDbAt(dense, t)))
    expect(lineProblem(thin)).toBeNull()
    expect(worst).toBeLessThan(0.05)
  })

  it("keeps its points' times to the microsecond", () => {
    const thin = normalizeLine(wavy(600))!
    expect(thin.some((p) => !Number.isInteger(p.atMs))).toBe(true)
    for (const p of thin) expect(Math.round(p.atMs * 1000) / 1000).toBe(p.atMs)
  })

  it("keeps a silent stretch when it thins", () => {
    const dense = [...wavy(520), { atMs: 6000, db: null }, { atMs: 6500, db: null }, { atMs: 7000, db: 0 }]
    const thin = normalizeLine(dense)!
    expect(thin).toHaveLength(LINE_MAX_POINTS)
    expect(lineDbAt(thin, 6200)).toBe(-Infinity)
  })

  it("a join of two long lines is thinned too, and the server would take it", () => {
    const joined = stitchLines([
      { points: wavy(300), flatDb: 0, fromMs: 0, toMs: 3037.5, atMs: 0 },
      { points: wavy(300, 4000), flatDb: 0, fromMs: 4000, toMs: 7037.5, atMs: 3037.5 },
    ])
    expect(joined.points!.length).toBeLessThanOrEqual(LINE_MAX_POINTS)
    expect(lineProblem(joined.points)).toBeNull()
  })
})

// Review S4: a point a hair past the take's recording (rounding on a Station
// Save) is held at its end when the level is written, never sent past it.
describe("a line that runs past the take's end", () => {
  it("is held at the recording's length, keeping the level the line has there", () => {
    const lvl = settledLevel({ gainDb: null, fadeInMs: null, fadeOutMs: null, gainPoints: L([0, 0], [999.5, -6], [1000.4, -12], [1200, 0]) }, { durationMs: 1000 })
    expect(lvl.gainPoints!.at(-1)!.atMs).toBe(1000)
    expect(lvl.gainPoints!.at(-1)!.db).toBeCloseTo(lineDbAt(L([0, 0], [999.5, -6], [1000.4, -12], [1200, 0]), 1000), 2)
    expect(lvl.gainPoints!.every((p) => p.atMs <= 1000)).toBe(true)
    expect(lineProblem(lvl.gainPoints, { durationMs: 1000 })).toBeNull()
  })

  it("is untouched when the length isn't known", () => {
    expect(settledLevel({ gainDb: null, fadeInMs: null, fadeOutMs: null, gainPoints: L([0, 0], [5000, -6]) }, {}).gainPoints).toEqual(L([0, 0], [5000, -6]))
  })
})

// Sam, Nov 30 (Logic's curve tool): a segment bends as one bow or an S,
// stored on its first point as `curve` and `shape`, never as extra points.
describe("bent segments", () => {
  const bow = (c: number): GainPoint[] => [{ atMs: 0, db: -12, curve: c }, { atMs: 1000, db: 0 }]
  const ess = (c: number): GainPoint[] => [{ atMs: 0, db: -12, curve: c, shape: "s" }, { atMs: 1000, db: 0 }]

  it("the curve is smooth, 0 at the start and 1 at the end, straight with no bend", () => {
    for (const [c, sh] of [[0.5, undefined], [-0.7, undefined], [0.6, "s"], [-0.4, "s"]] as const) {
      expect(segmentFrac(0, c, sh)).toBeCloseTo(0, 12)
      expect(segmentFrac(1, c, sh)).toBeCloseTo(1, 12)
      for (let u = 0.01; u < 1; u += 0.01) expect(segmentFrac(u, c, sh)).toBeGreaterThan(segmentFrac(u - 0.01, c, sh))
    }
    expect(segmentFrac(0.3, undefined, undefined)).toBe(0.3)
    expect(segmentFrac(0.3, 0, "s")).toBe(0.3)
  })

  it("a bow: positive starts slow, negative starts fast; an S passes through the middle", () => {
    expect(lineDbAt(bow(0.5), 500)).toBeLessThan(-6)
    expect(lineDbAt(bow(-0.5), 500)).toBeGreaterThan(-6)
    // Bends sit on the straight-on-screen segment: the S crosses its middle.
    expect(lineDbAt(ess(0.6), 500)).toBeCloseTo(onScale(-12, 0, 0.5), 9)
    expect(lineDbAt(bow(0.5), 500)).toBeLessThan(onScale(-12, 0, 0.5))
    expect(lineDbAt(bow(-0.5), 500)).toBeGreaterThan(onScale(-12, 0, 0.5))
    // Slow, fast, slow: under the straight line early, over it late.
    expect(lineDbAt(ess(0.6), 200)).toBeLessThan(onScale(-12, 0, 0.2))
    expect(lineDbAt(ess(0.6), 800)).toBeGreaterThan(onScale(-12, 0, 0.8))
    // The S's two halves meet with one slope (no corner at the middle).
    const slope = (u: number) => (segmentFrac(u + 1e-6, 0.6, "s") - segmentFrac(u - 1e-6, 0.6, "s")) / 2e-6
    expect(slope(0.5 - 1e-4)).toBeCloseTo(slope(0.5 + 1e-4), 2)
  })

  it("is stored as it is (to 0.001, −1…1), dropped on the last point, and checked", () => {
    expect(normalizeLine([{ atMs: 0, db: -3, curve: 0.12345, shape: "s" }, { atMs: 10, db: 0, curve: 0.4 }])).toEqual([
      { atMs: 0, db: -3, curve: 0.123, shape: "s" },
      { atMs: 10, db: 0 },
    ])
    expect(normalizeLine([{ atMs: 0, db: -3, curve: 3 }, { atMs: 10, db: 0 }])![0].curve).toBe(1)
    expect(normalizeLine([{ atMs: 0, db: -3, curve: 0, shape: "s" }, { atMs: 10, db: 0 }])![0]).toEqual({ atMs: 0, db: -3 })
    expect(lineProblem(bow(0.5))).toBeNull()
    expect(lineProblem(ess(-1))).toBeNull()
    expect(lineProblem([{ atMs: 0, db: 0, curve: 1.5 }])).toBe("malformed")
    expect(lineProblem([{ atMs: 0, db: 0, curve: "x" } as unknown as GainPoint])).toBe("malformed")
    expect(lineProblem([{ atMs: 0, db: 0, curve: 0.2, shape: "z" } as unknown as GainPoint])).toBe("malformed")
    // A bend is part of the line's value (Undo and the server compare it).
    expect(sameLine(bow(0.5), bow(0.5))).toBe(true)
    expect(sameLine(bow(0.5), bow(0.4))).toBe(false)
    expect(sameLine(bow(0.5), [{ atMs: 0, db: -12, curve: 0.5, shape: "s" }, { atMs: 1000, db: 0 }])).toBe(false)
    // Moving a level keeps the bend.
    expect(shiftLine(bow(0.5), 3)).toEqual([{ atMs: 0, db: -9, curve: 0.5 }, { atMs: 1000, db: 3 }])
  })

  it("a cut inside a bow gives two bows that are the same curve (to the stored rounding)", () => {
    const line = bow(0.8)
    const { first, second } = splitLineAt(line, 300)
    for (const ms of [0, 100, 200, 299]) expect(lineDbAt(first, ms)).toBeCloseTo(lineDbAt(line, ms), 2)
    for (const ms of [300, 450, 700, 1000]) expect(lineDbAt(second, ms)).toBeCloseTo(lineDbAt(line, ms), 2)
    expect(first![0].curve).toBeCloseTo(0.24, 3)
    expect(second![0].curve).toBeCloseTo(0.56, 3)
  })

  it("a cut inside an S: the piece without the middle is exact, the other stays an S", () => {
    const line = ess(0.6)
    const { first, second } = splitLineAt(line, 250)
    for (const ms of [0, 100, 249]) expect(lineDbAt(first, ms)).toBeCloseTo(lineDbAt(line, ms), 2)
    expect(second![0].shape).toBe("s")
    const mid = splitLineAt(line, 500)
    for (const ms of [0, 200, 400]) expect(lineDbAt(mid.first, ms)).toBeCloseTo(lineDbAt(line, ms), 2)
    for (const ms of [600, 800, 1000]) expect(lineDbAt(mid.second, ms)).toBeCloseTo(lineDbAt(line, ms), 2)
  })

  it("a join keeps each piece's bends, and a join of a cut gives the curve back", () => {
    const line = bow(0.8)
    const { first, second } = splitLineAt(line, 300)
    const joined = stitchLines([
      { points: first, flatDb: 0, fromMs: 0, toMs: 300, atMs: 0 },
      { points: second, flatDb: 0, fromMs: 300, toMs: 1000, atMs: 300 },
    ])
    for (const ms of [0, 150, 300, 600, 900]) expect(lineDbAt(joined.points, ms)).toBeCloseTo(lineDbAt(line, ms), 2)
    expect(joined.points!.some((p) => p.curve)).toBe(true)
  })

  it("its average gain counts the curve", () => {
    const straight = lineAverageDb(bow(0), 0, 1000)
    expect(lineAverageDb(bow(0.8), 0, 1000)).toBeLessThan(straight)
    expect(lineAverageDb(bow(-0.8), 0, 1000)).toBeGreaterThan(straight)
  })

  it("a player gets it sampled into short straight ramps that follow it", () => {
    const line = ess(0.6)
    const s = sampledLine(line)
    expect(s.length).toBeGreaterThan(50)
    expect(s.every((p) => p.curve === undefined)).toBe(true)
    // Straight between neighbours, the sampled line stays within 0.1 dB of the curve.
    for (let ms = 0; ms <= 1000; ms += 7) expect(Math.abs(lineDbAt(s, ms) - lineDbAt(line, ms))).toBeLessThan(0.1)
    // A level line has nothing to sample.
    const level = L([0, -3], [10, -3])
    expect(sampledLine(level)).toBe(level)
  })

  it("adding a point on a bend keeps the curve where it was", () => {
    const line = bow(0.8)
    const more = insertPoint(line, 400)
    expect(more).toHaveLength(3)
    for (const ms of [100, 400, 800]) expect(lineDbAt(more, ms)).toBeCloseTo(lineDbAt(line, ms), 2)
  })
})
