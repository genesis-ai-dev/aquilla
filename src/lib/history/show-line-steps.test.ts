// AQU-2503 (Sam, Nov 9): a hidden line brought back with a choice that writes
// something is ONE Undo step, all or nothing (review, Nov 10, finding 6); a
// refused Show takes its writes back (finding 9); and every hide — "Hide
// cell", an Undo of a Show, a Redo of a Hide — puts the next line back on its
// own start when it came in over the line (DECISIONS 9), its Undo putting it
// back. The real step handlers, over a small in-memory world.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { historyReady, historyView, recordStep, redoLast, registerStepKinds, resetHistoryForTests, setHistoryScope, undoLast } from "./history"
import { clearHistoryStoreForTests } from "./history-store"
import { rowStepHandlers, type RowHiddenData, type RowTiming } from "./row-steps"
import { changeVisibility, placesPutBack, putBackPlaces, showLineStepHandlers, showLineWithWrites, showWritesAnything, type ShowLineStepContext, type WrittenWith } from "./show-line-steps"
import type { StoredTakePlace, TakePlaceData } from "./take-steps"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { CellData } from "@/hooks/useCells"
import { InsufficientRoleError } from "@/lib/sync/events-emit"
import { planShowLine, type ShowLineWrites } from "@/lib/timeline/show-line"

interface World {
  hidden: Map<string, boolean>
  timing: Map<string, RowTiming>
  rooms: Map<string, number | null>
  places: Map<string, StoredTakePlace>
  /** Every write, in the order it was started. */
  log: string[]
  /** What the next hide of a line resets (DECISIONS 9), by line. */
  resets: Map<string, TakePlaceData[]>
  /** Whether the server takes the next Show, and the next Hide. */
  showOk: boolean
  hideOk: boolean
  /** What the server has: whether each line is hidden (`hidden` is what this
   *  device shows). */
  server: Map<string, boolean>
  /** Whether this person may show and hide lines (the menus' role check). */
  mayChange: boolean
  /** The flush gave up before the next change was sent (offline, or older
   *  changes first): its refusal comes later, through `refuseLater`. */
  answersLater: boolean
  /** What queuing the next change throws, if anything. */
  emitThrows: Error | null
  refuseLater: (() => void) | null
  /** Every message said, in order. */
  said: string[]
}

let world: World
const key = (cellId: string, audioId: string) => `${cellId}|${audioId}`

const att = (cellId: string, audioId: string) => {
  const p = world.places.get(key(cellId, audioId))
  return p ? ({ type: "audio", url: "x", targetOffsetMs: p.targetOffsetMs ?? undefined, recordingsOffsetMs: p.recordingsOffsetMs ?? undefined } as unknown as CodexCellAttachment) : null
}
const applyPlace = async (cellId: string, audioId: string, place: StoredTakePlace) => {
  world.log.push(`place ${cellId}=${place.recordingsOffsetMs}`)
  world.places.set(key(cellId, audioId), place)
}
/** A line hidden or shown, here and on the server alike. */
const lineIs = (cellId: string, hidden: boolean) => {
  world.hidden.set(cellId, hidden)
  world.server.set(cellId, hidden)
}

/** The workspace's one hide and show (`applyCellHidden`), through the real
 *  `changeVisibility`: a hide applies the line's resets; the change is
 *  painted, queued (logged) and settled by the world's server; refused, the
 *  line is read back from the server and what was written with it put back. */
const setHidden = async (cellId: string, hidden: boolean, writtenWith?: WrittenWith, step?: object) => {
  const heals = hidden ? (world.resets.get(cellId) ?? []) : []
  const reset: WrittenWith | undefined = heals.length > 0
    ? {
        write: () => Promise.all(heals.map((h) => applyPlace(h.cellId, h.audioId, { targetOffsetMs: h.after, recordingsOffsetMs: h.recordingsAfter ?? null }))),
        putBack: () => putBackPlaces({ readTake: att, applyPlace }, heals),
      }
    : undefined
  const ok = await changeVisibility({
    mayChange: world.mayChange,
    paint: () => {
      const was = world.hidden.get(cellId)
      if (was === undefined) return null
      world.hidden.set(cellId, hidden)
      return was
    },
    emit: async () => {
      if (world.emitThrows) throw world.emitThrows
      world.log.push(`${hidden ? "hide" : "show"} ${cellId}`)
      return `ev-${world.log.length}`
    },
    settle: async (_eventId, refusedLater) => {
      if (world.answersLater) {
        world.refuseLater = () => refusedLater({ status: 403, reason: "role" })
        return { kind: "accepted" }
      }
      if (!(hidden ? world.hideOk : world.showOk)) return { kind: "refused", status: 403, reason: "role" }
      world.server.set(cellId, hidden)
      return { kind: "accepted" }
    },
    readBack: () => { world.hidden.set(cellId, world.server.get(cellId)!) },
    sayRefused: (forbidden) => world.said.push(`${forbidden ? "forbidden" : "failed"} ${hidden ? "hide" : "show"}`),
    step,
  }, [reset, writtenWith])
  return { ok, heals }
}

const ctx = (): ShowLineStepContext => ({
  mayChange: () => world.mayChange,
  readHidden: (cellId) => world.hidden.get(cellId) ?? null,
  readTiming: (cellId) => world.timing.get(cellId) ?? null,
  readRoom: (cellId) => (world.hidden.has(cellId) ? (world.rooms.get(cellId) ?? null) : undefined),
  readTake: att,
  rowMode: () => "text",
  applyRooms: async (rooms) => {
    for (const r of rooms) { world.log.push(`room ${r.cellId}=${r.roomMs}`); world.rooms.set(r.cellId, r.roomMs) }
  },
  applyPlace,
  applyRetime: async (cellId, startSec, endSec) => {
    world.log.push(`retime ${cellId}=${startSec}-${endSec}`)
    world.timing.set(cellId, { startMs: startSec * 1000, endMs: endSec * 1000 })
  },
  setHidden,
})

beforeEach(async () => {
  resetHistoryForTests()
  await clearHistoryStoreForTests()
  setHistoryScope("p1", "sam")
  await historyReady()
  world = {
    hidden: new Map([["l2", false], ["l3", true], ["l4", false]]),
    timing: new Map([["l2", { startMs: 4500, endMs: 10000 }], ["l3", { startMs: 8500, endMs: 12000 }]]),
    rooms: new Map(),
    places: new Map([[key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: null }]]),
    log: [],
    resets: new Map(),
    showOk: true,
    hideOk: true,
    server: new Map(),
    mayChange: true,
    answersLater: false,
    emitThrows: null,
    refuseLater: null,
    said: [],
  }
  world.server = new Map(world.hidden)
  registerStepKinds({
    ...rowStepHandlers({
      readRow: (cellId) => world.hidden.has(cellId)
        ? { hidden: world.hidden.get(cellId)!, timing: world.timing.get(cellId) ?? null, anchorCellId: null, hasWork: true }
        : null,
      retime: vi.fn(),
      setHidden,
      putBack: (heals) => placesPutBack({ readTake: att, applyPlace }, heals),
      remove: vi.fn(), restore: vi.fn(), repoint: vi.fn(),
    }),
    ...showLineStepHandlers(ctx()),
  })
})

const NONE: ShowLineWrites = { rooms: [], places: [], retimes: [] }
const withoutRoomTake: ShowLineWrites = {
  ...NONE,
  places: [{ cellId: "l4", audioId: "t4", before: { targetOffsetMs: null, recordingsOffsetMs: null }, after: { targetOffsetMs: null, recordingsOffsetMs: -4000 } }],
}
/** Line 4 came in 1.5 s over line 3: hiding line 3 puts it back on its own start. */
const l4Reset: TakePlaceData = { cellId: "l4", audioId: "t4", before: null, after: null, recordingsBefore: -1500, recordingsAfter: 0 }

describe("showLineWithWrites", () => {
  it("knows when a choice writes nothing but the Show (Make room for it stays the plain show step)", () => {
    expect(showWritesAnything(NONE)).toBe(false)
    expect(showWritesAnything(withoutRoomTake)).toBe(true)
  })

  it("starts every write before the Show, so they are sent ahead of it", async () => {
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    expect(world.log).toEqual(["place l4=-4000", "show l3"])
    expect(world.hidden.get("l3")).toBe(false)
  })

  it("is one Undo step, named as a show: Undo puts the takes back, then hides the line again", async () => {
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    expect(historyView().undoSteps).toHaveLength(1)
    expect(historyView().nextUndo?.labelKey).toBe("editor.history.stepShowRow")
    world.log = []
    await undoLast()
    expect(world.log).toEqual(["place l4=null", "hide l3"])
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))).toEqual({ targetOffsetMs: null, recordingsOffsetMs: null })
  })

  it("Redo shows it and writes them again, ahead of the Show as the first time", async () => {
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    await undoLast()
    world.log = []
    await redoLast()
    expect(world.log).toEqual(["place l4=-4000", "show l3"])
    expect(world.hidden.get("l3")).toBe(false)
  })

  it("a room of 0 (a line with no take), undone with the Show", async () => {
    await showLineWithWrites(ctx(), { cellId: "l3", writes: { ...NONE, rooms: [{ cellId: "l3", roomMs: 0 }] }, fileId: "f1" })
    expect(world.rooms.get("l3")).toBe(0)
    await undoLast()
    expect(world.rooms.get("l3")).toBeNull()
    expect(world.hidden.get("l3")).toBe(true)
  })

  it("old time back: the neighbour's retime, undone with the Show", async () => {
    const writes: ShowLineWrites = { ...NONE, retimes: [{ cellId: "l2", before: { start: 4.5, end: 10 }, after: { start: 4.5, end: 8.5 } }] }
    await showLineWithWrites(ctx(), { cellId: "l3", writes, fileId: "f1" })
    expect(world.timing.get("l2")).toEqual({ startMs: 4500, endMs: 8500 })
    world.log = []
    await undoLast()
    expect(world.log).toEqual(["retime l2=4.5-10", "hide l3"])
    expect(world.timing.get("l2")).toEqual({ startMs: 4500, endMs: 10000 })
  })

  // Review (Nov 10), finding 6: never half an Undo.
  it("all or nothing: a part someone changed since leaves the whole step alone — the line stays shown, nothing is put back", async () => {
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -3800 })
    world.log = []
    await undoLast()
    expect(world.log).toEqual([])
    expect(world.hidden.get("l3")).toBe(false)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-3800)
  })

  // Review (Nov 10), finding 9.
  // (The workspace's one hide says it was refused, once: second review, finding 10.)
  it("a refused Show takes its writes back: the next line is not left over the line before", async () => {
    world.showOk = false
    const ok = await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    expect(ok).toBe(false)
    expect(world.log).toEqual(["place l4=-4000", "show l3", "place l4=null"])
    expect(world.places.get(key("l4", "t4"))).toEqual({ targetOffsetMs: null, recordingsOffsetMs: null })
    expect(world.hidden.get("l3")).toBe(true)
  })

  it("a refused Show leaves no step to undo", async () => {
    world.showOk = false
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    world.log = []
    await undoLast()
    expect(world.log).not.toContain("hide l3")
  })

  it("the Undo's hide resets the next line too, and Redo puts it back (DECISIONS 9)", async () => {
    const writes: ShowLineWrites = { ...NONE, rooms: [{ cellId: "l3", roomMs: 0 }] }
    await showLineWithWrites(ctx(), { cellId: "l3", writes, fileId: "f1" })
    // Meanwhile line 4 was dragged 1.5 s over line 3.
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -1500 })
    world.resets.set("l3", [l4Reset])
    await undoLast()
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(0)
    world.resets.clear()
    await redoLast()
    expect(world.hidden.get("l3")).toBe(false)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-1500)
  })
})

// Review (Nov 10), finding 6: DECISIONS 9 on every way a line becomes hidden.
describe("the plain row step puts the next line back whichever way the line is hidden", () => {
  beforeEach(() => {
    lineIs("l3", false)
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -1500 })
    world.resets.set("l3", [l4Reset])
  })

  it("Hide cell: the step carries the reset; Undo shows the line and puts the next line back over it, ahead of the Show", async () => {
    await setHidden("l3", true)
    recordStep<RowHiddenData>({ kind: "row.hidden", data: { cellId: "l3", hidden: true, heals: [l4Reset] }, labelKey: "editor.history.stepHideRow" })
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(0)
    world.log = []
    await undoLast()
    expect(world.log).toEqual(["place l4=-1500", "show l3"])
  })

  it("Undo of a Show (Make room): the hide resets the next line; Redo of the Show puts it back", async () => {
    lineIs("l3", true)
    await setHidden("l3", false)
    recordStep<RowHiddenData>({ kind: "row.hidden", data: { cellId: "l3", hidden: false }, labelKey: "editor.history.stepShowRow" })
    // A contributor then drags line 4 over line 3 (-1500, as set above).
    await undoLast()
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(0)
    world.resets.clear()
    await redoLast()
    expect(world.hidden.get("l3")).toBe(false)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-1500)
  })

  it("Redo of a Hide resets again", async () => {
    await setHidden("l3", true)
    recordStep<RowHiddenData>({ kind: "row.hidden", data: { cellId: "l3", hidden: true, heals: [l4Reset] }, labelKey: "editor.history.stepHideRow" })
    await undoLast()
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-1500)
    await redoLast()
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(0)
  })

  it("a place someone moved since is left where they put it", async () => {
    await setHidden("l3", true)
    recordStep<RowHiddenData>({ kind: "row.hidden", data: { cellId: "l3", hidden: true, heals: [l4Reset] }, labelKey: "editor.history.stepHideRow" })
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: 300 })
    await undoLast()
    expect(world.hidden.get("l3")).toBe(false)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(300)
  })
})

// The owner (Nov 10, question 38): on a file with no audio at all, "Show cell"
// opens no window. It is the plain show step, as any Show with nothing to
// move, and Undo takes the line away again.
describe("a text-only file's Show (question 38)", () => {
  it("is instant, by the real planner: the plain show step, and Undo hides the line again", async () => {
    const line = (id: string, hidden = false) =>
      ({ id, fileId: "f1", original: `${id} words`, translated: "", medium: "text", attachments: {}, ...(hidden ? { hidden: true } : {}) }) as unknown as CellData
    const plan = planShowLine({ cellId: "l3", timing: "audioFirst", lines: [line("l1"), line("l2"), line("l3", true), line("l4"), line("l5")] })
    expect(plan).toEqual({ kind: "show", why: "noMove" })
    // What the workspace does with it (`applyShowChoice` with no choice).
    await setHidden("l3", false)
    recordStep<RowHiddenData>({ kind: "row.hidden", data: { cellId: "l3", hidden: false }, labelKey: "editor.history.stepShowRow" })
    expect(world.hidden.get("l3")).toBe(false)
    await undoLast()
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.server.get("l3")).toBe(true)
  })
})

// Second review (Nov 10), finding 4: a refused Show changes nothing around the
// line, whichever path asked for it — the first Show, a Redo, an Undo of a Hide.
describe("a refused Show during Undo or Redo changes nothing around the line", () => {
  it("Redo of Bring it back without room: the next line is not pulled back, and the step is skipped", async () => {
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    await undoLast()
    world.showOk = false
    const r = await redoLast()
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))).toEqual({ targetOffsetMs: null, recordingsOffsetMs: null })
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed", reported: true })
  })

  it("Undo of a Hide that put the next line back: it stays on its own start, and the step is skipped", async () => {
    lineIs("l3", false)
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -1500 })
    world.resets.set("l3", [l4Reset])
    await setHidden("l3", true)
    recordStep<RowHiddenData>({ kind: "row.hidden", data: { cellId: "l3", hidden: true, heals: [l4Reset] }, labelKey: "editor.history.stepHideRow" })
    world.showOk = false
    const r = await undoLast()
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(0)
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed", reported: true })
  })

  it("Redo of a Show whose Undo put the next line back: refused, it stays where the Undo's hide put it", async () => {
    const writes: ShowLineWrites = { ...NONE, rooms: [{ cellId: "l3", roomMs: 0 }] }
    await showLineWithWrites(ctx(), { cellId: "l3", writes, fileId: "f1" })
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -1500 })
    world.resets.set("l3", [l4Reset])
    await undoLast()
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(0)
    world.resets.clear()
    world.showOk = false
    await redoLast()
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(0)
    expect(world.rooms.get("l3")).toBeNull()
  })

  // The same rule the other way: a refused Hide changes nothing around the line.
  it("Undo of Bring it back without room, the hide refused: the line stays shown with its room as it was", async () => {
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    world.hideOk = false
    const r = await undoLast()
    expect(world.hidden.get("l3")).toBe(false)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-4000)
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed", reported: true })
  })

  it("a refused Hide puts its reset of the next line back", async () => {
    lineIs("l3", true)
    await setHidden("l3", false)
    recordStep<RowHiddenData>({ kind: "row.hidden", data: { cellId: "l3", hidden: false }, labelKey: "editor.history.stepShowRow" })
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -1500 })
    world.resets.set("l3", [l4Reset])
    world.hideOk = false
    const r = await undoLast()
    expect(world.hidden.get("l3")).toBe(false)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-1500)
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed", reported: true })
  })
})

// Third review (Nov 10): a Show or a Hide happens whole or changes nothing,
// decided by its own refusal whenever that arrives, and a refusal never fights
// a newer edit. Someone who cannot make it never starts it. One message. (That
// a refusal is matched to the change it names, never to another change in the
// same send, is lib/sync/settle-own-event.test.ts, through the real outbox.)
describe("a Show or a Hide happens whole or changes nothing (third review)", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0))

  it("someone who may not show or hide lines never starts it: nothing is painted, written or sent, and one message says why", async () => {
    world.mayChange = false
    const ok = await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    expect(ok).toBe(false)
    expect(world.log).toEqual([])
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))).toEqual({ targetOffsetMs: null, recordingsOffsetMs: null })
    expect(world.said).toEqual(["forbidden show"])
    await flush()
    expect(historyView().undoSteps).toHaveLength(0)
  })

  it("a refusal heard after the flush gave up on it puts the writes back then, and the line is read back as the server has it", async () => {
    world.answersLater = true
    expect(await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })).toBe(true)
    expect(world.hidden.get("l3")).toBe(false)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-4000)
    world.refuseLater!()
    await flush()
    expect(world.places.get(key("l4", "t4"))).toEqual({ targetOffsetMs: null, recordingsOffsetMs: null })
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.said).toEqual(["forbidden show"])
  })

  // Finding 5.
  it("a late refusal never puts the next line back over a drag made since", async () => {
    world.answersLater = true
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -2500 })
    world.refuseLater!()
    await flush()
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-2500)
    expect(world.hidden.get("l3")).toBe(true)
  })

  it("nor a neighbour retimed since back to its old time, while the parts nobody touched go back", async () => {
    world.answersLater = true
    const writes: ShowLineWrites = {
      ...NONE,
      rooms: [{ cellId: "l3", roomMs: 0 }],
      retimes: [{ cellId: "l2", before: { start: 4.5, end: 10 }, after: { start: 4.5, end: 8.5 } }],
    }
    await showLineWithWrites(ctx(), { cellId: "l3", writes, fileId: "f1" })
    world.timing.set("l2", { startMs: 4500, endMs: 7000 })
    world.refuseLater!()
    await flush()
    expect(world.timing.get("l2")).toEqual({ startMs: 4500, endMs: 7000 })
    expect(world.rooms.get("l3")).toBeNull()
  })

  it("a refusal heard twice is acted on and said once", async () => {
    world.answersLater = true
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    const refuse = world.refuseLater!
    refuse()
    refuse()
    await flush()
    expect(world.said).toEqual(["forbidden show"])
    expect(world.log.filter((l) => l === "place l4=null")).toHaveLength(1)
  })

  // Finding 8.
  it("a refused Undo or Redo is said once: the skipped step is marked as said", async () => {
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    await undoLast()
    world.showOk = false
    const r = await redoLast()
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed", reported: true })
    expect(world.said).toEqual(["forbidden show"])
  })
})

// Fourth review (Nov 10), finding 3: the role check comes before any write, on
// every path — the first Show (above), Undo and Redo. Someone whose role was
// lowered during the session changes nothing, and is told once.
describe("someone who may no longer show or hide lines changes nothing, on every path", () => {
  beforeEach(async () => {
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
  })

  it("Undo of Bring it back without room: the next line is not moved back, the line stays shown", async () => {
    world.mayChange = false
    world.log = []
    const r = await undoLast()
    expect(world.log).toEqual([])
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-4000)
    expect(world.hidden.get("l3")).toBe(false)
    expect(world.said).toEqual(["forbidden hide"])
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed", reported: true })
  })

  it("Redo of it: the next line is not pulled back, the line stays hidden", async () => {
    await undoLast()
    world.mayChange = false
    world.log = []
    const r = await redoLast()
    expect(world.log).toEqual([])
    expect(world.places.get(key("l4", "t4"))).toEqual({ targetOffsetMs: null, recordingsOffsetMs: null })
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.said).toEqual(["forbidden show"])
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed", reported: true })
  })

  it("Undo of a Hide that put the next line back: the next line is not moved, the line stays hidden", async () => {
    lineIs("l3", false)
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -1500 })
    world.resets.set("l3", [l4Reset])
    await setHidden("l3", true)
    recordStep<RowHiddenData>({ kind: "row.hidden", data: { cellId: "l3", hidden: true, heals: [l4Reset] }, labelKey: "editor.history.stepHideRow" })
    world.mayChange = false
    world.log = []
    const r = await undoLast()
    expect(world.log).toEqual([])
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(0)
    expect(world.hidden.get("l3")).toBe(true)
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed", reported: true })
  })
})

// Fourth review (Nov 10), finding 8: "You don't have permission" only when it
// is the role that refused it.
describe("a Show that cannot be queued says why truly", () => {
  it("refused at the role floor before it is queued: the permission message", async () => {
    world.emitThrows = new InsufficientRoleError("source.cell.visibility.set", 1, 3)
    expect(await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })).toBe(false)
    expect(world.said).toEqual(["forbidden show"])
  })

  it("the outbox could not write it (storage full): it could not be shown, not a permission refusal", async () => {
    world.emitThrows = new DOMException("The quota has been exceeded.", "QuotaExceededError")
    expect(await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })).toBe(false)
    expect(world.said).toEqual(["failed show"])
    expect(world.places.get(key("l4", "t4"))).toEqual({ targetOffsetMs: null, recordingsOffsetMs: null })
  })
})

// Fourth review (Nov 10), finding 7: a Show or Hide refused after it was taken
// for done (its save had gone on in the background) is said once, when the
// refusal comes, and its step is taken off Undo and Redo then — so Undo never
// later says "it was changed since" of a change that never happened.
describe("a change refused after it was taken for done leaves no step behind", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0))

  it("the first Show: its step is taken off Undo", async () => {
    world.answersLater = true
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    expect(historyView().undoSteps).toHaveLength(1)
    world.refuseLater!()
    await flush()
    expect(historyView().undoSteps).toHaveLength(0)
    expect(world.said).toEqual(["forbidden show"])
  })

  it("an Undo (its hide refused later): the step is taken off Redo, and the line is read back as shown", async () => {
    await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    world.answersLater = true
    await undoLast()
    expect(historyView().redoSteps).toHaveLength(1)
    world.refuseLater!()
    await flush()
    expect(historyView().redoSteps).toHaveLength(0)
    expect(historyView().undoSteps).toHaveLength(0)
    expect(world.hidden.get("l3")).toBe(false)
    expect(world.said).toEqual(["forbidden hide"])
  })

  it("a plain row step's Redo (Hide, refused later): taken off Undo", async () => {
    lineIs("l3", false)
    await setHidden("l3", true)
    const data: RowHiddenData = { cellId: "l3", hidden: true }
    recordStep<RowHiddenData>({ kind: "row.hidden", data, labelKey: "editor.history.stepHideRow" })
    await undoLast()
    world.answersLater = true
    await redoLast()
    expect(historyView().undoSteps).toHaveLength(1)
    world.refuseLater!()
    await flush()
    expect(historyView().undoSteps).toHaveLength(0)
  })
})
