// AQU-2668 on the as-heard engine: a take's volume LINE in every export,
// rendered sample by sample through the one gain helper (lib/audio/take-gain.ts
// `takeGainAt`): the evening-out correction, then the line, then the track's
// volume, with the fades on top — exactly what the mixer schedules on playback.
//
// The numbers in REF_2668 were produced by sam/aqu-2668-take-volume-line's own
// export helper (60a6523e1, export/clip-level.ts `applyClipLevelPcm`, which its
// By line, By chapter and By character writers called per take with the kept
// part's start on the recording's clock) for the same take: they are what
// 2668's old writers wrote, and every export here must write them again.

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import { exportAudioByChapter } from "./audio-chapter"
import { exportAudioByCharacter } from "./audio-by-character"
import { exportAudioPerLine } from "./audio-per-line"
import { applyClipLevelPcm, clipGainAt, hasClipLevel } from "./clip-level"
import { DAMAGED_ABOVE, withoutDamage } from "./as-heard/render"
import { OVERRUN_GAP_SEC } from "./episode-overrun"
import { MAIN, bookLine, fakeAudio, takeId, timedLine, wavSamples, withTake } from "./as-heard/test-lines"
import { takeGainAt } from "@/lib/audio/take-gain"
import { lineDbAt, sampledLine, splitLineAt, type GainPoint } from "@/lib/audio/volume-line"
import { linePos } from "@/lib/audio/line-scale"
import { TARGET_RATE } from "@/lib/audio/decode-mono"

const RATE = TARGET_RATE
/** Every sample of the fake recording. Quiet, so a +20 dB point stays under
 *  full scale and nothing but the line shapes the file. */
const LEVEL = 0.05

/** The take's line before it was cut: a dip, a ramp up to +20 dB, a bow down
 *  (bent) and an S back up — on the 4 s recording's clock. */
const LINE: GainPoint[] = [
  { atMs: 0, db: 0 },
  { atMs: 1000, db: -12 },
  { atMs: 2000, db: 20, curve: 0.7 },
  { atMs: 3000, db: -3, curve: -0.5, shape: "s" },
  { atMs: 4000, db: 0 },
]
/** Cut at 1.5 s (the app's own split): each half with a point at the cut. */
const HALVES = splitLineAt(LINE, 1500)

/** The second piece of the cut, as a take: kept 1.5 s–3.6 s of the recording,
 *  a 200 ms fade out, evened out +4 dB, on a track at −2 dB. */
const PIECE = {
  durationMs: 4000,
  trimStartMs: 1500,
  trimEndMs: 3600,
  fadeOutMs: 200,
  gainPoints: HALVES.second,
  gainDb: 1.5,
  loudnessLufs: -20,
  truePeakDb: -12,
  evenTargetLufs: -16,
  trackGainDb: -2,
}
const PIECE_SAMPLES = Math.round(2.1 * RATE)

/** sam/aqu-2668-take-volume-line's own helper on PIECE (see the top). */
const REF_2668: readonly (readonly [number, number])[] = [
  [0, 0.11775246262550354],
  [1, 0.11776068806648254],
  [4800, 0.16465313732624054],
  [12_000, 0.27225133776664734],
  [24_000, 0.629462718963623],
  [30_000, 0.6126284599304199],
  [36_000, 0.5851883888244629],
  [48_000, 0.4750962257385254],
  [60_000, 0.2618929147720337],
  [72_000, 0.04456254839897156],
  [79_000, 0.04954466596245766],
  [85_000, 0.051565296947956085],
  [90_000, 0.052430085837841034],
  [100_799, 0.000005558128123084316],
]

/** The first piece (0–1.5 s, its own −6 dB flat volume under the line, no
 *  evening out): 2668's helper on it. */
const FIRST = { durationMs: 4000, trimStartMs: 0, trimEndMs: 1500, gainPoints: HALVES.first, gainDb: -6 }
const REF_2668_FIRST: readonly (readonly [number, number])[] = [
  [0, 0.05000000074505806],
  [24_000, 0.025940002873539925],
  [48_000, 0.012559432536363602],
  [60_000, 0.03836807608604431],
  [71_999, 0.09352757781744003],
]

/** One sample of a 16-bit file is within one step and a half of the float. */
const STEP = 1.5 / 32767

describe("the cut line on a take's samples, as 2668 rendered it", () => {
  it("the cut put a point at 1.5 s on each half, at the level the line had there", () => {
    expect(HALVES.first![HALVES.first!.length - 1]).toEqual({ atMs: 1500, db: 5.44 })
    expect(HALVES.second![0]).toEqual({ atMs: 1500, db: 5.44 })
  })

  it("the second piece: its kept part starts 1.5 s into the recording, the line read there", () => {
    const rec = new Float32Array(4 * RATE).fill(LEVEL)
    const a = Math.round(1.5 * RATE)
    const out = applyClipLevelPcm(rec.subarray(a, Math.round(3.6 * RATE)), RATE, PIECE, 1500)
    expect(out.length).toBe(PIECE_SAMPLES)
    for (const [i, v] of REF_2668) expect(out[i]).toBeCloseTo(v, 7)
    // The helper's own reading too (playback's rule), then the track's −2 dB.
    for (const [i] of REF_2668) expect(out[i]).toBeCloseTo(LEVEL * takeGainAt(PIECE, 1500 + (i * 1000) / RATE) * Math.pow(10, -2 / 20), 7)
  })

  it("the first piece", () => {
    const out = applyClipLevelPcm(new Float32Array(Math.round(1.5 * RATE)).fill(LEVEL), RATE, FIRST, 0)
    for (const [i, v] of REF_2668_FIRST) expect(out[i]).toBeCloseTo(v, 7)
  })

  it("reads the kept part's start off the take when the caller doesn't name it", () => {
    const out = applyClipLevelPcm(new Float32Array(PIECE_SAMPLES).fill(LEVEL), RATE, PIECE)
    for (const [i, v] of REF_2668) expect(out[i]).toBeCloseTo(v, 7)
  })

  // Sam, Nov 19: a silent point is −∞, and silence is exact zeros.
  it("renders silence as exact zeros, and the ramp into it as the line is drawn", () => {
    const att = { gainPoints: [{ atMs: 0, db: 0 }, { atMs: 1000, db: null }, { atMs: 2000, db: null }, { atMs: 3000, db: 0 }] }
    const out = applyClipLevelPcm(new Float32Array(3 * RATE).fill(LEVEL), RATE, att, 0)
    expect(out[Math.round(0.5 * RATE)]).toBeCloseTo(LEVEL * Math.pow(10, lineDbAt(att.gainPoints, 500) / 20), 7)
    for (let i = RATE; i <= 2 * RATE; i += 97) expect(out[i]).toBe(0)
    expect(out[Math.round(2.5 * RATE)]).toBeCloseTo(LEVEL * Math.pow(10, lineDbAt(att.gainPoints, 2500) / 20), 7)
  })

  it("a take with only a line has a level, so it is never copied as stored", () => {
    expect(hasClipLevel({ gainPoints: [{ atMs: 0, db: 2 }, { atMs: 100, db: -2 }] })).toBe(true)
    expect(hasClipLevel({ gainPoints: [] })).toBe(false)
  })
})

// ── Every export, on the engine ──────────────────────────────────────────────

/** A line holding the cut take's second piece as its take, on the main track,
 *  its sound placed at the line's start (its sample zero a head trim before). */
function lined(cell: CellData, extra: Partial<CodexCellAttachment> = {}): CellData {
  const id = takeId(cell.id, undefined)
  const withIt = withTake(cell, { ms: 4000 })
  const att = { ...withIt.attachments![id], ...PIECE, targetOffsetMs: -PIECE.trimStartMs, ...extra }
  return { ...withIt, attachments: { ...withIt.attachments, [id]: att as CodexCellAttachment } }
}
const audioFor = (...cellIds: string[]) => fakeAudio(Object.fromEntries(cellIds.map((id) => [takeId(id, undefined), { sec: 4, level: LEVEL }])))

/** The kept part, from sample `from` of a file, against 2668's numbers. */
function expectRef(at: (sec: number) => number, fromSec: number) {
  for (const [i, v] of REF_2668) expect(Math.abs(at(fromSec + i / RATE) - v)).toBeLessThan(STEP)
}

async function onlyWav(blob: Blob, ends = ".wav"): Promise<Blob> {
  const zip = await JSZip.loadAsync(blob)
  const names = Object.keys(zip.files).filter((n) => n.endsWith(ends))
  expect(names).toHaveLength(1)
  return new Blob([await zip.files[names[0]].async("arraybuffer")])
}

describe("the line in every export (the as-heard engine)", () => {
  it("By line, as WAV", async () => {
    const audio = audioFor("c1")
    const result = await exportAudioPerLine({ cells: [lined(timedLine("c1", 10, 13))], settings: undefined, projectId: "p1", langCode: "es", timing: "source", tracks: [MAIN], format: "wav", fetchBytes: audio.fetchBytes, decode: audio.decode })
    const wav = await wavSamples(await onlyWav(result.blob))
    expect(wav.samples).toBe(PIECE_SAMPLES)
    expectRef(wav.at, 0)
  })

  it("By line, as original files: a take with a line is written through the helper, never copied", async () => {
    const audio = audioFor("c1")
    const result = await exportAudioPerLine({ cells: [lined(timedLine("c1", 10, 13))], settings: undefined, projectId: "p1", langCode: "es", timing: "source", tracks: [MAIN], format: "original", fetchBytes: audio.fetchBytes, decode: audio.decode })
    const wav = await wavSamples(await onlyWav(result.blob))
    expectRef(wav.at, 0)
  })

  it("By chapter", async () => {
    const audio = audioFor("v1")
    const result = await exportAudioByChapter({ cells: [lined(bookLine("v1", { type: "verse", group: "MAT 1:1" } as Partial<CellData>))], projectId: "p1", timing: "recordings", tracks: [MAIN], fetchBytes: audio.fetchBytes, decode: audio.decode })
    const wav = await wavSamples(result.blob.type === "application/zip" ? await onlyWav(result.blob) : result.blob)
    let first = 0
    while (first < wav.samples && wav.at(first / RATE) === 0) first++
    expectRef(wav.at, first / RATE)
  })

  it("By character, its stem, at the line's own place", async () => {
    const audio = audioFor("c1")
    const result = await exportAudioByCharacter({ cells: [lined(timedLine("c1", 1, 4))], settings: undefined, resolveName: () => "MARY", projectId: "p1", langCode: "es", timing: "source", tracks: [MAIN], fetchBytes: audio.fetchBytes, decode: audio.decode })
    const wav = await wavSamples(await onlyWav(result.blob))
    expect(wav.at(0.5)).toBe(0)
    expectRef(wav.at, 1)
  })

  it("Full episode (and its preview, the same file), at the line's own place", async () => {
    const audio = audioFor("c1")
    const result = await exportAudioByCharacter({ cells: [lined(timedLine("c1", 1, 4))], settings: undefined, resolveName: () => "MARY", projectId: "p1", langCode: "es", fileBase: "ep", timing: "source", tracks: [MAIN], singleTrack: true, fetchBytes: audio.fetchBytes, decode: audio.decode })
    expect(result.fileName).toBe("ep_es_full-episode.wav")
    const wav = await wavSamples(result.blob)
    expectRef(wav.at, 1)
  })

  it("Full episode, no overlap: a line pushed later carries its line with it", async () => {
    // A flat 2 s take at 0 s runs a second into the lined take's line at 1 s,
    // so the lined take starts OVERRUN_GAP_SEC after it ends.
    const flatId = takeId("c0", undefined)
    const audio = fakeAudio({ [flatId]: { sec: 2, level: 0.1 }, [takeId("c1", undefined)]: { sec: 4, level: LEVEL } })
    const cells = [withTake(timedLine("c0", 0, 1), { ms: 2000 }), lined(timedLine("c1", 1, 4))]
    const result = await exportAudioByCharacter({ cells, settings: undefined, resolveName: () => "MARY", projectId: "p1", langCode: "es", timing: "source", tracks: [MAIN], singleTrack: true, episodeLayout: "no-overlap", fetchBytes: audio.fetchBytes, decode: audio.decode })
    const wav = await wavSamples(result.blob)
    expect(wav.at(1.5)).toBeCloseTo(0.1, 3)
    expect(wav.at(2 + OVERRUN_GAP_SEC / 2)).toBe(0)
    expectRef(wav.at, 2 + OVERRUN_GAP_SEC)
  })
})

// ── Louder than full scale: never clipped, never taken for damage ────────────

/** A take at 0.5 whose line holds 0 dB, then +24 dB from 1 s (Sam, Nov 30). */
const HOT_LINE: GainPoint[] = [{ atMs: 0, db: 0 }, { atMs: 999, db: 0 }, { atMs: 1000, db: 24 }]
function hot(cell: CellData): CellData {
  return lined(cell, { targetOffsetMs: 0, trimStartMs: 0, trimEndMs: 2000, fadeOutMs: 0, gainPoints: HOT_LINE, gainDb: 6, loudnessLufs: undefined, evenTargetLufs: undefined, truePeakDb: undefined, trackGainDb: undefined } as Partial<CodexCellAttachment>)
}
const hotAudio = (id: string) => fakeAudio({ [takeId(id, undefined)]: { sec: 2, level: 0.5 } })

describe("a line raised past full scale", () => {
  it("a word raised +24 dB is sound, not damage: the threshold rises with the gain applied", () => {
    const kept = new Float32Array(2 * RATE).fill(0.5 * Math.pow(10, 24 / 20))
    kept.fill(0.5, 0, RATE)
    // A broken sample under the 0 dB stretch, and one under +24 dB that no take could reach.
    kept[100] = 6
    kept[RATE + 100] = 200
    kept[RATE + 200] = Number.NaN
    const clean = withoutDamage(kept, clipGainAt({ gainPoints: HOT_LINE }, RATE, kept.length, 0))
    expect(clean.block[RATE + 5]).toBeCloseTo(0.5 * Math.pow(10, 24 / 20), 5)
    expect(clean.damage).toEqual([[100, 101], [RATE + 100, RATE + 101], [RATE + 200, RATE + 201]])
    // Without the line's raise the whole raised second would have been silenced.
    const silenced = (d: readonly (readonly [number, number])[]) => d.reduce((n, [a, b]) => n + b - a, 0)
    expect(silenced(clean.damage)).toBe(3)
    expect(silenced(withoutDamage(kept).damage)).toBe(RATE + 1)
    expect(DAMAGED_ABOVE).toBe(4)
  })

  // AQU-2668 (review, Dec 5): ONE RULE: damage is judged against the take's
  // whole gain (its line, the evening-out correction, its track), never the
  // line alone. Each recording: a quiet first second, then a second at `hot`.
  const judged = async (hotLevel: number, extra: Partial<CodexCellAttachment> & { trackGainDb?: number }) => {
    const audio = fakeAudio({ [takeId("c1", undefined)]: { sec: 2, level: [0.05, hotLevel] } })
    const cell = lined(timedLine("c1", 1, 3), { targetOffsetMs: 0, trimStartMs: 0, trimEndMs: 2000, durationMs: 2000, fadeOutMs: 0, gainDb: undefined, loudnessLufs: undefined, evenTargetLufs: undefined, truePeakDb: undefined, trackGainDb: undefined, ...extra } as Partial<CodexCellAttachment>)
    return exportAudioPerLine({ cells: [cell], settings: undefined, projectId: "p1", langCode: "es", timing: "source", tracks: [MAIN], format: "wav", fetchBytes: audio.fetchBytes, decode: audio.decode })
  }

  it("a glitch under a line raised +24 dB is still damage when evening out takes 20 dB back off", async () => {
    // +24 line − 20 correction = +4 dB in all: a recording read at 15 (past 4
    // times full scale) reaches 24 here, under the line-only bound of 32.
    const result = await judged(15, { gainPoints: [{ atMs: 0, db: 24 }], loudnessLufs: 4, truePeakDb: 6, evenTargetLufs: -16 })
    expect(result.silencedSamples).toBe(RATE)
  })

  it("a hot take with its line at +18 on a +6 track is sound, not holes", async () => {
    // +24 dB in all: a lossy decoder's overshoot to 1.2 reaches 19 here, past
    // the line-only bound of 16, but its recording is well under 4.
    const result = await judged(1.2, { gainPoints: [{ atMs: 0, db: 18 }], trackGainDb: 6 })
    expect(result.silencedSamples).toBe(0)
  })

  it("By line: the one voice is turned down whole, keeping the line's shape, and never clips", async () => {
    const audio = hotAudio("c1")
    const result = await exportAudioPerLine({ cells: [hot(timedLine("c1", 1, 3))], settings: undefined, projectId: "p1", langCode: "es", timing: "source", tracks: [MAIN], format: "wav", fetchBytes: audio.fetchBytes, decode: audio.decode })
    const wav = await wavSamples(await onlyWav(result.blob))
    expect(result.silencedSamples).toBe(0)
    expect(result.turnedDown?.length).toBe(1)
    const low = wav.at(0.5)
    const high = wav.at(1.5)
    expect(high).toBeLessThan(1)
    expect(high).toBeGreaterThan(0.9)
    // 24 dB between the two stretches, as the person drew it.
    expect(20 * Math.log10(high / low)).toBeCloseTo(24, 0)
  })

  it("Full episode: the mix goes through Play's guard and ceiling, so it never reaches full scale", async () => {
    const audio = hotAudio("c1")
    const result = await exportAudioByCharacter({ cells: [hot(timedLine("c1", 1, 3))], settings: undefined, resolveName: () => "MARY", projectId: "p1", langCode: "es", timing: "source", tracks: [MAIN], singleTrack: true, fetchBytes: audio.fetchBytes, decode: audio.decode })
    const wav = await wavSamples(result.blob)
    expect(result.silencedSamples).toBe(0)
    let loudest = 0
    for (let i = 0; i < wav.samples; i += 13) loudest = Math.max(loudest, Math.abs(wav.at(i / RATE)))
    expect(loudest).toBeLessThan(32767 / 32767)
    expect(wav.at(2.5)).toBeGreaterThan(0.85)
    // The 0 dB stretch is under the guard's threshold: untouched (+6 dB flat volume is the line's, not added).
    expect(wav.at(1.5)).toBeCloseTo(0.5, 3)
  })
})

// Sam, Nov 30: a plain segment is straight ON SCREEN and sounds the way it
// looks — the drawing, playback's sampled ramps and an export read one level.
describe("a straight segment, everywhere", () => {
  it("0 → −40: its middle is the middle of the screen positions, in the drawing, playback and the export", () => {
    const points = [{ atMs: 0, db: 0 }, { atMs: 1000, db: -40 }]
    const mid = lineDbAt(points, 500)
    expect(linePos(mid)).toBeCloseTo((linePos(0) + linePos(-40)) / 2, 9)
    expect(lineDbAt(sampledLine(points), 500)).toBeCloseTo(mid, 6)
    const out = applyClipLevelPcm(new Float32Array(RATE).fill(LEVEL), RATE, { gainPoints: points }, 0)
    expect(out[Math.round(0.5 * RATE)]).toBeCloseTo(LEVEL * Math.pow(10, mid / 20), 6)
  })
})
