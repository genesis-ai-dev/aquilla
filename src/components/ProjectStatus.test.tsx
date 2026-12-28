// AQU-2260 (Sam, Oct 29): an Overdue or Due soon status gives its date on a
// click, never on hover — and that click stays on the status, so a table row
// it sits in does not open.
import { afterEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { renderWithTooltips, expectClickNote } from "@/test-utils/tooltip"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { loadCatalog } from "@/lib/i18n/messages"
import { t } from "@/lib/i18n/standalone"
import { writeStoredLocale } from "@/lib/i18n/store"
import { ProjectStatus } from "./ProjectStatus"

describe("ProjectStatus deadline note", () => {
  it("gives an overdue project's due date on click", async () => {
    renderWithTooltips(
      <ProjectStatus archived={false} reasons={[{ kind: "overdue" }]} deadlineAt="2026-10-01T12:00:00Z" />,
    )
    await expectClickNote(screen.getByRole("button", { name: /Overdue/ }), /Due/)
  })

  it("keeps the click on the status inside a clickable row", () => {
    const onRow = vi.fn()
    renderWithTooltips(
      <div onClick={onRow}>
        <ProjectStatus archived={false} reasons={[{ kind: "soon" }]} deadlineAt="2026-11-01T12:00:00Z" />
      </div>,
    )
    fireEvent.click(screen.getByRole("button", { name: /Due soon/ }))
    expect(onRow).not.toHaveBeenCalled()
  })

  it("draws a plain status, no button, when there is no date to give", () => {
    renderWithTooltips(<ProjectStatus archived={false} reasons={[{ kind: "stalled" }]} />)
    expect(screen.queryByRole("button")).toBeNull()
  })
})

describe("ProjectStatus label", () => {
  afterEach(() => localStorage.clear())

  it("shows the status in the app's language (AQU-3025)", async () => {
    await loadCatalog("es")
    writeStoredLocale("es")
    const stalled = t("org.orgHome.stalled")
    expect(stalled).not.toBe("Stalled")
    render(<I18nProvider><ProjectStatus archived={false} reasons={[{ kind: "stalled" }]} /></I18nProvider>)
    expect(screen.getByText(stalled)).toBeInTheDocument()
  })
})
