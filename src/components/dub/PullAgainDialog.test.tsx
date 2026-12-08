// COMEANDSEE slice 2 (board 80 I2): "Pull again into line 701?".
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { PullAgainDialog } from "./PullAgainDialog"

function renderDialog(over: Partial<Parameters<typeof PullAgainDialog>[0]> = {}) {
  const props = {
    open: true,
    line: "701",
    mine: "متّى!",
    theirs: "يا متّى.",
    referenceName: "207 · Subtitles",
    onReplace: vi.fn(),
    onKeepMine: vi.fn(),
    ...over,
  }
  render(<PullAgainDialog {...props} />)
  return props
}

describe("PullAgainDialog", () => {
  it("names the line and shows both texts, each in its own direction", () => {
    renderDialog()
    expect(screen.getByText("Pull again into line 701?")).toBeTruthy()
    expect(screen.getByText("Line 701 has your own text. Pulling would replace it.")).toBeTruthy()
    expect(screen.getByText("Yours")).toBeTruthy()
    expect(screen.getByText("Now in 207 · Subtitles")).toBeTruthy()
    const mine = screen.getByTestId("pull-again-mine")
    const theirs = screen.getByTestId("pull-again-theirs")
    expect(mine.textContent).toBe("متّى!")
    expect(theirs.textContent).toBe("يا متّى.")
    expect(mine.getAttribute("dir")).toBe("auto")
    expect(theirs.getAttribute("dir")).toBe("auto")
  })

  it("Replace replaces; Keep mine only closes", () => {
    const props = renderDialog()
    fireEvent.click(screen.getByRole("button", { name: "Replace" }))
    expect(props.onReplace).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }))
    expect(props.onKeepMine).toHaveBeenCalledTimes(1)
    expect(props.onReplace).toHaveBeenCalledTimes(1)
  })

  it("both buttons wait while the replace is being written", () => {
    renderDialog({ busy: true })
    expect((screen.getByTestId("pull-again-replace") as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId("pull-again-keep") as HTMLButtonElement).disabled).toBe(true)
  })
})
