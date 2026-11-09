// AQU-965: which takes an audio export would ship, and the count the Export
// dialog shows before anything is written.
//
// AQU-2488 (Sam, Nov 9): what "only approved" DOES is no longer decided here
// by marking cells. The list every audio export is written from marks a take
// short of approval as withheld; the last block holds that against the same
// lines.
import { describe, it, expect } from "vitest"
import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import { shippingDubTakes, unvalidatedAudioLineIds } from "./audio-validation-scope"
import { buildAsHeardList, unapprovedLineIds, type AsHeardTrack } from "./as-heard/list"
import { MAIN } from "./as-heard/test-lines"

function cell(over: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f", original: "", translated: "", context: "", group: "",
    type: "verse", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
  }
}

const take = (over: Partial<CodexCellAttachment> = {}): CodexCellAttachment => ({
  url: "frontier-audio://a.wav",
  type: "audio/wav",
  slot: "recording",
  ...over,
})

/** A line with one recorded take on the default track, carrying `votes`. */
const line = (id: string, votes: number, over: Partial<CellData> = {}): CellData =>
  cell({
    id,
    selectedAudioId: `a-${id}`,
    attachments: { [`a-${id}`]: take({ url: `frontier-audio://a-${id}.wav`, validatorCount: votes }) },
    ...over,
  })

describe("shippingDubTakes", () => {
  it("takes the selected take of every track, default and added", () => {
    const c = line("v1", 1, {
      selectedBySlot: { recording: "a-v1", "track-es": "a-es" },
      attachments: {
        "a-v1": take({ url: "frontier-audio://a-v1.wav", validatorCount: 1 }),
        "a-es": take({ url: "frontier-audio://a-es.wav", slot: "track-es", validatorCount: 0 }),
      },
    })
    expect(shippingDubTakes(c).map((t) => t.audioId).sort()).toEqual(["a-es", "a-v1"])
  })

  it("leaves out imported programme audio, which is not somebody's take", () => {
    const c = cell({
      id: "m1",
      selectedAudioId: "src-1",
      attachments: { "src-1": take({ url: "frontier-audio://src-1.wav", role: "source" }) },
    })
    expect(shippingDubTakes(c)).toEqual([])
  })

  it("leaves out a selected take with no url — no export would write it", () => {
    const c = cell({
      id: "v1",
      selectedAudioId: "a-v1",
      attachments: { "a-v1": take({ url: "" }) },
    })
    expect(shippingDubTakes(c)).toEqual([])
  })

  it("reads the generated voice only when no recording is selected", () => {
    const c = cell({
      id: "v1",
      selectedGeneratedVoiceAudioId: "g-1",
      attachments: { "g-1": take({ url: "frontier-audio://g-1.wav", slot: "generatedVoice", voiceId: "v" }) },
    })
    expect(shippingDubTakes(c).map((t) => t.audioId)).toEqual(["g-1"])
  })
})

describe("unvalidatedAudioLineIds", () => {
  it("counts a line whose shipping take is short of the project's threshold", () => {
    const cells = [line("v1", 2), line("v2", 1), line("v3", 0)]
    expect(unvalidatedAudioLineIds(cells, 2)).toEqual(["v2", "v3"])
    expect(unvalidatedAudioLineIds(cells, 1)).toEqual(["v3"])
  })

  it("counts a validated line whose SECOND track is unvalidated", () => {
    // The gutter reads the weakest take, because two tracks sound together.
    const c = line("v1", 3, {
      selectedBySlot: { recording: "a-v1", "track-es": "a-es" },
      attachments: {
        "a-v1": take({ url: "frontier-audio://a-v1.wav", validatorCount: 3 }),
        "a-es": take({ url: "frontier-audio://a-es.wav", slot: "track-es", validatorCount: 0 }),
      },
    })
    expect(unvalidatedAudioLineIds([c], 1)).toEqual(["v1"])
  })

  it("does not count a line with nothing recorded — it ships no audio", () => {
    expect(unvalidatedAudioLineIds([cell({ id: "v1" }), line("v2", 1)], 1)).toEqual([])
  })

  it("applies the one-vote floor a threshold of zero still implies", () => {
    expect(unvalidatedAudioLineIds([line("v1", 0)], 0)).toEqual(["v1"])
  })
})

describe("only approved recordings, in the list every export is written from", () => {
  const ES: AsHeardTrack = { id: "track-es", slot: "track-es", name: "Spanish", layer: false }
  /** A line of a book with a one-second take, `votes` approvals. */
  const recorded = (id: string, votes: number, over: Partial<CellData> = {}): CellData =>
    cell({
      id,
      selectedAudioId: `a-${id}`,
      attachments: { [`a-${id}`]: take({ url: `frontier-audio://a-${id}.wav`, durationMs: 1000, validatorCount: votes }) },
      ...over,
    })
  const withheldIds = (cells: CellData[], needed: number, tracks: AsHeardTrack[] = [MAIN]): string[] =>
    buildAsHeardList({ cells, timing: "recordings", tracks, onlyApproved: true, approvalsNeeded: needed })
      .clips.filter((c) => c.withheld).map((c) => c.audioId)

  it("withholds nothing unless asked — today's exports are untouched", () => {
    const list = buildAsHeardList({ cells: [recorded("v1", 0), recorded("v2", 1)], timing: "recordings", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.audioId, c.approved, c.withheld ?? false])).toEqual([["a-v1", false, false], ["a-v2", true, false]])
  })

  it("withholds nothing when every take is approved", () => {
    expect(withheldIds([recorded("v1", 1), recorded("v2", 2)], 1)).toEqual([])
  })

  it("withholds only the takes short of the threshold", () => {
    expect(withheldIds([recorded("v1", 2), recorded("v2", 0)], 2)).toEqual(["a-v2"])
  })

  it("withholds the unapproved track of a line and leaves its approved one", () => {
    const c = recorded("v1", 2, {
      selectedBySlot: { recording: "a-v1", "track-es": "a-es" },
      attachments: {
        "a-v1": take({ url: "frontier-audio://a-v1.wav", durationMs: 1000, validatorCount: 2 }),
        "a-es": take({ url: "frontier-audio://a-es.wav", slot: "track-es", durationMs: 1000, validatorCount: 0 }),
      },
    })
    expect(withheldIds([c], 1, [MAIN, ES])).toEqual(["a-es"])
  })

  it("keeps the withheld take's place and its audible length, so the timing holds", () => {
    const c = recorded("v1", 0, {
      attachments: {
        "a-v1": take({ url: "frontier-audio://a-v1.wav", validatorCount: 0, durationMs: 1500, trimStartMs: 250, trimEndMs: 1000 }),
      },
    })
    const list = buildAsHeardList({ cells: [c, recorded("v2", 1)], timing: "recordings", tracks: [MAIN], onlyApproved: true })
    expect(list.clips[0]).toMatchObject({ audioId: "a-v1", withheld: true, startSec: 0, endSec: 0.75, window: { start: 0.25, end: 1 } })
    // The approved line after it starts where it always did.
    expect(list.clips[1]).toMatchObject({ audioId: "a-v2", startSec: 0.75 })
  })

  it("leaves the imported original alone, however few votes it carries", () => {
    // A section of an imported recording nobody has dubbed: with the original
    // asked for it is in the export, and "only approved" never takes it out —
    // nobody approves the original.
    const SOURCE_ID = "audio-f-1690000000-source.mp3"
    const section = cell({
      id: "m1", medium: "media", startTime: 0, endTime: 2,
      selectedAudioId: SOURCE_ID,
      attachments: { [SOURCE_ID]: take({ url: `frontier-audio://${SOURCE_ID}`, role: "source" }) },
    } as Partial<CellData>)
    const list = buildAsHeardList({ cells: [section], timing: "recordings", tracks: [MAIN], includeOriginal: true, onlyApproved: true })
    expect(list.clips.map((c) => [c.original ?? false, c.approved, c.withheld ?? false])).toEqual([[true, null, false]])
    expect(unapprovedLineIds(list)).toEqual([])
  })

  it("counts the same lines the dialog's warning does, on the tracks being exported", () => {
    const cells = [recorded("v1", 2), recorded("v2", 1), recorded("v3", 0)]
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN], approvalsNeeded: 2 })
    expect(unapprovedLineIds(list)).toEqual(unvalidatedAudioLineIds(cells, 2))
  })
})
