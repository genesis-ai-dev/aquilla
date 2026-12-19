import { memo, startTransition, useEffect, useState, type ComponentProps, type MouseEvent } from "react"
import { NavLink, useLocation, useNavigate } from "react-router-dom"
import { KeyRound, MessageSquare, ScrollText, type LucideIcon } from "lucide-react"
import { useActiveOrg } from "@/context/OrgContext"
import { useOrgSettings } from "@/hooks/useOrgSettings"
import { ROLE } from "@/lib/frontier/roles"
import { usePlatformAdmin } from "@/hooks/usePlatformAdmin"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { navReveal, settledNav } from "./org-sidebar-memory"
import {
  orgHomePath,
  orgPath,
  orgOverviewPath,
  orgProjectsPath,
  orgFilesPath,
  parseOrgPath,
  ALL_ORGS_PARAM,
} from "@/lib/navigation/org-paths"
import { NAV_PAGE_ICONS } from "@/lib/navigation/page-icons"
import { OrgSwitcher } from "./OrgSwitcher"
import { AccountSwitcher } from "@/components/AccountSwitcher"
import { useT } from "@/lib/i18n/I18nProvider"
import { LoadingCursor } from "@/components/ui/loading-cursor"

const link = ({ isActive }: { isActive: boolean }) =>
  `flex items-center gap-2 rounded-md px-2 py-1.5 text-sm font-normal ${isActive ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground"}`

function NavIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon className="size-4 shrink-0" aria-hidden />
}

/** Preserve the current org surface while a lazy destination chunk resolves.
 * Modified/new-tab clicks retain normal anchor behavior. */
function OrgNavLink(props: ComponentProps<typeof NavLink>) {
  const navigate = useNavigate()
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    props.onClick?.(event)
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      props.reloadDocument
    ) return
    event.preventDefault()
    startTransition(() => navigate(props.to, { replace: props.replace, state: props.state }))
  }
  return <NavLink {...props} onClick={handleClick} />
}

/**
 * Memoized (AQU-2654). Its navigation entries come from the
 * org context, the router and its own permission reads. Every org page hands
 * `<OrgSidebar />` to its AppShell from its own render, so without this each
 * state change of the PAGE — a portfolio landing, a plan read, a letter typed
 * in a filter — re-rendered the switcher and every nav link too (7 times to
 * open a project overview). Context and router updates still reach it.
 */
export const OrgSidebar = memo(function OrgSidebar({ loading = false }: { loading?: boolean }) {
  const t = useT()
  const {
    activeOrg,
    activeOrgId,
    activeGuestOrg,
    isAllOrgs,
    isLoading: orgsLoading,
    accessibleProjectsLoading,
    lookedUpOrg,
  } = useActiveOrg()
  const { pathname } = useLocation()
  // AQU-790: in a guest org the caller has project-level access only — no org
  // membership. Member-scoped nav (Teams, Assigned, Members, Archived,
  // Settings) is hidden so nothing links into an org they can't operate on
  // (previously these rendered for the caller's *owned* active org and silently
  // switched context on click).
  const isGuestOrg = activeGuestOrg != null
  const isMemberOrg = !isAllOrgs && activeOrgId != null && !isGuestOrg
  const isAdmin = isMemberOrg && (activeOrg?.role.level ?? 0) >= 600
  // AQU-485: Members is a roster-visibility surface, not a generic admin
  // tool. Follow rosterViewMinRole so a below-floor maintainer does not see
  // the nav item, and a lowered floor can surface it for contributors.
  // The authenticated org directory already proves an owner meets both
  // floors. Other members need the policy before choosing a People link.
  const isOwner = isMemberOrg && activeOrg?.role.level === ROLE.OWNER
  const needsPolicy = isMemberOrg && !isOwner
  // AQU-907: Data egress follows egressMinRole (OWNER default; an owner may
  // open it to lower roles), so it gates independently of the admin block —
  // a below-admin role the org opened the surface to still gets the entry.
  const { canViewRoster, canEgress, hasFetched: settingsFetched } = useOrgSettings(
    needsPolicy ? activeOrgId : null,
    activeOrg?.role?.level,
  )
  const { session } = useFrontierSession()
  // Platform-operator (site-wide admin) — separate axis from the org role.
  const { isAdmin: platformAdminNow, loading: platformAdminLoading } = usePlatformAdmin()
  // An org the caller does not belong to (a guest org, or a platform admin's
  // catalog row) is known later than a membership: the context keeps its id
  // back until the project directory is in, and a catalog row then waits on a
  // lookup for its role. Until then this sidebar cannot tell which entries the
  // org will have, so a check that happens to be in already (platform admin)
  // must not put its entry up alone, only to be pushed down by the rest.
  const routeOrgKey = parseOrgPath(pathname)?.orgKey
  const orgUnresolved =
    (activeOrgId == null && routeOrgKey != null && routeOrgKey !== ALL_ORGS_PARAM && accessibleProjectsLoading) ||
    (activeOrgId != null && isMemberOrg && activeOrg == null && lookedUpOrg(activeOrgId) === undefined)
  const navPending =
    orgsLoading || orgUnresolved || platformAdminLoading || (needsPolicy && !settingsFetched)

  // While the checks are out, paint what they said last time. With nothing
  // remembered (a cold start), hold the gated entries back and add them in one
  // step when every check is in: an entry that lands on its own pushes the ones
  // under it down a row.
  const memoryKey = `${session?.username ?? ""}:${isMemberOrg ? activeOrgId : "all"}`
  const membersNow = isMemberOrg && (isOwner || canViewRoster)
  const egressNow = isMemberOrg && (isOwner || canEgress)
  useEffect(() => {
    if (navPending) return
    settledNav.set(memoryKey, { members: membersNow, egress: egressNow, platformAdmin: platformAdminNow })
  }, [navPending, memoryKey, membersNow, egressNow, platformAdminNow])
  // Only the session's first sidebar types its entries in; see navReveal.
  const [reveal] = useState(() => !navReveal.done)
  useEffect(() => { navReveal.done = true }, [])
  // The memory is filed under the resolved org, so there is none to read yet.
  const remembered = navPending && !orgsLoading && !orgUnresolved ? settledNav.get(memoryKey) : undefined
  const gatedReady = !navPending || remembered != null
  const showMembersNav = gatedReady && isMemberOrg && (remembered ? remembered.members : membersNow)
  const showEgressNav = gatedReady && isMemberOrg && (remembered ? remembered.egress : egressNow)
  const isPlatformAdmin = gatedReady && (remembered ? remembered.platformAdmin : platformAdminNow)

  const portfolioHomeTo = isAllOrgs
    ? orgHomePath(ALL_ORGS_PARAM)
    : activeOrgId != null
      ? orgHomePath(activeOrgId)
      : orgHomePath(ALL_ORGS_PARAM)

  return (
    <div className="flex h-full min-w-0 flex-col gap-1 overflow-hidden p-2">
      <div data-tour="org-switcher">
        <OrgSwitcher />
      </div>
      <nav inert={loading} className="mt-2 flex flex-1 flex-col gap-0.5" data-reveal={reveal ? "" : undefined}>
        {/* Guest org: Projects table only. Member: Overview + Projects. */}
        {isGuestOrg && activeOrgId != null ? (
          <OrgNavLink
            to={orgProjectsPath(activeOrgId)}
            className={link}
            data-tour="nav-projects"
          >
            <NavIcon icon={NAV_PAGE_ICONS.projects} />
            {t("nav.projects")}
          </OrgNavLink>
        ) : isMemberOrg && activeOrgId != null ? (
          <>
            <OrgNavLink
              to={orgOverviewPath(activeOrgId)}
              end
              className={link}
              data-tour="nav-overview"
            >
              <NavIcon icon={NAV_PAGE_ICONS.overview} />
              {t("editor.navTitle.overview")}
            </OrgNavLink>
            <OrgNavLink
              to={orgProjectsPath(activeOrgId)}
              className={link}
              data-tour="nav-projects"
            >
              <NavIcon icon={NAV_PAGE_ICONS.projects} />
              {t("nav.projects")}
            </OrgNavLink>
            {isAdmin && (
              <OrgNavLink
                to={orgFilesPath(activeOrgId)}
                className={link}
                data-tour="nav-files"
              >
                <NavIcon icon={NAV_PAGE_ICONS.files} />
                {t("nav.dock.filesTab")}
              </OrgNavLink>
            )}
          </>
        ) : (
          // All organizations: single portfolio home (OrgHome). There is no
          // separate /projects tool under `/orgs/all`, so label it Overview —
          // matching member-org Overview, not the Teams-style Projects table.
          <OrgNavLink
            to={portfolioHomeTo}
            end
            className={link}
            data-tour="nav-overview"
          >
            <NavIcon icon={NAV_PAGE_ICONS.overview} />
            {t("editor.navTitle.overview")}
          </OrgNavLink>
        )}
        {/* AQU-2458: "Assigned to me" lists only the caller's OWN open
            assignments, so unlike the member-scoped nav above it is not a
            window into an org the caller cannot operate on — it is the only
            cross-project view of their own work. A project-only member (a
            guest org, no org membership) is exactly the person who needs it:
            without it a translator handed work in one shared project has no
            list of what they owe anywhere. So this one entry is shown for a
            guest org too, narrowing AQU-790's blanket hide. */}
        {!isAllOrgs && activeOrgId != null && (
          <OrgNavLink to={orgPath(activeOrgId, "/assigned")} className={link} data-tour="nav-assigned">
            <NavIcon icon={NAV_PAGE_ICONS.assigned} />
            {t("editor.navTitle.assignedToMe")}
          </OrgNavLink>
        )}
        {/* AQU-1958: comments across the org's projects. Maintainer+, the
            same floor the page itself applies — editorial leads review
            feedback across projects, contributors work inside one. */}
        {isAdmin && activeOrgId != null && (
          <OrgNavLink to={orgPath(activeOrgId, "/comments")} className={link}>
            <NavIcon icon={MessageSquare} />
            {t("comments.org.title")}
          </OrgNavLink>
        )}
        {gatedReady && isMemberOrg && activeOrgId != null && (showMembersNav || isAdmin) && (
          <div className="my-1 border-t" />
        )}
        {/* AQU-1352 §3.6: the one page for people, folders and access; the org's roster gate. */}
        {showMembersNav && activeOrgId != null && (
          <OrgNavLink to={orgPath(activeOrgId, "/access")} className={link}>
            <NavIcon icon={KeyRound} />
            {t("org.access.page.title")}
          </OrgNavLink>
        )}
        {/* AQU-1072: owners and maintainers. Platform operators resolve as owner.
            AQU-2324: the audit is the People lens now, so this entry only shows
            when People & access above does not (a roster floor raised above
            this admin) — one door, never two to the same page. */}
        {gatedReady && activeOrgId != null && !showMembersNav && (isAdmin || (isMemberOrg && isPlatformAdmin)) && (
          <OrgNavLink to={orgPath(activeOrgId, "/access?lens=people")} className={link}>
            <NavIcon icon={ScrollText} />
            {t("org.accessAudit.title")}
          </OrgNavLink>
        )}
        {gatedReady && isAdmin && activeOrgId != null && (
          <OrgNavLink to={orgPath(activeOrgId, "/archived")} className={link}>
            <NavIcon icon={NAV_PAGE_ICONS.archived} />
            {t("editor.navTitle.archivedProjects")}
          </OrgNavLink>
        )}
        {showEgressNav && activeOrgId != null && (
          <OrgNavLink to={orgPath(activeOrgId, "/egress")} className={link}>
            <NavIcon icon={NAV_PAGE_ICONS.egress} />
            {t("org.egress.title")}
          </OrgNavLink>
        )}
        {gatedReady && isAdmin && activeOrgId != null && (
          <OrgNavLink
            to={orgPath(activeOrgId, "/settings")}
            className={link}
            data-tour="nav-settings"
            // AQU-1338: a project view also carries a link labelled
            // "Settings", so this one is named for where it goes. AQU-2261:
            // it says so on screen too, in the word list's one form.
          >
            <NavIcon icon={NAV_PAGE_ICONS.settings} />
            {t("editor.navTitle.organizationSettings")}
          </OrgNavLink>
        )}
        {isPlatformAdmin && <>
          {!isAllOrgs && <div className="my-1 border-t" data-testid="platform-admin-nav-separator" />}
          <OrgNavLink to="/admin" className={link}>
            <NavIcon icon={NAV_PAGE_ICONS.admin} />
            {t("org.orgSidebar.admin")}
          </OrgNavLink>
        </>}
        {!gatedReady && (
          <div className="flex h-8 items-center px-2" data-testid="org-sidebar-pending" aria-hidden="true">
            <LoadingCursor plain />
          </div>
        )}
      </nav>
      <div inert={loading} className="mt-auto pt-2" data-tour="account-switcher">
        <div className="min-w-0">
          <AccountSwitcher variant="sidebar" />
        </div>
      </div>
    </div>
  )
})
