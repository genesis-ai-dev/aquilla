// Server-backed project discovery + hydration. Lets the Dashboard show the
// cloud projects a signed-in user can access (create, owner, or invited)
// even on a fresh device with no IDB state, and lets useProject fall back
// to the server when IDB misses — so pasting a project URL into a second
// browser resolves instead of spinning "Loading..." forever.

import { isLaneDelivers } from "@/lib/lanes/lane-delivers"
import type { FileType, ProjectRecord } from "@/lib/parsers/types"
import type { OrgFileLinkMeta } from "../../../shared/org-files"
import type { PersistedTrackOverrides } from "@/lib/timeline/tracks"
import { FRONTIER_API_URL } from "./sync-token"
import { fetchProjectState, type ProjectStateResponse } from "./archive"
import { UserError } from "@/lib/errors/user-error"
import { throwIfElevationRequired } from "@/lib/frontier/elevation"

export interface CloudFileSummary {
  id: string
  name: string
  /** AQU-1937: an extension's display label for the file (files.meta.extension.label). */
  displayLabel?: string
  type: string
  cellCount: number
  /** The files-table `role`, unfolded. `type` above collapses kind ?? role, so
   *  an audio-cue sibling (role "audio-cues", kind "vtt") is indistinguishable
   *  from a real subtitle import through `type` alone. */
  role?: string | null
  /** The file this one hangs off: for an audio-cue sibling, the text file whose
   *  timeline its cues annotate. */
  anchorFileId?: string | null
  bookCode?: string | null
  hasScriptureContent?: boolean
  /** Sidebar folder. Absent when the file is ungrouped. */
  corpusMarker?: string | null
  /** Importer profile from parserVersion, without the @version suffix. */
  importProfile?: string | null
  /** AQU-1569: hand-placed position within the sidebar group; absent/null when
   *  nobody has reordered that group. */
  sortIndex?: number | null
  /** AQU-1596: what the file's header claimed at import. Import information,
   *  never a lane's language — it can disagree with the lane the rows live in.
   *  A language shown to a user comes off the lane, not off here. */
  declaredSourceLanguage?: string | null
  declaredTargetLanguage?: string | null
  /** Timeline-segment-model order lens ('time' | 'sequence'); absent ⇒ sequence. */
  orderedBy?: string
  sourceTextDirection?: "ltr" | "rtl" | null
  targetTextDirection?: "ltr" | "rtl" | null
  /** Timeline editor: core video URL for the preview; absent/null ⇒ no video. */
  coreMediaUrl?: string | null
  audioVttTimebase?: { fromFps?: string; toFps?: string; scale: number } | null
  /** The file's audio timing mode; absent ⇒ the project default applies. */
  timingMode?: "dubbing" | "audioFirst" | null
  /** The file's own Delivers over its language's (question 276); absent ⇒ none. */
  delivers?: "text" | "audio" | "text_and_audio" | null
  /** The file's added references (file.references.set); absent ⇒ none. */
  references?: string[] | null
  /** Per-track deltas keyed by track id; absent ⇒ the file draws the three
   *  default tracks. NEVER the full track list — consume only through
   *  mergeTrackOverrides. */
  trackOverrides?: PersistedTrackOverrides | null
  orgFileLink?: OrgFileLinkMeta | null
}

export interface CloudProjectSummary {
  id: string
  name: string
  gitlabProjectId: number | null
  /** The org this project belongs to. Present when fetched with an orgId filter. */
  orgId?: number | null
  /** AQU-473: the host org's display name, joined server-side by the list
   *  endpoint. Absent on the single-project endpoint or older servers. */
  orgName?: string | null
  /** AQU-822: the org's effective termbase-edit floor. Returned by the
   *  single-project endpoint; absent on the list endpoint / older servers. */
  termbaseEditMinRole?: number | null
  /** AQU-1086: the org's effective language-edit floor. Returned by the
   *  single-project endpoint; absent on the list endpoint / older servers. */
  languageEditMinRole?: number | null
  /** AQU-1002: the org's effective comment floors — the minimum role to open a
   *  thread, and to resolve/reopen a thread someone else opened. Returned by
   *  the single-project endpoint; absent on the list endpoint / older servers,
   *  where callers fall back to the pre-AQU-1002 defaults. */
  commentCreateMinRole?: number | null
  commentResolveMinRole?: number | null
  /** Present on the single-project endpoint; list endpoint filters archived rows. */
  archivedAt?: string | null
  /** Present on the single-project endpoint; used to show "archived by X" in Trash. */
  archivedBy?: { id: number; username: string } | null
  /** When the project was created (ISO 8601). Returned by the single-project
   *  endpoint; absent on the list endpoint / older servers, where the record
   *  counts as brand new. */
  createdAt?: string | null
  /** Active/inactive lifecycle state (migration 0033). Absent = assume active
   *  (older API versions that don't return the field). */
  isActive?: boolean
  /**
   * AD-9: upstream source project id for linked-target projects. Null / absent
   * means self-contained. Returned by the single-project endpoint; list
   * endpoint may omit (older servers).
   */
  sourceProjectId?: string | null
  /**
   * AQU-696: when the caller was granted access to this project (ISO 8601),
   * from the list endpoint. Drives the "New" badge on newly-shared projects
   * (new until opened). Optional and nullable: an older worker that omits it,
   * or an own/creator project with no grant row, degrades to "not new" — never
   * to "everything is new".
   */
  grantedAt?: string | null
  /**
   * AQU-507: the project's designated Project Manager (attribution, distinct
   * from the member roster / permission ladder). Returned by both the list and
   * single-project endpoints. Optional **and** nullable, following the
   * `grantedAt` precedent: an older worker that omits the field degrades to
   * "unassigned" — never to a crash or a wrong grouping — and `null` is an
   * explicit "no PM assigned".
   */
  pm?: { id: number; username: string } | null
  /** AQU-476/478: link mode/consumes/gate/cursor. Only the single-project
   *  endpoint returns these (the list endpoint returns sourceProjectId only —
   *  the picker/settings-detail views are what need the full state). */
  sourceLinkMode?: "clone" | "live" | null
  sourceLinkConsumes?: "source" | "target" | null
  sourceLinkGate?: "head" | "validated" | null
  sourceLinkCursor?: number | null
  /** AQU-1559: which of the upstream's files the link follows (null = all of
   *  them, now and later) and how many files the upstream holds. Single-project
   *  endpoint only, like the rest of this family. */
  sourceLinkFileIds?: string[] | null
  sourceLinkUpstreamFileCount?: number | null
  role: {
    level: number
    name: string
    source: string
  }
  /** Populated by the list endpoint via a join against codex-db.files. The
   *  single-project endpoint may omit. Hydration treats absence as "unknown"
   *  rather than "empty" so we don't clobber a cached local file list. */
  files?: CloudFileSummary[]
}

/**
 * POST /api/v2/projects — create the server-side project row so the creator
 * is recognized as owner (`created_by`). REQUIRED on create: reads are
 * server-only (AD-3, no IDB fallback in useProject), so a project that exists
 * only in IndexedDB 403s the moment you open it ("not found or no access").
 * Throws on failure so the caller can surface it instead of silently leaving
 * a local-only orphan.
 */
export async function createCloudProject(
  jwt: string,
  project: { id: string; name: string; orgId?: number; teamIds?: number[] },
  apiUrl: string = FRONTIER_API_URL,
): Promise<void> {
  const body: Record<string, unknown> = { id: project.id, name: project.name }
  if (project.orgId != null) body.orgId = project.orgId
  // AQU-1352 P2: create into teams (server attaches each one).
  if (project.orgId != null && project.teamIds?.length) body.teamIds = project.teamIds
  const res = await fetch(`${apiUrl}/api/v2/projects`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${jwt}`,
    },
    body: JSON.stringify(body),
  })
  // AQU-1540: a platform admin creating into an org they don't belong to needs the code.
  await throwIfElevationRequired(res, "project")
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new UserError(res.status, body, "project")
  }
}

/**
 * Discriminated-union result for {@link fetchAccessibleProjectsResult}.
 * Callers that need to distinguish "server unreachable" from "genuinely empty
 * org" should use this variant. Callers that tolerate silent failure (e.g.
 * `useAccessibleProjects` for the invite picker) can keep using
 * {@link fetchAccessibleProjects} unchanged.
 */
export type ProjectsResult =
  | { ok: true; projects: CloudProjectSummary[] }
  | { ok: false; reason: "unreachable" | "unauthenticated" | "forbidden" | "error"; status?: number }

export function projectsResultError(result: Exclude<ProjectsResult, { ok: true }>): Error {
  if (result.reason === "unauthenticated") return new UserError(401, "", "project")
  if (result.reason === "forbidden") return new UserError(403, "", "project")
  if (result.reason === "unreachable") return new TypeError("Failed to fetch")
  return new UserError(result.status ?? 500, "", "project")
}

/** Default cap on {@link fetchAccessibleProjectsResult}'s total wait, in timeouts. */
export const DIRECTORY_MAX_WAIT_FACTOR = 4

/**
 * GET /api/v2/projects — returns a discriminated result so callers can
 * distinguish a successful-but-empty list from a backend failure.
 * Pass `orgId` to scope the list to a specific org (appends `?orgId=N`).
 *
 * `timeoutMs` aborts a request that gets no answer in time and reports it as
 * `unreachable`, the same as a refused connection. Without it a stalled
 * network (captive portal, Wi-Fi with no route) holds the request until the
 * browser's own timeout, about a minute in WebKit. Its deadline covers only
 * the wait for the response headers: once the server has answered, the
 * network is up, and a large directory that is slow to download must not be
 * reported as offline. The body read is still watched, though: every
 * `timeoutMs` it asks `keepWaiting`, and aborts once that turns false — a
 * link that drops mid-body would otherwise hold the request, and every retry
 * that joins it, until the browser gives up. Without `keepWaiting` the body
 * read is not bounded.
 *
 * The server can't send headers until it has built the directory, so a slow
 * build also runs into `timeoutMs`. `keepWaiting` tells the two apart: when
 * the timeout fires and it returns true (the server is known reachable), the
 * request gets another `timeoutMs` instead of being aborted — up to
 * `maxWaitMs` in all (default {@link DIRECTORY_MAX_WAIT_FACTOR} × `timeoutMs`),
 * after which it is aborted whatever `keepWaiting` says. The probe that backs
 * `keepWaiting` counts any HTTP answer as reachable (an edge error page, a
 * captive portal), so without the cap a server that never answers would hold
 * the request — and every retry that joins it — for good.
 */
export async function fetchAccessibleProjectsResult(
  jwt: string,
  orgId?: number,
  apiUrl: string = FRONTIER_API_URL,
  minRole?: number,
  { timeoutMs, keepWaiting, maxWaitMs }: { timeoutMs?: number; keepWaiting?: () => boolean; maxWaitMs?: number } = {},
): Promise<ProjectsResult> {
  const controller = timeoutMs == null ? null : new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  const deadline = timeoutMs == null ? 0 : Date.now() + (maxWaitMs ?? timeoutMs * DIRECTORY_MAX_WAIT_FACTOR)
  const arm = (delay: number) => {
    timer = setTimeout(() => {
      const left = deadline - Date.now()
      if (left > 0 && keepWaiting?.()) arm(Math.min(timeoutMs ?? 0, left))
      else controller?.abort()
    }, delay)
  }
  if (controller && timeoutMs != null) arm(timeoutMs)
  try {
    const params = new URLSearchParams()
    if (orgId != null) params.set("orgId", String(orgId))
    if (minRole != null) params.set("minRole", String(minRole))
    const qs = params.toString()
    const url = qs ? `${apiUrl}/api/v2/projects?${qs}` : `${apiUrl}/api/v2/projects`
    const res = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${jwt}` },
      signal: controller?.signal,
    })
    if (timer != null) clearTimeout(timer)
    timer = null
    if (!res.ok) {
      const reason = res.status === 401 ? "unauthenticated" : res.status === 403 ? "forbidden" : "error"
      return { ok: false, reason, status: res.status }
    }
    // The server answered: no deadline on the body, but stop waiting on it
    // once the server reads unreachable (the link dropped mid-download).
    if (controller && timeoutMs != null && keepWaiting) {
      const watch = () => {
        timer = setTimeout(() => {
          if (keepWaiting()) watch()
          else controller.abort()
        }, timeoutMs)
      }
      watch()
    }
    const body = (await res.json()) as { projects?: CloudProjectSummary[] }
    return { ok: true, projects: body.projects ?? [] }
  } catch {
    // Network error or timeout — server unreachable.
    return { ok: false, reason: "unreachable" }
  } finally {
    if (timer != null) clearTimeout(timer)
  }
}

/** First page size for project tables and pickers (matches auth-worker default). */
export const PROJECT_DIRECTORY_PAGE_SIZE = 40

export interface ProjectDirectoryPage {
  projects: CloudProjectSummary[]
  nextCursor: string | null
}

/**
 * Paged GET /api/v2/projects. Pass `limit` so the catalog loads a page at a
 * time instead of dumping every accessible (or, for platform admins, every)
 * project into the client.
 */
export async function listProjectsPage(
  jwt: string,
  opts: {
    q?: string
    limit?: number
    cursor?: string | null
    orgId?: number
    minRole?: number
    archived?: boolean
    signal?: AbortSignal
  } = {},
  apiUrl: string = FRONTIER_API_URL,
): Promise<ProjectDirectoryPage> {
  const params = new URLSearchParams()
  const q = opts.q?.trim()
  if (q) params.set("q", q)
  params.set("limit", String(opts.limit ?? PROJECT_DIRECTORY_PAGE_SIZE))
  if (opts.cursor) params.set("cursor", opts.cursor)
  if (opts.orgId != null) params.set("orgId", String(opts.orgId))
  if (opts.minRole != null) params.set("minRole", String(opts.minRole))
  if (opts.archived) params.set("archived", "true")
  const res = await fetch(`${apiUrl}/api/v2/projects?${params}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${jwt}` },
    signal: opts.signal,
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new UserError(res.status, body, "project")
  }
  const body = (await res.json()) as { projects?: CloudProjectSummary[]; nextCursor?: string | null }
  return { projects: body.projects ?? [], nextCursor: body.nextCursor ?? null }
}

/**
 * GET /api/v2/projects — every non-archived project the caller can access.
 * Pass `orgId` to scope the list to a specific org (appends `?orgId=N`).
 * Returns [] on any non-2xx or network error (no throw) so callers that
 * tolerate silent failure (e.g. invite picker) continue to work.
 *
 * @deprecated Prefer {@link fetchAccessibleProjectsResult} when the call site
 * needs to distinguish server failure from an empty list (e.g. Dashboard,
 * ProjectsList). The old comment claiming this was safe because Dashboard has
 * a "local IDB fallback" is stale — the thin-client refactor (AD-3) removed
 * that fallback.
 */
export async function fetchAccessibleProjects(
  jwt: string,
  orgId?: number,
  apiUrl: string = FRONTIER_API_URL,
  minRole?: number,
): Promise<CloudProjectSummary[]> {
  const result = await fetchAccessibleProjectsResult(jwt, orgId, apiUrl, minRole)
  return result.ok ? result.projects : []
}

/**
 * GET /api/v2/projects?orgId=N&archived=true — archived (untracked) projects in
 * an org. Same access rules as the live list; returns [] on any error.
 */
export async function fetchArchivedProjects(
  jwt: string,
  orgId: number,
  apiUrl: string = FRONTIER_API_URL,
): Promise<CloudProjectSummary[]> {
  const result = await fetchArchivedProjectsResult(jwt, orgId, apiUrl)
  return result.ok ? result.projects : []
}

export async function fetchArchivedProjectsResult(
  jwt: string,
  orgId: number,
  apiUrl: string = FRONTIER_API_URL,
): Promise<ProjectsResult> {
  try {
    const res = await fetch(`${apiUrl}/api/v2/projects?orgId=${orgId}&archived=true`, {
      method: "GET",
      headers: { Authorization: `Bearer ${jwt}` },
    })
    if (!res.ok) {
      const reason = res.status === 401 ? "unauthenticated" : res.status === 403 ? "forbidden" : "error"
      return { ok: false, reason, status: res.status }
    }
    const body = (await res.json()) as { projects?: CloudProjectSummary[] }
    return { ok: true, projects: body.projects ?? [] }
  } catch {
    return { ok: false, reason: "unreachable" }
  }
}

export interface OrgDeletedFile {
  fileId: string
  name: string
  projectId: string
  projectName: string
  fileType: string
  cellCount: number
  deletedAt: number
}

export type DeletedFilesResult =
  | { ok: true; files: OrgDeletedFile[] }
  | { ok: false; reason: "unreachable" | "unauthenticated" | "forbidden" | "error"; status?: number }

/**
 * GET /api/v2/orgs/:orgId/deleted-files — soft-deleted files across projects
 * the caller can see. Powers the Archived page's Recently deleted tab.
 * @deprecated Prefer {@link fetchOrgDeletedFilesResult}; this compatibility
 * wrapper cannot distinguish an empty deleted-files list from a failed read.
 */
export async function fetchOrgDeletedFiles(
  jwt: string,
  orgId: number,
  apiUrl: string = FRONTIER_API_URL,
): Promise<OrgDeletedFile[]> {
  const result = await fetchOrgDeletedFilesResult(jwt, orgId, apiUrl)
  return result.ok ? result.files : []
}

export async function fetchOrgDeletedFilesResult(
  jwt: string,
  orgId: number,
  apiUrl: string = FRONTIER_API_URL,
): Promise<DeletedFilesResult> {
  try {
    const res = await fetch(`${apiUrl}/api/v2/orgs/${orgId}/deleted-files`, {
      method: "GET",
      headers: { Authorization: `Bearer ${jwt}` },
    })
    if (!res.ok) {
      const reason = res.status === 401 ? "unauthenticated" : res.status === 403 ? "forbidden" : "error"
      return { ok: false, reason, status: res.status }
    }
    const body = (await res.json()) as { files?: OrgDeletedFile[] }
    return { ok: true, files: body.files ?? [] }
  } catch {
    return { ok: false, reason: "unreachable" }
  }
}

/**
 * PATCH /api/v2/projects/:id/deadline — set (ISO date string) or clear (null)
 * a project's deadline. Maintainer+ only (server-enforced). Throws on failure.
 */
export async function setProjectDeadline(
  jwt: string,
  projectId: string,
  deadline: string | null,
  apiUrl: string = FRONTIER_API_URL,
): Promise<void> {
  const res = await fetch(`${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/deadline`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ deadline }),
  })
  if (!res.ok) throw new UserError(res.status, "", "project")
}

/**
 * PATCH /api/v2/projects/:id — rename a project (AQU-765). Maintainer+ only
 * (server-enforced: a contributor gets a 403). `projects.name` is the source
 * of truth every surface reads, so on success the org list, breadcrumbs,
 * portfolio, and search all reflect the new name after they refetch. Throws a
 * UserError on failure (401/403/404/…), so the caller can distinguish a
 * permission block from other failures.
 */
export async function renameProject(
  jwt: string,
  projectId: string,
  name: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<{ id: string; name: string }> {
  const res = await fetch(`${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ name }),
  })
  if (!res.ok) throw new UserError(res.status, "", "project")
  return (await res.json()) as { id: string; name: string }
}

/**
 * AQU-507: PATCH /api/v2/projects/:id/pm — assign (userId) or clear (null) the
 * project's designated Project Manager. Maintainer+ only (server-enforced);
 * the server also rejects a target who is not a member of the project. Returns
 * the resolved PM (or null). Throws on failure.
 */
export async function setProjectPm(
  jwt: string,
  projectId: string,
  pmUserId: number | null,
  apiUrl: string = FRONTIER_API_URL,
): Promise<{ id: number; username: string } | null> {
  const res = await fetch(`${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/pm`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ pmUserId }),
  })
  if (!res.ok) throw new UserError(res.status, "", "project")
  const body = (await res.json()) as { pm?: { id: number; username: string } | null }
  return body.pm ?? null
}

/**
 * Build a minimal `ProjectRecord` from a server summary. Required ProjectRecord
 * fields (sourceLanguage, targetLanguage, files, members) don't exist
 * server-side — they live in Y.Doc state and IDB — so we seed empty defaults.
 * Once the user opens a file, sync fills in real data on first write.
 *
 * `origin` stays undefined: cloud-hydrated records are not git-imported, and
 * ProjectOrigin requires clone metadata we don't have.
 */
export function minimalProjectRecord(summary: CloudProjectSummary): ProjectRecord {
  const now = new Date().toISOString()
  const record: ProjectRecord = {
    id: summary.id,
    name: summary.name,
    orgId: summary.orgId ?? null,
    sourceLanguage: "",
    targetLanguage: "",
    createdAt: summary.createdAt ?? now,
    files: (summary.files ?? []).map((f) => ({
      id: f.id,
      name: f.name,
      ...(f.displayLabel ? { displayLabel: f.displayLabel } : {}),
      // Server sends the raw string; FileType is a union we widen back here
      // and accept "unknown" as an unexpected value rather than crashing.
      type: f.type as FileType,
      createdAt: now,
      cellCount: f.cellCount,
      // Both halves of the hidden-sibling pairing. Dropping either here means a
      // cold-loaded browser sees the audio-cue file as an ordinary VTT: listed
      // in the sidebar, searched, exported — everything the sibling exists to
      // avoid. `type` cannot stand in for `role` (it is kind ?? role).
      ...(f.role ? { role: f.role } : {}),
      ...(f.anchorFileId ? { anchorFileId: f.anchorFileId } : {}),
      ...(f.bookCode ? { bookCode: f.bookCode } : {}),
      ...(f.hasScriptureContent ? { hasScriptureContent: true } : {}),
      ...(f.corpusMarker?.trim() ? { corpusMarker: f.corpusMarker.trim() } : {}),
      ...(f.importProfile?.trim() ? { importProfile: f.importProfile.trim() } : {}),
      // Shape-checked rather than truthiness-checked, twice over: 0 is an
      // ordinary position (a renumber stamps it on the first file), and this is
      // raw JSON off the wire, so a NaN would otherwise reach the comparator.
      ...(typeof f.sortIndex === "number" && Number.isFinite(f.sortIndex)
        ? { sortIndex: f.sortIndex }
        : {}),
      ...(f.declaredSourceLanguage ? { declaredSourceLanguage: f.declaredSourceLanguage } : {}),
      ...(f.declaredTargetLanguage ? { declaredTargetLanguage: f.declaredTargetLanguage } : {}),
      ...(f.orderedBy === "time" || f.orderedBy === "sequence" ? { orderedBy: f.orderedBy } : {}),
      ...(f.sourceTextDirection === "ltr" || f.sourceTextDirection === "rtl" ? { sourceTextDirection: f.sourceTextDirection } : {}),
      ...(f.targetTextDirection === "ltr" || f.targetTextDirection === "rtl" ? { targetTextDirection: f.targetTextDirection } : {}),
      ...(f.coreMediaUrl ? { coreMediaUrl: f.coreMediaUrl } : {}),
      ...(f.audioVttTimebase ? { audioVttTimebase: f.audioVttTimebase } : {}),
      ...(f.timingMode === "dubbing" || f.timingMode === "audioFirst" ? { timingMode: f.timingMode } : {}),
      ...(isLaneDelivers(f.delivers) ? { delivers: f.delivers } : {}),
      ...(Array.isArray(f.references) && f.references.length > 0
        ? { references: f.references.filter((id): id is string => typeof id === "string") }
        : {}),
      // Shape-checked despite the declared type — this is raw JSON off the
      // wire. Entries pass through unread: mergeTrackOverrides is the only
      // validator, and narrowing here would drop a kind a newer client wrote.
      ...(f.trackOverrides && typeof f.trackOverrides === "object" && !Array.isArray(f.trackOverrides)
        ? { trackOverrides: f.trackOverrides }
        : {}),
      ...(f.orgFileLink ? { orgFileLink: f.orgFileLink } : {}),
    })),
    members: [],
    syncRole: {
      level: summary.role.level,
      name: summary.role.name,
      source: summary.role.source,
      fetchedAt: now,
    },
  }
  if (summary.archivedAt) {
    record.deletedAt = summary.archivedAt
    if (summary.archivedBy?.username) record.deletedBy = summary.archivedBy.username
  }
  // isActive absent → treat as active (backward compat with older API)
  if (summary.isActive === false) {
    record.isActive = false
  }
  // AD-9: propagate source link (null = no upstream; undefined = field absent)
  if (summary.sourceProjectId !== undefined) {
    record.sourceProjectId = summary.sourceProjectId
  }
  // AQU-822: propagate the org's termbase-edit floor when the server sent it.
  // Absent (list endpoint / older server) leaves the field undefined, which
  // callers read as the PROJECT_LEAD default.
  if (summary.termbaseEditMinRole !== undefined) {
    record.termbaseEditMinRole = summary.termbaseEditMinRole
  }
  // AQU-1086: same for the org's language-edit floor.
  if (summary.languageEditMinRole !== undefined) {
    record.languageEditMinRole = summary.languageEditMinRole
  }
  // AQU-1002: same treatment for the comment floors — absent leaves them
  // undefined, which the comment surfaces read as the stock defaults.
  if (summary.commentCreateMinRole !== undefined) {
    record.commentCreateMinRole = summary.commentCreateMinRole
  }
  if (summary.commentResolveMinRole !== undefined) {
    record.commentResolveMinRole = summary.commentResolveMinRole
  }
  // AQU-476/478: propagate link mode/consumes/gate/cursor when present.
  if (summary.sourceLinkMode !== undefined) record.sourceLinkMode = summary.sourceLinkMode
  if (summary.sourceLinkConsumes !== undefined) record.sourceLinkConsumes = summary.sourceLinkConsumes
  if (summary.sourceLinkGate !== undefined) record.sourceLinkGate = summary.sourceLinkGate
  if (summary.sourceLinkCursor !== undefined) record.sourceLinkCursor = summary.sourceLinkCursor
  // AQU-1559: same treatment for the link's file selection — absent (older
  // server, or the list endpoint) leaves it undefined, which the Source link
  // card reads as "follows the whole project", the pre-slice behaviour.
  if (summary.sourceLinkFileIds !== undefined) record.sourceLinkFileIds = summary.sourceLinkFileIds
  if (summary.sourceLinkUpstreamFileCount !== undefined) {
    record.sourceLinkUpstreamFileCount = summary.sourceLinkUpstreamFileCount
  }
  return record
}

/**
 * POST /api/v2/projects/:id/detach-source — detach a linked-target project
 * from its upstream source. Clears `source_project_id`, emits a
 * `project.link-source` event with null payload, and bursts source cell
 * snapshots. project_lead+ only (server-enforced).
 *
 * Returns the count of snapshottedCells on success; throws on non-2xx.
 */
export async function detachProjectSource(
  jwt: string,
  projectId: string,
  apiUrl: string = FRONTIER_API_URL,
): Promise<{ previousSourceProjectId: string; snapshottedCellCount: number }> {
  const res = await fetch(
    `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/detach-source`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${jwt}`,
      },
    },
  )
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` })) as { error?: string }
    throw new UserError(res.status, body.error ?? `HTTP ${res.status}`, "project")
  }
  return res.json() as Promise<{ previousSourceProjectId: string; snapshottedCellCount: number }>
}

/**
 * PATCH /api/v2/projects/:id/lifecycle — set a project active or inactive.
 * project_lead+ only (server-enforced). Throws on non-2xx.
 */
export async function toggleProjectLifecycle(
  jwt: string,
  projectId: string,
  isActive: boolean,
  apiUrl: string = FRONTIER_API_URL,
): Promise<void> {
  const res = await fetch(
    `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/lifecycle`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ isActive }),
    },
  )
  if (!res.ok) throw new UserError(res.status, "", "project")
}

/**
 * Resolve a single project from the server by id. Tries the single-project
 * endpoint first; falls back to the list endpoint + filter when the single
 * endpoint 404s (happens on deployments that haven't landed the Trash-era
 * `GET /:projectId` yet). Returns null when the user has no access or the
 * project doesn't exist.
 */
export async function resolveCloudProject(
  projectId: string,
  jwt: string,
  apiUrl: string = FRONTIER_API_URL
): Promise<ProjectStateResponse | CloudProjectSummary | null> {
  const direct = await fetchProjectState(projectId, jwt, apiUrl)
  if (direct) return direct
  const list = await fetchAccessibleProjects(jwt, undefined, apiUrl)
  return list.find((p) => p.id === projectId) ?? null
}

/**
 * Result type for {@link resolveCloudProjectResult} — separates access
 * failures (project doesn't exist / no permission) from server failures
 * (network error / 5xx) so callers can show "not found" vs "unreachable".
 */
export type ResolveProjectResult =
  | { ok: true; project: ProjectStateResponse | CloudProjectSummary }
  | { ok: false; reason: "not-found" | "forbidden" | "unauthenticated" | "unreachable" }

/**
 * Like {@link resolveCloudProject} but returns a discriminated result
 * instead of null, so callers can distinguish "no access / 404" from
 * "server unreachable / 5xx". Used by useProject to show the right state.
 */
export async function resolveCloudProjectResult(
  projectId: string,
  jwt: string,
  apiUrl: string = FRONTIER_API_URL
): Promise<ResolveProjectResult> {
  try {
    // Try the single-project endpoint first.
    const directRes = await fetch(
      `${apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}`,
      { method: "GET", headers: { Authorization: `Bearer ${jwt}` } }
    )
    if (directRes.ok) {
      const project = (await directRes.json()) as ProjectStateResponse
      return { ok: true, project }
    }
    if (directRes.status === 401) {
      return { ok: false, reason: "unauthenticated" }
    }
    if (directRes.status === 404 || directRes.status === 403) {
      // Might be an older deployment that hasn't landed GET /:id — fall back
      // to the list endpoint before concluding "not found".
      const listResult = await fetchAccessibleProjectsResult(jwt, undefined, apiUrl)
      if (!listResult.ok) {
        if (listResult.reason === "unauthenticated") {
          return { ok: false, reason: "unauthenticated" }
        }
        if (listResult.reason === "forbidden") {
          return { ok: false, reason: "forbidden" }
        }
        return { ok: false, reason: "unreachable" }
      }
      const found = listResult.projects.find((p) => p.id === projectId)
      if (found) return { ok: true, project: found }
      // AQU-346: a 403 on the direct endpoint means the project exists but
      // this account has no access (e.g. membership was revoked) — surface
      // it distinctly so the workspace shows "you no longer have access"
      // instead of the misleading "project not found".
      return {
        ok: false,
        reason: directRes.status === 403 ? "forbidden" : "not-found",
      }
    }
    // 5xx or other server error.
    return { ok: false, reason: "unreachable" }
  } catch {
    // Network error.
    return { ok: false, reason: "unreachable" }
  }
}
