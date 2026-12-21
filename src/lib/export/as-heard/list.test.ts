// AQU-2488: what the list holds beyond "what plays when" (that is
// list.proof.test.ts): the tracks asked for (E4), the lines asked for (E7),
// approvals, characters, and the line numbers files are named by.

import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { asHeardTracks, asHeardTracksFromCells, buildAsHeardList, exportTimingOf, splitAsHeardList, unapprovedLineIds } from "./list"
import { playedProgramme } from "@/lib/timeline/programme"
import { MAIN, MUSIC, VOICE2, bookLine, sectionLine, timedLine, withCutTake, withTake } from "./test-lines"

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
    // AQU-2503: the hidden line is not laid out, so the lines after it are
    // placed by the layout's own sums (to the microsecond here: a float's
    // last digit is not a moment).
    expect(list.clips.map((c) => [c.cellId, Math.round(c.startSec * 1e6) / 1e6])).toEqual([["v1", 0], ["v4", 2], ["v4", 2]])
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

// AQU-2488 (review finding 5, Nov 9): a recording shared by several lines
// belongs to all of them.
describe("a recording shared by several lines", () => {
  const CHAPTER = "frontier-audio://audio-range-1700000000-gen3.mp3"
  const timedChapter = (approvals: Record<string, number> = {}) =>
    [timedLine("v1", 0, 3), timedLine("v2", 3, 6), timedLine("v3", 6, 9)].map((c) =>
      withTake(c, { ms: 9000, url: CHAPTER, approvals: approvals[c.id] ?? 0 }))
  const bookChapter = (approvals: Record<string, number> = {}) =>
    ["v1", "v2", "v3"].map((id) => withTake(bookLine(id), { ms: 9000, url: CHAPTER, approvals: approvals[id] ?? 0 }))
  const shape = (l: ReturnType<typeof buildAsHeardList>) => l.clips.map((c) => [c.cellId, c.startSec, c.window.start, c.window.end, c.coversCellIds ?? [c.cellId]])

  it("following the source, some of its lines export the stretch of it their times cover", () => {
    const tail = buildAsHeardList({ cells: timedChapter(), timing: "source", tracks: [MAIN], lineIds: new Set(["v2", "v3"]) })
    expect(shape(tail)).toEqual([["v2", 0, 3, 9, ["v2", "v3"]]])
    expect(tail.originSec).toBe(3)
    expect(tail.lines.map((l) => [l.cellId, l.state, l.sharedWith ?? null])).toEqual([["v1", "not-asked", null], ["v2", "plays", null], ["v3", "shared", "v2"]])
    const middle = buildAsHeardList({ cells: timedChapter(), timing: "source", tracks: [MAIN], lineIds: new Set(["v2"]) })
    expect(shape(middle)).toEqual([["v2", 0, 3, 6, ["v2"]]])
    const head = buildAsHeardList({ cells: timedChapter(), timing: "source", tracks: [MAIN], lineIds: new Set(["v1"]) })
    expect(shape(head)).toEqual([["v1", 0, 0, 3, ["v1"]]])
    // Every line of it: the whole recording, once.
    const whole = buildAsHeardList({ cells: timedChapter(), timing: "source", tracks: [MAIN] })
    expect(shape(whole)).toEqual([["v1", 0, 0, 9, ["v1", "v2", "v3"]]])
  })

  it("following the recordings, where no clock says which stretch is whose, some of its lines export the whole recording once", () => {
    const list = buildAsHeardList({ cells: bookChapter(), timing: "recordings", tracks: [MAIN], lineIds: new Set(["v2", "v3"]) })
    expect(shape(list)).toEqual([["v2", 0, 0, 9, ["v2", "v3"]]])
    expect(list.lines.map((l) => [l.cellId, l.state, l.sharedWith ?? null])).toEqual([["v1", "not-asked", null], ["v2", "plays", null], ["v3", "shared", "v2"]])
    // One take of it (a line's own export).
    expect(shape(buildAsHeardList({ cells: bookChapter(), timing: "recordings", tracks: [MAIN], lineIds: new Set(["v3"]) }))).toEqual([["v3", 0, 0, 9, ["v3"]]])
  })

  it("only approved: it is in when every line of it being exported is approved, and the warning names the lines that are not", () => {
    for (const [timing, cellsOf] of [["source", timedChapter], ["recordings", bookChapter]] as const) {
      const notV1 = cellsOf({ v2: 1, v3: 1 })
      const whole = buildAsHeardList({ cells: notV1, timing, tracks: [MAIN], onlyApproved: true })
      expect(whole.clips.map((c) => [c.approved, c.withheld ?? false])).toEqual([[false, true]])
      expect(unapprovedLineIds(whole)).toEqual(["v1"])
      const tail = buildAsHeardList({ cells: notV1, timing, tracks: [MAIN], onlyApproved: true, lineIds: new Set(["v2", "v3"]) })
      expect(tail.clips.map((c) => [c.approved, c.withheld ?? false])).toEqual([[true, false]])
      expect(unapprovedLineIds(tail)).toEqual([])
      // Approved on its first verse alone, the copies on the others count too.
      const onlyV1 = buildAsHeardList({ cells: cellsOf({ v1: 1 }), timing, tracks: [MAIN], onlyApproved: true })
      expect(onlyV1.clips.map((c) => c.withheld ?? false)).toEqual([true])
      expect(unapprovedLineIds(onlyV1)).toEqual(["v2", "v3"])
    }
  })

  it("following the recordings, a line nobody recorded lasts as long as Play's stand-in for it", () => {
    // Play learns its reading pace from every line with a take, the copies of
    // the shared recording included; the export must not learn it from the
    // first verse alone.
    const words = ["In the beginning.", "And the earth was without form, and void; and darkness was upon the face of the deep.", "And God said, Let there be light: and there was light."]
    const read = (["v1", "v2", "v3"] as const).map((id, i) => withTake(bookLine(id, { translated: words[i] }), { ms: 9000, url: CHAPTER }))
    const more = ["v5", "v6"].map((id) => withTake(bookLine(id, { translated: "And God saw the light, that it was good." }), { ms: 3000 }))
    const cells = [...read, bookLine("v4", { translated: "And God divided the light from the darkness, and called the light Day." }), ...more]
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN], keepSilentLines: true })
    const v4 = list.lines.find((l) => l.cellId === "v4")!
    const inPlay = playedProgramme(cells, {})!.programme.byCellId.get("v4")!
    expect(v4.endSec! - v4.startSec!).toBeCloseTo(inPlay.slotLenSec, 6)
  })
})

// AQU-2488 (review finding 4, Nov 9): a Mix split at chapters is ONE mix, cut
// at the chapters: what runs across a boundary goes on in the next file.
describe("one mix, split at its chapters", () => {
  /** What sounds at `sec` of a list, as recording@position. */
  const soundingAt = (list: ReturnType<typeof buildAsHeardList>, sec: number) =>
    list.clips
      .filter((c) => c.startSec <= sec && sec < c.endSec)
      .map((c) => `${c.cellId}/${c.slot}@${(c.window.start + (sec - c.startSec)).toFixed(3)}`)
      .sort()
  /** The parts end to end are the whole: every moment of the whole sounds the
   *  same in the part it falls in. */
  const expectPartsAreTheWhole = (whole: ReturnType<typeof buildAsHeardList>, parts: ReturnType<typeof buildAsHeardList>[]) => {
    expect(parts.reduce((t, p) => t + p.totalSec, 0)).toBeCloseTo(whole.totalSec, 6)
    let from = 0
    for (const part of parts) {
      for (let at = 0.05; at < part.totalSec; at += 0.1) expect(soundingAt(part, at)).toEqual(soundingAt(whole, from + at))
      from += part.totalSec
    }
  }

  it("following the recordings: music from chapter 1 runs on into chapter 2's file", () => {
    const cells = [
      withTake(withTake(bookLine("v1", { context: "GEN 1:1" }), { ms: 2000 }), { ms: 10000, slot: MUSIC.slot }),
      withTake(bookLine("v2", { context: "GEN 1:2" }), { ms: 2000 }),
      withTake(bookLine("v3", { context: "GEN 2:1" }), { ms: 2000 }),
      withTake(bookLine("v4", { context: "GEN 2:2" }), { ms: 2000 }),
    ]
    const whole = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN, MUSIC] })
    const [ch1, ch2] = splitAsHeardList(whole, [new Set(["v1", "v2"]), new Set(["v3", "v4"])])
    expect(ch1.totalSec).toBe(4)
    expect(ch2.totalSec).toBe(6)
    expect(ch2.clips.map((c) => [c.cellId, c.slot, c.startSec, c.endSec])).toEqual([
      ["v1", MUSIC.slot, -4, 6], ["v3", MAIN.slot, 0, 2], ["v4", MAIN.slot, 2, 4],
    ])
    expect(ch2.lines.filter((l) => l.startSec != null).map((l) => [l.cellId, l.startSec])).toEqual([["v3", 0], ["v4", 2]])
    expectPartsAreTheWhole(whole, [ch1, ch2])
  })

  it("following the source: a take ringing on past chapter 1's last line sounds in chapter 2's file", () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 4000 }),
      withTake(timedLine("b", 3, 5), { ms: 1000 }),
      withTake(timedLine("c", 5, 7), { ms: 1000, slot: VOICE2.slot, offsetMs: -500 }),
    ]
    const whole = buildAsHeardList({ cells, timing: "source", tracks: [MAIN, VOICE2] })
    const parts = splitAsHeardList(whole, [new Set(["a"]), new Set(["b", "c"])])
    expect(parts.map((p) => [p.originSec, p.totalSec])).toEqual([[0, 3], [3, 4]])
    expect(parts[1].clips.map((c) => [c.cellId, c.startSec])).toEqual([["a", -3], ["b", 0], ["c", 1.5]])
    expectPartsAreTheWhole(whole, parts)
  })

  it("some lines following the recordings keep a lead-in their first line has: it is not cut off", () => {
    const cells = [
      withTake(bookLine("v1"), { ms: 2000 }),
      withTake(withTake(bookLine("v2"), { ms: 2000 }), { ms: 3000, slot: MUSIC.slot, offsetMs: -1000 }),
    ]
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN, MUSIC], lineIds: new Set(["v2"]) })
    expect(list.clips.map((c) => [c.cellId, c.slot, c.startSec])).toEqual([["v2", MUSIC.slot, 0], ["v2", MAIN.slot, 1]])
    expect(list.totalSec).toBe(3)
  })
})

// AQU-2488 (review finding 7, Nov 9): rules no test held.
describe("rules of the list nothing else holds", () => {
  it("E5: a line voiced only on a second track is recorded, so the original never plays under it, in both timings", () => {
    const cells = [
      withTake(sectionLine("a", 0, 3), { ms: 2000, slot: VOICE2.slot }),
      sectionLine("b", 3, 6),
    ]
    for (const timing of ["source", "recordings"] as const) {
      const list = buildAsHeardList({ cells, timing, tracks: [MAIN, VOICE2], includeOriginal: true })
      expect({ timing, originals: list.clips.filter((c) => c.original).map((c) => c.cellId) }).toEqual({ timing, originals: ["b"] })
    }
  })

  it("…but a take on a track made a layer (music) is not a voice: the original still plays under it", () => {
    const cells = [withTake(sectionLine("a", 0, 3), { ms: 2000, slot: MUSIC.slot })]
    for (const timing of ["source", "recordings"] as const) {
      const list = buildAsHeardList({ cells, timing, tracks: [MAIN, MUSIC], includeOriginal: true })
      expect({ timing, originals: list.clips.filter((c) => c.original).map((c) => c.cellId) }).toEqual({ timing, originals: ["a"] })
    }
  })

  it("a hidden first line of a shared recording does not swallow it: the next line carries it", () => {
    const chapter = "frontier-audio://audio-range-1700000000-gen3.mp3"
    const cells = ["v1", "v2", "v3"].map((id) => withTake(bookLine(id, id === "v1" ? ({ hidden: true } as Partial<CellData>) : {}), { ms: 9000, url: chapter }))
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN] })
    expect(list.clips.map((c) => [c.cellId, c.startSec, c.coversCellIds])).toEqual([["v2", 0, ["v2", "v3"]]])
    const timed = [timedLine("v1", 0, 3, { hidden: true } as Partial<CellData>), timedLine("v2", 3, 6), timedLine("v3", 6, 9)].map((c) => withTake(c, { ms: 9000, url: chapter }))
    expect(buildAsHeardList({ cells: timed, timing: "source", tracks: [MAIN] }).clips.map((c) => [c.cellId, c.startSec])).toEqual([["v2", 3]])
  })
})
