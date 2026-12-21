/**
 * AD-3 thin client hook for `GET /api/v2/orgs/:orgId/files`, keyed by the
 * `orgId` it loaded for so switching organizations never shows stale rows.
 */
import { useCallback, useEffect, useState } from "react"
import type { OrgFilesPayload } from "../../shared/org-files"
import { fetchOrgFiles } from "@/components/org/files/org-files-api"
import { useActiveOrg } from "@/context/OrgContext"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { UserError } from "@/lib/errors/user-error"

type LoadState =
  | { status: "loading" }
  | { status: "ready"; data: OrgFilesPayload }
  | { status: "forbidden" }
  | { status: "error" }

type KeyedState = { orgId: number | null; state: LoadState }
const LOADING: LoadState = { status: "loading" }

export type OrgFilesState =
  | { status: "loading" }
  | { status: "forbidden" }
  | { status: "error"; reload: () => void }
  | {
      status: "ready"
      data: OrgFilesPayload
      orgId: number
      jwt: string
      setPayload: (updater: (prev: OrgFilesPayload) => OrgFilesPayload) => void
      reload: () => void
    }

export function useOrgFiles(options: { includeArchived?: boolean } = {}): OrgFilesState {
  const includeArchived = Boolean(options.includeArchived)
  const { activeOrgId } = useActiveOrg()
  const { session } = useFrontierSession()
  const jwt = session?.jwt ?? null
  const [loaded, setLoaded] = useState<KeyedState>({ orgId: null, state: LOADING })
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((v) => v + 1), [])

  useEffect(() => {
    if (!jwt || activeOrgId == null) return
    let cancelled = false
    fetchOrgFiles(jwt, activeOrgId, { includeArchived }).then(
      (data) => {
        if (!cancelled) {
          setLoaded({ orgId: activeOrgId, state: { status: "ready", data } })
        }
      },
      (err: unknown) => {
        if (cancelled) return
        const isForbidden = err instanceof UserError && err.status === 403
        setLoaded({
          orgId: activeOrgId,
          state: { status: isForbidden ? "forbidden" : "error" },
        })
      },
    )
    return () => {
      cancelled = true
    }
  }, [jwt, activeOrgId, includeArchived, version])

  const setPayload = useCallback(
    (updater: (prev: OrgFilesPayload) => OrgFilesPayload) => {
      if (activeOrgId == null) return
      setLoaded((prev) => {
        if (prev.orgId !== activeOrgId || prev.state.status !== "ready") return prev
        return {
          orgId: activeOrgId,
          state: { status: "ready", data: updater(prev.state.data) },
        }
      })
    },
    [activeOrgId],
  )

  const state: LoadState =
    jwt && activeOrgId != null && loaded.orgId === activeOrgId ? loaded.state : LOADING

  if (state.status === "loading") return { status: "loading" }
  if (state.status === "forbidden") return { status: "forbidden" }
  if (state.status === "error") return { status: "error", reload }
  if (!jwt || activeOrgId == null) return { status: "loading" }

  return {
    status: "ready",
    data: state.data,
    orgId: activeOrgId,
    jwt,
    setPayload,
    reload,
  }
}
