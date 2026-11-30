// AQU-2668 (board 75) and AQU-2670 (board 84): the Station editor's volume
// line and its smooth zoom.
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { useStationEditor } from "./useStationEditor"
import type { StationHost, StationTake } from "./station-host"
import type { StationTarget } from "@/lib/station/target"

vi.mock("@/lib/station/load", () => ({
  loadStationPcm: async () => ({ data: new Float32Array(48_000 * 6), rate: 48_000, duration: 6, peak: 1 }),
  putStationPcm: (_id: string, p: unknown) => p,
  pcmKey: (u: string) => u,
}))

afterEach(() => localStorage.clear())

const ID = "t.wav"
const LINE: { atMs: number; db: number | null }[] = [{ atMs: 1000, db: 0 }, { atMs: 2000, db: -6 }, { atMs: 3000, db: 0 }]

function take(gainPoints: typeof LINE | null, gainDb: number | null = null): StationTake {
  const att = { url: `frontier-audio://${ID}`, type: "audio", slot: "recording", durationMs: 6000, gainDb, fadeInMs: 300, gainPoints }
  return {
    fileId: "f1",
    cell: { id: "c1", fileId: "f1", attachments: { [ID]: att } } as unknown as StationTake["cell"],
    att: att as StationTake["att"],
  }
}
const target: StationTarget = { fileId: "f1", cellId: "c1", audioId: ID }

async function open(tk: StationTake) {
  const host = { project: { id: "p1" }, username: "ana", editable: true, getSyncToken: async () => "jwt", readTake: () => tk, trim: vi.fn(async () => {}), setLevel: vi.fn(async () => {}) } as unknown as StationHost
  const view = renderHook(() => useStationEditor(host, tk, target, false))
  await waitFor(() => expect(view.result.current.status).toBe("ready"))
  return { host, view }
}

describe("the Station's volume line (AQU-2668)", () => {
  it("saves a shaped line as one level, keeping the stored fades", async () => {
    const { host, view } = await open(take(null))
    const next = [{ atMs: 1234.5678, db: -3 }]
    await act(async () => { await view.result.current.commitLine(next) })
    expect(host.setLevel).toHaveBeenCalledWith("c1", ID, { gainDb: null, fadeInMs: 300, fadeOutMs: null, gainPoints: [{ atMs: 1234.568, db: -3 }] })
  })

  it("an unchanged line saves nothing", async () => {
    const { host, view } = await open(take(LINE))
    await act(async () => { await view.result.current.commitLine(LINE.map((p) => ({ ...p }))) })
    expect(host.setLevel).not.toHaveBeenCalled()
  })

  it("removing the last point leaves the take flat at that point's level", async () => {
    const { host, view } = await open(take([{ atMs: 1000, db: -4.5 }], -4.5))
    await act(async () => { await view.result.current.deletePoint(0) })
    expect(host.setLevel).toHaveBeenCalledWith("c1", ID, { gainDb: -4.5, fadeInMs: 300, fadeOutMs: null, gainPoints: null })
  })

  it("− and + on a shaped line move every point by 3 dB; silence stays silent", async () => {
    const { host, view } = await open(take([{ atMs: 0, db: null }, { atMs: 1000, db: 22 }]))
    await act(async () => { await view.result.current.shiftPoints(3) })
    expect(host.setLevel).toHaveBeenCalledWith("c1", ID, expect.objectContaining({ gainPoints: [{ atMs: 0, db: null }, { atMs: 1000, db: 24 }] }))
  })

  it("picking a point clears the audio selection, and selecting audio clears the point (⌫ means one thing)", async () => {
    const { view } = await open(take(LINE))
    act(() => view.result.current.select(1, 2))
    act(() => view.result.current.pickPoint(1))
    expect(view.result.current.sel).toBeNull()
    expect(view.result.current.selPoint).toBe(1)
    act(() => view.result.current.select(3, 3))
    expect(view.result.current.selPoint).toBeNull()
  })

  it("plays and draws a line being dragged before it is saved", async () => {
    const { view } = await open(take(LINE))
    act(() => view.result.current.setLivePoints([{ atMs: 500, db: -12 }]))
    expect(view.result.current.clip.line).toEqual([{ atMs: 500, db: -12 }])
    expect(view.result.current.points).toEqual([{ atMs: 500, db: -12 }])
  })
})

describe("the volume's full range (Sam, Nov 30: −∞ to +24 dB)", () => {
  it("a flat volume inside −12…+6 stays a flat volume", async () => {
    const { host, view } = await open(take(null))
    await act(async () => { await view.result.current.commitLevel({ ...view.result.current.level, gainDb: -9 }) })
    expect(host.setLevel).toHaveBeenCalledWith("c1", ID, { gainDb: -9, fadeInMs: 300, fadeOutMs: null })
  })

  it("a flat volume louder than +6, quieter than −12, or silent is saved as one point at the start", async () => {
    for (const [want, db] of [[20, 20], [24.2, 24], [-30, -30], [-Infinity, null]] as const) {
      const { host, view } = await open(take(null))
      await act(async () => { await view.result.current.commitLevel({ ...view.result.current.level, gainDb: want }) })
      expect(host.setLevel).toHaveBeenCalledWith("c1", ID, { gainDb: null, fadeInMs: 300, fadeOutMs: null, gainPoints: [{ atMs: 0, db }] })
    }
  })

  it("a point at +20 is saved as it is", async () => {
    const { host, view } = await open(take(null))
    await act(async () => { await view.result.current.commitLine([{ atMs: 1000, db: 20 }, { atMs: 2000, db: 30 }]) })
    expect(host.setLevel).toHaveBeenCalledWith("c1", ID, expect.objectContaining({ gainPoints: [{ atMs: 1000, db: 20 }, { atMs: 2000, db: 24 }] }))
  })
})

describe("an insert moves the volume line (Sam, Nov 30)", () => {
  it("plays and draws the points after an insert later by its length, holds the level across it, and Undo puts both back", async () => {
    const { view } = await open(take(LINE))
    act(() => view.result.current.select(1.5, 1.5))
    act(() => view.result.current.insertAudio("rec-1", { data: new Float32Array(48_000), rate: 48_000, duration: 1, peak: 1 } as never, { kind: "recording", label: "New recording" } as never))
    const ed = view.result.current
    // Sam, Nov 30: the line stays editable while the insert waits unsaved.
    expect(ed.lineEditable).toBe(true)
    const line = ed.clip.line!
    const at = (ms: number) => line.reduce((best, p) => (Math.abs(p.atMs - ms) < Math.abs(best.atMs - ms) ? p : best)).db
    // Before 1.5 s: as it was (a point at 1 s, 0 dB).
    expect(at(1000)).toBe(0)
    // After the new second: the points at 2 s and 3 s now sit at 3 s and 4 s.
    expect(at(3000)).toBeCloseTo(-6, 2)
    expect(at(4000)).toBeCloseTo(0, 2)
    act(() => { view.result.current.undoUnsaved() })
    expect(view.result.current.lineEditable).toBe(true)
    expect(view.result.current.clip.line).toEqual(LINE)
  })

  const insertOneSecondAt = (view: Awaited<ReturnType<typeof open>>["view"], at: number) => {
    act(() => view.result.current.select(at, at))
    act(() => view.result.current.insertAudio("rec-1", { data: new Float32Array(48_000), rate: 48_000, duration: 1, peak: 1 } as never, { kind: "recording", label: "New recording" } as never))
  }

  it("while an insert waits unsaved, adding, dragging and bending points shape the line on the edited clock, one Undo step each, never the take", async () => {
    const { host, view } = await open(take(LINE))
    insertOneSecondAt(view, 1.5)
    const shown = view.result.current.points!
    // Its points as seen: 1 s stays, 2 s and 3 s are now 3 s and 4 s.
    expect(shown.map((p) => p.atMs)).toEqual(expect.arrayContaining([1000, 3000, 4000]))
    // Add a point inside the new audio, at -20 dB.
    const added = [...shown, { atMs: 2000, db: -20 }].sort((a, b) => a.atMs - b.atMs)
    await act(async () => { await view.result.current.commitLine(added) })
    expect(host.setLevel).not.toHaveBeenCalled()
    expect(view.result.current.points!.find((p) => p.atMs === 2000)?.db).toBe(-20)
    expect(view.result.current.unsavedLine!.find((p) => p.atMs === 2000)?.db).toBe(-20)
    // Drag it to -12, then bend the segment after it.
    const dragged = view.result.current.points!.map((p) => (p.atMs === 2000 ? { ...p, db: -12 } : p))
    await act(async () => { await view.result.current.commitLine(dragged) })
    const bent = view.result.current.points!.map((p) => (p.atMs === 2000 ? { ...p, curve: 0.5 } : p))
    await act(async () => { await view.result.current.commitLine(bent) })
    expect(view.result.current.clip.line!.find((p) => p.atMs === 2000)).toMatchObject({ db: -12, curve: 0.5 })
    // Each is an Undo step: back through the bend, the drag and the point.
    act(() => { view.result.current.undoUnsaved() })
    expect(view.result.current.points!.find((p) => p.atMs === 2000)).toEqual({ atMs: 2000, db: -12 })
    act(() => { view.result.current.undoUnsaved() })
    act(() => { view.result.current.undoUnsaved() })
    expect(view.result.current.points!.some((p) => p.atMs === 2000)).toBe(false)
    act(() => { view.result.current.undoUnsaved() })
    expect(view.result.current.points).toEqual(LINE)
    expect(host.setLevel).not.toHaveBeenCalled()
  })

  it("a line shaped before a later insert moves with that insert too", async () => {
    const { view } = await open(take(LINE))
    insertOneSecondAt(view, 0.5)
    // Shaped now: points at 2 s, 3 s, 4 s on this clock; add one at 3.5 s.
    const added = [...view.result.current.points!, { atMs: 3500, db: -20 }].sort((a, b) => a.atMs - b.atMs)
    await act(async () => { await view.result.current.commitLine(added) })
    insertOneSecondAt(view, 2.5)
    expect(view.result.current.points!.find((p) => Math.abs(p.atMs - 4500) < 0.01)?.db).toBe(-20)
    act(() => { view.result.current.undoUnsaved() })
    act(() => { view.result.current.undoUnsaved() })
    act(() => { view.result.current.undoUnsaved() })
  })
})

describe("review fixes (Nov 30)", () => {
  it("a fade change on a shaped take sends its volume exactly as stored, so the line never moves", async () => {
    const { host, view } = await open(take(LINE, -3.7))
    await act(async () => { await view.result.current.commitLevel({ ...view.result.current.level, fadeOut: 0.5 }) })
    expect(host.setLevel).toHaveBeenCalledWith("c1", ID, { gainDb: -3.7, fadeInMs: 300, fadeOutMs: 500 })
  })

  it("removing a last point quieter than a flat volume can be keeps the take at its level, never louder", async () => {
    const { host, view } = await open(take([{ atMs: 1500, db: -30 }], -12))
    await act(async () => { await view.result.current.deletePoint(0) })
    expect(host.setLevel).toHaveBeenCalledWith("c1", ID, expect.objectContaining({ gainPoints: [{ atMs: 0, db: -30 }] }))
    const silent = await open(take([{ atMs: 1500, db: null }], -12))
    await act(async () => { await silent.view.result.current.deletePoint(0) })
    expect(silent.host.setLevel).toHaveBeenCalledWith("c1", ID, expect.objectContaining({ gainPoints: [{ atMs: 0, db: null }] }))
  })

  it("the selected point stays the same point when an earlier one goes", async () => {
    const { view } = await open(take(LINE))
    act(() => view.result.current.pickPoint(2))
    act(() => view.result.current.setLivePoints(LINE.slice(1)))
    expect(view.result.current.selPoint).toBe(1)
    act(() => view.result.current.setLivePoints(LINE.slice(0, 2)))
    expect(view.result.current.selPoint).toBeNull()
  })
})

describe("the Station's zoom (AQU-2670)", () => {
  it("starts fitted, zooms around an anchor, and Fit shows the whole take again", async () => {
    const { view } = await open(take(null))
    act(() => view.result.current.setLaneWidth(600))
    expect(view.result.current.view.whole).toBe(true)
    act(() => view.result.current.zoomTo(0.5, 2, 0.25))
    const v = view.result.current.view
    expect(v.w).toBeCloseTo(0.5, 9)
    expect(v.va + 0.25 * v.w).toBeCloseTo(2, 9)
    act(() => view.result.current.fit())
    expect(view.result.current.view.whole).toBe(true)
    expect(view.result.current.view.va).toBe(0)
  })

  it("goes no deeper than 20 px a sample", async () => {
    const { view } = await open(take(null))
    act(() => view.result.current.setLaneWidth(600))
    act(() => view.result.current.zoomTo(1e-9, 3, 0.5))
    expect(view.result.current.view.w * 48_000).toBeCloseTo(30, 6)
  })

  it("the keys zoom by 1.3 about the selection's middle", async () => {
    const { view } = await open(take(null))
    act(() => view.result.current.setLaneWidth(600))
    act(() => view.result.current.select(2, 2.2))
    act(() => view.result.current.zoomBy(1.3))
    const v = view.result.current.view
    expect(v.w).toBeCloseTo(6 / 1.3, 9)
    // The selection's middle keeps its place on screen.
    expect((2.1 - v.va) / v.w).toBeCloseTo(2.1 / 6, 9)
  })
})
