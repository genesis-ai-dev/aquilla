import { usePlatformAdmin } from "@/hooks/usePlatformAdmin"
import { useEffect, useMemo, useState } from "react"
import { ATTENTION_PROJECT_SORT } from "@/lib/org/project-list-sort"
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom"
import { type ColumnDef } from "@tanstack/react-table"
import { AppShell } from "@/components/AppShell"
import { LoadingOverlay } from "@/components/ui/loading-overlay"
import { LoadingCursor } from "@/components/ui/loading-cursor"
import { OrgSidebar } from "./OrgSidebar"
import { OrgBreadcrumb } from "./OrgBreadcrumb"
import { useActiveOrg } from "@/context/OrgContext"
import { OfflineProjectsPage } from "./OfflineProjectsPage"
import { ALL_ORGS_PARAM, orgHomePath, parseOrgPath } from "@/lib/navigation/org-paths"
import { resolveAllOrgsLanding } from "@/lib/navigation/all-orgs-landing"
import type { OrgSummary } from "@/lib/frontier/orgs"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useHoldOnlineWhileOpen, useOfflineViewHold } from "@/hooks/useOfflineViewHold"
import { getPortfolioAggregates, deadlineStatus, type PortfolioAggregates, type PortfolioProject } from "@/lib/frontier/portfolio"
import { emptyPortfolioAggregate } from "@/lib/frontier/portfolio-metrics"
import { portfolioActivityStatus, portfolioAttentionReasons } from "@/lib/project-status"
import { listMyPendingInvites, type MyPendingInvite } from "@/lib/sync/invites"
import { roleDisplayText } from "@/lib/frontier/roles"
import { RoleLabel } from "@/components/RoleLabel"
import { UserError } from "@/lib/errors/user-error"
import { notifySessionExpiredIfCurrent } from "@/lib/frontier/session-expiry"
import { OrgCreateDialog } from "./OrgCreateDialog"
import { ProjectStatusFilter } from "./ProjectStatusFilter"
import { OrgProjectsDataTable } from "./OrgProjectsDataTable"
import type { StatusFilter } from "@/hooks/useOrgPortfolio"
import { useProjectDirectory } from "@/hooks/useProjectDirectory"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { partitionSharedProjects, toSharedPortfolioRow } from "@/lib/frontier/shared-projects"
import { isProjectNew, readProjectOpenedAt } from "@/lib/frontier/opened-shared-store"
import { Button, buttonVariants } from "@/components/ui/button"
import { Page, PageHeader, Section, StatTile, STAT_TILE_GRID, EmptyState } from "@/components/ui/page"
import { DataTable, DataTableColumnHeader } from "@/components/ui/data-table"
import { OrgWithAvatar } from "@/components/OrgWithAvatar"
import { ADMIN_TABLE_CLASS, ADMIN_TABLE_SECTION_CONTENT, ADMIN_TABLE_SECTION_HEADER } from "@/components/admin/shared"
import { cn } from "@/lib/utils"
import { Search, Building2, AlertTriangle } from "lucide-react"
import { useI18n } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { SignedOutWorkspace } from "./SignedOutWorkspace"
import { progressPercentOfFraction } from "@/lib/progress/progress-percent"

/** Bounded pane height so LegendList can virtualize instead of growing with content. */
const PANEL_MAX_H =
  "h-[clamp(14rem,calc(100dvh-22rem),28rem)]"

/**
 * The real chrome with one cursor per region: the sidebar prints its entries
 * as each permission lands, the breadcrumb holds the org's place, and the
 * body shows one cursor where the dashboard will start.
 */
// The sidebar and breadcrumb (which hold the org picker) stay live while the
// dashboard data loads: only the page body is the inert loading template, so
// the user can jump straight into one org without waiting on the all-orgs
// rollup.
function OrgHomeLoadingTemplate() {
  return (
    <div data-testid="org-home-loading-template" className="h-full">
      <Page size="wide">
        <LoadingCursor className="text-xl" />
      </Page>
    </div>
  )
}

function OrgHomeLoadingShell({ label }: { label: string }) {
  return (
    <AppShell
      sidebar={<OrgSidebar />}
      header={<OrgBreadcrumb section="Overview" isProjectsLanding />}
      statusBar={null}
      main={
        <LoadingOverlay label={label} data-testid="org-home-loading">
          <OrgHomeLoadingTemplate />
        </LoadingOverlay>
      }
    />
  )
}


type ActivityStatus = "not-started" | "stalled" | "active"

/** @deprecated Import portfolioActivityStatus from @/lib/project-status */
export function activityStatus(p: PortfolioProject, now: number): ActivityStatus {
  return portfolioActivityStatus(p, now)
}


export type PortfolioProjectRow = PortfolioProject & {
  orgId?: number
  orgName?: string | null
  origin?: "member" | "shared"
  isNew?: boolean
}

type OrgPortfolioSummary = {
  org: OrgSummary
  projectCount: number
  avgTranslatedPct: number
  avgValidatedPct: number
  avgAudioPct: number
  stalledCount: number
  overdueCount: number
}


function orgDisplayName(org: OrgSummary): string {
  return org.name ?? "Workspace"
}

function roleLabel(org: OrgSummary): string {
  return roleDisplayText(org.role.name)
}

/** Catalog keys for ORG_SUMMARY_COLUMNS' headers, resolved with `t()` inside
 * the useOrgSummaryColumns hook below — the column table itself must stay a
 * plain function-scope value since `t` is a hook and this table is built
 * once per render, not hoisted to module scope. */
const ORG_SUMMARY_COLUMN_LABEL_KEYS = {
  organization: "onboarding.apiTokens.orgLabel",
  role: "common.roleLabel",
  projects: "nav.projects",
} as const satisfies Record<string, MessageKey>

function useOrgSummaryColumns(): ColumnDef<OrgPortfolioSummary>[] {
  const { t } = useI18n()
  return useMemo<ColumnDef<OrgPortfolioSummary>[]>(
    () => [
      {
        id: "organization",
        accessorFn: (s) => orgDisplayName(s.org).toLowerCase(),
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t(ORG_SUMMARY_COLUMN_LABEL_KEYS.organization)} />
        ),
        meta: { className: "min-w-[12rem]" },
        cell: ({ row }) => (
          <OrgWithAvatar name={orgDisplayName(row.original.org)} size="xs" className="max-w-full" />
        ),
      },
      {
        id: "role",
        accessorFn: (s) => roleLabel(s.org).toLowerCase(),
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t(ORG_SUMMARY_COLUMN_LABEL_KEYS.role)} />
        ),
        meta: { className: "w-[8.5rem] whitespace-nowrap" },
        cell: ({ row }) => (
          <RoleLabel name={row.original.org.role.name} />
        ),
      },
      {
        id: "projects",
        accessorFn: (s) => s.projectCount,
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t(ORG_SUMMARY_COLUMN_LABEL_KEYS.projects)}
            className="justify-end"
          />
        ),
        meta: { align: "right", className: "w-[5.5rem]" },
        cell: ({ row }) => (
          <div className="text-right tabular-nums">{row.original.projectCount}</div>
        ),
      },
    ],
    [t],
  )
}

export function OrgHome() {
  const orgContext = useActiveOrg()
  const sessionState = useFrontierSession()
  // Desktop, offline: the dashboard's rollups are server-only. An open
  // New organization dialog holds the swap until it closes (useOfflineViewHold).
  const { showOffline, holdOnline } = useOfflineViewHold()
  if (showOffline) return <OfflineProjectsPage orgId={null} />
  // A directory page, its cursor and pending invitations belong to one
  // authenticated scope. Drop them together before painting another scope.
  const memberIds = orgContext.orgs.map(org => org.id).sort((a, b) => a - b)
  const scope = JSON.stringify([sessionState.session?.jwt, memberIds])
  return <OrgHomeDashboard key={scope} orgContext={orgContext} sessionState={sessionState} holdOnline={holdOnline} />
}

function OrgHomeDashboard({ orgContext, sessionState, holdOnline }: {
  orgContext: ReturnType<typeof useActiveOrg>
  sessionState: ReturnType<typeof useFrontierSession>
  holdOnline: (held: boolean) => void
}) {
  const { t } = useI18n()
  const { isAdmin, loading: adminLoading } = usePlatformAdmin()
  const orgSummaryColumns = useOrgSummaryColumns()
  const {
    orgs,
    guestOrgs,
    accessibleProjects,
    accessibleProjectsLoading,
    accessibleProjectsError,
    isLoading: orgLoading,
    error: orgsError,
    setActiveOrg,
    refresh,
    refreshAccessibleProjects,
    retryOrgLoad,
  } = orgContext
  const { session, loading: sessionLoading } = sessionState
  const navigate = useNavigate()
  const location = useLocation()
  // AQU-864: this component is mounted at `/orgs/all`. The landing guard must
  // only apply there — `activeOrgId` is briefly null on the first render after
  // navigating into a concrete org, and redirecting on that would hijack a
  // perfectly good org route if this view is reused.
  const isAllOrgsRoute = parseOrgPath(location.pathname)?.orgKey === ALL_ORGS_PARAM
  const jwt = session?.jwt ?? null
  // AQU-1488: the totals cover the orgs where the caller only holds a project
  // (guest orgs) too. A project-only member — invited to one project, never to
  // its org — read "Projects 0" here beside a table listing that project. The
  // server counts each project only if the caller can open it, so this adds
  // exactly the projects they were given. Guest orgs come from the project
  // directory, so the totals wait for it rather than counting twice.
  const portfolioOrgIds = useMemo(
    () => [...new Set([...orgs, ...guestOrgs].map((org) => org.id))].sort((a, b) => a - b),
    [orgs, guestOrgs],
  )
  const landing = isAllOrgsRoute && !isAdmin
    ? resolveAllOrgsLanding({ orgs, accessibleProjects, orgsError, accessibleProjectsError })
    : null
  // A one-membership redirect is only known once foreign project grants settle.
  const showsPortfolio = isAdmin || !isAllOrgsRoute || landing?.kind === "portfolio"
  const portfolioScopeKey = !jwt || orgLoading || accessibleProjectsLoading || !showsPortfolio
    ? null
    : `all:${portfolioOrgIds.join(",")}`

  const [aggregates, setAggregates] = useState<PortfolioAggregates | null>(null)
  // AQU-326: unredeemed invites addressed to the caller's email — without
  // this card, an invite whose link never arrived is undiscoverable in-app.
  const [pendingInvites, setPendingInvites] = useState<MyPendingInvite[]>([])
  // The key records which dashboard scope has actually resolved. Deriving the
  // first-load state from it prevents a post-render effect from painting an
  // empty portfolio as real data before its request has even started.
  const [resolvedPortfolioScopeKey, setResolvedPortfolioScopeKey] = useState<string | null>(null)
  const [summaryAttempt, setSummaryAttempt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  // AQU-864: the no-organization empty state needs a working action; without a
  // real org there is nothing to create a project in, so the offer is the org.
  const [orgCreateOpen, setOrgCreateOpen] = useState(false)
  useHoldOnlineWhileOpen(orgCreateOpen, holdOnline)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [originFilter, setOriginFilter] = useState<"all" | "member" | "shared">("all")
  const [projectQuery, setProjectQuery] = useState("")
  const directoryOrgIds = useMemo(() => orgs.map((org) => org.id), [orgs])
  const orgById = useMemo(() => new Map(orgs.map((org) => [org.id, org])), [orgs])
  const pmByProjectId = useMemo(
    () => new Map(accessibleProjects.map((project) => [project.id, project.pm ?? null])),
    [accessibleProjects],
  )
  const [directoryAttempt, setDirectoryAttempt] = useState(0)
  const directory = useProjectDirectory({
    requireFreshPage: true,
    refreshKey: directoryAttempt,
    adminSearch: isAdmin && originFilter === "all",
    jwt,
    enabled: Boolean(jwt) && !orgLoading && (directoryOrgIds.length > 0 || isAdmin) &&
      (!isAllOrgsRoute || orgs.length > 1 || (!accessibleProjectsLoading && showsPortfolio)),
    query: projectQuery,
    orgIds: directoryOrgIds,
  })

  useEffect(() => {
    if (!jwt) {
      setAggregates(null)
      setResolvedPortfolioScopeKey(null)
      return
    }
    if (portfolioScopeKey == null) return
    if (orgs.length === 0) {
      setError(null)
      setAggregates({ ...emptyPortfolioAggregate(), orgs: [] })
      setResolvedPortfolioScopeKey(portfolioScopeKey)
      return
    }
    let cancelled = false
    setError(null)
    // Overview totals come from the summary endpoint. The project table stays
    // on the paged directory below; this must not download every project.
    getPortfolioAggregates(jwt, portfolioOrgIds)
      .then((summary) => {
        if (!cancelled) setAggregates(summary)
      })
      .catch((err) => {
        if (!cancelled) {
          if (err instanceof UserError && err.category === "session-expired") {
            void notifySessionExpiredIfCurrent(jwt)
          }
          setError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (!cancelled) setResolvedPortfolioScopeKey(portfolioScopeKey)
      })
    return () => { cancelled = true }
  }, [jwt, orgs.length, portfolioOrgIds, portfolioScopeKey, summaryAttempt])

  // AQU-326: received-invites surface. Org-independent (matched by email).
  useEffect(() => {
    if (!jwt) { setPendingInvites([]); return }
    let cancelled = false
    listMyPendingInvites(jwt)
      .then((list) => { if (!cancelled) setPendingInvites(list) })
      .catch((err) => {
        if (cancelled) return
        setPendingInvites([])
        if (err instanceof UserError && err.category === "session-expired") {
          void notifySessionExpiredIfCurrent(jwt)
        }
      })
    return () => { cancelled = true }
  }, [jwt])

  // Signed-out state: session finished loading but no JWT.
  // Never show zero-stat fake-empty cards for unauthenticated visitors.
  if (!sessionLoading && !jwt) {
    return (
      <SignedOutWorkspace
        header={<OrgBreadcrumb section="Overview" isProjectsLanding />}
      />
    )
  }

  const workspaceLabel = "All organizations"
  const orgShellLoading = sessionLoading || orgLoading || accessibleProjectsLoading

  // Keep cold-start data atomic while preserving the destination's geometry.
  // The template is intentionally disconnected from partial org/project state:
  // unknown values remain skeletons and startup has one visual transition.
  if (orgShellLoading || (jwt && adminLoading && landing?.kind === "org")) {
    return <OrgHomeLoadingShell label={t("org.orgHome.loadingDashboard")} />
  }

  // AQU-864: `/orgs/all` has something to aggregate at 2+ memberships, a
  // single membership plus foreign-org grants, or project-level access with
  // no membership. Below that it used to render the all-orgs dashboard with
  // nothing in scope — 0/0/0 stats and no way forward. Send the caller to
  // the surface that does list what they can reach instead of stranding them.
  if (landing) {
    if (landing.kind === "org") {
      return <Navigate to={orgHomePath(landing.orgId)} replace />
    }
    if (landing.kind === "error") {
      // An org-list failure leaves `orgs` empty just like a genuine zero.
      // Say so and offer a retry rather than painting a fake-empty workspace.
      // AQU-882: retry must re-issue the project-directory fetch too — the
      // resolver reads `accessibleProjects`, so refreshing orgs alone could
      // land a project-only user on "empty" instead of the shared table.
      return (
        <AppShell
          sidebar={<OrgSidebar />}
          header={<OrgBreadcrumb section="Overview" isProjectsLanding />}
          statusBar={null}
          main={
            <Page size="wide">
              <PageHeader title={t("org.breadcrumb.allOrganizations")} />
              <EmptyState
                data-testid="org-load-error"
                icon={AlertTriangle}
                title={t("org.orgHome.allOrgsError.title")}
                description={orgsError ?? accessibleProjectsError ?? "Something went wrong loading your workspace."}
                action={
                  <Button onClick={() => { void retryOrgLoad() }}>{t("common.retry")}</Button>
                }
              />
            </Page>
          }
        />
      )
    }
    if (landing.kind === "empty") {
      return (
        <AppShell
          sidebar={<OrgSidebar />}
          header={<OrgBreadcrumb section="Overview" isProjectsLanding />}
          statusBar={null}
          main={
            <Page size="wide">
              <PageHeader title={t("org.breadcrumb.allOrganizations")} />
              <EmptyState
                data-testid="no-organizations-empty"
                icon={Building2}
                title={t("org.orgHome.noOrgYet.title")}
                description={t("org.orgHome.noOrgYet.description")}
                action={
                  <Button onClick={() => setOrgCreateOpen(true)}>
                    {t("org.createDialog.title")}
                  </Button>
                }
              />
              <OrgCreateDialog
                open={orgCreateOpen}
                onOpenChange={setOrgCreateOpen}
                onCreated={(orgId) => {
                  setActiveOrg(orgId)
                  void refresh()
                  navigate(orgHomePath(orgId))
                }}
              />
            </Page>
          }
        />
      )
    }
  }

  const summaryReady = portfolioScopeKey != null && resolvedPortfolioScopeKey === portfolioScopeKey
  const showSummary = summaryReady && !error && aggregates != null

  // Rollup stats. Computed on the server from the same visible projects the
  // unpaged portfolio used to send down, so the tiles do not depend on which
  // page of the project table is loaded.
  const now = Date.now()
  const rollup = aggregates ?? emptyPortfolioAggregate()
  const avgTranslatedPct = rollup.avgTranslatedPct
  const avgValidatedPct = rollup.avgValidatedPct
  const stalledCount = rollup.stalledCount
  const overdueCount = rollup.overdueCount
  const attentionCount = rollup.attentionCount
  const aggregateByOrgId = new Map((aggregates?.orgs ?? []).map((row) => [row.orgId, row]))

  // AQU-507: the portfolio feed (which backs these rows) has no PM dimension;
  // merge it in from the accessible-projects feed when available.
  const projectsWithPm: PortfolioProjectRow[] = directory.projects.map((project) => ({
    ...project,
    orgId: project.orgId,
    orgName: project.orgName ?? (project.orgId != null ? orgById.get(project.orgId)?.name : null) ?? "Workspace",
    origin: project.orgId != null && orgById.has(project.orgId) ? "member" : undefined,
    pm: pmByProjectId.has(project.id) ? pmByProjectId.get(project.id) ?? null : project.pm,
  }))
  const username = session?.username ?? null
  const sharedWithMe = partitionSharedProjects(
    accessibleProjects,
    orgs,
    null,
    "all-orgs",
  ).sharedWithMe
  const memberIds = new Set(projectsWithPm.filter((p) => p.origin === "member").map((p) => p.id))
  const queryNorm = projectQuery.trim().toLowerCase()
  const sharedRows: PortfolioProjectRow[] = sharedWithMe
    .filter((p) => !memberIds.has(p.id))
    .map((p) => ({
      ...toSharedPortfolioRow(p),
      isNew: username
        ? isProjectNew(p.grantedAt, readProjectOpenedAt(username, p.id))
        : false,
    }))
    .filter((row) =>
      queryNorm === ""
        ? true
        : `${row.name} ${row.orgName ?? ""} ${row.pm?.username ?? ""}`.toLowerCase().includes(queryNorm),
    )
  const sharedIds = new Set(sharedRows.map((p) => p.id))
  const tableProjects: PortfolioProjectRow[] = [...projectsWithPm.filter((p) => !sharedIds.has(p.id)), ...sharedRows]
  const hasNewSharedProjects = sharedRows.some((p) => p.isNew)
  // Hide org-rollup chrome when there is nothing to roll up — a project-only
  // invitee still gets the same projects table, just without fake 0/0/0 stats.
  const showOrgRollup = orgs.length > 0
  const orgSummaries: OrgPortfolioSummary[] = orgs
    .map((org) => {
      const row = aggregateByOrgId.get(org.id)
      return {
        org,
        projectCount: row?.projectCount ?? 0,
        avgTranslatedPct: row?.avgTranslatedPct ?? 0,
        avgValidatedPct: row?.avgValidatedPct ?? 0,
        avgAudioPct: row?.avgAudioPct ?? 0,
        stalledCount: row?.stalledCount ?? 0,
        overdueCount: row?.overdueCount ?? 0,
      }
    })
    .sort((a, b) => orgDisplayName(a.org).localeCompare(orgDisplayName(b.org)))

  function openOrg(orgId: number) {
    setActiveOrg(orgId)
    navigate(orgHomePath(orgId))
  }

  // Filter bar — origin tabs (All / Shared / Org) plus status select. The
  // rollup strip above continues to reflect the member-org portfolio (shared
  // grants stay out of avg translated / stalled / overdue). Search/sort live
  // in the DataTable.
  const filteredProjects = tableProjects.filter((p) => {
    if (originFilter === "shared" && p.origin !== "shared") return false
    if (originFilter === "member" && p.origin !== "member") return false
    switch (statusFilter) {
      case "stalled":
        return activityStatus(p, now) === "stalled"
      case "attention":
        return portfolioAttentionReasons(p, now).length > 0
      case "overdue":
        return deadlineStatus(p, now) === "overdue"
      default:
        return true
    }
  })

  return (
    <AppShell
      sidebar={<OrgSidebar />}
      header={<OrgBreadcrumb section="Overview" isProjectsLanding />}
      statusBar={null}
      main={
        <Page size="wide">
          <PageHeader title={workspaceLabel} inset={false} />
          <div className="space-y-6">
              {/* AQU-326: received invites — the user has been invited but
                  hasn't accepted yet. Without this, an invite whose email/link
                  never arrived is undiscoverable in-app. */}
              {pendingInvites.length > 0 && (
                <Section
                  data-testid="pending-invitations"
                  title={t("org.orgHome.pendingInvitations.heading")}
                  description={t("org.orgHome.pendingInvitations.description")}
                  headerClassName={ADMIN_TABLE_SECTION_HEADER}
                  contentClassName={ADMIN_TABLE_SECTION_CONTENT}
                >
                  <div className="divide-y">
                    {pendingInvites.map((inv) => (
                      <div key={inv.token} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            {inv.projects.map((p) => p.projectName).join(", ")}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {t("org.orgHome.pendingInvitations.invitedByAs", { username: inv.createdBy })}{" "}
                            <RoleLabel name={inv.role.name} />
                            {inv.expiresAt ? ` · expires ${new Date(inv.expiresAt).toLocaleDateString()}` : ""}
                          </p>
                        </div>
                        <Link
                          to={`/join/${inv.token}`}
                          className={cn(buttonVariants(), "shrink-0")}
                        >
                          {t("org.orgHome.pendingInvitations.reviewAccept")}
                        </Link>
                      </div>
                    ))}
                  </div>
                </Section>
              )}

              {showOrgRollup && summaryReady && error && (
                  <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
                    {error}
                    <Button size="sm" onClick={() => {
                      setResolvedPortfolioScopeKey(null)
                      setSummaryAttempt(n => n + 1)
                    }}>{t("common.retry")}</Button>
                  </div>
              )}
              {showOrgRollup && (
              <div className={STAT_TILE_GRID} aria-busy={!summaryReady}>
                <StatTile label={t("org.orgHome.organizations")} value={orgs.length} />
                <StatTile label={t("nav.projects")} value={showSummary ? rollup.projectCount : "—"} />
                <StatTile label={t("org.orgHome.avgTranslated")} value={showSummary ? `${progressPercentOfFraction(avgTranslatedPct)}%` : "—"} />
                <StatTile label={t("org.orgHome.avgValidated")} value={showSummary ? `${progressPercentOfFraction(avgValidatedPct)}%` : "—"} />
                <StatTile label={t("org.orgHome.stalled")} value={showSummary ? stalledCount : "—"} />
                <StatTile
                  label={t("org.orgHome.overdue")}
                  value={
                    <span className={showSummary && overdueCount > 0 ? "text-destructive" : undefined}>
                      {showSummary ? overdueCount : "—"}
                    </span>
                  }
                  className={showSummary && attentionCount > 0 ? "border-amber-500/40" : undefined}
                />
              </div>
              )}

              <div className="flex flex-col gap-6">
                <Section
                  data-testid="projects-panel"
                  title={t("nav.projects")}
                  description={
                    showOrgRollup
                      ? t("org.orgHome.projectsPanel.sectionDescription")
                      : t("org.sharedProjectsPage.unscopedDescription")
                  }
                  headerClassName={cn(ADMIN_TABLE_SECTION_HEADER, "shrink-0")}
                  contentClassName={cn(
                    ADMIN_TABLE_SECTION_CONTENT,
                    "@container/projects-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
                  )}
                  className={cn("flex min-w-0 flex-col overflow-hidden", PANEL_MAX_H)}
                >
                  {/* AQU-883: the project directory backs shared/guest
                      projects and the guest orgs derived from them. Its
                      failure used to fold into an empty list, leaving
                      this panel indistinguishable from "nothing is
                      shared with you". Announce it above whatever member
                      projects the portfolio did load — hiding those would
                      overstate the failure — and offer an in-place retry. */}
                  {(accessibleProjectsError || directory.error) ? (
                    <EmptyState
                      data-testid="project-directory-error"
                      variant="inline"
                      className="py-6"
                      icon={AlertTriangle}
                      title={t("org.orgHome.projectDirectoryError.title")}
                      description={t("org.orgHome.projectDirectoryError.description")}
                      action={
                        <Button size="sm" onClick={() => {
                          if (accessibleProjectsError) void refreshAccessibleProjects()
                          if (directory.error) setDirectoryAttempt(n => n + 1)
                        }}>
                          {t("common.retry")}
                        </Button>
                      }
                    />
                  ) : null}
                    {(accessibleProjectsError || directory.error) && tableProjects.length === 0 ? null : (
                    <div
                      data-testid="projects-scroll"
                      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                    >
                      <OrgProjectsDataTable
                        projects={filteredProjects}
                        now={now}
                        showOrg
                        layout="embedded"
                        testId="project-table"
                        rememberSort
                        initialSort={statusFilter === "attention" ? ATTENTION_PROJECT_SORT : undefined}
                        searchValue={projectQuery}
                        onSearchChange={setProjectQuery}
                        searching={directory.searching}
                        hasMore={originFilter !== "shared" && directory.hasMore}
                        onLoadMore={directory.loadMore}
                        loadingMore={directory.loadingMore}
                        loading={directory.loading && directory.projects.length === 0}
                        loadingLabel={t("org.projectsList.loadingLabel")}
                        toolbarLeading={
                          <div className="flex flex-wrap items-center gap-2">
                            {sharedRows.length > 0 && (
                              <Tabs
                                value={originFilter}
                                onValueChange={(next) => {
                                  if (next === "all" || next === "member" || next === "shared") {
                                    setOriginFilter(next)
                                  }
                                }}
                                className="gap-0"
                              >
                                <TabsList aria-label={t("org.orgHome.originFilter.aria")}>
                                  <TabsTrigger value="all">
                                    {t("org.orgHome.statusFilter.all")}
                                  </TabsTrigger>
                                  <TabsTrigger
                                    value="shared"
                                    data-testid="shared-filter-chip"
                                    attentionDot={hasNewSharedProjects ? "amber" : undefined}
                                    aria-label={
                                      hasNewSharedProjects
                                        ? `${t("org.orgHome.statusFilter.shared")} ${t("org.guestOrgHome.newBadge")}`
                                        : undefined
                                    }
                                  >
                                    {t("org.orgHome.statusFilter.shared")}
                                    {hasNewSharedProjects && (
                                      <span className="sr-only" data-testid="new-shared-nav-badge">
                                        {t("org.guestOrgHome.newBadge")}
                                      </span>
                                    )}
                                  </TabsTrigger>
                                  {showOrgRollup && (
                                    <TabsTrigger value="member">{t("common.org")}</TabsTrigger>
                                  )}
                                </TabsList>
                              </Tabs>
                            )}
                            <ProjectStatusFilter
                              value={statusFilter}
                              onValueChange={setStatusFilter}
                              className="bg-background"
                            />
                          </div>
                        }
                        emptyTitle={
                          statusFilter === "stalled"
                            ? t("org.orgHome.emptyTitle.stalled")
                            : statusFilter === "attention"
                              ? t("org.orgHome.emptyTitle.attention")
                              : statusFilter === "overdue"
                                ? t("org.orgHome.emptyTitle.overdue")
                                : originFilter === "shared"
                                  ? t("org.sharedProjectsPage.emptyUnscopedTitle")
                                  : t("org.orgHome.projectsPanel.emptyTitle")
                        }
                      />
                    </div>
                    )}
                </Section>

                {showOrgRollup && showSummary && (
                <Section
                  data-testid="organizations-panel"
                  title={t("org.orgHome.organizations")}
                  description={t("org.orgHome.organizationsPanel.sectionDescription")}
                  headerClassName={cn(ADMIN_TABLE_SECTION_HEADER, "shrink-0")}
                  contentClassName={cn(
                    ADMIN_TABLE_SECTION_CONTENT,
                    "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
                  )}
                  className={cn("flex min-w-0 flex-col overflow-hidden", PANEL_MAX_H)}
                >
                  <div
                    data-testid="organizations-scroll"
                    className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                  >
                    {orgSummaries.length === 0 ? (
                      <EmptyState
                        variant="inline"
                        className="py-6"
                        icon={Building2}
                        title={t("org.orgHome.organizationsPanel.emptyTitle")}
                      />
                    ) : (
                      <DataTable
                        columns={orgSummaryColumns}
                        data={orgSummaries}
                        getRowId={(s) => String(s.org.id)}
                        onRowClick={(s) => openOrg(s.org.id)}
                        initialSorting={[{ id: "organization", desc: false }]}
                        searchPlaceholder={t("org.orgHome.organizationsPanel.filterPlaceholder")}
                        globalFilterFn={(row, _columnId, filterValue) => {
                          const q = String(filterValue).trim().toLowerCase()
                          if (!q) return true
                          return orgDisplayName(row.original.org).toLowerCase().includes(q)
                        }}
                        testId="all-orgs-organizations-table"
                        className={cn(
                          ADMIN_TABLE_CLASS,
                          // Keep the -mx-2 bleed inside the card; the table
                          // container owns horizontal scroll when columns overflow.
                          "mx-0",
                        )}
                        dense
                        fillHeight
                        emptyState={
                          <EmptyState
                            variant="inline"
                            className="py-6"
                            icon={Search}
                            title={t("org.orgHome.organizationsPanel.searchEmptyTitle")}
                          />
                        }
                      />
                    )}
                  </div>
                </Section>
                )}
              </div>
          </div>
        </Page>
      }
    />
  )
}
