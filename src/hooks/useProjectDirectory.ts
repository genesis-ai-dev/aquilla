import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useDebouncedValue } from "@/hooks/useDebouncedValue"
import {
  getPortfolioPage,
  getPortfoliosPage,
  PORTFOLIO_PAGE_SIZE,
  type PortfolioProject,
} from "@/lib/frontier/portfolio"
import { readDirectoryPageSeed, rememberDirectoryPage } from "@/lib/frontier/portfolio-seed"

export const PROJECT_DIRECTORY_SEARCH_DEBOUNCE_MS = 200

export type DirectoryProject = PortfolioProject & {
  orgName?: string
  orgId?: number
}

/**
 * Paged project directory for org / all-orgs tables. Search hits the server
 * (debounced); scroll calls `loadMore` with the keyset cursor.
 */
export function useProjectDirectory(opts: {
  jwt: string | null
  enabled: boolean
  query: string
  orgIds: number[]
  adminSearch?: boolean
  /** Wait for the current server read before showing rows on this surface. */
  requireFreshPage?: boolean
  refreshKey?: number
}): {
  projects: DirectoryProject[]
  loading: boolean
  /** True while the typed query is debouncing or a directory page is in flight. */
  searching: boolean
  loadingMore: boolean
  error: string | null
  hasMore: boolean
  loadMore: () => void
} {
  const { jwt, enabled, query, orgIds, requireFreshPage = false, refreshKey = 0 } = opts
  const orgKey = useMemo(
    () => [...new Set(orgIds)].filter((id) => Number.isInteger(id) && id > 0).sort((a, b) => a - b).join(","),
    [orgIds],
  )
  const scopedIds = useMemo(
    () => (orgKey ? orgKey.split(",").map((id) => Number(id)) : []),
    [orgKey],
  )
  const debouncedQuery = useDebouncedValue(query, PROJECT_DIRECTORY_SEARCH_DEBOUNCE_MS)
  const adminSearch = Boolean(opts.adminSearch && debouncedQuery.trim())
  const fetchKey = `${enabled}:${adminSearch}:${jwt}:${orgKey}:${debouncedQuery}:${refreshKey}`
  // The unfiltered first page this tab last saw for these orgs: coming back
  // from a project paints the list at once and replaces it when the read lands.
  const seedKey = enabled && jwt && orgKey && debouncedQuery.trim() === "" ? `${jwt}:${orgKey}` : null
  const [seed] = useState(() => (seedKey && !requireFreshPage ? readDirectoryPageSeed(jwt, orgKey) : null))
  const [projects, setProjects] = useState<DirectoryProject[]>(() => seed?.projects ?? [])
  const [settledKey, setSettledKey] = useState<string | null>(seed ? fetchKey : null)
  // Once per scope: a refresh of the same list must not repaint an older page.
  const seededKeyRef = useRef<string | null>(seed ? seedKey : null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(seed?.nextCursor ?? null)
  const requestIdRef = useRef(0)
  const nextCursorRef = useRef<string | null>(null)
  const loadingMoreRef = useRef(false)
  nextCursorRef.current = nextCursor
  const needsFetch = Boolean(enabled && jwt && (scopedIds.length > 0 || adminSearch))
  const loading = needsFetch && settledKey !== fetchKey

  useLayoutEffect(() => {
    if (!enabled || !jwt || (!adminSearch && scopedIds.length === 0)) {
      setProjects([])
      setNextCursor(null)
      setError(null)
      setSettledKey(fetchKey)
      setLoadingMore(false)
      return
    }

    const controller = new AbortController()
    const requestId = ++requestIdRef.current
    setError(null)
    setLoadingMore(false)
    loadingMoreRef.current = false
    // An org switch keeps this hook mounted: paint the new scope's last page.
    if (!requireFreshPage && seedKey && seededKeyRef.current !== seedKey) {
      const switched = readDirectoryPageSeed(jwt, orgKey)
      if (switched) {
        setProjects(switched.projects)
        setNextCursor(switched.nextCursor)
        setSettledKey(fetchKey)
      }
    }
    seededKeyRef.current = seedKey

    void (async () => {
      try {
        const page = await fetchDirectoryPage(jwt, scopedIds, {
          adminSearch,
          q: debouncedQuery,
          signal: controller.signal,
        })
        if (requestIdRef.current !== requestId) return
        if (seedKey) rememberDirectoryPage(jwt, orgKey, page)
        setProjects(page.projects)
        setNextCursor(page.nextCursor)
        setSettledKey(fetchKey)
      } catch (e) {
        if (controller.signal.aborted) return
        if (requestIdRef.current !== requestId) return
        setProjects([])
        setNextCursor(null)
        setError(e instanceof Error ? e.message : String(e))
        setSettledKey(fetchKey)
      }
    })()

    return () => {
      controller.abort()
    }
  }, [adminSearch, enabled, jwt, scopedIds, debouncedQuery, refreshKey, fetchKey, seedKey, orgKey, requireFreshPage])

  const loadMore = useCallback(() => {
    if (!enabled || !jwt || (!adminSearch && scopedIds.length === 0)) return
    const cursor = nextCursorRef.current
    if (!cursor || loadingMoreRef.current) return
    loadingMoreRef.current = true
    setLoadingMore(true)
    const requestId = requestIdRef.current
    void (async () => {
      try {
        const page = await fetchDirectoryPage(jwt, scopedIds, {
          adminSearch,
          q: debouncedQuery,
          cursor,
        })
        if (requestIdRef.current !== requestId) return
        setProjects((prev) => mergeProjects(prev, page.projects))
        setNextCursor(page.nextCursor)
      } catch (e) {
        if (requestIdRef.current !== requestId) return
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (requestIdRef.current === requestId) {
          loadingMoreRef.current = false
          setLoadingMore(false)
        }
      }
    })()
  }, [adminSearch, enabled, jwt, scopedIds, debouncedQuery])

  return {
    projects,
    loading,
    searching: needsFetch && (query !== debouncedQuery || loading),
    loadingMore,
    error,
    hasMore: nextCursor != null,
    loadMore,
  }
}

function fetchDirectoryPage(
  jwt: string,
  orgIds: number[],
  opts: { adminSearch: boolean; q: string; cursor?: string | null; signal?: AbortSignal },
) {
  const pageOpts = {
    ...(opts.adminSearch ? { adminSearch: true } : {}),
    q: opts.q,
    limit: PORTFOLIO_PAGE_SIZE,
    cursor: opts.cursor,
    signal: opts.signal,
  }
  if (!opts.adminSearch && orgIds.length === 1) {
    return getPortfolioPage(jwt, orgIds[0], pageOpts)
  }
  return getPortfoliosPage(jwt, orgIds, pageOpts)
}

function mergeProjects(
  prev: DirectoryProject[],
  incoming: DirectoryProject[],
): DirectoryProject[] {
  if (incoming.length === 0) return prev
  const seen = new Set(prev.map((p) => p.id))
  const extra = incoming.filter((p) => !seen.has(p.id))
  return extra.length === 0 ? prev : [...prev, ...extra]
}
