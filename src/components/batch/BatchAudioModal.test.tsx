/**
 * The batch audio dialog gives recordings the choices the text one gives
 * cells: a chapter or the whole book, and which of them the click signs off.
 */
import { createRef } from "react"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import type { BatchAudioStanding, BatchAudioTake } from "@/lib/review/batch-audio-summary"
import { WHOLE_BOOK } from "@/lib/review/batch-scope"
import { ROLE } from "@/lib/sync/role-policy"
import { BatchAudioDialog, BatchAudioModal, type BatchAudioDialogHandle } from "./BatchAudioModal"

let n = 0
const take = (standing: BatchAudioStanding, chapter = "GEN 1"): BatchAudioTake => {
  n++
  return { fileId: "f1", cellId: `c${n}`, audioId: `a${n}`, group: `${chapter}:${n}`, mine: "none", standing }
}

function renderModal(overrides: Partial<Parameters<typeof BatchAudioModal>[0]> = {}) {
  const onConfirm = vi.fn()
  const onClose = vi.fn()
  render(
    <I18nProvider>
      <BatchAudioModal
        onClose={onClose}
        bookName="Genesis"
        chapters={["GEN 1", "GEN 2", "GEN 3"]}
        initialChapter="GEN 1"
        takes={[
          take("needsValidation"), take("needsValidation"), take("validatedByOthers"),
          take("generatedVoice"), take("needsValidation", "GEN 2"), take("alreadyMine", "GEN 3"),
        ]}
        validationCount={1}
        roleLevel={ROLE.REVIEWER}
        onConfirm={onConfirm}
        {...overrides}
      />
    </I18nProvider>,
  )
  return { onConfirm, onClose }
}

const confirm = () => screen.getByRole("button", { name: "Validate audio" })
const box = (name: string | RegExp) => screen.getByRole("checkbox", { name })

describe("BatchAudioModal", () => {
  it("opens on the chapter in view and counts that chapter alone", () => {
    renderModal()
    expect(screen.getByText("Genesis")).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "Chapter" })).toHaveTextContent("GEN 1")
    expect(screen.getByText("Validate 3 recordings?")).toBeInTheDocument()
    expect(screen.getByText("2 recordings nobody else has validated.")).toBeInTheDocument()
  })

  it("widens to the whole book and back to the same chapter", async () => {
    const user = userEvent.setup()
    renderModal({ initialChapter: "GEN 2" })
    expect(screen.getByText("Validate 1 recording?")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Whole book" }))
    expect(screen.getByText("Validate 4 recordings?")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Whole book" }))
    expect(screen.getByRole("combobox", { name: "Chapter" })).toHaveTextContent("GEN 2")
  })

  it("hands back the choices the count was made from", async () => {
    const user = userEvent.setup()
    const { onConfirm } = renderModal()
    expect(box(/1 generated voice/)).not.toBeChecked()
    await user.click(box(/1 generated voice/))
    await user.click(box("Include recordings someone else has validated"))
    expect(screen.getByText("Validate 3 recordings?")).toBeInTheDocument()
    await user.click(confirm())
    expect(onConfirm).toHaveBeenCalledWith({
      includeNeedsValidation: true,
      includeValidatedByOthers: false,
      includeGeneratedVoices: true,
      chapter: "GEN 1",
    })
  })

  it("tells a contributor who can include generated voices", () => {
    renderModal({ roleLevel: ROLE.CONTRIBUTOR })
    expect(box(/1 generated voice/)).toHaveAttribute("aria-disabled", "true")
    expect(screen.getByText(/A reviewer or a project lead can include them here/)).toBeInTheDocument()
  })

  it("cannot confirm when every box is off", async () => {
    const user = userEvent.setup()
    renderModal()
    await user.click(box("Include recordings nobody else has validated"))
    await user.click(box("Include recordings someone else has validated"))
    expect(screen.getByRole("heading", { name: "Batch validate audio" })).toBeInTheDocument()
    expect(confirm()).toBeDisabled()
  })

  it("says why a chapter has nothing to validate", () => {
    renderModal({ initialChapter: "GEN 3" })
    const status = screen.getByRole("status")
    expect(status).toHaveTextContent("Nothing to validate in GEN 3")
    expect(status).toHaveTextContent("You have already validated the 1 recording here.")
    // No advice about a box that has nothing behind it.
    expect(box(/0 generated voices/)).toHaveAttribute("aria-disabled", "true")
    expect(screen.queryByText(/Leave this off/)).toBeNull()
    expect(confirm()).toBeDisabled()
  })

  it("says when a chapter has no recordings", () => {
    renderModal({ takes: [take("needsValidation", "GEN 2")] })
    expect(screen.getByRole("status")).toHaveTextContent("There are no recordings here.")
  })

  it("lists each reason when there is more than one", () => {
    renderModal({ takes: [take("alreadyMine"), take("ownRecording"), take("outOfScope")] })
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "1 recording you have already validated",
      "1 recording you made, so someone else must validate it",
      "1 recording outside your assigned files or language lanes",
    ])
  })

  it("has no chapter to choose on a file without chapters", () => {
    renderModal({ chapters: [], initialChapter: WHOLE_BOOK, validationCount: 2 })
    expect(screen.queryByRole("combobox")).toBeNull()
    expect(screen.getByText("Validate 4 recordings?")).toBeInTheDocument()
    expect(box("Include recordings that still need a signature")).toBeChecked()
  })
})

describe("BatchAudioDialog", () => {
  it("opens on the chapter the editor shows each time, and closes once confirmed", async () => {
    const user = userEvent.setup()
    const ref = createRef<BatchAudioDialogHandle>()
    const onConfirm = vi.fn()
    render(
      <I18nProvider>
        <BatchAudioDialog
          ref={ref}
          lines={[{ group: "GEN 1:1" }, { group: "GEN 2:1" }]}
          takes={[take("needsValidation"), take("needsValidation", "GEN 2")]}
          validationCount={1}
          roleLevel={ROLE.REVIEWER}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    )
    expect(screen.queryByRole("dialog")).toBeNull()
    act(() => ref.current?.open("scripture:GEN:2"))
    expect(screen.getByRole("combobox", { name: "Chapter" })).toHaveTextContent("GEN 2")
    await user.click(confirm())
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ chapter: "GEN 2" }))
    expect(screen.queryByRole("dialog")).toBeNull()
    act(() => ref.current?.open(null))
    expect(screen.getByRole("combobox", { name: "Chapter" })).toHaveTextContent("GEN 1")
  })
})
