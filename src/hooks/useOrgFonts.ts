/**
 * AD-3 thin client hook for `GET /api/v2/orgs/:orgId/fonts`, keyed by the
 * organization it loaded for so switching organizations never shows another
 * one's fonts.
 */
import { useCallback, useEffect, useState } from "react"
import type { OrgFontsPayload } from "../../shared/org-fonts"
import { UserError } from "@/lib/errors/user-error"
import { fetchOrgFonts } from "@/lib/org-fonts/api"

type LoadState =
  | { status: "loading" }
  | { status: "ready"; data: OrgFontsPayload }
  | { status: "forbidden" | "error" }

const LOADING: LoadState = { status: "loading" }

export type OrgFontsState =
  | { status: "loading" | "forbidden" | "error" }
  | {
      status: "ready"
      data: OrgFontsPayload
      setPayload: (updater: (prev: OrgFontsPayload) => OrgFontsPayload) => void
    }

export function useOrgFonts(orgId: number | null, jwt: string | null): OrgFontsState {
  const [loaded, setLoaded] = useState<{ orgId: number | null; state: LoadState }>({ orgId: null, state: LOADING })

  useEffect(() => {
    if (!jwt || orgId == null) return
    let cancelled = false
    fetchOrgFonts(jwt, orgId).then(
      (data) => {
        if (!cancelled) setLoaded({ orgId, state: { status: "ready", data } })
      },
      (error: unknown) => {
        if (cancelled) return
        const forbidden = error instanceof UserError && error.status === 403
        setLoaded({ orgId, state: { status: forbidden ? "forbidden" : "error" } })
      },
    )
    return () => {
      cancelled = true
    }
  }, [jwt, orgId])

  const setPayload = useCallback(
    (updater: (prev: OrgFontsPayload) => OrgFontsPayload) => {
      setLoaded((prev) =>
        prev.orgId === orgId && prev.state.status === "ready"
          ? { orgId, state: { status: "ready", data: updater(prev.state.data) } }
          : prev,
      )
    },
    [orgId],
  )

  const state = jwt && orgId != null && loaded.orgId === orgId ? loaded.state : LOADING
  return state.status === "ready" ? { status: "ready", data: state.data, setPayload } : { status: state.status }
}
