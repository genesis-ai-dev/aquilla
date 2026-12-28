import { render, screen, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import type { OrgFontDto } from "../../../../shared/org-fonts"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { OrgFontsSection } from "./OrgFontsSection"

const MINION: OrgFontDto = {
  id: "f1",
  postScriptName: "MinionPro-Regular",
  family: "Minion Pro",
  style: "Regular",
  byteSize: 204800,
  sha256: "",
  uploadedAt: "2026-12-18T00:00:00.000Z",
}

function renderSection(canManage: boolean) {
  return render(
    <I18nProvider>
      <OrgFontsSection
        state={{ status: "ready", data: { fonts: [MINION], canManage }, setPayload: () => {} }}
        orgId={1}
        jwt="jwt"
        needed={{
          fileName: "01GEN-05DEU.idml",
          faces: [
            // Found by the PostScript name the file records, whatever it calls the family.
            { family: "Minion Pro (OTF)", style: "Regular", postScriptName: "MinionPro-Regular" },
            { family: "Myriad Pro", style: "Semibold" },
          ],
        }}
      />
    </I18nProvider>,
  )
}

describe("OrgFontsSection", () => {
  it("marks each face the previewed file uses as uploaded or missing, and offers changes only to those who may make them", () => {
    const { unmount } = renderSection(true)
    const needed = within(screen.getByTestId("org-fonts-needed-list")).getAllByRole("listitem")
    expect(needed.map((row) => row.textContent)).toEqual(["Minion Pro (OTF) RegularUploaded", "Myriad Pro SemiboldMissing"])
    expect(screen.getByRole("button", { name: "Upload fonts" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Remove Minion Pro Regular" })).toBeTruthy()
    unmount()

    renderSection(false)
    expect(within(screen.getByTestId("org-fonts-library-list")).getAllByRole("listitem")).toHaveLength(1)
    expect(screen.queryByRole("button", { name: "Upload fonts" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Remove Minion Pro Regular" })).toBeNull()
  })
})
