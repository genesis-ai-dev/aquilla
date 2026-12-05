import { useCallback, useEffect, useRef, useState } from "react"
import { FRONTIER_API_URL } from "@/lib/sync/sync-token"
import { notifySessionExpiredIfCurrent } from "@/lib/frontier/session-expiry"
import { UserError, toUserFacingError } from "@/lib/errors/user-error"
import type { OrgCommentsProject } from "@/lib/comments/org-comments"
import type { CommentRecord } from "@/lib/sync/comments-read-types"

export interface UseOrgCommentsOptions {
  /** Org to read. Null (no active member org, or below the role floor) loads nothing. */
  orgId: number | null
  /** Session JWT; null until the session loads. */
  jwt: string | null
}

export interface UseOrgComments {
  comments: CommentRecord[]
  projects: OrgCommentsProject[]
  isLoading: boolean
  /** Display names of projects whose comments could not be read this pass. */
  failedProjects: string[]
  /** Set only when the project list itself failed — nothing could be loaded. */
  error: string | null
  refresh: () => Promise<void>
}

interface Page {
  comments: CommentRecord[]
  projects: OrgCommentsProject[]
  failedProjects: string[]
  nextCursor: string | null
}

export function useOrgComments({ orgId, jwt }: UseOrgCommentsOptions): UseOrgComments {
  const [comments, setComments] = useState<CommentRecord[]>([])
  const [projects, setProjects] = useState<OrgCommentsProject[]>([])
  const [failedProjects, setFailedProjects] = useState<string[]>([])
  const [isLoading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const aliveRef = useRef(true)
  const requestRef = useRef(0)

  // Reset on each effect run — a cleanup-only flip would stay false forever
  // under StrictMode's double-mount (same rationale as useAccessibleProjects).
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  const refresh = useCallback(async () => {
    const request = ++requestRef.current
    const isCurrent = () => aliveRef.current && requestRef.current === request
    if (orgId == null || !jwt) {
      setComments([])
      setProjects([])
      setFailedProjects([])
      setError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const collected: CommentRecord[] = []
      const projects = new Map<string, OrgCommentsProject>()
      let cursor: string | null = null
      do {
        const query: string = cursor ? "?" + new URLSearchParams({ cursor }) : ""
        const response = await fetch(FRONTIER_API_URL + "/api/v2/orgs/" + orgId + "/comments" + query, {
          headers: { Authorization: "Bearer " + jwt },
        })
        if (!isCurrent()) return
        if (!response.ok) {
          if (response.status === 401) void notifySessionExpiredIfCurrent(jwt)
          throw new UserError(response.status, await response.text(), "project")
        }
        const page: Page = await response.json()
        if (!isCurrent()) return
        for (const project of page.projects) {
          const files = new Map((projects.get(project.id)?.files ?? []).map(f => [f.id, f]))
          for (const file of project.files) files.set(file.id, file)
          projects.set(project.id, { ...project, files: [...files.values()] })
        }
        collected.push(...page.comments)
        setComments([...collected])
        setProjects([...projects.values()])
        setFailedProjects(page.failedProjects)
        cursor = page.nextCursor
      } while (cursor)
    } catch (caught) {
      if (!isCurrent()) return
      setComments([])
      setProjects([])
      setFailedProjects([])
      setError(toUserFacingError(caught, "project").message)
    } finally {
      if (isCurrent()) setLoading(false)
    }
  }, [orgId, jwt])

  useEffect(() => { void refresh() }, [refresh])

  return { comments, projects, isLoading, failedProjects, error, refresh }
}
