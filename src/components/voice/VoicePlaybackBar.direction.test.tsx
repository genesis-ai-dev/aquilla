// AQU-2434: the media view's playback strip runs left to right in every
// interface language, as media controls do (Material's right-to-left guidance
// leaves them unmirrored), so in Arabic previous sits on the left and next on
// the right, the way the playhead above them moves. What opens from the strip
// still follows the interface: its tooltips and menus render in a portal under
// `<html>`. Paint is the browser's; what is pinned here is the markup.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { fireEvent, screen } from "@testing-library/react"
import { renderWithTooltips, expectTooltip } from "@/test-utils/tooltip"
import type { CellData } from "@/hooks/useCells"

// No session → no audio read; the strip draws from the `cells` prop alone.
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: null, loading: false }),
}))

import { VoicePlaybackBar } from "./VoicePlaybackBar"

const cell = { id: "c1", fileId: "f1", cellLabel: "1", original: "", translated: "" } as unknown as CellData

describe("the media view's playback strip stays left to right in a right-to-left interface (AQU-2434)", () => {
  beforeEach(() => {
    document.documentElement.dir = "rtl"
  })
  afterEach(() => {
    document.documentElement.dir = ""
  })

  const renderStrip = () =>
    renderWithTooltips(<VoicePlaybackBar variant="strip" cells={[cell]} projectId="p" session={null} settings={undefined} />)

  it("pins the volume, previous · play · next, the time and settings left to right", () => {
    renderStrip()
    const strip = screen.getByTestId("media-play-strip")
    expect(strip.getAttribute("dir")).toBe("ltr")
    // Nothing inside sets a direction of its own.
    expect(strip.querySelectorAll("[dir]")).toHaveLength(0)
    // In a left-to-right strip the first child is on the left: the volume
    // (Sam, Dec 7), then the transport, then the time and the settings
    // (speed, Play through) at the right end.
    expect(strip.firstElementChild).toContainElement(screen.getByTestId("transport-volume"))
    expect(strip.lastElementChild).toContainElement(screen.getByTestId("transport-time"))
    expect(strip.lastElementChild).toContainElement(screen.getByTestId("transport-settings"))
    // Tailwind's `rtl:` matches anything under `<html dir="rtl">`, this strip
    // included, so a class like that would still flip an icon in here.
    for (const el of strip.querySelectorAll("*")) {
      expect(el.getAttribute("class") ?? "").not.toMatch(/(^|\s)rtl:/)
    }
  })

  it("opens the tooltips and the settings (speed) outside the strip, in the interface's direction", async () => {
    renderStrip()
    const strip = screen.getByTestId("media-play-strip")
    await expectTooltip(screen.getByTestId("transport-settings"), "Play settings")
    const tip = screen.getByRole("tooltip")
    expect(strip.contains(tip)).toBe(false)
    expect(tip.closest("[dir]")).toBe(document.documentElement)

    fireEvent.click(screen.getByTestId("transport-settings"))
    const speed = await screen.findByTestId("transport-speed-slider")
    expect(strip.contains(speed)).toBe(false)
    expect(speed.closest("[dir]")).toBe(document.documentElement)
  })
})
