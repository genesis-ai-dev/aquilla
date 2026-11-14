// AQU-2498 (review, Nov 9): the playback bar's volume can be dragged, in the
// media view's strip and in the full bar, in either direction.
//
// The strip's volume popover showed the speaker alone: the popover was 48 px
// wide and the slider in it 0 px, so the volume could not be dragged at all.
// And in Arabic or Urdu a press landed at the other end from where it was
// made. The page lays nothing out here, so a press is measured against a
// control given 100 px by hand.
import { afterEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import type { CellData } from "@/hooks/useCells"

// No session → no audio read; the bar draws from the `cells` prop alone.
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: null, loading: false }),
}))

vi.mock("@/lib/audio/play-queue", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/audio/play-queue")>()
  return { ...actual, setQueueVolume: vi.fn() }
})

import { VoicePlaybackBar } from "./VoicePlaybackBar"
import { setQueueVolume } from "@/lib/audio/play-queue"

const cell = { id: "c1", fileId: "f1", cellLabel: "1", original: "", translated: "" } as unknown as CellData

const sliderRoot = () => document.querySelector("[data-slot='slider']") as HTMLElement

/** A press 20 px in from the slider's left edge, the slider 100 px wide. */
function pressNearTheLeft() {
  const control = document.querySelector("[data-base-ui-slider-control]") as HTMLElement
  vi.spyOn(control, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, left: 0, right: 100, top: 0, bottom: 10, width: 100, height: 10, toJSON: () => ({}),
  } as DOMRect)
  fireEvent.pointerDown(control, { button: 0, clientX: 20, clientY: 5 })
  fireEvent.pointerUp(document, { button: 0, clientX: 20, clientY: 5 })
}

async function openStripVolume() {
  render(<VoicePlaybackBar variant="strip" cells={[cell]} projectId="p" session={null} settings={undefined} />)
  fireEvent.click(screen.getByTestId("transport-volume"))
  await screen.findByRole("button", { name: /^Mute/ })
  return sliderRoot()
}

describe("VoicePlaybackBar — volume", () => {
  afterEach(() => {
    document.documentElement.dir = ""
    vi.mocked(setQueueVolume).mockClear()
  })

  it("the strip's popover holds a slider of its own width, beside the speaker", async () => {
    const root = await openStripVolume()
    expect(root.closest("[data-slot='popover-content']")).not.toBeNull()
    expect(root.className.split(/\s+/)).toContain("w-28")
    // A full width of a popover that sizes itself to what it holds is nothing.
    expect(root.className).not.toMatch(/(^|\s)(\S+:)?w-full(\s|$)/)
  })

  it("the strip's slider sets the volume where it is pressed, left to right", async () => {
    await openStripVolume()
    pressNearTheLeft()
    expect(setQueueVolume).toHaveBeenLastCalledWith(0.2)
  })

  it("the strip's slider sets the volume where it is pressed, right to left", async () => {
    // The popup opens in the interface's direction, so it is drawn from the right.
    document.documentElement.dir = "rtl"
    await openStripVolume()
    pressNearTheLeft()
    expect(setQueueVolume).toHaveBeenLastCalledWith(0.8)
  })

  it("the full bar's slider keeps its own width and sets the volume where it is pressed, both ways", () => {
    const { unmount } = render(<VoicePlaybackBar cells={[cell]} projectId="p" session={null} settings={undefined} />)
    expect(sliderRoot().className.split(/\s+/)).toContain("w-24")
    expect(sliderRoot().className).not.toMatch(/(^|\s)(\S+:)?w-full(\s|$)/)
    pressNearTheLeft()
    expect(setQueueVolume).toHaveBeenLastCalledWith(0.2)
    unmount()

    document.documentElement.dir = "rtl"
    render(<VoicePlaybackBar cells={[cell]} projectId="p" session={null} settings={undefined} />)
    pressNearTheLeft()
    expect(setQueueVolume).toHaveBeenLastCalledWith(0.8)
  })
})
