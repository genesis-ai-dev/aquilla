// AQU-2503 (Sam, Nov 9): a hidden line is gone from the media side, for
// everyone. These are the pieces of the workspace's one filter.
import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { leadHiddenLines, linesGoneIn, textTracksWithoutHidden, timelineBarLines, withoutHiddenLines } from "./media-lines"
import { CellStore } from "@/hooks/useActiveCellStore"
import { mergeCellsDelta } from "@/lib/sync/cells-cache"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { createLiveApplier, type AppliedEventFrame } from "@/lib/sync/live-apply"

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

// AQU-2503 (third review, Nov 10): what playback is told whenever the lines
// change, run against the real cell store the workspace hands it — the store
// every view keeps, so a change made in the Text view reaches a Play all run.
describe("linesGoneIn — which lines are gone from their file, as playback asks", () => {
  const sourceRow = (cellId: string, sequenceIndex: number, over: Partial<CellRow> = {}): CellRow => ({
    cellId, side: "source", targetLang: "", value: cellId, valueHtml: null, type: null, canonicalRef: null,
    anchorCellId: null, eventId: `source-${cellId}`, sourceEventId: null, lastEditor: "alice", lastEditAt: 1,
    validated: false, wordCount: 1, endorsementCount: 0, sequenceIndex, ...over,
  }) as CellRow
  const rows = () => [sourceRow("a", 0), sourceRow("b", 1), sourceRow("c", 2)]
  const loaded = () => {
    const store = new CellStore()
    store.reset("p", "f1")
    store.replaceRows(rows(), { full: true })
    return store
  }
  const of = (id: string, fileId = "f1") => ({ id, fileId })

  it("a line of the open file is not gone; a hidden one is, and is not once shown again", () => {
    const store = loaded()
    const gone = linesGoneIn(store, new Set())
    expect(gone(of("b"))).toBe(false)
    store.applyOptimisticCellHidden("b", true)
    expect(gone(of("b"))).toBe(true)
    store.applyOptimisticCellHidden("b", false)
    expect(gone(of("b"))).toBe(false)
  })

  it("a line removed here is gone", () => {
    const store = loaded()
    const gone = linesGoneIn(store, new Set())
    store.applyOptimisticSourceRemove("b")
    expect(gone(of("b"))).toBe(true)
    expect(gone(of("a"))).toBe(false)
  })

  // Fifth review (Nov 10), finding 1: a collaborator's removal reaches the
  // store by the two paths production runs, and neither records it as
  // removed (`wasRemoved` stays false); the line is gone because the open
  // file no longer holds it.
  it("a line a collaborator removes is gone, through a live frame and through a refetch delta", () => {
    const store = loaded()
    const gone = linesGoneIn(store, new Set())
    // A live frame carrying the cell's rows: none (live-apply).
    createLiveApplier({ store, revalidateCell: () => {} }).apply({
      t: "event.applied", id: "ev-1", kind: "source.cell.delete", project: "p", file: "f1", cell: "b", by: "bob", serverSeq: 7, rows: [],
    } as unknown as AppliedEventFrame)
    expect(store.wasRemoved("b")).toBe(false)
    expect(gone(of("b"))).toBe(true)
    // A refetch delta naming the cell, with no rows for it (useActiveCellStore's delta path).
    const deltaStartSeq = store.getWriteSeq()
    const merged = mergeCellsDelta(store.toRows(), ["c"], [])
    store.replaceRows(store.mergeProtectedRows(merged, deltaStartSeq).rows, { changedCellIds: ["c"] })
    expect(store.wasRemoved("c")).toBe(false)
    expect(gone(of("c"))).toBe(true)
    expect(gone(of("a"))).toBe(false)
  })

  // Fourth review (Nov 10), finding 2: a full re-read paints page by page.
  // After its first page the store names the file but holds only that page,
  // and a line not read yet reads as gone — which is why the workspace
  // publishes nothing while the file is read (ProjectWorkspace.hiddenLines.test.ts).
  it("a line not read yet, while the file streams in page by page, reads as gone, so nothing is published then", () => {
    const store = loaded()
    const gone = linesGoneIn(store, new Set())
    store.reset("p", "f1")
    store.replaceRows([sourceRow("a", 0)], { full: true })
    expect(store.getLoadedRowsFileId()).toBe("f1")
    expect(gone(of("c"))).toBe(true)
    store.replaceRows(rows(), { full: true })
    expect(gone(of("c"))).toBe(false)
  })

  it("while the file is being read again nothing can be told, so nothing is gone", () => {
    const store = loaded()
    const gone = linesGoneIn(store, new Set())
    store.reset("p", "f1")
    expect(gone(of("a"))).toBe(false)
  })

  it("another file's lines are never gone, and a line whose file is not known is gone only if hidden or removed", () => {
    const store = loaded()
    const gone = linesGoneIn(store, new Set())
    expect(gone(of("x", "f2"))).toBe(false)
    expect(gone({ id: "x" })).toBe(false)
    store.applyOptimisticCellHidden("a", true)
    expect(gone({ id: "a" })).toBe(true)
  })

  it("a cue file's heard line hidden there is gone", () => {
    const gone = linesGoneIn(loaded(), new Set(["h2"]))
    expect(gone(of("h2", "cue"))).toBe(true)
    expect(gone(of("h1", "cue"))).toBe(false)
  })
})
