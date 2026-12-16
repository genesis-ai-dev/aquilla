import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { ConflictIndicator } from "./ConflictIndicator"
import { __resetConflictsForTests, getConflicts, markConflict } from "@/lib/offline/conflicts"

const KEY_1 = "proj1|file1|GEN 1:1|target|"
const KEY_2 = "proj1|file1|GEN 1:2|target|"

beforeEach(() => {
  __resetConflictsForTests()
})

afterEach(() => {
  __resetConflictsForTests()
})

function mark(key: string, cellId: string, value = "my offline text") {
  markConflict(key, { projectId: "proj1", fileId: "file1", cellId, eventId: `evt-${cellId}`, value })
}

describe("ConflictIndicator", () => {
  it("renders nothing when its cell isn't conflicted", () => {
    render(<ConflictIndicator projectId="proj1" fileId="file1" cellId="GEN 1:1" />)
    expect(screen.queryByTestId("offline-conflict-indicator")).toBeNull()
  })

  it("renders a badge only for the conflicted cell, not an unrelated one", () => {
    mark(KEY_1, "GEN 1:1")
    render(
      <>
        <ConflictIndicator projectId="proj1" fileId="file1" cellId="GEN 1:1" />
        <ConflictIndicator projectId="proj1" fileId="file1" cellId="GEN 1:2" />
        <ConflictIndicator projectId="other" fileId="file1" cellId="GEN 1:1" />
      </>,
    )
    expect(screen.getAllByTestId("offline-conflict-indicator")).toHaveLength(1)
  })

  // WHY: once the catch-up lands the winner, the row shows someone else's
  // text; the badge's note is the user's way back to their own.
  it("quotes the user's offline text and opens the line's history to restore it", async () => {
    const user = userEvent.setup()
    const onOpenHistory = vi.fn()
    mark(KEY_1, "GEN 1:1", "In the beginning, offline")
    render(<ConflictIndicator projectId="proj1" fileId="file1" cellId="GEN 1:1" onOpenHistory={onOpenHistory} />)

    await user.click(screen.getByTestId("offline-conflict-indicator"))
    expect(await screen.findByText("In the beginning, offline")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /open history/i }))
    expect(onOpenHistory).toHaveBeenCalledWith("GEN 1:1")
    // Opening history doesn't resolve it; the user still decides.
    expect(getConflicts().has(KEY_1)).toBe(true)
  })

  it("dismisses only its own cell's conflict", async () => {
    const user = userEvent.setup()
    mark(KEY_1, "GEN 1:1")
    mark(KEY_2, "GEN 1:2")
    render(<ConflictIndicator projectId="proj1" fileId="file1" cellId="GEN 1:1" />)

    await user.click(screen.getByTestId("offline-conflict-indicator"))
    await user.click(await screen.findByRole("button", { name: /dismiss/i }))

    expect(getConflicts().has(KEY_1)).toBe(false)
    expect(getConflicts().has(KEY_2)).toBe(true)
  })
})
