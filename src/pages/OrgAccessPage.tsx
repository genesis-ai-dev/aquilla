/**
 * AQU-1352 §3.6: org "People & access", the one place people and access are
 * managed. The first lens is a folder tree (organization → folders →
 * projects → languages, AccessFolderTree) where people are added, changed
 * and removed at any level, and folders, projects and languages are made. AQU-2319 is the People lens: one roster, shared search, and
 * the CSV / print export that replaces Access audit. The read lives in
 * `useOrgAccess`.
 */
import { useEffect, useMemo, useState } from "react"
import { flushSync } from "react-dom"
import { Download, Printer, UserPlus } from "lucide-react"
import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { AppShell } from "@/components/AppShell"
import { OrgSidebar } from "@/components/org/OrgSidebar"
import { OrgBreadcrumb } from "@/components/org/OrgBreadcrumb"
import { PeopleLens, PeoplePrintReport } from "@/components/org/access/PeopleLens"
import { AccessFolderTree } from "@/components/org/access/AccessFolderTree"
import { CreateAccountDialog } from "@/components/org/access/CreateAccountDialog"
import { RescueAccountDialog } from "@/components/org/access/RescueAccountDialog"
import { ProjectCreateDialog } from "@/components/ProjectCreateDialog"
import { orgAccessCsv, type OrgAccessPayload } from "@/components/org/access/org-access-data"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { LoadingPanel } from "@/components/ui/loading-overlay"
import { Page, PageHeader } from "@/components/ui/page"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useActiveOrg } from "@/context/OrgContext"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useOrgAccess } from "@/hooks/useOrgAccess"
import {
  countPlaces,
  parseAccessLens,
  parsePeopleFilter,
  rosterCounts,
  selectRoster,
  type PeopleFilter,
} from "@/lib/access/people-lens"
import { downloadBlob } from "@/lib/export/export-service"
import { listRescuableAccounts, type RescuableAccount } from "@/lib/frontier/org-accounts"
import { createTeam } from "@/lib/frontier/teams"
import { projectLanguageSettingsPath } from "@/lib/navigation/org-paths"
import { useT } from "@/lib/i18n/I18nProvider"
import { cn } from "@/lib/utils"

const PRINT_CSS = `
.people-print-report { display: none; }
@media print {
  .people-lens-active .people-print-report { display: block; }
  body:has(.people-lens-active) [data-print-hide],
  body:has(.people-lens-active) aside,
  body:has(.people-lens-active) [data-slot="app-shell-header"],
  body:has(.people-lens-active) [data-slot="app-shell-sidebar-footer"] { display: none !important; }
  body:has(.people-lens-active) main { overflow: visible !important; height: auto !important; }
  .people-print-person { break-inside: avoid; }
  @page { margin: 16mm; }
}
`

const FILTER_LABEL = {
  everyone: "org.access.people.filterEveryone",
  members: "org.access.people.filterMembers",
  guests: "org.access.people.filterGuests",
  invites: "org.access.people.filterInvites",
  granters: "org.access.people.filterGranters",
  inactive: "org.access.people.filterInactive",
} as const

/** Stable empty payload halves: a fresh `[]` per render would defeat the memos below. */
const NO_PEOPLE: OrgAccessPayload["people"] = []
const NO_TREE: OrgAccessPayload["tree"] = []

/** The Places lens shows no filter chips, so it never pays for their counts. */
const EMPTY_FILTER_COUNTS: Record<PeopleFilter, number> = {
  everyone: 0, members: 0, guests: 0, invites: 0, granters: 0, inactive: 0,
}

export function OrgAccessPage() {
  const t = useT()
  const { activeOrg, activeGuestOrg } = useActiveOrg()
  const state = useOrgAccess()
  const { session } = useFrontierSession()
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState("")
  // The folder a new project goes in (null: straight in the organization), while the dialog is open.
  const [creatingProject, setCreatingProject] = useState<{ folderId: number | null; n: number } | null>(null)
  // The same rule as the Projects page's New project button: any member, never a guest.
  const canCreateProject = activeOrg != null && activeGuestOrg == null
  // The same rule as the old Teams page's New team button: org Maintainer or above.
  const canCreateFolder = activeOrg != null && activeGuestOrg == null && (activeOrg.role?.level ?? 0) >= 600
  // Creating an account for a team member, and rescuing one: the same rule.
  const canManageAccounts = canCreateFolder
  const [creatingAccount, setCreatingAccount] = useState(false)
  const [rescuing, setRescuing] = useState<{ userId: string; username: string; email?: string | null } | null>(null)
  // Keyed by org, so one org's accounts never mark another org's roster.
  const [rescuable, setRescuable] = useState<{ orgId: number; byId: Map<string, RescuableAccount> } | null>(null)
  const [accountsRevision, setAccountsRevision] = useState(0)
  const jwt = session?.jwt ?? null
  const accountsOrgId = canManageAccounts && activeOrg ? activeOrg.id : null
  useEffect(() => {
    if (!jwt || accountsOrgId == null) return
    let cancelled = false
    listRescuableAccounts(jwt, accountsOrgId).then(
      (accounts) => {
        if (!cancelled) setRescuable({ orgId: accountsOrgId, byId: new Map(accounts.map((a) => [a.userId, a])) })
      },
      // The roster still works without the rescue buttons.
      () => {},
    )
    return () => { cancelled = true }
  }, [jwt, accountsOrgId, accountsRevision])
  const rescuableHere = rescuable && rescuable.orgId === accountsOrgId ? rescuable.byId : undefined
    const newFolder = async (name: string) => {
    if (!session?.jwt || !activeOrg) throw new Error("not signed in")
    await createTeam(session.jwt, activeOrg.id, name)
    if (state.status === "ready") state.reload()
  }
  // The project's own "Add language" form, over this page, as the editor header opens it.
  const newLanguage = (projectId: string) => {
    navigate(projectLanguageSettingsPath(projectId, "add-lane"), {
      state: { backgroundLocation: location, projectSettingsModalDepth: 1 },
    })
  }
  const lens = parseAccessLens(params.get("lens"))
  const filter = parsePeopleFilter(params.get("people"))
  const now = state.status === "ready" ? state.asOf : 0
  const people = state.status === "ready" ? state.data.people : NO_PEOPLE
  const tree = state.status === "ready" ? state.data.tree : NO_TREE
  // AQU-2766: a large org's roster is thousands of grants. Each of these walks
  // every person's every grant, so they are computed once per payload/query —
  // never per render, and never for a lens that does not show them (AGENTS.md
  // → "Interaction performance" rule 6).
  const isPeople = lens === "people"
  const roster = useMemo(
    () => (isPeople ? selectRoster(people, { query, filter, now }) : []),
    [isPeople, people, query, filter, now],
  )
  const placeCounts = useMemo(() => countPlaces(tree), [tree])
  const filterCounts = useMemo(
    () => (isPeople ? rosterCounts(people, query, now) : EMPTY_FILTER_COUNTS),
    [isPeople, people, query, now],
  )

  /**
   * AQU-2766: the print report lists every person and every one of their
   * grants — on a 400-person org that is ~52k DOM nodes, five times the
   * roster table's own ~11k, and it was mounted behind `display: none` on
   * every render of the People lens. It now mounts only while the browser is
   * actually printing ("closed is unmounted", AGENTS.md rule 4). `beforeprint`
   * fires synchronously before the sheet is captured, so the state change has
   * to be flushed inside the handler for the report to make it onto the page.
   * The Print button does that flush itself rather than trusting the event to
   * arrive: an empty printout would be a worse bug than the slow render.
   */
  const [printing, setPrinting] = useState(false)
  const printNow = () => {
    flushSync(() => setPrinting(true))
    // print() blocks until the sheet is captured; afterprint also clears this.
    try { window.print() } finally { setPrinting(false) }
  }
  useEffect(() => {
    const open = () => flushSync(() => setPrinting(true))
    const close = () => setPrinting(false)
    // Safari fires neither print event; its print media query is the signal.
    const media = window.matchMedia?.("print")
    const onMedia = (event: MediaQueryListEvent) => (event.matches ? open() : close())
    window.addEventListener("beforeprint", open)
    window.addEventListener("afterprint", close)
    media?.addEventListener?.("change", onMedia)
    return () => {
      window.removeEventListener("beforeprint", open)
      window.removeEventListener("afterprint", close)
      media?.removeEventListener?.("change", onMedia)
    }
  }, [])

  const setLens = (next: "places" | "people") => {
    setParams((prev) => {
      const updated = new URLSearchParams(prev)
      if (next === "people") updated.set("lens", "people")
      else updated.delete("lens")
      return updated
    })
  }
  const setFilter = (next: PeopleFilter) => {
    setParams((prev) => {
      const updated = new URLSearchParams(prev)
      updated.set("lens", "people")
      if (next === "everyone") updated.delete("people")
      else updated.set("people", next)
      return updated
    })
  }
  const exportCsv = () => {
    if (state.status !== "ready") return
    const rows = lens === "people" ? selectRoster(state.data.people, { query, filter, now }) : state.data.people
    const blob = new Blob([orgAccessCsv(t, rows)], { type: "text/csv;charset=utf-8" })
    downloadBlob(blob, `${(activeOrg?.name ?? "org").replace(/[^\w-]+/g, "-")}-access.csv`)
  }

  const title = t("org.access.page.title")
  return (
    <AppShell
      sidebar={<OrgSidebar />}
      header={<OrgBreadcrumb section={title} />}
      statusBar={null}
      main={
        <Page size="full">
          <style>{PRINT_CSS}</style>
          <PageHeader
            title={title}
            actions={
              <span data-print-hide className="flex items-center gap-2">
                {canManageAccounts && (
                  <Button size="sm" data-testid="create-account-open" onClick={() => setCreatingAccount(true)}>
                    <UserPlus className="size-4" aria-hidden />
                    {t("org.accounts.create.open")}
                  </Button>
                )}
                {lens === "people" && (
                  <Button variant="outline" size="sm" onClick={printNow} disabled={state.status !== "ready"}>
                    <Printer className="size-4" aria-hidden />
                    {t("org.accessAudit.print")}
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={exportCsv} disabled={state.status !== "ready"}>
                  <Download className="size-4" aria-hidden />
                  {t("terminology.editor.exportCsv")}
                </Button>
              </span>
            }
          />
          {state.status === "loading" ? (
            <LoadingPanel label={t("common.loading")} lineClassName="p-0" />
          ) : state.status === "error" ? (
            <p role="alert" className="text-sm text-muted-foreground">{t("org.access.page.loadError")}</p>
          ) : (
            <div className={cn("flex min-w-0 flex-col gap-3", lens === "people" && "people-lens-active")}>
              <div data-print-hide className="flex min-w-0 flex-col gap-3">
                <Input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("org.access.places.search")}
                  aria-label={t("org.access.places.search")}
                  className="max-w-sm"
                />
                <Tabs value={lens} onValueChange={(value) => setLens(value === "people" ? "people" : "places")}>
                  <TabsList>
                    <TabsTrigger value="places">{t("org.access.places.tab")}</TabsTrigger>
                    <TabsTrigger value="people">{t("org.overviewLaneTable.peopleColumn")}</TabsTrigger>
                  </TabsList>
                  <TabsContent value="places" className="mt-3">
                    {lens === "places" && activeOrg && (
                      <AccessFolderTree
                        tree={state.data.tree}
                        query={query}
                        orgId={activeOrg.id}
                        grantable={state.data.grantable}
                        people={state.data.people}
                        viewerUsername={session?.username ?? null}
                        self={state.data.self}
                        onChanged={state.reload}
                        onNewProject={canCreateProject ? (folderId) => setCreatingProject((prev) => ({ folderId, n: (prev?.n ?? 0) + 1 })) : undefined}
                        onNewFolder={canCreateFolder ? newFolder : undefined}
                        canMoveProjects={canCreateFolder}
                        onNewLanguage={newLanguage}
                      />
                    )}
                  </TabsContent>
                  <TabsContent value="people" className="mt-3">
                    {lens === "people" && (
                      <PeopleLens
                        people={roster}
                        placeCounts={placeCounts}
                        filter={filter}
                        filterCounts={filterCounts}
                        onFilter={setFilter}
                        orgId={activeOrg?.id ?? null}
                        rescuable={rescuableHere}
                        onRescue={(person) => setRescuing({ userId: person.userId, username: person.username ?? person.displayName, email: person.email })}
                      />
                    )}
                  </TabsContent>
                </Tabs>
              </div>
              {creatingProject && activeOrg && (
                <ProjectCreateDialog
                  key={creatingProject.n}
                  orgId={activeOrg.id}
                  open
                  onOpenChange={(open) => { if (!open) setCreatingProject(null) }}
                  initialTeamIds={creatingProject.folderId == null ? undefined : [creatingProject.folderId]}
                  onCreated={() => state.reload()}
                />
              )}
              {activeOrg && canManageAccounts && (
                <CreateAccountDialog
                  open={creatingAccount}
                  onOpenChange={setCreatingAccount}
                  orgId={activeOrg.id}
                  orgName={activeOrg.name ?? ""}
                  onCreated={() => {
                    state.reload()
                    setAccountsRevision((n) => n + 1)
                  }}
                  onGetLink={(account) => setRescuing({ userId: String(account.userId), username: account.username, email: account.email })}
                />
              )}
              {activeOrg && rescuing && (
                <RescueAccountDialog
                  open
                  onOpenChange={(open) => { if (!open) setRescuing(null) }}
                  orgId={activeOrg.id}
                  account={rescuing}
                />
              )}
              {lens === "people" && printing && (
                <PeoplePrintReport
                  people={roster}
                  placeCounts={placeCounts}
                  orgName={activeOrg?.name ?? ""}
                  filterLabel={t(FILTER_LABEL[filter])}
                />
              )}
            </div>
          )}
        </Page>
      }
    />
  )
}
