// A version's styling is part of what was saved, so the history shows it.
//
// WHY: every commit carries the styled markup (`valueHtml`) beside the plain
// text, and "Restore this version" puts that markup back. The drawer drew only
// the plain text, and it folded a commit that changed nothing but the styling
// into the commit before it (their text is equal, so it read as an
// "incremental edit"). A translator who made a word bold saw no trace of it.
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, within } from "@testing-library/react"
import { HistoryDrawer } from "./HistoryDrawer"
import type { CellData } from "@/hooks/useCells"
import type { CellHistoryEntry } from "@/lib/parsers/types"

vi.mock("@/hooks/useCellEditHistory", () => ({
  useCellEditHistory: vi.fn(),
}))

import { useCellEditHistory } from "@/hooks/useCellEditHistory"

const mockHook = vi.mocked(useCellEditHistory)

const CELL = {
  id: "c1",
  fileId: "f1",
  original: "source text",
  translated: "hello world",
  history: [],
} as unknown as CellData

const BASE_PROPS = {
  cell: CELL,
  onClose: vi.fn(),
  projectId: "p1",
  fileId: "f1",
  getTokenForFile: async () => "token",
  isSynced: true,
}

const T0 = Date.parse("2026-07-01T10:00:00.000Z")

/** Commits by one author a second apart: close enough to share an edit session. */
function entry(i: number, value: string, valueHtml?: string): CellHistoryEntry {
  return {
    timestamp: new Date(T0 + i * 1000).toISOString(),
    value,
    ...(valueHtml !== undefined ? { valueHtml } : {}),
    source: "human",
    author: "alice",
    validated: false,
    eventId: `e${i}`,
    isStale: false,
  }
}

function show(history: CellHistoryEntry[]) {
  mockHook.mockReturnValue({ history, isLoading: false, isError: false, failure: null, revalidate: vi.fn() })
  return render(<HistoryDrawer {...BASE_PROPS} />)
}

/** The revision cards, newest first. The intermediate-edits list is nested
 *  inside a card, so only the outer list's items count. */
function revisions(): HTMLElement[] {
  return within(screen.getAllByRole("list")[0]).getAllByRole("listitem")
}

beforeEach(() => vi.clearAllMocks())

describe("HistoryDrawer styling", () => {
  it("draws a version with the bold and italic it was saved with", () => {
    show([entry(0, "hello world", "<p>hello <strong>world</strong> <em>again</em></p>")])

    const [card] = revisions()
    expect(card.querySelector("strong")?.textContent).toBe("world")
    expect(card.querySelector("em")?.textContent).toBe("again")
  })

  it("keeps a change of styling alone as its own revision", () => {
    show([
      entry(0, "hello world", "<p>hello world</p>"),
      entry(1, "hello world", "<p>hello <strong>world</strong></p>"),
    ])

    const cards = revisions()
    expect(cards).toHaveLength(2)
    // Newest first: the bold version, then the plain one it replaced.
    expect(cards[0].querySelector("strong")?.textContent).toBe("world")
    expect(cards[1].querySelector("strong")).toBeNull()
    expect(cards[1].textContent).toContain("hello world")
  })

  it("shows styling being removed as a revision too", () => {
    show([
      entry(0, "hello world", "<p>hello <strong>world</strong></p>"),
      entry(1, "hello world", "<p>hello world</p>"),
    ])

    const cards = revisions()
    expect(cards).toHaveLength(2)
    expect(cards[0].querySelector("strong")).toBeNull()
    expect(cards[1].querySelector("strong")?.textContent).toBe("world")
  })

  it("does not split typing into revisions over markup that styles nothing", () => {
    // An older commit has no markup; a newer one wraps the same words in a
    // bare paragraph. Nothing a reader can see changed, so they stay one group.
    show([
      entry(0, "hello world"),
      entry(1, "hello world", "<p>hello world</p>"),
    ])

    expect(revisions()).toHaveLength(1)
  })

  it("draws the styling of an intermediate edit when the group is expanded", () => {
    show([
      entry(0, "hello", "<p><strong>hello</strong></p>"),
      entry(1, "hello world", "<p><strong>hello</strong> world</p>"),
    ])

    const [card] = revisions()
    screen.getByText("Show intermediate edits").click()
    return screen.findByText("Hide intermediate edits").then(() => {
      const nested = within(card).getByRole("list")
      expect(nested.querySelector("strong")?.textContent).toBe("hello")
    })
  })
})
