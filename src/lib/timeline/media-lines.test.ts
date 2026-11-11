// AQU-2503 (Sam, Nov 9): a hidden line is gone from the media side, for
// everyone. These are the pieces of the workspace's one filter.
import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { leadHiddenLines, textTracksWithoutHidden, timelineBarLines, withoutHiddenLines } from "./media-lines"

const line = (id: string, hidden = false): CellData =>
  ({ id, fileId: "f1", original: id, translated: "", ...(hidden ? { hidden: true } : {}) }) as unknown as CellData

describe("withoutHiddenLines", () => {
  it("leaves every hidden line out", () => {
    expect(withoutHiddenLines([line("a"), line("b", true), line("c")]).map((c) => c.id)).toEqual(["a", "c"])
  })

  it("is the same array when nothing is hidden, so the memos after it keep their identity", () => {
    const cells = [line("a"), line("b")]
    expect(withoutHiddenLines(cells)).toBe(cells)
  })

  it("asks nothing about who is looking: the same lines for a contributor and a lead", () => {
    // It takes the lines and nothing else; there is no role or preference to pass.
    expect(withoutHiddenLines.length).toBe(1)
  })
})

describe("textTracksWithoutHidden — caption tracks read from other files", () => {
  it("leaves those files' hidden cells out", () => {
    const tracks = { f2: [line("x"), line("y", true)], f3: [line("z")] }
    const out = textTracksWithoutHidden(tracks)
    expect(out.f2.map((c) => c.id)).toEqual(["x"])
    expect(out.f3).toBe(tracks.f3)
  })

  it("is the same object when nothing is hidden", () => {
    const tracks = { f2: [line("x")] }
    expect(textTracksWithoutHidden(tracks)).toBe(tracks)
  })
})

describe("timelineBarLines — the bottom strip's lines", () => {
  it("is the plain lines without the hidden ones when the timeline shows the whole file", () => {
    const all = [line("a"), line("b", true), line("c")]
    const plain = withoutHiddenLines(all)
    const merged = plain.map((c) => ({ ...c }))
    expect(timelineBarLines({ timelineCells: merged, mergedLines: merged, plainLines: plain }).map((c) => c.id)).toEqual(["a", "c"])
  })

  it("is the timeline's own lines, by id, on a book's chapter", () => {
    const plain = [line("a"), line("c"), line("d")]
    const chapter = [{ ...line("c") }]
    expect(timelineBarLines({ timelineCells: chapter, mergedLines: plain, plainLines: plain }).map((c) => c.id)).toEqual(["c"])
  })
})

describe("leadHiddenLines — the lead's markers (drawing 6)", () => {
  const lines = [line("a"), line("b", true), line("c")]

  it("a contributor gets none, whatever the preference says", () => {
    expect(leadHiddenLines({ showHidden: true, mayHide: false, lines })).toEqual([])
    expect(leadHiddenLines({ showHidden: false, mayHide: false, lines })).toEqual([])
  })

  it("a lead with Show hidden cells off gets none", () => {
    expect(leadHiddenLines({ showHidden: false, mayHide: true, lines })).toEqual([])
  })

  it("a lead with Show hidden cells on gets the hidden lines, and only those", () => {
    expect(leadHiddenLines({ showHidden: true, mayHide: true, lines }).map((c) => c.id)).toEqual(["b"])
  })
})

// Review (Nov 10), finding 3: the bulk audio actions count and run over the
// lines the one filter leaves (pinned in ProjectWorkspace.hiddenLines.test.ts);
// with the real planners, a hidden line is no work.
describe("the bulk audio actions over withoutHiddenLines", () => {
  const recorded = (id: string, hidden = false) => {
    const audioId = `audio-${id}-1700000000-take.webm`
    return {
      ...line(id, hidden),
      selectedAudioId: audioId,
      attachments: { [audioId]: { url: `frontier-audio://${audioId}`, type: "audio", slot: "recording" } },
      audioTimings: {},
    } as unknown as CellData
  }

  it("Transcribe all counts and runs one line, not the hidden one", async () => {
    const { needsTranscription } = await import("@/lib/audio/batch-audio")
    const cells = [recorded("a"), recorded("b", true)]
    expect(cells.filter(needsTranscription)).toHaveLength(2)
    expect(withoutHiddenLines(cells).filter(needsTranscription).map((c) => c.id)).toEqual(["a"])
  })

  it("Change voice for all plans no hidden line", async () => {
    const { planChangeVoiceAll } = await import("@/lib/audio/change-voice-batch")
    const cells = [recorded("a"), recorded("b", true)]
    const all = planChangeVoiceAll(cells, undefined)
    const visible = planChangeVoiceAll(withoutHiddenLines(cells), undefined)
    const counted = (p: typeof all) => p.targets.length + Object.values(p.skipped).reduce((n, k) => n + k, 0)
    expect(counted(all)).toBe(2)
    expect(counted(visible)).toBe(1)
  })
})
