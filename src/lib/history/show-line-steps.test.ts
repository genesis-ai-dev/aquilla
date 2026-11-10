// AQU-2503 (Sam, Nov 9): a hidden line brought back with a choice that writes
// something is one Undo step: Undo puts the writes back and hides it again;
// Redo shows it and writes them again. The real step handlers, over a small
// in-memory world.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { historyReady, historyView, redoLast, registerStepKinds, resetHistoryForTests, setHistoryScope, undoLast } from "./history"
import { clearHistoryStoreForTests } from "./history-store"
import { lineRoomStepHandlers } from "./line-room-steps"
import { rowStepHandlers, type RowTiming } from "./row-steps"
import { takeStepHandlers, type StoredTakePlace } from "./take-steps"
import { hideLineWithResets, showLineWithWrites, showWritesAnything, type ShowLineWriter } from "./show-line-steps"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { ShowLineWrites } from "@/lib/timeline/show-line"

interface World {
  hidden: Map<string, boolean>
  timing: Map<string, RowTiming>
  rooms: Map<string, number | null>
  places: Map<string, StoredTakePlace>
  /** Every write, in the order it was started. */
  log: string[]
}

let world: World
const key = (cellId: string, audioId: string) => `${cellId}|${audioId}`

function writer(showOk = true): ShowLineWriter {
  return {
    readRoom: (cellId) => (world.hidden.has(cellId) ? (world.rooms.get(cellId) ?? null) : undefined),
    rowMode: () => "text",
    applyRooms: async (rooms) => {
      for (const r of rooms) { world.log.push(`room ${r.cellId}=${r.roomMs}`); world.rooms.set(r.cellId, r.roomMs) }
    },
    applyPlace: async (cellId, audioId, place) => {
      world.log.push(`place ${cellId}=${place.recordingsOffsetMs}`)
      world.places.set(key(cellId, audioId), place)
    },
    applyRetime: async (cellId, startSec, endSec) => {
      world.log.push(`retime ${cellId}=${startSec}-${endSec}`)
      world.timing.set(cellId, { startMs: startSec * 1000, endMs: endSec * 1000 })
    },
    show: async (cellId) => {
      world.log.push(`show ${cellId}`)
      if (showOk) world.hidden.set(cellId, false)
      return showOk
    },
  }
}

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
  }
  const att = (cellId: string, audioId: string) => {
    const p = world.places.get(key(cellId, audioId))
    return p ? ({ type: "audio", url: "x", targetOffsetMs: p.targetOffsetMs ?? undefined, recordingsOffsetMs: p.recordingsOffsetMs ?? undefined } as unknown as CodexCellAttachment) : null
  }
  const w = writer()
  registerStepKinds({
    ...rowStepHandlers({
      readRow: (cellId) => world.hidden.has(cellId)
        ? { hidden: world.hidden.get(cellId)!, timing: world.timing.get(cellId) ?? null, anchorCellId: null, hasWork: true }
        : null,
      retime: async (cellId, _mode, timing) => { await w.applyRetime(cellId, timing.startMs / 1000, timing.endMs / 1000) },
      setHidden: async (cellId, hidden) => { world.log.push(`${hidden ? "hide" : "show"} ${cellId}`); world.hidden.set(cellId, hidden) },
      remove: vi.fn(), restore: vi.fn(), repoint: vi.fn(),
    }),
    ...takeStepHandlers({
      readTake: att, selectedIn: () => null, applyTrim: vi.fn(), applyPlace: w.applyPlace,
      cut: vi.fn(), uncut: vi.fn(), newPieceId: () => "", select: vi.fn(), remove: vi.fn(), rename: vi.fn(),
    }),
    ...lineRoomStepHandlers({ readRoom: w.readRoom, applyRooms: w.applyRooms, readTake: att, applyPlace: w.applyPlace }),
  })
})

const NONE: ShowLineWrites = { rooms: [], places: [], retimes: [] }
const withoutRoomTake: ShowLineWrites = {
  ...NONE,
  places: [{ cellId: "l4", audioId: "t4", before: { targetOffsetMs: null, recordingsOffsetMs: null }, after: { targetOffsetMs: null, recordingsOffsetMs: -4000 } }],
}

describe("showLineWithWrites", () => {
  it("knows when a choice writes nothing but the Show (Make room for it stays the plain show step)", () => {
    expect(showWritesAnything(NONE)).toBe(false)
    expect(showWritesAnything(withoutRoomTake)).toBe(true)
  })

  it("starts every write before the Show, so they are sent ahead of it", async () => {
    await showLineWithWrites(writer(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    expect(world.log).toEqual(["place l4=-4000", "show l3"])
    expect(world.hidden.get("l3")).toBe(false)
  })

  it("is one Undo step, named as a show: Undo puts the takes back, then hides the line again", async () => {
    await showLineWithWrites(writer(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    expect(historyView().undoSteps).toHaveLength(1)
    expect(historyView().nextUndo?.labelKey).toBe("editor.history.stepShowRow")
    world.log = []
    await undoLast()
    expect(world.log).toEqual(["place l4=null", "hide l3"])
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))).toEqual({ targetOffsetMs: null, recordingsOffsetMs: null })
  })

  it("Redo shows it and writes them again", async () => {
    await showLineWithWrites(writer(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    await undoLast()
    world.log = []
    await redoLast()
    expect(world.log).toEqual(["show l3", "place l4=-4000"])
    expect(world.hidden.get("l3")).toBe(false)
  })

  it("a room of 0 (a line with no take), undone with the Show", async () => {
    await showLineWithWrites(writer(), { cellId: "l3", writes: { ...NONE, rooms: [{ cellId: "l3", roomMs: 0 }] }, fileId: "f1" })
    expect(world.rooms.get("l3")).toBe(0)
    await undoLast()
    expect(world.rooms.get("l3")).toBeNull()
    expect(world.hidden.get("l3")).toBe(true)
  })

  it("old time back: the neighbour's retime, undone with the Show", async () => {
    const writes: ShowLineWrites = { ...NONE, retimes: [{ cellId: "l2", before: { start: 4.5, end: 10 }, after: { start: 4.5, end: 8.5 } }] }
    await showLineWithWrites(writer(), { cellId: "l3", writes, fileId: "f1" })
    expect(world.timing.get("l2")).toEqual({ startMs: 4500, endMs: 8500 })
    world.log = []
    await undoLast()
    expect(world.log).toEqual(["retime l2=4.5-10", "hide l3"])
    expect(world.timing.get("l2")).toEqual({ startMs: 4500, endMs: 10000 })
  })

  it("a part someone changed since is left alone; the rest is undone", async () => {
    await showLineWithWrites(writer(), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -1000 })
    await undoLast()
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(-1000)
    expect(world.hidden.get("l3")).toBe(true)
  })

  it("a Show the server refused: Undo has no line to hide again", async () => {
    await showLineWithWrites(writer(false), { cellId: "l3", writes: withoutRoomTake, fileId: "f1" })
    world.log = []
    await undoLast()
    expect(world.log).not.toContain("hide l3")
  })
})

// AQU-2503 (DECISIONS 9): Hide puts the next line back on its own start, in the
// same Undo step.
describe("hideLineWithResets", () => {
  const pulled = { cellId: "l4", audioId: "t4", before: { targetOffsetMs: null, recordingsOffsetMs: -4000 }, after: { targetOffsetMs: null, recordingsOffsetMs: 0 } }
  const hider = () => ({
    applyPlace: writer().applyPlace,
    hide: async (cellId: string) => { world.log.push(`hide ${cellId}`); world.hidden.set(cellId, true); return true },
  })

  beforeEach(() => {
    world.hidden.set("l3", false)
    world.places.set(key("l4", "t4"), { targetOffsetMs: null, recordingsOffsetMs: -4000 })
  })

  it("hides the line and puts the next line back, as one Undo step named as a hide", async () => {
    await hideLineWithResets(hider(), { cellId: "l3", places: [pulled], fileId: "f1" })
    expect(world.hidden.get("l3")).toBe(true)
    expect(world.places.get(key("l4", "t4"))?.recordingsOffsetMs).toBe(0)
    expect(historyView().undoSteps).toHaveLength(1)
    expect(historyView().nextUndo?.labelKey).toBe("editor.history.stepHideRow")
  })

  it("Undo shows the line again, directly, then pulls the next line back over it", async () => {
    await hideLineWithResets(hider(), { cellId: "l3", places: [pulled], fileId: "f1" })
    world.log = []
    await undoLast()
    expect(world.log).toEqual(["show l3", "place l4=-4000"])
    expect(world.hidden.get("l3")).toBe(false)
  })
})
