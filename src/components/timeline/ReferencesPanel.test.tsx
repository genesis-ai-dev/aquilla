// COMEANDSEE batch 3 (M2, board 18): the References panel.
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { ReferencesPanel } from "./ReferencesPanel"

const out = (over: Partial<Parameters<typeof ReferencesPanel>[0]["refersTo"] & object> = {}) => ({
  id: "s",
  name: "207 · Subtitles",
  status: "ready" as const,
  readAt: Date.now(),
  refreshing: false,
  refreshFailed: false,
  bothWaysPossible: true,
  onReadAgain: vi.fn(),
  bothWays: false,
  onBothWaysChange: vi.fn(),
  ...over,
})

describe("ReferencesPanel", () => {
  it("on a referring file: the other file, both ways, and Line up", () => {
    const ref = out()
    const onOpen = vi.fn()
    render(<ReferencesPanel refersTo={ref} referredBy={[]} lineUp={{ toReview: 4, onOpen }} />)
    expect(screen.getByTestId("references-card-out").textContent).toContain("207 · Subtitles")
    expect(screen.getByTestId("references-status").textContent).toMatch(/^Read /)
    fireEvent.click(screen.getByTestId("references-both-ways"))
    expect(ref.onBothWaysChange).toHaveBeenCalledWith(true)
    fireEvent.click(screen.getByTestId("references-read-again"))
    expect(ref.onReadAgain).toHaveBeenCalled()
    expect(screen.getByTestId("references-line-up-count").textContent).toBe("4 to review")
    fireEvent.click(screen.getByTestId("references-open-pairings"))
    expect(onOpen).toHaveBeenCalled()
  })

  it("says when the other file could not be read", () => {
    render(<ReferencesPanel refersTo={out({ status: "error" })} referredBy={[]} lineUp={null} />)
    expect(screen.getByTestId("references-status").textContent).toBe("Couldn't read it")
  })

  it("on a referred-to file: where to turn both ways on, or the referring file's card", () => {
    const inc = { id: "d", name: "207 · Dub", possible: true, lines: "ready" as const }
    const { rerender } = render(<ReferencesPanel refersTo={null} referredBy={[{ ...inc, bothWays: false }]} lineUp={null} />)
    expect(screen.getByTestId("references-referred-by-d").textContent).toBe(
      "No references. 207 · Dub refers to this file; tick “both ways” there to see it here.",
    )
    expect(screen.queryByTestId("references-line-up")).toBeNull()
    rerender(<ReferencesPanel refersTo={null} referredBy={[{ ...inc, bothWays: true }]} lineUp={null} />)
    expect(screen.getByTestId("references-card-in-d").textContent).toContain("shows itself here too (both ways)")
    rerender(<ReferencesPanel refersTo={null} referredBy={[{ ...inc, bothWays: true, lines: "failed" }]} lineUp={null} />)
    expect(screen.getByTestId("references-card-in-d-hint").textContent).toMatch(/^Couldn't read 207 · Dub's lines/)
    rerender(<ReferencesPanel refersTo={null} referredBy={[{ ...inc, bothWays: true, lines: "empty" }]} lineUp={null} />)
    expect(screen.getByTestId("references-card-in-d-hint").textContent).toBe("207 · Dub has no timed lines to show here.")
  })

  it("where both ways cannot show anything: no checkbox, and no claim on the other side", () => {
    const { rerender } = render(<ReferencesPanel refersTo={out({ bothWaysPossible: false })} referredBy={[]} lineUp={null} />)
    expect(screen.queryByTestId("references-both-ways")).toBeNull()
    rerender(<ReferencesPanel refersTo={null} referredBy={[{ id: "d", name: "207 · Dub", possible: false, bothWays: true, lines: "ready" }]} lineUp={null} />)
    expect(screen.queryByTestId("references-card-in-d")).toBeNull()
    expect(screen.getByTestId("references-referred-by-d").textContent).toBe("No references. 207 · Dub refers to this file.")
  })

  it("a failed Read again keeps the last read's time and says it failed; the date shows when not today", () => {
    const { rerender } = render(<ReferencesPanel refersTo={out({ refreshFailed: true })} referredBy={[]} lineUp={null} />)
    expect(screen.getByTestId("references-status").textContent).toMatch(/^Couldn't read again · read /)
    rerender(<ReferencesPanel refersTo={out({ refreshing: true })} referredBy={[]} lineUp={null} />)
    expect(screen.getByTestId("references-status").textContent).toBe("Reading…")
    const lastYear = new Date(Date.now() - 400 * 86_400_000)
    rerender(<ReferencesPanel refersTo={out({ readAt: lastYear.getTime() })} referredBy={[]} lineUp={null} />)
    expect(screen.getByTestId("references-status").textContent).toContain(String(lastYear.getFullYear()))
  })
})
