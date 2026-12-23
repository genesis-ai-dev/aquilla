import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { type ColumnDef } from "@tanstack/react-table"
import { useNavigate } from "react-router-dom"
import { Building2 } from "lucide-react"
import { AppShell } from "@/components/AppShell"
import { ADMIN_TABLE_PANEL_CLASS } from "@/components/admin/shared"
import { AssignmentLaneBadge } from "@/components/AssignmentLaneBadge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DataTable, DataTableColumnHeader } from "@/components/ui/data-table"
import { missingLast, SORT_MISSING_LAST } from "@/components/ui/data-table-missing"
import { DateTooltip } from "@/components/ui/date-tooltip"
import { ProjectDeadlineStatuses } from "@/components/ProjectStatus"
import { deadlineStatus } from "@/lib/frontier/portfolio-metrics"
import { assignmentDoneFraction, isValidationRow, validationHasAudio, validationLeftOverall } from "@/lib/assignments/validation-progress"
import { ValidationBars } from "./ValidationBars"
import { AppTooltip } from "@/components/ui/tooltip"
import { NoteOnClick } from "@/components/ui/info-note"
import { EmptyState, Page, PageHeader, TableEmptyState } from "@/components/ui/page"
import { OrgSidebar } from "./OrgSidebar"
import { OrgBreadcrumb } from "./OrgBreadcrumb"
import { laneChipLabel } from "./project-lanes"
import { useActiveOrg } from "@/context/OrgContext"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { getPortfolio, portfolioTargetLabel } from "@/lib/frontier/portfolio"
import { NAV_PAGE_ICONS } from "@/lib/navigation/page-icons"
import { getMyAssignmentsForOrg, type MyOrgAssignment } from "@/lib/sync/assignments"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { progressPercent } from "@/lib/progress/progress-percent"
import { PROGRESS_BG } from "@/lib/progress/progress-palette"
import { getFileSectionProgress } from "@/lib/progress/file-progress-resource"
import { fetchSyncToken } from "@/lib/sync/sync-token"
import { editorCellHref } from "@/components/project-workspace-lane-deeplink"
import { assignmentScopeText, assignmentSectionKeys, resolveAssignmentLandingCell } from "./assignment-landing"
import { errorText } from "@/lib/errors/user-error"

/**
 * The lane is always emitted, as an empty `?lane=` for a default-lane
 * assignment. The editor reads an ABSENT lane param as "keep the lane last
 * used" (see `resolveDeepLinkLane`), so a bare URL would open a default-lane
 * assignment in whatever language the assignee had open before.
 */
function assignmentHref(a: MyOrgAssignment): string {
  const base = a.fileId
    ? `/project/${a.projectId}/editor/file/${encodeURIComponent(a.fileId)}`
    : `/project/${a.projectId}/editor`
  const lane = assignmentLane(a)
  return lane
    ? `${base}?lane=${encodeURIComponent(lane)}`
    : `${base}?lane=`
}

/** The lane param both links carry — see `assignmentHref`. */
function assignmentLane(a: MyOrgAssignment): string {
  return a.laneId || a.targetLang || ""
}

function progressPct(a: MyOrgAssignment): number {
  return progressPercent(a.cellsDone, a.cellsTotal)
}

/**
 * One settled answer for one `(jwt, orgId)` request (AQU-1251). Carrying the
 * request identity on the result is what lets the component decide whether it
 * is still loading by looking at state it already has, instead of trusting a
 * separate `loading` flag to have been updated by the right effect run.
 */
interface InboxResult {
  jwt: string
  orgId: number
  rows: MyOrgAssignment[]
  laneLabels: Map<string, string>
  error: string | null
  /** When it was read: the clock the Overdue marks are measured against. */
  now: number
}

/** Stable empties — identity feeds `useMemo` deps, so fresh ones would churn. */
const NO_ROWS: MyOrgAssignment[] = []
const NO_LANE_LABELS: Map<string, string> = new Map()

/**
 * The assignee's "Assigned to me" inbox — the caller's open assignments across
 * the active org, fetched in ONE request (GET /orgs/:orgId/assignments/mine).
 * Previously this fanned out one request per project (N requests, N DB
 * connections); the server now returns all of them in a single query.
 *
 * Layout matches TeamsList: PageHeader + searchable dense DataTable in the
 * shared admin table panel chrome.
 */
export function AssignedToMe() {
  const { t } = useI18n()
  const { activeOrgId } = useActiveOrg()
  const { session } = useFrontierSession()
  const jwt = session?.jwt ?? null
  const navigate = useNavigate()

  // AQU-1251: rows, error and "am I loading" are ONE value keyed to the request
  // that produced it, derived during render — never three `useState`s an effect
  // has to keep in step.
  //
  // They used to be separate, with `loading` flipped inside the fetch effect.
  // That left a render where the table was already on screen but the effect for
  // the current org had not run yet, so a stale `loading === false` painted an
  // authoritative "You have no open assignments." before the skeleton appeared.
  // `activeOrgId` is null during startup while the org directory resolves, and
  // that null took the early-return branch below and set `loading` false — so
  // the flash happened on a normal page load, not just under test. It also made
  // the skeleton assertion in AssignedToMe.test.tsx order-dependent: whether the
  // bad render was still on screen when the assertion ran came down to how
  // quickly React flushed the effect, which is exactly the machine-speed
  // dependency AGENTS.md rule 15 forbids.
  //
  // Keying the result to `(jwt, orgId)` closes the window by construction: a
  // result for a different org cannot satisfy the current request, so `loading`
  // stays true until the answer for THIS org is in hand.
  const [result, setResult] = useState<InboxResult | null>(null)
  const laneFallbackLabel = t("org.projectOverview.laneDefaultFallback")

  const settled =
    result && result.jwt === jwt && result.orgId === activeOrgId ? result : null
  const loading = jwt != null && activeOrgId != null && settled == null
  const rows = settled?.rows ?? NO_ROWS
  const error = settled?.error ?? null
  const now = settled?.now ?? 0
  const defaultLaneLabelByProjectId = settled?.laneLabels ?? NO_LANE_LABELS

  useEffect(() => {
    if (!jwt || activeOrgId == null) return
    let cancelled = false
    void (async () => {
      try {
        // AQU-729: lane labels are display-only. A portfolio miss must not
        // hide the assignments themselves — that is the bug this list is
        // here to avoid.
        const all = await getMyAssignmentsForOrg(jwt, activeOrgId)
        if (cancelled) return
        // The badge and search both prefer the assignment's lane name or tag.
        // Only an unnamed default lane consumes the portfolio fallback.
        const missingLabels = new Set(all.filter((row) => !row.targetLang && !row.laneName?.trim()).map((row) => row.projectId))
        if (missingLabels.size === 0) {
          setResult({ jwt, orgId: activeOrgId, rows: all, laneLabels: NO_LANE_LABELS, error: null, now: Date.now() })
          return
        }
        const [firstProject] = missingLabels
        const portfolio = await getPortfolio(jwt, activeOrgId, missingLabels.size === 1 ? firstProject : undefined).catch(() => [])
        if (cancelled) return
        const laneLabels = new Map(
          portfolio.map((p) => [p.id, portfolioTargetLabel(p) ?? ""]),
        )
        setResult({ jwt, orgId: activeOrgId, rows: all, laneLabels, error: null, now: Date.now() })
      } catch (e) {
        if (cancelled) return
        setResult({
          jwt,
          orgId: activeOrgId,
          rows: NO_ROWS,
          laneLabels: NO_LANE_LABELS,
          error: errorText(e),
          now: Date.now(),
        })
      }
    })()
    return () => { cancelled = true }
  }, [jwt, activeOrgId])

  // AQU-1493 (Sam, 2026-10-03): a SECTION assignment opens on its first cell
  // still needing work — the deep link "Go to first untranslated" uses — not
  // at the top of its file. See `assignment-landing.ts`. Anything that goes
  // wrong on the way (no token, a failed read, a label it cannot parse) opens
  // the file, as every click did before: a link that does nothing is worse
  // than one that lands nearby. A whole-file assignment never reads anything.
  //
  // `opening` swallows a second click while the first is still reading, so a
  // double-click cannot push two editor pages.
  const opening = useRef(false)
  const openAssignment = useCallback(async (a: MyOrgAssignment) => {
    const fileId = a.fileId
    if (!jwt || !fileId || assignmentSectionKeys(a).length === 0) {
      navigate(assignmentHref(a))
      return
    }
    if (opening.current) return
    opening.current = true
    try {
      let token: Promise<string | null> | null = null
      const getToken = () => (token ??= fetchSyncToken(jwt, a.projectId, fileId)
        .then((r) => r.token)
        .catch(() => null))
      const cellId = await resolveAssignmentLandingCell(
        a,
        async (key) =>
          (await getFileSectionProgress(a.projectId, fileId, key, getToken, a.targetLang ?? "")).verses,
        a.laneDelivers,
      ).catch(() => null)
      navigate(cellId
        ? editorCellHref(a.projectId, fileId, cellId, assignmentLane(a), true)
        : assignmentHref(a))
    } finally {
      opening.current = false
    }
  }, [jwt, navigate])

  const columns = useMemo<ColumnDef<MyOrgAssignment>[]>(
    () => [
      {
        id: "assignment",
        accessorFn: (a) => a.scopeLabel.toLowerCase(),
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t("org.assignedToMe.assignmentColumnLabel")} />
        ),
        meta: { className: "min-w-0 w-[42%]" },
        cell: ({ row }) => {
          const a = row.original
          return (
            <div className="flex min-w-0 items-center gap-2">
              {/* AQU-1510: the scope is what tells two rows on one book
                  apart, so it reads as ranges and the full list is a hover
                  away rather than clipped off the edge. */}
              <AppTooltip content={a.scopeLabel}>
                <span className="truncate" data-testid={`assigned-scope-${a.assignmentId}`}>
                  {assignmentScopeText(a)}
                </span>
              </AppTooltip>
              <AssignmentLaneBadge
                targetLang={a.targetLang}
                laneName={a.laneName}
                defaultLaneLabel={defaultLaneLabelByProjectId.get(a.projectId) ?? ""}
                fallbackLabel={laneFallbackLabel}
              />
              {/* AQU-1969: a validate assignment's progress is this person's
                  own approvals; say which kind it is. */}
              {a.kind === "validate" && (
                <Badge variant="outline" className="shrink-0">{t("org.validationProgress.kindChip")}</Badge>
              )}
            </div>
          )
        },
      },
      {
        id: "file",
        accessorFn: (a) => missingLast((a.fileName ?? "").toLowerCase()),
        sortUndefined: SORT_MISSING_LAST,
        header: ({ column }) => <DataTableColumnHeader column={column} title={t("common.file")} />,
        meta: { className: "min-w-0 w-[28%]" },
        cell: ({ row }) => {
          const name = row.original.fileName
          if (!name) {
            return <span className="text-muted-foreground">—</span>
          }
          return <div className="truncate text-muted-foreground">{name}</div>
        },
      },
      {
        id: "project",
        accessorFn: (a) => a.projectName.toLowerCase(),
        header: ({ column }) => <DataTableColumnHeader column={column} title={t("common.project")} />,
        meta: { className: "w-[8rem]" },
        cell: ({ row }) => (
          <div className="truncate text-muted-foreground">{row.original.projectName}</div>
        ),
      },
      {
        id: "progress",
        accessorFn: assignmentDoneFraction,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t("fileDetails.progress")} className="justify-end" />
        ),
        meta: { className: "w-[11rem]" },
        cell: ({ row }) => {
          const a = row.original
          const pct = progressPct(a)
          if (isValidationRow(a) && validationHasAudio(a.validation)) {
            // Text and recordings both: a bar each, and what is left of either.
            const left = validationLeftOverall(a.validation)
            return (
              <div className="flex flex-col items-end gap-1">
                <ValidationBars validation={a.validation} className="w-full max-w-[7.5rem]" />
                <span className="text-xs tabular-nums text-muted-foreground">
                  {left > 0
                    ? t("org.validationProgress.left", { count: left })
                    : t("org.projectOverview.plan.nothingLeft")}
                </span>
              </div>
            )
          }
          return (
            <div className="flex flex-col items-end gap-1">
              {/* AQU-1764: done cells are VALIDATED cells — the shared
                  palette's text-validated blue. */}
              <div className="h-1.5 w-full max-w-[7.5rem] overflow-hidden rounded-full bg-muted">
                <div className={`h-full rounded-full ${PROGRESS_BG.textValidated}`} style={{ width: `${pct}%` }} />
              </div>
              {/* AQU-1510: the count is this assignment's cells, not the file's.
                  AQU-2260: that note opens on click, never on hover, and the
                  click stays here rather than opening the row. */}
              <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
                <NoteOnClick
                  note={t("org.assignedToMe.cellsProgressHint", { done: a.cellsDone, total: a.cellsTotal })}
                  align="end"
                >
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {t("org.assignedToMe.cellsProgress", { done: a.cellsDone, total: a.cellsTotal, pct })}
                  </span>
                </NoteOnClick>
              </span>
            </div>
          )
        },
      },
      {
        id: "deadline",
        accessorFn: (a) => missingLast(a.deadline),
        sortUndefined: SORT_MISSING_LAST,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t("org.assignedToMe.dueColumnLabel")} />
        ),
        meta: { className: "w-[7rem]" },
        cell: ({ row }) => (
          <div className="flex flex-col items-start gap-0.5">
            <DateTooltip
              value={row.original.deadline}
              label={t("org.assignedToMe.dueColumnLabel")}
              variant="deadline"
              className="text-muted-foreground"
            />
            {/* The manager's Team workload marks the same dates the same way. */}
            <ProjectDeadlineStatuses
              deadline={deadlineStatus({ deadlineAt: row.original.deadline }, now)}
              testId={`assigned-deadline-${row.original.assignmentId}`}
            />
          </div>
        ),
      },
    ],
    [t, defaultLaneLabelByProjectId, laneFallbackLabel, now],
  )

  return (
    <AppShell
      sidebar={<OrgSidebar />}
      header={<OrgBreadcrumb section={t("editor.navTitle.assignedToMe")} />}
      statusBar={null}
      main={
        // Match Members / Teams: Page size="wide" (max-w-6xl) inside AppShell.
        // data-testid kept on the Page scroll root for the existing scroll helper.
        <Page size="wide" data-testid="assigned-to-me-scroll" className="overscroll-contain">
          <PageHeader
            title={t("editor.navTitle.assignedToMe")}
            description={t("org.assignedToMe.pageDescription")}
            inset={false}
          />

          {activeOrgId == null ? (
            <EmptyState
              icon={Building2}
              title={t("org.teamsList.selectOrgTitle")}
              description={t("org.assignedToMe.selectOrgDescription")}
            />
          ) : error ? (
            <p className="text-sm text-destructive">{error}</p>
          ) : (
            <DataTable
              columns={columns}
              data={rows}
              // AQU-1510: fixed layout, so the columns keep their widths and a
              // long scope truncates inside its own column instead of
              // stretching the table past the page and scrolling the start
              // of the label (or the whole label) out of view.
              tableClassName="table-fixed"
              loading={loading}
              loadingLabel={t("org.assignedToMe.loadingLabel")}
              getRowId={(a) => a.assignmentId}
              onRowClick={(a) => { void openAssignment(a) }}
              rowLink={{ columnId: "assignment", to: assignmentHref }}
              initialSorting={[{ id: "deadline", desc: false }]}
              searchPlaceholder={t("org.assignedToMe.searchPlaceholder")}
              globalFilterFn={(row, _columnId, filterValue) => {
                const q = String(filterValue).trim().toLowerCase()
                if (!q) return true
                const a = row.original
                const laneLabel = laneChipLabel(
                  a.targetLang ?? "",
                  defaultLaneLabelByProjectId.get(a.projectId) ?? "",
                  laneFallbackLabel,
                  a.laneName,
                )
                return (
                  a.scopeLabel.toLowerCase().includes(q) ||
                  a.projectName.toLowerCase().includes(q) ||
                  (a.fileName ? a.fileName.toLowerCase().includes(q) : false) ||
                  laneLabel.toLowerCase().includes(q)
                )
              }}
              emptyState={(table) => {
                const search = String(table.getState().globalFilter ?? "").trim()
                if (rows.length === 0) {
                  return (
                    <TableEmptyState
                      icon={NAV_PAGE_ICONS.assigned}
                      title={t("org.assignedToMe.emptyTitle")}
                      description={t("org.assignedToMe.noOpenAssignmentsDescription")}
                    />
                  )
                }
                if (!search) {
                  return (
                    <TableEmptyState
                      icon={NAV_PAGE_ICONS.assigned}
                      title={t("org.assignedToMe.noAssignmentsMatchFilters")}
                    />
                  )
                }
                return (
                  <div className="flex flex-col items-center gap-3 py-10">
                    <p className="text-center text-sm text-muted-foreground">
                      {t("org.assignedToMe.noAssignmentsMatchSearch")}
                    </p>
                    <Button
                      variant="outline"
                      onClick={() => table.setGlobalFilter("")}
                    >
                      {t("common.clear")}
                    </Button>
                  </div>
                )
              }}
              testId="org-assigned-table"
              className={ADMIN_TABLE_PANEL_CLASS}
              dense
            />
          )}
        </Page>
      }
    />
  )
}
