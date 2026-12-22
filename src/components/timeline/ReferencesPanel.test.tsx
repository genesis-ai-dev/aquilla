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
  onRefresh: vi.fn(),
  ...over,
})

describe("ReferencesPanel", () => {
  it("a reference card: the other file, Refresh, and its Check menu (Line up, Check characters); no both-ways checkbox", async () => {
    const onOpen = vi.fn()
    const onCharacters = vi.fn()
    const ref = out({ lineUp: { toReview: 4, onOpen }, checkCharacters: { open: 2, onOpen: onCharacters } })
    render(<ReferencesPanel refersTo={[ref, out({ id: "x", name: "Script", lineUp: { toReview: null, onOpen: vi.fn() } })]} referredBy={[]} add={null} />)
    expect(screen.getByTestId("references-card-s").textContent).toContain("207 · Subtitles")
    const card = within(screen.getByTestId("references-card-s"))
    expect(card.getByTestId("references-status").textContent).toMatch(/^Updated /)
    expect(screen.queryByRole("checkbox")).toBeNull()
    expect(screen.queryByTestId("references-remove-s")).toBeNull()
    expect(card.getByTestId("references-read-again").getAttribute("aria-label")).toBe("Refresh")
    fireEvent.click(card.getByTestId("references-read-again"))
    expect(ref.onRefresh).toHaveBeenCalled()
    // Only the one lined up has a count; every card has the Check menu
    // (question 267: the checks live on the reference).
    expect(screen.getAllByTestId("references-line-up-count").map((e) => e.textContent)).toEqual(["4 to review"])
    expect(screen.getByTestId("references-check-x")).toBeTruthy()
    expect(screen.getByTestId("references-check-count").textContent).toBe("2")
    const user = userEvent.setup()
    await user.click(screen.getByTestId("references-check-s"))
    await user.click(await screen.findByTestId("references-open-pairings-s"))
    expect(onOpen).toHaveBeenCalled()
    await user.click(screen.getByTestId("references-check-s"))
    await user.click(await screen.findByTestId("references-check-characters-s"))
    expect(onCharacters).toHaveBeenCalled()
    // Check characters is only on the reference lined up with.
    await user.click(screen.getByTestId("references-check-x"))
    expect(await screen.findByTestId("references-open-pairings-x")).toBeTruthy()
    expect(screen.queryByTestId("references-check-characters-x")).toBeNull()
  })

  // Sam, Dec 11: until a first pull, the reference linked with offers it.
  it("the reference linked with offers Pull linked text when asked to; others don't", () => {
    const onPull = vi.fn()
    render(<ReferencesPanel refersTo={[
      out({ lineUp: { toReview: 0, onOpen: vi.fn() }, pull: { disabled: false, onOpen: onPull } }),
      out({ id: "x", name: "Script", lineUp: { toReview: null, onOpen: vi.fn() } }),
    ]} referredBy={[]} add={null} />)
    fireEvent.click(screen.getByTestId("references-pull-s"))
    expect(onPull).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId("references-pull-s").textContent).toBe("Pull linked text")
    expect(screen.queryByTestId("references-pull-x")).toBeNull()
  })

  it("a pull that can't run yet is shown greyed", () => {
    render(<ReferencesPanel refersTo={[out({ lineUp: { toReview: 0, onOpen: vi.fn() }, pull: { disabled: true, onOpen: vi.fn() } })]} referredBy={[]} add={null} />)
    expect((screen.getByTestId("references-pull-s") as HTMLButtonElement).disabled).toBe(true)
  })

  it("says when the other file could not be read", () => {
    render(<ReferencesPanel refersTo={[out({ status: "error" })]} referredBy={[]} add={null} />)
    expect(screen.getByTestId("references-status").textContent).toBe("Couldn't read it")
  })

  it("a file another one refers to: a plain list of those files, no toggles", () => {
    render(<ReferencesPanel refersTo={[]} referredBy={[{ id: "d", name: "207 · Dub" }]} add={null} />)
    expect(screen.getByTestId("references-empty").textContent).toBe("No references.")
    expect(screen.getByTestId("references-referred-by").textContent).toBe("Referred to by207 · Dub")
    expect(screen.queryByRole("checkbox")).toBeNull()
  })

  it("a reference has Remove; without Line up for someone who may not pair", () => {
    const onRemove = vi.fn()
    render(<ReferencesPanel refersTo={[out({ id: "x", name: "Script", onRemove })]} referredBy={[]} add={null} />)
    expect(screen.getByTestId("references-card-x").textContent).toContain("Shown read-only as its own row")
    fireEvent.click(screen.getByTestId("references-remove-x"))
    expect(onRemove).toHaveBeenCalled()
    expect(screen.queryByTestId("references-line-up-x")).toBeNull()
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
    // Not itself, not one already shown, not a companion. Its import's link
    // (the anchor) is an ordinary file to add.
    expect(addable.map((f) => f.id)).toEqual(["subs", "script"])
    const onAdd = vi.fn()
    render(<ReferencesPanel refersTo={[]} referredBy={[]} add={{ files: addable, onAdd }} />)
    await userEvent.click(screen.getByTestId("references-add"))
    const menu = await screen.findByRole("menu")
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["207 · Subtitles", "Script"])
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Script" }))
    expect(onAdd).toHaveBeenCalledWith("script")
  })

  it("with nothing left to add, the menu says so", async () => {
    render(<ReferencesPanel refersTo={[]} referredBy={[]} add={{ files: [], onAdd: vi.fn() }} />)
    await userEvent.click(screen.getByTestId("references-add"))
    expect((await screen.findByRole("menuitem")).textContent).toBe("No other files to add")
  })

  it("someone who may not change references sees no Add", () => {
    render(<ReferencesPanel refersTo={[]} referredBy={[]} add={null} />)
    expect(screen.queryByTestId("references-add")).toBeNull()
  })

  it("a failed Refresh keeps the last read's time and says it failed; the date shows when not today", () => {
    const { rerender } = render(<ReferencesPanel refersTo={[out({ refreshFailed: true })]} referredBy={[]} add={null} />)
    expect(screen.getByTestId("references-status").textContent).toMatch(/^Couldn't refresh · updated /)
    rerender(<ReferencesPanel refersTo={[out({ refreshing: true })]} referredBy={[]} add={null} />)
    expect(screen.getByTestId("references-status").textContent).toBe("Reading…")
    const lastYear = new Date(Date.now() - 400 * 86_400_000)
    rerender(<ReferencesPanel refersTo={[out({ readAt: lastYear.getTime() })]} referredBy={[]} add={null} />)
    expect(screen.getByTestId("references-status").textContent).toContain(String(lastYear.getFullYear()))
  })

  it("announces drift in plain words: changed since the pull (Pull again) and lines that can be paired (Re-pair)", () => {
    const onPullAgain = vi.fn()
    const onRepair = vi.fn()
    render(<ReferencesPanel refersTo={[out({
      changedSincePull: { count: 3, disabled: false, onPullAgain },
      unpaired: { count: 1, disabled: false, onRepair },
    })]} referredBy={[]} add={null} />)
    expect(screen.getByTestId("references-changed-s").textContent).toContain("3 lines changed in 207 · Subtitles since your pull")
    expect(screen.getByTestId("references-unpaired-s").textContent).toContain("1 line can be paired")
    fireEvent.click(screen.getByTestId("references-pull-again-s"))
    fireEvent.click(screen.getByTestId("references-repair-s"))
    expect(onPullAgain).toHaveBeenCalled()
    expect(onRepair).toHaveBeenCalled()
  })

  it("says nothing about drift when there is none", () => {
    render(<ReferencesPanel refersTo={[out()]} referredBy={[]} add={null} />)
    expect(screen.queryByTestId("references-changed-s")).toBeNull()
    expect(screen.queryByTestId("references-unpaired-s")).toBeNull()
  })
})
