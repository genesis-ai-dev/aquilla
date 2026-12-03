// AQU-2811: THE FULL-EPISODE EXPORT MUST BE ABLE TO STOP TALKING OVER ITSELF.
//
// Living on the Edge dub Chip Ingram's "Journey" sessions into Arabic and
// Spanish and hand one WAV per episode to a production house to mix. They do
// NOT need the dub to stay in sync with the English — they need clean audio.
// What they got from ⋯ → Export → Full episode was two voices briefly talking
// over each other in several places (Arabic "Real God", one of them at ~1:49),
// while the per-line zip of the same file was clean (2026-12-01).
//
// Two causes, both pinned here:
//
//   1. A translated line is routinely LONGER than the line it replaces, so a
//      take that overruns its cue plays over the start of the next one. The
//      synced mix SUMS that, deliberately (AQU-2650) — so the fix is a mode
//      that pushes the next line later instead, not a change to the default.
//   2. A clip shared by several cells was collapsed to one place within each
//      character but not ACROSS characters, so a "Voice together" clip (or a
//      range uploaded as one file) covering two cast members was laid down
//      twice and summed with itself.
//
// The synced behaviour is the other half of the contract and is asserted here
// too: these tests fail if "no overlap" quietly becomes the default.
import { describe, it, expect } from "vitest"
import {
  estimateEpisodeExport,
  exportAudioByCharacter,
  mergeSharedClips,
  sequenceWithoutOverlap,
  TRACK_TAIL_PAD_SEC,
} from "./audio-by-character"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { quantisePcm16 } from "@/lib/audio/wav-encode"
import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { ProjectTtsSettings } from "@/lib/parsers/types"

const SETTINGS: ProjectTtsSettings = {
  voices: [{ id: "v-chip", name: "Chip" }, { id: "v-host", name: "Host" }],
  castAssignments: { c1: "v-chip", c2: "v-host", c3: "v-chip" },
}

function cell(over: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f", original: "", translated: "", context: "", group: "",
    type: "cue", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
  }
}

/** Each take is one constant level, so a single sample says whose it is — and
 *  a sample ABOVE any one level says two of them are sounding together. */
const LEVEL: Record<string, number> = { a1: 0.25, a2: 0.125, a3: 0.0625 }
/** How long each take actually runs, which is the whole point: `a1` runs 1.5 s
 *  against a cue one second wide. */
const LENGTH_SEC: Record<string, number> = { a1: 1.5, a2: 0.5, a3: 0.5 }

const take = (id: string, over: Partial<CodexCellAttachment> = {}): Record<string, CodexCellAttachment> => ({
  [id]: { url: `frontier-audio://${id}.wav`, type: "audio/wav", durationMs: LENGTH_SEC[id]! * 1000, ...over },
})

let decoded: string[] = []

async function exportEpisode(cells: CellData[], opts?: { noOverlap?: boolean }) {
  decoded = []
  return exportAudioByCharacter({
    cells,
    singleTrack: true,
    ...(opts?.noOverlap ? { noOverlap: true } : {}),
    settings: SETTINGS,
    projectId: "p1",
    langCode: "arb",
    fetchBytes: async ({ audioId }) => new TextEncoder().encode(audioId),
    decode: async (bytes) => {
      const id = new TextDecoder().decode(bytes)
      decoded.push(id)
      return new Float32Array(Math.round(LENGTH_SEC[id]! * TARGET_RATE)).fill(LEVEL[id]!)
    },
  })
}

async function samplesOf(blob: Blob): Promise<Int16Array> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("RIFF")
  return new Int16Array(bytes.buffer.slice(44))
}

/** The loudest sample anywhere in the file. Two takes summed show up here and
 *  nowhere else — which is exactly what the client could hear. */
function peakOf(pcm: Int16Array): number {
  let peak = 0
  for (const s of pcm) peak = Math.max(peak, Math.abs(s))
  return peak
}

/** `a1` overruns its one-second cue by half a second, straight into `a2`. */
const OVERRUNNING_EPISODE = [
  cell({ id: "c1", startTime: 1, endTime: 2, selectedAudioId: "a1", attachments: take("a1") }),
  cell({ id: "c2", startTime: 2, endTime: 3, selectedAudioId: "a2", attachments: take("a2") }),
]

describe("full-episode export: a take that overruns its slot", () => {
  it("sums it into the next line by default — the synced dub this deliverable is", async () => {
    const pcm = await samplesOf((await exportEpisode(OVERRUNNING_EPISODE)).blob)
    // Chip still speaking at 2 s, where the Host's cue starts: both sound.
    expect(pcm[2 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a1! + LEVEL.a2!))
    expect(peakOf(pcm)).toBeGreaterThan(quantisePcm16(LEVEL.a1!))
  })

  it("pushes the next line later instead, when asked not to overlap", async () => {
    const result = await exportEpisode(OVERRUNNING_EPISODE, { noOverlap: true })
    const pcm = await samplesOf(result.blob)
    // Nowhere in the file do two takes sound at once.
    expect(peakOf(pcm)).toBe(quantisePcm16(LEVEL.a1!))
    // Chip alone where the Host's cue was…
    expect(pcm[2 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a1!))
    // …and the Host starts the moment Chip stops (1 s + 1.5 s), not at the cue.
    expect(pcm[Math.round(2.5 * TARGET_RATE)]).toBe(quantisePcm16(LEVEL.a2!))
    // The file ends after the last LINE, not at the last cue.
    expect(pcm.length).toBe(Math.round((2.5 + LENGTH_SEC.a2! + TRACK_TAIL_PAD_SEC) * TARGET_RATE))
  })

  it("keeps a line that fits exactly where its cue put it", async () => {
    // Nothing collides here, so "no overlap" must move nothing: an unsynced
    // export is still paced like the episode, it is not every take glued
    // together end to end.
    const roomy = [
      cell({ id: "c1", startTime: 1, endTime: 3, selectedAudioId: "a1", attachments: take("a1") }),
      cell({ id: "c2", startTime: 5, endTime: 6, selectedAudioId: "a2", attachments: take("a2") }),
    ]
    const pcm = await samplesOf((await exportEpisode(roomy, { noOverlap: true })).blob)
    expect(pcm[1 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a1!))
    expect(pcm[4 * TARGET_RATE]).toBe(0) // the pause between them survives
    expect(pcm[5 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a2!))
  })

  it("cascades: one overrun can push the line after the line it pushed", async () => {
    const chain = [
      cell({ id: "c1", startTime: 0, endTime: 1, selectedAudioId: "a1", attachments: take("a1") }),
      cell({ id: "c2", startTime: 1, endTime: 2, selectedAudioId: "a2", attachments: take("a2") }),
      cell({ id: "c3", startTime: 2, endTime: 3, selectedAudioId: "a3", attachments: take("a3") }),
    ]
    const pcm = await samplesOf((await exportEpisode(chain, { noOverlap: true })).blob)
    expect(peakOf(pcm)).toBe(quantisePcm16(LEVEL.a1!))
    // a1 [0, 1.5) → a2 pushed to 1.5 [1.5, 2) → a3's own cue (2) now fits.
    expect(pcm[Math.round(1.5 * TARGET_RATE)]).toBe(quantisePcm16(LEVEL.a2!))
    expect(pcm[2 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a3!))
  })

  it("promises the length the unsynced file then has", async () => {
    // The estimate is what someone reads before waiting for a 300 MB download,
    // so it has to describe the file they get — it reads each take's own
    // duration off the attachment rather than assuming the cue.
    const estimate = estimateEpisodeExport(OVERRUNNING_EPISODE, SETTINGS, undefined, { noOverlap: true })
    const result = await exportEpisode(OVERRUNNING_EPISODE, { noOverlap: true })
    expect(estimate.durationSec).toBe(2.5 + LENGTH_SEC.a2! + TRACK_TAIL_PAD_SEC)
    expect(estimate.bytes).toBe(result.blob.size)
    // The synced estimate still answers for the synced file.
    expect(estimateEpisodeExport(OVERRUNNING_EPISODE, SETTINGS).durationSec).toBe(3 + TRACK_TAIL_PAD_SEC)
  })
})

describe("full-episode export: one clip shared across characters", () => {
  // "Voice together" synthesises several lines as ONE clip and attaches it to
  // every cell it covers under the same id with no slice yet, so each cell
  // plays the whole thing. Cast two of those cells to different characters and
  // the mix used to lay the clip down once per character.
  const shared = [
    cell({ id: "c1", startTime: 1, endTime: 2, selectedAudioId: "a1", attachments: take("a1") }),
    cell({ id: "c2", startTime: 2, endTime: 3, selectedAudioId: "a1", attachments: take("a1") }),
  ]

  it("lays it down once, not once per character", async () => {
    const result = await exportEpisode(shared)
    expect(result.clips).toBe(1)
    const pcm = await samplesOf(result.blob)
    // The two copies used to overlap on [2 s, 2.5 s) and sum to twice the level.
    expect(peakOf(pcm)).toBe(quantisePcm16(LEVEL.a1!))
    expect(pcm[1 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a1!))
  })

  it("starts it at the earliest cue it covers and decodes it once", async () => {
    await exportEpisode(shared)
    expect(decoded).toEqual(["a1"])
    const pcm = await samplesOf((await exportEpisode(shared)).blob)
    expect(pcm[Math.round(0.9 * TARGET_RATE)]).toBe(0)
    expect(pcm[1 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a1!))
  })

  it("still keeps two cells playing DIFFERENT slices of one clip apart", async () => {
    // The other half of the rule: an imported media file is attached to many
    // cues under one id with a different window each, and those are genuinely
    // different audio. Collapsing them would export one cue's slice for all.
    const sliced = [
      cell({
        id: "c1", startTime: 1, endTime: 2, selectedAudioId: "a1",
        attachments: take("a1", { trimStartMs: 0, trimEndMs: 500 }),
      }),
      cell({
        id: "c2", startTime: 5, endTime: 6, selectedAudioId: "a1",
        attachments: take("a1", { trimStartMs: 500, trimEndMs: 1000 }),
      }),
    ]
    const result = await exportEpisode(sliced)
    expect(result.clips).toBe(2)
    const pcm = await samplesOf(result.blob)
    expect(pcm[1 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a1!))
    // A head-trimmed take sounds at its cue PLUS its head trim — the slice
    // starts half a second into the clip, so it starts half a second into the
    // cue (`targetChipGeom`), which is where the timeline plays it.
    expect(pcm[5 * TARGET_RATE]).toBe(0)
    expect(pcm[Math.round(5.5 * TARGET_RATE)]).toBe(quantisePcm16(LEVEL.a1!))
  })
})

describe("full-episode export: a stale upload selection beside a newer generated take", () => {
  // AQU-2148's fall-through, pinned end to end on the deliverable the client
  // actually downloads. The LOTE shape: an uploaded take on the first few
  // cells, removed and re-voiced, with the new clip in the generatedVoice
  // slot and `selectedAudioId` still naming the take that is gone.
  const recast = [
    cell({
      id: "c1", startTime: 1, endTime: 2,
      selectedAudioId: "a-gone",
      selectedGeneratedVoiceAudioId: "a2",
      attachments: { ...take("a2", { slot: "generatedVoice" }) },
    }),
    cell({ id: "c2", startTime: 3, endTime: 4, selectedAudioId: "a3", attachments: take("a3") }),
  ]

  it("exports the take that sounds, not the dead pointer", async () => {
    const result = await exportEpisode(recast, { noOverlap: true })
    expect(result.clips).toBe(2)
    expect(decoded).toEqual(["a2", "a3"])
    const pcm = await samplesOf(result.blob)
    expect(pcm[1 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a2!))
    expect(pcm[3 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a3!))
  })

  it("does not silence the line just because the removal was flagged, not deleted", async () => {
    const flagged = [
      cell({
        id: "c1", startTime: 1, endTime: 2,
        selectedAudioId: "a-gone",
        selectedGeneratedVoiceAudioId: "a2",
        attachments: {
          "a-gone": { url: "frontier-audio://a-gone.wav", type: "audio/wav", isDeleted: true },
          ...take("a2", { slot: "generatedVoice" }),
        },
      }),
    ]
    const result = await exportEpisode(flagged, { noOverlap: true })
    expect(decoded).toEqual(["a2"])
    const pcm = await samplesOf(result.blob)
    expect(pcm[1 * TARGET_RATE]).toBe(quantisePcm16(LEVEL.a2!))
  })
})

describe("sequenceWithoutOverlap", () => {
  it("orders by cue, then by document position", () => {
    // Two lines on the same cue must not be laid down in whichever order the
    // character grouping happened to reach them.
    const out = sequenceWithoutOverlap([
      { startSec: 1, lengthSec: 1, documentIndex: 7 },
      { startSec: 1, lengthSec: 1, documentIndex: 2 },
    ])
    expect(out.map((c) => c.documentIndex)).toEqual([2, 7])
    expect(out.map((c) => c.startSec)).toEqual([1, 2])
  })

  it("leaves a list that never collides exactly as it was", () => {
    const clips = [{ startSec: 0, lengthSec: 1 }, { startSec: 4, lengthSec: 1 }]
    expect(sequenceWithoutOverlap(clips).map((c) => c.startSec)).toEqual([0, 4])
  })

  it("is empty for an empty list", () => {
    expect(sequenceWithoutOverlap([])).toEqual([])
  })
})

describe("mergeSharedClips", () => {
  const clip = (over: Partial<Parameters<typeof mergeSharedClips>[0][number]>) => ({
    cellId: "c", audioId: "a1", url: "frontier-audio://a1.wav",
    startSec: 1, endSec: 2, documentIndex: 0, ...over,
  })

  it("keeps the earliest start and the latest cue end", () => {
    const out = mergeSharedClips([
      clip({ cellId: "c2", startSec: 5, endSec: 6, documentIndex: 4 }),
      clip({ cellId: "c1", startSec: 1, endSec: 2, documentIndex: 1 }),
    ])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ startSec: 1, endSec: 6, documentIndex: 1 })
  })

  it("treats an untimed copy as no opinion about where the clip starts", () => {
    const out = mergeSharedClips([clip({ startSec: 3 }), clip({ startSec: null })])
    expect(out).toHaveLength(1)
    expect(out[0]!.startSec).toBe(3)
  })

  it("does not merge clips that are plainly different audio", () => {
    const out = mergeSharedClips([clip({}), clip({ audioId: "a2", url: "frontier-audio://a2.wav" })])
    expect(out).toHaveLength(2)
  })
})
