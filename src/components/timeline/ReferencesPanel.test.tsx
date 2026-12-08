// COMEANDSEE batch 3 (M2, board 18): the References panel. One-way (Sam,
// Dec 8): a file shows the files it refers to; a person adds and removes them.
import { fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { addableReferences } from "@/lib/files/file-references"
import { ReferencesPanel, type OutgoingReference } from "./ReferencesPanel"

const out = (over: Partial<OutgoingReference> = {}): OutgoingReference => ({
  id: "s",
  name: "207 · Subtitles",
  status: "ready",
  readAt: Date.now(),
  refreshing: false,
  refreshFailed: false,
  anchor: true,
  onReadAgain: vi.fn(),
  ...over,
})

describe("ReferencesPanel", () => {
  it("on a referring file: the other file, Read again, and Line up; no both-ways checkbox", () => {
    const ref = out()
    const onOpen = vi.fn()
    render(<ReferencesPanel refersTo={[ref]} referredBy={[]} add={null} lineUp={{ toReview: 4, onOpen }} />)
    expect(screen.getByTestId("references-card-s").textContent).toContain("207 · Subtitles")
    expect(screen.getByTestId("references-status").textContent).toMatch(/^Read /)
    expect(screen.queryByRole("checkbox")).toBeNull()
    expect(screen.queryByTestId("references-remove-s")).toBeNull()
    fireEvent.click(screen.getByTestId("references-read-again"))
    expect(ref.onReadAgain).toHaveBeenCalled()
    expect(screen.getByTestId("references-line-up-count").textContent).toBe("4 to review")
    fireEvent.click(screen.getByTestId("references-open-pairings"))
    expect(onOpen).toHaveBeenCalled()
  })

  it("says when the other file could not be read", () => {
    render(<ReferencesPanel refersTo={[out({ status: "error" })]} referredBy={[]} add={null} lineUp={null} />)
    expect(screen.getByTestId("references-status").textContent).toBe("Couldn't read it")
  })

  it("a file another one refers to: a plain list of those files, no toggles", () => {
    render(<ReferencesPanel refersTo={[]} referredBy={[{ id: "d", name: "207 · Dub" }]} add={null} lineUp={null} />)
    expect(screen.getByTestId("references-empty").textContent).toBe("No references.")
    expect(screen.getByTestId("references-referred-by").textContent).toBe("Referred to by207 · Dub")
    expect(screen.queryByRole("checkbox")).toBeNull()
  })

  it("an added reference has Remove", () => {
    const onRemove = vi.fn()
    render(<ReferencesPanel refersTo={[out({ id: "x", name: "Script", anchor: false, onRemove })]} referredBy={[]} add={null} lineUp={null} />)
    expect(screen.getByTestId("references-card-x").textContent).toContain("Shown read-only as its own row")
    fireEvent.click(screen.getByTestId("references-remove-x"))
    expect(onRemove).toHaveBeenCalled()
  })

  it("Add a reference: a plain menu of the other listed files, not the file itself or unlisted ones", async () => {
    const files = [
      { id: "open", name: "207 · Dub", role: "audio-cues", anchorFileId: "subs" },
      { id: "subs", name: "207 · Subtitles", role: "source" },
      { id: "script", name: "Script", role: "source" },
      { id: "companion", name: "timeline content", role: "timeline-content" },
      { id: "notes", name: "Notes", role: "source" },
    ]
    const open = { ...files[0], references: ["notes"] }
    const addable = addableReferences(open, files)
    // Not itself, not its anchor or an added one (already shown), not a companion.
    expect(addable.map((f) => f.id)).toEqual(["script"])
    const onAdd = vi.fn()
    render(<ReferencesPanel refersTo={[]} referredBy={[]} add={{ files: addable, onAdd }} lineUp={null} />)
    await userEvent.click(screen.getByTestId("references-add"))
    const menu = await screen.findByRole("menu")
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Script"])
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Script" }))
    expect(onAdd).toHaveBeenCalledWith("script")
  })

  it("with nothing left to add, the menu says so", async () => {
    render(<ReferencesPanel refersTo={[]} referredBy={[]} add={{ files: [], onAdd: vi.fn() }} lineUp={null} />)
    await userEvent.click(screen.getByTestId("references-add"))
    expect((await screen.findByRole("menuitem")).textContent).toBe("No other files to add")
  })

  it("someone who may not change references sees no Add", () => {
    render(<ReferencesPanel refersTo={[]} referredBy={[]} add={null} lineUp={null} />)
    expect(screen.queryByTestId("references-add")).toBeNull()
  })

  it("a failed Read again keeps the last read's time and says it failed; the date shows when not today", () => {
    const { rerender } = render(<ReferencesPanel refersTo={[out({ refreshFailed: true })]} referredBy={[]} add={null} lineUp={null} />)
    expect(screen.getByTestId("references-status").textContent).toMatch(/^Couldn't read again · read /)
    rerender(<ReferencesPanel refersTo={[out({ refreshing: true })]} referredBy={[]} add={null} lineUp={null} />)
    expect(screen.getByTestId("references-status").textContent).toBe("Reading…")
    const lastYear = new Date(Date.now() - 400 * 86_400_000)
    rerender(<ReferencesPanel refersTo={[out({ readAt: lastYear.getTime() })]} referredBy={[]} add={null} lineUp={null} />)
    expect(screen.getByTestId("references-status").textContent).toContain(String(lastYear.getFullYear()))
  })
})
