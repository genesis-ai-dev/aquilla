// COMEANDSEE slice 2 (board 77 C, Q84): a Dub's own Delivers in File details.
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { I18nProvider } from "@/lib/i18n/I18nProvider"
import type { FileReference } from "@/lib/parsers/types"
import { FileDetailsModal } from "./FileDetailsModal"

const dub: FileReference = {
  id: "dub", name: "207 · Dub", type: "vtt", createdAt: "2026-12-05T00:00:00.000Z", cellCount: 670,
  role: "audio-cues", anchorFileId: "sub",
}

describe("FileDetailsModal · Delivers on a Dub", () => {
  it("shows a lead the Delivers control, Audio by default", () => {
    render(<I18nProvider><FileDetailsModal open file={dub} onOpenChange={vi.fn()} dubDelivers={{ value: "audio", onChange: vi.fn() }} /></I18nProvider>)
    expect(screen.getByTestId("file-details-delivers")).toBeTruthy()
    expect(screen.getByTestId("file-details-delivers-select").textContent).toContain("Audio")
  })

  it("shows everyone else what it delivers, as text", () => {
    render(<I18nProvider><FileDetailsModal open file={dub} onOpenChange={vi.fn()} dubDelivers={{ value: "text_and_audio" }} /></I18nProvider>)
    expect(screen.queryByTestId("file-details-delivers-select")).toBeNull()
    expect(screen.getByTestId("file-details-delivers").textContent).toContain("Text and audio")
  })

  it("explains behind a click (i)", () => {
    render(<I18nProvider><FileDetailsModal open file={dub} onOpenChange={vi.fn()} dubDelivers={{ value: "audio" }} /></I18nProvider>)
    fireEvent.click(screen.getByTestId("file-details-delivers-info-toggle"))
    expect(document.getElementById("file-details-delivers-info")?.getAttribute("data-open")).toBe("true")
  })

  it("has no Delivers row on an ordinary file", () => {
    render(<I18nProvider><FileDetailsModal open file={{ ...dub, role: undefined, anchorFileId: undefined }} onOpenChange={vi.fn()} /></I18nProvider>)
    expect(screen.queryByTestId("file-details-delivers")).toBeNull()
  })
})
