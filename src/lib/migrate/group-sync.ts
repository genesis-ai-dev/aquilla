// Walk the GitLab group tree → plan org/team structure → upsert it into NEON
// (via the trusted /migrate/groups + /migrate/users endpoints). This is the
// Neon replacement for scripts/migrate-groups.ts's old `wrangler d1` Layer A,
// folded into a reusable helper so the content delta (migrate-all) can create
// new orgs/teams inline — completing the D1→Neon cutover.
//
// I/O orchestration (GitLab REST + worker HTTP); the planning is delegated to
// the pure, unit-tested planGroupImport.

import {
  listTopLevelGroups,
  listDescendantGroups,
  listGroupMembers,
} from "./gitlab/api"
import { planGroupImport, type GitLabSubgroupNode, type ResolvedMember, type GroupImportPlan } from "./groups"
import { orgLegacyUuidFor, teamLegacyUuidFor } from "./ids"
import type { GitLabCredentials } from "./gitlab/auth"
import { createHash } from "node:crypto"

/** A GitLab namespace (full_path) → its aquilla org + (optional) team, by the
 *  stable legacy_uuids. Used to place each project. */
export interface Placement {
  orgLegacyUuid: string
  teamLegacyUuid: string | null
}

export interface GroupSyncResult {
  /** full_path → placement, for every group in the tree. */
  placeIdx: Map<string, Placement>
  /** The planned structure (orgs/teams/members + conflicts) — for reporting. */
  plan: GroupImportPlan
  /** legacy_uuid → id, after upsert (empty when apply=false or skipped). */
  orgIdByUuid: Map<string, number>
  teamIdByUuid: Map<string, number>
  /** Stable digest of `plan` — persist it and pass back as `lastPlanHash`. */
  planHash: string
  /** True when apply was requested but the plan matched `lastPlanHash`, so the
   *  /migrate/groups upsert was not sent. */
  skipped: boolean
  /** AQU-1800: lane-access rows written (apply) or that an apply would write
   *  (dry run). Null when the upsert was skipped, so it is never read as 0. */
  laneGrants: number | null
}

export interface GroupSyncHttp {
  /** Sync-worker base, e.g. https://api.aquilla.app/sync */
  syncBase: string
  /** Trusted headers (Authorization: Bearer SYNC_SECRET_KEY + content-type). */
  headers: Record<string, string>
  /** Injectable for tests; defaults to global fetch. */
  fetchFn?: typeof fetch
}

/** sha256 of the plan with object keys sorted, so two walks that produce the
 *  same structure hash identically regardless of key insertion order. */
export function hashGroupPlan(plan: GroupImportPlan): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v as Record<string, unknown>)
              .sort()
              .map((k) => [k, canon((v as Record<string, unknown>)[k])]),
          )
        : v
  return createHash("sha256").update(JSON.stringify(canon(plan))).digest("hex")
}

/**
 * Build the placement index + a group import plan from the live GitLab tree,
 * resolving members against Neon users, and (when apply) upsert orgs/teams/
 * members into Neon. Idempotent end-to-end (the endpoint dedups on legacy_uuid).
 */
export async function syncGroupsToNeon(
  creds: GitLabCredentials,
  http: GroupSyncHttp,
  opts: {
    namespace?: string
    apply: boolean
    /** planHash from the previous applied run; an identical plan skips the
     *  upsert (every re-send is ~3.7K no-op member inserts on Neon). */
    lastPlanHash?: string
    /** Send the upsert even when the hash matches (e.g. rows were removed in Neon). */
    force?: boolean
  },
): Promise<GroupSyncResult> {
  if (opts.namespace !== undefined && !opts.namespace.trim()) throw new Error("Empty subgroup namespace")
  const doFetch = http.fetchFn ?? fetch

  // 1) Walk the tree once: placement index + effective members per group.
  const tops = (await listTopLevelGroups(creds)).filter(top => !opts.namespace || opts.namespace.startsWith(top.full_path + "/"))
  const placeIdx = new Map<string, Placement>()
  const subgroups: GitLabSubgroupNode[] = []
  const rawMembersByGroupId = new Map<number, { id: number; username: string; access_level: number }[]>()
  const collect = async (groupId: number) => {
    const ms = await listGroupMembers(creds, groupId)
    rawMembersByGroupId.set(groupId, ms.map((m) => ({ id: m.id, username: m.username, access_level: m.access_level })))
  }
  for (const top of tops) {
    placeIdx.set(top.full_path, { orgLegacyUuid: orgLegacyUuidFor(top.id), teamLegacyUuid: null })
    await collect(top.id)
    for (const d of await listDescendantGroups(creds, top.id)) {
      if (opts.namespace && d.full_path !== opts.namespace) continue
      placeIdx.set(d.full_path, { orgLegacyUuid: orgLegacyUuidFor(top.id), teamLegacyUuid: teamLegacyUuidFor(d.id) })
      subgroups.push({ id: d.id, name: d.name, full_path: d.full_path, topLevelId: top.id })
      await collect(d.id)
    }
  }

  if (opts.namespace && !placeIdx.has(opts.namespace)) {
    throw new Error("GitLab subgroup was not found")
  }
  // Usernames and email addresses can change. Only verified provenance grants access.
  const usersRes = await doFetch(`${http.syncBase}/migrate/users?identityLinks=1`, { headers: http.headers })
  if (!usersRes.ok) throw new Error(`migrate/users HTTP ${usersRes.status}`)
  const { users, identityLinks } = await usersRes.json() as {
    users: {id: number}[]
    identityLinks: {gitlabUserId: number; userId: number}[]
  }
  if (!Array.isArray(identityLinks)) throw new Error("Missing verified identity links")
  const knownUsers = new Set(users.map(user => user.id))
  const relevantIds = new Set([...rawMembersByGroupId.values()].flatMap(members => members.map(member => member.id)))
  const linked = new Map<number, number>()
  for (const link of identityLinks) {
    if (!relevantIds.has(link.gitlabUserId)) continue
    if (!Number.isSafeInteger(link.gitlabUserId) || link.gitlabUserId <= 0 || !knownUsers.has(link.userId)) throw new Error("Invalid migration identity link")
    if (linked.has(link.gitlabUserId) && linked.get(link.gitlabUserId) !== link.userId) throw new Error("Ambiguous migration identity link")
    linked.set(link.gitlabUserId, link.userId)
  }
  const membersByGroupId = new Map<number, ResolvedMember[]>()
  for (const [gid, ms] of rawMembersByGroupId) {
    membersByGroupId.set(gid, ms.map((m) => ({ userId: linked.get(m.id) ?? null, username: m.username, access_level: m.access_level })))
  }

  // 3) Plan. existing={} → the plan lists every org/team; the endpoint's
  //    ON CONFLICT DO NOTHING makes re-sends no-ops, so we needn't read existing.
  const plan = planGroupImport({
    topGroups: tops.map((t) => ({ id: t.id, name: t.name, full_path: t.full_path })),
    subgroups,
    membersByGroupId,
    existing: { orgUuids: new Set(), teamUuids: new Set() },
  })

  if (opts.namespace) {
    if (plan.teams.length !== 1) {
      throw new Error(`Cannot provision ${opts.namespace}: a verified creator is required`)
    }
    // The daemon only repairs placement under an existing organization.
    // Reconciliation of organization-wide privileges belongs to the bulk importer.
    plan.orgs = []
    plan.orgMembers = []
  }
  const planHash = hashGroupPlan(plan)
  if (!opts.apply) {
    // AQU-1800: ask the endpoint what the apply would grant. Read-only on that
    // side, so a dry run still writes nothing.
    const dry = await doFetch(`${http.syncBase}/migrate/groups`, {
      method: "POST",
      headers: http.headers,
      body: JSON.stringify({ plan, dryRun: true }),
    })
    if (!dry.ok) throw new Error(`migrate/groups dry-run HTTP ${dry.status}: ${(await dry.text()).slice(0, 200)}`)
    const { would } = (await dry.json()) as { would?: { laneGrants?: number } }
    return {
      placeIdx,
      plan,
      orgIdByUuid: new Map(),
      teamIdByUuid: new Map(),
      planHash,
      skipped: false,
      laneGrants: would?.laneGrants ?? 0,
    }
  }
  if (!opts.force && opts.lastPlanHash && opts.lastPlanHash === planHash) {
    return {
      placeIdx,
      plan,
      orgIdByUuid: new Map(),
      teamIdByUuid: new Map(),
      planHash,
      skipped: true,
      laneGrants: null,
    }
  }

  // 4) Upsert into Neon, get back the legacy_uuid→id maps.
  const res = await doFetch(`${http.syncBase}/migrate/groups`, {
    method: "POST",
    headers: http.headers,
    body: JSON.stringify({ plan }),
  })
  if (!res.ok) throw new Error(`migrate/groups HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const body = (await res.json()) as {
    orgIdByUuid: Record<string, number>
    teamIdByUuid: Record<string, number>
    created?: { laneGrants?: number }
  }
  return {
    placeIdx,
    plan,
    orgIdByUuid: new Map(Object.entries(body.orgIdByUuid)),
    teamIdByUuid: new Map(Object.entries(body.teamIdByUuid)),
    planHash,
    skipped: false,
    laneGrants: body.created?.laneGrants ?? 0,
  }
}
