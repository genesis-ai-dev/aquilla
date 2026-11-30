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
    lineEditable: true,
    selPoint: null,
    setLiveLevel: vi.fn(),
    commitLevel: vi.fn(async () => {}),
    setLivePoints: vi.fn(),
    commitLine: vi.fn(async () => {}),
    shiftPoints: vi.fn(async () => {}),
    pickPoint: vi.fn(),
    deletePoint: vi.fn(async () => {}),
    ...over,
  } as unknown as StationEditor
}

describe("the volume line (AQU-2668, board 75)", () => {
  it("A: a shaped take always shows its line, thin and quiet, with no points until the pointer is over the lane", () => {
    const { container } = render(<StationLevels ed={fakeEditor(DIP)} lane={null} hover={false} />)
    const line = container.querySelector("polyline")!
    expect(line.getAttribute("stroke-width")).toBe("1")
    expect(line.getAttribute("class")).toContain("opacity-50")
    expect(screen.queryAllByTestId("station-volume-point")).toHaveLength(0)
    // The fader scale's ticks at the lane's edge.
    expect(screen.getByText("−∞")).toBeTruthy()
    expect(screen.getByText("−20")).toBeTruthy()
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
    // −6 dB sits lower than 0 dB, and +6 is the top (4%).
    expect(levelTopPct(-6)).toBeGreaterThan(levelTopPct(0))
    expect(levelTopPct(6)).toBeCloseTo(4, 9)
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

  it("with deletes or inserts waiting unsaved, the line shows but its points wait", () => {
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
})
