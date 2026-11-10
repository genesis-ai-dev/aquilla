// AQU-2488: what the list holds beyond "what plays when" (that is
// list.proof.test.ts): the tracks asked for (E4), the lines asked for (E7),
// approvals, characters, and the line numbers files are named by.

import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { asHeardTracks, asHeardTracksFromCells, buildAsHeardList, exportTimingOf, unapprovedLineIds } from "./list"
import { MAIN, MUSIC, VOICE2, bookLine, timedLine, withCutTake, withTake } from "./test-lines"

const book = () => [
  withTake(bookLine("v1", { context: "GEN 1:1" }), { ms: 2000, approvals: 2 }),
  withTake(bookLine("v2", { context: "GEN 1:2" }), { ms: 3000, approvals: 0 }),
  bookLine("v3", { context: "GEN 1:3", translated: "Nobody has read this one." }),
  withTake(withTake(bookLine("v4", { context: "GEN 1:4" }), { ms: 1000, approvals: 1 }), { ms: 1500, slot: VOICE2.slot, approvals: 0 }),
]

describe("buildAsHeardList", () => {
  it("names the two timings the way the file's Timing control stores them", () => {
    expect(exportTimingOf("audioFirst")).toBe("recordings")
    expect(exportTimingOf("dubbing")).toBe("source")
    expect(exportTimingOf(undefined)).toBe("source")
  })

  it("E4: only the tracks asked for are written, laid out as the whole file plays", () => {
    const all = buildAsHeardList({ cells: book(), timing: "recordings", tracks: [MAIN, VOICE2] })
    expect(all.clips.map((c) => [c.cellId, c.trackId, c.startSec])).toEqual([
      ["v1", MAIN.id, 0], ["v2", MAIN.id, 2], ["v4", MAIN.id, 5], ["v4", VOICE2.id, 5],
    ])
    // AQU-2488 (review finding 6, Nov 9): the second voice alone sits where
    // the whole file has it and lasts as long. Leaving a track out never
    // moves what remains (muting it in Play moves nothing): "nothing to play"
    // is asked of every track that holds sound, not of the ones ticked.
    const voice2 = buildAsHeardList({ cells: book(), timing: "recordings", tracks: [MAIN, VOICE2], exportSlots: new Set([VOICE2.slot]) })
    expect(voice2.clips.map((c) => [c.cellId, c.trackId, c.startSec, c.endSec])).toEqual([["v4", VOICE2.id, 5, 6.5]])
    expect(voice2.totalSec).toBe(all.totalSec)
    expect(voice2.lines.map((l) => [l.cellId, l.state])).toEqual([["v1", "silent"], ["v2", "silent"], ["v3", "left-out"], ["v4", "plays"]])
    // Kept as silence too, it sits where the whole file has it.
    const inPlace = buildAsHeardList({ cells: book(), timing: "recordings", tracks: [MAIN, VOICE2], exportSlots: new Set([VOICE2.slot]), keepSilentLines: true })
    const wholeInPlace = buildAsHeardList({ cells: book(), timing: "recordings", tracks: [MAIN, VOICE2], keepSilentLines: true })
    expect(inPlace.clips[0].startSec).toBe(wholeInPlace.clips.find((c) => c.trackId === VOICE2.id)!.startSec)
    expect(inPlace.totalSec).toBe(wholeInPlace.totalSec)
  })

  it("E4 following the source: a part starts where it does with every track, whichever are ticked", () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 1000 }),
      withTake(withTake(timedLine("b", 4, 6), { ms: 1000 }), { ms: 3000, slot: MUSIC.slot, offsetMs: -1000 }),
      withTake(timedLine("c", 6, 8), { ms: 1000, slot: VOICE2.slot }),
    ]
    const tracks = [MAIN, VOICE2, MUSIC]
    const lineIds = new Set(["b", "c"])
    const every = buildAsHeardList({ cells, timing: "source", tracks, lineIds })
    const voices = buildAsHeardList({ cells, timing: "source", tracks, lineIds, exportSlots: new Set([MAIN.slot, VOICE2.slot]) })
    expect(every.originSec).toBe(3)
    expect(voices.originSec).toBe(3)
    expect(voices.totalSec).toBe(every.totalSec)
  })

  it("E7: some lines of a file following the recordings start at 0:00 and close up", () => {
    const list = buildAsHeardList({ cells: book(), timing: "recordings", tracks: [MAIN, VOICE2], lineIds: new Set(["v2", "v4"]) })
    expect(list.clips.map((c) => [c.cellId, c.trackId, c.startSec])).toEqual([
      ["v2", MAIN.id, 0], ["v4", MAIN.id, 3], ["v4", VOICE2.id, 3],
    ])
    expect(list.lines.map((l) => [l.cellId, l.state])).toEqual([
      ["v1", "not-asked"], ["v2", "plays"], ["v3", "not-asked"], ["v4", "plays"],
    ])
    expect(list.totalSec).toBe(4.5)
  })

  it("only approved recordings: a take short of approval keeps its place and is marked withheld", () => {
    const list = buildAsHeardList({ cells: book(), timing: "recordings", tracks: [MAIN, VOICE2], onlyApproved: true, approvalsNeeded: 1 })
    expect(list.clips.map((c) => [c.cellId, c.trackId, c.approved, c.withheld ?? false, c.startSec])).toEqual([
      ["v1", MAIN.id, true, false, 0], ["v2", MAIN.id, false, true, 2], ["v4", MAIN.id, true, false, 5], ["v4", VOICE2.id, false, true, 5],
    ])
    // The timing holds: the withheld line keeps its length.
    expect(list.lines.find((l) => l.cellId === "v2")).toMatchObject({ state: "plays", startSec: 2, endSec: 5 })
    // Each piece of a cut take is approved on its own.
    const cut = [withCutTake(bookLine("v1"), 4000, [{ trimStartMs: 0, trimEndMs: 2000, approvals: 1 }, { trimStartMs: 2000, trimEndMs: 4000, approvals: 0 }])]
    const pieces = buildAsHeardList({ cells: cut, timing: "recordings", tracks: [MAIN], onlyApproved: true })
    expect(pieces.clips.map((c) => [c.piece, c.withheld ?? false])).toEqual([[1, false], [2, true]])
  })

  it("the warning counts only the tracks being exported", () => {
    const every = buildAsHeardList({ cells: book(), timing: "recordings", tracks: [MAIN, VOICE2], approvalsNeeded: 1 })
    expect(unapprovedLineIds(every)).toEqual(["v2", "v4"])
    const mainOnly = buildAsHeardList({ cells: book(), timing: "recordings", tracks: [MAIN, VOICE2], approvalsNeeded: 1, exportSlots: new Set([MAIN.slot]) })
    expect(unapprovedLineIds(mainOnly)).toEqual(["v2"])
  })

  it("a line's number does not change when another line is hidden", () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 1000 }),
      withTake(timedLine("b", 2, 4), { ms: 1000 }),
      withTake(timedLine("c", 4, 6), { ms: 1000 }),
    ]
    const before = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    const hidden = cells.map((c) => (c.id === "b" ? ({ ...c, hidden: true } as CellData) : c))
    const after = buildAsHeardList({ cells: hidden, timing: "source", tracks: [MAIN] })
    expect(before.clips.map((c) => [c.cellId, c.lineNumber])).toEqual([["a", 1], ["b", 2], ["c", 3]])
    expect(after.clips.map((c) => [c.cellId, c.lineNumber])).toEqual([["a", 1], ["c", 3]])
    // The organization's export takes hidden lines too.
    const taken = buildAsHeardList({ cells: hidden, timing: "source", tracks: [MAIN], includeHiddenLines: true })
    expect(taken.clips.map((c) => c.cellId)).toEqual(["a", "b", "c"])
  })

  it("a hidden line following the recordings is stepped over, as in Play", () => {
    const cells = book().map((c) => (c.id === "v2" ? ({ ...c, hidden: true } as CellData) : c))
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN, VOICE2] })
    expect(list.clips.map((c) => [c.cellId, c.startSec])).toEqual([["v1", 0], ["v4", 2], ["v4", 2]])
    expect(list.lines.find((l) => l.cellId === "v2")?.state).toBe("hidden")
  })

  it("carries each line's reference and character, and each take's volume, fades and name", () => {
    const cells = [withTake(bookLine("v1", { context: "GEN 1:1" }), { ms: 2000, gainDb: -3, fadeInMs: 100, fadeOutMs: 250, label: "Take 3" })]
    const list = buildAsHeardList({
      cells, timing: "recordings", tracks: [MAIN],
      characterOf: () => ({ key: "moses", name: "موسى" }),
    })
    expect(list.clips[0]).toMatchObject({ gainDb: -3, fadeInMs: 100, fadeOutMs: 250, label: "Take 3", character: { name: "موسى" }, openEnd: true })
    expect(list.lines[0]).toMatchObject({ reference: "GEN 1:1", character: { name: "موسى" } })
  })
})

describe("the file's tracks", () => {
  it("reads them off the timeline: the main one first, layers marked", () => {
    expect(
      asHeardTracks([
        { id: "source-audio", kind: "source-audio", name: "Source" },
        { id: "target-audio", kind: "target-audio", name: "Arabic" },
        { id: "trk-music", kind: "audio", name: "Music", setsLineLengths: false },
        { id: "trk-voice2", kind: "audio", name: "Voices 2" },
        { id: "fld", kind: "folder", name: "Folder" },
      ]),
    ).toEqual([{ ...MAIN, name: "Arabic" }, MUSIC, VOICE2])
  })

  it("…or, with no timeline to read, off the lines' own takes", () => {
    const cells = [withTake(withTake(bookLine("v1"), { ms: 1000 }), { ms: 1000, slot: "trk-x" })]
    expect(asHeardTracksFromCells(cells).map((t) => [t.slot, t.layer])).toEqual([["recording", false], ["trk-x", false]])
  })
})
