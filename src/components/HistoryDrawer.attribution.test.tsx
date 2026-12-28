// Revision attribution — WHY: the "by <author>" line sits in a block of muted
// metadata (badges, timestamps, markers). The name is the only part a reviewer
// scans for, which is why it carries font-medium; keying the line as a single
// catalog string dropped that weight and left the name indistinguishable from
// the chrome around it.
import { describe, it, expect, vi, beforeEach } from "vitest"
import { act, render, screen } from "@testing-library/react"
import { HistoryDrawer } from "./HistoryDrawer"
import type { CellData } from "@/hooks/useCells"
import type { CellHistoryEntry } from "@/lib/parsers/types"

vi.mock("@/hooks/useCellEditHistory", () => ({
  useCellEditHistory: vi.fn(),
}))

import { useCellEditHistory } from "@/hooks/useCellEditHistory"

const mockHook = vi.mocked(useCellEditHistory)

const entry: CellHistoryEntry = {
  timestamp: "2026-07-01T10:00:00.000Z",
  value: "an older translation",
  source: "human",
  author: "ana",
  validated: false,
}

function makeCell(history: CellHistoryEntry[] = []): CellData {
  return {
    id: "c1",
    fileId: "f1",
    original: "source text",
    translated: "target text",
    context: "GEN 1:1",
    history,
  } as CellData
}

beforeEach(() => vi.clearAllMocks())

describe("HistoryDrawer revision attribution", () => {
  it("keeps the author name emphasised inside the translated attribution line", () => {
    mockHook.mockReturnValue({
      history: [entry],
      isLoading: false,
      isError: false,
      failure: null,
      revalidate: vi.fn(),
    })
    render(
      <HistoryDrawer
        cell={makeCell()}
        onClose={vi.fn()}
        projectId="p1"
        fileId="f1"
        getTokenForFile={async () => null}
        isSynced
      />,
    )

    // Assert the element and its class, not the text: "by ana" reads the same
    // whether or not the name is styled, so a text assertion cannot fail on the
    // flattened version.
    const name = screen.getByText("ana")
    expect(name.tagName).toBe("SPAN")
    expect(name).toHaveClass("font-medium")
    // The word before it comes from the same translated sentence, so the
    // translator still controls where the name goes.
    expect(name.parentElement?.textContent).toContain("by ana")
  })
})

it("updates edit ages while open and switches to calendar labels at local midnight", () => {
  vi.useFakeTimers()
  try {
    const edited = new Date(2026, 11, 9, 21, 32, 15)
    vi.setSystemTime(edited)
    mockHook.mockReturnValue({
      history: [], isLoading: false, isError: false, failure: null, revalidate: vi.fn(),
    })
    render(<HistoryDrawer cell={makeCell([{ ...entry, timestamp: edited.toISOString() }])} onClose={vi.fn()} />)
    const time = screen.getByText(/^Just now/)

    const localClock = new Intl.DateTimeFormat("en", { timeStyle: "medium" }).format(edited)
    expect(time.textContent).toContain(localClock)
    act(() => vi.advanceTimersByTime(60_000))
    expect(time).toHaveTextContent("1 minute ago")
    for (let minute = 1; minute < 60; minute++) act(() => vi.advanceTimersByTime(60_000))
    expect(time).toHaveTextContent("1 hour ago")
    act(() => vi.advanceTimersByTime(3_600_000))
    act(() => vi.advanceTimersByTime(3_600_000))
    expect(time).toHaveTextContent("Yesterday")
    act(() => vi.advanceTimersByTime(24 * 3_600_000))
    expect(time).toHaveTextContent("Dec 9")
    expect(time.textContent).toContain(localClock)
  } finally {
    vi.useRealTimers()
  }
})
