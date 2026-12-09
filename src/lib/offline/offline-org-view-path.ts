import { ALL_ORGS_PARAM, orgProjectsPath, parseOrgPath } from "@/lib/navigation/org-paths"

/**
 * Where a guarded route shows the downloaded projects offline: the route
 * itself for the org home/overview/projects pages and the landing routes that
 * lead to them, its org's projects page for any other `/orgs/:id/` page, and
 * null for routes with no offline view (sign-in is all they can offer).
 */
export function offlineOrgViewPath(pathname: string): string | null {
  if (pathname === "/" || pathname === "/app" || pathname === "/orgs") return pathname
  const parsed = parseOrgPath(pathname)
  if (!parsed) return null
  const rest = parsed.rest.replace(/\/$/, "")
  if (parsed.orgKey === ALL_ORGS_PARAM) return rest === "" ? pathname : null
  if (rest === "" || rest === "/overview" || rest === "/projects") return pathname
  return orgProjectsPath(parsed.orgKey)
}
