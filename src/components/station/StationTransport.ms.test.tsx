// q193 (Sam, Dec 5): zoomed in past hundredths, the time under Play and
// Start / End read to the millisecond with the sample number, and Start / End
// take milliseconds typed. At normal zoom nothing changes.
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { StationTransport } from "./StationTransport"
import type { StationEditor } from "./useStationEditor"
import { formatSampleNumber } from "@/lib/station/zoom"

const R = 48_000
const LANE = 534

function fakeEditor(w: number, commitTrim = vi.fn(), extra: Record<string, unknown> = {}): StationEditor {
  const base: Record<string, unknown> = {
    ...extra,
    status: "ready", playing: false, playT: null, length: 4, trimA: 1.5, trimB: 2.25, sel: null, loop: false,
    view: { va: 1.4, vb: 1.4 + w, w, zoom: 4 / w, whole: false, minW: 48 / R, maxW: 4, rate: R, laneWidth: LANE },
    commitTrim,
    ...extra,
  }
  return new Proxy(base, {
    get: (t, k: string) => (k in t ? t[k] : vi.fn()),
  }) as unknown as StationEditor
}

const renderAt = (w: number, commitTrim = vi.fn()) =>
  render(<StationTransport ed={fakeEditor(w, commitTrim)} editable calm hint="h" onMessage={() => {}} />)

describe("the Station's readouts when zoomed in (q193)", () => {
  it("keep hundredths at normal zoom", () => {
    renderAt(4)
    expect(screen.getByTestId("station-time").textContent).toBe("0:00.00 / 0:00.75")
    expect(screen.getByTestId("station-field-start").textContent).toBe("Start 0:01.50")
    expect(screen.getByTestId("station-field-end").textContent).toBe("End 0:02.25")
  })

  it("read to the millisecond with the take's sample number, zoomed in", () => {
    renderAt(0.4)
    expect(screen.getByTestId("station-time").textContent).toBe(`0:00.000 · sample ${formatSampleNumber(72_000)} / 0:00.750`)
    expect(screen.getByTestId("station-field-start").textContent).toBe(`Start 0:01.500 · sample ${formatSampleNumber(72_000)}`)
    expect(screen.getByTestId("station-field-end").textContent).toBe(`End 0:02.250 · sample ${formatSampleNumber(108_000)}`)
  })

  it("takes a typed millisecond start", () => {
    const commitTrim = vi.fn()
    renderAt(0.4, commitTrim)
    fireEvent.click(screen.getByTestId("station-field-start"))
    const input = screen.getByTestId("station-typed-start") as HTMLInputElement
    expect(input.value).toBe("0:01.500")
    fireEvent.change(input, { target: { value: "0:01.611" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(commitTrim).toHaveBeenCalledWith(1.611, 2.25)
  })

  it("leaves the edge where it is on Enter without a change", () => {
    const commitTrim = vi.fn()
    renderAt(0.4, commitTrim)
    fireEvent.click(screen.getByTestId("station-field-end"))
    fireEvent.keyDown(screen.getByTestId("station-typed-end"), { key: "Enter" })
    expect(commitTrim).not.toHaveBeenCalled()
  })

  it("still rounds a typed time to hundredths at normal zoom", () => {
    const commitTrim = vi.fn()
    renderAt(4, commitTrim)
    fireEvent.click(screen.getByTestId("station-field-start"))
    const input = screen.getByTestId("station-typed-start") as HTMLInputElement
    expect(input.value).toBe("0:01.50")
    fireEvent.change(input, { target: { value: "0:01.611" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(commitTrim).toHaveBeenCalledWith(1.61, 2.25)
  })
})

// AQU-2670 (Dec 8 pass): stopped, a click in the zoomed waveform reads where it
// put the cursor (where Play starts from), its time and its sample number.
describe("the Station's time after a click, stopped", () => {
  it("reads the cursor's time and sample", () => {
    render(<StationTransport ed={fakeEditor(0.4, vi.fn(), { sel: { a: 1.8, b: 1.8 } })} editable calm hint="h" onMessage={() => {}} />)
    expect(screen.getByTestId("station-time").textContent).toBe(`0:00.300 · sample ${formatSampleNumber(86_400)} / 0:00.750`)
  })
  it("reads where Play is while it plays", () => {
    render(<StationTransport ed={fakeEditor(0.4, vi.fn(), { sel: { a: 1.8, b: 1.8 }, playing: true, playT: 2 })} editable calm hint="h" onMessage={() => {}} />)
    expect(screen.getByTestId("station-time").textContent).toBe(`0:00.500 · sample ${formatSampleNumber(96_000)} / 0:00.750`)
  })
})
