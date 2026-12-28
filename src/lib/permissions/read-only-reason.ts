/**
 * AQU-2675: why the target side is read-only, as one sentence, for every
 * place that says it: the editor's read-only banner, the rows' AI-draft
 * button, and the agent pane. The agent pane used to read the role label
 * alone, so it disagreed with the banner for an admin who had not entered the
 * code ("Viewing as viewer") and for a Reviewer whom the project's text rule
 * shuts out ("you can validate").
 *
 * `caps` is `resolveEditorCapabilities`' answer, with any caller-side gates
 * (languages still loading) already applied to `canEdit` and `canValidate`.
 */
import { ROLE } from "@/lib/frontier/roles"
import type { ProjectRecord } from "@/lib/parsers/types"
import { textValidationScope } from "@/lib/review/text-validation-policy"

export type ReadOnlyReasonT = (
  key: "editor.readOnly.platformView" | "editor.readOnly.reviewerNoTextValidation",
) => string

export function editorReadOnlyText(
  project: ProjectRecord,
  caps: { canEdit: boolean; canValidate: boolean; readOnlyLabel: string | null },
  opts: { archivedLaneLabel: string | null; username: string },
  t: ReadOnlyReasonT,
): { readOnlyLabel: string | null; platformViewOnly: boolean; text: string | null } {
  // AQU-1571: the reviewer banner promised "you can validate" even where the
  // project's minimum role or named-validator list shuts this reader out of
  // text validation, while every check below it said "unavailable" (walk
  // 10-02). The banner now asks the same rule the checks do.
  const readOnlyLabel =
    caps.readOnlyLabel && !caps.canEdit && caps.canValidate
    && !textValidationScope(project, { roleLevel: project.syncRole?.level ?? null, username: opts.username }).canValidate
      ? t("editor.readOnly.reviewerNoTextValidation")
      : caps.readOnlyLabel
  // AQU-2003: a platform admin who has not entered the step-up code opens a
  // foreign project at Viewer (the sync-token mint reopened reads only). Say
  // so, and offer the code prompt, instead of the generic viewer banner. An
  // archived lane keeps its own banner, and an elevated admin (level 700)
  // never lands here.
  const platformViewOnly =
    opts.archivedLaneLabel === null &&
    project.syncRole?.source === "platform" &&
    (project.syncRole.level ?? 0) < ROLE.CONTRIBUTOR
  return {
    readOnlyLabel,
    platformViewOnly,
    text: platformViewOnly ? t("editor.readOnly.platformView") : readOnlyLabel,
  }
}
