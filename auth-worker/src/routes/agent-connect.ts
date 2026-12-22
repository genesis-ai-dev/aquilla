// AQU-1205: browser consent for generic agents (RFC 8628). No token ever
// enters the consent browser. Single-statement redemption prevents replay.
import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { credentialMutation } from "../lib/account-mutation"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { ROLE, type AuthUser } from "../types"
import { resolveProjectRole } from "../services/project-permissions"
import { getEffectiveOrgRole } from "../services/org-permissions"
import { orgLevelWithoutUnelevatedAdmin, roleWithoutUnelevatedAdmin } from "../services/elevation-gate"
import { mintApiToken, sha256Hex } from "../../../db/shared/api-credentials"
import { countRecentEvents, recordAuthEvent, ipIdentifier, userIdentifier } from "../utils/rate-limit"

const routes = new Hono<AuthHonoEnv>()
const CLIENT_ID = "aquilla-agent"
const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code"
/** How long a request waits for the human, and how long an approved grant waits
 * for the agent. A day, matching ask-mode changesets: the human is often away
 * when the agent asks. */
const REQUEST_TTL_SECONDS = 24 * 60 * 60
const codeSchema = z.string().regex(/^[A-Z2-9]{4}-?[A-Z2-9]{4}$/)
const startSchema = z.object({
  client_id: z.literal(CLIENT_ID),
  agent_name: z.string().trim().min(1).max(100),
  scope: z.enum(["ask", "act"]).default("ask"),
  project_id: z.string().min(1).max(200).optional(),
})
interface Grant {
  device_hash: string
  client_id: string
  agent_name: string
  mode: "ask" | "act"
  requested_project_id: string | null
  project_id: string | null
  org_id: string | null
  user_id: string | null
  status: string
  expires_at: string
  last_poll_at: string | null
  poll_interval: number
}
const normalizeCode = (code: string) => code.replace(/-/g, "")
/** The approver's live authority over the single scope a grant carries.
 * `null` means "no authority" — an unscoped agent credential is not a thing
 * the device flow can mint (see /decision: exactly one scope is required).
 * Shared with the MCP OAuth grant (mcp-oauth.ts), which has the same rule. */
export async function scopeLevel(
  env: AuthHonoEnv["Bindings"], user: AuthUser,
  projectId: string | null | undefined, orgId: string | null | undefined,
): Promise<number | null> {
  if (projectId) return (await resolveProjectRole(env, user, projectId))?.level ?? null
  if (!orgId) return null
  const numericOrgId = Number(orgId)
  return Number.isInteger(numericOrgId) ? await getEffectiveOrgRole(env, numericOrgId, user) : null
}
/** The approver's authority at consent time, with un-elevated platform-admin
 * power removed (OPS-44, same rule as credential minting). The resulting
 * credential never expires, so an admin approving on bare admin authority would
 * hold a permanent cross-tenant credential that no later elevation check can
 * reach. Genuine members are unaffected: for them both answers are identical. */
async function approverScopeLevel(
  c: Context<AuthHonoEnv>, user: AuthUser,
  projectId: string | null | undefined, orgId: string | null | undefined,
): Promise<number | null> {
  if (projectId) {
    const resolved = await resolveProjectRole(c.env, user, projectId)
    if (!resolved) return null
    return (await roleWithoutUnelevatedAdmin(c, user, projectId, resolved))?.level ?? null
  }
  if (!orgId) return null
  const numericOrgId = Number(orgId)
  if (!Number.isInteger(numericOrgId)) return null
  return orgLevelWithoutUnelevatedAdmin(c, numericOrgId, user, await getEffectiveOrgRole(c.env, numericOrgId, user))
}
async function body(req: Request): Promise<unknown> {
  if (req.headers.get("content-type")?.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(await req.text()))
  }
  return req.json().catch(() => null)
}
routes.use("*", bodyLimit({ maxSize: 4096 }))
routes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store")
  c.header("Pragma", "no-cache")
  await next()
})
routes.get("/", (c) => c.json({
  client_id: CLIENT_ID,
  device_authorization_endpoint: "device_authorization",
  token_endpoint: "token",
  grant_types_supported: [GRANT_TYPE],
  scopes_supported: ["ask", "act"],
  instructions: "Send a descriptive User-Agent header on every request; some HTTP libraries' default user agents are blocked. POST client_id, agent_name, optional project_id and scope (default ask) as JSON or form data to device_authorization. Keep device_code private. Show verification_uri_complete and user_code to the human. They must confirm the code and approve in their browser; never approve for them. Poll token with client_id, grant_type and device_code at interval seconds. On slow_down add 5 seconds. Stop on access_denied or expired_token. If your polling stops early (for example a tool timeout), keep device_code and wait: after approving, the human pastes you a message saying so, and one token request then returns the credential right away. Store access_token in your credential store, never chat or logs. It does not expire; it works until the human revokes it in Aquilla. Register it once as a persistent remote MCP server in your own client config (Bearer header, owner-only file) so every future session can use it, or use it as a Bearer token with the Agent API.",
}))
routes.post("/device_authorization", async (c) => {
  const parsed = startSchema.safeParse(await body(c.req.raw))
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400)
  const ident = ipIdentifier(c.req.header("CF-Connecting-IP") ?? "local")
  if (await countRecentEvents(c.env.AQUILLA_PG, "agent_authorize", ident, { onlyFailures: false }) >= 20) {
    return c.json({ error: "slow_down" }, 429)
  }
  await recordAuthEvent(c.env.AQUILLA_PG, "agent_authorize", ident, true)
  const { token: deviceCode } = await mintApiToken()
  // 40 bits, uniform alphabet, no ambiguous 0/1/I/O; expires in a day + throttled.
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const rawCode = Array.from(bytes, (v) => alphabet[v % alphabet.length]).join("")
  const userCode = `${rawCode.slice(0, 4)}-${rawCode.slice(4)}`
  const input = parsed.data
  await c.env.AQUILLA_PG.prepare(
    `INSERT INTO agent_authorizations
      (device_hash, user_code_hash, client_id, agent_name, mode,
       requested_project_id, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, now() + interval '${REQUEST_TTL_SECONDS} seconds')`,
  ).bind(await sha256Hex(deviceCode), await sha256Hex(rawCode), CLIENT_ID,
    input.agent_name, input.scope, input.project_id ?? null).run()
  // Bounded retention, indexed expiry. No plaintext code or token persists.
  // The grant has committed. A later request can retry housekeeping.
  try {
    await c.env.AQUILLA_PG.prepare(
      "DELETE FROM agent_authorizations WHERE expires_at < now() - interval '1 day'",
    ).run()
  } catch {
    console.warn("[agent-connect] expired grant cleanup failed")
  }
  const verificationUri = `${(c.env.BASE_URL ?? "https://aquilla.app").replace(/\/$/, "")}/connect-agent`
  return c.json({ device_code: deviceCode, user_code: userCode,
    verification_uri: verificationUri,
    verification_uri_complete: `${verificationUri}#user_code=${userCode}`,
    expires_in: REQUEST_TTL_SECONDS, interval: 5 })
})

// POST keeps the user code out of request URLs / access logs.
routes.post("/request", authMiddleware, async (c) => {
  const parsed = z.object({ user_code: codeSchema }).safeParse(await body(c.req.raw))
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400)
  const ident = userIdentifier(c.get("user").id)
  if (await countRecentEvents(c.env.AQUILLA_PG, "agent_code", ident, { onlyFailures: false }) >= 30) {
    return c.json({ error: "slow_down" }, 429)
  }
  await recordAuthEvent(c.env.AQUILLA_PG, "agent_code", ident, true)
  const row = await c.env.AQUILLA_PG.prepare(
    `SELECT agent_name, mode, requested_project_id, expires_at
     FROM agent_authorizations WHERE user_code_hash = ?
       AND status = 'pending' AND expires_at > now()`,
  ).bind(await sha256Hex(normalizeCode(parsed.data.user_code))).first<Grant>()
  if (!row) return c.json({ error: "expired_token" }, 400)
  return c.json({ serverTime: Date.now(), agentName: row.agent_name, mode: row.mode,
    requestedProjectId: row.requested_project_id, expiresAt: row.expires_at })
})

routes.post("/decision", authMiddleware, async (c) => {
  const parsed = z.object({ user_code: codeSchema, approve: z.boolean(),
    project_id: z.string().min(1).max(200).optional(),
    org_id: z.string().min(1).max(200).optional(),
    // The human is the authority on autonomy: the agent's requested scope is a
    // default, not a ceiling. Omitted means "as requested".
    mode: z.enum(["ask", "act"]).optional(),
    code_confirmed: z.literal(true).optional(),
  }).safeParse(await body(c.req.raw))
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400)
  const input = parsed.data
  const ident = userIdentifier(c.get("user").id)
  if (await countRecentEvents(c.env.AQUILLA_PG, "agent_decision", ident, { onlyFailures: false }) >= 20) {
    return c.json({ error: "slow_down" }, 429)
  }
  await recordAuthEvent(c.env.AQUILLA_PG, "agent_decision", ident, true)
  const hash = await sha256Hex(normalizeCode(input.user_code))
  const grant = await c.env.AQUILLA_PG.prepare(
    `SELECT * FROM agent_authorizations WHERE user_code_hash = ?
     AND status = 'pending' AND expires_at > now()`,
  ).bind(hash).first<Grant>()
  if (!grant) return c.json({ error: "expired_token" }, 400)
  // The granted mode may differ from the requested one; every floor below and
  // the mint in /token are checked against what was actually granted.
  const mode = input.approve ? (input.mode ?? grant.mode) : grant.mode
  if (input.approve) {
    // Exactly one scope, and the code must have been compared by a human.
    if (!input.code_confirmed) return c.json({ error: "invalid_request" }, 400)
    if (Boolean(input.project_id) === Boolean(input.org_id)) {
      return c.json({ error: "invalid_request" }, 400)
    }
    // A requested project stays pinned: approve that project or deny. Widening
    // it to the whole org would hand the agent more than the human reviewed.
    if (grant.requested_project_id && grant.requested_project_id !== input.project_id) {
      return c.json({ error: "scope_denied" }, 403)
    }
    const floor = mode === "act" ? ROLE.MAINTAINER : ROLE.CONTRIBUTOR
    const level = await approverScopeLevel(c, c.get("user"), input.project_id, input.org_id)
    if (level == null || level < floor) return c.json({ error: "scope_denied" }, 403)
  }
  // Approval restarts the 24-hour window so an agent whose polling gave up
  // can still redeem once the human pastes it the "approved" message.
  const changed = await credentialMutation(c.env.AQUILLA_PG, c.get("user"), tx => tx.prepare(
    `UPDATE agent_authorizations SET status = ?, user_id = ?, project_id = ?, org_id = ?, mode = ?,
       expires_at = GREATEST(expires_at, now() + interval '${REQUEST_TTL_SECONDS} seconds')
     WHERE user_code_hash = ? AND status = 'pending' AND expires_at > statement_timestamp()
     RETURNING status`,
  ).bind(input.approve ? "approved" : "denied", String(c.get("user").id),
    input.approve ? (input.project_id ?? null) : null,
    input.approve ? (input.org_id ?? null) : null, mode, hash).first())
  if (!changed) return c.json({ error: "expired_token" }, 400)
  return c.json({ status: input.approve ? "approved" : "denied" })
})

// Approved but not collected: no credential exists yet, so the API tokens page
// lists these separately. The id is the device code's hash. It cannot redeem
// the grant, because /token hashes whatever it is sent.
routes.get("/grants", authMiddleware, async (c) => {
  const rows = await c.env.AQUILLA_PG.prepare(
    `SELECT device_hash, agent_name, mode, org_id, project_id, expires_at
     FROM agent_authorizations
     WHERE user_id = ? AND status = 'approved' AND expires_at > now()
     ORDER BY created_at DESC`,
  ).bind(String(c.get("user").id)).all<Grant>()
  c.header("Cache-Control", "private, no-store")
  return c.json({ serverTime: Date.now(), grants: (rows.results ?? []).map((row) => ({
    id: row.device_hash, agentName: row.agent_name, mode: row.mode,
    orgId: row.org_id, projectId: row.project_id, expiresAt: row.expires_at })) })
})

// One conditional UPDATE, so a revoke and a redemption cannot both win. 404
// when the agent collected first: the caller must then revoke the credential.
routes.delete("/grants/:id", authMiddleware, async (c) => {
  const revoked = await c.env.AQUILLA_PG.prepare(
    `UPDATE agent_authorizations SET status = 'denied'
     WHERE device_hash = ? AND user_id = ? AND status = 'approved' AND expires_at > now()
     RETURNING status`,
  ).bind(c.req.param("id"), String(c.get("user").id)).first()
  if (!revoked) return c.json({ error: "not_found" }, 404)
  return c.json({ ok: true })
})

routes.post("/token", async (c) => {
  const parsed = z.object({ client_id: z.literal(CLIENT_ID),
    grant_type: z.literal(GRANT_TYPE), device_code: z.string().min(40).max(100),
  }).safeParse(await body(c.req.raw))
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400)
  const hash = await sha256Hex(parsed.data.device_code)
  const grant = await c.env.AQUILLA_PG.prepare(
    "SELECT * FROM agent_authorizations WHERE device_hash = ? AND client_id = ?",
  ).bind(hash, CLIENT_ID).first<Grant>()
  if (!grant || grant.status === "consumed" || new Date(grant.expires_at).getTime() <= Date.now()) {
    return c.json({ error: "expired_token" }, 400)
  }
  if (grant.status === "denied") return c.json({ error: "access_denied" }, 400)
  // Pacing applies only while pending. An approved grant redeems on the next
  // request: gating it let an over-eager agent ratchet its interval past the
  // grant's lifetime and never collect a credential it had been given. The
  // device code is a 256-bit secret, so pacing was never a brute-force guard;
  // single use is enforced by the consume-and-mint statement below.
  if (grant.status === "pending") {
    // Atomic poll claim: concurrent requests cannot both pass the interval gate.
    // One second of slack absorbs network jitter on an agent polling on time.
    const poll = await c.env.AQUILLA_PG.prepare(
      `UPDATE agent_authorizations SET last_poll_at = now()
       WHERE device_hash = ? AND (last_poll_at IS NULL OR
         last_poll_at <= now() - (poll_interval - 1) * interval '1 second')
       RETURNING device_hash`,
    ).bind(hash).first()
    if (!poll) {
      await c.env.AQUILLA_PG.prepare(
        "UPDATE agent_authorizations SET poll_interval = LEAST(poll_interval + 5, 60) WHERE device_hash = ?",
      ).bind(hash).run()
      return c.json({ error: "slow_down" }, 400)
    }
    return c.json({ error: "authorization_pending" }, 400)
  }
  const user = await c.env.AQUILLA_PG.prepare("SELECT * FROM users WHERE id::text = ?")
    .bind(grant.user_id).first<AuthUser>()
  // Re-check at mint time, not just at approval: the approver's role may have
  // been lowered in between.
  if (!user) return c.json({ error: "access_denied" }, 400)
  const level = await scopeLevel(c.env, user, grant.project_id, grant.org_id)
  if (level == null || level < (grant.mode === "act" ? ROLE.MAINTAINER : ROLE.CONTRIBUTOR)) {
    return c.json({ error: "access_denied" }, 400)
  }
  const minted = await mintApiToken()
  const id = crypto.randomUUID()
  // Consume and mint in ONE Postgres statement. Failure rolls back both.
  // No expires_at: the credential lasts until revoked on the API tokens page
  // (which shows last_used_at), so an agent's MCP setup never silently breaks.
  const credential = await credentialMutation(c.env.AQUILLA_PG, user, tx => tx.prepare(
    `WITH claimed AS (
       UPDATE agent_authorizations SET status = 'consumed'
       WHERE device_hash = ? AND status = 'approved' AND expires_at > statement_timestamp()
       RETURNING user_id, agent_name, mode, org_id, project_id
     ) INSERT INTO api_credentials
       (id, user_id, name, token_prefix, token_hash, mode, org_id, project_id, expires_at)
       SELECT ?, user_id, agent_name, ?, ?, mode, org_id, project_id, NULL
       FROM claimed RETURNING id`,
  ).bind(hash, id, minted.tokenPrefix, minted.tokenHash).first())
  if (!credential) return c.json({ error: "expired_token" }, 400)
  return c.json({ access_token: minted.token, token_type: "Bearer",
    scope: grant.mode, project_id: grant.project_id,
    org_id: grant.org_id, credential_id: id })
})
export default routes
