/**
 * AQU-2956 — the per-cell drawer's walk stepper.
 *
 * Opening a comment from the Comments list used to be a one-way trip: to read
 * the next one you went back to the list and clicked it. With a walk in hand
 * the drawer says where the reader is and moves them on. The stepper must stay
 * absent when there is no walk, because a thread opened from its cell badge is
 * not a position in any list.
 */
import { describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { CommentsDrawer } from "./CommentsDrawer"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { CellData } from "@/hooks/useCells"

vi.mock("./CommentThread", () => ({
  CommentThread: () => <div data-testid="comment-thread" />,
}))

const PROJECT: ProjectRecord = {
  id: "proj-1",
  name: "BibleProject French",
  sourceLanguage: "en",
  targetLanguage: "fr",
  createdAt: new Date().toISOString(),
  files: [],
  members: [],
}

const CELL: CellData = {
  id: "cell-1",
  fileId: "file-1",
  original: "Hello",
  translated: "Bonjour",
  context: "Holy Week and Easter",
  group: "g1",
  type: "text",
  status: "unvalidated",
  validationStatus: "none",
  activeValidators: [],
  validationHistory: [],
  history: [],
  threads: [],
}

const noop = () => {}

function renderDrawer(props: Partial<React.ComponentProps<typeof CommentsDrawer>> = {}) {
  return render(
    <CommentsDrawer
      project={PROJECT}
      cell={CELL}
      liveComments={[]}
      onClose={noop}
      onNewThread={noop}
      onReply={noop}
      onResolve={noop}
      onReopen={noop}
      {...props}
    />,
  )
}

describe("CommentsDrawer walk stepper (AQU-2956)", () => {
  it("has no stepper when the thread was not opened from a list", () => {
    renderDrawer()
    expect(screen.queryByTestId("comments-drawer-walk")).not.toBeInTheDocument()
  })

  it("says where the reader is in the list", () => {
    renderDrawer({ walkPosition: { index: 3, total: 20 }, onWalkStep: vi.fn() })
    expect(screen.getByTestId("comments-drawer-walk-position")).toHaveTextContent(
      "Comment 3 of 20",
    )
  })

  it("steps forward and back without going via the list", async () => {
    const onWalkStep = vi.fn()
    renderDrawer({ walkPosition: { index: 3, total: 20 }, onWalkStep })
    const user = userEvent.setup()

    await user.click(screen.getByRole("button", { name: /next comment/i }))
    expect(onWalkStep).toHaveBeenLastCalledWith(1)

    await user.click(screen.getByRole("button", { name: /previous comment/i }))
    expect(onWalkStep).toHaveBeenLastCalledWith(-1)
  })

  it("stops at the last comment", () => {
    renderDrawer({ walkPosition: { index: 20, total: 20 }, onWalkStep: vi.fn() })
    expect(screen.getByRole("button", { name: /next comment/i })).toBeDisabled()
    expect(screen.getByRole("button", { name: /previous comment/i })).toBeEnabled()
  })

  it("stops at the first comment", () => {
    renderDrawer({ walkPosition: { index: 1, total: 20 }, onWalkStep: vi.fn() })
    expect(screen.getByRole("button", { name: /previous comment/i })).toBeDisabled()
    expect(screen.getByRole("button", { name: /next comment/i })).toBeEnabled()
  })

  it("disables both ends of a one-comment list", () => {
    renderDrawer({ walkPosition: { index: 1, total: 1 }, onWalkStep: vi.fn() })
    expect(screen.getByRole("button", { name: /previous comment/i })).toBeDisabled()
    expect(screen.getByRole("button", { name: /next comment/i })).toBeDisabled()
  })

  it("keeps the thread list and composer alongside the stepper", () => {
    // No regression: the stepper is a header row, not a replacement for the
    // drawer — replying and resolving still happen in the thread below it.
    renderDrawer({ walkPosition: { index: 2, total: 5 }, onWalkStep: vi.fn() })
    expect(screen.getByTestId("comments-drawer-walk")).toBeInTheDocument()
    expect(screen.getByText(/No comments yet/i)).toBeInTheDocument()
    expect(
      screen.getByRole("textbox", { name: /new thread/i }),
    ).toBeInTheDocument()
  })
})
