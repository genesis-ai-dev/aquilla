// AQU-2675: the AI-draft button on a line you can't edit says WHY — the same
// reason the editor's banner gives — and blames git only on a git project.
import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { TargetDraftActions } from "./TargetCellActions"
import { resolveEditorCapabilities } from "@/hooks/useProjectPermissions"
import { ROLE } from "@/lib/frontier/roles"
import type { ProjectRecord } from "@/lib/parsers/types"

const base = { id: "p1", name: "P", createdAt: new Date().toISOString(), files: [] } as unknown as ProjectRecord

const cloudViewer = {
  ...base,
  syncRole: { level: ROLE.VIEWER, name: "viewer", source: "server", fetchedAt: new Date().toISOString() },
} as ProjectRecord

const gitProject = {
  ...base,
  permissions: { source: "gitlab", canEditContent: false, canEditComments: false, canResolveComments: false, canPush: false },
} as ProjectRecord

function renderDraft(project: ProjectRecord) {
  const caps = resolveEditorCapabilities(project)
  render(
    <TargetDraftActions
      targetText=""
      editable={caps.canEdit}
      readOnlyReason={caps.readOnlyLabel}
      isAnonymous={false}
      isCompletionConfigured
      isCompletionAvailable
      isLoading={false}
      onDraft={() => {}}
    />,
  )
}

describe("TargetDraftActions read-only tooltip (AQU-2675)", () => {
  it("gives a Viewer on a cloud project their role's reason, not git", () => {
    renderDraft(cloudViewer)
    expect(screen.getByRole("button", { name: "Viewing as viewer — read only" })).toBeDisabled()
    expect(screen.queryByRole("button", { name: /imported from Git/ })).not.toBeInTheDocument()
  })

  it("still says git on a git-imported project", () => {
    renderDraft(gitProject)
    expect(screen.getByRole("button", { name: "Read-only (imported from Git)" })).toBeDisabled()
  })
})
