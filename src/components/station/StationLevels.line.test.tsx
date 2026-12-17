// AQU-2668 (board 75): the take's volume line on the Station's lane.
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { StationLevels, levelTopPct } from "./StationLevels"
import type { StationEditor } from "./useStationEditor"
import type { GainPoint } from "@/lib/audio/volume-line"

const DIP: GainPoint[] = [
  { atMs: 1300, db: 0 },
  { atMs: 2000, db: -6 },
  { atMs: 3300, db: -6 },
  { atMs: 4000, db: 0 },
]

function fakeEditor(points: GainPoint[] | null, over: Partial<StationEditor> = {}): StationEditor {
  return {
    view: { va: 0, vb: 6.58, w: 6.58, zoom: 1, whole: true, minW: 0.001, maxW: 6.58, rate: 48_000, laneWidth: 534 },
    level: { gainDb: points ? -2.4 : -2, fadeIn: 0, fadeOut: 0 },
    trimA: 0,
    trimB: 6.58,
    pcm: { duration: 6.58 },
    points,
    clip: { line: points },
    lineEditable: true,
    selPoint: null,
    setLiveLevel: vi.fn(),
    commitLevel: vi.fn(async () => {}),
    setLivePoints: vi.fn(),
    commitLine: vi.fn(async () => {}),
    shiftPoints: vi.fn(async () => {}),
    pickPoint: vi.fn(),
    pickPointAt: vi.fn(),
    deletePoint: vi.fn(async () => {}),
    ...over,
  } as unknown as StationEditor
}

describe("the volume line (AQU-2668, board 75)", () => {
  it("A: a shaped take always shows its line, thin and quiet, with no points seen until the pointer is over the lane", () => {
    const { container } = render(<StationLevels ed={fakeEditor(DIP)} lane={null} hover={false} />)
    const line = container.querySelector("polyline")!
    expect(line.getAttribute("stroke-width")).toBe("1")
    expect(line.getAttribute("class")).toContain("opacity-50")
    for (const p of screen.queryAllByTestId("station-volume-point")) expect(p.className).toContain("opacity-0")
    // The fader scale's ticks at the lane's edge: only +12, 0, −12 and −∞ are
    // numbered (Sam, Dec 17); the other steps are faint marks with no number.
    for (const n of ["+12", "0", "−12", "−∞"]) expect(screen.getByText(n)).toBeTruthy()
    expect(screen.queryByText("−20")).toBeNull()
  })

  it("a take with no points shows nothing at rest, as today", () => {
    const { container } = render(<StationLevels ed={fakeEditor(null)} lane={null} hover={false} />)
    expect(container.innerHTML).toBe("")
  })

  it("B: over the lane the line thickens and its points appear, on the fader scale", () => {
    const { container } = render(<StationLevels ed={fakeEditor(DIP)} lane={null} hover />)
    expect(container.querySelector("polyline")!.getAttribute("stroke-width")).toBe("1.5")
    const pts = screen.getAllByTestId("station-volume-point")
    expect(pts).toHaveLength(4)
    expect(pts[1].style.top).toBe(`${levelTopPct(-6)}%`)
    expect(pts[1].getAttribute("aria-label")).toBe("Volume point 2: −6.0 dB")
    // Sam, Nov 30: 0 dB in the middle, +24 the top (4%), −∞ the bottom.
    expect(levelTopPct(-6)).toBeGreaterThan(levelTopPct(0))
    expect(levelTopPct(0)).toBeCloseTo(50, 9)
    expect(levelTopPct(24)).toBeCloseTo(4, 9)
    expect(levelTopPct(12)).toBeCloseTo(27, 9)
    expect(levelTopPct(-Infinity)).toBeCloseTo(96, 9)
  })

  it("Q: with points, − and + become a quiet readout of the line's range in the corner; they move the whole line", () => {
    const ed = fakeEditor(DIP)
    render(<StationLevels ed={ed} lane={null} hover />)
    const range = screen.getByTestId("station-line-range")
    expect(range.textContent).toBe("−−6 to 0 dB+")
    expect(range.className).toContain("text-foreground/50")
    fireEvent.click(screen.getByLabelText("Whole line louder"))
    expect(ed.shiftPoints).toHaveBeenCalledWith(3)
    // Today's single-volume readout is gone while there are points.
    expect(screen.queryByTestId("station-volume")).toBeNull()
  })

  it("R: on hover the corner readout comes to full strength", () => {
    render(<StationLevels ed={fakeEditor(DIP)} lane={null} hover />)
    const range = screen.getByTestId("station-line-range")
    fireEvent.pointerEnter(range)
    expect(screen.getByTestId("station-line-range").className).toContain("text-sky-700")
  })

  it("S: no points keeps today's − value + on the line", () => {
    render(<StationLevels ed={fakeEditor(null)} lane={null} hover />)
    expect(screen.getByTestId("station-volume").textContent).toBe("−2 dB")
    expect(screen.queryByTestId("station-line-range")).toBeNull()
  })

  it("E: Option-click removes a point at once", () => {
    const ed = fakeEditor(DIP)
    render(<StationLevels ed={ed} lane={null} hover />)
    fireEvent.pointerDown(screen.getAllByTestId("station-volume-point")[2], { button: 0, altKey: true })
    expect(ed.deletePoint).toHaveBeenCalledWith(2)
  })

  it("E: a click on a point selects it (filled)", () => {
    const ed = fakeEditor(DIP)
    render(<StationLevels ed={ed} lane={null} hover />)
    const p = screen.getAllByTestId("station-volume-point")[1]
    fireEvent.pointerDown(p, { button: 0, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(p, { clientX: 10, clientY: 10 })
    expect(ed.pickPoint).toHaveBeenCalledWith(1)
    const sel = fakeEditor(DIP, { selPoint: 1 } as Partial<StationEditor>)
    render(<StationLevels ed={sel} lane={null} hover />)
    expect(screen.getAllByTestId("station-volume-point").find((b) => b.getAttribute("aria-pressed") === "true")).toBeTruthy()
  })

  it("P: double-click a point to type its level; −∞ is silence", () => {
    const ed = fakeEditor(DIP)
    render(<StationLevels ed={ed} lane={null} hover />)
    fireEvent.doubleClick(screen.getAllByTestId("station-volume-point")[1])
    const field = screen.getByTestId("station-point-field") as HTMLInputElement
    expect(field.value).toBe("−6")
    fireEvent.change(field, { target: { value: "-inf" } })
    fireEvent.keyDown(field, { key: "Enter" })
    expect(ed.commitLine).toHaveBeenCalledWith([DIP[0], { atMs: 2000, db: null }, DIP[2], DIP[3]])
  })

  it("P: Esc cancels the typing", () => {
    const ed = fakeEditor(DIP)
    render(<StationLevels ed={ed} lane={null} hover />)
    fireEvent.doubleClick(screen.getAllByTestId("station-volume-point")[0])
    fireEvent.keyDown(screen.getByTestId("station-point-field"), { key: "Escape" })
    expect(ed.commitLine).not.toHaveBeenCalled()
    expect(screen.queryByTestId("station-point-field")).toBeNull()
  })

  it("with deletes or inserts waiting unsaved, a shaped line shows but its points wait", () => {
    render(<StationLevels ed={fakeEditor(DIP, { lineEditable: false } as Partial<StationEditor>)} lane={null} hover />)
    expect(screen.queryAllByTestId("station-volume-point")).toHaveLength(0)
    expect(screen.queryByTestId("station-volume-line")).toBeNull()
  })

  it("someone who may not change takes sees a shaped line but no points or controls", () => {
    render(<StationLevels ed={fakeEditor(DIP)} lane={null} hover editable={false} />)
    expect(screen.queryAllByTestId("station-volume-point")).toHaveLength(0)
    expect(screen.queryByTestId("station-fade-in")).toBeNull()
    expect(screen.queryByTestId("station-line-range")).toBeNull()
  })
  it("review: a take with no points keeps today's flat-line drag while edits wait unsaved", () => {
    render(<StationLevels ed={fakeEditor(null, { lineEditable: false } as Partial<StationEditor>)} lane={null} hover />)
    expect(screen.getByTestId("station-volume-line")).toBeTruthy()
  })

  it("review: the arrow keys shape a focused point (↑ 0.5 dB, Shift ↓ 3 dB, → one snap step)", () => {
    const ed = fakeEditor(DIP)
    render(<StationLevels ed={ed} lane={null} hover />)
    const p = screen.getAllByTestId("station-volume-point")[1]
    fireEvent.keyDown(p, { key: "ArrowUp" })
    expect(ed.commitLine).toHaveBeenLastCalledWith([DIP[0], { atMs: 2000, db: -5.5 }, DIP[2], DIP[3]])
    fireEvent.keyDown(p, { key: "ArrowDown", shiftKey: true })
    expect(ed.commitLine).toHaveBeenLastCalledWith([DIP[0], { atMs: 2000, db: -9 }, DIP[2], DIP[3]])
    fireEvent.keyDown(p, { key: "ArrowRight" })
    expect(ed.commitLine).toHaveBeenLastCalledWith([DIP[0], { atMs: 2010, db: -6 }, DIP[2], DIP[3]])
  })

  it("review: points are there for the keyboard at rest, unseen until they show", () => {
    render(<StationLevels ed={fakeEditor(DIP)} lane={null} hover={false} />)
    const pts = screen.getAllByTestId("station-volume-point")
    expect(pts).toHaveLength(4)
    expect(pts[0].className).toContain("opacity-0")
  })

  it("review: on a touch screen the points show and take a finger without hover", () => {
    const mm = window.matchMedia
    window.matchMedia = ((q: string) => ({ matches: q.includes("hover: none"), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    try {
      render(<StationLevels ed={fakeEditor(DIP)} lane={null} hover={false} />)
      expect(screen.getAllByTestId("station-volume-point")[0].className).not.toContain("opacity-0")
      expect(screen.getByTestId("station-volume-line")).toBeTruthy()
    } finally {
      window.matchMedia = mm
    }
  })
  it("fix: the point's menu works with the mouse, and its presses never reach the waveform under it", async () => {
    const ed = fakeEditor(DIP)
    const laneDown = vi.fn()
    render(
      <div onPointerDown={laneDown}>
        <StationLevels ed={ed} lane={null} hover />
      </div>,
    )
    fireEvent.contextMenu(screen.getAllByTestId("station-volume-point")[1])
    const del = await screen.findByTestId("station-point-delete")
    fireEvent.pointerDown(del, { button: 0 })
    fireEvent.click(del)
    expect(laneDown).not.toHaveBeenCalled()
    expect(ed.deletePoint).toHaveBeenCalledWith(1)
  })

  it("fix: the level beside the pointer reads the line as it is now, not as it was when the pointer last moved", () => {
    const ed = fakeEditor(DIP)
    const { rerender } = render(<StationLevels ed={ed} lane={null} hover />)
    const band = screen.getByTestId("station-volume-line")
    fireEvent.pointerMove(band, { clientX: 0, clientY: 0 })
    expect(screen.getByTestId("station-level-box").textContent).toBe("0.0 dB")
    rerender(<StationLevels ed={fakeEditor([{ atMs: 0, db: -20 }])} lane={null} hover />)
    expect(screen.getByTestId("station-level-box").textContent).toBe("−20.0 dB")
  })

  it("fix: while edits wait unsaved, one short line says to save or discard the cuts first", () => {
    render(<StationLevels ed={fakeEditor(DIP, { lineEditable: false } as Partial<StationEditor>)} lane={null} hover />)
    expect(screen.getByTestId("station-points-wait").textContent).toBe("Save or discard your cuts and inserts to change the volume points")
    render(<StationLevels ed={fakeEditor(DIP)} lane={null} hover />)
    expect(screen.getAllByTestId("station-points-wait")).toHaveLength(1)
  })
})

// Sam, Nov 30: with an insert unsaved, the line drawn is the one that plays —
// carried through the edit onto the edited clock (ed.clip.line), never the
// recording's own points, which would sit over the new audio.
describe("the line while deletes or inserts are unsaved", () => {
  it("draws the line carried through the edits, not the recording's points", () => {
    const shifted = [{ atMs: 1000, db: -6 }, { atMs: 4000, db: -6 }]
    const ed = fakeEditor(DIP, { lineEditable: false, clip: { line: shifted } } as unknown as Partial<StationEditor>)
    const { container } = render(<StationLevels ed={ed} lane={null} hover={false} />)
    const ys = new Set(container.querySelector("polyline")!.getAttribute("points")!.split(" ").map((xy) => xy.split(",")[1]))
    expect([...ys]).toEqual([levelTopPct(-6).toFixed(2)])
  })
})
