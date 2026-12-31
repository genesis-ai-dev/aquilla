// AQU-2675: the "no translation instructions yet" banner shows only to people
// who may change those instructions (the project-settings floor that Living
// Memory → Instructions uses), not to every member.
import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SystemPromptNudge } from "./SystemPromptNudge"
import { ROLE } from "@/lib/frontier/roles"
import { _resetDbForTesting, getProject } from "@/lib/store/project-index"
import type { ProjectRecord } from "@/lib/parsers/types"

const TWO_DAYS_AGO = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()

function project(level: number): ProjectRecord {
  return {
    id: "p1",
    name: "P",
    createdAt: TWO_DAYS_AGO,
    files: [{ id: "f1", name: "GEN", type: "usfm", createdAt: TWO_DAYS_AGO, cellCount: 3 }],
    syncRole: { level, name: "r", source: "server", fetchedAt: TWO_DAYS_AGO },
  } as unknown as ProjectRecord
}

function renderNudge(level: number) {
  return render(<SystemPromptNudge project={project(level)} onWriteInstructions={() => {}} />)
}

afterEach(() => localStorage.clear())

describe("SystemPromptNudge audience (AQU-2675)", () => {
  it("shows nothing to a Viewer", () => {
    renderNudge(ROLE.VIEWER)
    expect(screen.queryByRole("button", { name: "Write instructions" })).not.toBeInTheDocument()
  })

  it("shows nothing to a Contributor", () => {
    renderNudge(ROLE.CONTRIBUTOR)
    expect(screen.queryByRole("button", { name: "Write instructions" })).not.toBeInTheDocument()
  })

  it("shows nothing to a Project Lead, who can't save instructions", () => {
    renderNudge(ROLE.PROJECT_LEAD)
    expect(screen.queryByRole("button", { name: "Write instructions" })).not.toBeInTheDocument()
  })

  it("shows the banner to someone who can edit the instructions", () => {
    renderNudge(ROLE.MAINTAINER)
    expect(screen.getByRole("button", { name: "Write instructions" })).toBeInTheDocument()
  })

  // The project on screen carries organization defaults and server values. Saved
  // as this browser's record, they would read as the project's own settings and
  // could be sent to the server for everyone.
  it("the X keeps the banner away on this device and saves no project record", async () => {
    await _resetDbForTesting()
    const first = renderNudge(ROLE.MAINTAINER)
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
    expect(screen.queryByRole("button", { name: "Write instructions" })).toBeNull()
    first.unmount()
    renderNudge(ROLE.MAINTAINER)
    expect(screen.queryByRole("button", { name: "Write instructions" })).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await getProject("p1")).toBeUndefined()
  })

  it("Write instructions opens them and leaves the banner until they exist (AQU-3036)", () => {
    const open = vi.fn()
    render(<SystemPromptNudge project={project(ROLE.MAINTAINER)} onWriteInstructions={open} />)
    fireEvent.click(screen.getByRole("button", { name: "Write instructions" }))
    expect(open).toHaveBeenCalledTimes(1)
    expect(screen.getByRole("button", { name: "Write instructions" })).toBeInTheDocument()
  })

  it("a dismissal covers only its own project", () => {
    const view = renderNudge(ROLE.MAINTAINER)
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
    view.rerender(<SystemPromptNudge project={{ ...project(ROLE.MAINTAINER), id: "p2" }} onWriteInstructions={() => {}} />)
    expect(screen.getByRole("button", { name: "Write instructions" })).toBeInTheDocument()
  })

  it("still goes away for this visit when the browser refuses to store it", () => {
    const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked") })
    try {
      renderNudge(ROLE.MAINTAINER)
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
      expect(screen.queryByRole("button", { name: "Write instructions" })).toBeNull()
    } finally {
      blocked.mockRestore()
    }
  })
})
