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
import { changeWithWrites, placesPutBack, putBackPlaces, showLineStepHandlers, showLineWithWrites, showWritesAnything, type ShowLineStepContext, type WrittenWith } from "./show-line-steps"
import type { StoredTakePlace, TakePlaceData } from "./take-steps"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { ShowLineWrites } from "@/lib/timeline/show-line"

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
}

let world: World
const key = (cellId: string, audioId: string) => `${cellId}|${audioId}`
const refused = vi.fn()

const att = (cellId: string, audioId: string) => {
  const p = world.places.get(key(cellId, audioId))
  return p ? ({ type: "audio", url: "x", targetOffsetMs: p.targetOffsetMs ?? undefined, recordingsOffsetMs: p.recordingsOffsetMs ?? undefined } as unknown as CodexCellAttachment) : null
}
const applyPlace = async (cellId: string, audioId: string, place: StoredTakePlace) => {
  world.log.push(`place ${cellId}=${place.recordingsOffsetMs}`)
  world.places.set(key(cellId, audioId), place)
}
/** The workspace's one hide and show (`applyCellHidden`): a hide applies
 *  the line's resets, and what is written with the change is put back if it
 *  is refused — through the real `changeWithWrites`. */
const setHidden = async (cellId: string, hidden: boolean, writtenWith?: WrittenWith) => {
  const heals = hidden ? (world.resets.get(cellId) ?? []) : []
  const reset: WrittenWith | undefined = heals.length > 0
    ? {
        write: () => Promise.all(heals.map((h) => applyPlace(h.cellId, h.audioId, { targetOffsetMs: h.after, recordingsOffsetMs: h.recordingsAfter ?? null }))),
        putBack: () => putBackPlaces({ readTake: att, applyPlace }, heals),
      }
    : undefined
  const ok = await changeWithWrites(async () => {
    world.log.push(`${hidden ? "hide" : "show"} ${cellId}`)
    const took = hidden ? world.hideOk : world.showOk
    if (took) world.hidden.set(cellId, hidden)
    return took
  }, [reset, writtenWith])
  return { ok, heals }
}

const ctx = (): ShowLineStepContext => ({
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
  refused,
})

beforeEach(async () => {
  resetHistoryForTests()
  await clearHistoryStoreForTests()
  setHistoryScope("p1", "sam")
  await historyReady()
  refused.mockClear()
  world = {
    hidden: new Map([["l2", false], ["l3", true], ["l4", false]]),
    timing: new Map([["l2", { startMs: 4500, endMs: 10000 }], ["l3", { startMs: 8500, endMs: 12000 }]]),
    rooms: new Map(),
    places: new Map([[key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: null }]]),
    log: [],
    resets: new Map(),
    showOk: true,
    hideOk: true,
  }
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
  it("a refused Show takes its writes back and says so: the next line is not left over the line before", async () => {
    world.showOk = false
    const ok = await showLineWithWrites(ctx(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    expect(ok).toBe(false)
    expect(world.log).toEqual(["place l4=-4000", "show l3", "place l4=null"])
    expect(world.places.get(key("l4", "t4"))).toEqual({ targetOffsetMs: null, recordingsOffsetMs: null })
    expect(world.hidden.get("l3")).toBe(true)
    expect(refused).toHaveBeenCalledTimes(1)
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
    world.hidden.set("l3", false)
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
    world.hidden.set("l3", true)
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
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed" })
  })

  it("Undo of a Hide that put the next line back: it stays on its own start, and the step is skipped", async () => {
    world.hidden.set("l3", false)
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -1500 })
    world.resets.set("l3", [l4Reset])
    await setHidden("l3", true)
    recordStep<RowHiddenData>({ kind: "row.hidden", data: { cellId: "l3", hidden: true, heals: [l4Reset] }, labelKey: "editor.history.stepHideRow" })
    world.showOk = false
    const r = await undoLast()
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(0)
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed" })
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
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed" })
  })

  it("a refused Hide puts its reset of the next line back", async () => {
    world.hidden.set("l3", true)
    await setHidden("l3", false)
    recordStep<RowHiddenData>({ kind: "row.hidden", data: { cellId: "l3", hidden: false }, labelKey: "editor.history.stepShowRow" })
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -1500 })
    world.resets.set("l3", [l4Reset])
    world.hideOk = false
    const r = await undoLast()
    expect(world.hidden.get("l3")).toBe(false)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-1500)
    expect(r?.outcome).toEqual({ kind: "skipped", reason: "notAllowed" })
  })
})
