// AQU-2503 (Sam, Nov 9): a hidden line is gone from the media side, for
// everyone. These are the pieces of the workspace's one filter.
import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { leadHiddenLines, linesGoneIn, startLineFor, textTracksWithoutHidden, timelineBarLines, withoutHiddenLines } from "./media-lines"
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
    expect(cells.filter((c) => needsTranscription(c))).toHaveLength(2)
    expect(withoutHiddenLines(cells).filter((c) => needsTranscription(c)).map((c) => c.id)).toEqual(["a"])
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
describe("linesGoneIn — which lines are gone from their file, as playback is told", () => {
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
  /** What the workspace tells, with f1 open. */
  const told = (store: CellStore, heardHidden: ReadonlySet<string> = new Set(), heardFileId: string | null = null) =>
    linesGoneIn(store, { openFileId: "f1", heardHidden, heardFileId })
  const gone = (store: CellStore, heardHidden?: ReadonlySet<string>, heardFileId?: string | null) => {
    const answer = told(store, heardHidden, heardFileId)
    expect(answer, "the store holds the open file, so it is told").not.toBeNull()
    return answer!.isGone
  }

  it("a line of the open file is not gone; a hidden one is, and is not once shown again", () => {
    const store = loaded()
    expect(gone(store)(of("b"))).toBe(false)
    store.applyOptimisticCellHidden("b", true)
    expect(gone(store)(of("b"))).toBe(true)
    store.applyOptimisticCellHidden("b", false)
    expect(gone(store)(of("b"))).toBe(false)
  })

  it("a line removed here is gone", () => {
    const store = loaded()
    store.applyOptimisticSourceRemove("b")
    expect(gone(store)(of("b"))).toBe(true)
    expect(gone(store)(of("a"))).toBe(false)
  })

  // Fifth review (Nov 10), finding 1: a collaborator's removal reaches the
  // store by the two paths production runs, and neither records it as
  // removed (`wasRemoved` stays false); the line is gone because the open
  // file no longer holds it.
  it("a line a collaborator removes is gone, through a live frame and through a refetch delta", () => {
    const store = loaded()
    // A live frame carrying the cell's rows: none (live-apply).
    createLiveApplier({ store, revalidateCell: () => {} }).apply({
      t: "event.applied", id: "ev-1", kind: "source.cell.delete", project: "p", file: "f1", cell: "b", by: "bob", serverSeq: 7, rows: [],
    } as unknown as AppliedEventFrame)
    expect(store.wasRemoved("b")).toBe(false)
    expect(gone(store)(of("b"))).toBe(true)
    // A refetch delta naming the cell, with no rows for it (useActiveCellStore's delta path).
    const deltaStartSeq = store.getWriteSeq()
    const merged = mergeCellsDelta(store.toRows(), ["c"], [])
    store.replaceRows(store.mergeProtectedRows(merged, deltaStartSeq).rows, { changedCellIds: ["c"] })
    expect(store.wasRemoved("c")).toBe(false)
    expect(gone(store)(of("c"))).toBe(true)
    expect(gone(store)(of("a"))).toBe(false)
  })

  // Browser pass (Nov 10), 11b and 11d. A line is gone only when its file is
  // the one the store positively holds: pointed at it, with that file's rows.
  // Each step a store passes through when another file opens (as the store
  // hook does it: `setRuntime`, then `reset`, then the new file's rows) is
  // asked, with the other file open.
  it("while another file opens, nothing is told until the store holds it, and then nothing about the first file's lines", () => {
    const store = loaded()
    store.applyOptimisticCellHidden("b", true)
    const ask = () => linesGoneIn(store, { openFileId: "f2", heardHidden: new Set(), heardFileId: null })
    // Pointed at the new file, still holding the first file's rows (AQU-1442).
    store.setRuntime({ projectId: "p", fileId: "f2" } as never)
    expect(store.getLoadedRowsFileId()).toBe("f1")
    expect(ask()).toBeNull()
    // Emptied for the read.
    store.reset("p", "f2")
    expect(ask()).toBeNull()
    // The new file's rows.
    store.replaceRows([sourceRow("m1", 0), sourceRow("m2", 1)], { full: true })
    const answer = ask()!
    expect(answer.files).toEqual(["f2"])
    expect(answer.isGone(of("m1", "f2"))).toBe(false)
  })

  it("with another file open, nothing is told from a store still holding the first one", () => {
    expect(linesGoneIn(loaded(), { openFileId: "f2", heardHidden: new Set(), heardFileId: null })).toBeNull()
  })

  // The answer is taken once, where it is told; it never reads the store
  // again, so whatever the store passes through afterwards — the file read
  // again page by page, another file opened — changes nothing about it.
  it("is taken once: the store read again page by page, or holding another file, changes nothing it said", () => {
    const store = loaded()
    store.applyOptimisticCellHidden("b", true)
    const isGone = gone(store)
    store.reset("p", "f1")
    store.replaceRows([sourceRow("a", 0)], { full: true })
    expect(isGone(of("c"))).toBe(false)
    expect(isGone(of("b"))).toBe(true)
    store.reset("p", "f2")
    store.replaceRows([sourceRow("m1", 0)], { full: true })
    expect(isGone(of("a"))).toBe(false)
    expect(isGone(of("b"))).toBe(true)
  })

  it("is about the open file and its heard lines' file", () => {
    expect(told(loaded())!.files).toEqual(["f1"])
    expect(told(loaded(), new Set(), "cue")!.files).toEqual(["f1", "cue"])
  })

  it("another file's lines are never gone, and a line whose file is not known is gone only if hidden or removed", () => {
    const store = loaded()
    store.applyOptimisticCellHidden("a", true)
    store.applyOptimisticSourceRemove("c")
    const isGone = gone(store)
    expect(isGone(of("x", "f2"))).toBe(false)
    expect(isGone({ id: "x" })).toBe(false)
    expect(isGone({ id: "a" })).toBe(true)
    expect(isGone({ id: "c" })).toBe(true)
  })

  it("a cue file's heard line hidden there is gone", () => {
    const isGone = gone(loaded(), new Set(["h2"]), "cue")
    expect(isGone(of("h2", "cue"))).toBe(true)
    expect(isGone(of("h1", "cue"))).toBe(false)
  })
})

// Review (Nov 27), finding 7: the selected line hidden (by the person, or a
// collaborator) — Play started at the top of the file. It starts at the next
// line still shown after it, as the run moves on from a line hidden while it plays.
describe("where Play starts when the selected line is gone (startLineFor)", () => {
  const file = ["a", "b", "c", "d"].map((id) => ({ id }))
  const shown = (...ids: string[]) => ids.map((id) => ({ id }))
  it("the selected line itself while it is shown", () => {
    expect(startLineFor("b", file, shown("a", "b", "c", "d"))).toBe("b")
  })
  it("the next line shown after it when it is hidden or removed", () => {
    expect(startLineFor("b", file, shown("a", "d"))).toBe("d")
    expect(startLineFor("x", file, shown("a", "d"))).toBeNull()
  })
  it("none after it: none (Play starts as with nothing selected)", () => {
    expect(startLineFor("d", file, shown("a", "b"))).toBeNull()
    expect(startLineFor(null, file, shown("a"))).toBeNull()
  })
})
