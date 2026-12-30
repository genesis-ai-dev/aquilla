import { describe, it, expect } from "vitest"
import { OVERRUN_GAP_SEC, pushOverruns } from "./episode-overrun"
import { exportAudioByCharacter } from "./audio-by-character"
import { quantisePcm16 } from "@/lib/audio/wav-encode"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import type { CellData } from "@/hooks/useCells"

const RATE = 10 // samples per second, so lengths read as tenths

function clip(id: string, startSec: number, lengthSec: number) {
  return { id, startSec, pcm: new Float32Array(Math.round(lengthSec * RATE)) }
}

describe("pushOverruns", () => {
  it("leaves lines alone when no take runs into the next line", () => {
    const clips = [clip("a", 0, 1), clip("b", 2, 1)]
    const out = pushOverruns(clips, RATE)
    expect(out[0]).toBe(clips[0])
    expect(out[1]).toBe(clips[1])
  })

  it("starts a line a short pause after a take that runs past its start", () => {
    const out = pushOverruns([clip("a", 0, 3), clip("b", 2, 1)], RATE)
    expect(out.map((c) => c.startSec)).toEqual([0, 3 + OVERRUN_GAP_SEC])
  })

  it("carries the push only until a natural gap absorbs it", () => {
    const out = pushOverruns([clip("a", 0, 3), clip("b", 2, 1), clip("c", 10, 1)], RATE)
    expect(out.map((c) => c.startSec)).toEqual([0, 3 + OVERRUN_GAP_SEC, 10])
  })

  it("chains pushes through several long takes in a row", () => {
    const out = pushOverruns([clip("a", 0, 3), clip("b", 1, 3), clip("c", 2, 1)], RATE)
    expect(out[1]!.startSec).toBeCloseTo(3 + OVERRUN_GAP_SEC)
    expect(out[2]!.startSec).toBeCloseTo(6 + 2 * OVERRUN_GAP_SEC)
  })

  it("orders by start time, keeping input order for ties", () => {
    const out = pushOverruns([clip("late", 5, 1), clip("x", 0, 1), clip("y", 0, 1)], RATE)
    expect(out.map((c) => c.id)).toEqual(["x", "y", "late"])
    expect(out[1]!.startSec).toBeCloseTo(1 + OVERRUN_GAP_SEC)
  })
})

// The case from the 2026-12-01 demo: a translated take longer than its cue.
describe("full-episode export, no-overlap layout", () => {
  const TAKE = TARGET_RATE * 2 // a two-second take…
  const cells: CellData[] = [
    // …on a one-second cue, so it runs a second into the next line.
    { id: "c1", startTime: 1, endTime: 2, selectedAudioId: "a1" },
    { id: "c2", startTime: 2, endTime: 3, selectedAudioId: "a2" },
  ].map((over) => ({
    fileId: "f", original: "", translated: "", context: "", group: "", type: "cue",
    status: "unvalidated", validationStatus: "none", activeValidators: [], validationHistory: [],
    history: [], threads: [],
    attachments: { [over.selectedAudioId]: { url: `frontier-audio://${over.selectedAudioId}.wav`, type: "audio/wav" } },
    ...over,
  }) as CellData)
  const LEVELS: Record<string, number> = { a1: 0.25, a2: 0.5 }

  const run = (episodeLayout: "no-overlap" | "timed") =>
    exportAudioByCharacter({
      cells,
      singleTrack: true,
      timing: "source",
      episodeLayout,
      settings: undefined,
      projectId: "p1",
      langCode: "ar",
      fetchBytes: async ({ audioId }) => new TextEncoder().encode(audioId),
      decode: async (bytes) => new Float32Array(TAKE).fill(LEVELS[new TextDecoder().decode(bytes)]!),
    })

  async function samples(blob: Blob) {
    return new Int16Array((await blob.arrayBuffer()).slice(44))
  }

  it("timed: the long take and the next line are heard at once", async () => {
    const pcm = await samples((await run("timed")).blob)
    expect(pcm[Math.round(2.5 * TARGET_RATE)]).toBeGreaterThan(quantisePcm16(0.5))
  })

  it("no-overlap: one voice at a time, the next line after a short pause", async () => {
    const pcm = await samples((await run("no-overlap")).blob)
    expect(pcm[Math.round(2.5 * TARGET_RATE)]).toBe(quantisePcm16(0.25)) // still the first take
    expect(pcm[Math.round(3.1 * TARGET_RATE)]).toBe(0) // the pause
    const pushedStart = Math.round((3 + OVERRUN_GAP_SEC) * TARGET_RATE)
    expect(pcm[pushedStart + 10]).toBe(quantisePcm16(0.5)) // second take, on its own
    expect(pcm.reduce((m, s) => Math.max(m, s), 0)).toBeLessThanOrEqual(quantisePcm16(0.5))
  })
})
