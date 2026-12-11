import { Navigate } from "react-router-dom"
import { useT } from "@/lib/i18n/I18nProvider"
import { OrgShellLoadingTemplate } from "./OrgShellLoadingTemplate"
import { useActiveOrg } from "@/context/OrgContext"

/**
 * Index element for `/orgs/:orgId`.
 * - Guest org → redirect to `/projects` (same table as a member org)
 * - Member org → redirect to `/overview` (stats + rollups)
 * - Desktop, offline → `/projects` (the downloaded projects)
 *
 * A redirect draws nothing for the frame it takes, which blanked the screen
 * between the gate's loader and the destination's. Each branch keeps the org
 * shell on screen while it hands over.
 */
export function OrgHomeRoute() {
  const t = useT()
  const { activeGuestOrg, activeOrg, accessibleProjectsLoading, offline } = useActiveOrg()
  const shell = (
    <OrgShellLoadingTemplate label={t("org.routeGate.loading")} testId="org-home-route-loading" />
  )
  // Desktop, offline: Overview is server-only; Projects lists what's downloaded.
  if (offline) return <>{shell}<Navigate to="projects" replace /></>
  if (activeGuestOrg) return <>{shell}<Navigate to="projects" replace /></>
  if (activeOrg) return <>{shell}<Navigate to="overview" replace /></>
  // Not a membership. Wait for the project directory — this id may still
  // resolve as a guest org. OrgRouteGate usually holds the outlet until then;
  // keep the same wait here so a first paint cannot bounce guests to Overview.
  if (accessibleProjectsLoading) return shell
  return <>{shell}<Navigate to="overview" replace /></>
}
