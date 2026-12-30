// Phase 2c-β: thin client (AD-3 v1) — fetch ProjectRecord from auth-worker
// on demand, with no IDB cache fallback.
//
// Pre-Phase 2c the hook hydrated the local IDB record first and then merged
// the server response on top. AD-3 v1's contract is "reads on demand";
// local caching is a v2 progressive-caching concern. v1 thin client: a
// cache miss surfaces as `isError`, and the dashboard / workspace render
// their "not yet" states from there.
//
// `project_settings` (the synced subset — sourceLanguage, targetLanguage,
// systemPrompt, rules, healthSettings, validation counts) continues to
// overlay on top of the server-side ProjectRecord; that's the canonical
// path for those keys.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ProjectRecord } from "@/lib/parsers/types"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { minimalProjectRecord } from "@/lib/sync/cloud-projects"
import { resolveProjectForRead, whenOfflineStoreOpen } from "@/lib/sync/project-resolve"
import { notifySessionExpiredIfCurrent } from "@/lib/frontier/session-expiry"
import { useProjectSettings } from "@/hooks/useProjectSettings"
import { overlaySettings } from "@/hooks/project-settings-overlay"
import { getProject, subscribeProjectRecords } from "@/lib/store/project-index"
import { readListedProject, readResolvedProjectSeed, rememberResolvedProject } from "@/lib/sync/project-record-seed"
import { subscribeProjectRecordChanged } from "@/lib/sync/project-record-changed"
import { clearProjectTargetLanes, setProjectTargetLanes } from "@/lib/sync/project-target-lanes"

/**
 * The settings each browser keeps for itself, only in its own copy of the
 * project and never on the server: Audio loading, Git auto-sync and Health.
 * (AQU-2331) A cloud project's record comes from the server, which never has
 * them, so this browser's copy is their only home: the record takes each one
 * from it, and goes without one the copy no longer has (put back to its
 * default), rather than keeping a value from an earlier read.
 */
const DEVICE_ONLY_KEYS = ["audioMediaStrategy", "syncSettings", "decaySettings", "defaultPromptNudgeDismissedAt"] as const

/**
 * Overlay the DEVICE-LOCAL fields (the ones that live only on the IDB record,
 * never on the server) onto a record. Returns the input by reference when the
 * local copy carries nothing new: the workspace stamps this IDB record on
 * every sync-token round-trip (syncRole, file metadata), and each of those
 * writes notifies the subscription below — an equal-but-new object would
 * re-render every consumer of `project` for nothing.
 */
function applyDeviceLocalSettings(
  record: ProjectRecord,
  local: ProjectRecord | undefined,
): ProjectRecord {
  if (!local) return record
  const next: ProjectRecord = {
    ...record,
    ...(local.completionSettings ? { completionSettings: local.completionSettings } : {}),
    ...(local.experimentalFlags ? { experimentalFlags: local.experimentalFlags } : {}),
    ...(local.aiProviderChosen !== undefined ? { aiProviderChosen: local.aiProviderChosen } : {}),
  }
  // AQU-2331: before, only the three above were laid over the server's copy,
  // so on a cloud project these showed their default again after a reload (in
  // Project settings, and to the editor: Audio loading never reached it).
  for (const key of DEVICE_ONLY_KEYS) {
    if (local[key] !== undefined) (next as unknown as Record<string, unknown>)[key] = local[key]
    else delete next[key]
  }
  const same = (key: keyof ProjectRecord) => JSON.stringify(record[key] ?? null) === JSON.stringify(next[key] ?? null)
  const unchanged =
    same("completionSettings") &&
    same("experimentalFlags") &&
    record.aiProviderChosen === next.aiProviderChosen &&
    DEVICE_ONLY_KEYS.every(same)
  return unchanged ? record : next
}

async function overlayDeviceLocalSettings(record: ProjectRecord): Promise<ProjectRecord> {
  let local: ProjectRecord | undefined
  try {
    local = await getProject(record.id)
  } catch (err) {
    console.warn("[useProject] failed to read device-local project cache", err)
    return record
  }
  return applyDeviceLocalSettings(record, local)
}

export type ProjectLoadStatus =
  | "loading"
  | "ready"
  | "not-found"    // server returned 404 — project doesn't exist
  | "forbidden"    // server returned 403 — project exists but this account has no access (AQU-346)
  | "unreachable"  // network error or 5xx — server is down, not a missing project
  | "no-session"   // no jwt available; can't fetch

export interface UseProjectOptions {
  /** Seed a route-modal from its already-mounted background workspace. The
   * authoritative project request still revalidates in the background. */
  initialProject?: ProjectRecord | null
  /** Callers that own a dedicated useProjectSettings instance can disable the
   * otherwise-duplicate settings overlay request. */
  includeSettings?: boolean
  /** Reuse a project owned by an ancestor without starting another project
   * resolve. Useful for workspace sub-routes that remain mounted inside the
   * already-resolved workspace shell. */
  enabled?: boolean
}

export interface ProjectFileListRead {
  projectId: string
  fileIds: readonly string[]
}

export function useProject(projectId: string, options?: UseProjectOptions) {
  const enabled = options?.enabled ?? true
  // AQU-1325: fall back to the record a previous resolve of this project
  // produced in this tab, so overview → editor (and back) paints the chrome
  // and name immediately and revalidates instead of blanking on a cold fetch.
  // Failing that, what the account's project directory already says about it:
  // the list the user clicked through held its name, org, role, PM and files.
  // That record is `provisional` until this hook's own resolve lands.
  const [initial] = useState(() => {
    const resolved = options?.initialProject ?? readResolvedProjectSeed(projectId)
    if (resolved) return { project: resolved, listed: null }
    const listed = enabled ? readListedProject(projectId) : null
    return { project: listed ? minimalProjectRecord(listed) : null, listed }
  })
  const initialProject = initial.project
  const [project, setProject] = useState<ProjectRecord | null>(initialProject)
  const [provisional, setProvisional] = useState(initial.listed != null)
  // The file list this mount's own last read brought back, and for which
  // project. Null until one lands: what is painted before that (a directory
  // record, an earlier resolve, the project the page was on before) can be
  // missing files.
  const [fileListRead, setFileListRead] = useState<ProjectFileListRead | null>(null)
  const [status, setStatus] = useState<ProjectLoadStatus>(initialProject ? "ready" : "loading")
  // AQU-334: the caller's role as returned by THIS load's GET /:projectId (or
  // its list-endpoint fallback) — always populated together with `project` on
  // a successful resolve. Kept separate from `project.syncRole` because that
  // field is an intentionally stale-tolerant cache (see its doc comment:
  // "stale values are tolerable — server re-validates on every archive
  // call"), stamped independently by any /sync-token round-trip anywhere in
  // the workspace (see ProjectWorkspace's onRole -> patchProject(IDB)). A
  // client-only UI gate like the Setup checklist has no server re-validation
  // on its guarded actions (SWARM-TODO in RoleGatedStep.tsx), so it must not
  // key off a value that's allowed to be missing or behind. `roleLevel` here
  // is the fresh, guaranteed-non-null value from the resolve that just ran.
  const [roleLevel, setRoleLevel] = useState<number | null>(initialProject?.syncRole?.level ?? null)
  // AQU-507: the project's designated PM from THIS load's resolve. null =
  // unassigned or not-yet-resolved; the overview's PM card reads it and
  // refresh()es after an assignment.
  const [pm, setPm] = useState<{ id: number; username: string } | null>(initial.listed?.pm ?? null)
  // Desktop: the last resolve gave up waiting for the offline store, so the
  // downloaded copy was never consulted. Retried once the store opens.
  const [offlineCopyPending, setOfflineCopyPending] = useState(false)
  const hasLoaded = useRef(Boolean(initialProject))
  const { session, loading: sessionLoading } = useFrontierSession()
  const cancelActiveResolve = useRef<(() => void) | null>(null)
  const resolvePending = useRef(false)
  const statusRef = useRef(status)
  useEffect(() => { statusRef.current = status }, [status])

  // AQU-2654: set by the mount effect just before its read, and taken by that
  // read. Only a mount read may share a request with a sibling instance that
  // mounted in the same commit (project-resolve.ts); a refresh or a recovery
  // always sends its own.
  const mountReadRef = useRef(false)
  const refresh = useCallback(() => {
    const shareWithSiblings = mountReadRef.current
    mountReadRef.current = false
    // Every trigger shares one current read; an older result must never win.
    cancelActiveResolve.current?.()
    if (!enabled) return () => {}
    if (!hasLoaded.current) setStatus("loading")

    // The session store hydrates asynchronously on first load. Until it
    // resolves, `session` is null but that does NOT mean "no session" — bailing
    // to "no-session" here is what made the "not on this device" message flash
    // on every load. Stay in "loading"; the effect re-runs once hydration
    // finishes (sessionLoading flips false) and we resolve for real.
    if (sessionLoading) {
      setStatus("loading")
      return () => {}
    }

    let cancelled = false
    resolvePending.current = true
    const cancel = () => {
      if (cancelled) return
      cancelled = true
      resolvePending.current = false
    }
    cancelActiveResolve.current = cancel
    ;(async () => {
      if (!session?.jwt) {
        if (cancelled) return
        setProvisional(false)
        setProject(null)
        setRoleLevel(null)
        setStatus("no-session")
        hasLoaded.current = true
        return
      }
      // Desktop: falls back to the downloaded copy when the server is unreachable.
      const result = await resolveProjectForRead(projectId, session.jwt, { shareWithSiblings })
      if (cancelled) return
      setOfflineCopyPending(result.offlineCopyPending === true)
      if (!result.ok) {
        setProvisional(false)
        if (result.reason === "unauthenticated") {
          void notifySessionExpiredIfCurrent(session.jwt)
        }
        setProject(null)
        setRoleLevel(null)
        setPm(null)
        // AQU-346 / AQU-2452: "forbidden" (403 — access revoked / never granted)
        // and a missing project share one screen. A removal while this project
        // was already open is AQU-2455, handled by the workspace.
        setStatus(
          result.reason === "unreachable"
            ? "unreachable"
            : result.reason === "unauthenticated"
              ? "no-session"
            : result.reason === "forbidden"
              ? "forbidden"
              : "not-found",
        )
        hasLoaded.current = true
        return
      }
      const hydrated = await overlayDeviceLocalSettings(minimalProjectRecord(result.project))
      if (cancelled) return
      rememberResolvedProject(hydrated)
      // Together with the record: a render between the two would take the
      // directory's file list for the project's own.
      setProvisional(false)
      setProject(hydrated)
      setFileListRead({ projectId, fileIds: hydrated.files.map((f) => f.id) })
      setRoleLevel(result.project.role.level)
      setPm(result.project.pm ?? null)
      setStatus("ready")
      hasLoaded.current = true
    })().finally(() => {
      if (!cancelled) resolvePending.current = false
    })

    return cancel
  }, [enabled, projectId, session?.jwt, sessionLoading])

  useEffect(() => {
    mountReadRef.current = true
    refresh()
    // Account switching can mount this hook while offline. Revalidate using
    // the current session on reconnect, including when the offline request
    // has not settled yet. Cancel the older read so it cannot overwrite the
    // recovered result. One read per online event; no error-driven retry loop.
    const reconnect = () => {
      // Healthy editors keep their mounted state; definitive permission or
      // missing-project responses still require an explicit action.
      if (!resolvePending.current && statusRef.current !== "loading" && statusRef.current !== "unreachable") return
      refresh()
    }
    window.addEventListener("online", reconnect)
    return () => {
      window.removeEventListener("online", reconnect)
      // Also cancel manual/event-triggered reads on session change or unmount.
      cancelActiveResolve.current?.()
    }
  }, [refresh])

  // Desktop, offline: a cold open can outrun the offline store (a rebuild after
  // an update can take longer than the resolve waits), leaving "unreachable"
  // over a project that is on disk. Re-resolve once the store is open; the
  // retry no longer waits, so it can't trigger itself again.
  useEffect(() => {
    if (!offlineCopyPending) return
    let alive = true
    let cancelRetry: (() => void) | null = null
    void whenOfflineStoreOpen().then((open) => {
      if (open && alive) cancelRetry = refresh()
    })
    return () => {
      alive = false
      cancelRetry?.()
    }
  }, [offlineCopyPending, refresh])

  // AQU-1570: another surface in this tab changed the project on the server —
  // typically Project Settings, a route modal over this page, linking a source
  // project whose files have just arrived. Re-resolve, or the page behind the
  // dialog keeps its old file list until a reload. A newer announcement
  // supersedes an older one still in flight, as a newer effect run would.
  useEffect(() => {
    let cancelInFlight: (() => void) | null = null
    const unsubscribe = subscribeProjectRecordChanged((changedId) => {
      if (changedId !== projectId) return
      cancelInFlight?.()
      cancelInFlight = refresh()
    })
    return () => {
      unsubscribe()
      cancelInFlight?.()
    }
  }, [projectId, refresh])

  // AQU-1103 / AQU-1158: device-local fields (experimentalFlags,
  // completionSettings, aiProviderChosen, and since AQU-2331 Audio loading,
  // Git auto-sync and Health) are written by Project settings /
  // Set up AI, which open as a route-modal OVER a still-mounted
  // overview/workspace (App.tsx `backgroundLocation`), so nothing re-runs
  // `refresh` for them. Re-overlay whenever this project's local record changes
  // — that is what lets Autopilot follow the Experimental toggle and the
  // sparkle gate see Custom OpenRouter / BYOK without a page reload.
  // Deliberately not gated on `enabled`: a sub-route reusing an ancestor's
  // record must follow the same toggle, and an IDB read is not a resolve.
  useEffect(() => {
    let cancelled = false
    let latestRead = 0
    const unsubscribe = subscribeProjectRecords((changedId) => {
      if (changedId !== projectId) return
      // Last-issued read wins: a toggle ON then OFF issues two reads, and
      // only the newer may land, or a slow older read would resurrect the
      // value the user just switched away from. The newest read was issued
      // after the newest write completed (writers notify post-put), so it
      // sees the final state.
      const read = ++latestRead
      void getProject(projectId)
        .then((local) => {
          if (cancelled || read !== latestRead) return
          setProject((prev) => (prev ? applyDeviceLocalSettings(prev, local) : prev))
        })
        .catch((err: unknown) => {
          console.warn("[useProject] failed to re-read device-local project cache", err)
        })
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [projectId])

  // Overlay synced settings (server-authoritative project-wide fields) onto
  // the hydrated record so existing consumers see merged values without any
  // per-callsite changes.
  // AQU-822: the org's termbase-edit floor rides along on the project record,
  // so a terminology-only patch can be permitted below the maintainer settings
  // floor without any extra fetch here.
  const projectSettings = useProjectSettings(
    !enabled || options?.includeSettings === false ? null : projectId,
    roleLevel,
    {
      termbaseEditMinRole: project?.termbaseEditMinRole,
      // AQU-1086: the org's language-edit floor rides along on the project
      // record too, so a language-only patch can be permitted below the
      // maintainer settings floor without any extra fetch here.
      languageEditMinRole: project?.languageEditMinRole,
    },
  )
  const { settings: syncedSettings, patch: patchSettings, hasFetched: settingsFetched } = projectSettings
  // AQU-1902: publish this project's target lane rows to the emit layer, which
  // stamps every lane-addressed write with its lane row before queuing it.
  // `null` while the settings GET is outstanding: a write naming no lane id is
  // then refused at the source instead of being queued, refused by the server
  // and dropped. A server response without lane rows (pre-AQU-1418) leaves the
  // project unregistered, so writes pass through as before.
  const settingsLanes = projectSettings.lanes
  const settingsEnabled = enabled && options?.includeSettings !== false
  useEffect(() => {
    if (!settingsEnabled || !projectId) return
    if (settingsLanes) {
      setProjectTargetLanes(projectId, settingsLanes.filter((lane) => lane.role === "target"))
    } else if (!settingsFetched) {
      setProjectTargetLanes(projectId, null)
    } else {
      clearProjectTargetLanes(projectId)
    }
  }, [settingsEnabled, projectId, settingsLanes, settingsFetched])
  const { orgValidationCount, orgValidationCountAudio, orgMediaDefaults, orgSourceTextFloor, legacyProjectBriefText } = projectSettings
  const overlaid = useMemo(
    () => {
      if (!project) return null
      const record = overlaySettings(project, syncedSettings, projectSettings.lanes, {
        validationCount: orgValidationCount,
        validationCountAudio: orgValidationCountAudio,
        media: orgMediaDefaults,
        sourceTextFloor: orgSourceTextFloor,
      })
      // AQU-2342: the legacy agent brief rides on the record so every SPA
      // reader resolves the instructions from the same sources the server does.
      return legacyProjectBriefText ? { ...record, legacyProjectBriefText } : record
    },
    [project, syncedSettings, projectSettings.lanes, orgValidationCount, orgValidationCountAudio, orgMediaDefaults, orgSourceTextFloor, legacyProjectBriefText],
  )

  return {
    project: overlaid,
    status,
    loading: status === "loading",
    /** True while `project` is what the account's project directory said, and
     *  this hook's own read has not answered yet. Paint from it; do not decide
     *  on it — its file list and role are as old as the session, and the org
     *  floors the single-project read carries are absent. */
    provisional,
    /** The file list from this mount's own last read (null before one lands).
     *  The only evidence that a project does not have a file. */
    fileListRead,
    /** True when the project is not accessible (403/404). Use `status === "unreachable"`
     *  to distinguish server-down from a genuinely missing/forbidden project. */
    isError: status === "not-found" || status === "forbidden",
    /** True when the server could not be reached (network error / 5xx). Shows
     *  "Can't reach the server" rather than "project not found". */
    isUnreachable: status === "unreachable",
    /** AQU-334: the caller's role from THIS load's resolve, fresh every time
     *  (not the stale-tolerant `project.syncRole` cache). null only when the
     *  project hasn't resolved a server role at all (loading, or genuinely
     *  unsynced/local-only). Prefer this over `project.syncRole?.level` for
     *  any gate that isn't itself server-revalidated. */
    roleLevel,
    /** AQU-507: the project's designated PM (null = unassigned / unresolved). */
    pm,
    refresh,
    /** Persist project-wide settings (incl. synced voice profiles) to the server. */
    patchSettings,
    /** The full settings-query owner. Workspace sub-routes can reuse this
     * instance instead of mounting another GET + optimistic overlay. */
    projectSettings,
    /** True once the settings overlay's GET has confirmed — before this, the
     *  overlaid shared fields (audioTimingMode, …) may still be defaults.
     *  Consumers that COMPARE those fields over time (the timing-mode ack)
     *  must wait for this, or hydration reads as a remote change. */
    settingsFetched,
  }
}
