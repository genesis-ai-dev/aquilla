import { useAccountAnalytics } from "@/hooks/useAccountAnalytics"
import { useEffect, useRef, useState } from "react"
import { Check } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { SettingsGroup } from "@/components/ui/page"
import { SETUP_CHECKLIST_COMPLETED } from "@/lib/event-names"
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet"
import type { ChecklistState } from "@/hooks/useSetupChecklist"
import type { ProjectRecord } from "@/lib/parsers/types"
import { ROLE } from "@/lib/frontier/roles"
import { ChecklistItem } from "./checklist/ChecklistItem"
import { ImportFilesStep } from "./checklist/ImportFilesStep"
import { AiInstructionsStep } from "./checklist/AiInstructionsStep"
import { InviteStep } from "./checklist/InviteStep"
import { LinkStep } from "./checklist/LinkStep"
import { AiModelsStep } from "./checklist/AiModelsStep"
import { RoleGatedStep } from "./checklist/RoleGatedStep"
import { useT } from "@/lib/i18n/I18nProvider"
import { projectMemoryPath } from "@/lib/navigation/org-paths"

interface SetupChecklistDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  project: ProjectRecord
  /**
   * AQU-334: caller's resolved project role, fresh from this load's
   * `useProject` resolve (`roleLevel`, NOT `project.syncRole?.level`).
   * `project.syncRole` is an intentionally stale-tolerant cache (see its doc
   * comment) stamped by unrelated /sync-token round-trips elsewhere in the
   * workspace — using it here let a real contributor's checklist render with
   * `roleLevel == null` (fail-open) whenever that cache hadn't been stamped
   * yet for this session, showing every step as editable regardless of role.
   * null here means the project genuinely hasn't resolved a server role
   * (unsynced/local-only project) — every step stays editable (see
   * RoleGatedStep doc comment).
   */
  roleLevel: number | null
  state: ChecklistState
  onProjectUpdated: (p: ProjectRecord) => void
  onSharesChanged: () => void
  /** Persist dismissal and close the drawer. Surfaced as "All set" when 100%. */
  onDismiss: () => void
  /** Opens the project's import dialog (owned by the parent). Required to
   *  power the "Import files" first step. */
  onOpenImport?: () => void
  /** Hides the drawer (without dismissing setup) and navigates to `path`.
   *  Powers the instructions step and the optional quality / terminology
   *  link steps. */
  onNavigate?: (path: string) => void
}

export function SetupChecklistDrawer({
  open,
  onOpenChange,
  project,
  roleLevel,
  state,
  onProjectUpdated,
  onSharesChanged,
  onDismiss,
  onOpenImport,
  onNavigate,
}: SetupChecklistDrawerProps) {
  const analytics = useAccountAnalytics()
  const t = useT()
  const [inviteDialogOpen, setInviteDialogOpen] = useState(false)
  const allDone = state.completedCount === state.totalCount && state.totalCount > 0
  const progress = state.totalCount === 0 ? 0 : (state.completedCount / state.totalCount) * 100
  const progressLabel = t("onboarding.checklist.drawer.progress", {
    completed: state.completedCount,
    total: state.totalCount,
  })

  // Activation milestone: fire once when the checklist first reaches 100%.
  // Consent-gated at the posthog module level.
  const completionFired = useRef(false)
  useEffect(() => {
    if (allDone && !completionFired.current) {
      completionFired.current = true
      analytics.capture(SETUP_CHECKLIST_COMPLETED, { project_id: project.id })
    }
  }, [allDone, project.id, analytics])

  return (
    <Sheet open={open} onOpenChange={onOpenChange} disablePointerDismissal={inviteDialogOpen}>
      <SheetContent
        side="end"
        className="gap-0 data-[side=left]:w-full data-[side=left]:sm:max-w-md data-[side=right]:w-full data-[side=right]:sm:max-w-md"
      >
        <SheetHeader className="border-b pe-12">
          <SheetTitle>{t("onboarding.checklist.drawer.title")}</SheetTitle>
          <SheetDescription>
            {t("onboarding.checklist.drawer.description")}
          </SheetDescription>
          <div className="mt-3 flex flex-col gap-1.5">
            <p className="text-xs text-muted-foreground tabular-nums">{progressLabel}</p>
            <Progress value={progress} aria-label={progressLabel} />
          </div>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
          <SettingsGroup>
            <ChecklistItem
              title={t("onboarding.checklist.importFiles.title")}
              description={t("onboarding.checklist.importFiles.stepDescription")}
              complete={state.importFiles}
            >
              {/* AQU-481: step 1 opens the same source-import dialog as the
                  header button, so it carries the same PROJECT_LEAD floor
                  (`file.create`). A viewer sees the step read-only with the
                  role tooltip instead of a button that opens a type picker the
                  server refuses. */}
              <RoleGatedStep
                roleLevel={roleLevel}
                requiredRole={ROLE.PROJECT_LEAD}
                actionLabel={t("onboarding.checklist.importFiles.title")}
              >
                <ImportFilesStep
                  project={project}
                  onOpenImport={() => {
                    // AQU-693: launching the import dialog from step 1 must NOT
                    // count as a dismissal. Calling onOpenChange(false) here routed
                    // through the workspace's close handler, which persists the
                    // `setupChecklistDismissed` flag — silently ending the whole
                    // setup flow the moment the user used step 1 as intended. The
                    // parent (ProjectWorkspace) now owns hiding the drawer while the
                    // import dialog is on top and reopening it afterwards, without
                    // ever recording a dismissal.
                    onOpenImport?.()
                  }}
                />
              </RoleGatedStep>
            </ChecklistItem>

            <ChecklistItem
              title={t("onboarding.checklist.aiInstructions.title")}
              description={t("onboarding.checklist.aiInstructions.stepDescription")}
              complete={state.aiInstructions}
            >
              <RoleGatedStep
                roleLevel={roleLevel}
                requiredRole={ROLE.MAINTAINER}
                actionLabel={t("onboarding.checklist.aiInstructions.actionLabel")}
              >
                <AiInstructionsStep
                  project={project}
                  onOpen={
                    onNavigate
                      ? () => onNavigate(projectMemoryPath(project.id, "instructions"))
                      : undefined
                  }
                />
              </RoleGatedStep>
            </ChecklistItem>

            <ChecklistItem
              title={t("onboarding.checklist.invite.title")}
              description={t("onboarding.checklist.invite.stepDescription")}
              complete={state.collaborators}
            >
              <RoleGatedStep
                roleLevel={roleLevel}
                requiredRole={ROLE.PROJECT_LEAD}
                actionLabel={t("onboarding.checklist.invite.actionLabel")}
              >
              <InviteStep
                projectId={project.id}
                onSharesChanged={onSharesChanged}
                onDialogOpenChange={setInviteDialogOpen}
              />
              </RoleGatedStep>
            </ChecklistItem>

            <ChecklistItem
              title={t("onboarding.checklist.aiModels.title")}
              description={t("onboarding.checklist.aiModels.stepDescription")}
              complete={state.aiModels}
            >
              <RoleGatedStep
                roleLevel={roleLevel}
                requiredRole={ROLE.MAINTAINER}
                actionLabel={t("onboarding.checklist.aiModels.actionLabel")}
              >
                <AiModelsStep project={project} onUpdated={onProjectUpdated} />
              </RoleGatedStep>
            </ChecklistItem>

          </SettingsGroup>

          {/* Not tracked, so outside the count above and under a heading of
              their own: "2 of 4" stood over six steps, two of which could
              never be ticked. */}
          {onNavigate && (
            <SettingsGroup label={t("nav.report.optional")}>
              <LinkStep
                title={t("onboarding.checklist.standards.title")}
                description={t("onboarding.checklist.standards.description")}
                actionLabel={t("onboarding.checklist.standards.actionLabel")}
                onOpen={() => onNavigate(projectMemoryPath(project.id, "checks"))}
              />
              <LinkStep
                title={t("onboarding.checklist.glossary.title")}
                description={t("onboarding.checklist.glossary.description")}
                actionLabel={t("onboarding.checklist.glossary.actionLabel")}
                onOpen={() => onNavigate(`/project/${project.id}/terminology`)}
              />
            </SettingsGroup>
          )}
        </div>

        <SheetFooter className="border-t bg-muted/30">
          {allDone ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm font-medium text-green-600 dark:text-green-400">
                <Check className="size-3.5" aria-hidden />
                {t("onboarding.checklist.drawer.allSetTitle")}
              </div>
              <p className="text-xs text-muted-foreground">
                {t("onboarding.checklist.drawer.allSetDescription")}
              </p>
              <Button onClick={onDismiss} className="w-full">
                {t("onboarding.checklist.drawer.hideButton")}
              </Button>
            </div>
          ) : (
            <Button variant="ghost" size="sm" onClick={onDismiss} className="-ms-2 self-start">
              {t("onboarding.common.skipForNow")}
            </Button>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
