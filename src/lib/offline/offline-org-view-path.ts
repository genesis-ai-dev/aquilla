import { ALL_ORGS_PARAM, orgProjectsPath, parseOrgPath, resumeOrgPath } from "@/lib/navigation/org-paths"

/**
 * Where a guarded route shows the downloaded projects offline: the route
 * itself for the org home/overview/projects pages, the org page `/` would
 * resume to for the landing routes, its org's projects page for any other
 * `/orgs/:id/` page, and null for routes with no offline view (sign-in is all
 * they can offer).
 *
 * The landing routes `/` and `/app` are not views themselves: AppEntry shows a
 * loader for an expired session and never resumes, so holding on them would
 * leave an offline launch on that loader until the connection returns.
 */
export function offlineOrgViewPath(pathname: string): string | null {
  if (pathname === "/" || pathname === "/app") return resumeOrgPath()
  if (pathname === "/orgs") return pathname
  const parsed = parseOrgPath(pathname)
  if (!parsed) return null
  const rest = parsed.rest.replace(/\/$/, "")
  if (parsed.orgKey === ALL_ORGS_PARAM) return rest === "" ? pathname : null
  if (rest === "" || rest === "/overview" || rest === "/projects") return pathname
  return orgProjectsPath(parsed.orgKey)
}
