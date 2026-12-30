// AQU-2675: the "no translation instructions yet" banner shows only to people
// who may change those instructions (the project-settings floor that Living
// Memory → Instructions uses), not to every member.
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it } from "vitest"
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
  render(<SystemPromptNudge project={project(level)} onProjectUpdated={() => {}} onCustomize={() => {}} />)
}

describe("SystemPromptNudge audience (AQU-2675)", () => {
  it("shows nothing to a Viewer", () => {
    renderNudge(ROLE.VIEWER)
    expect(screen.queryByRole("button", { name: "Customize" })).not.toBeInTheDocument()
  })

  it("shows nothing to a Contributor", () => {
    renderNudge(ROLE.CONTRIBUTOR)
    expect(screen.queryByRole("button", { name: "Customize" })).not.toBeInTheDocument()
  })

  it("shows nothing to a Project Lead, who can't save instructions", () => {
    renderNudge(ROLE.PROJECT_LEAD)
    expect(screen.queryByRole("button", { name: "Customize" })).not.toBeInTheDocument()
  })

  it("shows the banner to someone who can edit the instructions", () => {
    renderNudge(ROLE.MAINTAINER)
    expect(screen.getByRole("button", { name: "Customize" })).toBeInTheDocument()
  })

  // A project opened from the server has no copy in this browser yet.
  it("keeps a dismissal on a project this browser has no copy of", async () => {
    await _resetDbForTesting()
    renderNudge(ROLE.MAINTAINER)
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
    await waitFor(async () => expect((await getProject("p1"))?.defaultPromptNudgeDismissedAt).toBeTruthy())
  })
})
