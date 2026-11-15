// AQU-2498 (review, Nov 9): the full playback bar's volume can be dragged in
// either direction: in Arabic or Urdu a press landed at the other end from
// where it was made. (The media view's strip has no slider: its speaker mutes
// where it sits.) The page lays nothing out here, so a press is measured
// against a control given 100 px by hand.
import { afterEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render } from "@testing-library/react"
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

describe("VoicePlaybackBar — volume", () => {
  afterEach(() => {
    document.documentElement.dir = ""
    vi.mocked(setQueueVolume).mockClear()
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
