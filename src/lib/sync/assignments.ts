// Client for the assignment.* feature (Phase C, slice 1).
//
// Two reads against the auth-worker (manager workload + assignee inbox) and one
// write. Unlike cell edits — which queue in the outbox and flush in the editor
// — assigning work is a deliberate, low-frequency manager action made from the
// oversight pages (where no outbox flusher is mounted). So createAssignment
// POSTs the assignment.create event to the sync-worker directly and awaits
// server acceptance, giving immediate feedback; the caller then refreshes.

import { FRONTIER_BASE } from "../frontier/auth"
import { fetchWithTimeout } from "../frontier/orgs"
import { UserError } from "@/lib/errors/user-error"
import { v7 as uuidv7 } from "uuid"
import { laneTagForAssignment } from "./assignment-lane"
import type { LaneDelivers } from "@/lib/lanes/lane-delivers"
import { buildRawEvent } from "./events-emit"
import { fetchSyncToken } from "./sync-token"
import { createSameTurnCoalescer } from "@/lib/request-coalescer"
import { syncWorkerHttpOrigin } from "./sync-worker-url"

/**
 * AQU-1969: what an assignment hands out. 'translate' is every assignment made
 * before kinds existed and the dialogs' default; 'validate' gives a person only
 * the approving, and its progress counts their OWN approvals.
 */
export type AssignmentKind = "translate" | "validate"

/**
 * AQU-1969: one medium's share of a validate assignment (mirrors the server's
 * auth-worker/src/services/assignment-validation.ts). Every line of the scope
 * is in exactly one of: validated, waiting, left — or out of `total` entirely
 * when it is not theirs to approve (self-validation off, and they wrote or
 * recorded it). `changed` is the part of "left" they had approved before it
 * moved.
 */
export interface ValidationCounts {
  total: number
  validated: number
  /** No translation (text) or no recording (audio) yet. */
  waiting: number
  /** Approved an earlier version, not this one. Inside "left". */
  changed: number
}

export interface ValidationProgress {
  text: ValidationCounts
  audio: ValidationCounts
}

/** Per-assignee rollup for the manager workload view (mirrors the server). */
export interface AssigneeWorkload {
  userId: number
  username: string | null
  openAssignments: number
  cellsTotal: number
  cellsDone: number
}

/**
 * One open assignment in the org-wide "Team workload" view, with its project
 * attribution (mirrors OrgAssignmentRow on the server — AQU-494). `fileId` is
 * one of the assignment's resolved cells' files, used to route an unassign
 * event's sync-token request; null only if the scope resolved to zero cells.
 */
export interface OrgWorkloadAssignment {
  assignmentId: string
  projectId: string
  projectName: string
  fileId: string | null
  assigneeUserId: number
  username: string | null
  scopeLabel: string
  /** AQU-538 (§3.5): target-language lane. '' / absent = default lane. */
  targetLang?: string
  /** Display name from the lane row. Absent on older servers. */
  laneName?: string | null
  cellsTotal: number
  cellsDone: number
  deadline: string | null
  /**
   * AQU-2294: when the assignment was handed out (epoch ms). OPTIONAL ON THE
   * WIRE: the SPA and the workers deploy separately, so a page talking to a
   * worker that predates the field must render the row without an "Assigned"
   * date rather than break.
   */
  createdAt?: number
  /** AQU-1969: absent on older servers, which only had translate assignments. */
  kind?: AssignmentKind
  /** AQU-1969: a validate assignment's own-approval progress. */
  validation?: ValidationProgress
}

/** A single open assignment in the caller's inbox (mirrors the server). */
export interface MyAssignment {
  assignmentId: string
  projectId: string
  /**
   * AQU-690: the file the assignment's scope resolved to, so the Editor's
   * "My assignments" click can open the right file. null only when the scope
   * resolved to zero cells.
   */
  fileId: string | null
  /** Display name for `fileId` from `files.name`; null when `fileId` is null. */
  fileName?: string | null
  /**
   * AQU-894: every file the assignment's resolved cells touch, so the sidebar
   * can say which files are this person's. `fileId` above is one arbitrary
   * member of this set and cannot answer that for a multi-file scope.
   *
   * OPTIONAL ON THE WIRE on purpose, for the same reason as
   * `UnitAssignment.chapters`: the SPA and the workers deploy separately, and
   * a page talking to a worker that predates this field must fall back (to
   * `fileId`) rather than conclude the person is assigned nothing.
   */
  fileIds?: string[]
  scopeKind: string
  scopeLabel: string
  /**
   * AQU-1628: the assignment's resolved source cell ids, sent ONLY for a
   * 'cells' scope — the one scope whose extent cannot be re-derived from
   * `scopeLabel`. Absent for 'books'/'chapters' (and on older servers), so a
   * reader must branch on `scopeKind`, never on this being empty.
   */
  cellIds?: string[]
  /** AQU-538 (§3.5): target-language lane. '' / absent = default lane. */
  targetLang?: string
  /** Display name from the lane row. Absent on older servers. */
  laneName?: string | null
  /** Opaque lane id. A deep link may use this in place of the tag. */
  laneId?: string | null
  deadline: string | null
  note: string | null
  /** AQU-1969: for a validate assignment, the lines theirs to approve and the ones they have. */
  cellsTotal: number
  cellsDone: number
  createdAt: number
  /** AQU-1969: absent on older servers, which only had translate assignments. */
  kind?: AssignmentKind
  validation?: ValidationProgress
}

/**
 * Manager view: every open assignment across the org's active projects, with
 * project + derived progress attribution (maintainer+). One row per
 * assignment — AQU-494: a per-assignee aggregate couldn't say which project
 * an assignment belonged to.
 */
export async function getWorkload(jwt: string, orgId: number): Promise<OrgWorkloadAssignment[]> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/orgs/${orgId}/assignments/workload`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  if (!res.ok) throw new UserError(res.status, "", "org")
  return ((await res.json()) as { assignments: OrgWorkloadAssignment[] }).assignments
}

// AQU-2654: the editor asks for the caller's assignments twice on open (the
// workspace's own read and the assignments panel's, mounted in one commit).
// Callers in the same synchronous turn share the request; any later read
// (after an assignment changed) is a request of its own.
const myAssignmentReads = createSameTurnCoalescer<MyAssignment[]>()

/** Assignee inbox: the caller's open assignments in one project (any member). */
export function getMyAssignments(jwt: string, projectId: string): Promise<MyAssignment[]> {
  return myAssignmentReads.run(`${jwt}\n${projectId}`, () => fetchMyAssignments(jwt, projectId))
}

async function fetchMyAssignments(jwt: string, projectId: string): Promise<MyAssignment[]> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/projects/${encodeURIComponent(projectId)}/assignments/mine`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  if (!res.ok) throw new UserError(res.status, "", "project")
  return ((await res.json()) as { assignments: MyAssignment[] }).assignments
}

/** An open assignment the caller handed out (mirrors the server). */
export interface GivenAssignment {
  assignmentId: string
  /** Routes the unassign event's sync token; null when the scope resolved to no cells. */
  fileId: string | null
  assigneeUserId: number
  username: string | null
  scopeLabel: string
  /** '' = default lane. */
  targetLang: string
  cellsTotal: number
  cellsDone: number
  /** AQU-1969: absent on older servers. */
  kind?: AssignmentKind
}

/**
 * AQU-581: the open assignments the caller handed out in one project — what a
 * lane coordinator can take back. Any project member (only ever their own).
 */
export async function getAssignmentsGivenByMe(jwt: string, projectId: string): Promise<GivenAssignment[]> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/projects/${encodeURIComponent(projectId)}/assignments/given`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  if (!res.ok) throw new UserError(res.status, "", "project")
  return ((await res.json()) as { assignments: GivenAssignment[] }).assignments
}

/** An inbox assignment with its project name, from the org-wide read. */
export interface MyOrgAssignment extends MyAssignment {
  projectName: string
  /**
   * Media redesign slice 2: what the assignment's file delivers — its own over
   * its language's (question 276). Null when nobody has chosen; absent from an
   * older server. Both read as Text.
   */
  laneDelivers?: LaneDelivers | null
}

/**
 * Assignee inbox across a whole org in ONE request — the caller's open
 * assignments over all the org's active projects. Replaces the per-project
 * fan-out (one request per project). Any org member.
 */
export async function getMyAssignmentsForOrg(jwt: string, orgId: number): Promise<MyOrgAssignment[]> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/orgs/${orgId}/assignments/mine`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  if (!res.ok) throw new UserError(res.status, "", "org")
  return ((await res.json()) as { assignments: MyOrgAssignment[] }).assignments
}

/**
 * Manager view: per-assignee open workload + derived progress for ONE project
 * (maintainer+). Returns the same AssigneeWorkload shape as getWorkload() so
 * the Team card can reuse the same rendering.
 *
 * AQU-495: every caller of this function MUST re-invoke it (or otherwise
 * revalidate its own list state) after createAssignment()/unassignAssignment()
 * resolve — this is a plain-fetch AD-3 read, not subscribed to anything, so a
 * stale caller shows "no open assignments" until a manual page reload.
 * SWARM-TODO(AQU-495): ProjectOverview.tsx's "Team" card (org/ProjectOverview.tsx,
 * ~line 1177) wires `<AssignWork onAssigned={loadRow} />`, but `loadRow` only
 * re-fetches the org portfolio (`getPortfolio` → `setAudio`) — it never calls
 * `getProjectAssignments(jwt, id).then(setWorkload)`. That file is out of this
 * worktree's ownership (Lane B), so this is flagged rather than fixed here;
 * the one-line fix is to also re-run the `getProjectAssignments` effect (or
 * extract it into a `loadWorkload` callback and call both) from `onAssigned`.
 */
export async function getProjectAssignments(
  jwt: string,
  projectId: string,
): Promise<AssigneeWorkload[]> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/projects/${encodeURIComponent(projectId)}/assignments/all`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  if (!res.ok) throw new UserError(res.status, "", "project")
  return ((await res.json()) as { roster: AssigneeWorkload[] }).roster
}

/** AQU-1969: one open validate assignment on the Team card (mirrors the server). */
export interface ValidationAssignment {
  assignmentId: string
  assigneeUserId: number
  username: string | null
  scopeLabel: string
  /** The lane it is pinned to, as the legacy tag. */
  targetLang: string
  laneName?: string | null
  deadline: string | null
  validation: ValidationProgress
}

/**
 * AQU-1969: the Team card's whole read — the per-person translate roster
 * `getProjectAssignments` returns, plus each open validate assignment with its
 * assignee's own approvals, furthest behind first. One request: the server
 * answers both from the same route, behind the same floors. `validations` is
 * empty from a server that predates it.
 */
export async function getProjectTeamProgress(
  jwt: string,
  projectId: string,
): Promise<{ roster: AssigneeWorkload[]; validations: ValidationAssignment[] }> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/projects/${encodeURIComponent(projectId)}/assignments/all`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  if (!res.ok) throw new UserError(res.status, "", "project")
  const body = (await res.json()) as { roster: AssigneeWorkload[]; validations?: ValidationAssignment[] }
  return { roster: body.roster, validations: body.validations ?? [] }
}

/**
 * One live assignment covering ONE planning unit, with that person's OWN
 * progress inside it (mirrors UnitAssignment on the server — AQU-1278).
 *
 * Every count below is over that assignment's cells INSIDE THIS UNIT and
 * nothing else: `cellsTotal` is not the assignment's whole size, it is the
 * part of it that lands in the unit on screen. That is the only grain at which
 * "Anna: 940 of 950" can be read against the unit's own bar directly above it.
 *
 * All four are measured in the lane the caller asked for. `recorded` and
 * `audioValidated` were lane-independent until AQU-1591, when a take came to
 * belong to the lane it performs: a line voiced in one language no longer
 * reads as recorded in another.
 *
 * `targetLang` is the lane the ASSIGNMENT is pinned to (AQU-538 §3.5, '' = the
 * default lane), which need not be the lane being viewed — see
 * getUnitAssignments.
 */
export interface UnitAssignment {
  assignmentId: string
  assigneeUserId: number
  username: string | null
  scopeLabel: string
  targetLang: string
  /** Display name from the lane row. Absent on older servers. */
  laneName?: string | null
  deadline: string | null
  cellsTotal: number
  translated: number
  validated: number
  recorded: number
  audioValidated: number
  /** AQU-1969: absent on older servers, which only had translate assignments. */
  kind?: AssignmentKind
  /**
   * AQU-1969: a validate assignment's own approvals inside this unit, in the
   * ASSIGNMENT's lane (an approval belongs to one language). The four counts
   * above are still the unit's lines in the viewed lane; a validate row reads
   * this instead.
   */
  validation?: ValidationProgress
  /**
   * AQU-1278: the same counts per chapter, canonically ordered, so the panel
   * can name WHERE a person's outstanding work is and which chapters of the
   * unit nobody holds. Summing a column gives the aggregate above.
   *
   * OPTIONAL ON THE WIRE on purpose. The client and the workers deploy
   * separately, and a page talking to a worker that predates this field would
   * otherwise crash on `.map` rather than quietly drop one line of detail.
   */
  chapters?: UnitAssignmentChapter[]
}

/** One chapter's share of an assignment. `key` is a section key: "GEN 12". */
export interface UnitAssignmentChapter {
  key: string
  total: number
  translated: number
  validated: number
  recorded: number
  audioValidated: number
}

/**
 * Every live assignment covering one planning unit (AQU-1278), for the plan
 * inspector's "Assigned to" section.
 *
 * `sectionKey` is '' for a file-grain unit — the whole file, no section
 * predicate — and a Bible book code ("GEN") for a sub-file one. `lane` is the
 * lane the inspector is showing; '' is the default lane and, like every other
 * read in this app, is sent as an empty value rather than omitted so the
 * server never has to guess which lane "absent" meant.
 *
 * NOT FILTERED BY LANE, deliberately. The server returns assignments pinned to
 * OTHER lanes too, because their cells are spoken for either way and dropping
 * them would show an empty section on a unit that is fully assigned. Callers
 * label the odd ones out from each row's own `targetLang`.
 *
 * AD-3: a plain fetch, subscribed to nothing. A caller that creates or removes
 * an assignment must re-invoke this itself — see getProjectAssignments' note,
 * which this read shares word for word.
 */
export async function getUnitAssignments(
  jwt: string,
  projectId: string,
  fileId: string,
  sectionKey: string,
  lane: string,
): Promise<UnitAssignment[]> {
  const query = new URLSearchParams({ fileId, section: sectionKey, lane })
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/projects/${encodeURIComponent(projectId)}/assignments/unit?${query.toString()}`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  if (!res.ok) throw new UserError(res.status, "", "project")
  return ((await res.json()) as { assignments: UnitAssignment[] }).assignments
}

/**
 * Distinct chapters in a file (for the assign picker's chapter dropdown).
 * Natural-sorted server-side; each value feeds createAssignment's
 * `scope[].chapter` (→ resolver LIKE 'GEN 1:%') directly. Any project member.
 */
export async function getFileChapters(jwt: string, projectId: string, fileId: string): Promise<string[]> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/chapters`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  if (!res.ok) throw new UserError(res.status, "", "project")
  return ((await res.json()) as { chapters: string[] }).chapters
}

export class AssignmentEmitError extends Error {
  readonly status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.name = "AssignmentEmitError"
    this.status = status
  }
}

/**
 * POST one already-built assignment.* event to the sync-worker, mint its
 * sync token, and await server acceptance. Shared by createAssignment and
 * unassignAssignment. Throws AssignmentEmitError on transport failure or
 * server rejection (e.g. role too low → 403, surfaced from `rejected`).
 */
async function postAssignmentEvent(
  jwt: string,
  projectId: string,
  fileId: string,
  event: ReturnType<typeof buildRawEvent>,
): Promise<void> {
  const { token } = await fetchSyncToken(jwt, projectId, fileId)
  let res: Response
  try {
    res = await fetch(`${syncWorkerHttpOrigin()}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ events: [event] }),
    })
  } catch (err) {
    throw new AssignmentEmitError(err instanceof Error ? err.message : "network error")
  }
  if (!res.ok) {
    throw new AssignmentEmitError(`Request failed (HTTP ${res.status})`, res.status)
  }
  const body = (await res.json().catch(() => null)) as {
    accepted?: Array<{ id: string }>
    rejected?: Array<{ id: string; status: number; reason: string }>
  } | null
  const rejected = body?.rejected ?? []
  if (rejected.length > 0) {
    throw new AssignmentEmitError(rejected[0].reason || "event rejected", rejected[0].status)
  }
  if (!(body?.accepted ?? []).some((a) => a.id === event.id)) {
    throw new AssignmentEmitError("event was not accepted by the server")
  }
}

/**
 * One assigned unit of an assignment's scope:
 *   - `fileId` alone          -> every source line in the file ('books')
 *   - `fileId` + `chapter`    -> that chapter's lines ('chapters')
 *   - `fileId` + `cellIds`    -> exactly those lines ('cells', AQU-1628)
 *
 * `cellIds` are source cell ids, the same ids the editor selects by. Sending
 * the file alone for a selection is what AQU-1628 fixed: the assignee got the
 * whole file while the label still said "N segment(s)".
 */
export interface AssignmentScopeEntry {
  fileId: string
  chapter?: string
  cellIds?: string[]
}

/** How the server resolves `scope` into assignment_cells. */
export type AssignmentScopeKind = "books" | "chapters" | "cells"

export interface CreateAssignmentArgs {
  jwt: string
  projectId: string
  /** Any project file — the event is routed through this file's sync token
   *  (project-level semantics live in the scope payload). */
  fileId: string
  /** The manager's username (stamped as the event author; server re-verifies). */
  author: string
  assigneeUserId: number
  /** One book, chapter or explicit line set per entry. */
  scope: AssignmentScopeEntry[]
  scopeKind: AssignmentScopeKind
  scopeLabel: string
  /**
   * AQU-538 (§3.5): target-language lane to pin this assignment to. Omit or ''
   * for the default lane — the field is dropped from the event payload when ''.
   * `''` is that lane's `legacy_tag`, the permanent bridge for old events.
   */
  targetLang?: string
  /**
   * AQU-1601 / AQU-1612: the lane row's id, stamped beside `targetLang` when
   * the caller has the row. Omitted when the project has no lane rows yet
   * (before the AQU-1616 backfill). The two forms must name the same lane.
   */
  laneId?: string
  deadline?: string | null
  note?: string | null
  /** AQU-1969: omitted or 'translate' = today's assignment, the default. */
  kind?: AssignmentKind
}

/**
 * Emit one `assignment.create` event to the sync-worker and await acceptance.
 * Returns the new assignmentId. Throws AssignmentEmitError on transport failure
 * or server rejection (e.g. role too low → 403, surfaced from `rejected`).
 */
export async function createAssignment(args: CreateAssignmentArgs): Promise<string> {
  const assignmentId = uuidv7()
  // AQU-538 / AQU-729: omit the lane on the wire for the default lane.
  // '', a missing value, and the word "default" are that lane — the product
  // cannot store a lane named "default". An explicit tag is kept.
  const targetLang = laneTagForAssignment(args.targetLang)
  const laneId = args.laneId?.trim() || undefined
  const event = buildRawEvent({
    kind: "assignment.create",
    projectId: args.projectId,
    fileId: args.fileId,
    parentId: null,
    author: args.author,
    payload: {
      assignmentId,
      scopeKind: args.scopeKind,
      scope: args.scope,
      scopeLabel: args.scopeLabel,
      assigneeUserId: args.assigneeUserId,
      ...(targetLang ? { targetLang } : {}),
      ...(laneId ? { laneId } : {}),
      ...(args.deadline !== undefined ? { deadline: args.deadline } : {}),
      ...(args.note !== undefined ? { note: args.note } : {}),
      // AQU-1969: only a validate assignment names its kind, so a translate
      // assignment's event is byte-for-byte what it was before kinds existed.
      ...(args.kind === "validate" ? { kind: "validate" } : {}),
    },
  })

  await postAssignmentEvent(args.jwt, args.projectId, args.fileId, event)
  return assignmentId
}

export interface BulkFileAssignmentEntry {
  fileId: string
  /** Pre-built label for this file's own assignment row, e.g. "Season 2 · Episode 3". */
  scopeLabel: string
}

export interface CreateBulkFileAssignmentsArgs {
  jwt: string
  projectId: string
  author: string
  assigneeUserId: number
  entries: BulkFileAssignmentEntry[]
  /** One deadline applied to every assignment created by this call (AQU-497). */
  deadline?: string | null
  /** AQU-538 (§3.5): one lane applied to every assignment in the batch. */
  targetLang?: string
  note?: string | null
  /** AQU-1969: one kind applied to every assignment in the batch. */
  kind?: AssignmentKind
}

export interface BulkFileAssignmentResult {
  fileId: string
  assignmentId?: string
  error?: string
}

/**
 * AQU-497: assign a whole season/book group to one member in a single PM
 * action. Emits ONE `assignment.create` event PER file rather than a single
 * event with a multi-file `scope[]` — deliberately, so that:
 *   (1) each file keeps its own cells_total/cells_done row in the workload
 *       projection (a PM tracking a season's progress needs per-episode
 *       completion, not one blob counter mixing N files' cells — see
 *       AQU-494's "one row per assignment, not per assignee" precedent), and
 *   (2) `unassignAssignment` — which only closes a whole assignment_id, there
 *       is no per-cell/per-file unassign primitive — can remove ONE file's
 *       assignment without touching its season-mates, satisfying "individual
 *       units remain individually removable afterward".
 * The trade-off: this is N sync-worker requests instead of 1. Assignment
 * creation is a deliberate, low-frequency manager action (see file banner
 * comment), so that cost is acceptable; each entry is independent, so one
 * failing does not roll back the others — callers should surface partial
 * failure (see `error` per result) rather than treating this as atomic.
 */
export async function createBulkFileAssignments(
  args: CreateBulkFileAssignmentsArgs,
): Promise<BulkFileAssignmentResult[]> {
  const results = await Promise.allSettled(
    args.entries.map((entry) =>
      createAssignment({
        jwt: args.jwt,
        projectId: args.projectId,
        fileId: entry.fileId,
        author: args.author,
        assigneeUserId: args.assigneeUserId,
        scope: [{ fileId: entry.fileId }],
        scopeKind: "books",
        scopeLabel: entry.scopeLabel,
        targetLang: args.targetLang,
        deadline: args.deadline,
        note: args.note,
        kind: args.kind,
      }),
    ),
  )
  return results.map((r, i) => {
    const fileId = args.entries[i].fileId
    if (r.status === "fulfilled") return { fileId, assignmentId: r.value }
    const reason = r.reason
    const error = reason instanceof Error ? reason.message : String(reason)
    return { fileId, error }
  })
}

export interface UnassignAssignmentArgs {
  jwt: string
  projectId: string
  /** A file within the project — routes the sync token (project-level
   *  semantics live in the payload, same convention as createAssignment). */
  fileId: string
  /** The caller's username (stamped as the event author; server re-verifies). */
  author: string
  assignmentId: string
}

/**
 * Emit one `assignment.unassign` event to soft-close an assignment (AQU-494:
 * "remove"/"clear" an assignment from the team-workload view). Works
 * regardless of the assignment's progress — completed or not, this just sets
 * `unassigned_at` server-side; it never touches assignment_cells or the
 * underlying cells, so validated work is untouched. Awaits server acceptance;
 * throws AssignmentEmitError on transport failure or rejection (e.g. role too
 * low → 403).
 */
export async function unassignAssignment(args: UnassignAssignmentArgs): Promise<void> {
  const event = buildRawEvent({
    kind: "assignment.unassign",
    projectId: args.projectId,
    fileId: args.fileId,
    parentId: null,
    author: args.author,
    payload: { assignmentId: args.assignmentId },
  })
  await postAssignmentEvent(args.jwt, args.projectId, args.fileId, event)
}

/** One person on one planning unit — a board row's avatar chip (mirrors the server). */
export interface UnitAssignee {
  fileId: string
  /** '' for a whole file, a book code for a book inside a Scripture file. */
  sectionKey: string
  userId: number
  username: string | null
}

/**
 * AQU-1278, round 6: who is on EVERY unit of a project, in one read, so the
 * board can draw its avatar chips from the first paint instead of learning a
 * unit's people only once its inspector has been opened. Same floor as
 * `getUnitAssignments`: below it the server answers 403 and the board draws
 * no chips at all rather than wrong ones.
 */
export async function getProjectUnitAssignees(jwt: string, projectId: string): Promise<UnitAssignee[]> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/projects/${encodeURIComponent(projectId)}/assignments/units`,
    { headers: { Authorization: `Bearer ${jwt}` } },
  )
  if (!res.ok) throw new UserError(res.status, "", "project")
  return ((await res.json()) as { assignees: UnitAssignee[] }).assignees
}
