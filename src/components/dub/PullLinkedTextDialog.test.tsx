// COMEANDSEE slice 1 (board 80 D2): the whole-file pull's window.
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { PullLinkedTextDialog, type PullLinkedTextDialogProps } from "./PullLinkedTextDialog"

const plan = { fills: Array.from({ length: 612 }, (_, i) => ({ cellId: `c${i}`, text: "x" })), keptOwnText: 11, noLink: 47, linkedNotTranslated: 0 }
const renderWindow = (over: Partial<PullLinkedTextDialogProps> = {}) => {
  const props: PullLinkedTextDialogProps = {
    open: true, fileName: "207 · Dub", languageName: "Arabic", plan, status: "ready",
    onConfirm: vi.fn(), onCancel: vi.fn(), ...over,
  }
  render(<I18nProvider><PullLinkedTextDialog {...props} /></I18nProvider>)
  return props
}

describe("PullLinkedTextDialog", () => {
  it("says what it will do, with the board's counts, and fills on confirm", () => {
    const props = renderWindow()
    expect(screen.getByText("Pull linked text into 207 · Dub")).toBeTruthy()
    expect(screen.getByText("Fills empty lines with the Arabic of the subtitles they are linked to.")).toBeTruthy()
    expect(screen.getByTestId("pull-count-fills").textContent).toBe("612")
    expect(screen.getByText("empty lines will be filled")).toBeTruthy()
    expect(screen.getByTestId("pull-count-kept").textContent).toBe("11")
    expect(screen.getByTestId("pull-count-nolink").textContent).toBe("47")
    expect(screen.queryByTestId("pull-count-untranslated")).toBeNull()
    expect(screen.getByText("Undo takes the whole pull back in one step.")).toBeTruthy()
    fireEvent.click(screen.getByTestId("pull-linked-confirm"))
    expect(screen.getByTestId("pull-linked-confirm").textContent).toContain("Fill 612 lines")
    expect(props.onConfirm).toHaveBeenCalledTimes(1)
  })

  it("names lines linked to untranslated subtitles only when there are some", () => {
    renderWindow({ plan: { ...plan, linkedNotTranslated: 3 } })
    expect(screen.getByTestId("pull-count-untranslated").textContent).toBe("3")
  })

  it("cannot be confirmed with nothing to fill", () => {
    renderWindow({ plan: { fills: [], keptOwnText: 2, noLink: 0, linkedNotTranslated: 0 } })
    expect(screen.getByText("There are no empty lines to fill.")).toBeTruthy()
    expect(screen.getByTestId("pull-linked-confirm")).toBeDisabled()
  })

  it("says so plainly when the subtitles could not be read", () => {
    renderWindow({ plan: null, status: "error" })
    expect(screen.getByTestId("pull-linked-error").textContent).toContain("Connect to pull linked text")
    expect(screen.getByTestId("pull-linked-confirm")).toBeDisabled()
  })
})
