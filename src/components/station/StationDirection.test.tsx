// AQU-2498 (review, Nov 9): the Station runs left to right in an Arabic or
// Urdu interface, as the timeline (AQU-2340) and the play strip (AQU-2434)
// do. Its waveform and flags were always placed from the left, but the rows
// around them followed `<html dir="rtl">`: the End field sat left of Start
// while the Start flag was on the left, zoom − and + swapped, and the
// selected range read end-first (0:08.8–0:04.5). Paint is the browser's;
// what is pinned here is the markup.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { __resetStationTargetForTests, openInStation } from "@/lib/station/target"
import { StationPanel } from "./StationPanel"
import { StationOverview } from "./StationTransport"
import type { StationHost, StationTake } from "./station-host"
import type { StationEditor } from "./useStationEditor"

vi.mock("@/lib/station/load", async (orig) => ({
  // Every export the real loader has (its limits too), with the loading replaced.
  ...(await orig<typeof import("@/lib/station/load")>()),
  loadStationPcm: () => new Promise(() => {}),
  pcmKey: (u: string) => u,
}))

function makeTake(): StationTake {
  const att = { url: "frontier-audio://t2.webm", type: "audio", label: "Take 2", validators: [], validatorCount: 0 }
  return {
    fileId: "f1",
    cell: { id: "c331", attachments: { "t2.webm": att } } as unknown as StationTake["cell"],
    att: att as StationTake["att"],
  }
}

function makeHost(take: StationTake): StationHost {
  return {
    project: { id: "p1" } as StationHost["project"],
    username: "ana",
    editable: true,
    getSyncToken: async () => "jwt",
    readTake: () => take,
    lineName: () => "line 331",
    trackVars: () => ({ "--tl-track-hue": "#2489eb" }),
    voteState: () => ({ canVote: true, voted: false }),
    vote: vi.fn(async () => {}),
    trim: vi.fn(async () => {}),
    takeIsLayer: () => false,
    approvalsNeeded: 1,
    pauseOtherPlayback: () => {},
    reportHistory: () => {},
    setLevel: vi.fn(async () => {}),
    selectedIn: () => null,
    fileName: () => null,
    insertChoices: () => [],
    placementsOf: () => [take],
    removeNoise: async () => null,
    changeVoice: () => null,
  }
}

const directionOf = (el: Element) => el.closest("[dir]")?.getAttribute("dir")

describe("the Station in a right-to-left interface (AQU-2498)", () => {
  beforeEach(() => {
    document.documentElement.dir = "rtl"
  })
  afterEach(() => {
    document.documentElement.dir = ""
    __resetStationTargetForTests()
  })

  it("lays the transport row out left to right: Start before End, zoom − before +", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    render(<StationPanel host={makeHost(take)} visible />)
    const row = screen.getByTestId("station-transport")
    expect(directionOf(screen.getByTestId("station-field-start"))).toBe("ltr")
    expect(directionOf(screen.getByRole("button", { name: /^Zoom out/ }))).toBe("ltr")
    // In a left-to-right row the earlier one is on the left.
    const start = screen.getByTestId("station-field-start")
    const end = screen.getByTestId("station-field-end")
    expect(start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(row.contains(start)).toBe(true)
  })

  it("pins the lane, the selection's actions and range over it, left to right", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    render(<StationPanel host={makeHost(take)} visible />)
    expect(directionOf(screen.getByTestId("station-lane"))).toBe("ltr")
  })

  it("pins the zoom's scroll bar left to right, so it moves the way the waveform does", () => {
    // AQU-2670: the scroll bar is now the overview strip under the lane.
    const ed = { view: { whole: false, w: 2, va: 0 }, length: 4, pcm: null, setViewStart: vi.fn() } as unknown as StationEditor
    render(<StationOverview ed={ed} />)
    expect(directionOf(screen.getByRole("slider"))).toBe("ltr")
  })

  it("keeps the header, its words and the hint in the interface's direction", () => {
    const take = makeTake()
    openInStation({ fileId: "f1", cellId: "c331", audioId: "t2.webm" })
    render(<StationPanel host={makeHost(take)} visible />)
    expect(directionOf(screen.getByTestId("station-header"))).toBe("rtl")
    expect(directionOf(screen.getByTestId("station-status-row"))).toBe("rtl")
  })
})
