// AQU-2668: a take's volume LINE in every export, rendered sample by sample
// through the one gain helper (lib/audio/take-gain.ts `takeGainAt`): the
// evening-out correction, then the line, with the fades on top — exactly what
// the mixer schedules on playback.
import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { exportAudioByChapter } from "./audio-chapter"
import { exportAudioByCharacter } from "./audio-by-character"
import { exportAudioPerLine } from "./audio-per-line"
import { applyClipLevelPcm, guardPeak, hasClipLevel, levelFields } from "./clip-level"
import { takeGainAt } from "@/lib/audio/take-gain"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"

const SETTINGS: ProjectTtsSettings = { voices: [{ id: "v-mary", name: "Mary" }], castAssignments: {} }
const LEVEL = 0.25
const RATE = TARGET_RATE

/** A take whose line dips −9 dB in the middle of its kept part (0.5 s to 2.5 s
 *  of a 3 s recording), with a fade out; evened out +4 dB. */
const take = {
  durationMs: 3000,
  trimStartMs: 500,
  trimEndMs: 2500,
  fadeOutMs: 200,
  gainPoints: [{ atMs: 800, db: 0 }, { atMs: 1500, db: -9 }, { atMs: 2200, db: 2 }],
  gainDb: -2.6,
  loudnessLufs: -20,
  truePeakDb: -12,
  evenTargetLufs: -16,
}
/** What sample `i` of the kept part should be: the helper, at its ms on the recording. */
const expected = (i: number) => guardPeak(LEVEL * takeGainAt(take, take.trimStartMs + (i * 1000) / RATE))

describe("the line on a take's samples", () => {
  it("is the helper's gain at each sample's moment, the correction included", () => {
    const recording = new Float32Array(3 * RATE).fill(LEVEL)
    const a = Math.round((take.trimStartMs / 1000) * RATE)
    const b = Math.round((take.trimEndMs / 1000) * RATE)
    const out = applyClipLevelPcm(recording.subarray(a, b), RATE, take, take.trimStartMs)
    expect(out.length).toBe(b - a)
    for (const i of [0, 100, 14_400, 33_600, 48_000, 67_200, 85_000, out.length - 1]) expect(out[i]).toBeCloseTo(expected(i), 6)
    // The dip is there: -9 dB of line plus +4 dB of correction.
    expect(out[Math.round(1 * RATE)]).toBeCloseTo(LEVEL * Math.pow(10, -5 / 20), 6)
  })

  // Sam, Nov 19: a silent point is −∞. The export follows the same curve as
  // playback (straight in dB toward the −80 dB floor) and silence is exact zeros.
  it("renders silence as exact zeros, and the ramp into it through the floor", () => {
    const att = { gainPoints: [{ atMs: 0, db: 0 }, { atMs: 1000, db: null }, { atMs: 2000, db: null }, { atMs: 3000, db: 0 }] }
    const out = applyClipLevelPcm(new Float32Array(3 * RATE).fill(LEVEL), RATE, att, 0)
    expect(out[Math.round(0.5 * RATE)]).toBeCloseTo(LEVEL * Math.pow(10, -40 / 20), 9)
    for (let i = RATE; i <= 2 * RATE; i += 97) expect(out[i]).toBe(0)
    expect(out[2 * RATE]).toBe(0)
    expect(out[Math.round(2.5 * RATE)]).toBeCloseTo(LEVEL * Math.pow(10, -40 / 20), 9)
    for (const i of [100, 30_000, 120_000, 140_000]) expect(out[i]).toBeCloseTo(guardPeak(LEVEL * takeGainAt(att, (i * 1000) / RATE)), 6)
  })

  // Sam, Nov 19 (sample-level zoom): a point at 1234.567 ms falls between
  // samples 59259 (1234.5625 ms) and 59260 (1234.5833 ms) at 48 kHz.
  it("places a point to the sample: the line turns between the two samples around 1234.567 ms", () => {
    const att = { gainPoints: [{ atMs: 1234.567, db: 0 }, { atMs: 1234.667, db: null }] }
    const out = applyClipLevelPcm(new Float32Array(2 * RATE).fill(LEVEL), RATE, att, 0)
    expect(out[59259]).toBeCloseTo(LEVEL, 9)
    expect(out[59260]).toBeLessThan(LEVEL * 0.95)
    expect(out[59260]).toBeCloseTo(LEVEL * Math.pow(10, (-80 * (1234.5833333 - 1234.567)) / 0.1 / 20), 4)
  })

  it("reads the kept part's start off the take when the caller doesn't name it", () => {
    const kept = new Float32Array(RATE).fill(LEVEL)
    expect(applyClipLevelPcm(kept, RATE, take)[24_000]).toBeCloseTo(expected(24_000), 6)
  })

  it("a take with only a line has a level; its export record carries the line, correction included", () => {
    expect(hasClipLevel({ gainPoints: [{ atMs: 0, db: 2 }, { atMs: 100, db: -2 }] })).toBe(true)
    const rec = levelFields(take)
    expect(rec.gainPoints).toEqual([{ atMs: 800, db: 4 }, { atMs: 1500, db: -5 }, { atMs: 2200, db: 6 }])
    const kept = new Float32Array(RATE).fill(LEVEL)
    const fromRec = applyClipLevelPcm(kept, RATE, { ...rec, trimStartMs: take.trimStartMs, trimEndMs: take.trimEndMs }, take.trimStartMs)
    const fromTake = applyClipLevelPcm(kept, RATE, take, take.trimStartMs)
    for (const i of [0, 12_345, 40_000]) expect(fromRec[i]).toBeCloseTo(fromTake[i], 7)
  })
})

function cell(id: string, at: number, type = "cue"): CellData {
  return {
    id, fileId: "f1", original: "", translated: "", context: "", group: "MAT 1:" + at,
    type, status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [],
    startTime: at, endTime: at + 3,
    selectedAudioId: `t-${id}`,
    attachments: { [`t-${id}`]: { url: `frontier-audio://t-${id}.wav`, type: "audio", ...take } },
  } as unknown as CellData
}

const fetchBytes = async ({ audioId }: { audioId: string }) => new TextEncoder().encode(audioId)
const decode = async () => new Float32Array(3 * RATE).fill(LEVEL)

async function samplesOf(bytes: Uint8Array): Promise<Float32Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let o = 12
  while (String.fromCharCode(...bytes.subarray(o, o + 4)) !== "data") o += 8 + view.getUint32(o + 4, true)
  const n = view.getUint32(o + 4, true) / 2
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = view.getInt16(o + 8 + i * 2, true) / 32767
  return out
}

/** Every exported sample of the kept part against the helper, 16-bit accurate. */
function expectKept(all: Float32Array, from: number) {
  const n = Math.round(((take.trimEndMs - take.trimStartMs) / 1000) * RATE)
  let worst = 0
  for (let i = 0; i < n; i += 7) worst = Math.max(worst, Math.abs(all[from + i] - expected(i)))
  expect(worst).toBeLessThan(1.5 / 32767)
}

/** Where the kept part starts in a file that may lead with silence. */
const firstSound = (all: Float32Array) => all.findIndex((v) => v !== 0)

describe("the line in every export", () => {
  it("by line, as WAV", async () => {
    const result = await exportAudioPerLine({ cells: [cell("c1", 10)], settings: SETTINGS, projectId: "p1", langCode: "es", format: "wav", decode, fetchBytes })
    const zip = await JSZip.loadAsync(result.blob)
    const [name] = Object.keys(zip.files).filter((n) => n.endsWith(".wav"))
    const all = await samplesOf(await zip.files[name].async("uint8array"))
    expectKept(all, 0)
  })

  it("by line, as original files: a take with a line is written as WAV through the helper", async () => {
    const result = await exportAudioPerLine({ cells: [cell("c1", 10)], settings: SETTINGS, projectId: "p1", langCode: "es", format: "original", decode, fetchBytes })
    const zip = await JSZip.loadAsync(result.blob)
    const [name] = Object.keys(zip.files).filter((n) => n.endsWith(".wav"))
    expectKept(await samplesOf(await zip.files[name].async("uint8array")), 0)
  })

  it("by chapter", async () => {
    const result = await exportAudioByChapter({ cells: [cell("v1", 1, "verse")], projectId: "p1", fetchBytes, decode })
    const all = await samplesOf(new Uint8Array(await result.blob.arrayBuffer()))
    expectKept(all, firstSound(all))
  })

  it("by character", async () => {
    const result = await exportAudioByCharacter({ cells: [cell("c1", 1)], settings: SETTINGS, projectId: "p1", langCode: "es", fetchBytes, decode })
    const zip = await JSZip.loadAsync(result.blob)
    const [name] = Object.keys(zip.files).filter((n) => n.endsWith(".wav"))
    const all = await samplesOf(await zip.files[name].async("uint8array"))
    expectKept(all, firstSound(all))
  })
})
