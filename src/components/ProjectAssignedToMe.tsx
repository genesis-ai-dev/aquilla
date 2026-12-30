// ProjectAssignedToMe — per-project "Assigned to me" pickup panel (AQU-192).
//
// Shows the current user's open assignments within ONE project. On row click,
// jumps to the first cell matching the assignment's scopeLabel (using the same
// jumpToCell mechanism as DecayBreakdown / search results).
//
// Placement: one of the workspace left sidebar's nav buttons (styled like a
// SidebarProjectSection row); clicking it opens the list in a popover. It is a member-facing affordance (any role);
// project_lead+ can additionally assign work via AssignModal.

import { useEffect, useMemo, useState, useCallback } from "react"
import { ClipboardList } from "lucide-react"
import { AssignmentLaneBadge } from "@/components/AssignmentLaneBadge"
import { Badge } from "@/components/ui/badge"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { DateTooltip } from "@/components/ui/date-tooltip"
import { ProjectDeadlineStatuses } from "@/components/ProjectStatus"
import { ValidationBars } from "@/components/org/ValidationBars"
import { deadlineStatus } from "@/lib/frontier/portfolio-metrics"
import { assignmentDoneFraction, isValidationRow, validationHasAudio, validationLeftOverall } from "@/lib/assignments/validation-progress"
import { fmtDeadlineDate } from "@/lib/format-date"
import { getMyAssignments, type MyAssignment } from "@/lib/sync/assignments"
import { cn } from "@/lib/utils"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"
import { progressPercentOfFraction } from "@/lib/progress/progress-percent"
import { PROGRESS_BG } from "@/lib/progress/progress-palette"
import { errorText } from "@/lib/errors/user-error"

interface ProjectAssignedToMeProps {
  projectId: string
  jwt: string | null
  /**
   * Called when the user clicks a row — parent opens the assignment's file,
   * switches to its lane, and scrolls to its first cell (AQU-690). The whole
   * assignment is passed so the handler has the file + lane, not just the label.
   */
  onJumpToAssignment?: (assignment: MyAssignment) => void
  /** Refresh token — increment to force a re-fetch (e.g. after a new assignment lands). */
  refreshKey?: number
  /** Human label for the default ('') lane — the project's target language. */
  defaultLaneLabel?: string
}

export function ProjectAssignedToMe({
  projectId,
  jwt,
  onJumpToAssignment,
  refreshKey = 0,
  defaultLaneLabel = "",
}: ProjectAssignedToMeProps) {
  const t = useT()
  const format = useFormat()
  const [assignments, setAssignments] = useState<MyAssignment[]>([])
  /** When they were read: the clock the Overdue marks are measured against. */
  const [now, setNow] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!jwt) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void getMyAssignments(jwt, projectId)
      .then((data) => {
        if (cancelled) return
        setAssignments(data)
        setNow(Date.now())
      })
      .catch((e) => { if (!cancelled) setError(errorText(e)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [jwt, projectId, refreshKey])

  // Soonest due first, as on "Assigned to me"; undated work after it, in the
  // server's order.
  const rows = useMemo(
    () => [...assignments].sort((a, b) => {
      if (a.deadline === b.deadline) return 0
      if (!a.deadline) return 1
      if (!b.deadline) return -1
      return a.deadline < b.deadline ? -1 : 1
    }),
    [assignments],
  )

  const handleRowClick = useCallback(
    (a: MyAssignment) => {
      if (onJumpToAssignment) onJumpToAssignment(a)
      setOpen(false)
    },
    [onJumpToAssignment],
  )

  // Don't render if there are no assignments and we're not loading (clean state).
  if (!loading && !error && assignments.length === 0) return null

  // Wrapped in a div so Base UI's focus-guard <span>s stay out of the
  // sidebar section's flex list (see SidebarProjectSection).
  return (
    <div>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              className={cn(
                "flex h-7 w-full items-center gap-2 rounded-lg px-2 text-[13px] transition-colors",
                "hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:outline-none",
                open ? "bg-accent text-foreground" : "text-muted-foreground",
              )}
            >
              <ClipboardList className="h-3.5 w-3.5 shrink-0" />
              <span className="flex-1 truncate text-start">{t("workspace.assignedToMe.heading")}</span>
              {assignments.length > 0 && (
                <span className="rounded-md px-1.5 text-[10px] tabular-nums text-primary">
                  {assignments.length}
                </span>
              )}
            </button>
          }
        />
        <PopoverContent side="right" align="end" className="max-h-[60vh] w-72 gap-0 overflow-y-auto rounded-xl p-1">
          <div className="space-y-0.5">
          {loading ? (
            <div className="flex items-center px-2 py-1 text-muted-foreground">
              <Spinner className="size-3" />
            </div>
          ) : error ? (
            <p className="px-2 py-1 text-xs text-destructive">{error}</p>
          ) : (
            rows.map((a) => {
              const pct = progressPercentOfFraction(assignmentDoneFraction(a))
              // A validate assignment with recordings: text and recordings both.
              const both = isValidationRow(a) && validationHasAudio(a.validation) ? a.validation : null
              const left = both ? validationLeftOverall(both) : 0
              return (
                // AQU-2260 (Sam, Oct 29): the row says nothing on hover. The
                // assigner's note, which only the hover used to carry, is
                // printed in the row.
                <button
                  key={a.assignmentId}
                  type="button"
                  onClick={() => handleRowClick(a)}
                  className={cn(
                    "group w-full rounded px-2 py-1.5 text-start transition-colors hover:bg-muted/60",
                    !onJumpToAssignment && "cursor-default",
                  )}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="truncate text-xs font-medium leading-tight">{a.scopeLabel}</span>
                      <AssignmentLaneBadge
                        targetLang={a.targetLang}
                        defaultLaneLabel={defaultLaneLabel}
                        fallbackLabel={t("org.projectOverview.laneDefaultFallback")}
                        className="h-4 px-1 text-[9px] leading-none"
                      />
                      {/* AQU-1969: a validate assignment's done count is
                          this person's own approvals; say which kind it is. */}
                      {a.kind === "validate" && (
                        <Badge variant="outline" className="h-4 shrink-0 px-1 text-[9px] leading-none">
                          {t("org.validationProgress.kindChip")}
                        </Badge>
                      )}
                    </span>
                    <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{format.percent(pct / 100)}</span>
                  </div>
                  {/* Progress bar. AQU-1764: done cells are VALIDATED
                      cells — the shared palette's text-validated blue. */}
                  {both ? (
                    <ValidationBars validation={both} className="mt-1" />
                  ) : (
                    <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className={`h-full rounded-full transition-[width] ${PROGRESS_BG.textValidated}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                  <p className="mt-0.5 text-[10px] text-muted-foreground">
                    {!both
                      ? t("workspace.assignedToMe.cellsProgress", { done: a.cellsDone, total: a.cellsTotal })
                      : left > 0
                        ? t("org.validationProgress.left", { count: left })
                        : t("org.projectOverview.plan.nothingLeft")}
                    {a.deadline ? (
                      <>
                        {" · "}
                        <DateTooltip
                          value={a.deadline}
                          label={t("org.assignedToMe.dueColumnLabel")}
                          variant="deadline"
                        >
                          {t("org.orgHome.dueDate", { date: fmtDeadlineDate(a.deadline, undefined, format.locale) })}
                        </DateTooltip>
                      </>
                    ) : null}
                  </p>
                  <ProjectDeadlineStatuses
                    deadline={deadlineStatus({ deadlineAt: a.deadline }, now)}
                    className="mt-0.5 [&_span]:text-xs"
                    testId={`assigned-deadline-${a.assignmentId}`}
                  />
                  {a.note ? (
                    <p
                      className="mt-0.5 whitespace-pre-wrap break-words text-[10px] text-muted-foreground"
                      data-testid={`assigned-note-${a.assignmentId}`}
                    >
                      {a.note}
                    </p>
                  ) : null}
                </button>
              )
            })
          )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
