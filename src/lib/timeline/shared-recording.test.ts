// AQU-2488 (review, Nov 9): one recording over several lines plays once; the
// same recording placed more than once plays at each place. One test per case
// of the rule in ./shared-recording.
import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { MUSIC, bookLine, timedLine, withCutTake, withTake } from "@/lib/export/as-heard/test-lines"
import { recordingRuns, sharedRecordingCarriers } from "./shared-recording"

const CHAPTER = "frontier-audio://audio-range-1700000000-gen3.mp3"
const STING = "frontier-audio://audio-lib-1700000000-sting.wav"
const hidden = (c: CellData) => ({ ...c, hidden: true }) as CellData
const ids = (lines: CellData[], slot?: string) => recordingRuns(lines, slot).map((r) => r.cellIds)

describe("one recording covering several lines", () => {
  it("a chapter uploaded as one file onto the verses of a book: one run, carried by the first verse", () => {
    const lines = ["v1", "v2", "v3"].map((id) => withTake(bookLine(id), { ms: 9000, url: CHAPTER }))
    expect(ids(lines)).toEqual([["v1", "v2", "v3"]])
    expect([...sharedRecordingCarriers(lines)]).toEqual([["v2", "v1"], ["v3", "v1"]])
  })

  it("…and onto lines with times, the recording still sounding at each line's start", () => {
    const lines = [timedLine("v1", 0, 3), timedLine("v2", 3, 6), timedLine("v3", 6, 9)].map((c) => withTake(c, { ms: 9000, url: CHAPTER }))
    expect(ids(lines)).toEqual([["v1", "v2", "v3"]])
  })

  it("a voice generated for several lines together, attached whole to each", () => {
    const voice = "frontier-audio://audio-l12-1700000000-together.wav"
    const lines = [timedLine("l12", 10, 12), timedLine("l13", 12, 14), timedLine("l14", 14, 17)].map((c) => withTake(c, { ms: 7000, url: voice }))
    expect(ids(lines)).toEqual([["l12", "l13", "l14"]])
  })

  it("a hidden line is passed over: a hidden first verse does not carry it, and a hidden middle one does not break it", () => {
    const lines = ["v1", "v2", "v3", "v4"].map((id) => withTake(bookLine(id), { ms: 9000, url: CHAPTER }))
    expect(ids([hidden(lines[0]), lines[1], lines[2]])).toEqual([["v2", "v3"]])
    expect(ids([lines[0], hidden(lines[1]), lines[2]])).toEqual([["v1", "v3"]])
  })

  it("each track has its own runs", () => {
    const lines = ["v1", "v2"].map((id) => withTake(withTake(bookLine(id), { ms: 1000 }), { ms: 9000, url: CHAPTER, slot: MUSIC.slot }))
    expect(ids(lines)).toEqual([])
    expect(ids(lines, MUSIC.slot)).toEqual([["v1", "v2"]])
  })
})

describe("the same recording placed more than once", () => {
  it("a sound effect on line 1 and line 3, with a line between that has none on that track: two placements", () => {
    const lines = [
      withTake(withTake(bookLine("l1"), { ms: 1000 }), { ms: 2000, url: STING, slot: MUSIC.slot }),
      withTake(bookLine("l2"), { ms: 1000 }),
      withTake(withTake(bookLine("l3"), { ms: 1000 }), { ms: 2000, url: STING, slot: MUSIC.slot }),
    ]
    expect(ids(lines, MUSIC.slot)).toEqual([])
  })

  it("one recording cut into slices, a different window on each line: each plays its own slice", () => {
    const lines = [
      withTake(timedLine("v1", 0, 3), { ms: 9000, url: CHAPTER, trimStartMs: 0, trimEndMs: 3000 }),
      withTake(timedLine("v2", 3, 6), { ms: 9000, url: CHAPTER, trimStartMs: 3000, trimEndMs: 6000, offsetMs: -3000 }),
    ]
    expect(ids(lines)).toEqual([])
    const book = [
      withTake(bookLine("v1"), { ms: 9000, url: CHAPTER, trimEndMs: 3000 }),
      withTake(bookLine("v2"), { ms: 9000, url: CHAPTER, trimStartMs: 3000, trimEndMs: 6000 }),
    ]
    expect(ids(book)).toEqual([])
  })

  it("a take cut into pieces never continues a run, nor is continued", () => {
    const lines = [
      withTake(bookLine("v1"), { ms: 4000, url: CHAPTER }),
      withCutTake(bookLine("v2"), 4000, [{ trimStartMs: 0, trimEndMs: 2000 }, { trimStartMs: 2000, trimEndMs: 4000 }]),
    ]
    expect(ids(lines)).toEqual([])
  })

  it("the limit of the rule: the same sound on two NEIGHBOURING lines, with nothing between, plays once", () => {
    const book = [withTake(bookLine("l1"), { ms: 2000, url: STING }), withTake(bookLine("l2"), { ms: 2000, url: STING })]
    expect(ids(book)).toEqual([["l1", "l2"]])
    // …even ten seconds apart on a file with times.
    const timed = [withTake(timedLine("c1", 10, 11), { ms: 1000, url: STING }), withTake(timedLine("c2", 20, 21), { ms: 1000, url: STING })]
    expect(ids(timed)).toEqual([["c1", "c2"]])
  })

  it("…which is what keeps a chapter whole when it is shorter than its lines' times (AQU-981)", () => {
    const lines = [timedLine("c1", 10, 12), timedLine("c2", 12, 14), timedLine("c3", 14, 16)].map((c) => withTake(c, { ms: 4000, url: CHAPTER }))
    expect(ids(lines)).toEqual([["c1", "c2", "c3"]])
  })
})
