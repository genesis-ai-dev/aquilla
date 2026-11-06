// AQU-2434: the media view's playback strip runs left to right in every
// interface language, as media controls do (Material's right-to-left guidance
// leaves them unmirrored), so in Arabic previous sits on the left and next on
// the right, the way the playhead above them moves. What opens from the strip
// still follows the interface: its tooltips and menus render in a portal under
// `<html>`. Paint is the browser's; what is pinned here is the markup.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { fireEvent, screen, waitFor } from "@testing-library/react"
import { renderWithTooltips, expectTooltip } from "@/test-utils/tooltip"
import type { CellData } from "@/hooks/useCells"

// No session → no audio read; the strip draws from the `cells` prop alone.
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: null, loading: false }),
}))

// The provider is what sets `<html dir>` from the interface language; here it
// reports whatever direction the test set there.
vi.mock("@/lib/i18n/I18nProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/i18n/I18nProvider")>()
  return { ...actual, useI18n: () => ({ ...actual.useI18n(), dir: document.documentElement.dir || "ltr" }) }
})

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

  it("pins the time, previous · play · next, speed and volume left to right", () => {
    renderStrip()
    const strip = screen.getByTestId("media-play-strip")
    expect(strip.getAttribute("dir")).toBe("ltr")
    // Nothing inside sets a direction of its own.
    expect(strip.querySelectorAll("[dir]")).toHaveLength(0)
    // In a left-to-right strip the first child is on the left: the time, then
    // the transport, then speed and volume at the right end.
    expect(strip.firstElementChild).toBe(screen.getByTestId("transport-time"))
    expect(strip.lastElementChild).toContainElement(screen.getByTestId("transport-volume"))
    // Tailwind's `rtl:` matches anything under `<html dir="rtl">`, this strip
    // included, so a class like that would still flip an icon in here.
    for (const el of strip.querySelectorAll("*")) {
      expect(el.getAttribute("class") ?? "").not.toMatch(/(^|\s)rtl:/)
    }
  })

  it("opens the tooltips and the speed menu outside the strip, in the interface's direction", async () => {
    renderStrip()
    const strip = screen.getByTestId("media-play-strip")
    await expectTooltip(screen.getByTestId("transport-speed"), "Playback speed")
    const tip = screen.getByRole("tooltip")
    expect(strip.contains(tip)).toBe(false)
    expect(tip.closest("[dir]")).toBe(document.documentElement)

    fireEvent.click(screen.getByTestId("transport-speed"))
    const speed = await screen.findByRole("button", { name: "0.5x" })
    expect(strip.contains(speed)).toBe(false)
    expect(speed.closest("[dir]")).toBe(document.documentElement)
  })

  it("hangs the volume slider in over the strip from the speaker at its right end", async () => {
    renderStrip()
    fireEvent.click(screen.getByTestId("transport-volume"))
    const mute = await screen.findByRole("button", { name: "Mute playback" })
    const popup = mute.closest("[data-slot='popover-content']") as HTMLElement
    expect(screen.getByTestId("media-play-strip").contains(popup)).toBe(false)
    expect(popup.closest("[dir]")).toBe(document.documentElement)
    // Start and end are read in the popup's own direction, which is the
    // interface's. Right to left, the start is the right edge: the one the
    // speaker sits on.
    await waitFor(() => expect(popup.getAttribute("data-align")).toBe("start"))
  })
})

describe("the media view's playback strip in a left-to-right interface (AQU-2434)", () => {
  it("lines the volume slider up with the speaker's right edge, which is its end", async () => {
    renderWithTooltips(<VoicePlaybackBar variant="strip" cells={[cell]} projectId="p" session={null} settings={undefined} />)
    fireEvent.click(screen.getByTestId("transport-volume"))
    const mute = await screen.findByRole("button", { name: "Mute playback" })
    const popup = mute.closest("[data-slot='popover-content']") as HTMLElement
    await waitFor(() => expect(popup.getAttribute("data-align")).toBe("end"))
  })
})
