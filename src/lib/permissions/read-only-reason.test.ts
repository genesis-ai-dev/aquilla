// AQU-2675 (joined roles branch, Nov 27): the editor's read-only banner and
// the agent pane's read-only reason are one sentence. The agent pane used to
// read the role label alone, so an admin who had not entered the code was
// told "Viewing as viewer — read only", and a Reviewer the project's text rule
// shuts out was told "you can validate", while the editor said otherwise.
import { describe, it, expect } from "vitest"
import { editorReadOnlyText } from "./read-only-reason"
import { resolveEditorCapabilities } from "@/hooks/useProjectPermissions"
import { translate } from "@/lib/i18n/translate"
import { ROLE } from "@/lib/frontier/roles"
import type { ProjectRecord } from "@/lib/parsers/types"

const t = ((key: string) => translate(undefined, key as never)) as Parameters<typeof editorReadOnlyText>[3]
const project = (level: number, extra: Partial<ProjectRecord> = {}) =>
  ({ id: "p", name: "P", syncRole: { level, source: "server" }, ...extra }) as unknown as ProjectRecord
const text = (p: ProjectRecord, archivedLaneLabel: string | null = null) =>
  editorReadOnlyText(p, resolveEditorCapabilities(p, { archivedLaneLabel }), { archivedLaneLabel, username: "ana" }, t).text

describe("editorReadOnlyText", () => {
  it("gives each role below Contributor its own sentence, and none from Contributor up", () => {
    expect(text(project(ROLE.VIEWER))).toBe("Viewing as viewer — read only")
    expect(text(project(ROLE.COMMENTER))).toBe("Viewing as commenter — you can comment")
    expect(text(project(ROLE.REVIEWER))).toBe("Viewing as reviewer — you can validate and comment")
    expect(text(project(ROLE.CONTRIBUTOR))).toBeNull()
    expect(text(project(ROLE.PROJECT_LEAD))).toBeNull()
  })

  it("tells an admin who has not entered the code about the code", () => {
    const admin = { ...project(ROLE.VIEWER), syncRole: { level: ROLE.VIEWER, source: "platform" } } as unknown as ProjectRecord
    const r = editorReadOnlyText(admin, resolveEditorCapabilities(admin), { archivedLaneLabel: null, username: "ana" }, t)
    expect(r.platformViewOnly).toBe(true)
    expect(r.text).toBe("You're viewing this project as a platform admin. Changes need the admin code.")
  })

  it("does not promise validation to a Reviewer the project's text rule shuts out", () => {
    const p = project(ROLE.REVIEWER, { validationRoleFloor: "project_lead" } as Partial<ProjectRecord>)
    expect(text(p)).toBe(translate(undefined, "editor.readOnly.reviewerNoTextValidation"))
  })

  it("keeps an archived lane's own sentence, admin or not", () => {
    const admin = { ...project(ROLE.VIEWER), syncRole: { level: ROLE.VIEWER, source: "platform" } } as unknown as ProjectRecord
    expect(text(admin, "French")).toBe(resolveEditorCapabilities(admin, { archivedLaneLabel: "French" }).readOnlyLabel)
  })
})
