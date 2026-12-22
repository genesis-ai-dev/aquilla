import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { RemoveReferenceDialog } from "./RemoveReferenceDialog"

describe("RemoveReferenceDialog (Sam, Dec 11: removing a reference asks first)", () => {
  it("says plainly what goes and what stays, and removes only on Remove", () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    render(<RemoveReferenceDialog fileName="Harbor · Subtitles" onConfirm={onConfirm} onCancel={onCancel} />)
    expect(screen.getByText("Remove Harbor · Subtitles as a reference?")).toBeTruthy()
    const body = screen.getByTestId("remove-reference-dialog").textContent ?? ""
    expect(body).toContain("Its row leaves this file's timeline")
    expect(body).toContain("pairings between the two files are kept")
    expect(body).toContain("Lines you pulled from it keep their text")
    fireEvent.click(screen.getByTestId("remove-reference-cancel"))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("remove-reference-confirm"))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId("remove-reference-confirm").textContent).toBe("Remove")
  })

  it("is closed with no file", () => {
    render(<RemoveReferenceDialog fileName={null} onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.queryByTestId("remove-reference-dialog")).toBeNull()
  })
})
