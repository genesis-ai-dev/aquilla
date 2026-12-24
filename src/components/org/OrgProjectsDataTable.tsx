import { useCallback, useMemo, useState, type ReactNode } from "react"
import {
  DEFAULT_PROJECT_SORT,
  readProjectSort,
  writeProjectSort,
  type ProjectSort,
} from "@/lib/org/project-list-sort"
import { useNavigate, useLocation } from "react-router-dom"
import { type ColumnDef } from "@tanstack/react-table"
import { Check, UserPlus, Users, CloudDownload, CloudOff, HardDriveDownload } from "lucide-react"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { useOfflineStore } from "@/context/OfflineStoreContext"
import { useActiveOrgOptional } from "@/context/OrgContext"
import {
  downloadProjectOffline,
  removeOfflineProject,
  getOfflineQueueDepth,
  useDownloadProgress,
  useOfflineProjectStatus,
} from "@/lib/offline/download"
import { toast } from "@/components/ui/toast"
import { Spinner } from "@/components/ui/spinner"
import {
  attentionRank,
  audioPct,
  audioDenominator,
  portfolioText,
  latestActivityAt,
  portfolioDeliversText,
  translatedPct,
  validatedPct,
  type PortfolioProject,
} from "@/lib/frontier/portfolio"
import { ROLE } from "@/lib/frontier/roles"
import { portfolioAttentionReasons } from "@/lib/project-status"
import { ProjectStatus, ProjectAttentionStatuses } from "@/components/ProjectStatus"
import {
  ADMIN_TABLE_CLASS,
  ADMIN_TABLE_PANEL_CLASS,
} from "@/components/admin/shared"
import { ProgressSplitBar } from "@/components/progress/ProgressSplitBar"
import { audioProgressSegments, textProgressSegments } from "@/lib/progress/progress-palette"
import { RoleLabel } from "@/components/RoleLabel"
import { DateTooltip } from "@/components/ui/date-tooltip"
import { DataTable, DataTableColumnHeader, DataTableRowActionsButton } from "@/components/ui/data-table"
import { missingLast, SORT_MISSING_LAST } from "@/components/ui/data-table-missing"
import { NoteOnClick } from "@/components/ui/info-note"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { LangQuestListMark } from "@/components/langquest/LangQuestListMark"
import { TableEmptyState } from "@/components/ui/page"
import { MenuGroup, MenuLabel, MenuItem, MenuSeparator } from "@/components/ui/menu-parts"
import { NAV_PAGE_ICONS } from "@/lib/navigation/page-icons"
import { OrgWithAvatar } from "@/components/OrgWithAvatar"
import { LaneChips } from "./LaneChips"
import { ProjectLaneSubRows } from "./ProjectLaneSubRows"
import { OrgLaneAssignModal } from "./OrgLaneAssignModal"
import { assignLaneOptionsForPortfolio, displayLanes, resolveDefaultLaneLabel } from "./project-lanes"
import { isManagedBy } from "./project-pm-filter"
import { UsernameWithAvatar } from "@/components/UsernameWithAvatar"
import { cn } from "@/lib/utils"
import { useMediaQuery } from "@/hooks/useIsLgUp"
import { useDockStrip } from "@/components/dock-strip-context"
import { useIsPhone } from "@/hooks/useIsPhone"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { useFormat, formatDate, formatRelativeUnit } from "@/lib/i18n/format"
import { canOpenAssignUi } from "@/lib/sync/role-policy"
import { progressPercent, progressPercentOfFraction } from "@/lib/progress/progress-percent"
import { errorText } from "@/lib/errors/user-error"

function ProjectProgress({ project, medium }: { project: PortfolioProject; medium: "text" | "audio" }) {
  const { t } = useI18n()
  const format = useFormat()
  const audio = medium === "audio"
  if (audio ? audioDenominator(project) <= 0 : !portfolioDeliversText(project)) {
    return <span className="text-muted-foreground">—</span>
  }
  const counts = audio
    ? { total: audioDenominator(project), filled: project.audioCells, validated: project.validatedAudioCells }
    : portfolioText(project)
  const started = progressPercent(counts.filled, counts.total)
  const validated = progressPercent(counts.validated, counts.total)
  const detail = audio
    ? t("nav.fileRow.audioProgressAriaLabel", { recorded: started, audioValidated: validated })
    : t("nav.fileRow.progressAriaLabel", { translated: started, validated })
  const segments = audio
    ? audioProgressSegments({ recorded: started, validated, total: 100 })
    : textProgressSegments({ translated: started, validated, total: 100 })
  return (
    <span className="block" onClick={(event) => event.stopPropagation()}>
      <NoteOnClick note={detail} label={detail} className="w-full gap-1.5 tabular-nums">
        <span>{format.percent(started / 100)}</span>
        <ProgressSplitBar segments={segments} height={6} className="min-w-5 flex-1" />
      </NoteOnClick>
    </span>
  )
}

function projectUpdateLabel(at: number, now: number, locale: string): string {
  // Compare local calendar days, including across daylight-saving changes.
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  const delta = (day(new Date(at)) - day(new Date(now))) / 86_400_000
  if (delta <= 0 && delta > -7) {
    return formatRelativeUnit(delta, "day", locale)
  }
  return formatDate(at, locale, {
    month: "short", day: "numeric",
    year: new Date(at).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
  })
}

export type OrgProjectRow = PortfolioProject & {
  orgId?: number
  orgName?: string | null
  origin?: "member" | "shared"
  isNew?: boolean
  /**
   * AQU-1070: set when the row is a soft-archived project shown inline by the
   * list's "Show archived" toggle. Absent/null for every live row, so the
   * default list is unchanged.
   */
  archivedAt?: string | null
}

/** AQU-2259: save the sort picked from a header (one column at a time). */
function rememberProjectSort(sorting: readonly { id: string; desc: boolean }[]): void {
  const [first] = sorting
  if (first) writeProjectSort({ column: first.id, desc: first.desc })
}

/**
 * Offline badge for the `name` column — Tauri desktop only, reusing the same
 * `offline_projects` state and i18n keys as ProjectOverview.tsx's header
 * badge (Phase 5). A standalone component (not inline in the `name` column's
 * `cell` closure) so its hooks attach to their own component instance
 * regardless of how react-table/`flexRender` invokes the outer cell function.
 */
function OfflineProjectBadge({ projectId }: { projectId: string }) {
  const { store } = useOfflineStore()
  const { t } = useI18n()
  const status = useOfflineProjectStatus(store, projectId)
  const progress = useDownloadProgress(projectId)

  if (!isTauriRuntime()) return null

  if (status?.status === "ready") {
    return (
      <Badge variant="secondary" className="shrink-0" data-testid="offline-ready-badge">
        <HardDriveDownload className="size-3" aria-hidden />
        {t("org.projectOverview.offlineReadyBadge")}
      </Badge>
    )
  }
  // Without progress, a `downloading` row is one an earlier session left
  // half-done — nothing is downloading, and the row menu offers a retry.
  if (status?.status === "downloading" && progress) {
    return (
      <Badge variant="outline" className="shrink-0" data-testid="offline-downloading-badge">
        <Spinner className="size-3" />
        {t("org.projectOverview.offlineDownloadingProgress", {
          done: progress.filesDone,
          total: progress.filesTotal,
        })}
      </Badge>
    )
  }
  return null
}

/**
 * "Make available offline" / "Remove offline copy" row-menu items — Tauri
 * desktop only, same handlers/error messages as ProjectOverview.tsx's
 * overflow menu (Phase 5), just surfaced per-row here instead of on the
 * single-project page. Errors go to a toast rather than inline text since a
 * table row has no room for a persistent error message.
 */
function OfflineRowMenuItems({ projectId, jwt }: { projectId: string; jwt: string | null }) {
  const { store } = useOfflineStore()
  const { t } = useI18n()
  const status = useOfflineProjectStatus(store, projectId)
  const progress = useDownloadProgress(projectId)
  const downloading = status?.status === "downloading" && progress !== null

  if (!isTauriRuntime()) return null

  async function handleMakeAvailableOffline() {
    if (!store || !jwt) return
    try {
      await downloadProjectOffline(store, projectId, jwt)
    } catch (e) {
      toast.add({ type: "error", title: errorText(e) })
    }
  }

  function handleRemoveOfflineCopy() {
    if (!store) return
    const queueDepth = getOfflineQueueDepth(store, projectId)
    if (queueDepth > 0) {
      toast.add({ type: "error", title: t("org.projectOverview.offlineRemoveBlocked", { count: queueDepth }) })
      return
    }
    const result = removeOfflineProject(store, projectId)
    if (!result.ok && result.reason === "queue-not-empty") {
      // Lost a race with a write that queued between the check above and the
      // removal itself — same message, fresh count.
      toast.add({ type: "error", title: t("org.projectOverview.offlineRemoveBlocked", { count: result.queueDepth }) })
    }
  }

  return (
    <>
      <MenuSeparator />
      {status?.status === "ready" ? (
        <MenuItem onClick={handleRemoveOfflineCopy}>
          <CloudOff className="size-4" />
          {t("org.projectOverview.removeOfflineCopy")}
        </MenuItem>
      ) : (
        <MenuItem
          onClick={() => {
            void handleMakeAvailableOffline()
          }}
          disabled={!jwt || downloading}
        >
          <CloudDownload className="size-4" />
          {downloading
            ? t("org.projectOverview.offlineDownloading")
            : t("org.projectOverview.makeAvailableOffline")}
        </MenuItem>
      )}
    </>
  )
}

/**
 * Portfolio projects DataTable — same chrome as the admin console.
 *
 * - `page`: standalone card shell (org Projects list).
 * - `embedded`: in-card borderless table for Section panels (all-orgs overview).
 */
/** q328: a touch screen under 900px wide (phones are excluded by useIsPhone). */
const NARROW_TABLE_QUERY = "(max-width: 899.98px) and (pointer: coarse)"
/** The same, with the 224px sidebar open beside the page. */
const NARROW_TABLE_BESIDE_SIDEBAR_QUERY = "(max-width: 1123.98px) and (pointer: coarse)"
const NARROW_HIDDEN = new Set(["pm", "units"])
const NARROW_HIDDEN_EMBEDDED = new Set(["org", "units"])
/** Narrow tablets: Updated and the row ⋯ pinned together at the end (the md+ pair, from any width). */
const NARROW_UPDATED_CLASS = "sticky end-10 z-[1] w-[6.75rem] whitespace-nowrap bg-card group-has-aria-expanded/row:bg-transparent"
/** On an organization's Projects only the ⋯ is pinned: beside the open sidebar the table swipes, and a pinned Updated would cover Status. */
const NARROW_UPDATED_UNPINNED_CLASS = "w-[6.75rem] whitespace-nowrap"
const NARROW_ACTIONS_CLASS = "w-10 sticky end-0 z-[1] bg-card group-has-aria-expanded/row:bg-transparent"

export function OrgProjectsDataTable({
  projects,
  now,
  showOrg = false,
  roleByProjectId,
  initialSort,
  rememberSort = false,
  emptyTitle = "No projects yet.",
  emptyDescription,
  emptyAction,
  testId = "org-projects-table",
  layout = "page",
  filesByProjectId,
  orgId = null,
  jwt,
  author,
  viewerUsername = null,
  allowSelfAssignment = false,
  assignmentMinRole = ROLE.PROJECT_LEAD,
  callerUserId = null,
  onLanesChanged,
  toolbarLeading,
  toolbarTrailing,
  loading = false,
  loadingLabel,
  searchValue,
  onSearchChange,
  searching = false,
  hasMore = false,
  onLoadMore,
  loadingMore = false,
}: {
  projects: OrgProjectRow[]
  now: number
  showOrg?: boolean
  roleByProjectId?: Map<string, CloudProjectSummary["role"]>
  /**
   * The sort to open on. Omitted: the one saved on this device when
   * `rememberSort` is on (src/lib/org/project-list-sort.ts), else "Recently
   * updated". The "Needs attention" filter passes its own.
   */
  initialSort?: ProjectSort
  /** AQU-2259: remember the sort someone picks from a header, on this device. */
  rememberSort?: boolean
  emptyTitle?: string
  emptyDescription?: string
  emptyAction?: ReactNode
  testId?: string
  /** `page` = panel shell; `embedded` = in-Section admin table chrome. */
  layout?: "page" | "embedded"
  /** AQU-538 §3.2: project → its files, for the lane sub-row "Assign…" action. */
  filesByProjectId?: Map<string, { id: string; name: string }[]>
  /** The active org id — threaded to StaffLanePopover / AssignModal. */
  orgId?: number | null
  /** JWT — required to enable assign/staff lane actions. */
  jwt?: string | null
  /** Current username — stamped as the assignment event author. */
  author?: string
  /**
   * AQU-1027: signed-in username, used only to mark the PM column's own row
   * "(you)". Deliberately separate from `author`, which happens to hold the
   * same value but means "who to credit for an assignment event".
   */
  viewerUsername?: string | null
  allowSelfAssignment?: boolean
  assignmentMinRole?: number
  callerUserId?: number | null
  /** Called after an assign/staff lane action, so the parent can refetch the
   * portfolio (per-lane rollups changed). */
  onLanesChanged?: () => void
  /** Extra controls rendered immediately after the search input (e.g. status filter). */
  toolbarLeading?: ReactNode
  /** Extra controls at the end of the toolbar row (e.g. New Project). */
  toolbarTrailing?: ReactNode
  loading?: boolean
  loadingLabel?: string
  searchValue?: string
  onSearchChange?: (value: string) => void
  searching?: boolean
  hasMore?: boolean
  onLoadMore?: () => void
  loadingMore?: boolean
}) {
  const { t, locale } = useI18n()
  const format = useFormat()
  const navigate = useNavigate()
  const location = useLocation()
  const [tableNow] = useState(() => now)
  // AQU-538 §3.2: which project rows are expanded into their per-lane detail.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  // The lane "Assign…" currently open (project + lane), or null.
  const [assignTarget, setAssignTarget] = useState<{ projectId: string; lane: string } | null>(null)
  const embedded = layout === "embedded"

  const toggleExpand = useCallback((projectId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(projectId)) next.delete(projectId)
      else next.add(projectId)
      return next
    })
  }, [])

  const tableData = useMemo(() => projects, [projects])

  const archivedProjectIds = useMemo(
    () => new Set(projects.filter((p) => p.archivedAt).map((p) => p.id)),
    [projects],
  )

  const canAssignProject = useCallback(
    (projectId: string) =>
      Boolean(jwt && author != null) &&
      !embedded &&
      // AQU-1070: nothing about an archive should invite new work into it.
      !archivedProjectIds.has(projectId) &&
      canOpenAssignUi(
        roleByProjectId?.get(projectId)?.level ?? null,
        allowSelfAssignment,
        assignmentMinRole,
      ),
    [jwt, author, embedded, archivedProjectIds, roleByProjectId, allowSelfAssignment, assignmentMinRole],
  )

  // q307: each org's own image beside its name, from the orgs already loaded
  // (memberships). A project shared from a guest org, or one seen through the
  // operator catalog, keeps its initials.
  const memberOrgs = useActiveOrgOptional()?.orgs
  const orgImageById = useMemo(
    () => new Map((memberOrgs ?? []).map((o) => [o.id, o.imageUrl ?? null] as const)),
    [memberOrgs],
  )

  // q328 (Sam, Dec 20): a tablet narrower than about 900px (an iPad upright,
  // an iPad mini) hides the least-needed columns so the rest fit uncut and a
  // row's ⋯ stays on screen: Org and Done on All organizations, PM and Done on
  // an organization's Projects. A touch screen only: a narrow desktop window
  // keeps every column, and so do phones (their table swipes sideways). The
  // column the table is sorted by is never hidden, so the sort stays visible.
  const narrowWindow = useMediaQuery(NARROW_TABLE_QUERY, false)
  const narrowBesideSidebar = useMediaQuery(NARROW_TABLE_BESIDE_SIDEBAR_QUERY, false)
  const sidebar = useDockStrip()
  const coarseNarrow = narrowWindow || (narrowBesideSidebar && sidebar !== null && !sidebar.strip)
  const phone = useIsPhone()
  const narrowTable = coarseNarrow && !phone
  // The column sorted by now: a header click, else the starting sort.
  const [sortedBy, setSortedBy] = useState<{ for: unknown; id: string | null }>({ for: initialSort, id: null })
  const startSortEarly = initialSort ?? (rememberSort ? readProjectSort() : DEFAULT_PROJECT_SORT)
  const startColumn = !embedded && startSortEarly.column === "validated" ? "translated" : startSortEarly.column
  // A new starting sort (the Sort by menu) replaces any header click.
  const sortedColumn = (sortedBy.for === initialSort ? sortedBy.id : null) ?? startColumn

  const columns = useMemo<ColumnDef<OrgProjectRow>[]>(
    () => {
      const cols: ColumnDef<OrgProjectRow>[] = [
        {
          id: "name",
          accessorFn: (p) => p.name.toLowerCase(),
          header: ({ column }) => <DataTableColumnHeader column={column} title={t("common.project")} />,
          // Phones: the name keeps 16rem and the table scrolls sideways in
          // its card; left to take what the fixed columns leave of the 48rem
          // table, it was cut to ~10 letters. Tablets and desktop unchanged.
          meta: { className: embedded ? "min-w-[12rem]" : "min-w-0 phone:w-[16rem]" },
          cell: ({ row }) => {
            const p = row.original
            return (
              <span className="flex min-w-0 items-center gap-2">
                <span
                  data-testid="project-table-name"
                  title={p.name}
                  dir="auto"
                  className="min-w-0 truncate font-medium text-foreground"
                >
                  {p.name}
                </span>
                {p.origin === "shared" && (
                  <Badge variant="soft" className="shrink-0" data-testid="project-shared-badge">
                    {t("org.orgHome.statusFilter.shared")}
                  </Badge>
                )}
                {p.isNew && (
                  <Badge className="shrink-0" data-testid="new-shared-badge">
                    {t("org.guestOrgHome.newBadge")}
                  </Badge>
                )}
                {p.langquest && <LangQuestListMark state={p.langquest} />}
                {!embedded && <OfflineProjectBadge projectId={p.id} />}
              </span>
            )
          },
        },
      ]

      if (showOrg) {
        cols.push({
          id: "org",
          accessorFn: (p) => missingLast((p.orgName ?? "").toLowerCase()),
          sortUndefined: SORT_MISSING_LAST,
          header: ({ column }) => <DataTableColumnHeader column={column} title={t("common.org")} />,
          meta: { className: embedded ? "min-w-[7.5rem] whitespace-nowrap" : "min-w-0 w-[9rem]" },
          cell: ({ row }) =>
            row.original.orgName ? (
              <span
                data-testid="project-table-organization"
                data-org-name={row.original.orgName}
                className="block min-w-0 max-w-full"
              >
                <OrgWithAvatar
                  name={row.original.orgName}
                  imageUrl={row.original.orgId != null ? orgImageById.get(row.original.orgId) : null}
                  size="xs"
                  className="w-full max-w-full"
                  nameClassName="font-normal"
                />
              </span>
            ) : (
              <span className="text-muted-foreground">—</span>
            ),
        })
      }

      if (embedded) cols.push(
        {
          id: "languages",
          enableSorting: false,
          header: ({ column }) => <DataTableColumnHeader column={column} title={t("org.orgHome.table.languageHeader")} />,
          meta: { className: "min-w-[9rem] whitespace-nowrap" },
          cell: ({ row }) => {
            const p = row.original
            return (
              <div data-testid="project-table-languages" className="min-w-0 overflow-hidden">
                <LaneChips
                  projectId={p.id}
                  lanes={displayLanes(p)}
                  defaultLaneLabel={resolveDefaultLaneLabel(p)}
                  // q328: a narrow tablet shows the first language and "+N",
                  // without the chip's bar so the name has room.
                  maxVisible={narrowTable ? 1 : 2}
                  compact={narrowTable && displayLanes(p).length > 1}
                  className="w-full flex-nowrap"
                />
              </div>
            )
          },
        },
      )
      cols.push(
        {
          id: "translated",
          // Media redesign slice 1: a project with no text to translate sorts
          // last and shows a dash, not a 0% that reads like a stalled project.
          accessorFn: (p) => missingLast(portfolioDeliversText(p) ? translatedPct(p) : undefined),
          sortUndefined: SORT_MISSING_LAST,
          header: ({ column }) => (
            <DataTableColumnHeader
              column={column}
              wrap={!embedded}
              title={embedded ? t("org.orgHome.table.translatedHeaderLabel") : t("editor.lens.text")}
              className={embedded ? "justify-end" : undefined}
              data-testid="project-table-translated-header"
            />
          ),
          meta: { align: embedded ? "right" : undefined, className: embedded ? "w-[6rem] whitespace-nowrap" : "w-[6.5rem]" },
          cell: ({ row }) => {
            if (!embedded) return <ProjectProgress project={row.original} medium="text" />
            if (!portfolioDeliversText(row.original)) {
              return (
                <div
                  data-testid="project-table-translated-value"
                  className="text-end text-muted-foreground"
                  aria-label={t("org.orgHome.table.noTextToTranslateAria")}
                >
                  —
                </div>
              )
            }
            const pct = progressPercentOfFraction(translatedPct(row.original))
            return (
              <div
                data-testid="project-table-translated-value"
                className="text-end tabular-nums text-muted-foreground"
                aria-label={t("org.orgHome.pctTranslated", { pct })}
              >
                {format.percent(pct / 100)}
              </div>
            )
          },
        },
        {
          id: "validated",
          accessorFn: (p) => validatedPct(p),
          header: ({ column }) => (
            <DataTableColumnHeader
              column={column}
              title={t("org.orgHome.table.validatedHeaderLabel")}
              className="justify-end"
              data-testid="project-table-validated-header"
            />
          ),
          meta: { hidden: !embedded, align: "right", className: embedded ? "w-[6rem] whitespace-nowrap" : "w-[6.5rem]" },
          cell: ({ row }) => {
            const pct = progressPercentOfFraction(validatedPct(row.original))
            return (
              <div
                data-testid="project-table-validated-value"
                className="text-end tabular-nums text-muted-foreground"
                aria-label={t("org.orgHome.pctValidated", { pct })}
              >
                {format.percent(pct / 100)}
              </div>
            )
          },
        },
        {
          id: "audio",
          accessorFn: (p) => audioPct(p),
          header: ({ column }) => (
            <DataTableColumnHeader
              column={column}
              wrap={!embedded}
              title={t("nav.lens.audio")}
              className={embedded ? "justify-end" : undefined}
              data-testid="project-table-audio-header"
            />
          ),
          meta: { align: "right", className: embedded ? "w-[4.5rem] whitespace-nowrap" : "w-[6.5rem]" },
          cell: ({ row }) => {
            if (!embedded) return <ProjectProgress project={row.original} medium="audio" />
            const pct = progressPercentOfFraction(audioPct(row.original))
            return (
              <div
                data-testid="project-table-audio-value"
                className="text-end tabular-nums text-muted-foreground"
                aria-label={t("org.orgHome.table.audioPctAria", { pct })}
              >
                {format.percent(pct / 100)}
              </div>
            )
          },
        },
        {
          // AQU-1097: "which units are done" at org scale. Sorts by share
          // done so the projects furthest from finished surface first;
          // projects with nothing to plan sort last rather than reading as 0%.
          id: "units",
          accessorFn: (p) =>
            missingLast(p.unitsTotal ? (p.unitsDone ?? 0) / p.unitsTotal : undefined),
          sortUndefined: SORT_MISSING_LAST,
          header: ({ column }) => (
            <DataTableColumnHeader
              column={column}
              wrap={!embedded}
              title={t("org.orgProjectsDataTable.unitsColumn")}
              className="justify-end"
              data-testid="project-table-units-header"
            />
          ),
          meta: { align: "right", className: embedded ? "w-[5rem] whitespace-nowrap" : "w-[7rem] whitespace-nowrap" },
          cell: ({ row }) => {
            const p = row.original
            const total = p.unitsTotal ?? 0
            // A project with no plannable files has nothing to say here. An
            // em dash is honest; "0 of 0" reads like a failure.
            if (total === 0) {
              return (
                <div data-testid="project-table-units-value" className="text-end text-muted-foreground">
                  —
                </div>
              )
            }
            const done = p.unitsDone ?? 0
            const overdue = p.unitsOverdue ?? 0
            return (
              <div
                data-testid="project-table-units-value"
                data-units-overdue={overdue > 0 ? "true" : undefined}
                className="flex items-center justify-end gap-1.5 text-end tabular-nums text-muted-foreground"
                aria-label={t("org.orgProjectsDataTable.unitsDoneAria", { done, total })}
              >
                {!embedded && done === total && <Check aria-hidden className="size-3.5 text-emerald-600" />}
                <span>{embedded ? t("org.orgProjectsDataTable.unitsDoneValue", { done, total }) : `${done}/${total}`}</span>
                {/* AQU-2260: what the flag counts opens on click, never on
                    hover; the click stays on the flag, not the row. */}
                {overdue > 0 && (
                  <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
                    <NoteOnClick
                      note={t("org.orgProjectsDataTable.unitsOverdueTooltip", { count: overdue })}
                      align="end"
                    >
                      <span
                        data-testid="project-table-units-overdue"
                        className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive/12 px-1 text-[10px] font-semibold text-destructive"
                      >
                        {overdue}
                      </span>
                    </NoteOnClick>
                  </span>
                )}
              </div>
            )
          },
        },
      )

      if (!embedded) {
        cols.push(
          {
            // AQU-507: designated Project Manager. Unassigned sorts last in both
            // directions via sortUndefined (direction-immune).
            id: "pm",
            accessorFn: (p) => missingLast(p.pm?.username?.toLowerCase()),
            sortUndefined: SORT_MISSING_LAST,
            header: ({ column }) => <DataTableColumnHeader column={column} wrap title={t("org.orgProjectsDataTable.pmColumn")} />,
            meta: { className: "min-w-0 w-[7.25rem] whitespace-nowrap" },
            cell: ({ row }) => {
              const username = row.original.pm?.username
              if (!username) {
                return <span className="text-sm whitespace-normal text-muted-foreground">{t("org.projectOverview.unassigned")}</span>
              }
              return (
                <UsernameWithAvatar
                  userId={row.original.pm?.id}
                  username={username}
                  size="xs"
                  nameClassName="font-normal"
                >
                  {/* AQU-1027: lets a PM spot their own projects while
                      scrolling the unfiltered list. Reuses the existing
                      "(you)" string rather than minting a second one. */}
                  {isManagedBy(row.original, viewerUsername) && (
                    <span
                      data-testid="project-pm-you"
                      className="shrink-0 text-xs text-muted-foreground"
                    >
                      {t("editor.validation.you")}
                    </span>
                  )}
                </UsernameWithAvatar>
              )
            },
          },
        )
      }

      cols.push({
        id: "status",
        accessorFn: (p) => attentionRank(p, tableNow),
        header: ({ column }) => <DataTableColumnHeader column={column} wrap={!embedded} title={t("org.orgHome.projectsPanel.statusLabel")} />,
        meta: { className: embedded ? "w-[6.75rem] whitespace-nowrap" : "w-[8.25rem] whitespace-nowrap" },
        cell: ({ row }) => {
          const p = row.original
          const reasons = portfolioAttentionReasons(p, tableNow)
          const compact = !embedded && !p.archivedAt && reasons.length > 1
          return (
            <span data-testid="project-table-deadline-status" className="flex min-w-0 items-center gap-1">
              <ProjectStatus
                archived={Boolean(p.archivedAt)}
                reasons={compact ? reasons.slice(0, 1) : reasons}
                deadlineAt={p.deadlineAt}
              />
              {compact && (
                <span onClick={(event) => event.stopPropagation()}>
                  <NoteOnClick note={<ProjectAttentionStatuses reasons={reasons.slice(1)} deadlineAt={p.deadlineAt} />}>
                    +{reasons.length - 1}
                  </NoteOnClick>
                </span>
              )}
            </span>
          )
        },
      })

      cols.push({
        id: "edited",
        accessorFn: (p) => missingLast(latestActivityAt(p) ?? undefined),
        sortUndefined: SORT_MISSING_LAST,
        header: ({ column }) => <DataTableColumnHeader column={column} wrap title={t("org.orgProjectsDataTable.updatedColumn")} />,
        // Opaque so cells scrolling sideways pass under it. A row with a note
        // or menu open is washed on the <tr>, not on its cells as hover is,
        // so the cell steps aside there or it shows as a white block.
        meta: { className: "sticky end-0 md:end-10 z-[1] w-[7.5rem] whitespace-nowrap bg-card group-has-aria-expanded/row:bg-transparent", ...(embedded ? { hidden: true } : {}) },
        cell: ({ row }) => {
          const at = latestActivityAt(row.original)
          if (at == null) return <span className="text-muted-foreground">—</span>
          return (
            <DateTooltip value={at} label={t("org.orgProjectsDataTable.updatedColumn")} className="block truncate text-muted-foreground">
              {projectUpdateLabel(at, tableNow, locale)}
            </DateTooltip>
          )
        },
      })

      if (!embedded) {
        cols.push({
          id: "actions",
          enableSorting: false,
          header: () => <span className="sr-only">{t("org.orgProjectsDataTable.actionsColumnSrOnly")}</span>,
          // Pinned to the right edge, with Updated just left of it, from `md` up: on
          // an iPad in portrait (820) the table is a little wider than its card and
          // the row's ⋯ sat past the card's edge, out of sight. Below `md` (iPad
          // mini, phones) the table is far wider than the card and two pinned cells
          // would cover Status, so there it keeps today's layout.
          meta: { align: "right" as const, className: "w-10 md:sticky md:end-0 md:z-[1] md:bg-card md:group-has-aria-expanded/row:bg-transparent" },
          cell: ({ row }) => {
            const p = row.original
            // AQU-1070: an archived row has no menu (see renderRowMenuItems), so
            // it gets no ⋯ trigger either — the button reads its items from
            // context and would otherwise open an empty popup.
            if (p.archivedAt) return null
            return (
              <DataTableRowActionsButton
                label={t("org.orgProjectsDataTable.moreActionsAriaLabel", { name: p.name })}
                data-testid={`project-row-actions-${p.id}`}
                revealOnHover
              />
            )
          },
        })
      }

      if (narrowTable) {
        const hide = embedded ? NARROW_HIDDEN_EMBEDDED : NARROW_HIDDEN
        for (const c of cols) {
          if (c.id && hide.has(c.id) && c.id !== sortedColumn) c.meta = { ...(c.meta ?? {}), hidden: true }
        }
        // With those gone the table fits, so Updated and the ⋯ are pinned
        // together at every narrow width (below md, Updated alone was pinned,
        // over the ⋯ and part of Status, on an iPad mini).
        for (const c of cols) {
          if (c.id === "edited") c.meta = { ...(c.meta ?? {}), className: embedded ? NARROW_UPDATED_CLASS : NARROW_UPDATED_UNPINNED_CLASS }
          // -end-2: this table's scroller has 8px of padding, where the column
          // under the pinned ⋯ would show.
          if (c.id === "actions") c.meta = { ...(c.meta ?? {}), className: embedded ? NARROW_ACTIONS_CLASS : cn(NARROW_ACTIONS_CLASS, "-end-2") }
        }
      }
      return cols
    },
    [
      narrowTable,
      format,
      sortedColumn,
      showOrg,
      tableNow,
      locale,
      embedded,
      viewerUsername,
      orgImageById,
      t,
    ],
  )

  const startSort = initialSort ?? (rememberSort ? readProjectSort() : DEFAULT_PROJECT_SORT)

  const colSpan = columns.filter((c) => !(c.meta as { hidden?: boolean } | undefined)?.hidden).length

  const assignProject = assignTarget
    ? projects.find((p) => p.id === assignTarget.projectId) ?? null
    : null

  return (
    <div className="flex min-h-0 min-w-0 w-full flex-1 flex-col">
      <DataTable
        key={`${layout}:${initialSort ? `${initialSort.column}:${initialSort.desc}` : "saved"}`}
        columns={columns}
        data={tableData}
        getRowId={(p) => p.id}
        getRowAttributes={(p) => ({
          "data-project-id": p.id,
          ...(p.origin === "shared" ? { "data-origin": "shared" } : {}),
          ...(p.archivedAt ? { "data-archived": "true" } : {}),
        })}
        // AQU-1070: archived rows read as greyed-out so a PM scanning the list
        // can tell a stood-down language from a live one without reading chips.
        rowClassName={(p) => cn("group group/row", p.archivedAt && "opacity-60")}
        onRowClick={(p) => navigate(`/projects/${p.id}`)}
        rowLink={{ columnId: "name", to: (p) => `/projects/${p.id}` }}
        initialSorting={[{ id: !embedded && startSort.column === "validated" ? "translated" : startSort.column, desc: startSort.desc }]}
        onSortingChange={(next) => {
          setSortedBy({ for: initialSort, id: next[0]?.id ?? null })
          if (rememberSort) rememberProjectSort(next)
        }}
        searchPlaceholder={t("org.multiProjectInviteDialog.searchPlaceholder")}
        searchValue={searchValue}
        onSearchChange={onSearchChange}
        searching={searching}
        fillHeight
        stickyColumns={!embedded}
        loading={loading}
        loadingLabel={loadingLabel}
        hasMore={hasMore}
        onLoadMore={onLoadMore}
        loadingMore={loadingMore}
        globalFilterFn={
          onSearchChange
            ? undefined
            : (row, _columnId, filterValue) => {
          const q = String(filterValue).trim().toLowerCase()
          if (!q) return true
          const p = row.original
          // AQU-507: match PM username too, so the search box satisfies the
          // "filter by PM" half of the AC without a separate filter control.
          return `${p.name} ${p.orgName ?? ""} ${p.pm?.username ?? ""}`.toLowerCase().includes(q)
        }
        }
        toolbar={
          <>
            {toolbarLeading}
            {toolbarTrailing}
          </>
        }
        renderSubRow={
          embedded || expanded.size === 0
            ? undefined
            : (p) =>
                expanded.has(p.id) ? (
                  <ProjectLaneSubRows
                    projectId={p.id}
                    projectName={p.name}
                    orgName={p.orgName}
                    lanes={displayLanes(p)}
                    defaultLaneLabel={resolveDefaultLaneLabel(p)}
                    colSpan={colSpan}
                    orgId={orgId}
                    onAssign={
                      canAssignProject(p.id)
                        ? (lane) => setAssignTarget({ projectId: p.id, lane })
                        : undefined
                    }
                    onStaffed={onLanesChanged}
                  />
                ) : null
        }
        renderRowMenuItems={
          embedded
            ? undefined
            : (p) =>
                // AQU-1070: every entry here puts work or people INTO a project
                // — Assign work, Add member, and (on desktop) taking a copy
                // offline to edit. None of that belongs on an archive, and the
                // workspace can't be opened while archived anyway, so the row
                // carries no menu at all rather than a menu of dead ends.
                p.archivedAt ? null : (
                <>
                  <MenuGroup>
                    {roleByProjectId?.get(p.id)?.name && (
                      <MenuLabel><RoleLabel name={roleByProjectId.get(p.id)!.name} plain /></MenuLabel>
                    )}
                    <MenuItem onClick={() => toggleExpand(p.id)}>
                      {t("org.orgHome.table.languageHeader")}
                    </MenuItem>
                  </MenuGroup>
                  {canAssignProject(p.id) && (
                    <MenuItem
                      // AQU-1977: open on the project's first live language, not
                      // a '' lane a project made since AQU-1594 does not have.
                      onClick={() => setAssignTarget({ projectId: p.id, lane: displayLanes(p)[0]?.lane ?? "" })}
                    >
                      <UserPlus className="size-4" />
                      {t("dialog.assign.title")}
                    </MenuItem>
                  )}
                  <MenuItem onClick={() => navigate(`/project/${p.id}/settings/members`, {
                    state: { backgroundLocation: location, projectSettingsModalDepth: 1 },
                  })}>
                    <Users className="size-4" />
                    {t("org.teamDetail.addMemberButton")}
                  </MenuItem>
                  <OfflineRowMenuItems projectId={p.id} jwt={jwt ?? null} />
                </>
              )
        }
        emptyState={(table) => {
          const search = (searchValue ?? String(table.getState().globalFilter ?? "")).trim()
          if (search) {
            return (
              <div className="flex flex-col items-center gap-3 py-10">
                <p className="text-center text-sm text-muted-foreground">
                  {t("org.orgProjectsDataTable.noSearchMatch")}
                </p>
                <Button
                  variant="outline"
                  onClick={() => {
                    table.setGlobalFilter("")
                    onSearchChange?.("")
                  }}
                >
                  {t("common.clear")}
                </Button>
              </div>
            )
          }
          return (
            <TableEmptyState
              icon={NAV_PAGE_ICONS.projects}
              title={emptyTitle}
              description={emptyDescription}
              action={emptyAction}
            />
          )
        }}
        testId={testId}
        className={
          embedded
            ? cn(
                ADMIN_TABLE_CLASS,
                // Scroll wide columns inside the Section card instead of
                // table-fixed shrinking (and clipping) Status off the edge.
                "mx-0 min-w-0 w-full",
                "[&_[data-slot=table-container]]:min-w-0 [&_[data-slot=table-container]]:overflow-visible",
              )
            : cn(
                ADMIN_TABLE_PANEL_CLASS,
                "[&_[data-slot=table-container]]:overflow-visible",
                // A sticky header stops at the scrollport's content edge, not
                // its padding edge, so the panel's top padding left a strip
                // above the header that rows scrolled through. The header
                // cells carry that inset instead (h-9 + the 0.5rem moved in).
                "has-[thead]:pt-0 [&_thead_th]:h-11 [&_thead_th]:pt-4!",
              )
        }
        // q328: with PM and Done hidden the table fits a narrow tablet, so it
        // drops its 48rem floor there (the name column takes what is left).
        tableClassName={embedded ? undefined : narrowTable ? "w-full min-w-[40.5rem] table-fixed" : "min-w-[51.5rem] table-fixed"}
        dense
      />
      {assignTarget && assignProject && jwt && author != null && (
        <OrgLaneAssignModal
          projectId={assignTarget.projectId}
          lane={assignTarget.lane}
          targetLanes={displayLanes(assignProject)
            .map((l) => l.lane)
            .filter((l) => l !== "")}
          lanes={assignLaneOptionsForPortfolio(assignProject, t("org.projectOverview.laneDefaultFallback"))}
          defaultLaneLabel={resolveDefaultLaneLabel(assignProject)}
          files={filesByProjectId?.get(assignTarget.projectId) ?? []}
          roleLevel={roleByProjectId?.get(assignTarget.projectId)?.level ?? 0}
          jwt={jwt}
          author={author}
          allowSelfAssignment={allowSelfAssignment}
          assignmentMinRole={assignmentMinRole}
          callerUserId={callerUserId}
          onAssigned={() => {
            onLanesChanged?.()
          }}
          onClose={() => setAssignTarget(null)}
        />
      )}
    </div>
  )
}
