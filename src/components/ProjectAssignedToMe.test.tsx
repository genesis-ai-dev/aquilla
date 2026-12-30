// AQU-192: ProjectAssignedToMe tests — pickup list rendering + jump.
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithTooltips } from "@/test-utils/tooltip"
import { ProjectAssignedToMe } from "./ProjectAssignedToMe"
import type { MyAssignment } from "@/lib/sync/assignments"
import { fmtDeadlineDate } from "@/lib/format-date"

vi.mock("@/lib/sync/assignments", () => ({
  getMyAssignments: vi.fn(),
}))

import { getMyAssignments } from "@/lib/sync/assignments"
const mockGetMyAssignments = vi.mocked(getMyAssignments)

function makeAssignment(overrides: Partial<MyAssignment> = {}): MyAssignment {
  return {
    assignmentId: "asgn-1",
    projectId: "proj-1",
    fileId: "file-1",
    scopeKind: "books",
    scopeLabel: "Genesis",
    targetLang: "",
    deadline: null,
    note: null,
    cellsTotal: 10,
    cellsDone: 3,
    createdAt: Date.now(),
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

/** The list lives in a popover: wait for the sidebar button, then open it. */
async function openPopover() {
  const trigger = await screen.findByText("My assignments")
  fireEvent.click(trigger)
}

describe("ProjectAssignedToMe", () => {
  it("puts the soonest due first, undated last, and marks what is late", async () => {
    mockGetMyAssignments.mockResolvedValue([
      makeAssignment({ assignmentId: "none", scopeLabel: "Undated" }),
      makeAssignment({ assignmentId: "far", scopeLabel: "Far", deadline: "2999-01-01" }),
      makeAssignment({ assignmentId: "late", scopeLabel: "Late", deadline: "2020-01-01" }),
    ])
    render(<ProjectAssignedToMe projectId="proj-1" jwt="test-jwt" />)
    await openPopover()
    expect(await screen.findByTestId("assigned-deadline-late")).toHaveTextContent("Overdue")
    expect(screen.queryByTestId("assigned-deadline-far")).toBeNull()
    expect(screen.getAllByText(/^(Undated|Far|Late)$/).map((el) => el.textContent)).toEqual(["Late", "Far", "Undated"])
  })

  it("renders nothing when there are no assignments", async () => {
    mockGetMyAssignments.mockResolvedValue([])
    const { container } = render(
      <ProjectAssignedToMe projectId="proj-1" jwt="test-jwt" />,
    )
    // Wait for the effect to run
    await waitFor(() => expect(mockGetMyAssignments).toHaveBeenCalledTimes(1))
    // Component self-hides on empty
    expect(container.firstChild).toBeNull()
  })

  it("AQU-1969: labels a validate assignment as validating", async () => {
    mockGetMyAssignments.mockResolvedValue([
      makeAssignment({ scopeLabel: "Genesis", kind: "validate", cellsDone: 3, cellsTotal: 10 }),
      makeAssignment({ assignmentId: "asgn-2", scopeLabel: "Exodus", kind: "translate" }),
    ])
    render(<ProjectAssignedToMe projectId="proj-1" jwt="test-jwt" />)
    await openPopover()
    expect(await screen.findByText("Genesis")).toBeTruthy()
    expect(screen.getAllByText("Validating")).toHaveLength(1)
    expect(screen.getByText("Genesis").parentElement?.textContent).toContain("Validating")
  })

  it("renders assignment rows with progress when assignments exist", async () => {
    mockGetMyAssignments.mockResolvedValue([
      makeAssignment({ scopeLabel: "Genesis", cellsDone: 3, cellsTotal: 10 }),
      makeAssignment({ assignmentId: "asgn-2", scopeLabel: "Exodus", cellsDone: 5, cellsTotal: 5 }),
    ])
    render(<ProjectAssignedToMe projectId="proj-1" jwt="test-jwt" />)
    await openPopover()
    expect(await screen.findByText("Genesis")).toBeTruthy()
    expect(screen.getByText("Exodus")).toBeTruthy()
    // Progress: 3/10 = 30%, 5/5 = 100%
    expect(screen.getByText("3/10 cells")).toBeTruthy()
    expect(screen.getByText("5/5 cells")).toBeTruthy()
    expect(screen.getByText("30%")).toBeTruthy()
    expect(screen.getByText("100%")).toBeTruthy()
  })

  // AQU-729 / AQU-538 (§3.5): every assignment renders a lane chip — named
  // lanes use the tag, the default lane uses the project's target language
  // (never a blank and never the word "default").
  it("renders a lane chip for every assignment", async () => {
    mockGetMyAssignments.mockResolvedValue([
      makeAssignment({ assignmentId: "asgn-es", scopeLabel: "Genesis", targetLang: "es" }),
      makeAssignment({ assignmentId: "asgn-def", scopeLabel: "Exodus", targetLang: "" }),
    ])
    render(
      <ProjectAssignedToMe
        projectId="proj-1"
        jwt="test-jwt"
        defaultLaneLabel="Portuguese"
      />,
    )
    await openPopover()
    await waitFor(() => expect(screen.getByText("Genesis")).toBeTruthy())
    expect(screen.getByText("es")).toBeTruthy()
    expect(screen.getByText("Portuguese")).toBeTruthy()
    expect(screen.queryByText(/^default$/i)).toBeNull()
  })

  it("passes the whole assignment to onJumpToAssignment when a row is clicked", async () => {
    // AQU-690: the handler needs the file + lane, not just the label, to open
    // the assignment's file and switch to its lane.
    const assignment = makeAssignment({ scopeLabel: "Genesis", fileId: "file-B", targetLang: "es" })
    mockGetMyAssignments.mockResolvedValue([assignment])
    const onJump = vi.fn()
    render(
      <ProjectAssignedToMe projectId="proj-1" jwt="test-jwt" onJumpToAssignment={onJump} />,
    )
    await openPopover()
    await waitFor(() => expect(screen.getByText("Genesis")).toBeTruthy())
    fireEvent.click(screen.getByText("Genesis").closest("button")!)
    expect(onJump).toHaveBeenCalledWith(assignment)
    // Jumping takes the user to the work, so the popover gets out of the way.
    await waitFor(() => expect(screen.queryByText("Genesis")).toBeNull())
  })

  it("shows deadline when present", async () => {
    mockGetMyAssignments.mockResolvedValue([
      makeAssignment({ scopeLabel: "Genesis", deadline: "2026-07-01" }),
    ])
    render(<ProjectAssignedToMe projectId="proj-1" jwt="test-jwt" />)
    await openPopover()
    await waitFor(() => {
      expect(screen.getByText(`Due ${fmtDeadlineDate("2026-07-01", undefined, "en")}`)).toBeTruthy()
    })
  })

  // The sidebar button carries the count so the list can stay closed until
  // the user asks for it, without hiding that there is work waiting.
  it("keeps the list closed until the sidebar button is clicked, showing the count", async () => {
    mockGetMyAssignments.mockResolvedValue([
      makeAssignment(),
      makeAssignment({ assignmentId: "asgn-2", scopeLabel: "Exodus" }),
    ])
    render(<ProjectAssignedToMe projectId="proj-1" jwt="test-jwt" />)
    const trigger = (await screen.findByText("My assignments")).closest("button")!
    await waitFor(() => expect(trigger.textContent).toContain("2"))
    expect(screen.queryByText("Genesis")).toBeNull()
    fireEvent.click(trigger)
    expect(await screen.findByText("Genesis")).toBeTruthy()
  })

  // AQU-495 regression: this is the mechanism that makes the sidebar "My
  // assignments" panel update live after a create — ProjectWorkspace.tsx
  // increments `assignmentsRefreshKey` from AssignModal's `onAssigned`
  // callback, which flows into this `refreshKey` prop.
  it("re-fetches when refreshKey increments", async () => {
    mockGetMyAssignments.mockResolvedValue([makeAssignment()])
    const { rerender } = render(
      <ProjectAssignedToMe projectId="proj-1" jwt="test-jwt" refreshKey={0} />,
    )
    await waitFor(() => expect(mockGetMyAssignments).toHaveBeenCalledTimes(1))
    rerender(<ProjectAssignedToMe projectId="proj-1" jwt="test-jwt" refreshKey={1} />)
    await waitFor(() => expect(mockGetMyAssignments).toHaveBeenCalledTimes(2))
  })
})

// AQU-2260 (Sam, Oct 29): a row says nothing on hover. The assigner's note was
// only ever in the hover; it is now printed in the row.
describe("ProjectAssignedToMe row note", () => {
  it("prints the assignment's note in its row, and shows nothing on hover", async () => {
    mockGetMyAssignments.mockResolvedValue([makeAssignment({ note: "Start with the genealogies" })])
    renderWithTooltips(<ProjectAssignedToMe projectId="proj-1" jwt="test-jwt" onJumpToAssignment={vi.fn()} />)
    await openPopover()
    const row = (await screen.findByText("Genesis")).closest("button")!
    expect(row).toHaveTextContent("Start with the genealogies")
    await userEvent.setup().hover(row)
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByRole("tooltip")).toBeNull()
  })
})
