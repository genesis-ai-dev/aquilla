import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { readPagedPreviewPrefs } from "@/lib/document-preview/paged-view"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { DocumentPreviewSidebar, type DocumentPreviewSidebarProps } from "./DocumentPreviewSidebar"

// The two views' engines are stood in for: what is under test is which one is
// mounted. The export-based view exports on every edit and the paged view
// holds a worker, so the one not shown must not be running.
const exported = vi.fn()
vi.mock("./useDocumentPreview", () => ({
  useDocumentPreview: (args: unknown) => {
    exported(args)
    return { status: "loading" }
  },
}))
vi.mock("./PagedIdmlPreview", () => ({
  PagedIdmlPreview: (props: { activeCellId?: string | null; orgId?: number | null; prefs: { zoom: unknown } }) => (
    <div data-testid="paged" data-cell={props.activeCellId ?? ""} data-org={props.orgId ?? ""} data-zoom={String(props.prefs.zoom)} />
  ),
}))

function renderPanel(kind: DocumentPreviewSidebarProps["kind"]) {
  return render(
    <I18nProvider>
      <DocumentPreviewSidebar
        kind={kind}
        projectId="p1"
        fileId="f1"
        fileName="01GEN-05DEU.idml"
        orgId={7}
        cells={[]}
        cellsLoading={false}
        getToken={async () => "token"}
        activeCellId="c9"
        onClose={() => {}}
      />
    </I18nProvider>,
  )
}

describe("DocumentPreviewSidebar", () => {
  beforeEach(() => {
    window.localStorage.clear()
    exported.mockClear()
  })

  it("shows an InDesign file as pages, and as text when asked, remembering the choice", () => {
    const { unmount } = renderPanel("idml")
    const paged = screen.getByTestId("paged")
    expect([paged.dataset.cell, paged.dataset.org, paged.dataset.zoom]).toEqual(["c9", "7", "fit"])
    expect(exported).not.toHaveBeenCalled()
    expect(screen.getByRole("button", { name: "Pages" }).getAttribute("aria-pressed")).toBe("true")

    fireEvent.click(screen.getByRole("button", { name: "Text" }))
    expect(screen.queryByTestId("paged")).toBeNull()
    expect(exported).toHaveBeenCalled()
    expect(readPagedPreviewPrefs().mode).toBe("text")
    unmount()

    // The next InDesign file opens the way the last one was left.
    renderPanel("idml")
    expect(screen.queryByTestId("paged")).toBeNull()
    expect(screen.getByRole("button", { name: "Text" }).getAttribute("aria-pressed")).toBe("true")
  })

  it("offers no pages view for a Word file", () => {
    renderPanel("docx")
    expect(screen.queryByTestId("document-preview-mode")).toBeNull()
    expect(screen.queryByTestId("paged")).toBeNull()
    expect(exported).toHaveBeenCalled()
  })
})
