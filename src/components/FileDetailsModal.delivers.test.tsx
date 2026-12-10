// Question 276 (Sam, Dec 10): a file's own Delivers over its language's, in
// File details, the way a project overrides its organization's defaults.
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { I18nProvider } from "@/lib/i18n/I18nProvider"
import type { FileReference } from "@/lib/parsers/types"
import { FileDetailsModal, type FileDeliversDetail } from "./FileDetailsModal"

const file: FileReference = {
  id: "f", name: "207", type: "vtt", createdAt: "2026-12-05T00:00:00.000Z", cellCount: 670,
}

function show(delivers?: FileDeliversDetail) {
  render(<I18nProvider><FileDetailsModal open file={file} onOpenChange={vi.fn()} delivers={delivers} /></I18nProvider>)
}

describe("FileDetailsModal · Delivers", () => {
  it("shows a lead the language default and the value in force", () => {
    show({ own: null, language: "text_and_audio", onChange: vi.fn() })
    expect(screen.getByTestId("file-details-delivers-source").textContent).toContain("Language default (Text and audio)")
    expect(screen.getByTestId("file-details-delivers-select").textContent).toContain("Text and audio")
  })

  it("shows the file's own value with Set for this file", () => {
    show({ own: "audio", language: "text", onChange: vi.fn() })
    expect(screen.getByTestId("file-details-delivers-source").textContent).toContain("Set for this file")
    expect(screen.getByTestId("file-details-delivers-select").textContent).toContain("Audio")
  })

  it("shows everyone else what it delivers, as text", () => {
    show({ own: null, language: "text" })
    expect(screen.queryByTestId("file-details-delivers-select")).toBeNull()
    expect(screen.getByTestId("file-details-delivers-value").textContent).toBe("Language default (Text)")
  })

  it("shows everyone else a file's own value, as text", () => {
    show({ own: "audio", language: "text" })
    expect(screen.getByTestId("file-details-delivers-value").textContent).toBe("Audio")
  })

  it("explains behind a click (i)", () => {
    show({ own: null, language: "audio" })
    fireEvent.click(screen.getByTestId("file-details-delivers-info-toggle"))
    expect(document.getElementById("file-details-delivers-info")?.getAttribute("data-open")).toBe("true")
  })

  it("has no Delivers row without the detail", () => {
    show(undefined)
    expect(screen.queryByTestId("file-details-delivers")).toBeNull()
  })

  it("still lets a lead set it while the language has none, saying so plainly", () => {
    const onChange = vi.fn()
    show({ own: null, language: null, onChange })
    expect(screen.getByTestId("file-details-delivers-source").textContent).toContain("Language default (not chosen yet, counts as Text)")
    expect(screen.getByTestId("file-details-delivers-select").textContent).toContain("Text")
  })

  it("shows everyone else the same words while the language has none", () => {
    show({ own: null, language: null })
    expect(screen.getByTestId("file-details-delivers-value").textContent).toBe("Language default (not chosen yet, counts as Text)")
  })
})
