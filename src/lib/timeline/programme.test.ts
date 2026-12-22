// AQU-646 SUB-53 — the audio-first layout. Every verse takes as much room as
// its longer side, laid end to end, and the two sides share a left edge.

import { describe, expect, it } from "vitest"
import {
  buildProgramme,
  canCarryTargetLead,
  cellStartProgrammeSec,
  layOutProgramme,
  leadSecForMove,
  MIN_TARGET_LEAD_SEC,
  playedProgramme,
  playStartLineId,
  playsHeardLines,
  programmeLines,
  programmeToSource,
  programmeToTarget,
  recordingsLines,
  slotAtProgrammeSec,
  slotForCell,
  sourceFileSecToProgramme,
  targetRatio,
} from "./programme"
import { standInEstimator } from "./stand-in"
import type { CellData } from "@/hooks/useCells"

const SOURCE_ID = "audio-f1-1690000000-shared.mp3"

/** A dubbed media section: source clip attached, plus a selected take. */
function verse(
  id: string,
  startTime: number,
  endTime: number,
  take?: { durationMs?: number; trimStartMs?: number; trimEndMs?: number },
  over: Partial<CellData> = {},
): CellData {
  const takeId = `audio-${id}-1700000000-take.webm`
  return {
    id,
    fileId: "f1",
    original: "",
    translated: "",
    medium: "media",
    startTime,
    endTime,
    ...(take ? { selectedAudioId: takeId } : {}),
    attachments: {
      ...(take ? { [takeId]: { type: "audio", url: "frontier-audio://take", ...take } } : {}),
      [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
    },
    ...over,
  } as unknown as CellData
}

describe("buildProgramme — laying the verses out", () => {
  it("a verse whose translation runs long pushes the next one right", () => {
    // v1: original 0-6 (6s), translation 11s  → slot 11s
    // v2: original 6-10 (4s), translation 7s  → slot 7s, starting at 11
    const prog = buildProgramme([
      verse("v1", 0, 6, { durationMs: 11_000 }),
      verse("v2", 6, 10, { durationMs: 7_000 }),
    ])
    expect(prog.slots.map((s) => [s.cellId, s.startSec, s.slotLenSec])).toEqual([
      ["v1", 0, 11],
      ["v2", 11, 7],
    ])
    expect(prog.totalSec).toBe(18)
  })

  // AQU-2204 (Sam, Oct 27): "Make 'Follows recordings' really follow the
  // recordings." Free timing used to give the line the longer of the two.
  it("a line is as long as its take even when the original runs longer — the original is cut where the line ends (AQU-2204)", () => {
    const prog = buildProgramme([verse("v1", 0, 9, { durationMs: 4_000 }), verse("v2", 9, 12, { durationMs: 2_000 })])
    expect(prog.slots[0]).toMatchObject({ sourceLenSec: 4, targetLenSec: 4, slotLenSec: 4, cardLenSec: 4, clock: "target" })
    expect(prog.slots[0].sourceWindow).toEqual({ start: 0, end: 4 })
    expect(prog.slots[1].startSec).toBe(4)
  })

  // Nov 8 (the film bundle): what plays on a line nobody has recorded is its
  // original, so the line lasts the original's length and the original plays
  // whole. A stand-in cut it at a reading-time guess, and an imported film's
  // pieces read "cut 2.4 s" on every unrecorded line.
  it("a line with no take and its own original lasts the original's length, played whole", () => {
    const prog = buildProgramme([verse("v1", 0, 9), verse("v2", 9, 12, { durationMs: 2_000 })], { standInLenSec: () => 2.5 })
    expect(prog.slots[0]).toMatchObject({ slotLenSec: 9, sourceLenSec: 9, clock: "source" })
    expect(prog.slots[0].standIn).toBeUndefined()
    expect(prog.slots[0].sourceWindow).toEqual({ start: 0, end: 9 })
    expect(prog.slots[1].startSec).toBe(9)
  })

  it("a timed line with no take and nothing to hear still takes its stand-in length (AQU-2204)", () => {
    const silent = verse("v1", 0, 9, undefined, { attachments: {} })
    const prog = buildProgramme([silent, verse("v2", 9, 12, { durationMs: 2_000 })], { standInLenSec: () => 2.5 })
    expect(prog.slots[0]).toMatchObject({ slotLenSec: 2.5, sourceLenSec: 0, standIn: true })
    expect(prog.slots[1].startSec).toBe(2.5)
  })

  // Nov 5 (group D): a line with no take and no words has nothing to read a
  // stand-in from, so it keeps its own span. A film imported as one section,
  // not yet transcribed, was laid out at the reading time of its file's name.
  it("a line with no take and no words keeps its own length, so a film imported as one section isn't cut", () => {
    const film = verse("s1", 0, 29, undefined, { original: "Film without subtitles.mp4" })
    const prog = buildProgramme([film], { standInLenSec: standInEstimator([film]) })
    expect(prog.slots[0]).toMatchObject({ slotLenSec: 29, sourceLenSec: 29, cardLenSec: 29, clock: "source" })
    expect(prog.slots[0].standIn).toBeUndefined()
    expect(prog.slots[0].sourceWindow).toEqual({ start: 0, end: 29 })
    expect(prog.totalSec).toBe(29)
  })

  it("a transcribed section with no take keeps its own length too: its words set no stand-in over its original", () => {
    // 55 characters at 14 a second would be a 3.9 s stand-in against its 3.18 s.
    const words = "Line one. The boat leaves the harbour at dawn tomorrow."
    const line1 = verse("l1", 1.08, 4.26, undefined, { original: "Imported film.mp4", transcription: words })
    const prog = buildProgramme([line1], { standInLenSec: standInEstimator([line1]) })
    expect(prog.slots[0].slotLenSec).toBeCloseTo(3.18, 5)
    expect(prog.slots[0].sourceLenSec).toBeCloseTo(3.18, 5)
    expect(prog.slots[0].standIn).toBeUndefined()
  })

  it("the TRANSLATION clocks the slot when it is the longer side", () => {
    const prog = buildProgramme([verse("v1", 0, 4, { durationMs: 9_000 })])
    expect(prog.slots[0]).toMatchObject({ sourceLenSec: 4, targetLenSec: 9, slotLenSec: 9, clock: "target" })
  })

  it("a verse with no dub yet takes just its original's length", () => {
    const prog = buildProgramme([verse("v1", 0, 6), verse("v2", 6, 10, { durationMs: 3_000 })])
    expect(prog.slots[0]).toMatchObject({ targetLenSec: 0, slotLenSec: 6, clock: "source", targetWindow: null })
    expect(prog.slots[1].startSec).toBe(6)
  })

  it("trims shorten the slot — trimming a take pulls everything after it left", () => {
    const full = buildProgramme([
      verse("v1", 0, 4, { durationMs: 12_000 }),
      verse("v2", 4, 8, { durationMs: 3_000 }),
    ])
    expect(full.slots[1].startSec).toBe(12)
    const trimmed = buildProgramme([
      verse("v1", 0, 4, { durationMs: 12_000, trimStartMs: 1_000, trimEndMs: 6_000 }),
      verse("v2", 4, 8, { durationMs: 3_000 }),
    ])
    expect(trimmed.slots[0]).toMatchObject({ targetLenSec: 5, slotLenSec: 5 })
    expect(trimmed.slots[1].startSec).toBe(5)
    // v2 is as long as its 3 s take (AQU-2204), not its 4 s original.
    expect(trimmed.totalSec).toBe(8)
  })

  it("a take whose length isn't known borrows the original's, and gets no playback window", () => {
    const prog = buildProgramme([verse("v1", 0, 6, {})])
    expect(prog.slots[0]).toMatchObject({
      sourceLenSec: 6,
      targetLenSec: 6,
      slotLenSec: 6,
      targetWindow: null,
      clock: "source",
    })
  })

  it("skips sections with no usable timing — they belong in the Untimed strip", () => {
    const prog = buildProgramme([
      verse("v1", 0, 5, { durationMs: 5_000 }),
      verse("bad", Number.NaN, 10, { durationMs: 2_000 }),
      verse("v2", 5, 9, { durationMs: 4_000 }),
    ])
    expect(prog.slots.map((s) => s.cellId)).toEqual(["v1", "v2"])
    expect(prog.slots[1].startSec).toBe(5)
  })

  it("a take-only section (source clip gone) is clocked by its take", () => {
    const takeId = "audio-v1-1700000000-take.webm"
    const cell = {
      id: "v1", fileId: "f1", medium: "media", startTime: 0, endTime: 6,
      selectedAudioId: takeId,
      attachments: { [takeId]: { type: "audio", url: "frontier-audio://take", durationMs: 9_000 } },
    } as unknown as CellData
    expect(buildProgramme([cell]).slots[0]).toMatchObject({ clock: "target", sourceWindow: null, slotLenSec: 9 })
  })

  it("a verse with NO original audio is only as long as its translation", () => {
    // Found in the browser: a section whose source clip is gone but which has
    // a generated voice. Sizing its verse by the section's nominal span left a
    // stretch that nothing could play — so the clock had to skip it, which is
    // the one thing this layout exists to avoid.
    const genId = "audio-v1-1700000000-gen.wav"
    const orphan = {
      id: "v1", fileId: "f1", medium: "media", startTime: 0, endTime: 4.89,
      selectedGeneratedVoiceAudioId: genId,
      attachments: { [genId]: { type: "audio", url: "frontier-audio://gen", durationMs: 3_000 } },
    } as unknown as CellData
    const prog = buildProgramme([orphan, verse("v2", 5, 9, { durationMs: 2_000 })])
    expect(prog.slots[0]).toMatchObject({
      sourceLenSec: 0, // nothing to hear
      targetLenSec: 3,
      slotLenSec: 3, // …so the verse is exactly as long as the voice
      cardLenSec: 3, // and its card says so rather than claiming 4.89s
      clock: "target",
    })
    expect(prog.slots[1].startSec).toBe(3)
    // Every moment of the verse is covered by audio — nothing to skip.
    expect(prog.slots[0].slotLenSec).toBe(prog.slots[0].targetLenSec)
  })

  it("a verse with nothing playable at all keeps its own length and is skipped", () => {
    const silent = { id: "v0", fileId: "f1", medium: "media", startTime: 0, endTime: 4 } as unknown as CellData
    const prog = buildProgramme([silent, verse("v2", 4, 8, { durationMs: 2_000 })])
    expect(prog.slots[0]).toMatchObject({ slotLenSec: 4, clock: null, sourceWindow: null, targetWindow: null })
    expect(prog.slots[1].startSec).toBe(4)
  })

  it("empty input is an empty programme", () => {
    expect(buildProgramme([])).toMatchObject({ slots: [], totalSec: 0 })
  })
})

describe("looking a position up", () => {
  const prog = buildProgramme([
    verse("v1", 0, 6, { durationMs: 11_000 }), // slot 0→11: original 6s, translation 11s
    verse("v2", 6, 16, { durationMs: 4_000 }), // slot 11→15: the translation's 4s; the original is cut there (AQU-2204)
  ])

  it("finds the verse a programme second falls in", () => {
    expect(slotAtProgrammeSec(prog, 0)?.cellId).toBe("v1")
    expect(slotAtProgrammeSec(prog, 10.9)?.cellId).toBe("v1")
    expect(slotAtProgrammeSec(prog, 11)?.cellId).toBe("v2")
    expect(slotAtProgrammeSec(prog, 14.9)?.cellId).toBe("v2")
  })

  it("past the end, or before the start, is nothing", () => {
    expect(slotAtProgrammeSec(prog, 15)).toBeNull()
    expect(slotAtProgrammeSec(prog, -1)).toBeNull()
    expect(slotAtProgrammeSec(prog, Number.NaN)).toBeNull()
  })

  it("both sides start together at the top of a verse", () => {
    expect(programmeToSource(prog, 0)).toMatchObject({ clipSec: 0 })
    expect(programmeToTarget(prog, 0)).toMatchObject({ clipSec: 0 })
    expect(programmeToSource(prog, 11)).toMatchObject({ clipSec: 6 })
    expect(programmeToTarget(prog, 11)).toMatchObject({ clipSec: 0 })
  })

  it("the SHORTER side falls silent for the rest of the verse", () => {
    // v1's original runs out after 6s; the translation keeps going to 11s.
    expect(programmeToSource(prog, 5.9)).toMatchObject({ clipSec: 5.9 })
    expect(programmeToSource(prog, 6)).toBeNull()
    expect(programmeToSource(prog, 10.9)).toBeNull()
    expect(programmeToTarget(prog, 10.9)).toMatchObject({ clipSec: 10.9 })
    // v2's original runs longer than its translation, so it is cut where the
    // translation ends (AQU-2204): both stop at 4 s.
    expect(programmeToTarget(prog, 11 + 3.9)?.clipSec).toBeCloseTo(3.9, 6)
    expect(programmeToSource(prog, 11 + 3.9)?.clipSec).toBeCloseTo(9.9, 6)
    expect(programmeToTarget(prog, 11 + 4)).toBeNull()
    expect(programmeToSource(prog, 11 + 4)).toBeNull()
  })

  it("a head trim joins the clip past the trim", () => {
    const trimmed = buildProgramme([verse("v1", 0, 4, { durationMs: 9_000, trimStartMs: 2_000 })])
    // Effective length 7s; the audible audio starts 2s into the clip.
    expect(trimmed.slots[0]).toMatchObject({ targetLenSec: 7, slotLenSec: 7 })
    expect(programmeToTarget(trimmed, 0)).toMatchObject({ clipSec: 2 })
    expect(programmeToTarget(trimmed, 6.9)).toMatchObject({ clipSec: 8.9 })
    expect(programmeToTarget(trimmed, 7)).toBeNull()
  })

  it("maps a file second back onto the programme clock", () => {
    expect(sourceFileSecToProgramme(prog, 0)).toBe(0)
    expect(sourceFileSecToProgramme(prog, 5)).toBe(5)
    // v2's original starts at file second 6 — now shown at programme second 11.
    expect(sourceFileSecToProgramme(prog, 6)).toBe(11)
    expect(sourceFileSecToProgramme(prog, 9)).toBe(14)
    // Past the take's end the original is cut, so it isn't on the programme.
    expect(sourceFileSecToProgramme(prog, 15)).toBeNull()
    expect(sourceFileSecToProgramme(prog, 99)).toBeNull()
  })

  it("round-trips a source position through both directions", () => {
    for (const fileSec of [0, 3.25, 6, 8, 9.75]) {
      const prog2 = sourceFileSecToProgramme(prog, fileSec)!
      expect(programmeToSource(prog, prog2)?.clipSec).toBeCloseTo(fileSec, 6)
    }
  })

  it("finds a verse's start and its slot by id", () => {
    expect(cellStartProgrammeSec(prog, "v2")).toBe(11)
    expect(cellStartProgrammeSec(prog, "nope")).toBeNull()
    expect(slotForCell(prog, "v1")?.slotLenSec).toBe(11)
    expect(slotForCell(prog, "nope")).toBeNull()
  })
})

describe("targetRatio — the honest replacement for the overflow warnings", () => {
  it("reports how the translation compares to the original", () => {
    const prog = buildProgramme([verse("v1", 0, 6, { durationMs: 11_000 })])
    expect(targetRatio(prog.slots[0])).toBeCloseTo(11 / 6, 6)
  })
  it("null when there is nothing to compare", () => {
    const prog = buildProgramme([verse("v1", 0, 6)])
    expect(targetRatio(prog.slots[0])).toBeNull()
  })
})

describe("source-window contiguity (pre-merge round)", () => {
  it("adjacent tiled cells produce EXACTLY contiguous source windows — no rounding", () => {
    // The seek-free boundary advance (play-queue's progPlaySlot) relies on this:
    // during continuous playback the source element ends verse N sitting
    // exactly where verse N+1's window begins, so no seek is ever needed.
    // buildProgramme must keep copying startTime/endTime verbatim.
    const cells = [
      verse("v1", 0, 6.123456789),
      verse("v2", 6.123456789, 10.5),
      verse("v3", 10.5, 16.000000001),
    ]
    const prog = buildProgramme(cells)
    for (let i = 0; i < prog.slots.length - 1; i++) {
      expect(prog.slots[i].sourceWindow!.end).toBe(prog.slots[i + 1].sourceWindow!.start)
    }
  })
})

// AQU-1767 (Sam, 2026-10-15): Free timing plays a split take as one take —
// its pieces back to back, joined into one clip.
describe("buildProgramme — a split take", () => {
  const TAKE = "audio-a-1700000000-take.wav"
  const PIECE = "audio-a-1700000500-piece.wav"
  const split = (pieceMs?: number) =>
    verse("a", 0, 2, undefined, {
      selectedAudioId: TAKE,
      attachments: {
        [TAKE]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000, trimStartMs: 200, trimEndMs: 1500 },
        [PIECE]: { type: "audio", url: "frontier-audio://take", slot: "recording", pieceOf: TAKE, durationMs: pieceMs, trimStartMs: 2500, ...(pieceMs ? { trimEndMs: 3700 } : {}) },
        [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
      },
    } as unknown as Partial<CellData>)

  it("sizes the line by every piece and plays them as one joined clip", () => {
    const [slot] = buildProgramme([split(4000)]).slots
    // 1.3s + 1.2s; the second spends 1s between them in the recording, unheard.
    expect(slot.targetLenSec).toBeCloseTo(2.5)
    expect(slot.slotLenSec).toBeCloseTo(2.5)
    expect(slot.targetWindow).toEqual({ start: 0, end: 2.5 })
    expect(slot.targetPieces).toEqual([
      { audioId: TAKE, start: 0.2, end: 1.5, atSec: 0 },
      { audioId: PIECE, start: 2.5, end: 3.7, atSec: 1.3 },
    ])
  })

  // AQU-1758 (Sam's decision 3): a gap someone dragged open between two
  // pieces is deliberate silence inside the line — drawn, joined and played.
  it("keeps a gap dragged open between two pieces as silence inside the line", () => {
    const cell = split(4000)
    // The second piece moved 0.7 s along (its clip's start 0.7 s after the
    // line's): 2 s into the line, 0.7 s after the first ends.
    ;(cell.attachments![PIECE] as { targetOffsetMs?: number }).targetOffsetMs = 700
    const [slot] = buildProgramme([cell]).slots
    expect(slot.targetPieces!.map((p) => [p.atSec, p.gapBeforeSec])).toEqual([[0, undefined], [2, expect.closeTo(0.7, 5)]])
    expect(slot.targetLenSec).toBeCloseTo(3.2)
    expect(slot.slotLenSec).toBeCloseTo(3.2)
    expect(slot.targetWindow).toEqual({ start: 0, end: expect.closeTo(3.2, 5) })
  })

  it("never lets a piece sit over the one before it: it is pushed along", () => {
    const cell = split(4000)
    // The first piece moved 1 s in; the second, never moved, follows it.
    ;(cell.attachments![TAKE] as { targetOffsetMs?: number }).targetOffsetMs = 1000
    const [slot] = buildProgramme([cell]).slots
    expect(slot.targetLeadSec).toBeCloseTo(1)
    expect(slot.targetPieces!.map((p) => p.atSec)).toEqual([1, expect.closeTo(2.3, 5)])
    expect(slot.targetPieces![1].gapBeforeSec).toBeUndefined()
    expect(slot.slotLenSec).toBeCloseTo(3.5)
  })

  it("falls back to the first piece while a piece's length is unknown", () => {
    const [slot] = buildProgramme([split(undefined)]).slots
    expect(slot.targetPieces).toBeUndefined()
    expect(slot.targetLenSec).toBeCloseTo(1.3)
    expect(slot.targetWindow).toEqual({ start: 0.2, end: 1.5 })
  })
})

// AQU-2503 (Sam, Nov 9): "given hiding is intended as a more reversible
// removal, lets treat it that way in the timeline." Following the recordings a
// hidden line is not laid out at all: no card, no take, no time of its own,
// and the lines after it close up (drawing 1). Nothing of it plays — not its
// take, not its original.
describe("a hidden line is gone from the layout (AQU-2503)", () => {
  const MUSIC_TRACK = "01a17e67-ef58-74f7-a093-be935876197b"
  /** Drawing 1: five lines, each a 4 s take; music on its own track starts on
   *  line 2 (1 s in) and runs 10 s, under lines 3 and 4. */
  const five = (hide?: string): CellData[] =>
    ["l1", "l2", "l3", "l4", "l5"].map((id) => {
      const take = `audio-${id}-1700000000-take.webm`
      const music = `audio-${id}-1700000500-music.webm`
      return {
        id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
        selectedAudioId: take,
        ...(id === "l2" ? { selectedBySlot: { [MUSIC_TRACK]: music } } : {}),
        attachments: {
          [take]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4_000 },
          ...(id === "l2" ? { [music]: { type: "audio", url: "frontier-audio://music", slot: MUSIC_TRACK, durationMs: 10_000, targetOffsetMs: 1_000 } } : {}),
        },
        ...(id === hide ? { hidden: true } : {}),
      } as unknown as CellData
    })
  const TRACKS = { layerSlots: [MUSIC_TRACK], layerTrackSlots: [MUSIC_TRACK] }
  const starts = (cells: CellData[]) => layOutProgramme(cells, TRACKS).programme.slots.map((s) => [s.cellId, s.startSec])

  it("programmeLines leaves a hidden line out of every list, timed or not", () => {
    expect(programmeLines(five("l3")).lines.map((c) => c.id)).toEqual(["l1", "l2", "l4", "l5"])
    const timed = [verse("v1", 0, 4), { ...verse("v2", 4, 8), hidden: true } as CellData, verse("v3", 8, 12)]
    expect(programmeLines(timed).lines.map((c) => c.id)).toEqual(["v1", "v3"])
  })

  it("following the recordings the lines after it close up (drawing 1)", () => {
    expect(starts(five())).toEqual([["l1", 0], ["l2", 4], ["l3", 8], ["l4", 12], ["l5", 16]])
    expect(starts(five("l3"))).toEqual([["l1", 0], ["l2", 4], ["l4", 8], ["l5", 12]])
  })

  it("music from an earlier line is untouched, so it reaches further into the later lines", () => {
    const music = (cells: CellData[]) => {
      const slot = layOutProgramme(cells, TRACKS).programme.byCellId.get("l2")!
      const layer = slot.layers![0]
      const start = slot.startSec + layer.atSec
      return [start, start + (layer.window!.end - layer.window!.start)]
    }
    // Before: 5–15 s, ending inside line 4. Hidden: still 5–15 s, which now
    // reaches 3 s into line 5 (12–16 s).
    expect(music(five())).toEqual([5, 15])
    expect(music(five("l3"))).toEqual([5, 15])
  })

  it("nothing of it plays, its original included", () => {
    const cells = [verse("v1", 0, 6, { durationMs: 6_000 }), { ...verse("v2", 6, 10, { durationMs: 4_000 }), hidden: true } as CellData, verse("v3", 10, 14, { durationMs: 4_000 })]
    const played = playedProgramme(cells)!
    expect(played.programme.slots.map((s) => s.cellId)).toEqual(["v1", "v3"])
    expect(played.programme.byCellId.get("v3")!.startSec).toBe(6)
    expect(played.programme.totalSec).toBe(10)
  })

  it("a take on another track that starts on it goes with it (DECISIONS 1), and comes back with it", () => {
    const hidden = playedProgramme(five("l2"), TRACKS)!.programme
    expect(hidden.slots.some((s) => (s.layers ?? []).length > 0)).toBe(false)
    expect(hidden.totalSec).toBe(16)
    const shown = playedProgramme(five(), TRACKS)!.programme
    expect(shown.byCellId.get("l2")!.layers).toHaveLength(1)
  })
})

// AQU-2204 (Sam, Oct 26): a file with NO times at all (an audio Bible book)
// following its recordings lays its lines out in order — each at its
// recording's length, or a stand-in from its text.
describe("lines with no times (AQU-2204)", () => {
  const untimed = (id: string, takeMs?: number, seq = 0): CellData => {
    const takeId = `audio-${id}-take.webm`
    return {
      id,
      fileId: "f1",
      original: id,
      translated: "",
      medium: "text",
      sequenceIndex: seq,
      ...(takeMs != null ? { selectedAudioId: takeId } : {}),
      attachments: takeMs != null ? { [takeId]: { type: "audio", url: "frontier-audio://t", durationMs: takeMs } } : {},
    } as unknown as CellData
  }

  it("are left out without a stand-in, as before", () => {
    expect(buildProgramme([untimed("a"), untimed("b")]).slots).toHaveLength(0)
  })

  it("take a stand-in length when given one, and a recording's length once recorded", () => {
    const prog = buildProgramme([untimed("a"), untimed("b", 3_000)], { standInLenSec: () => 2 })
    expect(prog.slots.map((s) => [s.cellId, s.startSec, s.slotLenSec, s.standIn ?? false])).toEqual([
      ["a", 0, 2, true],
      ["b", 2, 3, false],
    ])
    // A stand-in has nothing to play, and no source window to invent.
    expect(prog.slots[0].clock).toBeNull()
    expect(prog.slots[0].sourceWindow).toBeNull()
    expect(prog.slots[1].clock).toBe("target")
    expect(prog.totalSec).toBe(5)
  })

  it("a timed file never gets stand-ins", () => {
    const prog = buildProgramme([verse("v1", 0, 3, { durationMs: 2_000 })], { standInLenSec: () => 9 })
    expect(prog.slots[0].standIn).toBeUndefined()
  })
})

describe("programmeLines: the one list the timeline and the transport share (AQU-2204)", () => {
  it("is the timed media cells when there are any", () => {
    const cells = [verse("v2", 5, 9), verse("v1", 0, 5), { ...verse("t", 1, 2), medium: "text" } as CellData]
    expect(programmeLines(cells)).toEqual({ lines: [cells[1], cells[0]], untimed: false })
  })

  it("is every line in order when nothing is timed", () => {
    const a = { id: "a", fileId: "f1", medium: "text", original: "a" } as unknown as CellData
    const b = { id: "b", fileId: "f1", medium: "text", original: "b" } as unknown as CellData
    expect(programmeLines([a, b])).toEqual({ lines: [a, b], untimed: true })
  })

  it("is empty, and not untimed, for an empty file", () => {
    expect(programmeLines([])).toEqual({ lines: [], untimed: false })
  })
})

// AQU-2204 (Sam, Oct 26): a pause someone left before a take stays inside its
// line when the file follows its recordings.
describe("buildProgramme — a pause before the take (AQU-2204)", () => {
  const placed = (offsetMs: number) => ({ durationMs: 3_000, targetOffsetMs: offsetMs }) as never

  it("keeps the pause inside the line: the take starts after it and the line is that much longer", () => {
    // Original 0-2 (2 s); take 3 s placed 0.8 s after the line's start.
    const prog = buildProgramme([verse("v1", 0, 2, placed(800)), verse("v2", 2, 4, { durationMs: 1_000 })])
    const [s1, s2] = prog.slots
    expect(s1.targetLeadSec).toBeCloseTo(0.8, 5)
    expect(s1.slotLenSec).toBeCloseTo(3.8, 5)
    expect(s1.clock).toBe("target")
    expect(s2.startSec).toBeCloseTo(3.8, 5)
  })

  it("a take that starts on its line, or before it, has no pause", () => {
    const prog = buildProgramme([verse("v1", 0, 2, placed(0)), verse("v2", 2, 4, placed(-300))])
    expect(prog.slots[0].targetLeadSec).toBeUndefined()
    expect(prog.slots[1].targetLeadSec).toBeUndefined()
    expect(prog.slots[0].slotLenSec).toBeCloseTo(3, 5)
  })
})

// AQU-2215 (Sam, Oct 27, ETEN demo): "it should still be possible for me to
// move a recorded take around in the timeline." Following the recordings, what
// moves is the PAUSE before the take, inside its own line.
describe("moving a take inside its line (AQU-2215)", () => {
  const placed = (offsetMs: number) => ({ durationMs: 3_000, targetOffsetMs: offsetMs }) as never
  const slotOf = (cells: CellData[], id: string) => buildProgramme(cells).byCellId.get(id)!

  describe("leadSecForMove", () => {
    // v1's slot starts at 0 and v2's at 3 (v1: original 0-2, take 3 s).
    const cells = [verse("v1", 0, 2, { durationMs: 3_000 }), verse("v2", 2, 4, { durationMs: 3_000 })]

    it("is how far past its line's start the take was dragged — not the programme second", () => {
      const slot = slotOf(cells, "v2")
      expect(slot.startSec).toBeCloseTo(3, 5)
      // Dropped at programme second 4.2 on a line that starts at 3 → a 1.2 s
      // pause. Storing 4.2 would put the take on a second that nothing stores.
      expect(leadSecForMove(slot, 4.2)).toBeCloseTo(1.2, 5)
    })

    it("shortens back to no pause at all on the left", () => {
      const slot = slotOf(cells, "v2")
      expect(leadSecForMove(slot, slot.startSec)).toBe(0)
      // AQU-2432 (Sam, Nov 6): past the line's start, over the end of the take
      // before it — a place below 0 (the move clamp holds it to that take's
      // start, and the programme holds it there again on reading).
      expect(leadSecForMove(slot, slot.startSec - 1)).toBeCloseTo(-1, 5)
    })

    it("reads a nudge under the pause threshold as no pause, exactly as the layout does", () => {
      const slot = slotOf(cells, "v1")
      expect(leadSecForMove(slot, MIN_TARGET_LEAD_SEC / 2)).toBe(0)
      expect(leadSecForMove(slot, MIN_TARGET_LEAD_SEC)).toBeCloseTo(MIN_TARGET_LEAD_SEC, 5)
    })

    it("round-trips: the pause a drag stores is the pause the next build reads back", () => {
      const moved = [verse("v1", 0, 2, placed(1_400)), verse("v2", 2, 4, { durationMs: 3_000 })]
      const prog = buildProgramme(moved)
      expect(prog.slots[0].targetLeadSec).toBeCloseTo(1.4, 5)
      // The line grew to hold the pause, so the line after it moved along.
      expect(prog.slots[0].slotLenSec).toBeCloseTo(4.4, 5)
      expect(prog.slots[1].startSec).toBeCloseTo(4.4, 5)
    })
  })

  describe("canCarryTargetLead — only a take whose pause will be read back is movable", () => {
    it("a timed line with a measured take can hold one", () => {
      const cells = [verse("v1", 0, 2, { durationMs: 3_000 })]
      expect(canCarryTargetLead(cells[0], slotOf(cells, "v1"))).toBe(true)
    })

    it("a take of unknown length cannot — it has no window to place", () => {
      const cells = [verse("v1", 0, 2, {})]
      expect(canCarryTargetLead(cells[0], slotOf(cells, "v1"))).toBe(false)
    })

    // AQU-1758 (Sam's decision 3): each piece can be dragged.
    it("a split take can — each piece carries its own place", () => {
      const TAKE = "audio-a-1700000000-take.wav"
      const PIECE = "audio-a-1700000500-piece.wav"
      const cells = [
        verse("a", 0, 2, undefined, {
          selectedAudioId: TAKE,
          attachments: {
            [TAKE]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000, trimStartMs: 200, trimEndMs: 1500 },
            [PIECE]: { type: "audio", url: "frontier-audio://take", slot: "recording", pieceOf: TAKE, durationMs: 4000, trimStartMs: 2500, trimEndMs: 3700 },
            [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
          },
        } as unknown as Partial<CellData>),
      ]
      const slot = slotOf(cells, "a")
      expect(slot.targetPieces).toBeDefined()
      expect(canCarryTargetLead(cells[0], slot)).toBe(true)
    })

    // AQU-1758 (Sam's decision 3): every Bible verse — the pause is measured
    // from the start of its slot, and stored on the take.
    it("a line with no times of its own can — its pause is measured from its slot", () => {
      const takeId = "audio-u-1700000000-take.webm"
      const cell = {
        id: "u", fileId: "f1", original: "", translated: "", medium: "text",
        selectedAudioId: takeId,
        attachments: { [takeId]: { type: "audio", url: "frontier-audio://take", durationMs: 3_000 } },
      } as unknown as CellData
      const prog = buildProgramme([cell], { standInLenSec: () => 2 })
      expect(canCarryTargetLead(cell, prog.byCellId.get("u")!)).toBe(true)
    })

    it("a line with no times plays the pause stored on its take", () => {
      const takeId = "audio-u-1700000000-take.webm"
      const cell = {
        id: "u", fileId: "f1", original: "", translated: "", medium: "text",
        selectedAudioId: takeId,
        attachments: { [takeId]: { type: "audio", url: "frontier-audio://take", durationMs: 3_000, targetOffsetMs: 1_500 } },
      } as unknown as CellData
      const next = { ...cell, id: "w", selectedAudioId: takeId, attachments: { [takeId]: { type: "audio", url: "frontier-audio://take", durationMs: 2_000 } } } as unknown as CellData
      const prog = buildProgramme([cell, next], { standInLenSec: () => 2 })
      const slot = prog.byCellId.get("u")!
      expect(slot.targetLeadSec).toBeCloseTo(1.5)
      expect(slot.slotLenSec).toBeCloseTo(4.5)
      // The line after it moves along by the pause.
      expect(prog.byCellId.get("w")!.startSec).toBeCloseTo(4.5)
    })

    it("a take of unknown length still cannot", () => {
      const takeId = "audio-u-1700000000-take.webm"
      const cell = {
        id: "u", fileId: "f1", original: "Some words to read", translated: "", medium: "text",
        selectedAudioId: takeId,
        attachments: { [takeId]: { type: "audio", url: "frontier-audio://take" } },
      } as unknown as CellData
      const prog = buildProgramme([cell], { standInLenSec: () => 2 })
      expect(canCarryTargetLead(cell, prog.byCellId.get("u")!)).toBe(false)
    })
  })
})

// Group D (Nov 5): the lines a file is laid out and played from following its
// recordings — the ONE answer the timeline and the transport both ask.
describe("recordingsLines (group D)", () => {
  const own = [verse("s1", 0, 4, undefined, { medium: "text" })]
  const heard = [verse("cue1", 1, 4, undefined, { medium: undefined }), verse("cue2", 5, 8, undefined, { medium: undefined })]

  it("a file with an audio cue file follows its heard lines, where its takes live", () => {
    expect(recordingsLines(own, heard, true)).toBe(heard)
  })

  it("following the source, and on every other file, its own lines", () => {
    expect(recordingsLines(own, heard, false)).toBe(own)
    expect(recordingsLines(own, null, true)).toBe(own)
    expect(recordingsLines(own, [], true)).toBe(own)
  })

  // AQU-2227 (review, Nov 9): the heard lines are handed over only where the
  // file's takes live on them (an uploaded recording with a linked film and
  // an audio cue file; heard lines that already hold takes). Laid out from
  // the recording's own sections there, no heard line had a place and every
  // take vanished from the timeline and from playback.
  it("a file with recording sections of its own still follows its heard lines, where its takes live", () => {
    const sections = [verse("m1", 0, 4)]
    const withTake = [verse("cue1", 1, 4, { durationMs: 6_000 }, { medium: undefined })]
    expect(recordingsLines(sections, withTake, true)).toBe(withTake)
    const played = buildProgramme(recordingsLines(sections, withTake, true))
    expect(played.byCellId.get("cue1")?.targetWindow).toEqual({ start: 0, end: 6 })
    expect(playsHeardLines(withTake, true)).toBe(true)
  })

  it("with no heard lines handed over (takes on its own lines), a recording's sections stay its lines", () => {
    const sections = [verse("m1", 0, 4)]
    expect(recordingsLines(sections, null, true)).toBe(sections)
    expect(recordingsLines(sections, heard, false)).toBe(sections)
    expect(playsHeardLines(null, true)).toBe(false)
    expect(playsHeardLines(heard, false)).toBe(false)
  })
})

// AQU-2253 (Nov 13): following the recordings, a file with an audio cue file
// plays its heard lines, so a subtitle row has no place of its own in what
// plays. Its Play, Space and the strip's Play with it selected start from the
// heard line that performs it.
describe("playStartLineId", () => {
  const heard = [
    verse("cue1", 1, 4, undefined, { medium: undefined }),
    verse("cue2", 5, 8, undefined, { medium: undefined }),
    verse("cue3", 9, 12, undefined, { medium: undefined }),
  ]
  const s1 = verse("s1", 0, 3, undefined, { medium: "text" })
  const s2 = verse("s2", 6, 7, undefined, { medium: "text" })
  const late = verse("s9", 20, 21, undefined, { medium: "text" })
  // s2 is performed by cue3 AND cue2, handed over in no order: the first in
  // film order is the one it starts from, as the mic picks.
  const cuesForText = new Map([["s2", ["cue3", "cue2"]]])

  it("a subtitle row starts from the first heard line that performs it", () => {
    expect(playStartLineId(s2, heard, true, cuesForText)).toBe("cue2")
  })

  it("a row no heard line performs starts from the first heard line at or after its start", () => {
    expect(playStartLineId(s1, heard, true, cuesForText)).toBe("cue1")
    expect(playStartLineId(verse("s5", 4.5, 5, undefined, { medium: "text" }), heard, true, cuesForText)).toBe("cue2")
    expect(playStartLineId(verse("s6", 5, 6, undefined, { medium: "text" }), heard, true, cuesForText)).toBe("cue2")
  })

  // AQU-2253 (review, Nov 13): with no link to go on (links still loading,
  // failed, or the row unlinked by hand), a heard line still sounding at the
  // row's start is where it starts, not the next one.
  it("a row no heard line performs, inside a heard line, starts from that heard line", () => {
    expect(playStartLineId(verse("s7", 5.2, 5.4, undefined, { medium: "text" }), heard, true, cuesForText)).toBe("cue2")
  })

  it("a row after the last heard line has nowhere to start", () => {
    expect(playStartLineId(late, heard, true, cuesForText)).toBeNull()
  })

  it("a heard line starts from itself", () => {
    expect(playStartLineId(heard[2], heard, true, cuesForText)).toBe("cue3")
  })

  it("following the source, and with no heard lines, every row starts from itself", () => {
    expect(playStartLineId(s2, heard, false, cuesForText)).toBe("s2")
    expect(playStartLineId(s2, null, true, cuesForText)).toBe("s2")
    expect(playStartLineId(s2, [], true, cuesForText)).toBe("s2")
  })
})

// Sam, Nov 27: with Split into milestones on, a milestone's lines are laid
// out from where they sit in the whole file (`originSec`), so the timeline,
// the transport and the film all read the film's own clock.
describe("buildProgramme — a milestone laid out from its place in the file", () => {
  it("starts the first line at the origin and the rest follow as before", () => {
    const lines = [verse("v3", 750, 756, { durationMs: 11_000 }), verse("v4", 756, 760, { durationMs: 7_000 })]
    const from0 = buildProgramme(lines)
    const prog = buildProgramme(lines, { originSec: 752.5 })
    expect(prog.slots.map((s) => [s.cellId, s.startSec, s.slotLenSec])).toEqual([
      ["v3", 752.5, 11],
      ["v4", 763.5, 7],
    ])
    expect(prog.totalSec).toBe(from0.totalSec + 752.5)
    // What plays is the same: only where it sits moves.
    expect(prog.slots.map((s) => s.sourceWindow)).toEqual(from0.slots.map((s) => s.sourceWindow))
  })

  it("no origin is 0:00, as it always was", () => {
    const lines = [verse("v1", 0, 6, { durationMs: 11_000 })]
    expect(buildProgramme(lines, { originSec: 0 }).slots[0].startSec).toBe(0)
  })
})
