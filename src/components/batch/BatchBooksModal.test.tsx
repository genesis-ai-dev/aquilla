import { createRef } from "react"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { BatchBooksDialog, BatchBooksModal, type BatchBooksDialogHandle } from "./BatchBooksModal"

const books = [
  { id: "gen", bookCode: "GEN", name: "Genesis" },
  { id: "exo", bookCode: "EXO", name: "Exodus" },
]

function renderModal() {
  const onConfirm = vi.fn()
  render(
    <I18nProvider>
      <BatchBooksModal
        open
        onOpenChange={vi.fn()}
        request="validate"
        books={books}
        initialFileId="gen"
        canIncludeUntouchedAi
        onConfirm={onConfirm}
      />
    </I18nProvider>,
  )
  return { onConfirm }
}

describe("BatchBooksModal", () => {
  it("checks and clears every book from the checkbox beside Books", async () => {
    const user = userEvent.setup()
    renderModal()
    const all = screen.getByRole("checkbox", { name: "Books" })
    expect(all).toHaveAttribute("aria-checked", "mixed")
    await user.click(screen.getByText("Books"))
    expect(screen.getByRole("checkbox", { name: "Genesis" })).toBeChecked()
    expect(screen.getByRole("checkbox", { name: "Exodus" })).toBeChecked()
    expect(all).toBeChecked()
    await user.click(screen.getByText("Books"))
    expect(screen.getByRole("checkbox", { name: "Genesis" })).not.toBeChecked()
    expect(screen.getByRole("checkbox", { name: "Exodus" })).not.toBeChecked()
  })

  it("starts with the open book checked and confirms the books the reader adds", async () => {
    const user = userEvent.setup()
    const { onConfirm } = renderModal()
    expect(screen.getByTestId("legend-list-mock")).toBeInTheDocument()
    expect(screen.getByRole("checkbox", { name: "Genesis" })).toBeChecked()
    expect(screen.getByRole("checkbox", { name: "Exodus" })).not.toBeChecked()
    await user.click(screen.getByText("Exodus"))
    expect(screen.getByRole("checkbox", { name: "Exodus" })).toBeChecked()
    expect(screen.queryByText("What this run includes")).toBeNull()
    await user.click(screen.getByText("Include cells nobody has validated"))
    expect(screen.getByRole("checkbox", { name: "Include cells nobody has validated" })).not.toBeChecked()
    expect(screen.getByRole("checkbox", { name: "Include cells someone else has validated" })).toBeChecked()
    await user.click(screen.getByRole("button", { name: "Validate text in books" }))
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
      fileIds: ["gen", "exo"],
      includeReadyCells: false,
      includeSignedByOthers: true,
      includeUntouchedAiDrafts: false,
      includeFlaggedCells: false,
    }))
  })

  it("opens from the header's handle and reports which run was asked for", async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const ref = createRef<BatchBooksDialogHandle>()
    render(
      <I18nProvider>
        <BatchBooksDialog
          ref={ref}
          books={books}
          initialFileId="gen"
          canIncludeUntouchedAi
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    )
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    act(() => { ref.current?.open("draft") })
    await user.click(screen.getByRole("button", { name: "Draft books" }))
    expect(onConfirm).toHaveBeenCalledWith("draft", expect.objectContaining({
      fileIds: ["gen"],
      includeEmpty: true,
      refreshAiDrafts: false,
    }))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("limits the post-import prompt to imported books and opens the first unfinished cell", async () => {
    const ref = createRef<BatchBooksDialogHandle>()
    const onJump = vi.fn()
    const user = userEvent.setup()
    render(<I18nProvider><BatchBooksDialog ref={ref} books={books} initialFileId="exo"
      projectId="p" lane="fr" canPromptAfterImport prepareImportedBooks={async () => true}
      canIncludeUntouchedAi onConfirm={vi.fn()} onJump={onJump} loadPreview={async fileId => ({
        cells: [
          { fileId, id: "translated", translated: "Bonjour", targetEventId: "edit" },
          { fileId, id: "empty", translated: " " },
        ],
        options: { username: "reviewer", activeLane: "fr", myScopes: [] },
      })} /></I18nProvider>)
    await act(async () => ref.current?.afterImport({ projectId: "p", lane: "fr", ids: ["exo"] }))
    expect(screen.getByRole("dialog", { name: "Validate imported books" })).toBeVisible()
    expect(screen.queryByText("Genesis")).toBeNull()
    await screen.findByText("1/2 translated · 1 eligible")
    await user.click(screen.getByRole("button", { name: /Still need work/ }))
    expect(onJump).toHaveBeenCalledWith("exo", "empty")
  })

  it("describes what each choice does instead of quoting book counts", () => {
    const { rerender } = render(
      <I18nProvider>
        <BatchBooksModal
          open
          onOpenChange={vi.fn()}
          request="validate"
          books={books}
          initialFileId="gen"
          canIncludeUntouchedAi
          onConfirm={vi.fn()}
        />
      </I18nProvider>,
    )
    expect(screen.getByText(/each sign-off is in your name/i)).toBeInTheDocument()
    expect(screen.getByText("Signs off cells nobody has validated.")).toBeInTheDocument()
    expect(screen.getByText("Signs off cells someone else has validated.")).toBeInTheDocument()
    expect(screen.getByText("Signs off AI drafts that have not been edited or validated yet.")).toBeInTheDocument()
    expect(screen.getByText("Signs off cells flagged by your project checks and rules.")).toBeInTheDocument()

    rerender(
      <I18nProvider>
        <BatchBooksModal
          open
          onOpenChange={vi.fn()}
          request="draft"
          books={books}
          initialFileId="gen"
          canIncludeUntouchedAi
          onConfirm={vi.fn()}
        />
      </I18nProvider>,
    )
    expect(screen.getByText("Source text with no translation yet.")).toBeInTheDocument()
    expect(screen.getByText("Replaces unedited AI drafts. Cells a person translated are left alone.")).toBeInTheDocument()
  })
})
