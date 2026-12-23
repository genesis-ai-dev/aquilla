import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useActiveOrg } from "@/context/OrgContext"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import {
  getOrgPortfolioSummary,
  translatedPct,
  validatedPct,
  audioPct,
  deadlineStatus,
  attentionRank,
  type PortfolioProject,
} from "@/lib/frontier/portfolio"
import { readOrgPortfolioSeed } from "@/lib/frontier/portfolio-seed"
import { portfolioActivityStatus, portfolioAttentionReasons } from "@/lib/project-status"
import { UserError } from "@/lib/errors/user-error"
import { notifySessionExpiredIfCurrent } from "@/lib/frontier/session-expiry"
import { withOptimisticLane } from "@/components/org/project-lanes"
import { useRereadWhenSettingsMayHaveMoved } from "@/hooks/useRereadWhenSettingsMayHaveMoved"
import { compareNames } from "@/lib/i18n/format"
import { useI18n } from "@/lib/i18n/I18nProvider"

export type PortfolioProjectRow = PortfolioProject & {
  orgId?: number
  orgName?: string | null
}

export type StatusFilter = "all" | "stalled" | "attention" | "overdue" | "shared"

export type AttentionRow = {
  project: PortfolioProjectRow
  score: number
  reasons: ReturnType<typeof portfolioAttentionReasons>
}

/**
 * Single-org portfolio load + derived rollups for Overview and Projects pages.
 * All-orgs portfolio stays in OrgHome (multi-org fetch).
 *
 * `orgSettingsVersion` is the org's settings version from the page's own
 * useOrgSettings, so a changed org default re-reads the numbers (AQU-1913).
 */
export function useOrgPortfolio(
  orgId: number | null,
  orgName?: string | null,
  options: { orgSettingsVersion?: number | null } = {},
) {
  const { locale } = useI18n()
  const { session, loading: sessionLoading } = useFrontierSession()
  const {
    accessibleProjects,
    accessibleProjectsLoading,
    refreshAccessibleProjects,
  } = useActiveOrg()
  const jwt = session?.jwt ?? null

  // Overview and Projects each mount this hook, and a project's own overview
  // sits between visits to either: start from the org's last answer in this
  // tab and replace it when the read below lands, rather than from nothing.
  const [seed] = useState(() => readOrgPortfolioSeed(jwt, orgId))
  const [projects, setProjects] = useState<PortfolioProjectRow[]>(() =>
    seed && orgId != null
      ? seed.projects.map((project) => ({ ...project, orgId, orgName: orgName ?? "Workspace" }))
      : [],
  )
  // AQU-1071: distinct active target languages across the org, counted
  // server-side on the same rule billing bills on (see getOrgPortfolioSummary).
  const [activeLanguageCount, setActiveLanguageCount] = useState(seed?.activeLanguageCount ?? 0)
  const [resolvedScopeKey, setResolvedScopeKey] = useState<string | null>(
    seed && jwt && orgId != null ? `org:${orgId}` : null,
  )
  // The scope the seed was last consulted for. Once per scope: a refresh of
  // the same org must not repaint an older answer over what is on screen.
  const seededScopeRef = useRef<string | null>(seed && jwt && orgId != null ? `org:${orgId}` : null)
  const [error, setError] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)

  const portfolioScopeKey = jwt && orgId != null ? `org:${orgId}` : null

  const handleLaneAdded = useCallback((projectId: string, lane: string) => {
    setProjects((prev) =>
      prev.map((p) => (p.id === projectId ? withOptimisticLane(p, lane) : p)),
    )
  }, [])

  const bumpRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1)
  }, [])

  useEffect(() => {
    if (!jwt || orgId == null) {
      setProjects([])
      setActiveLanguageCount(0)
      setResolvedScopeKey(null)
      return
    }
    let cancelled = false
    setError(null)
    // An org switch keeps this hook mounted: paint the new org's last answer.
    if (seededScopeRef.current !== portfolioScopeKey) {
      seededScopeRef.current = portfolioScopeKey
      const switched = readOrgPortfolioSeed(jwt, orgId)
      if (switched) {
        setProjects(switched.projects.map((project) => ({ ...project, orgId, orgName: orgName ?? "Workspace" })))
        setActiveLanguageCount(switched.activeLanguageCount)
        setResolvedScopeKey(portfolioScopeKey)
      }
    }
    getOrgPortfolioSummary(jwt, orgId)
      .then(({ projects: list, activeLanguageCount: languages }) => {
        if (!cancelled) {
          setProjects(
            list.map((project) => ({
              ...project,
              orgId,
              orgName: orgName ?? "Workspace",
            })),
          )
          setActiveLanguageCount(languages)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          if (err instanceof UserError && err.category === "session-expired") {
            // Guarded: a 401 from a JWT that re-login has since replaced must
            // not re-raise the banner (see lib/frontier/session-expiry.ts).
            void notifySessionExpiredIfCurrent(jwt)
          }
          setError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (!cancelled) setResolvedScopeKey(portfolioScopeKey)
      })
    return () => {
      cancelled = true
    }
  }, [jwt, orgId, orgName, portfolioScopeKey, refreshTick])

  // AQU-1913: a setting someone else changed (headings counted, validations
  // needed) moves every percentage here; re-read on return to the tab and
  // when the org's settings version moves, rather than at the next reload.
  useRereadWhenSettingsMayHaveMoved(bumpRefresh, {
    enabled: jwt != null && orgId != null,
    orgId,
    orgSettingsVersion: options.orgSettingsVersion,
  })

  // Freeze "now" per portfolio resolve so sort keys stay stable while viewing.
  const now = useMemo(() => Date.now(), [resolvedScopeKey, refreshTick])

  const pmByProjectId = useMemo(
    () => new Map(accessibleProjects.map((project) => [project.id, project.pm ?? null])),
    [accessibleProjects],
  )
  const projectsWithPm: PortfolioProjectRow[] = useMemo(
    () =>
      projects.map((project) =>
        pmByProjectId.has(project.id)
          ? { ...project, pm: pmByProjectId.get(project.id) ?? null }
          : project,
      ),
    [projects, pmByProjectId],
  )

  const roleByProjectId = useMemo(
    () => new Map(accessibleProjects.map((project) => [project.id, project.role])),
    [accessibleProjects],
  )
  const filesByProjectId = useMemo(
    () =>
      new Map(
        accessibleProjects.map((project) => [
          project.id,
          (project.files ?? []).map((f) => ({ id: f.id, name: f.name })),
        ]),
      ),
    [accessibleProjects],
  )

  const avgTranslatedPct =
    projects.length > 0
      ? projects.reduce((sum, p) => sum + translatedPct(p), 0) / projects.length
      : 0
  const avgValidatedPct =
    projects.length > 0
      ? projects.reduce((sum, p) => sum + validatedPct(p), 0) / projects.length
      : 0
  const avgAudioPct =
    projects.length > 0
      ? projects.reduce((sum, p) => sum + audioPct(p), 0) / projects.length
      : 0
  const stalledCount = projects.filter((p) => portfolioActivityStatus(p, now) === "stalled").length
  const overdueCount = projects.filter((p) => deadlineStatus(p, now) === "overdue").length

  const attentionProjects = useMemo((): AttentionRow[] => {
    return projectsWithPm
      .map((project) => {
        const reasons = portfolioAttentionReasons(project, now)
        return {
          project,
          reasons,
          score: attentionRank(project, now),
        }
      })
      .filter((row) => row.reasons.length > 0)
      .sort((a, b) => b.score - a.score || compareNames(a.project.name, b.project.name, locale))
  }, [projectsWithPm, now, locale])

  const filterByStatus = useCallback(
    (status: StatusFilter, list: PortfolioProjectRow[] = projectsWithPm) => {
      return list.filter((p) => {
        switch (status) {
          case "stalled":
            return portfolioActivityStatus(p, now) === "stalled"
          case "attention":
            return portfolioAttentionReasons(p, now).length > 0
          case "overdue":
            return deadlineStatus(p, now) === "overdue"
          case "shared":
            return false
          default:
            return true
        }
      })
    },
    [projectsWithPm, now],
  )

  const isLoading =
    sessionLoading ||
    accessibleProjectsLoading ||
    (jwt != null && portfolioScopeKey != null && resolvedScopeKey !== portfolioScopeKey)

  return {
    jwt,
    session,
    sessionLoading,
    projects: projectsWithPm,
    error,
    isLoading,
    now,
    avgTranslatedPct,
    avgValidatedPct,
    avgAudioPct,
    activeLanguageCount,
    stalledCount,
    overdueCount,
    attentionProjects,
    roleByProjectId,
    filesByProjectId,
    handleLaneAdded,
    bumpRefresh,
    refreshAccessibleProjects,
    filterByStatus,
  }
}
