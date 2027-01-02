import { GitBranch, MoreVertical, PauseCircle, Trash2, Undo2 } from "lucide-react"
import { isHiddenTimelineFile, type ProjectRecord } from "@/lib/parsers/types"
import { Badge } from "@/components/ui/badge"
import { Spinner } from "@/components/ui/spinner"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { NoteOnClick } from "@/components/ui/info-note"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { MembershipAvatars } from "./MembershipAvatars"
import { HealthRing } from "./HealthRing"
import { useProjectMembers } from "@/hooks/useProjectMembers"
import { useProjectHealth } from "@/hooks/useProjectHealth"
import { firstPositionLaneId, laneTagForId, type LaneChoiceRow } from "@/lib/lanes/active-lane-choice"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { roleName } from "@/lib/frontier/roles"
import { RoleLabel } from "@/components/RoleLabel"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { DateTooltip } from "@/components/ui/date-tooltip"

/**
 * Has this project ever lived server-side? Two signals:
 *   - syncRole was cached after a /sync-token round-trip (proof of access)
 *   - origin.kind === "git" (cloned from a remote, server-side by default)
 *
 * When neither holds, the project exists only in IndexedDB and any call
 * to /api/v2/projects/:id/members will return 404/403 — noisy console
 * errors with no value. Skip the fetch for those.
 */
/**
 * The lane the editor opens, as the health rollup names it.
 * No target lanes: leave the choice to the server. A tagless opening lane
 * cannot be named on this wire, so that choice is left to the server too.
 * `""` is a real legacy tag and is sent.
 */
function openingHealthLane(lanes: ProjectRecord["lanes"]): string | undefined {
  const targets: LaneChoiceRow[] = (lanes ?? [])
    .filter((lane) => lane.role === "target")
    .map((lane) => ({
      id: lane.id,
      legacyTag: lane.legacyTag,
      position: lane.position,
      archivedAt: lane.archivedAt,
    }))
  if (targets.length === 0) return undefined
  const opening = targets.find((lane) => lane.id === firstPositionLaneId(targets))
  if (!opening || opening.legacyTag == null) return undefined
  return laneTagForId(opening.id, targets)
}

function hasServerSideExistence(project: ProjectRecord): boolean {
  if (project.syncRole) return true
  if (project.origin?.kind === "git") return true
  return false
}

interface ProjectCardProps {
  project: ProjectRecord
  onClick: () => void
  /** Opening this project's workspace is in flight (AQU-737). Shows a spinner
   * overlay and blocks re-activation until the workspace route takes over, so
   * the clicked card can't be fired again during the lazy-chunk / cloud-download
   * window. */
  pending?: boolean
  /** Show the overflow menu with "Move to Trash". Hidden when the user
   * doesn't own the project. */
  canTrash?: boolean
  onTrash?: () => void
  /** Render a trashed-state card instead of the normal one. The click handler
   * is swapped for a Restore button. */
  variant?: "active" | "trashed"
  onRestore?: () => void
  /** Show the Mark Inactive / Reactivate action in the overflow menu.
   * Only shown to callers with project_lead+ role. */
  canToggleLifecycle?: boolean
  onToggleLifecycle?: () => void
}

export function ProjectCard({
  project,
  onClick,
  pending = false,
  canTrash,
  onTrash,
  variant = "active",
  onRestore,
  canToggleLifecycle,
  onToggleLifecycle,
}: ProjectCardProps) {
  const { t } = useI18n()
  const isGit = project.origin?.kind === "git"
  const isTrashed = variant === "trashed"
  // isActive absent or true → active; explicit false → inactive (frozen)
  const isInactive = project.isActive === false
  // Skip the fetch entirely for trashed cards (irrelevant) and for local-only
  // projects that have never been server-side (would 403/404 every time).
  const fetchKey = !isTrashed && hasServerSideExistence(project) ? project.id : null
  const { members } = useProjectMembers(fetchKey)
  const { projectHealth } = useProjectHealth(
    fetchKey,
    openingHealthLane(project.lanes),
    project.decaySettings,
  )
  const { session } = useFrontierSession()

  // First member with role >= MAINTAINER level is the canonical maintainer for
  // empty-state copy. We sort descending so OWNER (highest) sorts first; the
  // top entry is the best person to name. Returns null while still fetching.
  const maintainerLabel = (() => {
    if (members.length === 0) return null
    const sorted = [...members].sort((a, b) => b.role.level - a.role.level)
    const top = sorted[0]
    if (!top) return null
    return top.username
  })()

  // Derive my role on this project. Prefer the live members fetch (freshest),
  // fall back to the syncRole cache (still useful when offline). Local-only
  // projects with no server-side existence get no badge — ownership is
  // implicit and showing a label adds nothing.
  const myMember = session?.username
    ? members.find((m) => m.username === session.username)
    : undefined
  const myRoleLabel: string | null =
    myMember?.role.name ??
    (project.syncRole ? roleName(project.syncRole.level) : null)

  // AQU-646 stage 2: audio-cue siblings are hidden cue data for one timeline
  // row, not documents — counting them here would tell the user this project
  // holds a file they will not find anywhere once they open it.
  const fileCount = project.files.filter((f) => !isHiddenTimelineFile(f)).length

  // While a card's workspace is opening it must not fire again — the click is
  // swallowed and a spinner overlay shows the wait (AQU-737).
  const clickable = !isTrashed && !pending
  return (
    <Card
      className={`relative ${isTrashed ? "opacity-70" : pending ? "" : "hover:bg-muted/50"} ${isInactive && !isTrashed ? "opacity-60" : ""} transition-colors`}
      onClick={clickable ? onClick : undefined}
      aria-busy={pending || undefined}
      data-testid={isInactive && !isTrashed ? "inactive-project-card" : undefined}
    >
      {pending && (
        <div
          className="absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] bg-background/60"
          data-testid="project-card-opening"
        >
          <Spinner className="size-5 text-muted-foreground" />
        </div>
      )}
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between gap-2">
          {/* min-w-0 lets the title shrink below its content width inside the
              flex row (flex items default to min-width:auto, which is what let
              a long unbroken name overflow); break-words forces breaks inside
              an otherwise unbreakable token so the full name wraps onto
              multiple lines and stays inside the card (AQU-332). */}
          <CardTitle className="text-lg min-w-0 break-words">{project.name}</CardTitle>
          {/* shrink-0 keeps the badge cluster at its natural size so the
              wrapping title yields space to it rather than pushing it out. */}
          <div className="flex items-center gap-1.5 shrink-0">
            {!isTrashed && projectHealth !== null && (
              <HealthRing
                health={projectHealth}
                size={22}
                strokeWidth={2.5}
                className="shrink-0"
                style={{ color: "var(--muted-foreground)" }}
              >
                <span
                  className="text-[6px] font-bold leading-none"
                  style={{ color: projectHealth <= 33 ? "#ef4444" : projectHealth <= 66 ? "#f59e0b" : "#22c55e" }}
                >
                  {projectHealth}
                </span>
              </HealthRing>
            )}
            {/* AQU-2260 (Sam, Oct 29): these explain themselves on click, not
                hover, and the click stays on the badge: the card itself opens
                the project. */}
            {!isTrashed && isInactive && (
              <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
                <NoteOnClick note={t("workspace.projectCard.inactiveTooltip")}>
                  <Badge variant="secondary" data-testid="inactive-badge">
                    <PauseCircle data-icon="inline-start" />
                    {t("org.projectOverview.inactiveBadge")}
                  </Badge>
                </NoteOnClick>
              </span>
            )}
            {!isTrashed && myRoleLabel && (
              <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
                <NoteOnClick note={t("workspace.projectCard.yourRoleTooltip")}>
                  <RoleLabel name={myRoleLabel} />
                </NoteOnClick>
              </span>
            )}
            {isGit && (
              <Badge variant="secondary">
                <GitBranch data-icon="inline-start" />
                {/* i18n-exempt: "git" here is the tool/technology name, not a translatable word */}
                git
              </Badge>
            )}
            {!isTrashed && (canTrash || canToggleLifecycle) && (
              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      aria-label={t("org.orgProjectsDataTable.actionsColumnSrOnly")}
                      onClick={(e) => e.stopPropagation()}
                    />
                  }
                >
                  <MoreVertical className="h-4 w-4" />
                </PopoverTrigger>
                <PopoverContent
                  className="w-48 p-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  {canToggleLifecycle && onToggleLifecycle && (
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted"
                      onClick={(e) => {
                        e.stopPropagation()
                        onToggleLifecycle()
                      }}
                      data-testid="toggle-lifecycle-button"
                    >
                      <PauseCircle className="h-4 w-4" />
                      {isInactive ? t("org.projectOverview.markAsActive") : t("org.projectOverview.markAsInactive")}
                    </button>
                  )}
                  {canTrash && onTrash && (
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-sm text-destructive hover:bg-destructive/10"
                      onClick={(e) => {
                        e.stopPropagation()
                        onTrash()
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                      {t("workspace.projectCard.moveToTrash")}
                    </button>
                  )}
                </PopoverContent>
              </Popover>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {project.sourceLanguage || project.targetLanguage ? (
          <p className="text-sm text-muted-foreground">
            <bdi>{project.sourceLanguage || "?"}</bdi> <span className="inline-block rtl:-scale-x-100">→</span>{" "}
            <bdi>{project.targetLanguage || "?"}</bdi>
          </p>
        ) : hasServerSideExistence(project) ? (
          <p className="text-sm text-muted-foreground italic">
            {maintainerLabel
              ? t("workspace.projectCard.awaitingSetupBy", { maintainer: maintainerLabel })
              : t("workspace.projectCard.awaitingSetup")}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground italic">
            {t("workspace.projectCard.languagesNotSet")}
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          {t("search.expanded.fileCount", { count: fileCount })}
        </p>
        {!isTrashed && members.length > 0 && (
          <div className="mt-2">
            <MembershipAvatars members={members} maxVisible={4} />
          </div>
        )}
        {isTrashed && (
          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {t("comments.file.deletedBadge")}
              {project.deletedBy ? t("workspace.projectCard.deletedBy", { name: project.deletedBy }) : ""}
              {project.deletedAt ? (
                <>
                  {" · "}
                  <DateTooltip
                    value={project.deletedAt}
                    label={t("org.archivedProjects.deletedColumnLabel")}
                  />
                </>
              ) : null}
            </span>
            {onRestore && (
              <Button size="sm" variant="outline" onClick={onRestore}>
                <Undo2 className="me-1 h-3.5 w-3.5" />
                {t("common.restore")}
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
