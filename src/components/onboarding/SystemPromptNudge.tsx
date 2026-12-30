import { useState } from "react"
import { Sparkles, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { projectTranslationInstructions } from "@/lib/instructions/project-instructions"
import type { ProjectRecord } from "@/lib/parsers/types"
import { SETTINGS_EDIT_ROLE_FLOOR } from "@/hooks/useProjectSettings"
import { useT } from "@/lib/i18n/I18nProvider"

interface SystemPromptNudgeProps {
  project: ProjectRecord
  onCustomize: () => void
}

const NUDGE_DELAY_MS = 24 * 60 * 60 * 1000

/**
 * Where a dismissal is kept: a key of its own, per project, on this device.
 * Never in a saved project record: the project on screen carries organization
 * defaults, and a saved copy of it reads as the project's own settings, which
 * `useProjectSettings` may then send to the server for everyone.
 */
const dismissedKey = (projectId: string) => `aquilla:instructions-nudge-dismissed:${projectId}`

function isDismissedOnThisDevice(projectId: string): boolean {
  try {
    return localStorage.getItem(dismissedKey(projectId)) !== null
  } catch {
    return false
  }
}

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
 * nags on this device. A `defaultPromptNudgeDismissedAt` on an older saved
 * record still counts.
 */
export function shouldShowSystemPromptNudge(project: ProjectRecord): boolean {
  if (project.defaultPromptNudgeDismissedAt || isDismissedOnThisDevice(project.id)) return false
  if ((project.syncRole?.level ?? 0) < SETTINGS_EDIT_ROLE_FLOOR) return false
  if (projectTranslationInstructions(project)) return false
  const created = Date.parse(project.createdAt)
  if (!Number.isFinite(created)) return false
  if (Date.now() - created < NUDGE_DELAY_MS) return false
  const hasContent = (project.files ?? []).some((f) => f.cellCount > 0)
  if (!hasContent) return false
  return true
}

export function SystemPromptNudge({ project, onCustomize }: SystemPromptNudgeProps) {
  const t = useT()
  // Holds for this visit even where the browser refuses to store it.
  const [dismissedId, setDismissedId] = useState<string | null>(null)
  if (dismissedId === project.id || !shouldShowSystemPromptNudge(project)) return null

  function dismiss() {
    try {
      localStorage.setItem(dismissedKey(project.id), new Date().toISOString())
    } catch {
      // Storage blocked or full: it comes back on the next visit.
    }
    setDismissedId(project.id)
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
          dismiss()
          onCustomize()
        }}
      >
        {t("common.customize")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={dismiss}
        aria-label={t("common.dismiss")}
        className="text-muted-foreground"
      >
        <X />
      </Button>
    </div>
  )
}
