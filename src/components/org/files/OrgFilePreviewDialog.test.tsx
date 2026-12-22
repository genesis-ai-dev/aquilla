import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OrgFileNodeDto, OrgFileProjectDto } from "../../../../shared/org-files"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { OrgFilePreviewDialog } from "./OrgFilePreviewDialog"

const mockFetchOrgFileContent = vi.fn<() => Promise<ArrayBuffer>>()
const mockFetchOrgFileExportPreview = vi.fn()

vi.mock("@/components/org/files/org-files-api", () => ({
  fetchOrgFileContent: (...args: unknown[]) =>
    mockFetchOrgFileContent(...(args as [])),
  fetchOrgFileExportPreview: (...args: unknown[]) =>
    mockFetchOrgFileExportPreview(...args),
}))

const MD_SOURCE = `# Key Terms\n\n- **Grace**: unmerited favor\n- **Peace**: wholeness\n`

const MD_NODE: OrgFileNodeDto = {
  id: "u1",
  parentId: null,
  kind: "file",
  name: "Key-Terms.md",
  sourceProvider: null,
  sourceStatus: "connected",
  saveBack: true,
  adminsOnly: false,
  byteSize: MD_SOURCE.length,
  mimeType: "text/markdown",
  versionNumber: 1,
  updatedAt: "2026-12-16T00:00:00.000Z",
  updatedByName: "Alice",
  archivedAt: null,
  uses: ["p-fr"],
}

const PROJECTS: OrgFileProjectDto[] = [
  { id: "p-fr", name: "French", code: "FR", colorIndex: 0 },
]

describe("OrgFilePreviewDialog", () => {
  beforeEach(() => {
    mockFetchOrgFileContent.mockReset()
    mockFetchOrgFileExportPreview.mockReset()
    mockFetchOrgFileContent.mockResolvedValue(
      new TextEncoder().encode(MD_SOURCE).buffer,
    )
  })

  it("renders formatted Markdown in Round-trip preview and raw source in Plain preview", async () => {
    const user = userEvent.setup()
    render(
      <I18nProvider>
        <OrgFilePreviewDialog
          jwt="jwt"
          orgId={1}
          node={MD_NODE}
          projects={PROJECTS}
          activeProjectIds={["p-fr"]}
          initialMode={{ kind: "source", versionNumber: 1 }}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    )

    const roundTripArticle = await screen.findByTestId("markdown-roundtrip-preview")
    expect(
      within(roundTripArticle).getByRole("heading", { level: 1, name: "Key Terms" }),
    ).toBeInTheDocument()
    expect(within(roundTripArticle).getByText("Grace")).toBeInTheDocument()
    expect(screen.queryByTestId("markdown-plain-preview")).not.toBeInTheDocument()

    await user.click(screen.getByRole("tab", { name: "Plain preview" }))

    const plainPre = await screen.findByTestId("markdown-plain-preview")
    expect(plainPre.textContent).toContain("# Key Terms")
    expect(plainPre.textContent).toContain("**Grace**")
    expect(screen.queryByTestId("reading-preview")).not.toBeInTheDocument()
  })
})
