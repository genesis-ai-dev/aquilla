// Projects routes — codex-web's authoritative project surface. Ported from
// frontier-server's `cloudflare/src/routes/projects.ts` (origin/main) but
// scoped to what codex-web actually uses: no `/progress/*`, no GitLab.
//
// Mounted at /api/v2/projects in src/index.ts. Routes:
//
//   POST   /                              create project (server-side row)
//   GET    /                              list caller's projects
//   GET    /:projectId                    project state + role + file list
//   POST   /:projectId/archive            move to Trash (owner-only)
//   DELETE /:projectId/archive            restore from Trash (owner-only)
//   GET    /:projectId/members            effective member list
//   POST   /:projectId/members            add member by username
//   DELETE /:projectId/members/:userId    remove direct member
//   DELETE /:projectId/files/:fileId      drop file projection (contributor+)
//   POST   /:projectId/invites            mint share-link invite
//   GET    /:projectId/invites            list active (unused+unexpired) invites
//   GET    /invite-preview/:token         JoinPage prefill (public)
//   POST   /accept-invite                 joiner redeems
//   DELETE /:projectId/invites/:token     revoke an unused invite
//
// All non-public routes apply `authMiddleware`. Routes that touch
// `c.env.AQUILLA_PG` no-op gracefully if the binding is absent (test envs).

import { parseFileLabel } from "../../../shared/tools/file-extension"
import { Hono } from "hono"
import { roleRequiredBody } from "../lib/role-denial"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { authMiddleware, optionalCaller, type AuthHonoEnv } from "../middleware/auth"
import {
  INVITE_MIN_ROLE,
  LINK_ROLE_CAP,
  ROLE,
  type AuthUser,
  type Env,
  type ProjectInviteRow,
  type ProjectRow,
} from "../types"
import {
  ALL_ROLE_LEVELS,
  isCanonicalRoleLevel,
  isLinkRoleLevel,
  forgetProjectRole,
  ORG_WIDE_ACCESS_FLOOR,
  resolveGenuineProjectRole,
  resolveProjectRole,
  resolveProjectRoleIncludingArchived,
  ROLE_NAMES,
} from "../services/project-permissions"
import {
  LAST_PROJECT_OWNER_MESSAGE,
  removingDirectOwnerLeavesNone,
} from "../services/last-project-owner"
import {
  getAssignmentsGivenBy,
  getFileChapters,
  getMyAssignments,
  getProjectAssignmentRoster,
  getProjectUnitAssignees,
  getProjectValidationAssignments,
  getUnitAssignments,
  resolveTargetLaneId,
} from "../services/assignments"
import {
  bumpOrgActivity,
  canViewMemberProgress,
  canViewRoster,
  clampProjectDirectoryLimit,
  decodeProjectDirectoryCursor,
  DEFAULT_COMMENT_FLOORS,
  DEFAULT_TERMBASE_EDIT_MIN_ROLE,
  DEFAULT_LANGUAGE_EDIT_MIN_ROLE,
  encodeProjectDirectoryCursor,
  getCommentFloors,
  attachGroupProject,
  getOrgMemberRole,
  getOrCreateUserOrg,
  getProjectRosterListFloor,
  getProjectVisibilityFloors,
  type VisibilityFloors,
  getTermbaseEditMinRole,
  getLanguageEditMinRole,
  listEffectiveProjectMembers,
} from "../services/org-permissions"
import { loadTeamsInOrg, TEAM_ATTACH_DEFAULT_ROLE, TEAM_CREATE_MIN_ROLE } from "../services/team-roles"
import { loadLaneMateIds, selectMentionCandidates } from "../services/mention-candidates"
import { hasActiveElevation, isPlatformAdminEmail } from "../middleware/platform-admin"
import { projectElevationDenial } from "../services/elevation-gate"
import { resolveInviteToken } from "../services/invite-ref"
import { lookupUserByUsernameOrEmail } from "../services/user-lookup"
import { looksLikeEmail, maskEmail } from "../../../db/shared/mask-email"
import { auditMembershipChange, isAdminActor, priorMembershipRole } from "../services/admin-audit"
import { sendProjectInviteEmail } from "../services/email"
import {
  applyInviteLaneScopes,
  MAX_INVITE_SCOPE_LANES,
  MAX_LANE_VALUE_LENGTH,
  parseScopeLanes,
  serializeScopeLanes,
} from "../services/invite-scopes"
import { emailBoundInviteUnverified } from "../services/verified-email-invite"
import {
  notifySyncWorkerOfMemberRemoval,
  notifySyncWorkerOfMemberRoleChange,
} from "../services/sync-worker-notify"
import { loadLinkFileIds } from "../services/source-linking"
import {
  applyDirectAddLaneGrants,
  grantCurrentLanesToMember,
  reconcileMemberProjectLanes,
  replaceMemberLaneScopes,
  syncMemberLaneGrants,
} from "../services/lane-grants"
import { resolveExplicitLaneChoice } from "../services/lane-choice"
import { createProjectShared } from "../../../db/shared/projects"
import { readLaneTag } from "../../../db/shared/lane-ref"
import { countedFileSql } from "../../../db/shared/counted-files"
import { readDeclaredLanguages } from "../../../db/shared/file-declared-languages"
import { loadRosterOrigins, type RosterOrigin } from "../services/roster-origins"
import { markProjectSyncLinksDirty } from "../../../db/shared/progress-sync-dirty"
import { pushDirtyLinksAfterResponse } from "../lib/integrations/push"
import { ViewerScope, redactOrgCrumbs } from "../services/access-payload"

const projects = new Hono<AuthHonoEnv>()

function roleNameFor(level: number): string {
  return ROLE_NAMES[level] ?? `level_${level}`
}

interface FileProjection {
  id: string
  name: string
  /** AQU-1937: files.meta.extension.label — the name an extension asked the
   *  app to SHOW ("Titus · ULT"). `name` stays the stored, imported name. */
  displayLabel?: string
  type: string
  cellCount: number
  /** The files-table `role` column, forwarded raw. `type` above already folds
   *  it in as a fallback, which is lossy: a `role: "audio-cues"` sibling has
   *  `kind: "vtt"`, so `type` reads "vtt" like any other subtitle file and the
   *  client cannot tell the two apart. The client's isAudioCueFile needs the
   *  unfolded value, and this endpoint is the cold load — the only place a
   *  freshly-opened browser learns a file exists. */
  role?: string
  /** The file this one hangs off (`files.anchor_file_id`): for an audio-cue
   *  sibling, the text file whose timeline its cues annotate. The sibling is
   *  hidden from every list, so without this it is unreachable. */
  anchorFileId?: string
  bookCode?: string
  hasScriptureContent?: boolean
  /** Sidebar folder. Read from files.meta, or recovered from a Biblica profile on the file or its cells. */
  corpusMarker?: string
  /** Importer profile stamped on parserVersion, without the @version suffix.
   *  Re-import uses it to reopen the same importer. */
  importProfile?: string
  /** AQU-1569: hand-placed position within the file's sidebar group, from
   *  files.meta.sortIndex. Fractional on purpose; absent until someone
   *  reorders that group, which is what keeps an untouched project sorting
   *  exactly as it did before the feature existed. */
  sortIndex?: number
  /** Timeline-segment-model order lens, read from files.meta. Omitted when
   *  unset → client treats as 'sequence'. */
  orderedBy?: string
  /** AQU-1596: what this file's header claimed, as import information. It is
   *  not the language of any lane and may disagree with one — a language shown
   *  to a user comes off the lane row, never off here. */
  declaredSourceLanguage?: string
  declaredTargetLanguage?: string
  sourceTextDirection?: "ltr" | "rtl"
  targetTextDirection?: "ltr" | "rtl"
  /** Linked core video, read from files.meta like the fields above. AQU-646:
   *  the client has mapped this since the timeline shipped, but it was never
   *  sent — so a linked video never reached the app at all, and the editor's
   *  video surface was dead on every cold load. */
  coreMediaUrl?: string
  /** The file's audio timing mode (file.timing.set), read from files.meta.
   *  Omitted when unset → client falls back to the project-level default. */
  timingMode?: "dubbing" | "audioFirst"
  /** COMEANDSEE slice 2 (Q84): the file's own Delivers (file.delivers.set),
   *  read from files.meta. Omitted when it has none. */
  delivers?: "text" | "audio" | "text_and_audio"
  /** The file's added references (file.references.set), read from
   *  files.meta: the other files it shows as read-only rows. Omitted when none. */
  references?: string[]
  /**
   * What the audio-VTT import did about drift, read from
   * `meta.aquillaImport.audioVtt.timebase`. Only ever present on an audio-cue
   * sibling, and only when the import measured something.
   *
   * AQU-646 (2026-08-19): the measurement had been recorded since the timebase
   * check shipped and NEVER SENT — the sync-worker's files-read route forwards
   * it, but the project record's files come through here, so the project
   * report showed "No record of a timing check" for episodes that were in fact
   * corrected. Same class of bug as coreMediaUrl above, found the same way: a
   * field the client mapped that no route ever produced.
   */
  audioVttTimebase?: { fromFps?: string; toFps?: string; scale: number }
  /** Per-track deltas keyed by track id (file.track.set), read from files.meta
   *  — NEVER the full track list, which the client derives. Omitted when unset
   *  → client draws the three defaults. Shape is spelled out structurally
   *  rather than imported from the client's tracks.ts: `kind` stays a bare
   *  string here on purpose, so a kind persisted by a newer client survives the
   *  round trip instead of being narrowed away. */
  trackOverrides?: Record<string, { kind?: string; name?: string; order?: number; groupId?: string }>
}

/**
 * Pull file projections for the given project ids from codex-db, grouped by
 * project_id. Returns an empty map if the binding is absent (tests/dev).
 */
// Exported for its test alone. This projection has now lost two fields
// silently — coreMediaUrl (found because the video pane was dead on every cold
// load) and audioVttTimebase (found because the project report said "no timing
// check" about corrected episodes) — and both had the same shape: the client
// mapped a field no route ever produced, and nothing anywhere could notice.
// A direct test over a seeded row is the thing that notices.
//
// `recoverCellProfiles` reads `cells` for files whose meta never recorded an
// import profile. Only the single-project route asks for it (AQU-2281): the
// open workspace's sidebar folders and re-import menu are the only readers,
// and they read GET /api/v2/projects/:id. The list route serves session boot
// across every accessible project, where even a bounded probe per file is
// tens of thousands of cell reads.
export async function loadFilesByProject(
  env: AuthHonoEnv["Bindings"],
  projectIds: string[],
  options: { recoverCellProfiles?: boolean } = {},
): Promise<Map<string, FileProjection[]>> {
  const byProject = new Map<string, FileProjection[]>()
  if (!env.AQUILLA_PG || projectIds.length === 0) return byProject

  const placeholders = projectIds.map(() => "?").join(",")
  const rows = await env.AQUILLA_PG.prepare(
    `SELECT id, project_id, name, kind, role, book_code, anchor_file_id, cell_count, meta
       FROM files
      WHERE project_id IN (${placeholders})
        AND deleted_at IS NULL
      ORDER BY LOWER(name)`,
  )
    .bind(...projectIds)
    .all<{
      id: string
      project_id: string
      name: string
      kind: string | null
      role: string | null
      book_code: string | null
      anchor_file_id: string | null
      cell_count: number | null
      meta: string | null
    }>()

  for (const f of rows.results ?? []) {
    const list = byProject.get(f.project_id) ?? []
    // Timeline-segment-model: order lens lives in meta (JSON), same as langs.
    let orderedBy: string | undefined
    let declaredSourceLanguage: string | undefined
    let declaredTargetLanguage: string | undefined
    let sourceTextDirection: "ltr" | "rtl" | undefined
    let targetTextDirection: "ltr" | "rtl" | undefined
    let hasScriptureContent: boolean | undefined
    let corpusMarker: string | undefined
    let importProfile: string | undefined
    let sortIndex: number | undefined
    let coreMediaUrl: string | undefined
    let timingMode: "dubbing" | "audioFirst" | undefined
    let delivers: "text" | "audio" | "text_and_audio" | undefined
    let references: string[] | undefined
    let audioVttTimebase: FileProjection["audioVttTimebase"]
    let trackOverrides: FileProjection["trackOverrides"]
    let displayLabel: string | undefined
    if (f.meta) {
      try {
        const m = JSON.parse(f.meta) as {
          orderedBy?: string
          coreMediaUrl?: unknown
          timingMode?: unknown
          delivers?: unknown
          references?: unknown
          trackOverrides?: unknown
          source_text_direction?: string
          target_text_direction?: string
          sourceTextDirection?: string
          targetTextDirection?: string
          aquillaImport?: {
            hasScriptureContent?: unknown
            audioVtt?: { timebase?: unknown }
          }
          corpusMarker?: unknown
          parserVersion?: unknown
          sortIndex?: unknown
          extension?: { label?: unknown }
        }
        displayLabel = parseFileLabel(m.extension?.label) ?? undefined
        if (m.orderedBy) orderedBy = m.orderedBy
        // AQU-1596: read through the declared-languages contract, which
        // prefers the canonical keys and still accepts the legacy spellings
        // that untouched blobs carry.
        const declared = readDeclaredLanguages(m)
        declaredSourceLanguage = normalizeLanguage(declared.declaredSourceLanguage ?? undefined)
        declaredTargetLanguage = normalizeLanguage(declared.declaredTargetLanguage ?? undefined)
        sourceTextDirection = normalizeTextDirection(m.source_text_direction ?? m.sourceTextDirection)
        targetTextDirection = normalizeTextDirection(m.target_text_direction ?? m.targetTextDirection)
        if (m.aquillaImport?.hasScriptureContent === true) hasScriptureContent = true
        corpusMarker = resolveCorpusMarker(m.corpusMarker, m.parserVersion)
        importProfile = importProfileFrom(m.parserVersion)
        // AQU-1569: only a finite number is a position. A string / NaN /
        // Infinity in the blob reads as "never reordered" rather than being
        // forwarded for the client's comparator to choke on.
        if (typeof m.sortIndex === "number" && Number.isFinite(m.sortIndex)) sortIndex = m.sortIndex
        if (typeof m.coreMediaUrl === "string" && m.coreMediaUrl.trim()) coreMediaUrl = m.coreMediaUrl
        if (m.timingMode === "dubbing" || m.timingMode === "audioFirst") timingMode = m.timingMode
        if (m.delivers === "text" || m.delivers === "audio" || m.delivers === "text_and_audio") delivers = m.delivers
        if (Array.isArray(m.references)) {
          const ids = m.references.filter((id): id is string => typeof id === "string" && id.length > 0)
          if (ids.length > 0) references = ids
        }
        // `scale` is the only required field: a drift measured from the words
        // is exact even when neither frame rate could be named, so the labels
        // are optional by design and a record without a finite scale is noise.
        const tb = m.aquillaImport?.audioVtt?.timebase
        if (tb && typeof tb === "object") {
          const t = tb as { fromFps?: unknown; toFps?: unknown; scale?: unknown }
          if (typeof t.scale === "number" && Number.isFinite(t.scale)) {
            audioVttTimebase = {
              ...(typeof t.fromFps === "string" ? { fromFps: t.fromFps } : {}),
              ...(typeof t.toFps === "string" ? { toFps: t.toFps } : {}),
              scale: t.scale,
            }
          }
        }
        // Shape-checked, not value-checked: an array is `typeof "object"` and
        // would reach the client's merge as a map with numeric keys, and the
        // delete projection can leave an empty map behind, which means the same
        // thing as no key at all. Contents pass through untouched — the client's
        // mergeTrackOverrides is the one validator.
        if (
          typeof m.trackOverrides === "object" &&
          m.trackOverrides !== null &&
          !Array.isArray(m.trackOverrides) &&
          Object.keys(m.trackOverrides).length > 0
        ) {
          trackOverrides = m.trackOverrides as FileProjection["trackOverrides"]
        }
      } catch {
        // malformed meta → leave orderedBy unset (client defaults to sequence)
      }
    }
    list.push({
      id: f.id,
      name: f.name,
      // `file_type` collapsed into role + kind (0012); derive a compatible value.
      type: f.kind ?? f.role ?? "codex",
      cellCount: f.cell_count ?? 0,
      ...(f.role ? { role: f.role } : {}),
      ...(f.anchor_file_id ? { anchorFileId: f.anchor_file_id } : {}),
      ...(f.book_code ? { bookCode: f.book_code } : {}),
      ...(hasScriptureContent ? { hasScriptureContent: true } : {}),
      ...(corpusMarker ? { corpusMarker } : {}),
      ...(importProfile ? { importProfile } : {}),
      // Not a truthiness check: 0 is a perfectly ordinary position (it is what
      // a renumber stamps on the first file), and `...(0 ? …)` would drop it.
      ...(sortIndex !== undefined ? { sortIndex } : {}),
      ...(orderedBy ? { orderedBy } : {}),
      ...(declaredSourceLanguage ? { declaredSourceLanguage } : {}),
      ...(declaredTargetLanguage ? { declaredTargetLanguage } : {}),
      ...(sourceTextDirection ? { sourceTextDirection } : {}),
      ...(targetTextDirection ? { targetTextDirection } : {}),
      ...(coreMediaUrl ? { coreMediaUrl } : {}),
      ...(timingMode ? { timingMode } : {}),
      ...(delivers ? { delivers } : {}),
      ...(references ? { references } : {}),
      ...(audioVttTimebase ? { audioVttTimebase } : {}),
      ...(trackOverrides ? { trackOverrides } : {}),
      ...(displayLabel ? { displayLabel } : {}),
    })
    byProject.set(f.project_id, list)
  }

  // Older Biblica imports stamped the profile on every source cell and left
  // files.meta empty, so the sidebar had no folder and re-import opened the
  // general upload. One source cell's profile is enough, and only files that
  // never recorded a parserVersion are looked up.
  //
  // AQU-2281: each file reads its first few source cells in index order and
  // stops there. Asking for "any stamped source cell" instead read every
  // source cell of every file that has none — nearly all of them — which cost
  // GET /api/v2/projects 30–90 s. Every imported source cell carries the
  // stamp, so the first few find it; the margin past one covers a cell added
  // by hand that sorts ahead of the imported ones.
  const missingProfile = options.recoverCellProfiles
    ? [...byProject.values()].flat().filter((file) => !file.importProfile)
    : []
  if (missingProfile.length > 0) {
    const fileIds = missingProfile.map((file) => file.id)
    const filePlaceholders = fileIds.map(() => "?").join(",")
    const profileRows = await env.AQUILLA_PG.prepare(
      `SELECT f.id AS file_id,
              (SELECT s.profile_id
                 FROM (SELECT c.metadata->'aquillaImport'->>'profileId' AS profile_id
                         FROM cells c
                        WHERE c.project_id = f.project_id
                          AND c.file_id = f.id
                          AND c.side = 'source'
                        ORDER BY c.lane_id, c.cell_id
                        LIMIT ${CELL_PROFILE_PROBE_ROWS}) s
                WHERE s.profile_id IS NOT NULL
                LIMIT 1) AS profile_id
         FROM files f
        WHERE f.project_id IN (${placeholders})
          AND f.id IN (${filePlaceholders})`,
    )
      .bind(...projectIds, ...fileIds)
      .all<{ file_id: string; profile_id: string }>()
    const profileByFile = new Map<string, string>()
    for (const row of profileRows.results ?? []) {
      const id = row.profile_id?.trim()
      if (id) profileByFile.set(row.file_id, id)
    }
    for (const file of missingProfile) {
      const profile = profileByFile.get(file.id)
      if (!profile) continue
      file.importProfile = profile
      if (!file.corpusMarker) {
        const folder = BIBLICA_PROFILE_FOLDERS[profile]
        if (folder) file.corpusMarker = folder
      }
    }
  }
  return byProject
}

/** Source cells read per file when recovering a legacy import profile. */
const CELL_PROFILE_PROBE_ROWS = 8

function normalizeTextDirection(value: string | undefined): "ltr" | "rtl" | undefined {
  return value === "ltr" || value === "rtl" ? value : undefined
}

const BIBLICA_PROFILE_FOLDERS: Readonly<Record<string, string>> = {
  "builtin:biblica-study-notes": "Biblica Study Notes",
  "builtin:biblica-treasure-hunt": "Treasure Hunt Bible",
  "builtin:biblica-reach4life": "Reach 4 Life",
  "builtin:biblica-ebl": "Equipping Biblical Leaders",
}

function importProfileFrom(parserVersion: unknown): string | undefined {
  if (typeof parserVersion !== "string") return undefined
  const id = parserVersion.split("@")[0]?.trim()
  return id || undefined
}

function resolveCorpusMarker(explicit: unknown, parserVersion: unknown): string | undefined {
  if (typeof explicit === "string") {
    const trimmed = explicit.trim()
    if (trimmed) return trimmed
  }
  if (typeof parserVersion !== "string") return undefined
  return BIBLICA_PROFILE_FOLDERS[parserVersion.split("@")[0]]
}

function normalizeLanguage(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed || undefined
}

/** Best-effort notify aquilla-sync-worker that a project was (un)archived. */
async function notifySyncWorkerOfArchive(
  env: AuthHonoEnv["Bindings"],
  projectId: string,
  archivedAt: string | null,
  deletedBy: string | null,
): Promise<void> {
  if (!env.SYNC_WORKER_URL || !env.SYNC_SECRET_KEY) return
  try {
    await fetch(
      `${env.SYNC_WORKER_URL.replace(/\/$/, "")}/admin/projects/${encodeURIComponent(projectId)}/archive`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.SYNC_SECRET_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ archivedAt, deletedBy }),
      },
    )
  } catch (err) {
    console.warn(`sync-worker archive notification failed for ${projectId}:`, err)
  }
}

// ──────────────────────────────────────────────────────────────────────────
// POST /api/v2/projects — create a server-side project row
// ──────────────────────────────────────────────────────────────────────────

const createProjectSchema = z.object({
  id: z.string().min(1).max(256),
  name: z.string().min(1).max(256),
  orgId: z.number().int().optional(),
  // AQU-1352 P2 (spec §3.5, D4): teams in orgId to create the project into.
  teamIds: z.array(z.number().int()).max(50).optional(),
})

projects.post(
  "/",
  authMiddleware,
  zValidator("json", createProjectSchema),
  async (c) => {
    const user = c.get("user")
    const body = c.req.valid("json")

    let orgId: number | null = null
    const teamIds = [...new Set(body.teamIds ?? [])]
    if (teamIds.length > 0 && body.orgId == null) {
      return c.json({ error: "teamIds requires orgId" }, 400)
    }
    if (body.orgId != null) {
      // Creating into a specific org is an org-level function: require the
      // caller's org role >= maintainer (see spec Risk 3) OR, AQU-1352 D4,
      // a team role >= project lead on EVERY selected team (at least one).
      // AQU-1540: both checks use genuine roles. A platform admin who passes
      // neither needs an active elevation, like the team routes (AQU-1322).
      const orgRole = await getOrgMemberRole(c.env, body.orgId, user.id)
      const teamRoles = await loadTeamsInOrg(c.env, body.orgId, teamIds, user.id)
      if (teamRoles.size !== teamIds.length) {
        return c.json({ error: "every team must belong to this org" }, 400)
      }
      const leadsEveryTeam = teamRoles.size > 0 &&
        [...teamRoles.values()].every((r) => r != null && r >= TEAM_CREATE_MIN_ROLE)
      const genuinelyAllowed = (orgRole != null && orgRole >= ROLE.MAINTAINER) || leadsEveryTeam
      if (!genuinelyAllowed && await isPlatformAdminEmail(c.env, user.email)) {
        if (!(await hasActiveElevation(c))) {
          return c.json(
            { error: "elevation required to create a project in an org with platform-admin access" },
            403,
          )
        }
      } else if (!genuinelyAllowed) {
        // Name the org only for a member: a non-member must not learn it (spec §3.9 rule 4).
        const org = orgRole == null
          ? null
          : await c.env.AQUILLA_PG.prepare("SELECT name FROM organizations WHERE id = ?")
            .bind(body.orgId)
            .first<{ name: string | null }>()
        return c.json(
          roleRequiredBody(
            "org role >= maintainer, or team role >= project lead on every selected team, required to create a project here",
            ROLE.MAINTAINER,
            orgRole == null ? null : { level: orgRole, source: "org" },
            org?.name ? [org.name] : undefined,
          ),
          403,
        )
      }
      orgId = body.orgId
    } else {
      try {
        orgId = (await getOrCreateUserOrg(c.env, user)).id
      } catch (err) {
        console.warn("personal org setup failed; creating project without org:", err)
      }
    }

    let inserted: boolean
    try {
      // Row write is shared with sync-worker's receipt-only CreateProject
      // command (db/shared/projects.ts). AQU-2357: that write includes the
      // creator's ordinary Owner grant. created_by stays history only.
      const created = await createProjectShared(c.env.AQUILLA_PG, {
        projectId: body.id,
        name: body.name,
        orgId,
        createdBy: user.id,
      })
      inserted = created.inserted
    } catch (err) {
      console.error("project create failed:", err)
      return c.json({ error: "create failed" }, 500)
    }
    if (!inserted) {
      // The id is client-chosen and not secret. Only the creator's own retry of
      // a create that already landed is benign; it wrote nothing new.
      const existing = await c.env.AQUILLA_PG
        .prepare("SELECT created_by FROM projects WHERE id = ?")
        .bind(body.id)
        .first<{ created_by: number | string | null }>()
      if (existing == null || String(existing.created_by) !== String(user.id)) {
        return c.json({ error: "a project with this id already exists" }, 409)
      }
    }

    // [Pen test 2026-11-26] A replay is authorised by `created_by`, which is
    // history only (AQU-2357), and the create gate above never looks at the
    // project. So a creator later removed from the project, narrowed to one
    // lane, or whose team was detached could replay the create to re-attach
    // their team as a Viewer grant and read every lane again. On a replay,
    // re-attach only for a caller who still holds Owner on the project now —
    // the original retry-after-partial-failure case. Genuine role: an
    // operator's blanket platform Owner does not count here.
    const mayAttachTeams = inserted ||
      ((await resolveGenuineProjectRole(c.env, user, body.id))?.level ?? 0) >= ROLE.OWNER

    // AQU-1352 P2: attach the selected teams at the attach dialog's default.
    // SWARM-TODO(AQU-1352): not transactional with the create; a failure here
    // leaves the project without its team and the caller as creator only.
    if (orgId != null && mayAttachTeams) {
      for (const teamId of teamIds) {
        await attachGroupProject(c.env, orgId, teamId, body.id, TEAM_ATTACH_DEFAULT_ROLE, user.id)
      }
    }

    // AQU-1540: audit a platform admin's create into a named org (no-op for
    // everyone else). Personal-org creates are the admin's own and stay unlogged.
    if (body.orgId != null && orgId != null) {
      await auditMembershipChange(c.env, user, {
        action: "project.create",
        where: { scope: "org", orgId },
        projectId: body.id,
        roleBefore: null,
        roleAfter: ROLE.OWNER,
      })
      for (const teamId of mayAttachTeams ? teamIds : []) {
        await auditMembershipChange(c.env, user, {
          action: "team.project.attach",
          where: { scope: "team", orgId, groupId: teamId },
          projectId: body.id,
          roleBefore: null,
          roleAfter: TEAM_ATTACH_DEFAULT_ROLE,
        })
      }
    }

    return c.json({
      id: body.id,
      name: body.name,
      orgId,
      role: { level: 700, name: "owner", source: "override" },
    })
  },
)

// ──────────────────────────────────────────────────────────────────────────
// GET /api/v2/projects — list caller's accessible projects + files
//
// Unparameterized (session boot / OrgContext): grants the caller actually
// holds. Platform operators do NOT receive the rest of the tenancy here —
// that dump made boot and every project table O(all projects).
//
// Picker mode (`q`, `limit`, and/or `cursor`): one page, name-keyset. Admins
// page the catalog; everyone else pages their accessible set. `?orgId=` still
// scopes to one org, and an admin listing that org still sees every project
// in it (bounded to the org, not the tenancy).
// ──────────────────────────────────────────────────────────────────────────

projects.get("/", authMiddleware, async (c) => {
  const user = c.get("user")

  const orgIdParam = c.req.query("orgId")
  const orgFilter = orgIdParam != null && orgIdParam !== "" ? Number(orgIdParam) : null

  if (orgFilter !== null && !Number.isInteger(orgFilter)) {
    return c.json({ error: "invalid orgId" }, 400)
  }

  const archivedParam = c.req.query("archived")
  const wantArchived = archivedParam === "true" || archivedParam === "1"
  const archivedClause = wantArchived ? "p.archived_at IS NOT NULL" : "p.archived_at IS NULL"

  // AQU-321: minRole filter — callers can pass ?minRole=600 to see only
  // projects where their resolved role >= the threshold (e.g. maintainer for
  // the invite picker). Ignored when isAdmin (admins resolve as 700 everywhere).
  const minRoleParam = c.req.query("minRole")
  const minRole = minRoleParam != null && minRoleParam !== "" ? Number(minRoleParam) : null
  if (minRole !== null && (!Number.isFinite(minRole) || minRole < 100 || minRole > 700)) {
    return c.json({ error: "invalid minRole" }, 400)
  }

  const qRaw = (c.req.query("q") ?? "").trim()
  const q = qRaw.toLowerCase()
  const limitRaw = c.req.query("limit")
  const cursorRaw = c.req.query("cursor")
  const pickerMode = limitRaw != null || cursorRaw != null || qRaw !== ""
  const cursor = cursorRaw ? decodeProjectDirectoryCursor(cursorRaw) : null
  if (cursorRaw && !cursor) return c.json({ error: "invalid cursor" }, 400)
  const pageLimit = pickerMode ? clampProjectDirectoryLimit(limitRaw) : null

  // Platform operators see every project in an org-scoped list, or one page
  // of the tenancy in picker mode. Unparameterized boot never bypasses.
  const isAdmin = await isPlatformAdminEmail(c.env, user.email)
  const adminBypass = isAdmin && (orgFilter !== null || pickerMode)
  const minRoleBind = minRole !== null && !adminBypass ? minRole : null

  // AD-12 max-wins across direct + group + org. Each path is
  // computed in the same query; role_level = MAX(coalesced levels). On a
  // tie, attribution credit goes in declaration order (override > group >
  // org) to match the resolver in project-permissions.ts.
  // created_by is history (AQU-2357), not a path.
  //
  // AQU-435: the org path is gated at ORG_WIDE_ACCESS_FLOOR (maintainer) in
  // BOTH the access predicate and the role computation — a sub-maintainer
  // org_members row neither reveals a project nor contributes to its
  // resolved role. Mirrors resolveProjectRole.
  //
  // Params (positional ?): 5 user.id binds + isAdmin + 2 orgFilter binds
  // + optional minRole / q / cursor / limit.
  //   ?1-?3  : user.id for LEFT JOIN conditions (pm, om, gm)
  //   ?4     : isAdmin (1/0) — platform operators bypass the access check
  //   ?5-?6  : user.id for WHERE access check (pm, om)
  //   ?7-?8  : orgFilter (IS NULL bypass + equality)
  //   ?9-?10 : minRole (IS NULL bypass + threshold)
  // AQU-1274: the org path's contribution to max-wins, as SQL. Must stay
  // equivalent to db/shared/project-roles.ts::orgPathContribution — this list
  // endpoint is where `project.syncRole` comes from, so if it disagrees with
  // the single-project resolver the SPA gates panels on the wrong role (which
  // is how the Biblica ETT report surfaced). Maintainer+ contributes outright;
  // below that the org role only stops a team attachment from demoting, so it
  // contributes when a group grant exists and no explicit direct grant does.
  // Contains no `?` placeholders, so positional binds are unaffected.
  const orgContribSql = `CASE
              WHEN om.role_level >= ${ORG_WIDE_ACCESS_FLOOR} THEN om.role_level
              WHEN om.role_level IS NOT NULL
                AND pm.role_level IS NULL
                AND gg.max_grant IS NOT NULL THEN om.role_level
              ELSE 0 END`

  const extraWhere: string[] = []
  const extraBinds: unknown[] = []
  if (q) {
    extraWhere.push("strpos(lower(p.name), ?) > 0")
    extraBinds.push(q)
  }
  if (cursor) {
    extraWhere.push("(lower(p.name) > ? OR (lower(p.name) = ? AND p.id > ?))")
    extraBinds.push(cursor.name.toLowerCase(), cursor.name.toLowerCase(), cursor.id)
  }
  const extraWhereSql = extraWhere.length > 0 ? ` AND ${extraWhere.join(" AND ")}` : ""
  const limitSql = pageLimit != null ? " LIMIT ?" : ""
  if (pageLimit != null) extraBinds.push(pageLimit + 1)

  const rows = await c.env.AQUILLA_PG.prepare(
    `SELECT p.id, p.name, p.org_id, o.name AS org_name, p.archived_at, p.is_active,
            p.source_project_id,
            -- AQU-507: designated project manager (aliased pmu to avoid the
            -- project_members pm alias below; adds no positional bind).
            p.pm_user_id, pmu.username AS pm_username,
            -- AQU-696: when the caller was granted access, for the "New" badge
            -- on newly-shared projects. Honest coalesce of the direct-membership
            -- grant and the group grant (a group-granted project has no pm row,
            -- so returning null would hide the badge for exactly that case).
            COALESCE(pm.granted_at, gg.max_grant_at) AS granted_at,
            GREATEST(
              COALESCE(pm.role_level, 0),
              COALESCE(gg.max_grant,  0),
              ${orgContribSql}
            ) AS role_level,
            CASE
              WHEN pm.role_level IS NOT NULL
                AND pm.role_level >= COALESCE(gg.max_grant, 0)
                AND pm.role_level >= (${orgContribSql})
              THEN 'override'
              WHEN gg.max_grant IS NOT NULL
                AND gg.max_grant >= (${orgContribSql})
              THEN 'group'
              WHEN (${orgContribSql}) > 0
              THEN 'org'
              ELSE 'override'
            END AS role_source
       FROM projects p
       LEFT JOIN organizations o
         ON o.id = p.org_id
       LEFT JOIN users pmu
         ON pmu.id = p.pm_user_id
       LEFT JOIN project_members pm
         ON pm.project_id = p.id AND pm.user_id = ?
       LEFT JOIN org_members om
         ON om.org_id = p.org_id AND om.user_id = ?
       LEFT JOIN (
         SELECT gpg.project_id,
                MAX(gpg.role_level) AS max_grant,
                -- AQU-696: most-recent group grant time for this user, taken
                -- as the honest coalesce of the project→group grant and the
                -- user→group membership (whichever is present).
                MAX(COALESCE(gpg.granted_at, gm.added_at)) AS max_grant_at
           FROM group_project_grants gpg
           JOIN group_members gm
             ON gm.group_id = gpg.group_id
          WHERE gm.user_id = ?
          GROUP BY gpg.project_id
       ) gg
         ON gg.project_id = p.id
      WHERE ${archivedClause}
        AND (
          ?::int = 1
          OR pm.user_id = ?
          OR gg.max_grant IS NOT NULL
          OR (p.org_id IS NOT NULL AND om.user_id = ? AND om.role_level >= ${ORG_WIDE_ACCESS_FLOOR})
        )
        AND (?::bigint IS NULL OR p.org_id = ?::bigint)
        AND (?::int IS NULL OR GREATEST(
              COALESCE(pm.role_level, 0),
              COALESCE(gg.max_grant,  0),
              ${orgContribSql}
            ) >= ?)
        ${extraWhereSql}
      ORDER BY LOWER(p.name), p.id
      ${limitSql}`,
  )
    .bind(
      user.id, user.id, user.id,           // pm.user_id, om.user_id, gm.user_id
      adminBypass ? 1 : 0,                 // platform-operator bypass
      user.id, user.id,                    // WHERE: pm, om
      orgFilter, orgFilter,                // org filter (IS NULL bypass + equality)
      minRoleBind,                         // minRole IS NULL bypass
      minRoleBind,                         // minRole threshold
      ...extraBinds,
    )
    .all<{
      id: string
      name: string
      org_id: number | null
      org_name: string | null
      archived_at: string | null
      is_active: boolean
      source_project_id: string | null
      pm_user_id: number | null
      pm_username: string | null
      granted_at: string | null
      role_level: number
      role_source: "override" | "org" | "group"
    }>()

  const allRows = rows.results ?? []
  const hasMore = pageLimit != null && allRows.length > pageLimit
  const pageRows = hasMore ? allRows.slice(0, pageLimit) : allRows
  const last = pageRows[pageRows.length - 1]
  const nextCursor =
    hasMore && last ? encodeProjectDirectoryCursor(last.id, last.name) : null

  const projectIds = pageRows.map((r) => r.id)
  const filesByProject = await loadFilesByProject(c.env, projectIds)

  return c.json({
    projects: pageRows.map((row) => {
      // Platform operators resolve as owner everywhere (resolveProjectRole's
      // "platform" path); a genuine 700-level grant keeps its attribution.
      const role =
        isAdmin && row.role_level < 700
          ? { level: 700, name: roleNameFor(700), source: "platform" as const }
          : {
              level: row.role_level,
              name: roleNameFor(row.role_level),
              source: row.role_source,
            }
      return {
        id: row.id,
        name: row.name,
        orgId: row.org_id,
        orgName: row.org_name,
        archivedAt: row.archived_at,
        isActive: row.is_active,
        // AQU-478: see the single-project route's comment — this field was
        // declared on CloudProjectSummary but never actually populated.
        sourceProjectId: row.source_project_id,
        // AQU-696: null for own/creator projects (no grant row) — the client
        // treats absence as "not new".
        grantedAt: row.granted_at,
        // AQU-507: designated PM (null = unassigned). FK guarantees a username
        // whenever pm_user_id is set; guard defensively regardless.
        pm:
          row.pm_user_id != null && row.pm_username != null
            ? { id: row.pm_user_id, username: row.pm_username }
            : null,
        role,
        files: filesByProject.get(row.id) ?? [],
      }
    }),
    nextCursor,
  })
})

// ──────────────────────────────────────────────────────────────────────────
// GET /api/v2/projects/:projectId — project state + role + files
// ──────────────────────────────────────────────────────────────────────────

projects.get("/:projectId", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string

  const role = await resolveProjectRoleIncludingArchived(c.env, user, projectId)
  if (!role) return c.json({ error: "not found or no access" }, 403)

  const row = await c.env.AQUILLA_PG.prepare(
    `SELECT p.id, p.name, p.org_id, p.archived_at, p.archived_by, p.is_active,
            p.source_project_id, p.source_link_mode, p.source_link_consumes,
            p.source_link_gate, p.source_link_cursor,
            p.pm_user_id, pmu.username AS pm_username,
            u.username AS archived_by_username
       FROM projects p
       LEFT JOIN users u ON u.id = p.archived_by
       LEFT JOIN users pmu ON pmu.id = p.pm_user_id
      WHERE p.id = ?`,
  )
    .bind(projectId)
    .first<{
      id: string
      name: string
      org_id: number | null
      archived_at: string | null
      archived_by: number | null
      archived_by_username: string | null
      is_active: boolean
      source_project_id: string | null
      source_link_mode: string | null
      source_link_consumes: string | null
      source_link_gate: string | null
      source_link_cursor: number | string | null
      pm_user_id: number | null
      pm_username: string | null
    }>()

  if (!row) return c.json({ error: "not found" }, 404)

  const filesByProject = await loadFilesByProject(c.env, [projectId], { recoverCellProfiles: true })
  const files = filesByProject.get(projectId) ?? []

  // AQU-1559: a link that follows a fixed list of the upstream's files, and how
  // many files the upstream currently has — the two numbers the Source link card
  // reads as "N of M files". Null means the link follows the whole project, and
  // the card says so without needing a count, so the extra query is skipped for
  // every link made before this slice (and for every whole-project one since).
  //
  // Read in its own statement (`loadLinkFileIds`) rather than alongside the
  // project row above: `source_link_file_ids` arrives with migration 0127, and a
  // database that predates it would otherwise fail THIS select — the read behind
  // every project open — rather than just withholding the new field. Only asked
  // at all for a project that has an upstream.
  const sourceLinkFileIds = row.source_project_id
    ? await loadLinkFileIds(c.env, projectId)
    : null
  let sourceLinkUpstreamFileCount: number | null = null
  if (sourceLinkFileIds && row.source_project_id) {
    // AQU-1566: the files a person can pick, so a cue sheet or a caption
    // track's hidden content file never shows up as "3 of 5 files".
    const countRow = await c.env.AQUILLA_PG.prepare(
      `SELECT COUNT(*) AS n FROM files f WHERE f.project_id = ? AND ${countedFileSql("f")}`,
    )
      .bind(row.source_project_id)
      .first<{ n: number | string }>()
    sourceLinkUpstreamFileCount = countRow?.n != null ? Number(countRow.n) : null
  }

  // AQU-822: the org's effective termbase-edit floor travels with the project
  // so the client can gate the terminology UI (and its settings write) without
  // a second org-settings round trip. Server-authoritative either way — the
  // project-settings route re-resolves it on every terminology write.
  const termbaseEditMinRole =
    row.org_id != null
      ? await getTermbaseEditMinRole(c.env, row.org_id)
      : DEFAULT_TERMBASE_EDIT_MIN_ROLE

  // AQU-1083's org default used to ride here too, and moved to the project
  // SETTINGS response. An open editor re-reads its settings on a remote change
  // frame and on window focus; it never re-reads this record, so an org-level
  // flip could not reach a workspace that was already open.
  //
  // AQU-1086: same deal for the org's language-edit floor — the Project
  // Settings language fields and the Languages card gate on it, and the
  // project-settings route re-resolves it on every language write.
  const languageEditMinRole =
    row.org_id != null
      ? await getLanguageEditMinRole(c.env, row.org_id)
      : DEFAULT_LANGUAGE_EDIT_MIN_ROLE


  // AQU-1002: the org's comment floors ride along for the same reason — the
  // comments drawer and Comments page gate their controls off the project
  // record and have no org-settings read of their own. Advisory only:
  // sync-worker re-resolves both floors on every comment write.
  const commentFloors =
    row.org_id != null
      ? await getCommentFloors(c.env, row.org_id)
      : DEFAULT_COMMENT_FLOORS

  return c.json({
    id: row.id,
    name: row.name,
    orgId: row.org_id,
    termbaseEditMinRole,
    languageEditMinRole,
    commentCreateMinRole: commentFloors.commentCreateMinRole,
    commentResolveMinRole: commentFloors.commentResolveMinRole,
    archivedAt: row.archived_at,
    archivedBy: row.archived_by
      ? { id: row.archived_by, username: row.archived_by_username }
      : null,
    isActive: row.is_active,
    // AQU-478: surface the AD-9/AQU-476 link state so the client's
    // SourceLinkSection actually renders (it gates on sourceProjectId, which
    // this route previously never selected — the section was effectively
    // unreachable in production despite the client plumbing existing).
    sourceProjectId: row.source_project_id,
    sourceLinkMode: row.source_link_mode,
    sourceLinkConsumes: row.source_link_consumes,
    sourceLinkGate: row.source_link_gate,
    sourceLinkCursor: row.source_link_cursor != null ? Number(row.source_link_cursor) : null,
    // AQU-1559: null = this link follows the whole upstream project (the
    // pre-slice behaviour); a list = it follows exactly those upstream files.
    sourceLinkFileIds,
    sourceLinkUpstreamFileCount,
    // AQU-507: designated PM (null = unassigned).
    pm:
      row.pm_user_id != null && row.pm_username != null
        ? { id: row.pm_user_id, username: row.pm_username }
        : null,
    role: { level: role.level, name: role.name, source: role.source },
    files,
  })
})

// ──────────────────────────────────────────────────────────────────────────
// PATCH /api/v2/projects/:projectId — rename a project (maintainer+)
//
// AQU-765: projects had no rename endpoint — the name was fixed at creation
// (INSERT-only). `projects.name` is the single source of truth every surface
// reads (the org project list, breadcrumbs, portfolio rollups, and search), so
// one row UPDATE reflects everywhere on reload; there is no separate projection
// to notify. Gated at maintainer+ (a contributor's rename is a 403, mirroring
// the deadline/lifecycle mutations), matching the org-rename floor.
// ──────────────────────────────────────────────────────────────────────────

// `.trim()` runs before the length checks, so a whitespace-only name collapses
// to "" and fails min(1) with a 400 — the empty-name rejection the client also
// guards against.
const renameProjectSchema = z.object({
  name: z.string().trim().min(1).max(256),
})

projects.patch(
  "/:projectId",
  authMiddleware,
  zValidator("json", renameProjectSchema),
  async (c) => {
    const user = c.get("user")
    const projectId = c.req.param("projectId") as string

    const role = await resolveProjectRoleIncludingArchived(c.env, user, projectId)
    if (!role) return c.json({ error: "not found or no access" }, 403)
    if (role.level < ROLE.MAINTAINER) {
      return c.json(
        roleRequiredBody("maintainer or higher required to rename a project", ROLE.MAINTAINER, role),
        403,
      )
    }

    const { name } = c.req.valid("json")
    try {
      const result = await c.env.AQUILLA_PG.prepare(
        "UPDATE projects SET name = ? WHERE id = ?",
      )
        .bind(name, projectId)
        .run()
      if ((result.meta?.changes ?? 0) === 0) {
        return c.json({ error: "not found" }, 404)
      }
    } catch (err) {
      console.error("project rename failed:", err)
      return c.json({ error: "rename failed" }, 500)
    }

    return c.json({ id: projectId, name })
  },
)

// ──────────────────────────────────────────────────────────────────────────
// POST /api/v2/projects/:projectId/archive — maintainer+ (AQU-1070)
//   Archiving is reversible (DELETE below restores) and is the billing lever
//   partners use to drop a finished language out of their active-lane band, so
//   it sits with the maintainers who run the portfolio rather than org owners.
// ──────────────────────────────────────────────────────────────────────────

projects.post("/:projectId/archive", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string

  const role = await resolveProjectRoleIncludingArchived(c.env, user, projectId)
  if (!role) return c.json({ error: "not found or no access" }, 403)
  if (role.level < ROLE.MAINTAINER) {
    return c.json(
      roleRequiredBody("maintainer+ required to archive a project", ROLE.MAINTAINER, role),
      403,
    )
  }

  try {
    await c.env.AQUILLA_PG.prepare(
      `UPDATE projects
          SET archived_at = CURRENT_TIMESTAMP,
              archived_by = ?
        WHERE id = ? AND archived_at IS NULL`,
    )
      .bind(user.id, projectId)
      .run()
  } catch (err) {
    console.error("project archive failed:", err)
    return c.json({ error: "archive failed" }, 500)
  }

  const row = await c.env.AQUILLA_PG.prepare(
    "SELECT archived_at, archived_by FROM projects WHERE id = ?",
  )
    .bind(projectId)
    .first<{ archived_at: string | null; archived_by: number | null }>()

  c.executionCtx.waitUntil(
    notifySyncWorkerOfArchive(c.env, projectId, row?.archived_at ?? null, user.username),
  )

  return c.json({
    ok: true,
    archivedAt: row?.archived_at,
    archivedBy: { id: user.id, username: user.username },
  })
})

// ──────────────────────────────────────────────────────────────────────────
// DELETE /api/v2/projects/:projectId/archive — restore (maintainer+, AQU-1070)
// ──────────────────────────────────────────────────────────────────────────

projects.delete("/:projectId/archive", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string

  const role = await resolveProjectRoleIncludingArchived(c.env, user, projectId)
  if (!role) return c.json({ error: "not found or no access" }, 403)
  if (role.level < ROLE.MAINTAINER) {
    return c.json(
      roleRequiredBody("maintainer+ required to restore a project", ROLE.MAINTAINER, role),
      403,
    )
  }

  try {
    await c.env.AQUILLA_PG.prepare(
      `UPDATE projects
          SET archived_at = NULL,
              archived_by = NULL
        WHERE id = ?`,
    )
      .bind(projectId)
      .run()
  } catch (err) {
    console.error("project restore failed:", err)
    return c.json({ error: "restore failed" }, 500)
  }

  c.executionCtx.waitUntil(notifySyncWorkerOfArchive(c.env, projectId, null, null))

  return c.json({ ok: true })
})

// ──────────────────────────────────────────────────────────────────────────
// PATCH /api/v2/projects/:projectId/lifecycle — toggle active/inactive
//   Role gate: project_lead+ (level >= 500), matching invite-creation gate.
//   Body: { isActive: boolean }
//   Response: { ok: true, isActive: boolean }
// ──────────────────────────────────────────────────────────────────────────

const lifecycleBody = z.object({ isActive: z.boolean() })
projects.patch("/:projectId/lifecycle", authMiddleware, zValidator("json", lifecycleBody), async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "not found or no access" }, 403)
  if (role.level < 500) {
    return c.json(roleRequiredBody("project_lead+ required to change lifecycle", 500, role), 403)
  }
  const { isActive } = c.req.valid("json")
  await c.env.AQUILLA_PG.prepare(
    "UPDATE projects SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
  )
    .bind(isActive, projectId)
    .run()
  return c.json({ ok: true, isActive })
})

// ──────────────────────────────────────────────────────────────────────────
// PATCH /api/v2/projects/:projectId/deadline — set/clear deadline (maintainer+)
// ──────────────────────────────────────────────────────────────────────────

const deadlineBody = z.object({ deadline: z.string().min(1).max(40).nullable() })
projects.patch("/:projectId/deadline", authMiddleware, zValidator("json", deadlineBody), async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "not found or no access" }, 403)
  if (role.level < ROLE.MAINTAINER) {
    return c.json(roleRequiredBody("maintainer+ required", ROLE.MAINTAINER, role), 403)
  }
  const { deadline } = c.req.valid("json")
  await c.env.AQUILLA_PG.prepare(
    "UPDATE projects SET deadline_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
  )
    .bind(deadline, projectId)
    .run()
  // AQU-1770: a linked Monday board can show the deadline. Mark the link dirty
  // and push it straight after the response, like the settings that move the
  // board's numbers.
  await markProjectSyncLinksDirty(c.env.AQUILLA_PG, [projectId])
  pushDirtyLinksAfterResponse(c, { projectIds: [projectId] })
  return c.json({ ok: true, deadlineAt: deadline })
})

// ──────────────────────────────────────────────────────────────────────────
// PATCH /api/v2/projects/:projectId/pm — set/clear the Project Manager
// (maintainer+). AQU-507.
// ──────────────────────────────────────────────────────────────────────────

/**
 * AQU-984: naming a project's PM also adds a visible Project lead membership.
 * An existing project_members role at or above Project lead is left alone.
 * Returns the grant only when a row was inserted or raised, so the caller can
 * notify live sessions. Clearing the PM does not call this.
 */
async function ensureProjectLeadMembership(
  env: Env,
  projectId: string,
  target: { id: number; username: string },
  actor: AuthUser,
): Promise<{ userId: number; username: string; role: number } | null> {
  const existing = await env.AQUILLA_PG.prepare(
    "SELECT role_level FROM project_members WHERE project_id = ? AND user_id = ?",
  )
    .bind(projectId, target.id)
    .first<{ role_level: number }>()
  const current = existing ? Number(existing.role_level) : null
  if (current != null && current >= ROLE.PROJECT_LEAD) return null

  await env.AQUILLA_PG.prepare(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(project_id, user_id) DO UPDATE SET
       role_level = excluded.role_level,
       granted_by = excluded.granted_by,
       granted_at = CURRENT_TIMESTAMP
     WHERE project_members.role_level < excluded.role_level`,
  )
    .bind(projectId, target.id, ROLE.PROJECT_LEAD, actor.id)
    .run()

  await auditMembershipChange(env, actor, {
    action: current == null ? "project.member.grant" : "project.member.role",
    where: { scope: "project", projectId },
    target: { id: target.id, username: target.username },
    roleBefore: current,
    roleAfter: ROLE.PROJECT_LEAD,
  })

  return { userId: target.id, username: target.username, role: ROLE.PROJECT_LEAD }
}

const pmBody = z.object({ pmUserId: z.number().int().nullable() })
projects.patch("/:projectId/pm", authMiddleware, zValidator("json", pmBody), async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "not found or no access" }, 403)
  // AQU-507: naming who is responsible for a project is an administrative act
  // (mirrors the deadline gate), so it sits above PROJECT_LEAD.
  if (role.level < ROLE.MAINTAINER) {
    return c.json(roleRequiredBody("maintainer+ required", ROLE.MAINTAINER, role), 403)
  }
  const { pmUserId } = c.req.valid("json")

  const project = await c.env.AQUILLA_PG.prepare(
    "SELECT created_by, org_id FROM projects WHERE id = ?",
  )
    .bind(projectId)
    .first<{ created_by: number; org_id: number | null }>()
  if (!project) return c.json({ error: "project not found" }, 404)

  let pm: { id: number; username: string } | null = null
  if (pmUserId != null) {
    // AQU-507: the PM must actually have access to the project they manage —
    // reject a target with no effective membership rather than storing a PM
    // who can't open the project they supposedly oversee.
    const members = await listEffectiveProjectMembers(
      c.env,
      projectId,
      project.org_id,
      project.created_by,
    )
    const match = members.find((m) => m.userId === pmUserId)
    if (!match) {
      return c.json({ error: "pm must be a member of the project" }, 400)
    }
    pm = { id: match.userId, username: match.username }
  }

  // Grant first, then record the PM. A failed grant must not leave a PM who
  // still cannot edit the project. Clearing (pm null) does not touch membership.
  const raised = pm
    ? await ensureProjectLeadMembership(c.env, projectId, pm, user)
    : null

  await c.env.AQUILLA_PG.prepare(
    "UPDATE projects SET pm_user_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
  )
    .bind(pmUserId, projectId)
    .run()
  if (raised) notifyRoleChangeBestEffort(c, projectId, raised)
  // AQU-1770: a linked Monday board can show the project manager.
  await markProjectSyncLinksDirty(c.env.AQUILLA_PG, [projectId])
  pushDirtyLinksAfterResponse(c, { projectIds: [projectId] })
  return c.json({ ok: true, pm })
})

// ──────────────────────────────────────────────────────────────────────────
// GET /api/v2/projects/:projectId/members — effective member list
// ──────────────────────────────────────────────────────────────────────────

/**
 * GET /api/v2/projects/:projectId/assignments/mine — the caller's open
 * assignments in this project (the "Assigned to me" inbox). Any project member.
 */
projects.get("/:projectId/assignments/mine", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "no access to project" }, 403)
  const assignments = await getMyAssignments(c.env, projectId, user.id)
  return c.json({ assignments })
})

/**
 * GET /api/v2/projects/:projectId/assignments/given — open assignments the
 * caller handed out in this project (AQU-581: a lane coordinator's own list,
 * so they can take back a mistake). Any project member; it only ever lists
 * the caller's own.
 */
projects.get("/:projectId/assignments/given", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "no access to project" }, 403)
  const assignments = await getAssignmentsGivenBy(c.env, projectId, user.id)
  return c.json({ assignments })
})

/**
 * GET /api/v2/projects/:projectId/assignments/all — per-assignee open workload
 * + derived progress for THIS project (the overview's Team card). Returns the
 * same AssigneeWorkload shape as the org workload endpoint so the client can
 * reuse the same rendering logic. AQU-1969: `roster` is translate work only;
 * `validations` lists each open validate assignment with the assignee's own
 * approvals, furthest behind first.
 *
 * AQU-1771: gated on the member-progress AND roster floors, like
 * /assignments/unit below — not on a hard Maintainer floor. The Team card shows
 * itself from those two floors, so an org that opened per-member progress to
 * contributors got a card that rendered and then 403'd into "No open
 * assignments". The names on this list are the member list, so the stricter
 * of the two floors wins.
 */
projects.get("/:projectId/assignments/all", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "no access to project" }, 403)

  const project = await c.env.AQUILLA_PG.prepare(
    "SELECT org_id FROM projects WHERE id = ?",
  )
    .bind(projectId)
    .first<{ org_id: number | null }>()
  if (!project) return c.json({ error: "project not found" }, 404)
  const denial = namedProgressDenial(
    role.level,
    await getProjectVisibilityFloors(c.env, projectId, project.org_id),
  )
  if (denial) return c.json(denial, 403)

  // AQU-1969: translate work stays the per-person roster; each validate
  // assignment is its own line, with the assignee's own approvals.
  const [roster, validations] = await Promise.all([
    getProjectAssignmentRoster(c.env, projectId),
    getProjectValidationAssignments(c.env, projectId),
  ])
  return c.json({ roster, validations })
})

/**
 * AQU-1771: the 403 body for a caller below either floor of a read that shows
 * per-member progress by name, or null when they meet both. The progress floor
 * is asked first, so its message wins when both refuse.
 */
function namedProgressDenial(
  roleLevel: number,
  floors: VisibilityFloors,
): { error: string; rosterHidden?: true } | null {
  if (!canViewMemberProgress(roleLevel, floors.memberProgressViewMinRole)) {
    return { error: "member progress hidden by org policy" }
  }
  if (!canViewRoster(roleLevel, floors.rosterViewMinRole)) {
    return { error: "roster hidden by org policy", rosterHidden: true }
  }
  return null
}

/**
 * GET /api/v2/projects/:projectId/assignments/unit — every live assignment
 * covering ONE planning unit, with each assignee's own progress inside it
 * (AQU-1278, the plan inspector's "Assigned to" section).
 *
 *   ?fileId=  required — the unit's file
 *   ?section= the unit's section key; '' / absent means the whole file
 *   ?lane=    target-language lane the inspector is showing; '' = default
 *
 * GATED ON THE ORG'S memberProgressViewMinRole, NOT on a hard MAINTAINER
 * floor like /assignments/all above it. That route's hard 600 is a real bug
 * waiting for someone to trip it: the client's Team card decides whether to
 * render per-member progress from the org's CONFIGURABLE
 * memberProgressViewMinRole, so an org that lowers the floor to Contributor
 * gets a section that renders and then 403s on every fetch. Reading the same
 * floor the client reads is what keeps the server and the screen agreeing —
 * this is per-member progress, which is exactly what that setting governs
 * (AQU-485).
 *
 * A project with no org (org_id null — a personal project) has no org policy
 * to consult, so any member sees it, mirroring /:projectId/members.
 */
projects.get("/:projectId/assignments/unit", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const fileId = c.req.query("fileId") ?? ""
  if (!fileId) return c.json({ error: "fileId required" }, 400)
  const sectionKey = c.req.query("section") ?? ""
  // AQU-1609: the lane is identified by `laneId`. `lane` remains accepted as
  // the legacy target-language tag, resolved below, so a client deployed before
  // this change keeps working — the SPA and the Worker ship separately.
  // An EMPTY `laneId` counts as absent, not as "the lane whose id is ''": no
  // lane carries that id, so honouring it literally would read every count as
  // zero — and a client mid-migration that has the param wired but not yet a
  // lane id to put in it is exactly the caller that would send it empty.
  const laneIdParam = c.req.query("laneId")?.trim() || undefined
  const laneTag = c.req.query("lane") ?? ""

  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "no access to project" }, 403)

  const project = await c.env.AQUILLA_PG.prepare("SELECT org_id FROM projects WHERE id = ?")
    .bind(projectId)
    .first<{ org_id: number | null }>()
  if (!project) return c.json({ error: "project not found" }, 404)

  // A project with no org still has a floor. The default is MAINTAINER, and
  // applying it here rather than skipping the check is the difference between
  // "this org chose who may see per-person productivity" and "a personal
  // project hands every viewer each assignee's name, deadline and four
  // progress counts". There is no org to ask, so the answer is the default,
  // not the absence of one — the same reading every other floor takes for an
  // org-less project (see getLanguageEditMinRoleForProject).
  //
  // AND THE ROSTER FLOOR, because this response is identity data.
  //
  // AQU-485 made rosterViewMinRole and memberProgressViewMinRole INDEPENDENT
  // keys: one decides who may learn which people are on a project, the other
  // who may see per-person productivity. Both default to MAINTAINER, so a
  // default org sees no change — but an org that lowers the progress floor
  // below the roster floor was handing every assignee's username to callers
  // the members route answers 403 to. A name is roster information wherever
  // it is printed, so this asks both questions and the stricter one wins.
  const denial = namedProgressDenial(
    role.level,
    await getProjectVisibilityFloors(c.env, projectId, project.org_id),
  )
  if (denial) return c.json(denial, 403)

  // A `laneId` the caller sent is used as given. Otherwise resolve the legacy
  // tag to the lane it names. An unresolvable tag yields '', which matches no
  // lane_id, so the per-lane progress columns read zero rather than silently
  // counting another lane's work.
  // AQU-1977: no lane named reads the project's own default — its '' lane on
  // an old project, its first language on one made since AQU-1594 — rather
  // than a '' lane a new project does not have, which read every count as 0.
  const laneId = laneIdParam
    ?? (await resolveTargetLaneId(c.env, projectId, await readLaneTag(c.env.AQUILLA_PG, projectId, laneTag)))
  const assignments = await getUnitAssignments(c.env, projectId, fileId, sectionKey, laneId)
  return c.json({ assignments })
})

/**
 * GET /api/v2/projects/:projectId/assignments/units — who is on EVERY planning
 * unit of the project, one row per (unit, person), for the plan board's avatar
 * chips (AQU-1278, round 6). Names only, no progress: the per-unit route above
 * still answers what each person has done once a unit is opened.
 *
 * Same floor as the per-unit read, for the same reason: a name on a row is
 * per-member information, and an org that hides per-member progress from
 * contributors has hidden this too.
 */
projects.get("/:projectId/assignments/units", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string

  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "no access to project" }, 403)

  const project = await c.env.AQUILLA_PG.prepare("SELECT org_id FROM projects WHERE id = ?")
    .bind(projectId)
    .first<{ org_id: number | null }>()
  if (!project) return c.json({ error: "project not found" }, 404)

  // Both floors, as on the per-unit read: names are roster information.
  const denial = namedProgressDenial(
    role.level,
    await getProjectVisibilityFloors(c.env, projectId, project.org_id),
  )
  if (denial) return c.json(denial, 403)

  const assignees = await getProjectUnitAssignees(c.env, projectId)
  return c.json({ assignees })
})

/**
 * GET /api/v2/projects/:projectId/files/:fileId/chapters — distinct chapters
 * present in a file (for the assign picker's chapter dropdown). Any member.
 */
projects.get("/:projectId/files/:fileId/chapters", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const fileId = c.req.param("fileId") as string
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "no access to project" }, 403)
  const chapters = await getFileChapters(c.env, projectId, fileId)
  return c.json({ chapters })
})

/**
 * Lowest `?minRole=` that bypasses the AQU-485 roster hide. A settings-write
 * floor still, but Project Lead rather than Maintainer (AQU-2457): project
 * settings do not share one floor — Languages gates on the org's
 * `languageEditMinRole` (Project Lead by default) and "Count headings" on
 * Project Lead — and the lock line already names that role to the caller, so
 * the "view admins" list it opens has to be able to name the same people.
 * Below this, `?minRole=` filters but grants nothing: a lower floor would
 * leak the roster to callers the org has hidden it from.
 */
const PRIVILEGED_MIN_ROLE_BYPASS_FLOOR = ROLE.PROJECT_LEAD

/**
 * Parse `?minRole=` for the privileged-members list. Any point on the role
 * ladder filters the list; only a settings-write floor
 * (`PRIVILEGED_MIN_ROLE_BYPASS_FLOOR`+) also bypasses the roster hide.
 * Invalid / absent → unfiltered list under the normal AQU-485 roster gate.
 */
function parsePrivilegedMinRole(raw: string | undefined): number | null {
  if (raw == null || raw === "") return null
  const n = Number.parseInt(raw, 10)
  if (!Number.isInteger(n) || n < ROLE.VIEWER || n > ROLE.OWNER) return null
  return n
}

/**
 * AQU-485: additionally gated by the project's org rosterViewMinRole
 * (default MAINTAINER=600) when the project belongs to an org. Projects with
 * no org (org_id null — personal projects) have no org policy to check
 * against and are never gated here. A caller below the floor gets a distinct
 * 403 rather than the member list — the response must not leak the roster
 * or its size.
 *
 * Exception: `?minRole=` at a settings-write floor (Project Lead and above,
 * AQU-2457) returns only members at that floor or above, even when the full
 * roster is hidden. That is the GitHub "view admins" contract — a contributor
 * still needs to see who can change a setting they cannot, without learning
 * who else is on the project.
 *
 * AQU-1308: the floor applied here is `getProjectRosterViewMinRole` — the
 * lower of the org's `rosterViewMinRole` and its `assignmentMinRole` — so a
 * caller the org authorizes to assign work can always read the roster the
 * assignee picker is built from. Under the shipped defaults (roster 600,
 * assignment 500) a project lead was authorized to assign but 403'd on the
 * roster, emptying every Assignee dropdown.
 *
 * AQU-1771: a project may make its member list stricter than the org's, and
 * that value is applied on top (it is never undercut by the AQU-1308
 * carve-out). It also gates a project with no org.
 */
projects.get("/:projectId/members", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "no access to project" }, 403)

  const project = await c.env.AQUILLA_PG.prepare(
    "SELECT created_by, org_id FROM projects WHERE id = ?",
  )
    .bind(projectId)
    .first<{ created_by: number; org_id: number | null }>()
  if (!project) return c.json({ error: "project not found" }, 404)

  const privilegedMinRole = parsePrivilegedMinRole(c.req.query("minRole"))

  if (privilegedMinRole == null || privilegedMinRole < PRIVILEGED_MIN_ROLE_BYPASS_FLOOR) {
    const rosterMinRole = await getProjectRosterListFloor(c.env, projectId, project.org_id)
    if (rosterMinRole != null && !canViewRoster(role.level, rosterMinRole)) {
      return c.json({ error: "roster hidden by org policy", rosterHidden: true }, 403)
    }
  }

  let members = await listEffectiveProjectMembers(
    c.env,
    projectId,
    project.org_id,
    project.created_by,
  )
  if (privilegedMinRole != null) {
    members = members.filter((m) => m.roleLevel >= privilegedMinRole)
  }

  await bumpOrgActivity(c.env, user.id, project.org_id)

  // AQU-1352 §3.7: additive per-row origin data. Best-effort so a missing
  // access_grants view never takes the roster down; rows then fall back to
  // the legacy `role.source` rendering.
  let origins = new Map<number, RosterOrigin>()
  try {
    origins = await loadRosterOrigins(c.env, projectId, project.org_id)
  } catch (err) {
    console.warn("[AQU-1352] roster origins unavailable", err)
  }

  // Spec §3.9 rule 4: a caller who cannot see the org (e.g. the ?minRole
  // exception path below the roster floor) must not learn org/team names or
  // ids from origins. Redact inherited paths; drop afterDirectRemoval.
  let rowOrigins: Map<number, Partial<RosterOrigin>> = origins
  if (project.org_id != null && origins.size > 0) {
    const seesOrg = await new ViewerScope(c.env, user).canSeeOrg(Number(project.org_id))
    if (!seesOrg) {
      rowOrigins = new Map(
        [...origins].map(([id, { afterDirectRemoval: _omit, ...o }]) => [
          id,
          { ...o, inheritedFrom: o.inheritedFrom ? redactOrgCrumbs(o.inheritedFrom) : null },
        ]),
      )
    }
  }

  // Emails are withheld on the bypass path only: there the caller is being
  // served a list the org's roster policy would otherwise have denied them.
  // A `?minRole=` below the bypass floor is a plain filter over a roster the
  // caller may already read, so it hides nothing it did not hide before.
  const hideEmails =
    privilegedMinRole != null &&
    privilegedMinRole >= PRIVILEGED_MIN_ROLE_BYPASS_FLOOR &&
    role.level < ROLE.MAINTAINER

  return c.json({
    members: members.map((m) => ({
      ...rowOrigins.get(m.userId),
      userId: m.userId,
      username: m.username,
      // The `?minRole=` "view admins" bypass serves callers the org hid the
      // roster from; they learn who the admins are, not how to email them.
      ...(hideEmails ? {} : { email: m.email }),
      role: {
        level: m.roleLevel,
        name: roleNameFor(m.roleLevel),
        source: m.source,
      },
      secondarySources: m.secondarySources,
      createdThisProject: Number(m.userId) === Number(project.created_by),
    })),
  })
})

/**
 * AQU-1815: GET /api/v2/projects/:projectId/mention-candidates — the people
 * the caller may @-mention in a comment, readable by every project member.
 *
 * The comment composer used to draw on GET …/members, so everyone below the
 * effective roster floor (AQU-485 / AQU-1308) saw "No one on this project to
 * mention" and, since a mention is only stored when a suggestion is picked,
 * could mention nobody at all. A caller who may read the roster gets the
 * roster; everyone else gets their lane-mates plus Maintainer and above, with
 * `restricted: true`. Usernames and ids only — never emails. See
 * services/mention-candidates.ts for the rule.
 */
projects.get("/:projectId/mention-candidates", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role) return c.json({ error: "no access to project" }, 403)

  const project = await c.env.AQUILLA_PG.prepare(
    "SELECT created_by, org_id FROM projects WHERE id = ?",
  )
    .bind(projectId)
    .first<{ created_by: number; org_id: number | null }>()
  if (!project) return c.json({ error: "project not found" }, 404)

  const rosterMinRole = await getProjectRosterListFloor(c.env, projectId, project.org_id)
  const callerCanViewRoster = rosterMinRole == null || canViewRoster(role.level, rosterMinRole)

  const [members, laneMateIds] = await Promise.all([
    listEffectiveProjectMembers(c.env, projectId, project.org_id, project.created_by),
    callerCanViewRoster
      ? Promise.resolve(new Set<number>())
      : loadLaneMateIds(c.env, projectId, user.id),
  ])

  return c.json(selectMentionCandidates({ members, callerCanViewRoster, laneMateIds }))
})

// ──────────────────────────────────────────────────────────────────────────
// POST /api/v2/projects/:projectId/members — direct add by username
// ──────────────────────────────────────────────────────────────────────────

const roleLevelSchema = z
  .number()
  .int()
  .refine(isCanonicalRoleLevel, {
    message: `role must be one of ${ALL_ROLE_LEVELS.join(", ")}`,
  })

const projectMemberSingle = z.object({
  username: z.string().min(1),
  role: roleLevelSchema,
  /** AQU-1808: explicit "every current target lane". Omitted is not that choice. */
  allCurrentLanes: z.literal(true).optional(),
  /**
   * AQU-1808: the lanes this person may use. Absent is not "every lane".
   * AQU-2358: the reserved value `__no_lanes__`, alone, means no lanes at all.
   */
  scopeLanes: z
    .array(z.string().max(MAX_LANE_VALUE_LENGTH))
    .max(MAX_INVITE_SCOPE_LANES)
    .optional(),
})

// AQU-736: the endpoint accepts EITHER the legacy single-user body
// (`{ username, role }`) or a batch (`{ members: [{ username, role }, …] }`).
// The single-user shape is preserved exactly so the members-matrix cell editor,
// the staff-lane popover, and the multi-project invite dialog keep working
// untouched; the batch shape powers the multi-select "add several people" UI.
const projectMemberBatch = z.object({
  members: z.array(projectMemberSingle).min(1).max(100),
})
const projectMemberBody = z.union([projectMemberBatch, projectMemberSingle])

// Per-person grant error codes — stable + machine-readable so batch callers can
// report exactly who failed and why. In single-user mode each maps to the same
// HTTP status the endpoint returned before this issue.
const PROJECT_GRANT_ERROR_STATUS: Record<string, 400 | 403 | 404 | 409> = {
  role_above_caller: 403,
  user_not_found: 404,
  self_grant: 400,
  target_outranks_caller: 403,
  lane_choice_required: 400,
  lane_choice_conflict: 400,
  lane_unresolved: 400,
  last_owner: 409,
}

type ProjectGrantOutcome =
  | { ok: true; userId: number; username: string; role: number }
  | { ok: false; username: string; code: string; message: string }

/**
 * Evaluate + apply a single project-member grant. Every authorization and
 * validation check is per target (does the user exist, is the caller granting
 * above their own level, are they trying to self-grant, does the target already
 * outrank them) so that in a batch one ineligible person never rolls back the
 * valid grants. Returns a discriminated outcome; the caller shapes it into
 * either the legacy single response or a batch `results` entry.
 */
async function grantProjectMemberOne(
  env: Env,
  projectId: string,
  callerRole: { level: number; name: string },
  callerUserId: number,
  entry: { username: string; role: number; allCurrentLanes?: boolean; scopeLanes?: string[] },
  actor: AuthUser,
): Promise<ProjectGrantOutcome> {
  const { username, role } = entry
  // Caller cannot grant a role higher than their own level.
  if (role > callerRole.level) {
    return {
      ok: false,
      username,
      code: "role_above_caller",
      message: `cannot grant role ${role} as ${callerRole.name} (${callerRole.level})`,
    }
  }

  // AQU-2576: the identifier may be an email. The caller already cleared the
  // `role >= project_lead` gate on this project, which is exactly the bar the
  // scoped lookup route applies, so no new audience gains the email oracle —
  // and nothing else about the grant changes: the role cap, the self-grant
  // guard and the target-level cap below all run on the resolved account.
  const target = await lookupUserByUsernameOrEmail(env, username)
  if (!target) {
    return {
      ok: false,
      username,
      code: "user_not_found",
      // An email that resolves to nothing is a different situation from a
      // username typo — the person likely has no account yet — and the
      // invite link is the path that reaches them. AQU-2638: the lookup only
      // matches VERIFIED addresses, and this answer is deliberately the same
      // for "an account uses it but has not verified it", so the message names
      // every way forward (including verification) and must stay word-for-word
      // in step with the dropdown's workspace.typeahead.noAccountWithEmail.
      message: looksLikeEmail(username)
        ? "no Aquilla account has verified that email address — add them by username, send them an invite link, or ask them to verify this address in their account settings"
        : "user not found",
    }
  }
  if (target.id === callerUserId) {
    return { ok: false, username, code: "self_grant", message: "cannot grant role to self" }
  }

  const existing = await env.AQUILLA_PG.prepare(
    "SELECT role_level FROM project_members WHERE project_id = ? AND user_id = ?",
  )
    .bind(projectId, target.id)
    .first<{ role_level: number }>()
  // AQU-285 (F-B6): target-level cap — you cannot add-over (change the role
  // of) a member whose current level is >= yours, unless you are owner (700).
  // Owners may modify any member. For a new member (no existing row), this
  // check is a no-op (existing.role_level will be 0).
  if (callerRole.level < ROLE.OWNER) {
    const targetCurrentLevel = existing ? Number(existing.role_level) : 0
    if (targetCurrentLevel >= callerRole.level) {
      return {
        ok: false,
        username,
        code: "target_outranks_caller",
        message: `cannot modify a member whose current role (${targetCurrentLevel}) is >= your role (${callerRole.level})`,
      }
    }
  }

  // AQU-2357: demoting the last direct Owner is refused. An org Owner does not count.
  if (existing && Number(existing.role_level) >= 700 && role < 700) {
    if (await removingDirectOwnerLeavesNone(env.AQUILLA_PG, projectId, target.id)) {
      return {
        ok: false,
        username,
        code: "last_owner",
        message: LAST_PROJECT_OWNER_MESSAGE,
      }
    }
  }

  // AQU-1808: a new member below maintainer must say which lanes. A role
  // change does not ask again — the lanes they already hold stay put.
  // A new project lead is snapshotted onto the lanes that exist then.
  const laneChoice = await resolveExplicitLaneChoice(env, [projectId], {
    role,
    allCurrentLanes: entry.allCurrentLanes,
    scopeLanes: entry.scopeLanes,
    requireChoice: !existing,
  })
  if (!laneChoice.ok) {
    return { ok: false, username, code: laneChoice.code, message: laneChoice.error }
  }

  const roleBefore = await priorMembershipRole(env, actor, { scope: "project", projectId }, target.id)
  await env.AQUILLA_PG.prepare(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(project_id, user_id) DO UPDATE SET
       role_level = excluded.role_level,
       granted_by = excluded.granted_by,
       granted_at = CURRENT_TIMESTAMP`,
  )
    .bind(projectId, target.id, role, callerUserId)
    .run()

  // AQU-1808: the choice made on this add is the whole truth about the
  // person's lanes. Removing a member deletes only `project_members`, so the
  // scope and grant rows of an earlier membership survive the removal. Before
  // this they narrowed a re-add that chose "every current lane" (the planner
  // only re-levels grant rows that already exist, and the stale scope row kept
  // the client on that one lane), and they kept an earlier every-lane grant
  // set under a re-add that named one lane. So a fresh membership starts from
  // no lane rows, and a lane list given for an existing member replaces the
  // lanes they held.
  //
  // A fresh project lead is given the lanes that exist then, as scope rows,
  // so a lane created later is not theirs until someone grants it. Raising
  // someone who is already a member to project lead does not reveal a lane.
  //
  // AQU-1782: a role change of an existing member that names no lanes keeps
  // the lanes they hold and rewrites only the level on those rows.
  const freshMembership = !existing
  if (laneChoice.kind === "lanes") {
    await replaceMemberLaneScopes(env.AQUILLA_PG, projectId, target.id, laneChoice.laneIds, callerUserId)
    await syncMemberLaneGrants(env.AQUILLA_PG, projectId, target.id, laneChoice.laneIds, callerUserId)
  } else if (laneChoice.kind === "snapshot") {
    await grantCurrentLanesToMember(env.AQUILLA_PG, projectId, target.id, callerUserId)
  } else if (laneChoice.kind === "all" || freshMembership) {
    await replaceMemberLaneScopes(env.AQUILLA_PG, projectId, target.id, [], callerUserId)
    await syncMemberLaneGrants(env.AQUILLA_PG, projectId, target.id, [], callerUserId)
  } else {
    await applyDirectAddLaneGrants(env.AQUILLA_PG, projectId, target.id, role, callerUserId)
  }
  await auditMembershipChange(env, actor, {
    action: roleBefore === null ? "project.member.grant" : "project.member.role",
    where: { scope: "project", projectId },
    target: { id: target.id, username: target.username },
    roleBefore,
    roleAfter: role,
  })

  return { ok: true, userId: target.id, username: target.username, role }
}

// [Pen test 2026-08-17] best-effort: let a live ProjectSync DO connection
// pick up a role change immediately (see notifySyncWorkerOfMemberRoleChange).
// Must never fail or delay the grant response — same waitUntil-or-detach
// pattern as the member-removal notify below.
function notifyRoleChangeBestEffort(
  c: { env: Env; executionCtx: { waitUntil(p: Promise<unknown>): void } },
  projectId: string,
  changed: { userId: number; username: string; role: number },
): void {
  const notifyPromise = notifySyncWorkerOfMemberRoleChange(c.env, projectId, changed)
  try {
    c.executionCtx.waitUntil(notifyPromise)
  } catch {
    void notifyPromise
  }
}

projects.post(
  "/:projectId/members",
  authMiddleware,
  zValidator("json", projectMemberBody),
  async (c) => {
    const user = c.get("user")
    const projectId = c.req.param("projectId") as string
    const callerRole = await resolveProjectRole(c.env, user, projectId)
    if (!callerRole) return c.json({ error: "no access to project" }, 403)
    if (callerRole.level < 500) {
      return c.json(roleRequiredBody("role >= project_lead required", ROLE.PROJECT_LEAD, callerRole), 403)
    }
    const unelevated = await projectElevationDenial(c, callerRole)
    if (unelevated) return unelevated

    const body = c.req.valid("json")

    // Batch mode — never atomic: each grant is evaluated + applied independently
    // and reported per person, so one failure doesn't roll back the rest.
    if ("members" in body) {
      // Duplicate usernames (case-insensitive) collapse to a single grant,
      // first occurrence wins, results stay in request order.
      const seen = new Set<string>()
      const entries = body.members.filter((m) => {
        const key = m.username.trim().toLowerCase()
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      const results: Array<
        { username: string; ok: true } | { username: string; ok: false; error: { code: string; message: string } }
      > = []
      for (const entry of entries) {
        const outcome = await grantProjectMemberOne(c.env, projectId, callerRole, user.id, entry, user)
        if (outcome.ok) {
          notifyRoleChangeBestEffort(c, projectId, {
            userId: outcome.userId,
            username: outcome.username,
            role: outcome.role,
          })
        }
        results.push(
          outcome.ok
            ? { username: entry.username, ok: true }
            : { username: entry.username, ok: false, error: { code: outcome.code, message: outcome.message } },
        )
      }
      return c.json({ results })
    }

    // Single-user mode — response + error statuses preserved exactly.
    const outcome = await grantProjectMemberOne(c.env, projectId, callerRole, user.id, body, user)
    if (!outcome.ok) {
      if (outcome.code === "last_owner") {
        return c.json({ error: "last_owner", message: outcome.message }, 409)
      }
      return c.json({ error: outcome.message }, PROJECT_GRANT_ERROR_STATUS[outcome.code] ?? 400)
    }
    notifyRoleChangeBestEffort(c, projectId, {
      userId: outcome.userId,
      username: outcome.username,
      role: outcome.role,
    })
    return c.json({
      userId: outcome.userId,
      username: outcome.username,
      role: { level: outcome.role, name: roleNameFor(outcome.role), source: "override" },
    })
  },
)

// ──────────────────────────────────────────────────────────────────────────
// DELETE /api/v2/projects/:projectId/members/me — leave the project
// AQU-1993: self-service, so it carries none of the gates the maintainer+
// moderation route below does (no role floor, no target-level cap, no admin
// step-up). A contributor invited to a project they no longer want to be in
// had no way out before this: the route below parses "me" as NaN, and its
// role floor locked out everyone under maintainer anyway.
//
// Registered BEFORE `/:projectId/members/:userId` so that path cannot
// capture "me" as a userId.
//
// Only a direct `project_members` row can be given up. Access that arrives
// through the org or a team is not the caller's to drop (AD-12 paths are
// additive), so the response reports whether any access survived rather than
// pretending the project is gone. Dropping the last Owner is refused.
// ──────────────────────────────────────────────────────────────────────────

projects.delete("/:projectId/members/me", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string

  const existing = await c.env.AQUILLA_PG.prepare(
    "SELECT role_level FROM project_members WHERE project_id = ? AND user_id = ?",
  )
    .bind(projectId, user.id)
    .first<{ role_level: number }>()
  if (!existing) {
    return c.json(
      {
        error: "no_direct_membership",
        message:
          "You have no individual membership on this project. Your access comes from your organization or a team — leave the organization or ask an owner to remove you.",
      },
      409,
    )
  }

  if (
    Number(existing.role_level) >= 700 &&
    (await removingDirectOwnerLeavesNone(c.env.AQUILLA_PG, projectId, user.id))
  ) {
    return c.json({ error: "last_owner", message: LAST_PROJECT_OWNER_MESSAGE }, 409)
  }

  await c.env.AQUILLA_PG.prepare(
    "DELETE FROM project_members WHERE project_id = ? AND user_id = ?",
  )
    .bind(projectId, user.id)
    .run()
  // AQU-1818: a dropped direct membership must not leave lane rows behind.
  forgetProjectRole(c.env, projectId, user.id)
  await reconcileMemberProjectLanes(c.env.AQUILLA_PG, projectId, user.id, user.id)
  await auditMembershipChange(c.env, user, {
    action: "project.member.remove",
    where: { scope: "project", projectId },
    target: { id: user.id, username: user.username },
    roleBefore: Number(existing.role_level),
    roleAfter: null,
  })
  // The per-request memo still holds the pre-delete role resolved above.
  forgetProjectRole(c.env, projectId, user.id)

  // AQU-346: when no grant path survives, eject the caller's live WS sessions
  // and denylist their still-valid sync tokens. Best-effort.
  const surviving = await resolveProjectRole(c.env, user, projectId)
  if (!surviving) {
    const notifyPromise = notifySyncWorkerOfMemberRemoval(c.env, projectId, {
      userId: user.id,
      username: user.username,
    })
    try {
      c.executionCtx.waitUntil(notifyPromise)
    } catch {
      void notifyPromise
    }
  }

  return c.json({
    left: true,
    stillHasAccess: Boolean(surviving),
    remainingSource: surviving ? surviving.source : null,
  })
})

// ──────────────────────────────────────────────────────────────────────────
// DELETE /api/v2/projects/:projectId/members/:userId — maintainer+
// ──────────────────────────────────────────────────────────────────────────

projects.delete("/:projectId/members/:userId", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const targetUserId = parseInt(c.req.param("userId") as string, 10)
  if (!Number.isFinite(targetUserId)) {
    return c.json({ error: "invalid userId" }, 400)
  }

  const callerRole = await resolveProjectRole(c.env, user, projectId)
  if (!callerRole) return c.json({ error: "no access to project" }, 403)
  if (callerRole.level < 600) {
    return c.json(roleRequiredBody("role >= maintainer required", ROLE.MAINTAINER, callerRole), 403)
  }
  const unelevated = await projectElevationDenial(c, callerRole)
  if (unelevated) return unelevated

  const existing = await c.env.AQUILLA_PG.prepare(
    "SELECT role_level FROM project_members WHERE project_id = ? AND user_id = ?",
  )
    .bind(projectId, targetUserId)
    .first<{ role_level: number }>()
  if (!existing) {
    return c.json(
      { error: "user has no direct project membership; remove from org instead" },
      409,
    )
  }

  // AQU-285 (F-B6): target-level cap — you cannot delete the project_members
  // row of a user whose current level is >= yours, unless you are owner (700).
  const targetCurrentLevel = Number(existing.role_level)
  if (callerRole.level < ROLE.OWNER && targetCurrentLevel >= callerRole.level) {
    // Owner always passes the target cap, so it is the one level that is required.
    return c.json(
      roleRequiredBody(
        `cannot remove a member whose role (${targetCurrentLevel}) is >= your role (${callerRole.level})`,
        ROLE.OWNER,
        callerRole,
      ),
      403,
    )
  }

  if (
    targetCurrentLevel >= 700 &&
    (await removingDirectOwnerLeavesNone(c.env.AQUILLA_PG, projectId, targetUserId))
  ) {
    return c.json({ error: "last_owner", message: LAST_PROJECT_OWNER_MESSAGE }, 409)
  }

  // Presence identity for the DO socket match (its presence key is the
  // username). Full row so resolveProjectRole below can re-resolve.
  const targetUser = await c.env.AQUILLA_PG.prepare(
    "SELECT * FROM users WHERE id = ?",
  )
    .bind(targetUserId)
    .first<AuthUser>()

  await c.env.AQUILLA_PG.prepare(
    "DELETE FROM project_members WHERE project_id = ? AND user_id = ?",
  )
    .bind(projectId, targetUserId)
    .run()
  // AQU-1818: a removed direct membership must not leave lane rows behind.
  // A team that still reaches the person keeps that team's lanes.
  forgetProjectRole(c.env, projectId, targetUserId)
  await reconcileMemberProjectLanes(c.env.AQUILLA_PG, projectId, targetUserId, user.id)
  await auditMembershipChange(c.env, user, {
    action: "project.member.remove",
    where: { scope: "project", projectId },
    target: { id: targetUserId, username: targetUser?.username },
    roleBefore: Number(existing.role_level),
    roleAfter: null,
  })
  // The per-request memo may hold the pre-delete role (an owner removing
  // their own direct row resolved it above as the caller).
  forgetProjectRole(c.env, projectId, targetUserId)

  // AQU-346: when NO grant path survives the delete (AD-12: org / group
  // paths are additive and unaffected by removing the direct row),
  // eject the removed user's live WS sessions + denylist their still-valid
  // sync tokens. Users who retain access via another path must NOT be
  // ejected. Best-effort — removal must not fail on it.
  const surviving = targetUser
    ? await resolveProjectRole(c.env, targetUser, projectId)
    : null
  if (!surviving) {
    const notifyPromise = notifySyncWorkerOfMemberRemoval(c.env, projectId, {
      userId: targetUserId,
      username: targetUser?.username,
    })
    // waitUntil only exists with a real ExecutionContext (prod); the test
    // harness has none and the getter throws, so fall back to letting the
    // best-effort promise settle on its own.
    try {
      c.executionCtx.waitUntil(notifyPromise)
    } catch {
      void notifyPromise
    }
  }

  return c.json({ removed: true })
})

// ──────────────────────────────────────────────────────────────────────────
// DELETE /api/v2/projects/:projectId/files/:fileId — drop projection
// AQU-271: raised from contributor(400) to project_lead(500) — this hard-
// deletes all cells and R2 audio objects; contributors must not be able to
// wipe data they cannot recover.
// ──────────────────────────────────────────────────────────────────────────

projects.delete("/:projectId/files/:fileId", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string
  const fileId = c.req.param("fileId") as string

  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role || role.level < 500) {
    return c.json(roleRequiredBody("project_lead+ required to delete a file", ROLE.PROJECT_LEAD, role), 403)
  }

  if (c.env.AQUILLA_PG) {
    try {
      await c.env.AQUILLA_PG.prepare(
        "DELETE FROM files WHERE id = ? AND project_id = ?",
      )
        .bind(fileId, projectId)
        .run()
    } catch (err) {
      console.error("delete file projection failed:", err)
      return c.json({ error: "delete failed" }, 500)
    }
  }

  // Best-effort R2 cleanup via sync-worker's admin endpoint.
  //
  // Prefer the dedicated ADMIN_SECRET, falling back to SYNC_SECRET_KEY, so
  // this stays in step with sync-worker's `resolveAdminSecret` (OPS-2; see
  // sync-worker/src/lib/admin-secret.ts). Both
  // sides must be provisioned together: sync-worker stops accepting the
  // signing key the moment its own ADMIN_SECRET is set, and because the call
  // below only warns on failure, a one-sided rollout would 401 silently and
  // leave every deleted file's blobs behind in R2.
  //
  // BOTH branches are trimmed to match `resolveAdminSecret`, which trims both.
  // Sending an untrimmed fallback while the receiver compares a trimmed one
  // means a `SYNC_SECRET_KEY` carrying a trailing newline — what
  // `echo secret | wrangler secret put` stores, as against `printf %s` —
  // authenticates nowhere, and fails down the same silent 401 path this
  // comment is about.
  const adminSecret = c.env.ADMIN_SECRET?.trim() || c.env.SYNC_SECRET_KEY?.trim()
  if (c.env.SYNC_WORKER_URL && adminSecret) {
    try {
      const res = await fetch(
        `${c.env.SYNC_WORKER_URL.replace(/\/$/, "")}/admin/files/${encodeURIComponent(projectId)}/${encodeURIComponent(fileId)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${adminSecret}` },
        },
      )
      if (!res.ok) {
        // 401 here means the two workers disagree about which secret guards
        // /admin/*, not that the file was already gone — call it out by name
        // so a half-finished migration is visible in the logs.
        console.warn(
          `sync-worker R2 cleanup returned HTTP ${res.status} for ${projectId}/${fileId}` +
            (res.status === 401 ? " — ADMIN_SECRET mismatch between identity and sync" : ""),
        )
      }
    } catch (err) {
      console.warn("sync-worker R2 cleanup failed:", err)
    }
  }

  return c.json({ ok: true })
})

// ──────────────────────────────────────────────────────────────────────────
// Invite endpoints (preserved from the old projects-invites.ts).
// ──────────────────────────────────────────────────────────────────────────

const createInviteSchema = z.object({
  role: z.number().int().min(100).max(700).optional(),
  email: z.string().email().optional(),
  /** Client-requested TTL in days. Null = no expiry. Omit = server default (30 days). */
  expires_in_days: z.number().int().min(1).max(365).nullable().optional(),
  /**
   * AQU-528 / AQU-1808: lanes to auto-grant on join. Naming lanes limits the
   * joiner to those. Omitting them is not "every lane" — send allCurrentLanes
   * for that. A value is a lane id or a legacy tag that names exactly one lane.
   * AQU-2358: the reserved value `__no_lanes__`, alone, grants no lanes at all.
   */
  scopeLanes: z
    .array(z.string().max(MAX_LANE_VALUE_LENGTH))
    .max(MAX_INVITE_SCOPE_LANES)
    .optional(),
  allCurrentLanes: z.literal(true).optional(),
})

const acceptInviteSchema = z.object({
  token: z.string().min(8),
})

// POST /api/v2/projects/:projectId/invites — sharer side.
projects.post(
  "/:projectId/invites",
  authMiddleware,
  zValidator("json", createInviteSchema),
  async (c) => {
    const user = c.get("user")
    const projectId = c.req.param("projectId") as string
    const { role, email, expires_in_days, scopeLanes, allCurrentLanes } = c.req.valid("json")

    const resolved = await resolveProjectRole(c.env, user, projectId)
    if (!resolved) {
      return c.json({ error: "Project not found" }, 404)
    }
    if (resolved.level < INVITE_MIN_ROLE) {
      return c.json(
        roleRequiredBody("You don't have permission to share this project", INVITE_MIN_ROLE, resolved),
        403,
      )
    }
    const unelevated = await projectElevationDenial(c, resolved)
    if (unelevated) return unelevated

    // Cap the granted role at contributor — managerial roles aren't grantable
    // via tokenized URLs. Default to contributor when role is omitted.
    let grantedRole = role ?? ROLE.CONTRIBUTOR
    if (grantedRole > LINK_ROLE_CAP) grantedRole = LINK_ROLE_CAP
    if (grantedRole < ROLE.VIEWER) grantedRole = ROLE.VIEWER
    if (!isLinkRoleLevel(grantedRole)) {
      // belt-and-suspenders: clamp to nearest allowed link role
      grantedRole = LINK_ROLE_CAP
    }

    const token = crypto.randomUUID().replace(/-/g, "")
    // Honor client-requested TTL. null = no expiry; undefined = server default (30 days).
    const expiresAt =
      expires_in_days === null
        ? null
        : new Date(
            Date.now() + (expires_in_days !== undefined ? expires_in_days : 30) * 24 * 60 * 60 * 1000
          ).toISOString()

    // AQU-1607: stored as lane ids. A legacy tag naming exactly one of this
    // project's lanes is converted; one naming two lanes, or none, is refused
    // here rather than minting a link that grants the wrong lane or no lane.
    // AQU-1808: omitted lanes are refused when the project has current target
    // lanes. allCurrentLanes stores no scopes, which accept treats as every lane.
    const laneChoice = await resolveExplicitLaneChoice(c.env, [projectId], {
      role: grantedRole,
      allCurrentLanes,
      scopeLanes,
      requireChoice: true,
    })
    if (!laneChoice.ok) {
      return c.json(
        {
          error: laneChoice.error,
          code: laneChoice.code,
          ...(laneChoice.ambiguous ? { ambiguous: laneChoice.ambiguous } : {}),
          ...(laneChoice.unmatched ? { unmatched: laneChoice.unmatched } : {}),
        },
        400,
      )
    }
    const scopeLanesJson = serializeScopeLanes(laneChoice.kind === "lanes" ? laneChoice.laneIds : [])

    try {
      await c.env.AQUILLA_PG.prepare(
        `INSERT INTO project_invites
           (token, project_id, role_level, created_by, expires_at, email, scope_lanes)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(token, projectId, grantedRole, user.id, expiresAt, email ?? null, scopeLanesJson)
        .run()
    } catch (err) {
      console.error("[invites] create failed:", err)
      return c.json({ error: "Failed to create invite" }, 500)
    }
    await auditMembershipChange(c.env, user, {
      action: "project.invite.create",
      where: { scope: "project", projectId },
      roleBefore: null,
      roleAfter: grantedRole,
      email: email ?? null,
    })

    // Deliver the invite link by email (best-effort; no-op without the EMAIL binding).
    if (email) {
      const baseUrl = c.env.BASE_URL || "https://aquilla.app"
      const joinUrl = `${baseUrl}/join/${token}`
      // AQU-471: also resolve the org name so the invite email can read
      // "{inviter} invited you to {project} in {org}". LEFT JOIN so a
      // personal (org-less) project still returns the project row.
      const proj = await c.env.AQUILLA_PG.prepare(
        `SELECT p.name AS name, o.name AS org_name
           FROM projects p
           LEFT JOIN organizations o ON o.id = p.org_id
          WHERE p.id = ?`,
      )
        .bind(projectId)
        .first<{ name: string; org_name: string | null }>()
      const emailPromise = sendProjectInviteEmail(
        c.env,
        email,
        joinUrl,
        proj?.name ?? "a project",
        { invitedBy: user.username, orgName: proj?.org_name ?? null },
      ).catch((err) => console.warn("[invites] invite email failed:", err))
      // waitUntil only exists with a real ExecutionContext (prod); the test
      // harness has none and the getter throws, so fall back to letting the
      // best-effort promise settle on its own.
      try {
        c.executionCtx.waitUntil(emailPromise)
      } catch {
        void emailPromise
      }
    }

    return c.json({
      token,
      projectId,
      role: grantedRole,
      expiresAt,
      ...(email ? { email } : {}),
      ...(scopeLanesJson ? { scopeLanes: parseScopeLanes(scopeLanesJson) } : {}),
    })
  },
)

// GET /api/v2/projects/:projectId/invites — list active (unused + unexpired) invites.
// Requires project_lead+ role.
projects.get("/:projectId/invites", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string

  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role || role.level < INVITE_MIN_ROLE) {
    return c.json(roleRequiredBody("role >= project_lead required", INVITE_MIN_ROLE, role), 403)
  }
  const unelevated = await projectElevationDenial(c, role)
  if (unelevated) return unelevated

  const rows = await c.env.AQUILLA_PG.prepare(
    `SELECT token, role_level, created_at, expires_at, email, scope_lanes
     FROM project_invites
     WHERE project_id = ?
       AND used_at IS NULL
       AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
     ORDER BY created_at DESC`,
  )
    .bind(projectId)
    .all<{
      token: string
      role_level: number
      created_at: string
      expires_at: string | null
      email: string | null
      scope_lanes: string | null
    }>()

  return c.json({
    invites: (rows.results ?? []).map((r) => ({
      token: r.token,
      role: { level: r.role_level, name: roleNameFor(r.role_level) },
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      email: r.email ?? null,
      // AQU-528: lanes this link auto-grants; empty = unscoped.
      scopeLanes: parseScopeLanes(r.scope_lanes),
    })),
  })
})

// GET /api/v2/projects/invite-preview/:token — public, no JWT required.
projects.get("/invite-preview/:token", async (c) => {
  const token = c.req.param("token") as string
  if (!token || token.length < 8) {
    return c.json({ error: "Invalid token" }, 404)
  }

  const invite = await c.env.AQUILLA_PG.prepare(
    `SELECT token, project_id, role_level, created_by, created_at,
            expires_at, used_by, used_at, email, scope_lanes
     FROM project_invites WHERE token = ?`,
  )
    .bind(token)
    .first<ProjectInviteRow>()

  if (!invite) {
    return c.json({ error: "Invite not found" }, 404)
  }
  if (invite.expires_at) {
    const expiresAt = new Date(invite.expires_at)
    if (expiresAt < new Date()) {
      return c.json({ error: "Invite expired", code: "time_expired" }, 410)
    }
  }
  // FRO-347 follow-up: a used link isn't necessarily dead for THIS caller.
  // If the authenticated caller is the original redeemer (used_by) AND is
  // still a member of the project, re-clicking the link should read as
  // "you're already in — continue", not a terminal error: the normal 200
  // preview lets JoinPage render the ordinary confirm card, and accept-invite
  // is already an idempotent no-op for a still-member redeemer. Everyone
  // else (removed redeemer, a different user, anonymous) still gets 410.
  if (invite.used_at) {
    const caller = await optionalCaller(c.env, c.req.header("Authorization") ?? null)
    const callerIsStillMemberRedeemer =
      caller != null &&
      invite.used_by === caller.id &&
      (await c.env.AQUILLA_PG.prepare(
        `SELECT 1 AS present FROM project_members WHERE project_id = ? AND user_id = ?`,
      )
        .bind(invite.project_id, caller.id)
        .first()) != null
    if (!callerIsStillMemberRedeemer) {
      return c.json({ error: "Invite already used", code: "used" }, 410)
    }
  }

  const project = await c.env.AQUILLA_PG.prepare(
    `SELECT p.id, p.name, p.org_id, p.created_by, p.archived_at,
            o.name AS org_name
     FROM projects p
     LEFT JOIN organizations o ON o.id = p.org_id
     WHERE p.id = ?`,
  )
    .bind(invite.project_id)
    .first<ProjectRow & { org_name: string | null }>()
  if (!project) {
    return c.json({ error: "Project not found" }, 404)
  }
  if (project.archived_at) {
    return c.json({ error: "Project is archived" }, 410)
  }

  // Who invited you (AQU-471): safe to expose to token holders — the page
  // already shows the project name, and the name helps the recipient trust
  // the link. Null when the inviter's account no longer exists.
  const inviter = await c.env.AQUILLA_PG.prepare(
    "SELECT COALESCE(display_name, username) AS name FROM users WHERE id = ?",
  )
    .bind(invite.created_by)
    .first<{ name: string | null }>()

  return c.json({
    projectId: invite.project_id,
    projectName: project.name,
    orgName: project.org_name ?? null,
    invitedBy: inviter?.name ?? null,
    role: {
      level: invite.role_level,
      name: roleNameFor(invite.role_level),
    },
    expiresAt: invite.expires_at,
    email: invite.email ?? null,
    // AQU-528: lane (target-language) scopes the joiner will be auto-granted;
    // empty = unscoped invite. Lets JoinPage say "you'll be translating: es".
    scopeLanes: parseScopeLanes(invite.scope_lanes),
  })
})

// POST /api/v2/projects/accept-invite — joiner side.
projects.post(
  "/accept-invite",
  authMiddleware,
  zValidator("json", acceptInviteSchema),
  async (c) => {
    const user = c.get("user")
    const { token } = c.req.valid("json")

    const invite = await c.env.AQUILLA_PG.prepare(
      `SELECT token, project_id, role_level, created_by, created_at,
              expires_at, used_by, used_at, email, scope_lanes
       FROM project_invites WHERE token = ?`,
    )
      .bind(token)
      .first<ProjectInviteRow>()
    if (!invite) {
      return c.json({ error: "Invite not found" }, 404)
    }
    if (invite.expires_at) {
      const expiresAt = new Date(invite.expires_at)
      if (expiresAt < new Date()) {
        return c.json({ error: "Invite expired", code: "time_expired" }, 410)
      }
    }
    if (invite.used_at && invite.used_by !== user.id) {
      return c.json({ error: "Invite already used", code: "used" }, 410)
    }

    // Email-bound invites: require the redeemer's account email to match
    // (case-insensitive). Open-link invites (null email) are unrestricted.
    if (
      invite.email &&
      invite.email.toLowerCase() !== user.email.toLowerCase()
    ) {
      // AQU-2576: name the address the invite wanted (masked) and tag the
      // refusal, so the join screen can tell the recipient which account to
      // use instead of dead-ending on "a different email address". The
      // unmasked value stays server-side — whoever is holding this link is,
      // by definition, not the person it was minted for.
      return c.json(
        {
          error: "This invite was sent to a different email address.",
          code: "email_mismatch",
          invitedEmail: maskEmail(invite.email),
        },
        403,
      )
    }
    // AQU-1579: the match above is only a string compare. Refuse before the
    // invite is claimed so an unverified account cannot spend it.
    const unverified = await emailBoundInviteUnverified(
      c.env.AQUILLA_PG,
      user.id,
      invite.email,
    )
    if (unverified) return c.json(unverified, 403)

    // Guard: can't join an archived project via invite.
    const project = await c.env.AQUILLA_PG.prepare(
      `SELECT id, archived_at FROM projects WHERE id = ?`,
    )
      .bind(invite.project_id)
      .first<{ id: string; archived_at: string | null }>()
    if (!project) {
      return c.json({ error: "Project not found" }, 404)
    }
    if (project.archived_at) {
      return c.json({ error: "Project is archived" }, 410)
    }

    const existing = await c.env.AQUILLA_PG.prepare(
      `SELECT role_level FROM project_members
       WHERE project_id = ? AND user_id = ?`,
    )
      .bind(invite.project_id, user.id)
      .first<{ role_level: number }>()

    // AQU-347: "idempotent-while-member" (option 2). A same-user re-click
    // (invite.used_at already stamped to this user) used to unconditionally
    // re-grant/re-insert project_members — including after the owner removed
    // them, turning the old link into a permanent self-service re-entry pass.
    // Re-redemption by the SAME user is only a no-op success while they are
    // STILL a member; once membership has been removed, the link is dead for
    // them too, same as anyone else.
    if (invite.used_at && invite.used_by === user.id && !existing) {
      return c.json({ error: "Invite already used", code: "used" }, 410)
    }

    // [Pen test 2026-10-06] A same-user re-click must not restore a role the
    // owner has since lowered: only a first redemption may raise the role.
    const finalRole = existing
      ? invite.used_at
        ? existing.role_level
        : Math.max(existing.role_level, invite.role_level)
      : invite.role_level

    try {
      // [Pen test 2026-09-29] Claim the single-use invite (compare-and-swap)
      // BEFORE granting membership, so two concurrent redeemers can't both be
      // admitted. Same-user re-redeem (used_at already set) skips the claim.
      if (!invite.used_at) {
        const claim = await c.env.AQUILLA_PG.prepare(
          `UPDATE project_invites
           SET used_by = ?, used_at = CURRENT_TIMESTAMP
           WHERE token = ? AND used_at IS NULL`,
        )
          .bind(user.id, token)
          .run()
        if (claim.meta.changes === 0) {
          return c.json({ error: "Invite already used", code: "used" }, 410)
        }
      }
      if (existing) {
        await c.env.AQUILLA_PG.prepare(
          `UPDATE project_members
           SET role_level = ?, granted_by = ?, granted_at = CURRENT_TIMESTAMP
           WHERE project_id = ? AND user_id = ?`,
        )
          .bind(finalRole, invite.created_by, invite.project_id, user.id)
          .run()
      } else {
        await c.env.AQUILLA_PG.prepare(
          `INSERT INTO project_members
             (project_id, user_id, role_level, granted_by)
           VALUES (?, ?, ?, ?)`,
        )
          .bind(invite.project_id, user.id, finalRole, invite.created_by)
          .run()
        // AQU-528: a lane-scoped invite auto-grants its lane(s) to the NEW
        // member on join. Only for a fresh membership — applying to an existing
        // (possibly unscoped, broader) member would silently narrow their access.
        await applyInviteLaneScopes(
          c.env,
          invite.project_id,
          user.id,
          parseScopeLanes(invite.scope_lanes),
          invite.created_by,
          finalRole,
        )
      }
    } catch (err) {
      console.error("[invites] accept failed:", err)
      return c.json({ error: "Failed to accept invite" }, 500)
    }

    return c.json({ projectId: invite.project_id, role: finalRole })
  },
)

// DELETE /api/v2/projects/:projectId/invites/:token — revoke an unused invite.
projects.delete("/:projectId/invites/:token", authMiddleware, async (c) => {
  const user = c.get("user")
  const projectId = c.req.param("projectId") as string

  const callerRole = await resolveProjectRole(c.env, user, projectId)
  if (!callerRole || callerRole.level < INVITE_MIN_ROLE) {
    return c.json(roleRequiredBody("role >= project_lead required", INVITE_MIN_ROLE, callerRole), 403)
  }
  const unelevated = await projectElevationDenial(c, callerRole)
  if (unelevated) return unelevated

  // The People list names an invite by its ref, not its token (services/invite-ref.ts).
  const pending = await c.env.AQUILLA_PG.prepare(
    "SELECT token FROM project_invites WHERE project_id = ? AND used_by IS NULL",
  )
    .bind(projectId)
    .all<{ token: string }>()
  const token = await resolveInviteToken(
    (pending.results ?? []).map((r) => r.token),
    c.req.param("token") as string,
  )
  if (!token) return c.json({ removed: false })

  const invite = await isAdminActor(c.env, user)
    ? await c.env.AQUILLA_PG.prepare(
        "SELECT role_level, email FROM project_invites WHERE token = ? AND project_id = ? AND used_by IS NULL",
      )
        .bind(token, projectId)
        .first<{ role_level: number; email: string | null }>()
    : null
  const result = await c.env.AQUILLA_PG.prepare(
    `DELETE FROM project_invites
      WHERE token = ? AND project_id = ? AND used_by IS NULL`,
  )
    .bind(token, projectId)
    .run()

  const changes = result.meta?.changes
  const removed = typeof changes === "number" ? changes > 0 : true
  if (removed && invite) {
    await auditMembershipChange(c.env, user, {
      action: "project.invite.revoke",
      where: { scope: "project", projectId },
      roleBefore: Number(invite.role_level),
      roleAfter: null,
      email: invite.email,
    })
  }
  return c.json({ removed })
})

export default projects
