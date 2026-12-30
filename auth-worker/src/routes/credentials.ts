// External API credentials (personal access tokens) for the Agent API
// (AQU-533 §2 "Trust model"). Mounted at /api/v2/credentials.
//
//   POST   /            mint a credential — returns the plaintext token ONCE
//   GET    /            list the caller's credentials (never hashes)
//   DELETE /:id         revoke a credential (owner or platform admin; idempotent)
//
// Scope + autonomy rules (§2):
//   - A caller may only scope a credential to an org/project where they hold
//     >= CONTRIBUTOR (resolved live via the existing role resolvers).
//   - Mode 'act' additionally requires >= MAINTAINER on the scoped project or
//     org. An 'act' credential must therefore carry a scope.
//   - The credential is a ceiling only: every API call re-resolves the user's
//     live role, so a credential never exceeds the user.
//   - `access` (AQU-1242) is the credential's WRITE ceiling, orthogonal to
//     `mode`: 'read' refuses every write surface on the Agent API, 'write'
//     (the default, so existing tokens and callers are unaffected) is the
//     original grant. 'read' + mode 'act' is a contradiction and is rejected —
//     'act' means "commits apply immediately", and a read-only token has no
//     commits. Access is fixed at mint time; no API call can raise it.
//   - `pii` (AQU-1180) opts the credential IN to seeing real human identities
//     in agent-facing responses. Default off; requires OWNER of the scoped org
//     or project, and an unscoped credential can never carry it. Everything
//     the Agent API returns lands in whatever AI console holds the token, and
//     for translation teams in restricted regions that makes translator
//     identity a safety exposure — see sync-worker/src/external/pii.ts.

import { Hono } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { credentialMutation } from "../lib/account-mutation"
import { authMiddleware } from "../middleware/auth"
import type { AuthHonoEnv } from "../middleware/auth"
import { ROLE } from "../types"
import { resolveProjectRole } from "../services/project-permissions"
import { getEffectiveOrgRole } from "../services/org-permissions"
import {
  orgLevelWithoutUnelevatedAdmin,
  roleWithoutUnelevatedAdmin,
} from "../services/elevation-gate"
import { isPlatformAdmin } from "../middleware/platform-admin"
import { mintApiToken } from "../../../db/shared/api-credentials"
import { countRecentEvents, recordAuthEvent, userIdentifier, CREDENTIAL_MINT_MAX_PER_USER } from "../utils/rate-limit"

// Re-exported so the command layer imports credential validation from one place.
export { validateApiCredential } from "../../../db/shared/api-credentials"

const credentials = new Hono<AuthHonoEnv>()

const createSchema = z.object({
  name: z.string().min(1).max(200),
  mode: z.enum(["ask", "act"]),
  // AQU-1242: omitted = "write", so every existing caller (and the
  // /connect-agent grant flow) keeps minting read-write tokens unchanged.
  access: z.enum(["read", "write"]).optional(),
  orgId: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  // The UI sends its preset and a fallback timestamp for older workers.
  // Explicit API timestamps still work independently of the UI presets.
  lifetimeDays: z.union([z.literal(30), z.literal(90)]).optional(),
  expiresAt: z.string().datetime().optional(),
  // AQU-1180: opt IN to human identity in agent-facing responses. Omitted =
  // false; the safe answer is the one you get by not thinking about it.
  pii: z.boolean().optional(),
  // Opt IN to autonomous CreateProject inside the scoped org (org-scoped act
  // write tokens minted by an org OWNER only). Omitted = false (ask-mode).
  canCreateProjects: z.boolean().optional(),
})

interface CredentialRow {
  id: string
  name: string
  mode: "ask" | "act"
  access: "read" | "write"
  org_id: string | null
  org_ids?: string[] | null
  project_id: string | null
  token_prefix: string
  created_at: string
  expires_at: string | null
  last_used_at: string | null
  revoked_at: string | null
  pii: boolean | null
  can_create_projects?: boolean | null
  /** Set for OAuth grants (ChatGPT, Zapier); only the list query reads it. */
  acknowledged_at?: string | null
  oauth_resource?: string | null
}

/** Public JSON shape — never includes token_hash. */
function toDto(r: CredentialRow) {
  return {
    id: r.id,
    name: r.name,
    mode: r.mode,
    // AQU-1242: surfaced so the token list can mark which tokens can change
    // anything — the same reason `pii` is surfaced below.
    access: r.access,
    orgId: r.org_id,
    ...(r.org_ids != null ? { orgIds: r.org_ids } : {}),
    projectId: r.project_id,
    tokenPrefix: r.token_prefix,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    lastUsedAt: r.last_used_at,
    revokedAt: r.revoked_at,
    // AQU-1180: surfaced so the token list can mark which tokens see real
    // names — a human auditing their tokens has to be able to tell.
    pii: r.pii === true,
    canCreateProjects: r.can_create_projects === true,
    // A connected app (OAuth), not a token the user pasted somewhere: the list
    // labels it and offers no agent-setup instructions for it.
    oauth: r.oauth_resource != null,
    acknowledged: !!r.acknowledged_at,
  }
}

credentials.post("/", authMiddleware, zValidator("json", createSchema), async (c) => {
  const user = c.get("user")
  const { name, mode, orgId, projectId, expiresAt, pii, canCreateProjects, access } = c.req.valid("json")
  const wantsPii = pii === true
  const wantsCanCreateProjects = canCreateProjects === true
  const accessValue = access ?? "write"

  // AQU-1242: 'act' is a statement about how a commit behaves, so asking for it
  // on a token that can never commit is a mistake worth naming rather than
  // silently coercing — a caller who wrote both fields deliberately should learn
  // which one the server ignored, not discover it from a later 403.
  if (accessValue === "read" && mode === "act") {
    return c.json(
      {
        error: "validation_failed",
        message:
          "A read-only credential cannot be act-mode: act mode describes how a commit applies, and a read-only credential cannot commit. Use mode \"ask\" (it is not consulted on a read-only token) or access \"write\".",
      },
      400,
    )
  }

  // [Pen test] API security & data exposure (2026-08-13): throttle minting
  // before doing any scope resolution — see rate-limit.ts for rationale.
  const mintIdent = userIdentifier(user.id)
  const recentMints = await countRecentEvents(c.env.AQUILLA_PG, "credential_mint", mintIdent, { onlyFailures: false })
  if (recentMints >= CREDENTIAL_MINT_MAX_PER_USER) {
    return c.json(
      { error: "rate_limited", message: "Too many credentials minted recently. Please try again later." },
      429,
    )
  }
  await recordAuthEvent(c.env.AQUILLA_PG, "credential_mint", mintIdent, true)

  // Resolve the caller's live authority on the requested scope. A credential
  // can only be scoped where the user holds >= CONTRIBUTOR; 'act' needs
  // >= MAINTAINER. scopeLevel === null means "unscoped" (user-global).
  //
  // OPS-44: the scope level is taken from the caller's authority with
  // UN-ELEVATED platform-admin power stripped out. A PAT outlives the session
  // that minted it, so an admin who could mint one on bare admin authority
  // would hold a permanent cross-tenant credential that no later elevation
  // check can reach — routing around the step-up gate rather than passing it.
  // An elevated admin keeps the cross-tenant path; a genuine member of the
  // scope is unaffected, because for them the two answers are identical.
  let scopeLevel: number | null = null
  if (projectId) {
    const resolved = await resolveProjectRole(c.env, user, projectId)
    const role = resolved
      ? await roleWithoutUnelevatedAdmin(c, user, projectId, resolved)
      : null
    if (!role || role.level < ROLE.CONTRIBUTOR) {
      return c.json({ error: "scope_denied", message: "You need contributor access on this project to scope a credential to it." }, 403)
    }
    scopeLevel = role.level
  } else if (orgId) {
    const numericOrgId = Number(orgId)
    const level = Number.isInteger(numericOrgId)
      ? await orgLevelWithoutUnelevatedAdmin(
          c,
          numericOrgId,
          user,
          await getEffectiveOrgRole(c.env, numericOrgId, user),
        )
      : null
    if (level == null || level < ROLE.CONTRIBUTOR) {
      return c.json({ error: "scope_denied", message: "You need contributor access on this org to scope a credential to it." }, 403)
    }
    scopeLevel = level
  }

  if (mode === "act") {
    if (scopeLevel == null) {
      return c.json({ error: "scope_denied", message: "Act-mode credentials must be scoped to an org or project." }, 403)
    }
    if (scopeLevel < ROLE.MAINTAINER) {
      return c.json({ error: "scope_denied", message: "Act-mode credentials require maintainer access on the scoped org or project." }, 403)
    }
  }

  // AQU-1180: a `pii` credential hands a third-party AI console the real names
  // of everyone who has edited the project. That is a decision about other
  // people's safety, so it needs the person who is accountable for the team:
  // OWNER of the scope, not merely someone who can write to it. An unscoped
  // (user-global) credential can never carry it — there is no owner of "every
  // project this user can reach" to make that call.
  if (wantsPii) {
    if (scopeLevel === null) {
      return c.json(
        {
          error: "permission_denied",
          message:
            "A credential that exposes translator identity must be scoped to a single org or project, and minted by an owner of it.",
        },
        403,
      )
    }
    if (scopeLevel < ROLE.OWNER) {
      return c.json(
        {
          error: "permission_denied",
          message:
            "Only an owner of this org or project can mint a credential that exposes translator identity (names and user ids) to an agent.",
        },
        403,
      )
    }
  }

  // Autonomous CreateProject requires an org-scoped act write credential minted
  // by an org OWNER — project-scoped, unscoped, ask-mode, read-only, or
  // non-owner callers are refused explicitly.
  if (wantsCanCreateProjects) {
    if (accessValue !== "write" || mode !== "act") {
      return c.json(
        {
          error: "validation_failed",
          message:
            "Autonomous project creation requires an act-mode write credential.",
        },
        400,
      )
    }
    if (!orgId || projectId) {
      return c.json(
        {
          error: "permission_denied",
          message:
            "Autonomous project creation must be scoped to a single organization (not a single project or unscoped).",
        },
        403,
      )
    }
    if (scopeLevel === null || scopeLevel < ROLE.OWNER) {
      return c.json(
        {
          error: "permission_denied",
          message:
            "Only an owner of this organization can mint a credential that creates projects without per-project approval.",
        },
        403,
      )
    }
  }

  const { lifetimeDays } = c.req.valid("json")
  let expiresAtValue: string | null = null
  if (expiresAt && lifetimeDays === undefined) {
    const ts = new Date(expiresAt).getTime()
    if (Number.isNaN(ts)) {
      return c.json({ error: "validation_failed", message: "expiresAt is not a valid timestamp." }, 400)
    }
    if (ts <= Date.now()) {
      return c.json({ error: "validation_failed", message: "expiresAt must be in the future." }, 400)
    }
    expiresAtValue = new Date(ts).toISOString()
  }

  const { token, tokenHash, tokenPrefix } = await mintApiToken()
  const id = crypto.randomUUID()

  const row = await credentialMutation(c.env.AQUILLA_PG, user, tx => tx.prepare(
    `INSERT INTO api_credentials
        (id, user_id, name, token_prefix, token_hash, mode, org_id, project_id, expires_at, pii, access, can_create_projects)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?,
       COALESCE(now() + ?::int * interval '24 hours', ?::timestamptz), ?, ?, ?)
     RETURNING id, name, mode, access, org_id, project_id, token_prefix,
               created_at, expires_at, last_used_at, revoked_at, pii, can_create_projects`,
  )
    .bind(
      id,
      String(user.id),
      name,
      tokenPrefix,
      tokenHash,
      mode,
      orgId ?? null,
      projectId ?? null,
      lifetimeDays ?? null,
      expiresAtValue,
      wantsPii,
      accessValue,
      wantsCanCreateProjects,
    )
    .first<CredentialRow>())

  if (!row) return c.json({ error: "invalid_token" }, 401)

  // Plaintext token is returned exactly once — it is never stored or retrievable.
  return c.json({ token, credential: toDto(row) }, 201)
})

// A link in email only opens settings. Only a deliberate, authenticated
// owner action can acknowledge a reminder. It never extends the credential.
credentials.post("/:id/acknowledgement", authMiddleware, zValidator("json", z.object({
  acknowledged: z.boolean(),
})), async c => {
  const row = await c.env.AQUILLA_PG.prepare(`
    UPDATE api_credentials SET acknowledged_at = CASE WHEN ? THEN now() ELSE NULL END
    WHERE id::text = ? AND user_id = ? AND revoked_at IS NULL
      AND expires_at > now() AND expires_at <= now() + interval '168 hours'
    RETURNING id
  `).bind(c.req.valid("json").acknowledged, c.req.param("id"), String(c.get("user").id)).first()
  return row ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404)
})

// Keep an undismissed seven-day banner available until the one-day milestone,
// including for owners who were away during the email window. A short-lived
// token created after that window never had a seven-day reminder to retain.
// Reads and dismissals must agree on which milestone is current.
const advanceWindow = `CASE
  WHEN c.expires_at > now() AND c.expires_at <= now() + interval '24 hours' THEN 1
  WHEN c.expires_at > now() + interval '24 hours' AND c.expires_at <= now() + interval '168 hours'
    AND c.created_at < c.expires_at - interval '144 hours' THEN 7
END`

const milestone = z.object({ id: z.string().uuid(), days: z.union([z.literal(1), z.literal(7)]) })

// A dismissed expiry can reopen on failed use. Match the version the user
// saw so a stale tab cannot clear that newer warning or snooze it for the day.
credentials.post("/dismiss-notices", authMiddleware, zValidator("json", z.object({
  ids: z.array(z.string().uuid()),
  upcoming: milestone.extend({ others: z.array(milestone).optional() }).optional(),
  failureVersions: z.record(z.string().uuid(), z.string()).optional(),
})), async c => {
  const { ids, failureVersions, upcoming } = c.req.valid("json")
  const advances = upcoming ? [upcoming, ...(upcoming.others ?? [])] : []
  const milestones = Object.fromEntries(advances.map(item => [item.id, item.days]))
  // postgres.js serializes parameters inferred as jsonb. Bind our already
  // encoded maps as text so the driver cannot turn them into JSON strings.
  const seen = Object.fromEntries(ids.map(id => [id, failureVersions?.[id] ?? null]))
  await c.env.AQUILLA_PG.prepare(`
    WITH notice AS (SELECT ?::bigint AS owner_id, ?::text::jsonb AS seen, ?::text::jsonb AS milestones),
    advances AS (
      UPDATE api_credentials c SET advance_dismissed_days = (${advanceWindow})
      FROM notice n
      WHERE c.user_id = n.owner_id::text AND c.revoked_at IS NULL AND c.acknowledged_at IS NULL
        AND (${advanceWindow}) = (n.milestones ->> c.id::text)::int
        AND c.advance_dismissed_days IS DISTINCT FROM (${advanceWindow})
      RETURNING c.id
    ), dismissed AS (
      UPDATE api_credentials c SET expiry_dismissed_at = now()
      FROM notice n
      WHERE c.user_id = n.owner_id::text AND revoked_at IS NULL AND expires_at <= now()
        AND expiry_dismissed_at IS NULL AND jsonb_exists(n.seen, c.id::text)
        AND extract(epoch FROM expiry_failed_at)::text IS NOT DISTINCT FROM (n.seen ->> c.id::text)
      RETURNING c.id
    )
    INSERT INTO token_reminder_state (user_id, dismissed_at)
    SELECT owner_id, now() FROM notice
    WHERE EXISTS (SELECT 1 FROM dismissed) OR EXISTS (SELECT 1 FROM advances)
    ON CONFLICT (user_id) DO UPDATE SET dismissed_at = excluded.dismissed_at
  `).bind(String(c.get("user").id), JSON.stringify(seen), JSON.stringify(milestones)).run()
  return c.json({ ok: true })
})

// Read the entire banner in one snapshot. A token must never appear on both
// sides of its deadline, even if it expires while the response is loading.
credentials.get("/next-expiry", authMiddleware, async c => {
  const { results } = await c.env.AQUILLA_PG.prepare(`
    WITH visible AS (
      SELECT c.id, c.token_prefix AS prefix, c.oauth_resource IS NOT NULL AS oauth,
             c.expires_at, c.expires_at <= now() AS expired, c.expiry_failed_at,
             (${advanceWindow}) AS days
        FROM api_credentials c LEFT JOIN token_reminder_state s ON s.user_id::text = c.user_id
       WHERE c.user_id = ? AND c.revoked_at IS NULL
         AND (s.dismissed_at AT TIME ZONE 'UTC')::date IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date
         AND (
           (c.expires_at <= now() AND c.expiry_dismissed_at IS NULL)
           OR (c.acknowledged_at IS NULL AND (${advanceWindow}) IS NOT NULL
             AND c.advance_dismissed_days IS DISTINCT FROM (${advanceWindow}))
         )
    )
    SELECT id, prefix, oauth, expires_at, expired, days,
           ceil(extract(epoch FROM expires_at - now()) * 1000)::float8 AS remaining_ms,
           extract(epoch FROM expiry_failed_at)::text AS failure_version
      FROM visible
     ORDER BY expiry_failed_at DESC NULLS LAST, CASE WHEN expired THEN expires_at END DESC, expires_at, id
  `).bind(String(c.get("user").id)).all<{
    id: string; prefix: string; oauth: boolean; expires_at: string; expired: boolean
    remaining_ms: number; failure_version: string | null; days: 1 | 7 | null
  }>()
  // Keep the daily limit owner-wide. Only the milestones represented by this
  // snapshot can stay dismissed beyond today, even if a stale tab submits it.
  const [next, ...others] = results.filter(row => !row.expired)
  const expired = results.filter(row => row.expired).map(({ id, prefix, oauth, failure_version }) => ({
    id, prefix, oauth, retried: failure_version !== null,
    ...(failure_version !== null ? { failureVersion: failure_version } : {}),
  }))
  c.header("Cache-Control", "private, no-store")
  return c.json({
    ...(expired.length ? { expired } : {}),
    next: next ? {
      id: next.id, days: next.days, remainingMs: next.remaining_ms, expiresAt: next.expires_at, prefix: next.prefix, oauth: next.oauth,
      ...(others.length ? { count: others.length + 1, others: others.map(({ id, days }) => ({ id, days })) } : {}),
    } : null,
  })
})

credentials.get("/", authMiddleware, async (c) => {
  const user = c.get("user")
  const result = await c.env.AQUILLA_PG.prepare(
    `SELECT id, name, mode, access, org_id, org_ids, project_id, token_prefix,
            created_at, expires_at, last_used_at, revoked_at, pii, can_create_projects, oauth_resource,
            acknowledged_at
       FROM api_credentials
      WHERE user_id = ?
      ORDER BY created_at DESC`,
  )
    .bind(String(user.id))
    .all<CredentialRow>()

  c.header("Cache-Control", "private, no-store")
  return c.json({ serverTime: Date.now(), credentials: (result.results ?? []).map(toDto) })
})

credentials.delete("/:id", authMiddleware, async (c) => {
  const user = c.get("user")
  const id = c.req.param("id")

  const row = await c.env.AQUILLA_PG.prepare(
    "SELECT user_id FROM api_credentials WHERE id = ?",
  )
    .bind(id)
    .first<{ user_id: string }>()

  // [Pen test] Auth & session mgmt (2026-08-24): a caller who doesn't own this
  // credential gets the same 404 whether the id exists or not, rather than a
  // distinguishing 403 — collapsing an existence oracle on an otherwise-opaque
  // resource id. Only the real owner (or a platform admin) sees past this.
  if (!row || (row.user_id !== String(user.id) && !(await isPlatformAdmin(c)))) {
    return c.json({ error: "not_found", message: "Credential not found." }, 404)
  }

  // Idempotent: COALESCE keeps the original revoked_at on a repeat revoke.
  await c.env.AQUILLA_PG.prepare(
    "UPDATE api_credentials SET revoked_at = COALESCE(revoked_at, now()) WHERE id = ?",
  )
    .bind(id)
    .run()

  return c.json({ ok: true })
})

export default credentials
