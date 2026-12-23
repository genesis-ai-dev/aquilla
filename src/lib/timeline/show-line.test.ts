// AQU-2503 (Sam, Nov 9): bringing a hidden line back offers choices for what
// happens around it. The drawings Sam approved (Hidden Lines Options,
// sections 3–5) and the detail calls settled with them (DECISIONS 2–5).
import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { emptyLineMarkers } from "./line-markers"
import { layOutProgramme } from "./programme"
import { confirmShowPlan, hideLineResets, planShowLine, pressShowLine, recordingsRunFor, showLineInputFor, type ShowChoice, type ShowLinePlan, type ShowTakeMove } from "./show-line"

const MUSIC = "0b9b2d44-1f5e-7f11-9d0e-3c6a2b8d4e10"
const VOICE = "01a17e67-ef58-74f7-a093-be935876197b"
const TRACKS = { layerSlots: [MUSIC, VOICE], layerTrackSlots: [MUSIC] }
const takeId = (id: string, slot = "main") => `audio-${id}-1700000000-${slot.slice(0, 4)}.webm`

type Take = { ms: number; recordingsOffsetMs?: number; targetOffsetMs?: number; slot?: string }

/** A book's line (no times): its takes, by track ("main" or a track id). */
function bookLine(id: string, takes: Take[] = [], over: Partial<CellData> = {}): CellData {
  const main = takes.find((t) => (t.slot ?? "main") === "main")
  const extra = takes.filter((t) => (t.slot ?? "main") !== "main")
  return {
    id, fileId: "f1", original: `${id} words`, translated: "", medium: "text",
    ...(main ? { selectedAudioId: takeId(id) } : {}),
    ...(extra.length > 0 ? { selectedBySlot: Object.fromEntries(extra.map((t) => [t.slot!, takeId(id, t.slot)])) } : {}),
    attachments: Object.fromEntries(takes.map((t) => {
      const slot = t.slot ?? "main"
      return [takeId(id, slot), {
        type: "audio", url: `frontier-audio://${id}-${slot}`, slot: slot === "main" ? "recording" : slot, durationMs: t.ms,
        ...(t.recordingsOffsetMs != null ? { recordingsOffsetMs: t.recordingsOffsetMs } : {}),
        ...(t.targetOffsetMs != null ? { targetOffsetMs: t.targetOffsetMs } : {}),
      }]
    })),
    ...over,
  } as unknown as CellData
}
const hide = (c: CellData) => ({ ...c, hidden: true }) as CellData

/** Drawing 1 and 3: five lines, each a 4 s take; music (a layer) starts on
 *  line 2, 1 s in, and runs 10 s, under lines 3 and 4. Line 3 is hidden. */
function drawn(l3: Take[] = [{ ms: 4_000 }], l4: Take[] = [{ ms: 4_000 }]): CellData[] {
  return [
    bookLine("l1", [{ ms: 4_000 }]),
    bookLine("l2", [{ ms: 4_000 }, { ms: 10_000, targetOffsetMs: 1_000, slot: MUSIC }]),
    hide(bookLine("l3", l3)),
    bookLine("l4", l4),
    bookLine("l5", [{ ms: 4_000 }]),
  ]
}
const fr = (lines: CellData[], cellId = "l3") => planShowLine({ cellId, timing: "audioFirst", lines, tracks: TRACKS })
const choice = (plan: ShowLinePlan, id: ShowChoice["id"]) => {
  if (plan.kind !== "choose") throw new Error(`no window: ${JSON.stringify(plan)}`)
  const c = plan.choices.find((x) => x.id === id)
  if (!c) throw new Error(`no ${id}`)
  return c
}
/** The run laid out after a choice's writes, with the line shown. */
function after(lines: CellData[], c: ShowChoice, cellId = "l3") {
  const placed = lines.map((cell) => {
    let out: CellData = cell.id === cellId ? { ...cell, hidden: false } : cell
    for (const p of c.writes.places.filter((x: ShowTakeMove) => x.cellId === cell.id)) {
      out = { ...out, attachments: { ...out.attachments, [p.audioId]: { ...out.attachments![p.audioId], recordingsOffsetMs: p.after.recordingsOffsetMs ?? undefined } } } as CellData
    }
    const room = c.writes.rooms.find((r) => r.cellId === cell.id)
    if (room) out = { ...out, recordingsRoomMs: room.roomMs ?? undefined } as CellData
    return out
  })
  return layOutProgramme(placed, TRACKS).programme
}
const starts = (prog: ReturnType<typeof after>) => prog.slots.map((s) => [s.cellId, Math.round(s.startSec * 1000) / 1000])

describe("following the recordings: no window (Part 4)", () => {
  it("when the line is the last of its run", () => {
    const lines = [bookLine("l1", [{ ms: 4_000 }]), hide(bookLine("l2", [{ ms: 4_000 }]))]
    expect(fr(lines, "l2")).toEqual({ kind: "show", why: "last" })
  })

  it("when the line after it would move less than 0.05 s (a line whose room was closed before it was hidden)", () => {
    const lines = [bookLine("l1", [{ ms: 4_000 }]), hide(bookLine("l2", [], { recordingsRoomMs: 0 } as Partial<CellData>)), bookLine("l3", [{ ms: 4_000 }])]
    expect(fr(lines, "l2")).toEqual({ kind: "show", why: "noMove" })
  })

  it("when the line is not laid out at all: a line with no times on a timed file", () => {
    const timed = (id: string, s: number, e: number) => ({ ...bookLine(id, [{ ms: 2_000 }]), startTime: s, endTime: e }) as CellData
    const lines = [timed("t1", 0, 2), hide(bookLine("t2", [{ ms: 2_000 }])), timed("t3", 2, 4)]
    expect(fr(lines, "t2")).toEqual({ kind: "show", why: "notLaidOut" })
  })

  it("when the line is not laid out at all: a cue file's subtitle, laid out from the heard lines", () => {
    // The run is the heard lines; the subtitle is not among them.
    expect(fr([bookLine("h1", [{ ms: 4_000 }]), bookLine("h2", [{ ms: 4_000 }])], "sub-3")).toEqual({ kind: "show", why: "notLaidOut" })
  })
})

// The owner (Nov 10, question 38): on a file with no audio at all, "Show cell"
// opens no window. Following the recordings such a file's lines are stand-ins
// laid out at reading pace, so the lines after a returning line do move on the
// timeline, but nothing anyone can hear moves, and the window says what you
// will hear move.
describe("following the recordings: nothing heard moves, so no window (question 38)", () => {
  const textOnly = (): CellData[] => [bookLine("l1"), bookLine("l2"), hide(bookLine("l3")), bookLine("l4"), bookLine("l5")]

  it("a text-only file: the lines after it move, but nothing of them is heard, so it is shown at once", () => {
    const lines = textOnly()
    const before = layOutProgramme(lines, TRACKS).programme
    const back = layOutProgramme(lines.map((c) => ({ ...c, hidden: false }) as CellData), TRACKS).programme
    // The stand-ins do move.
    expect(back.byCellId.get("l4")!.startSec - before.byCellId.get("l4")!.startSec).toBeGreaterThan(0.05)
    expect(fr(lines)).toEqual({ kind: "show", why: "noMove" })
  })

  it("the same file with one take anywhere among the lines that move: the window, as before", () => {
    for (const at of [3, 4]) {
      const lines = textOnly()
      lines[at] = bookLine(lines[at].id, [{ ms: 4_000 }])
      const plan = fr(lines)
      expect(plan, `a take on ${lines[at].id}`).toMatchObject({ kind: "choose", reason: { kind: "closedUp" }, recorded: false })
      expect(choice(plan, "makeRoom").consequence).toMatchObject({ kind: "moves", cellIds: ["l4", "l5"] })
    }
  })

  it("the same file with music on a line that moves, or a take on the returning line: it still asks", () => {
    const music = textOnly()
    music[4] = bookLine("l5", [{ ms: 2_000, targetOffsetMs: 0, slot: MUSIC }])
    expect(fr(music)).toMatchObject({ kind: "choose" })
    const take = textOnly()
    take[2] = hide(bookLine("l3", [{ ms: 4_000 }]))
    expect(fr(take)).toMatchObject({ kind: "choose", recorded: true })
  })
})

describe("following the recordings: the window (sections 3 and 5)", () => {
  it("offers Make room for it, then Bring it back without room — the first is the default", () => {
    const plan = fr(drawn())
    expect(plan).toMatchObject({ kind: "choose", timing: "audioFirst", reason: { kind: "closedUp" }, recorded: true })
    expect(plan.kind === "choose" && plan.choices.map((c) => c.id)).toEqual(["makeRoom", "withoutRoom"])
  })

  it("Make room for it writes nothing but the Show; lines 4 and 5 move 4.0 s later, and the music lines up as before", () => {
    const lines = drawn()
    const room = choice(fr(lines), "makeRoom")
    expect(room.writes).toEqual({ rooms: [], places: [], retimes: [] })
    expect(room.consequence).toEqual({ kind: "moves", cellIds: ["l4", "l5"], bySec: 4 })
    const prog = after(lines, room)
    expect(starts(prog)).toEqual([["l1", 0], ["l2", 4], ["l3", 8], ["l4", 12], ["l5", 16]])
    // The music: 5–15 s, ending inside line 4 as before it was hidden.
    const music = prog.byCellId.get("l2")!.layers![0]
    expect(4 + music.atSec).toBe(5)
  })

  it("Bring it back without room, with a take: line 4's take comes in over it, its place following the recordings only; nothing moves", () => {
    const lines = drawn()
    const without = choice(fr(lines), "withoutRoom")
    expect(without.writes.rooms).toEqual([])
    expect(without.writes.retimes).toEqual([])
    expect(without.writes.places).toEqual([
      { cellId: "l4", audioId: takeId("l4"), before: { targetOffsetMs: null, recordingsOffsetMs: null }, after: { targetOffsetMs: null, recordingsOffsetMs: -4_000 } },
    ])
    expect(without.consequence).toEqual({ kind: "over", cellId: "l4" })
    const prog = after(lines, without)
    expect(starts(prog)).toEqual([["l1", 0], ["l2", 4], ["l3", 8], ["l4", 8], ["l5", 12]])
    // Line 3 has no time of its own; its take plays on under line 4's, and
    // it is drawn as the marker at the seam (DECISIONS 8a).
    expect(prog.byCellId.get("l3")!.slotLenSec).toBe(0)
    const marks = emptyLineMarkers({ cells: lines.map((c) => ({ ...c, hidden: false }) as CellData), programme: prog, pxPerSec: 40, viewStartSec: 0, viewEndSec: 100 })
    expect(marks.map((m) => [m.cell.id, m.kind, m.atPx])).toEqual([["l3", "overlapped", 320]])
  })

  it("Bring it back without room, with no take: a room of 0, shown as the marker at the seam; nothing moves", () => {
    const lines = drawn([])
    const plan = fr(lines)
    expect(plan).toMatchObject({ kind: "choose", recorded: false })
    const without = choice(plan, "withoutRoom")
    expect(without.writes).toEqual({ rooms: [{ cellId: "l3", roomMs: 0 }], places: [], retimes: [] })
    expect(without.consequence).toEqual({ kind: "marker" })
    expect(starts(after(lines, without))).toEqual([["l1", 0], ["l2", 4], ["l3", 8], ["l4", 8], ["l5", 12]])
  })

  it("a returning take after a pause: the next take comes in only to its start, so the lines after still move by the pause — and say so", () => {
    // Line 3's take starts 1 s into its line: it needs 5 s.
    const lines = drawn([{ ms: 4_000, recordingsOffsetMs: 1_000 }])
    const plan = fr(lines)
    expect(choice(plan, "makeRoom").consequence).toEqual({ kind: "moves", cellIds: ["l4", "l5"], bySec: 5 })
    const without = choice(plan, "withoutRoom")
    expect(without.writes.places.map((p) => p.after.recordingsOffsetMs)).toEqual([-4_000])
    expect(without.consequence).toEqual({ kind: "moves", cellIds: ["l4", "l5"], bySec: 1 })
    expect(starts(after(lines, without))).toEqual([["l1", 0], ["l2", 4], ["l3", 8], ["l4", 9], ["l5", 13]])
  })

  it("every take of the next line moves, on every track — a second voice and its music too", () => {
    const lines = drawn([{ ms: 4_000 }], [{ ms: 4_000 }, { ms: 3_000, slot: VOICE }, { ms: 2_000, targetOffsetMs: 500, slot: MUSIC }])
    const without = choice(fr(lines), "withoutRoom")
    expect(without.writes.places.map((p) => [p.audioId, p.after.recordingsOffsetMs])).toEqual([
      [takeId("l4"), -4_000],
      [takeId("l4", VOICE), -4_000],
      [takeId("l4", MUSIC), -3_500],
    ])
    expect(without.consequence).toEqual({ kind: "over", cellId: "l4" })
    const l4 = after(lines, without).byCellId.get("l4")!
    expect(l4.startSec).toBe(8)
    // Its music stays 0.5 s into the line, where it was before.
    expect(l4.startSec + l4.layers!.find((l) => l.slot === MUSIC)!.atSec).toBe(8.5)
  })

  it("a split take on the next line: every piece moves by the same amount", () => {
    const lines = drawn()
    const l4 = lines[3]
    const second = "audio-l4-1700000500-piece.webm"
    lines[3] = {
      ...l4,
      attachments: {
        [takeId("l4")]: { ...l4.attachments![takeId("l4")], trimEndMs: 2_000 },
        [second]: { type: "audio", url: "frontier-audio://l4-main", slot: "recording", durationMs: 4_000, trimStartMs: 2_000, pieceOf: takeId("l4") },
      },
    } as CellData
    const without = choice(fr(lines), "withoutRoom")
    expect(without.writes.places.map((p) => p.audioId)).toEqual([takeId("l4"), second])
    expect(without.writes.places.every((p) => p.after.recordingsOffsetMs === (p.before.recordingsOffsetMs ?? 0) - 4_000)).toBe(true)
    expect(without.consequence).toEqual({ kind: "over", cellId: "l4" })
  })

  it("the next line has no take: its room is closed by as much instead, and nothing after it moves", () => {
    const lines = drawn([{ ms: 4_000 }], [])
    const without = choice(fr(lines), "withoutRoom")
    // Line 4 has no take; its stand-in here is its words' reading length, and
    // it ends where it ended while line 3 was hidden.
    const natural = layOutProgramme(lines, TRACKS).programme.byCellId.get("l4")!.slotLenSec
    expect(without.writes).toEqual({ rooms: [{ cellId: "l4", roomMs: Math.round((natural - 4) * 1000) }], places: [], retimes: [] })
    expect(without.consequence).toEqual({ kind: "narrows", cellId: "l4", bySec: 4 })
    const prog = after(lines, without)
    expect(prog.byCellId.get("l5")!.startSec).toBeCloseTo(layOutProgramme(lines, TRACKS).programme.byCellId.get("l5")!.startSec, 3)
  })

  it("the next line has no take and more room than it needs: it keeps the rest", () => {
    const lines = drawn([{ ms: 1_500 }], [])
    const natural = layOutProgramme(lines, TRACKS).programme.byCellId.get("l4")!.slotLenSec
    expect(natural).toBeGreaterThan(1.5)
    const without = choice(fr(lines), "withoutRoom")
    expect(without.writes.rooms).toEqual([{ cellId: "l4", roomMs: Math.round((natural - 1.5) * 1000) }])
    expect(without.consequence).toEqual({ kind: "narrows", cellId: "l4", bySec: 1.5 })
    // Line 5 is where it was.
    expect(after(lines, without).byCellId.get("l5")!.startSec).toBeCloseTo(12, 3)
  })

  it("changes the open language only: it writes rooms and takes' places following the recordings, never a line's times (DECISIONS 5)", () => {
    for (const lines of [drawn(), drawn([]), drawn([{ ms: 4_000 }], [])]) {
      const without = choice(fr(lines), "withoutRoom")
      expect(without.writes.retimes).toEqual([])
      for (const p of without.writes.places) expect(p.after.targetOffsetMs).toBe(p.before.targetOffsetMs)
    }
  })
})

// ── Following the source (section 4) ─────────────────────────────────────────

/** A subtitle line against a film: its own times. */
const cue = (id: string, start: number, end: number, over: Partial<CellData> = {}): CellData =>
  ({ id, fileId: "f1", original: id, translated: "", medium: "text", startTime: start, endTime: end, attachments: {}, ...over }) as unknown as CellData
/** Drawing 4: lines at 0–4, 4.5–8, 8.5–12 (hidden), 12.5–16, 16.5–20. */
const film = (l2End = 8, extra: CellData[] = [], l4Start = 12.5): CellData[] =>
  [cue("l1", 0, 4), cue("l2", 4.5, l2End), hide(cue("l3", 8.5, 12)), cue("l4", l4Start, 16), cue("l5", 16.5, 20), ...extra]
const fs = (lines: CellData[], mayRetime?: (id: string) => boolean) => planShowLine({ cellId: "l3", timing: "dubbing", lines, mayRetime })

describe("following the source: no window", () => {
  it("when nothing was moved across its time while it was hidden: it simply reappears", () => {
    expect(fs(film())).toEqual({ kind: "show", why: "free" })
  })

  it("when what runs into its time does so by less than 0.2 s (DECISIONS 4)", () => {
    expect(fs(film(8.69))).toEqual({ kind: "show", why: "free" })
    expect(fs(film(8.7))).toMatchObject({ kind: "choose" })
  })

  it("takes over its time do not count: takes may overlap", () => {
    const withTake = film().map((c) => c.id === "l2"
      ? ({ ...c, selectedAudioId: "audio-l2-take.webm", attachments: { "audio-l2-take.webm": { type: "audio", url: "x", durationMs: 6_000 } } } as unknown as CellData)
      : c)
    expect(fs(withTake)).toEqual({ kind: "show", why: "free" })
  })

  it("another hidden line over its time does not count: it is gone too", () => {
    expect(fs(film(8, [hide(cue("x", 9, 11))]))).toEqual({ kind: "show", why: "free" })
  })
})

describe("following the source: the window (drawing 4: line 2 stretched across where line 3 began)", () => {
  it("offers Give it its old time back, then Fit it into the space that's left — the first is the default", () => {
    const plan = fs(film(10))
    expect(plan).toMatchObject({ kind: "choose", timing: "dubbing", reason: { kind: "across", cellIds: ["l2"] } })
    expect(plan.kind === "choose" && plan.choices.map((c) => c.id)).toEqual(["oldTime", "fit"])
  })

  it("Give it its old time back trims line 2 to where line 3 starts — 8.5, its old end not being stored (DECISIONS 2)", () => {
    const old = choice(fs(film(10)), "oldTime")
    expect(old.writes).toEqual({
      rooms: [], places: [],
      retimes: [{ cellId: "l2", before: { start: 4.5, end: 10 }, after: { start: 4.5, end: 8.5 } }],
    })
    expect(old.consequence).toEqual({ kind: "trims", cellIds: ["l2"], side: "end" })
  })

  it("Fit it into the space that's left: line 3 starts where line 2 now ends, 2 s instead of 3.5 s", () => {
    const fit = choice(fs(film(10)), "fit")
    expect(fit.writes).toEqual({
      rooms: [], places: [],
      retimes: [{ cellId: "l3", before: { start: 8.5, end: 12 }, after: { start: 10, end: 12 } }],
    })
    expect(fit.consequence).toEqual({ kind: "shorter", fromSec: 3.5, toSec: 2 })
  })

  // Browser pass (Nov 10), 3b: its takes go with its start and keep their
  // length (SPEC Part 4), so a 3 s take fitted into 2 s plays 0.5 s over line
  // 4's, which the timeline draws red. The choice says so.
  it("Fit it into the space that's left, with a take longer than the space: says whose take it plays over, and by how much", () => {
    const withTake = (c: CellData) => ({ ...c, selectedAudioId: takeId(c.id), attachments: { [takeId(c.id)]: { type: "audio", url: `x-${c.id}`, slot: "recording", durationMs: 3_000 } } }) as unknown as CellData
    const fit = choice(fs(film(10).map(withTake)), "fit")
    expect(fit.consequence).toMatchObject({ kind: "shorter", fromSec: 3.5, toSec: 2, over: { cellId: "l4" } })
    expect(fit.consequence.kind === "shorter" && fit.consequence.over?.bySec).toBeCloseTo(0.5, 6)
    // A take that fits says nothing more.
    const short = (c: CellData) => (c.id === "l3" ? ({ ...withTake(c), attachments: { [takeId("l3")]: { type: "audio", url: "x", slot: "recording", durationMs: 2_000 } } } as unknown as CellData) : withTake(c))
    expect(choice(fs(film(10).map(short)), "fit").consequence).toEqual({ kind: "shorter", fromSec: 3.5, toSec: 2 })
  })

  it("a later line moved earlier into its time is trimmed to start where it ends", () => {
    const plan = fs(film(8, [], 11))
    expect(choice(plan, "oldTime").writes.retimes).toEqual([{ cellId: "l4", before: { start: 11, end: 16 }, after: { start: 12, end: 16 } }])
    expect(choice(plan, "oldTime").consequence).toEqual({ kind: "trims", cellIds: ["l4"], side: "start" })
    expect(choice(plan, "fit").writes.retimes[0].after).toEqual({ start: 8.5, end: 11 })
  })

  it("both sides: both are trimmed", () => {
    const old = choice(fs(film(10, [], 11)), "oldTime")
    expect(old.writes.retimes.map((r) => [r.cellId, r.after])).toEqual([["l2", { start: 4.5, end: 8.5 }], ["l4", { start: 12, end: 16 }]])
    expect(old.consequence).toEqual({ kind: "trims", cellIds: ["l2", "l4"], side: "both" })
  })
})

describe("following the source: what neither drawn choice can fix (DECISIONS 3)", () => {
  it("a line now wholly inside its time: only Fit it into the space that's left, into the largest free stretch", () => {
    const plan = fs(film(8, [cue("x", 9, 10)]))
    expect(plan.kind === "choose" && plan.choices.map((c) => c.id)).toEqual(["fit"])
    expect(choice(plan, "fit").writes.retimes[0].after).toEqual({ start: 10, end: 12 })
  })

  it("a neighbour's start that crossed its start: only Fit, when at least 0.2 s is free", () => {
    // Line 4 was moved to 8–9 s: after line 3 in the file, but starting before it.
    const lines = film().map((c) => (c.id === "l4" ? cue("l4", 8, 9) : c))
    const plan = fs(lines)
    expect(plan.kind === "choose" && plan.choices.map((c) => c.id)).toEqual(["fit"])
    expect(choice(plan, "fit").writes.retimes[0].after).toEqual({ start: 9, end: 12 })
  })

  it("a neighbour's start that crossed its start and covers its time: it comes back over that line", () => {
    expect(fs(film(8, [], 8))).toEqual({ kind: "over", cellId: "l4" })
  })

  it("with under 0.2 s free: it comes back over that line, and nothing else is offered", () => {
    expect(fs(film(8, [cue("x", 8.6, 11.9)]))).toEqual({ kind: "over", cellId: "x" })
  })
})

describe("following the source: locked timings", () => {
  it("offers only the retimes allowed", () => {
    const plan = fs(film(10), (id) => id === "l3")
    expect(plan.kind === "choose" && plan.choices.map((c) => c.id)).toEqual(["fit"])
    const neighbourOnly = fs(film(10), (id) => id !== "l3")
    expect(neighbourOnly.kind === "choose" && neighbourOnly.choices.map((c) => c.id)).toEqual(["oldTime"])
  })

  // Fourth review (Nov 10), finding 4's older sibling: it comes back over the
  // line across its time, and the person confirms that, as when nothing can
  // make room.
  it("with none allowed, it comes back over the line across its time, confirmed", () => {
    expect(fs(film(10), () => false)).toEqual({ kind: "over", cellId: "l2" })
  })
})

// The window opens from the Text table, with no timeline on screen: the lines
// are read on demand from the store, and laid out the way the timeline would.
describe("showLineInputFor — the lines, as the timeline lays them out", () => {
  const book = drawn()
  const CHAPTERS = [{ key: "RUT 1", cellIds: ["l1", "l2", "l3"] }, { key: "RUT 2", cellIds: ["l4", "l5"] }]

  it("a book is laid out one chapter at a time: the last line of its chapter comes back with no window", () => {
    const input = showLineInputFor({ cellId: "l3", timing: "audioFirst", fileLines: book, heardLines: null, book: { chapters: CHAPTERS, countStructural: true }, tracks: TRACKS })
    expect(input.lines.map((c) => c.id)).toEqual(["l1", "l2", "l3"])
    expect(input.lines.find((c) => c.id === "l3")?.hidden).toBe(true)
    expect(planShowLine(input)).toEqual({ kind: "show", why: "last" })
  })

  it("a book whose chapter goes on: the window, as for the whole file", () => {
    const input = showLineInputFor({ cellId: "l3", timing: "audioFirst", fileLines: book, heardLines: null, book: { chapters: [{ key: "RUT 1", cellIds: book.map((c) => c.id) }], countStructural: true }, tracks: TRACKS })
    expect(planShowLine(input)).toMatchObject({ kind: "choose" })
  })

  it("a heading the project does not count, with no take, is not laid out: no window", () => {
    const lines = [bookLine("l1", [{ ms: 4_000 }]), hide(bookLine("h", [], { type: "heading" } as Partial<CellData>)), bookLine("l2", [{ ms: 4_000 }])]
    const input = showLineInputFor({ cellId: "h", timing: "audioFirst", fileLines: lines, heardLines: null, book: { chapters: [], countStructural: false } })
    expect(planShowLine(input)).toEqual({ kind: "show", why: "notLaidOut" })
  })

  it("a file with a cue file, following the recordings: laid out from the heard lines, so no window", () => {
    const heard = [bookLine("h1", [{ ms: 4_000 }]), bookLine("h2", [{ ms: 4_000 }])]
    const input = showLineInputFor({ cellId: "l3", timing: "audioFirst", fileLines: book, heardLines: heard, book: null, tracks: TRACKS })
    expect(planShowLine(input)).toEqual({ kind: "show", why: "notLaidOut" })
  })

  // Review (Nov 10), finding 7: on this build the timeline and Play lay a
  // file with a cue file out from its own lines, so the workspace hands the
  // planner and Hide's reset no heard lines (`showLineHeardLines`, pinned in
  // ProjectWorkspace.hiddenLines.test.ts). With those inputs, Show asks and
  // Hide puts the next line back, as on any file.
  it("a file with a cue file whose own lines are laid out (this build's timeline): Show asks, and Hide puts the next line back", () => {
    const lines = drawn()
    const input = showLineInputFor({ cellId: "l3", timing: "audioFirst", fileLines: lines, heardLines: null, book: null, tracks: TRACKS })
    expect(planShowLine(input)).toMatchObject({ kind: "choose", reason: { kind: "closedUp" } })
    const shownLines = drawn([{ ms: 4_000 }], [{ ms: 4_000, recordingsOffsetMs: -4_000 }]).map((c) => ({ ...c, hidden: false }) as CellData)
    const run = recordingsRunFor({ cellId: "l3", fileLines: shownLines, heardLines: null, book: null })
    expect(hideLineResets({ cellId: "l3", lines: run, tracks: TRACKS }).map((m) => m.after.recordingsOffsetMs)).toEqual([0])
  })

  it("following the source: the file's own lines, with who may retime them", () => {
    const mayRetime = () => false
    const input = showLineInputFor({ cellId: "l3", timing: "dubbing", fileLines: film(10), heardLines: [], book: null, mayRetime })
    expect(input.lines.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4", "l5"])
    expect(planShowLine(input)).toEqual({ kind: "over", cellId: "l2" })
  })
})

// AQU-2503 (DECISIONS 9): hiding the line the next line comes in over would
// make it come in over the line before instead. So Hide puts the next line's
// takes back on their own start — the whole line, as one, so everything on it
// keeps its place against the line's start — in the same Undo step.
describe("hideLineResets — Hide puts the next line back on its own start", () => {
  const shownLines = (l3: Take[] = [{ ms: 4_000 }], l4: Take[] = [{ ms: 4_000 }]) => drawn(l3, l4).map((c) => ({ ...c, hidden: false }) as CellData)
  const hideAndLayOut = (lines: CellData[], moves: ShowTakeMove[]) => {
    const placed = lines.map((cell) => {
      let out: CellData = cell.id === "l3" ? { ...cell, hidden: true } : cell
      for (const m of moves.filter((x) => x.cellId === cell.id)) {
        out = { ...out, attachments: { ...out.attachments, [m.audioId]: { ...out.attachments![m.audioId], recordingsOffsetMs: m.after.recordingsOffsetMs ?? undefined } } } as CellData
      }
      return out
    })
    return layOutProgramme(placed, TRACKS).programme
  }

  it("after Bring it back without room: every take of line 4 goes back by the pull, exactly as before", () => {
    const lines = shownLines([{ ms: 4_000 }], [{ ms: 4_000, recordingsOffsetMs: -4_000 }, { ms: 2_000, targetOffsetMs: 500, recordingsOffsetMs: -3_500, slot: MUSIC }])
    const moves = hideLineResets({ cellId: "l3", lines, tracks: TRACKS })
    expect(moves.map((m) => [m.audioId, m.before.recordingsOffsetMs, m.after.recordingsOffsetMs])).toEqual([
      [takeId("l4"), -4_000, 0],
      [takeId("l4", MUSIC), -3_500, 500],
    ])
    const prog = hideAndLayOut(lines, moves)
    // Line 4 starts on its own start, at the end of line 2 — not over it.
    expect(starts(prog)).toEqual([["l1", 0], ["l2", 4], ["l4", 8], ["l5", 12]])
    expect(prog.byCellId.get("l2")!.slotLenSec).toBe(4)
  })

  it("a take dragged over it by hand: the line goes back as one, its music keeping its place against the line's start", () => {
    const lines = shownLines([{ ms: 4_000 }], [{ ms: 4_000, recordingsOffsetMs: -1_000 }, { ms: 2_000, targetOffsetMs: 500, slot: MUSIC }])
    const moves = hideLineResets({ cellId: "l3", lines, tracks: TRACKS })
    expect(moves.map((m) => [m.audioId, m.after.recordingsOffsetMs])).toEqual([[takeId("l4"), 0], [takeId("l4", MUSIC), 1_500]])
  })

  it("nothing when the next line does not come in over it", () => {
    expect(hideLineResets({ cellId: "l3", lines: shownLines(), tracks: TRACKS })).toEqual([])
  })

  // Review (Nov 10), finding 6: over an unrecorded line a pull-back reads as
  // none, but its number is still on the take; with that line hidden it would
  // apply against the line before. Hide puts it where it is read now.
  it("hiding an empty line the next take still carries a pull-back over: the take is put where it is heard now", () => {
    const lines = shownLines([], [{ ms: 4_000, recordingsOffsetMs: -2_000 }])
    const moves = hideLineResets({ cellId: "l3", lines, tracks: TRACKS })
    expect(moves.map((m) => [m.audioId, m.before.recordingsOffsetMs, m.after.recordingsOffsetMs])).toEqual([[takeId("l4"), -2_000, 0]])
    const prog = hideAndLayOut(lines, moves)
    // Line 4 starts at the end of line 2, not 2 s over it.
    expect(prog.byCellId.get("l4")!.startSec).toBe(8)
    expect(prog.byCellId.get("l2")!.slotLenSec).toBe(4)
  })

  it("nothing for the last line, or a line not laid out", () => {
    expect(hideLineResets({ cellId: "l5", lines: shownLines(), tracks: TRACKS })).toEqual([])
    expect(hideLineResets({ cellId: "nope", lines: shownLines(), tracks: TRACKS })).toEqual([])
  })
})

// Review (Nov 10), finding 10: the window's choices are worked out again when
// "Show line" is pressed. What was shown is applied only if it still holds.
describe("confirmShowPlan — Show line plans again", () => {
  const shown = fr(drawn())

  it("nothing changed: the choice picked is applied, from the plan worked out now", () => {
    const now = fr(drawn())
    const out = confirmShowPlan(shown, now, "withoutRoom")
    expect(out.kind).toBe("apply")
    expect(out.kind === "apply" && out.choice?.id).toBe("withoutRoom")
  })

  it("something moved meanwhile (a collaborator dragged line 4's take): the window asks again with the new plan", () => {
    const moved = drawn().map((c) => (c.id === "l4" ? bookLine("l4", [{ ms: 4_000, recordingsOffsetMs: 300 }]) : c))
    const now = fr(moved)
    const out = confirmShowPlan(shown, now, "withoutRoom")
    expect(out).toEqual({ kind: "ask", plan: now })
  })

  it("no choice is needed any more: it is shown with nothing else written", () => {
    expect(confirmShowPlan(shown, { kind: "show", why: "noMove" }, "withoutRoom")).toEqual({ kind: "apply", choice: null })
  })

  // Fourth review (Nov 10), finding 4: "Bring it back without room" stopped
  // being possible while the window was open (a collaborator put music on
  // line 4). Show line never makes room without saying so: it shows the one
  // way left, as the confirmation, and the person confirms again.
  it("the way picked is no longer possible: it asks again with the one way left, never doing the other silently", () => {
    const now = fr(drawn([{ ms: 4_000 }], [{ ms: 2_000, targetOffsetMs: 0, slot: MUSIC }]))
    expect(now.kind === "choose" && now.choices.map((c) => c.id)).toEqual(["makeRoom"])
    expect(confirmShowPlan(shown, now, "withoutRoom")).toEqual({ kind: "ask", plan: now })
  })

  it("following the source, timings locked meanwhile: it asks again, saying it comes back over the line", () => {
    const before = fs(film(10))
    const now = fs(film(10), () => false)
    expect(confirmShowPlan(before, now, "oldTime")).toEqual({ kind: "ask", plan: { kind: "over", cellId: "l2" } })
  })
})

// Review (Nov 10), finding 5: a take is moved from the place the LAYOUT reads
// now, never its raw stored number. A take placed 1 s before its line
// following the source (common in LOTE's sermons) reads as on its line here.
describe("places are read from the layout (review, finding 5)", () => {
  const PIECE = "audio-l4-1700000500-piece.webm"
  /** Line 4's take cut in two (2 s + 2 s), each placed 1 s before the line following the source. */
  const cutL4 = (lines: CellData[]) => lines.map((c) => {
    if (c.id !== "l4") return c
    return {
      ...c,
      attachments: {
        [takeId("l4")]: { type: "audio", url: "frontier-audio://l4-main", slot: "recording", durationMs: 4_000, trimEndMs: 2_000, targetOffsetMs: -1_000 },
        [PIECE]: { type: "audio", url: "frontier-audio://l4-main", slot: "recording", durationMs: 4_000, trimStartMs: 2_000, targetOffsetMs: -1_000, pieceOf: takeId("l4") },
      },
    } as CellData
  })
  const pieceStarts = (prog: ReturnType<typeof after>) => {
    const l4 = prog.byCellId.get("l4")!
    return (l4.targetPieces ?? []).map((p) => l4.startSec + p.atSec)
  }

  it("a take placed before its line following the source is pulled back by the line's length, no more", () => {
    const lines = drawn([{ ms: 4_000 }], [{ ms: 4_000, targetOffsetMs: -1_000 }])
    const without = choice(fr(lines), "withoutRoom")
    expect(without.writes.places.map((p) => p.after.recordingsOffsetMs)).toEqual([-4_000])
    expect(without.consequence).toEqual({ kind: "over", cellId: "l4" })
    expect(starts(after(lines, without))).toEqual([["l1", 0], ["l2", 4], ["l3", 8], ["l4", 8], ["l5", 12]])
  })

  it("a cut take's pieces keep their arrangement: never one over the other", () => {
    const lines = cutL4(drawn())
    const hiddenProg = layOutProgramme(lines, TRACKS).programme
    expect(pieceStarts(hiddenProg)).toEqual([8, 10])
    const without = choice(fr(lines), "withoutRoom")
    expect(without.writes.places.map((p) => p.after.recordingsOffsetMs)).toEqual([-4_000, -4_000])
    expect(pieceStarts(after(lines, without))).toEqual([8, 10])
    expect(without.consequence).toEqual({ kind: "over", cellId: "l4" })
  })

  it("Hide's reset: the line goes back as it was laid out — its main take and its second voice keep their places against each other", () => {
    // l4: a main take placed 1 s before the line following the source (read
    // as on the line), and a second voice pulled 0.5 s back over line 3.
    const lines = drawn([{ ms: 4_000 }], [{ ms: 4_000, targetOffsetMs: -1_000 }, { ms: 3_000, recordingsOffsetMs: -500, slot: VOICE }]).map((c) => ({ ...c, hidden: false }) as CellData)
    const laid = layOutProgramme(lines, TRACKS).programme.byCellId.get("l4")!
    const mainAt = laid.startSec + (laid.targetLeadSec ?? 0)
    const voiceAt = laid.startSec + laid.layers!.find((l) => l.slot === VOICE)!.atSec
    expect(mainAt - voiceAt).toBeCloseTo(0.5, 5)
    const moves = hideLineResets({ cellId: "l3", lines, tracks: TRACKS })
    expect(moves.map((m) => [m.audioId, m.after.recordingsOffsetMs])).toEqual([[takeId("l4"), 500], [takeId("l4", VOICE), 0]])
  })
})

// Review (Nov 10), finding 8: the window's line says a line moves only when
// what you HEAR of it moves — not when only its card's edge does.
describe("the consequence is what you hear (review, finding 8)", () => {
  it("a pause before the next take absorbs the change: nothing you hear moves, so it says so", () => {
    const lines = drawn([{ ms: 4_000 }], [{ ms: 4_000, recordingsOffsetMs: 500 }])
    const without = choice(fr(lines), "withoutRoom")
    const prog = after(lines, without)
    const l4 = prog.byCellId.get("l4")!
    // Its take is heard at 8.5 s, as while line 3 was hidden; line 5 at 12.5.
    expect(l4.startSec + (l4.targetLeadSec ?? 0)).toBeCloseTo(8.5, 5)
    expect(prog.byCellId.get("l5")!.startSec).toBeCloseTo(12.5, 5)
    expect(without.consequence).toEqual({ kind: "over", cellId: "l4" })
  })

  it("Make room for it says how far what you hear moves", () => {
    const lines = drawn([{ ms: 4_000 }], [{ ms: 4_000, recordingsOffsetMs: 500 }])
    expect(choice(fr(lines), "makeRoom").consequence).toEqual({ kind: "moves", cellIds: ["l4", "l5"], bySec: 4 })
  })
})

// Review (Nov 10), finding 4: when the next line has no take, "without room"
// can keep the lines after it in place only by closing the next line's room —
// which cuts its original, and moves its music later. It is offered only when
// nothing of the next line is heard and its room takes the whole length;
// otherwise the window offers "Make room for it" alone.
describe("without room when the next line has no take (review, finding 4)", () => {
  const ids = (plan: ShowLinePlan) => (plan.kind === "choose" ? plan.choices.map((c) => c.id) : plan.kind)

  // Sam (Nov 10): with "Make room for it" the only way, the person still sees
  // how it comes back and confirms: one choice, the confirmation.
  it("a next line with an original of its own: only Make room for it, confirmed", () => {
    const SRC = "audio-f1-1690000000-shared.mp3"
    const l4 = { ...bookLine("l4", []), attachments: { [SRC]: { type: "audio", url: "frontier-audio://src" } }, medium: "media", startTime: 0, endTime: 4 } as unknown as CellData
    // A file of media lines (an imported recording), each with its section.
    const media = (c: CellData, s: number) => ({ ...c, medium: "media", startTime: s, endTime: s + 4, attachments: { ...c.attachments, [SRC]: { type: "audio", url: "frontier-audio://src" } } }) as unknown as CellData
    const lines = drawn().map((c, i) => (c.id === "l4" ? { ...l4, startTime: 12, endTime: 16 } as CellData : media(c, i * 4)))
    expect(ids(fr(lines))).toEqual(["makeRoom"])
  })

  it("a next line with music on it: only Make room for it, confirmed", () => {
    expect(ids(fr(drawn([{ ms: 4_000 }], [{ ms: 2_000, targetOffsetMs: 0, slot: MUSIC }])))).toEqual(["makeRoom"])
  })

  it("a returning line longer than the next line's room: only Make room for it, confirmed", () => {
    expect(ids(fr(drawn([{ ms: 9_000 }], [])))).toEqual(["makeRoom"])
  })

  it("a next line with nothing heard, and room enough: offered, and nothing after it moves", () => {
    const plan = fr(drawn([{ ms: 4_000 }], []))
    expect(ids(plan)).toEqual(["makeRoom", "withoutRoom"])
    expect(choice(plan, "withoutRoom").consequence).toMatchObject({ kind: "narrows", cellId: "l4" })
  })
})

// Second review (Nov 10), finding 6: on a file with an imported recording,
// following the recordings, every line has its original (its own part of the
// recording). "Bring it back without room" leaves the returning line no room,
// which cuts its original to nothing, while the window said "Nothing moves".
// The rule finding 4 set for the next line holds for the returning line too:
// without room moves and cuts nothing, so where it would cut an original it
// is not offered.
describe("without room never cuts an original (second review, finding 6)", () => {
  const SRC = "audio-f1-1690000000-shared.mp3"
  const ids = (plan: ShowLinePlan) => (plan.kind === "choose" ? plan.choices.map((c) => c.id) : plan.kind)
  /** The drawn lines as media lines of one imported recording, each with its section. */
  const withOriginals = (lines: CellData[]) => lines.map((c, i) => ({
    ...c, medium: "media", startTime: i * 4, endTime: i * 4 + 4,
    attachments: { ...c.attachments, [SRC]: { type: "audio", url: "frontier-audio://src" } },
  }) as unknown as CellData)

  it("the returning line has its original and a take: only Make room for it, confirmed", () => {
    const lines = withOriginals(drawn())
    // What without room would do: line 3's original is left no time at all.
    const pulled = lines.map((c) => (c.id === "l4"
      ? { ...c, attachments: { ...c.attachments, [takeId("l4")]: { ...c.attachments![takeId("l4")], recordingsOffsetMs: -4_000 } } }
      : c.id === "l3" ? { ...c, hidden: false } : c) as CellData)
    const l3 = layOutProgramme(pulled, TRACKS).programme.byCellId.get("l3")!
    expect(l3.sourceWindow!.end - l3.sourceWindow!.start).toBe(0)
    const plan = fr(lines)
    expect(ids(plan)).toEqual(["makeRoom"])
    // What the confirmation says: the lines after it move later by its room.
    expect(choice(plan, "makeRoom").consequence).toEqual({ kind: "moves", cellIds: ["l4", "l5"], bySec: 4 })
  })

  it("the returning line has its original and no take: only Make room for it, confirmed", () => {
    expect(ids(fr(withOriginals(drawn([]))))).toEqual(["makeRoom"])
  })

  it("with no originals (a book, a subtitle file), both are offered, as drawn", () => {
    expect(ids(fr(drawn()))).toEqual(["makeRoom", "withoutRoom"])
    expect(ids(fr(drawn([])))).toEqual(["makeRoom", "withoutRoom"])
  })
})

// Second review (Nov 10), finding 9: the one-line consequence names a line by
// where it is seen to start — its sound, or, for a line nothing of which is
// heard yet, its card. "Make room for it" named only lines whose sound
// moves, so a line nobody has recorded was left out though its card moved.
describe("the consequence names every line seen to move (second review, finding 9)", () => {
  it("Make room for it: a line with no take yet moves with the rest, and is named", () => {
    const lines = drawn([{ ms: 4_000 }], [])
    const room = choice(fr(lines), "makeRoom")
    expect(room.consequence).toEqual({ kind: "moves", cellIds: ["l4", "l5"], bySec: 4 })
    const prog = after(lines, room)
    expect(prog.byCellId.get("l4")!.startSec).toBe(12)
  })

  it("Bring it back without room still judges a recorded line by its sound: a pause before its take keeps it where it was", () => {
    const lines = drawn([{ ms: 4_000 }], [{ ms: 4_000, recordingsOffsetMs: 500 }])
    expect(choice(fr(lines), "withoutRoom").consequence).toEqual({ kind: "over", cellId: "l4" })
  })

  // Third review (Nov 10), finding 7: a returning take changes the reading
  // pace an unrecorded line's stand-in is laid out at, so the lines after it
  // need not all move by as much. Then no one number is said of them (fourth
  // review, finding 9: one sentence).
  it("Make room for it with an unrecorded line before recorded ones: the lines are uneven, and no one number is said of them", () => {
    const lines = [
      bookLine("l1", [{ ms: 4_000 }]),
      bookLine("l2", [{ ms: 4_000 }]),
      hide(bookLine("l3", [{ ms: 2_000 }])),
      bookLine("l4", [], { original: "twelve chars" } as Partial<CellData>),
      bookLine("l5", [{ ms: 4_000 }]),
      bookLine("l6", [{ ms: 4_000 }]),
    ]
    const room = choice(fr(lines), "makeRoom")
    const c = room.consequence
    if (c.kind !== "moves") throw new Error(JSON.stringify(c))
    expect(c.cellIds).toEqual(["l4", "l5", "l6"])
    const before = layOutProgramme(lines, TRACKS).programme
    const prog = after(lines, room)
    const moved = (id: string) => prog.byCellId.get(id)!.startSec - before.byCellId.get(id)!.startSec
    // The stand-in's card moves by another amount than the recorded lines do.
    expect(Math.abs(moved("l4") - moved("l5"))).toBeGreaterThan(0.05)
    expect(moved("l6")).toBeCloseTo(moved("l5"), 3)
    expect(c.uneven).toBe(true)
  })

  it("when every line named moves by the same seconds, no line is singled out", () => {
    const room = choice(fr(drawn()), "makeRoom")
    expect(room.consequence).toEqual({ kind: "moves", cellIds: ["l4", "l5"], bySec: 4 })
  })
})

// Review (Nov 10), finding 10: pressing "Show line" works the plan out again
// from the lines as they are then — the real planner and layout here, as the
// workspace's window runs it — and writes nothing in another file.
describe("pressing Show line (review, finding 10)", () => {
  const opened = (lines: CellData[]) => {
    const plan = fr(lines)
    if (plan.kind === "show") throw new Error("no window")
    return plan
  }
  const press = (shown: ReturnType<typeof opened>, now: () => ShowLinePlan, over: Partial<Parameters<typeof pressShowLine>[0]> = {}) =>
    pressShowLine({ shown, choiceId: "withoutRoom", openedInFileId: "f1", openFileId: "f1", stillHidden: true, replan: now, ...over })

  it("nothing changed meanwhile: the choice pressed is applied", () => {
    const lines = drawn()
    const shown = opened(lines)
    expect(press(shown, () => fr(lines))).toEqual({ kind: "apply", choice: choice(shown, "withoutRoom") })
  })

  it("a collaborator dragged line 4's take meanwhile: it asks again, from where the take is now, and the drag is never written over", () => {
    const lines = drawn()
    const shown = opened(lines)
    expect(choice(shown, "withoutRoom").writes.places[0].after.recordingsOffsetMs).toBe(-4_000)
    const dragged = drawn(undefined, [{ ms: 4_000, recordingsOffsetMs: 1_000 }])
    const settled = press(shown, () => fr(dragged))
    if (settled.kind !== "ask") throw new Error(`asked nothing: ${settled.kind}`)
    expect(choice(settled.plan, "withoutRoom").writes.places[0]).toMatchObject({
      before: { recordingsOffsetMs: 1_000 },
      after: { recordingsOffsetMs: -3_000 },
    })
  })

  it("no choice is needed any more: the line is just shown", () => {
    const lines = drawn()
    const shown = opened(lines)
    // Line 3 is the last line now: the lines after it were removed.
    const now = lines.slice(0, 3)
    expect(press(shown, () => fr(now))).toEqual({ kind: "apply", choice: null })
  })

  it("opened in another file than the one open now: nothing, and nothing is worked out there", () => {
    let planned = 0
    const settled = press(opened(drawn()), () => { planned++; return fr(drawn()) }, { openFileId: "f2" })
    expect(settled).toEqual({ kind: "nothing" })
    expect(planned).toBe(0)
  })

  it("someone else showed the line meanwhile: nothing", () => {
    expect(press(opened(drawn()), () => fr(drawn()), { stillHidden: false })).toEqual({ kind: "nothing" })
  })
})
