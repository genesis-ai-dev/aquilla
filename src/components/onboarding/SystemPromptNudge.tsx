import { Sparkles, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { projectTranslationInstructions } from "@/lib/instructions/project-instructions"
import type { ProjectRecord } from "@/lib/parsers/types"
import { patchProject, updateProject } from "@/lib/store/project-index"
import { SETTINGS_EDIT_ROLE_FLOOR } from "@/hooks/useProjectSettings"
import { useT } from "@/lib/i18n/I18nProvider"

interface SystemPromptNudgeProps {
  project: ProjectRecord
  onProjectUpdated: (p: ProjectRecord) => void
  onCustomize: () => void
}

const NUDGE_DELAY_MS = 24 * 60 * 60 * 1000

/**
 * Soft, one-time banner that appears in the editor when:
 *  - the project is older than ~24h
 *  - the project actually has content (any file with cells)
 *  - the project has no translation instructions (AQU-2342: the one text
 *    every AI draft reads, resolved — so a project whose old brief or custom
 *    prompt migrates into instructions is not nagged)
 *  - the user hasn't dismissed it before
 *  - the user may change the instructions (AQU-2675): the same project-settings
 *    floor Living Memory → Instructions edits behind, so nobody is asked to
 *    write something the app won't let them save
 *
 * The "eventually" nudge for founders who skipped writing AI instructions.
 * "Customize" (opens the setup checklist) OR clicking the X both stop future
 * nags via `defaultPromptNudgeDismissedAt`.
 */
export function shouldShowSystemPromptNudge(project: ProjectRecord): boolean {
  if (project.defaultPromptNudgeDismissedAt) return false
  if ((project.syncRole?.level ?? 0) < SETTINGS_EDIT_ROLE_FLOOR) return false
  if (projectTranslationInstructions(project)) return false
  const created = Date.parse(project.createdAt)
  if (!Number.isFinite(created)) return false
  if (Date.now() - created < NUDGE_DELAY_MS) return false
  const hasContent = (project.files ?? []).some((f) => f.cellCount > 0)
  if (!hasContent) return false
  return true
}

export function SystemPromptNudge({ project, onProjectUpdated, onCustomize }: SystemPromptNudgeProps) {
  const t = useT()
  if (!shouldShowSystemPromptNudge(project)) return null

  async function dismiss() {
    const defaultPromptNudgeDismissedAt = new Date().toISOString()
    let updated = await patchProject(project.id, (p) => ({ ...p, defaultPromptNudgeDismissedAt }))
    if (!updated) {
      // A project opened from the server usually has no copy in this browser
      // yet; start one, or the dismissal is lost.
      updated = { ...project, defaultPromptNudgeDismissedAt }
      await updateProject(updated)
    }
    onProjectUpdated(updated)
  }

  return (
    <div className="flex items-center gap-3 border-b bg-primary/5 px-4 py-2 text-xs">
      <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
      <p className="flex-1 text-foreground/80">
        {t("onboarding.systemPromptNudge.message")}{" "}
        <span className="text-muted-foreground">
          {t("onboarding.systemPromptNudge.detail")}
        </span>
      </p>
      <Button
        variant="default"
        onClick={() => {
          // Customizing fires the same dismiss path so we don't re-nag if the
          // user later clears the instructions.
          void dismiss()
          onCustomize()
        }}
      >
        {t("common.customize")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={() => void dismiss()}
        aria-label={t("common.dismiss")}
        className="text-muted-foreground"
      >
        <X />
      </Button>
    </div>
  )
}
