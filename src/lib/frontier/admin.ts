// Client for the site-wide admin surface (/api/v2/admin/*). The server gates
// every endpoint on the ADMIN_EMAILS allowlist (a separate axis from the
// org role ladder); a non-admin caller gets 403. The SPA never treats this
// as a security boundary — it calls `getAdminMe` to decide whether to render
// the /admin route, but the worker is the real gate.

import { FRONTIER_BASE } from "./auth"
import { fetchWithTimeout } from "./orgs"
import { UserError } from "@/lib/errors/user-error"
import { notifyElevationGranted } from "@/lib/errors/elevation-required-signal"

const authHeaders = (jwt: string): Record<string, string> => ({
  Authorization: `Bearer ${jwt}`,
})

export interface AdminOverview {
  orgs: number
  teams: number
  users: number
  activeProjects: number
  archivedProjects: number
  activeUsers7d: number
  /** Users created in the last 7 days. Absent on a server that predates the field. */
  newUsers7d?: number
}

export interface AdminTeam {
  id: number
  name: string
  createdAt: string
  orgId: number
  orgName: string | null
  /** Team member with org role project_lead (500), if any — otherwise null. */
  projectLeadUsername: string | null
  /** Organization owner username, if set — otherwise null. */
  ownerUsername: string | null
  memberCount: number
  projectCount: number
}

export interface AdminOrg {
  id: number
  name: string | null
  createdAt: string
  ownerUsername: string | null
  memberCount: number
  projectCount: number
  /** Teams in the org. Absent on a server that predates the field. */
  teamCount?: number
  /**
   * AQU-1071: active target lanes in the org — the enterprise billing band.
   * Optional so a server that predates the field renders "—" rather than a wrong 0.
   */
  activeLanguageCount?: number
}

export interface AdminUser {
  id: number
  username: string
  email: string
  displayName: string | null
  createdAt: string
  orgCount: number
  lastActiveAt: string | null
}

export interface AdminProject {
  id: string
  name: string
  orgId: number | null
  orgName: string | null
  archived: boolean
  createdAt: string
  deadlineAt: string | null
  creatorUsername: string | null
  totalCells: number
  validatedCells: number
  /**
   * AQU-1911: translated cells, with headings left out where the project (or
   * its org) leaves them out, like the two counts above. Optional: an older
   * server sends none.
   */
  filledCells?: number
  wordCount: number
  lastEditAt: number | null
  /**
   * AQU-1911: the latest sign of work — a cell edit, or a validation or
   * recording, which never move `lastEditAt` (AQU-950). Optional: an older
   * server sends none.
   */
  lastActivityAt?: number | null
  /** True when someone who is not a member of the owning org can access it. */
  shared: boolean
}

export interface AdminActivity {
  id: number
  userId: number
  username: string | null
  type: string | null
  description: string | null
  timestamp: string
}

/**
 * One ADMIN_EMAILS allowlist entry. `hasAccount: false` means the email is
 * allowlisted in wrangler.toml but no user row matches it (typo or
 * not-yet-registered) — surfaced so the list stays auditable from the UI.
 */
export interface AdminAdmin {
  email: string
  hasAccount: boolean
  userId?: number
  username?: string
  displayName?: string | null
  createdAt?: string
  lastActiveAt?: string | null
}

/**
 * Identity + elevation status for the current session. `hardened` reflects
 * whether the console requires the step-up gate; when it does, `elevated` says
 * whether a fresh step-up code has been entered (≤6h ago).
 */
export interface AdminMe {
  isPlatformAdmin: boolean
  username: string
  email: string
  hardened: boolean
  elevated: boolean
  elevatedUntil: string | null
}

export interface MigrationJobStatus {
  id: number
  project_id: number
  project_name: string
  namespace: string
  kind: "content" | "audio"
  sha: string
  stage: string
  attempts: number
  next_run_at: number
  updated_at: number
  error: string | null
}

export interface MigrationStatus {
  schemaVersion: number
  runner: string
  heartbeatAt: string
  updatedAt: string
  dryRun: boolean
  queue: {
    projects: Array<{ status: string; count: number }>
    jobs: Array<{ kind: "content" | "audio"; stage: string; count: number }>
    recentJobs: MigrationJobStatus[]
  }
  active: Array<{
    jobId: number
    kind: "content" | "audio"
    stage: string
    startedAt: number
    progress?: { total: number; copied: number; missingOid: number; lfsMiss: number; failed: number; events: number }
  }>
  lastInboxPollAt: string | null
  lastInboxEnqueued: number
  lastReconcileAt: string | null
  lastReconcileEnqueued: number
  reconcileHighWaterMark: string | null
}

/** Champion/challenger experiment on the default chat model (mirrors auth-worker AbTestConfig). */
export interface AbTestConfig {
  enabled: boolean
  challengerModel: string
  /** 0–100: share of default-model traffic served by the challenger. */
  trafficPct: number
}

/** Global, runtime-editable AI config (mirrors auth-worker PlatformSettings). */
export interface PlatformSettings {
  defaultLlmModel?: string
  agentModel?: string
  /** Autopilot FAST tier (summarize, support check, passage detection).
   *  Send "" to clear it and fall back to the server's env/default. */
  contextualFastModel?: string
  /** Autopilot DEEP tier (the verifier stances). "" clears it. */
  contextualDeepModel?: string
  allowedModels?: string[]
  aiUserDailyLimit?: number
  aiGlobalDailyLimit?: number
  aiBudgetEnforce?: boolean
  abTest?: AbTestConfig
}

export interface PlatformSettingsResponse {
  settings: PlatformSettings
  version: number
  updatedAt: string | null
  updatedBy: number | null
  /** The values actually in force right now (store value OR env fallback). */
  effective: {
    defaultLlmModel: string
    agentModel: string
    /** What the autopilot tiers resolve to right now, store value or not. */
    contextualFastModel: string
    contextualDeepModel: string
    allowedModels: string[]
  }
}

/** Best-effort extraction of the server's error message for UI display. */
async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string; error?: string }
    return body.message || body.error || `HTTP ${res.status}`
  } catch {
    return `HTTP ${res.status}`
  }
}

/**
 * Probe whether the current session is a platform admin. Resolves to false on
 * 403 (ordinary user) and re-throws only on unexpected transport/server
 * errors, so callers can gate UI without a try/catch for the common case.
 */
export async function getAdminMe(jwt: string): Promise<boolean> {
  return (await getAdminStatus(jwt)) !== null
}

/**
 * Full admin identity + elevation status. Resolves to null on 403 (account
 * email not in the ADMIN_EMAILS allowlist); a 401 remains session expiry.
 */
export async function getAdminStatus(jwt: string): Promise<AdminMe | null> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/me`, { headers: authHeaders(jwt) })
  if (res.status === 403) return null
  if (!res.ok) throw new UserError(res.status, "")
  const body = (await res.json()) as AdminMe
  return body.isPlatformAdmin ? body : null
}

/**
 * Request a step-up elevation code, emailed to the admin's account address.
 * In local/e2e (no mail binding) the server returns the code as `devCode` so
 * the flow is testable; production always emails and never returns it.
 */
export async function requestAdminElevation(jwt: string): Promise<{ sent: boolean; devCode?: string }> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/elevation/request`, {
    method: "POST",
    headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  const body = (await res.json()) as { ok: boolean; sent: boolean; devCode?: string }
  return { sent: body.sent, devCode: body.devCode }
}

/** Exchange a code for a ~6h elevated session. Throws UserError(400) on a bad code. */
export async function verifyAdminElevation(jwt: string, code: string, approveAccount?: {generation: string; code: string}): Promise<{ elevatedUntil: string }> {
  const path = approveAccount ? "approve-account" : "verify"
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/elevation/${path}`, {
    method: "POST",
    headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
    body: JSON.stringify({ code, approveAccount }),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  const body = (await res.json()) as { elevatedUntil: string }
  // OPS-44: every step-up path (the global prompt, the admin console gate)
  // lands here, so this is where waiting work hears that it may retry.
  notifyElevationGranted()
  return body
}

export async function getPlatformSettings(jwt: string): Promise<PlatformSettingsResponse> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/settings`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as PlatformSettingsResponse
}

export async function updatePlatformSettings(
  jwt: string,
  patch: PlatformSettings & { ifMatchVersion: number },
): Promise<{ settings: PlatformSettings; version: number }> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/settings`, {
    method: "PATCH",
    headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as { settings: PlatformSettings; version: number }
}

/** One model/arm aggregate from GET /api/v2/admin/ab-results. */
export interface AbResultRow {
  model: string
  arm: "champion" | "challenger"
  requests: number
  errors: number
  accepted: number
  edited: number
  rejected: number
  avgLatencyMs: number | null
  /** Mean normalized edit distance [0,1] over decided drafts — lower = better. */
  avgEditDistance: number | null
}

export async function getAbResults(jwt: string, days = 30): Promise<{ days: number; results: AbResultRow[] }> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/admin/ab-results?days=${encodeURIComponent(String(days))}`,
    { headers: authHeaders(jwt) },
  )
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as { days: number; results: AbResultRow[] }
}

export async function getAdminAdmins(jwt: string): Promise<AdminAdmin[]> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/admins`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, "")
  return ((await res.json()) as { admins: AdminAdmin[] }).admins
}

export async function getAdminMigrationStatus(jwt: string): Promise<MigrationStatus | null> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/migration-status`, {
    headers: authHeaders(jwt),
  })
  if (!res.ok) throw new UserError(res.status, "")
  return ((await res.json()) as { status: MigrationStatus | null }).status
}

export async function getAdminOverview(jwt: string): Promise<AdminOverview> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/overview`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, "")
  return (await res.json()) as AdminOverview
}

export async function getAdminOrgs(jwt: string): Promise<AdminOrg[]> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/orgs`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, "")
  return ((await res.json()) as { orgs: AdminOrg[] }).orgs
}

export type AdminLens = "all" | "active" | "archived" | "needs-attention"

/** One page of an admin directory. `q` and filters apply before the page is cut. */
export interface AdminListQuery {
  q?: string
  limit: number
  offset: number
  sort?: string
  dir?: "asc" | "desc"
  lens?: AdminLens
  orgId?: number
}

export interface AdminListPage<T> {
  rows: T[]
  total: number
  limit: number
  offset: number
  overdue: number | null
}

function adminListUrl(path: string, query: AdminListQuery): string {
  const params = new URLSearchParams()
  params.set("limit", String(query.limit))
  params.set("offset", String(query.offset))
  if (query.q) params.set("q", query.q)
  if (query.sort) params.set("sort", query.sort)
  if (query.dir) params.set("dir", query.dir)
  if (query.lens && query.lens !== "all") params.set("lens", query.lens)
  if (query.orgId != null) params.set("orgId", String(query.orgId))
  return `${FRONTIER_BASE}${path}?${params.toString()}`
}

async function readAdminPage<T>(res: Response, key: string): Promise<AdminListPage<T>> {
  if (!res.ok) throw new UserError(res.status, "")
  const body = (await res.json()) as Record<string, unknown>
  return {
    rows: (body[key] as T[]) ?? [],
    total: Number(body.total ?? 0),
    limit: Number(body.limit ?? 0),
    offset: Number(body.offset ?? 0),
    overdue: body.overdue == null ? null : Number(body.overdue),
  }
}

export async function getAdminOrgsPage(jwt: string, query: AdminListQuery): Promise<AdminListPage<AdminOrg>> {
  const res = await fetchWithTimeout(adminListUrl("/api/v2/admin/orgs", query), { headers: authHeaders(jwt) })
  return readAdminPage<AdminOrg>(res, "orgs")
}

export async function getAdminOrg(jwt: string, orgId: number): Promise<AdminOrg> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/orgs/${orgId}`, { headers: authHeaders(jwt) })
  if (res.status === 404) throw new UserError(404, "Organization not found")
  if (!res.ok) throw new UserError(res.status, "")
  return ((await res.json()) as { org: AdminOrg }).org
}

export async function getAdminTeamsPage(jwt: string, query: AdminListQuery): Promise<AdminListPage<AdminTeam>> {
  const res = await fetchWithTimeout(adminListUrl("/api/v2/admin/teams", query), { headers: authHeaders(jwt) })
  return readAdminPage<AdminTeam>(res, "teams")
}

export async function getAdminUsers(jwt: string): Promise<AdminUser[]> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/users`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, "")
  return ((await res.json()) as { users: AdminUser[] }).users
}

export async function getAdminUsersPage(jwt: string, query: AdminListQuery): Promise<AdminListPage<AdminUser>> {
  const res = await fetchWithTimeout(adminListUrl("/api/v2/admin/users", query), { headers: authHeaders(jwt) })
  return readAdminPage<AdminUser>(res, "users")
}

export async function getAdminProjects(jwt: string): Promise<AdminProject[]> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/projects`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, "")
  return ((await res.json()) as { projects: AdminProject[] }).projects
}

export async function getAdminProjectsPage(
  jwt: string,
  query: AdminListQuery,
): Promise<AdminListPage<AdminProject>> {
  const res = await fetchWithTimeout(adminListUrl("/api/v2/admin/projects", query), { headers: authHeaders(jwt) })
  return readAdminPage<AdminProject>(res, "projects")
}

export interface AdminOrgMember {
  userId: number
  username: string
  displayName: string | null
  email: string
  /** Org role level; label it with `roleDisplayLabel`. */
  roleLevel: number
  joinedAt: string | null
  lastActiveAt: string | null
}

export async function getAdminOrgMembers(jwt: string, orgId: number): Promise<AdminOrgMember[]> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/orgs/${orgId}/members`, {
    headers: authHeaders(jwt),
  })
  if (!res.ok) throw new UserError(res.status, "")
  return ((await res.json()) as { members: AdminOrgMember[] }).members
}

export interface AdminUserDetail {
  user: { id: number; username: string; email: string; displayName: string | null; createdAt: string }
  orgs: Array<{
    orgId: number
    name: string | null
    roleLevel: number
    joinedAt: string | null
    lastActiveAt: string | null
  }>
  /** Direct project memberships only; access through an org role or a team is not listed. */
  projects: Array<{
    projectId: string
    name: string
    orgId: number | null
    orgName: string | null
    archived: boolean
    roleLevel: number
  }>
}

export async function getAdminUser(jwt: string, userId: number): Promise<AdminUserDetail> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/users/${userId}`, {
    headers: authHeaders(jwt),
  })
  if (!res.ok) throw new UserError(res.status, "")
  return (await res.json()) as AdminUserDetail
}

export interface AdminFieldPlan {
  freeWeeklyAllowance?: number
  freeWeeklyRawUsd?: number
  teamMultipleOfFree?: number
  teamWeeklyRawUsd?: number
  freeWeeklyUnits?: number
  teamWeeklyUnits?: number
  /** AQU-2067: Team's raw cost at 100% use against its weekly revenue (spec Q7). */
  teamCost?: {
    teamWeeklyRawUsd: number
    teamWeeklyRevenueUsd: number
    costShareOfRevenue: number
    maxCostShare: number
    exceedsMaxShare: boolean
  }
  /** Meter units per raw provider dollar; admin display only. */
  unitsPerRawUsd?: number
  name: string
  intervalDays: number
  priceCents: number
  includedWords: number
  addonWords: number
  addonPriceCents: number
  talkToUsWordsPerYear: number
  stripePriceField: string | null
  stripePriceAddon: string | null
  wordsPerCredit: number
  exploreCreditsPerCycle: number
  fieldCreditsPerCycle: number
  addonCredits: number
  enterpriseCreditsPerLanguagePerYear: number
}

export type BillingMeterMode = "off" | "shadow" | "enforce"
export type OrgTier = "free" | "team" | "enterprise"

export interface AdminBillingPlans {
  weeklyUsageEnforced?: boolean
  meterMode?: BillingMeterMode
  plan: AdminFieldPlan
  version: number
  stripeConfigured: boolean
  note: string
}

export interface AdminBillingOrg {
  ownerUsername?: string | null
  weeklyAllowance?: number | null
  /** AQU-2067: the plan an admin set (org_billing.tier). */
  tier: OrgTier
  contractEndsAt: string | null
  /** What the resolver answers now: Stripe Team or a contract grace can differ from `tier`. */
  resolvedTier: OrgTier
  planSource: "default" | "stored" | "stripe" | "contract_grace"
  graceEndsAt: string | null
  /** Meter units per week in effect; null = unmetered. */
  effectiveWeeklyAllowance: number | null
  orgId: number
  orgName: string | null
  plan: "none" | "explore" | "field" | "enterprise"
  status: string
  wordsUsed: number
  allowanceWords: number | null
  remainingWords: number | null
  addonPacks: number
  complimentaryWords: number
  hardCapWords: number | null
  periodStart: string | null
  periodEnd: string | null
  creditsUsed: number
  allowanceCredits: number
  remainingCredits: number
  complimentaryCredits: number
  includedCredits: number
  languageCount: number
  includedCreditsOverride: number | null
  billedLanguageCountOverride: number | null
  wordsPerCredit: number
}

export interface FieldPlanPatch {
  freeWeeklyAllowance?: number
  freeWeeklyRawUsd?: number
  teamMultipleOfFree?: number
  priceCents?: number
  addonPriceCents?: number
  includedWords?: number
  addonWords?: number
  talkToUsWordsPerYear?: number
  wordsPerCredit?: number
  exploreCreditsPerCycle?: number
  fieldCreditsPerCycle?: number
  addonCredits?: number
  enterpriseCreditsPerLanguagePerYear?: number
  ifMatchVersion: number
}

export async function getAdminBillingPlans(jwt: string): Promise<AdminBillingPlans> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/billing/plans`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as AdminBillingPlans
}

export async function updateAdminBillingPlans(
  jwt: string,
  patch: FieldPlanPatch,
): Promise<{ plan: AdminFieldPlan; version: number; warnings: string[] }> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/billing/plans`, {
    method: "PATCH",
    headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as { plan: AdminFieldPlan; version: number; warnings: string[] }
}

/** `paid` = Team or Enterprise. */
export type AdminBillingTierFilter = OrgTier | "paid"
/** `usage`: most agent credits used this period first. */
export type AdminBillingSort = "name" | "usage"

export interface AdminBillingOrgQuery {
  q?: string
  tier?: AdminBillingTierFilter
  sort?: AdminBillingSort
  limit?: number
  offset?: number
}

/** One page of orgs; `total` counts every match for paging. */
export async function getAdminBillingOrgs(
  jwt: string,
  query: AdminBillingOrgQuery = {},
): Promise<{ orgs: AdminBillingOrg[]; total: number }> {
  const params = new URLSearchParams()
  if (query.q?.trim()) params.set("q", query.q.trim())
  if (query.tier) params.set("tier", query.tier)
  if (query.sort && query.sort !== "name") params.set("sort", query.sort)
  if (query.limit !== undefined) params.set("limit", String(query.limit))
  if (query.offset !== undefined) params.set("offset", String(query.offset))
  const qs = params.toString()
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/billing/orgs${qs ? `?${qs}` : ""}`, {
    headers: authHeaders(jwt),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  const body = (await res.json()) as { orgs: AdminBillingOrg[]; total: number }
  return { orgs: body.orgs, total: body.total }
}

/** One org's row, for refreshing it after a change. */
export async function getAdminBillingOrg(jwt: string, orgId: number): Promise<AdminBillingOrg> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/billing/orgs/${orgId}`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return ((await res.json()) as { org: AdminBillingOrg }).org
}

export async function patchAdminBillingOrg(
  jwt: string,
  orgId: number,
  patch: {
    plan?: AdminBillingOrg["plan"]
    complimentaryWords?: number
    hardCapWords?: number | null
    includedCredits?: number | null
    billedLanguageCount?: number | null
  },
): Promise<void> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/billing/org/${encodeURIComponent(String(orgId))}`, {
    method: "PATCH",
    headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

export async function grantAdminWords(jwt: string, orgId: number, words: number, reason: string): Promise<void> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/admin/billing/org/${encodeURIComponent(String(orgId))}/grant-words`,
    {
      method: "POST",
      headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ words, reason }),
    },
  )
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

export async function resetAdminWords(jwt: string, orgId: number, reason: string): Promise<void> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/admin/billing/org/${encodeURIComponent(String(orgId))}/reset-words`,
    {
      method: "POST",
      headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    },
  )
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

export async function grantAdminCredits(jwt: string, orgId: number, credits: number, reason: string): Promise<void> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/admin/billing/org/${encodeURIComponent(String(orgId))}/grant-credits`,
    {
      method: "POST",
      headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ credits, reason }),
    },
  )
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

export async function resetAdminCredits(jwt: string, orgId: number, reason: string): Promise<void> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/admin/billing/org/${encodeURIComponent(String(orgId))}/reset-credits`,
    {
      method: "POST",
      headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    },
  )
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

export async function getAdminActivity(jwt: string, limit = 100): Promise<AdminActivity[]> {
  const url = `${FRONTIER_BASE}/api/v2/admin/activity?limit=${encodeURIComponent(String(limit))}`
  const res = await fetchWithTimeout(url, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, "")
  return ((await res.json()) as { activity: AdminActivity[] }).activity
}

/**
 * One agent session in the list response (metadata only, no full convo).
 * For weekly qualitative product review: see missed tool calls, unhelpful loops,
 * users having to rephrase.
 */
export interface AdminAgentSession {
  sessionId: string
  projectId: string
  userId: number
  username: string | null
  projectName: string | null
  title: string
  messageCount: number
  runCount: number
  lastStatus: string | null
  createdAt: number
  updatedAt: number
}

/**
 * One agent session's full transcript plus its runs. The convo may contain
 * unpublished scripture — this is admin-gated and should never be exposed to
 * non-admins.
 */
export interface AdminAgentSessionDetail {
  session: {
    sessionId: string
    projectId: string
    userId: number
    username: string | null
    projectName: string | null
    title: string
    convo: unknown[]
    untrustedActive: boolean
    createdAt: number
    updatedAt: number
  }
  runs: Array<{
    runId: string
    prompt: string
    model: string
    status: string
    promptTokens: number
    completionTokens: number
    costCents: number
    steps: number
    stagedCount: number
    startedAt: number
    endedAt: number | null
  }>
}

export async function getAdminAgentSessions(
  jwt: string,
  limit = 50,
  cursor?: string,
): Promise<{ sessions: AdminAgentSession[]; nextCursor: number | null }> {
  const params = new URLSearchParams({ limit: String(limit) })
  if (cursor) params.set("cursor", cursor)
  const url = `${FRONTIER_BASE}/api/v2/admin/agent-sessions?${params.toString()}`
  const res = await fetchWithTimeout(url, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as { sessions: AdminAgentSession[]; nextCursor: number | null }
}

export async function getAdminAgentSession(jwt: string, sessionId: string): Promise<AdminAgentSessionDetail> {
  const url = `${FRONTIER_BASE}/api/v2/admin/agent-sessions/${encodeURIComponent(sessionId)}`
  const res = await fetchWithTimeout(url, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as AdminAgentSessionDetail
}

// ── Retention (GET /api/v2/admin/retention) ──────────────────────────────
// Mirrors auth-worker/src/lib/retention.ts — see there for definitions.

export interface AdminDayNRetention {
  eligible: number
  retained: number
  rate: number | null
}

export interface AdminWeeklyCohort {
  weekStart: string
  size: number
  retained: number[]
}

export interface AdminRetention {
  asOf: string
  dau: number
  avgDau7: number
  wau: number
  mau: number
  stickiness: number | null
  newUsers7: number
  newUsers30: number
  totalUsers: number
  retention: { d1: AdminDayNRetention; d7: AdminDayNRetention; d30: AdminDayNRetention }
  daily: Array<{ day: string; active: number }>
  cohorts: AdminWeeklyCohort[]
}

export async function getAdminRetention(jwt: string, days = 90): Promise<AdminRetention> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/retention?days=${days}`, {
    headers: authHeaders(jwt),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as AdminRetention
}

/** Email the weekly|monthly recap to the calling admin now. */
export async function sendAdminRetentionReport(
  jwt: string,
  period: "weekly" | "monthly",
): Promise<{ subject: string }> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/retention/report`, {
    method: "POST",
    headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
    body: JSON.stringify({ period }),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as { subject: string }
}

/** AQU-2067: the per-org override in raw provider dollars; null = plan default. */
export async function patchAdminWeeklyAllowance(jwt: string, orgId: number, allowanceRawUsd: number | null) {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/admin/billing/org/${orgId}/weekly-allowance`,
    { method: 'PATCH', headers: { ...authHeaders(jwt), 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowanceRawUsd, reason: 'Admin weekly capacity adjustment' }) },
  )
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

/** AQU-2067: set an org's plan. contractEndsAt applies to Enterprise only. */
export async function patchAdminOrgPlan(
  jwt: string,
  orgId: number,
  plan: { tier: OrgTier; contractEndsAt?: string | null },
) {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/admin/billing/org/${orgId}/plan`,
    { method: 'PATCH', headers: { ...authHeaders(jwt), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...plan, reason: 'Admin plan change' }) },
  )
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

export interface WouldBlockPeriod {
  requests: number
  rawUsd: number
  byRail: Partial<Record<string, number>>
  /** userId null is background work with no live user. */
  users: { userId: number | null; username: string | null; requests: number; rails: string[] }[]
}

export interface WouldBlockOrg {
  orgId: number
  orgName: string | null
  current: WouldBlockPeriod
  previous: WouldBlockPeriod
  lastAt: string
  tier?: OrgTier
  /** Share of this period's allowance used; null = unmetered. */
  pctUsed?: number | null
}

/** AQU-2067: shadow-mode would-block report (spec §5.4). */
export async function getAdminWouldBlock(jwt: string): Promise<{ meterMode: BillingMeterMode; orgs: WouldBlockOrg[] }> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/billing/would-block`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as { meterMode: BillingMeterMode; orgs: WouldBlockOrg[] }
}

// --- Feedback routes: who is emailed when a user sends "Report a problem" ---

export interface AdminFeedbackRoute {
  id: number
  orgId: number
  orgName: string | null
  /** Empty = the whole org. */
  projectIds: string[]
  projects: { id: string; name: string }[]
  emails: string[]
  label: string | null
  enabled: boolean
  createdAt: string | null
  /** Of `emails`, the ones we no longer mail: they bounced for good, or use a test domain. */
  undeliverable?: string[]
  /** When each of `emails` last received mail (ISO). No entry = no delivery on record. */
  lastDelivered?: Record<string, string>
}

export interface FeedbackRouteInput {
  orgId: number
  projectIds: string[]
  emails: string[]
  label: string | null
  enabled: boolean
}

export async function getAdminFeedbackRoutes(jwt: string): Promise<AdminFeedbackRoute[]> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/feedback-routes`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return ((await res.json()) as { routes: AdminFeedbackRoute[] }).routes
}

export async function createAdminFeedbackRoute(jwt: string, input: FeedbackRouteInput): Promise<AdminFeedbackRoute> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/feedback-routes`, {
    method: "POST",
    headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return ((await res.json()) as { route: AdminFeedbackRoute }).route
}

export async function updateAdminFeedbackRoute(
  jwt: string,
  id: number,
  patch: Partial<Omit<FeedbackRouteInput, "orgId">>,
): Promise<AdminFeedbackRoute> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/feedback-routes/${id}`, {
    method: "PATCH",
    headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return ((await res.json()) as { route: AdminFeedbackRoute }).route
}

export async function deleteAdminFeedbackRoute(jwt: string, id: number): Promise<void> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/feedback-routes/${id}`, {
    method: "DELETE",
    headers: authHeaders(jwt),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

// --- Undeliverable email: addresses we stopped mailing after a permanent bounce ---

export interface AdminEmailSuppression {
  email: string
  /** Cloudflare's failure cause, e.g. `suppressed`, `mailbox_gmail_unknown`. */
  reason: string
  detail: string | null
  /** The sender and subject of the last failed message: which product and which mail. */
  lastSender: string | null
  lastSubject: string | null
  firstFailedAt: string
  lastFailedAt: string
}

export async function getAdminEmailSuppressions(jwt: string): Promise<AdminEmailSuppression[]> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/email-suppressions`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return ((await res.json()) as { suppressions: AdminEmailSuppression[] }).suppressions
}

/** Let an address receive mail again. It is blocked again if its next message fails too. */
export async function clearAdminEmailSuppression(jwt: string, email: string): Promise<void> {
  const res = await fetchWithTimeout(
    `${FRONTIER_BASE}/api/v2/admin/email-suppressions/${encodeURIComponent(email)}`,
    { method: "DELETE", headers: authHeaders(jwt) },
  )
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

// --- Dev access (AQU-2469): who may use dev.aquilla.app ---

export interface AdminDevAccessEntry {
  email: string
  /** Email of the admin who added it; null for keys written from the command line. */
  addedBy: string | null
  addedAt: string | null
}

export interface AdminDevAccessList {
  /** False everywhere but dev, where the list does nothing. */
  enabled: boolean
  entries: AdminDevAccessEntry[]
}

export async function getAdminDevAccess(jwt: string): Promise<AdminDevAccessList> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/dev-access`, { headers: authHeaders(jwt) })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return (await res.json()) as AdminDevAccessList
}

export async function addAdminDevAccess(jwt: string, email: string): Promise<AdminDevAccessEntry> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/dev-access`, {
    method: "POST",
    headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  return ((await res.json()) as { entry: AdminDevAccessEntry }).entry
}

export async function removeAdminDevAccess(jwt: string, email: string): Promise<void> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/dev-access/${encodeURIComponent(email)}`, {
    method: "DELETE",
    headers: authHeaders(jwt),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
}

/** Admin-only authenticator endpoints. Never persist returned enrollment secrets. */
export async function adminTotp<T>(jwt: string, path = "", body?: object): Promise<T> {
  const res = await fetchWithTimeout(`${FRONTIER_BASE}/api/v2/admin/totp${path ? `/${path}` : ""}`, {
    method: body ? "POST" : "GET",
    headers: { ...authHeaders(jwt), "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) throw new UserError(res.status, await readError(res))
  const result = await res.json() as T
  if ((path === "account" || path === "verify") && !(body as {disable?: boolean})?.disable) notifyElevationGranted()
  return result
}
