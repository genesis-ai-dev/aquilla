// OAuth 2.1 authorization-code + PKCE for MCP hosts (ChatGPT plugin, Claude,
// Codex). The sync-worker MCP server answers a token-less request with a 401
// naming its RFC 9728 metadata, which names this worker as the authorization
// server. Flow:
//
//   1. GET  /.well-known/oauth-authorization-server[/identity]  RFC 8414 metadata
//   2. GET  /oauth/authorize?…        → 302 to the SPA consent page (same query)
//   3. POST /api/v2/mcp-oauth/request  (session) validate client + show consent
//   4. POST /api/v2/mcp-oauth/decision (session) issue a code, return redirect
//   5. POST /oauth/token               code + PKCE verifier → aqk_ credential
//
// The access token is an ordinary API credential (same table, same revoke
// button, with a saved organization allowlist and live-role checks on every call).
// New tokens last 90 days. Hosts reconnect through consent after expiry.
// Existing credentials keep their original expiry, including null.
//
// AQU-2504 adds one opt-in beside the org picker: a platform admin with an
// active step-up elevation may approve SUPPORT ACCESS instead of choosing orgs.
// That credential carries no org allowlist at all and is minted with a
// time-boxed `support_access_until`; while that window is open the connector can
// list, read AND WRITE in any org and project (sync-worker external/orgs-list.ts,
// projects-list.ts, read-auth.ts, support-access.ts), every cross-tenant access
// writes an `admin_audit_log` row, and every support write is attributed to the
// admin in the event's provenance. Everyday connector consent is untouched.
//
// Clients register by URL (Client ID Metadata Documents, see
// lib/mcp-oauth/client-metadata.ts); there is no dynamic registration
// endpoint. Those clients are public. The one exception is Zapier, a
// pre-registered confidential client (lib/mcp-oauth/static-clients.ts): it
// authenticates with a secret, its token is bound to the external REST API
// instead of MCP, and its consent page offers ask/act and read/write.
// PKCE S256 is mandatory for every client.

import { Hono, type Context, type MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { credentialMutation } from "../lib/account-mutation"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { hasActiveElevation } from "../middleware/platform-admin"
import { ROLE, type AuthUser } from "../types"
import {
  isPlatformAdminUser,
  mintApiToken,
  REST_OAUTH_RESOURCE_SUFFIX,
  sha256Hex,
} from "../../../db/shared/api-credentials"
import { countRecentEvents, recordAuthEvent, userIdentifier } from "../utils/rate-limit"
import { scopeLevel } from "./agent-connect"
import { pinnedClientFetcher, resolveClient, type Fetcher, type ResolvedClient } from "../lib/mcp-oauth/client-metadata"
import { secretMatches, staticClientFor } from "../lib/mcp-oauth/static-clients"

type Bindings = AuthHonoEnv["Bindings"]
type Mode = "ask" | "act"
type Access = "read" | "write"

const MCP_RESOURCE_SUFFIX = "/api/v1/external/mcp"
const ACCESS_TOKEN_SECONDS = 90 * 24 * 60 * 60
const CODE_TTL = "5 minutes"
const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/

/** This worker's public base — the `issuer`. Must equal the sync-worker's
 *  AUTH_WORKER_URL (what its protected-resource metadata advertises). */
export function issuerFor(env: Pick<Bindings, "MCP_OAUTH_ISSUER">, requestUrl: string): string {
  return (env.MCP_OAUTH_ISSUER ?? new URL(requestUrl).origin).replace(/\/+$/, "")
}

export function authorizationServerMetadata(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: ["act"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: "https://github.com/genesis-ai-dev/aquilla/blob/dev/docs/CHATGPT-PLUGIN.md",
  }
}

const authorizeSchema = z.object({
  response_type: z.string().max(50),
  client_id: z.string().min(1).max(2000),
  redirect_uri: z.string().min(1).max(2000),
  code_challenge: z.string().max(200).optional(),
  code_challenge_method: z.string().max(20).optional(),
  state: z.string().max(2000).optional(),
  scope: z.string().max(500).optional(),
  resource: z.string().max(2000).optional(),
})
type AuthorizeParams = z.infer<typeof authorizeSchema>

/** The existing MCP endpoint is the OAuth audience, not a permission grant. */
export function oauthResourceFor(env: Pick<Bindings, "SYNC_WORKER_URL">, issuer: string): string {
  const base = env.SYNC_WORKER_URL ?? issuer.replace(/\/identity$/, "/sync")
  return `${base.replace(/\/+$/, "")}${MCP_RESOURCE_SUFFIX}`
}

/** The external REST API as the OAuth audience: pre-registered clients only. */
export function restResourceFor(env: Pick<Bindings, "SYNC_WORKER_URL">, issuer: string): string {
  return oauthResourceFor(env, issuer).slice(0, -MCP_RESOURCE_SUFFIX.length) + REST_OAUTH_RESOURCE_SUFFIX
}

export function isAcceptableResource(resource: string, issuer: string, expected?: string): boolean {
  return resource === (expected ?? oauthResourceFor({}, issuer))
}

/**
 * AQU-2504: how long a connector support-access window stays open, in hours.
 * The same `ELEVATION_SESSION_HOURS` the admin console's step-up uses (6 by
 * default, routes/admin.ts), because this grant IS that step-up carried onto a
 * connector token: an operator who has to re-enter an emailed code every six
 * hours on the web should not get an indefinite one through MCP. Renewing it
 * means running connector consent again, elevated.
 */
export function supportAccessHours(env: Pick<Bindings, "ELEVATION_SESSION_HOURS">): number {
  const hours = Number(env.ELEVATION_SESSION_HOURS ?? 6)
  return Number.isFinite(hours) && hours > 0 ? hours : 6
}

/**
 * AQU-2504: may this user approve connector support access right now?
 *
 * Both halves of the web console's own gate, in the same order: identity (a
 * live `platform_admins` row — the TABLE, matching what sync-worker re-checks
 * on every call, not the `ADMIN_EMAILS` bootstrap) and then an active step-up
 * elevation on this very session (`hasActiveElevation`, which is bound to the
 * credential that redeemed the emailed code, per OPS-35). A non-admin, or an
 * admin who has not stepped up, simply never sees the option and is refused if
 * they post it anyway.
 */
export async function maySupportAccess(c: Context<AuthHonoEnv>): Promise<boolean> {
  const user = c.get("user")
  if (!user) return false
  if (!(await isPlatformAdminUser(c.env.AQUILLA_PG, String(user.id)))) return false
  return hasActiveElevation(c)
}

/** Eligible organizations, without platform-admin elevation or lazy creation. */
async function eligibleOrganizations(env: Bindings, userId: string) {
  const result = await env.AQUILLA_PG.prepare(`
    SELECT o.id::text AS id, o.name FROM organizations o
    WHERE o.owner_user_id::text = ? OR EXISTS (
      SELECT 1 FROM org_members om WHERE om.org_id = o.id
        AND om.user_id::text = ? AND om.role_level >= ${ROLE.MAINTAINER}
    ) ORDER BY LOWER(COALESCE(o.name, '')), o.id
  `).bind(userId, userId).all<{ id: string; name: string | null }>()
  return result.results
}

export function buildRedirect(redirectUri: string, params: Record<string, string | undefined>): string {
  const url = new URL(redirectUri)
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value)
  return url.toString()
}

type Validated =
  /** Client or redirect URI is untrusted: show the error, never redirect. */
  | { kind: "fatal"; error: string; error_description: string }
  /** Trusted redirect, bad request: send the error back to the client. */
  | { kind: "redirect_error"; error: string; error_description: string; redirect: string }
  | { kind: "ok"; client: ResolvedClient; params: AuthorizeParams; resource: string | null
      /** Pre-registered client: REST audience, human-chosen mode and access. */
      preRegistered: boolean }

type ClientEnv = Pick<Bindings, "WRANGLER_LOCAL" | "MCP_OAUTH_PINNED_CLIENTS" | "SYNC_WORKER_URL"
  | "ZAPIER_CLIENT_ID" | "ZAPIER_CLIENT_SECRET" | "ZAPIER_REDIRECT_URI">

function clientFetcher(env: Pick<Bindings, "WRANGLER_LOCAL" | "MCP_OAUTH_PINNED_CLIENTS">): Fetcher {
  return env.WRANGLER_LOCAL === "1" && env.MCP_OAUTH_PINNED_CLIENTS
    ? pinnedClientFetcher(env.MCP_OAUTH_PINNED_CLIENTS)
    : fetch
}

/** Native public clients choose a fresh loopback port per authorization.
 * Only the port can vary; the code later binds to the full requested URI. */
export function matchesRegisteredRedirect(requested: string, registered: string): boolean {
  if (requested === registered) return true
  try {
    const actual = new URL(requested)
    const allowed = new URL(registered)
    const loopback = (url: URL) => url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
      !url.username && !url.password && !url.hash
    if (!loopback(actual) || !loopback(allowed)) return false
    actual.port = ""
    allowed.port = ""
    return actual.href === allowed.href
  } catch {
    return false
  }
}

async function validateAuthorize(params: AuthorizeParams, issuer: string, env: ClientEnv): Promise<Validated> {
  const preRegistered = staticClientFor(env, params.client_id)
  const resource = preRegistered ? restResourceFor(env, issuer) : oauthResourceFor(env, issuer)
  const resolved = preRegistered
    ? { ok: true as const, client: preRegistered }
    : await resolveClient(params.client_id, clientFetcher(env))
  if (!resolved.ok) return { kind: "fatal", error: resolved.error, error_description: resolved.description }
  if (!resolved.client.redirectUris.some(uri => preRegistered
    ? params.redirect_uri === uri
    : matchesRegisteredRedirect(params.redirect_uri, uri))) {
    return { kind: "fatal", error: "invalid_request", error_description: "redirect_uri is not registered for this client" }
  }
  const back = (error: string, error_description: string): Validated => ({
    kind: "redirect_error", error, error_description,
    redirect: buildRedirect(params.redirect_uri, { error, error_description, state: params.state, iss: issuer }),
  })
  if (params.response_type !== "code") return back("unsupported_response_type", "only response_type=code is supported")
  if (params.code_challenge_method !== "S256" || !params.code_challenge || !PKCE_CHALLENGE.test(params.code_challenge)) {
    return back("invalid_request", "PKCE with code_challenge_method=S256 is required")
  }
  if (params.resource !== undefined && !isAcceptableResource(params.resource, issuer, resource)) {
    return back("invalid_target", preRegistered
      ? "resource is not the Aquilla external API"
      : "resource is not an Aquilla MCP endpoint")
  }
  const client: ResolvedClient = {
    clientId: resolved.client.clientId, clientName: resolved.client.clientName,
    host: resolved.client.host, redirectUris: resolved.client.redirectUris,
  }
  return { kind: "ok", client, params, resource: params.resource ?? resource, preRegistered: preRegistered !== null }
}

async function readBody(req: Request): Promise<unknown> {
  if (req.headers.get("content-type")?.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(await req.text()))
  }
  return req.json().catch(() => null)
}

function base64url(bytes: Uint8Array): string {
  let bin = ""
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

async function pkceS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  return base64url(new Uint8Array(digest))
}

const noStore: MiddlewareHandler<AuthHonoEnv> = async (c, next) => {
  c.header("Cache-Control", "no-store")
  c.header("Pragma", "no-cache")
  await next()
}

// ── Public surface: metadata, authorize redirect, token ────────────────────
export const mcpOAuthPublicRoutes = new Hono<AuthHonoEnv>()

// RFC 8414 puts a path issuer's metadata at /.well-known/oauth-authorization-server/<path>
// (reached through the zone route); clients that append to the issuer instead
// reach /identity/.well-known/oauth-authorization-server, which the prefix
// strip turns into the bare form.
mcpOAuthPublicRoutes.get("/.well-known/oauth-authorization-server", (c) =>
  c.json(authorizationServerMetadata(issuerFor(c.env, c.req.url)), 200, { "Cache-Control": "public, max-age=300" }))
mcpOAuthPublicRoutes.get("/.well-known/oauth-authorization-server/*", (c) => {
  const issuer = issuerFor(c.env, c.req.url)
  const suffix = c.req.path.slice("/.well-known/oauth-authorization-server".length)
  if (suffix !== new URL(issuer).pathname) return c.json({ error: "not_found" }, 404)
  return c.json(authorizationServerMetadata(issuer), 200, { "Cache-Control": "public, max-age=300" })
})

// OpenAI's plugin portal proves we own the MCP host by fetching this path and
// expecting its one-time token as the whole plain-text body. The token comes
// from the portal at submission time, so it is a secret, not code; unset → 404.
mcpOAuthPublicRoutes.get("/.well-known/openai-apps-challenge", (c) => {
  const token = c.env.OPENAI_APPS_CHALLENGE?.trim()
  if (!token) return c.text("not found", 404)
  return c.text(token, 200, { "Cache-Control": "no-store" })
})

// The consent UI lives in the SPA (sign-in, organization selection). Pass the request
// through untouched; the SPA posts it back to /api/v2/mcp-oauth/* for
// validation, so nothing here trusts the client yet.
mcpOAuthPublicRoutes.get("/oauth/authorize", (c) => {
  const base = c.env.BASE_URL?.replace(/\/+$/, "")
  if (!base) return c.json({ error: "server_error", error_description: "BASE_URL not configured" }, 500)
  return c.redirect(`${base}/oauth/consent${new URL(c.req.url).search}`, 302)
})

const tokenSchema = z.object({
  grant_type: z.string().max(100),
  code: z.string().min(20).max(200),
  redirect_uri: z.string().min(1).max(2000),
  client_id: z.string().min(1).max(2000),
  code_verifier: z.string().regex(/^[A-Za-z0-9\-._~]{43,128}$/),
  resource: z.string().max(2000).optional(),
  client_secret: z.string().max(500).optional(),
})

/** RFC 6749 §2.3.1: client_secret_basic is form-urlencoded id:secret. */
function basicClientSecret(header: string | null | undefined, clientId: string): string | undefined {
  if (!header?.startsWith("Basic ")) return undefined
  let decoded: string
  try { decoded = atob(header.slice(6).trim()) } catch { return undefined }
  const sep = decoded.indexOf(":")
  if (sep < 0) return undefined
  const decode = (v: string) => { try { return decodeURIComponent(v.replace(/\+/g, " ")) } catch { return null } }
  const id = decode(decoded.slice(0, sep))
  const secret = decode(decoded.slice(sep + 1))
  return id === clientId && secret !== null ? secret : undefined
}

interface CodeRow {
  client_id: string
  redirect_uri: string
  code_challenge: string
  resource: string | null
  user_id: string
  mode: Mode
  access: Access
  project_id: string | null
  org_id: string | null
  org_ids: string[] | null
  support_access: boolean | null
  status: "issued" | "consumed"
  credential_id: string | null
  expired: boolean
}

mcpOAuthPublicRoutes.post("/oauth/token", bodyLimit({ maxSize: 8192 }), noStore, async (c) => {
  const raw = await readBody(c.req.raw)
  const grantType = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>).grant_type : undefined
  if (grantType !== undefined && grantType !== "authorization_code") {
    return c.json({ error: "unsupported_grant_type" }, 400)
  }
  const parsed = tokenSchema.safeParse(raw)
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400)
  const input = parsed.data
  const issuer = issuerFor(c.env, c.req.url)
  const codeHash = await sha256Hex(input.code)
  const db = c.env.AQUILLA_PG
  const row = await db.prepare(
    `SELECT client_id, redirect_uri, code_challenge, resource, user_id, mode, access, project_id, org_id,
            status, credential_id, org_ids, support_access, expires_at <= now() AS expired
     FROM mcp_oauth_codes WHERE code_hash = ?`,
  ).bind(codeHash).first<CodeRow>()
  const invalidGrant = () => c.json({ error: "invalid_grant" }, 400)
  if (!row) return invalidGrant()
  if (row.status === "consumed") {
    // A second redemption means the code leaked. Revoke what the first one
    // minted rather than guess which party is legitimate (OAuth 2.1 §4.1.3).
    if (row.credential_id) {
      await db.prepare("UPDATE api_credentials SET revoked_at = now() WHERE id = ? AND revoked_at IS NULL")
        .bind(row.credential_id).run()
    }
    return invalidGrant()
  }
  if (row.expired) return invalidGrant()
  if (row.client_id !== input.client_id || row.redirect_uri !== input.redirect_uri) return invalidGrant()
  // A REST-audience code only ever goes to a pre-registered client, which must
  // prove its secret. The code stays unconsumed on failure (no replay revoke).
  const preRegistered = staticClientFor(c.env, row.client_id)
  if (preRegistered || row.resource?.endsWith(REST_OAUTH_RESOURCE_SUFFIX)) {
    const secret = input.client_secret ?? basicClientSecret(c.req.header("Authorization"), input.client_id)
    if (!preRegistered || secret === undefined || !(await secretMatches(secret, preRegistered.secret))) {
      return c.json({ error: "invalid_client" }, 401)
    }
  }
  if ((await pkceS256(input.code_verifier)) !== row.code_challenge) return invalidGrant()
  if (input.resource !== undefined) {
    const matches = input.resource === (row.resource ?? oauthResourceFor(c.env, issuer))
    if (!matches) return c.json({ error: "invalid_target" }, 400)
  }
  // Live role at mint time, not just at consent: it may have been lowered.
  const user = await db.prepare("SELECT * FROM users WHERE id::text = ?").bind(row.user_id).first<AuthUser>()
  if (!user) return invalidGrant()
  const supportAccess = row.support_access === true
  if (supportAccess) {
    // AQU-2504: live platform-admin re-check at mint time, the same way the
    // org allowlist is re-checked below — consent may have happened minutes
    // ago, and the allowlist row may be gone. Elevation is NOT re-checked here:
    // /oauth/token is a back-channel call from the MCP host carrying a code, not
    // a session, so there is nothing to ask. Elevation gated the CONSENT, and
    // `support_access_until` is what bounds the grant from here on.
    if (!(await isPlatformAdminUser(c.env.AQUILLA_PG, row.user_id))) return invalidGrant()
  } else if (row.org_ids !== null) {
    const eligible = new Set((await eligibleOrganizations(c.env, row.user_id)).map((org) => org.id))
    if (!row.org_ids.length || row.org_ids.some((id) => !eligible.has(id))) return invalidGrant()
  } else {
    // Codes issued before 0119 keep their original scope until they expire.
    const level = await scopeLevel(c.env, user, row.project_id, row.org_id)
    if (level == null || level < (row.mode === "act" ? ROLE.MAINTAINER : ROLE.CONTRIBUTOR)) return invalidGrant()
  }

  const minted = await mintApiToken()
  const credentialId = crypto.randomUUID()
  // Consume and mint in ONE statement: a concurrent redemption finds the code
  // already consumed and mints nothing.
  // AQU-2504: a support-access token is minted with its window already ticking,
  // from the database's clock rather than the Worker's.
  //
  // It carries the code's own `access` — WRITES INCLUDED. The read-only slice
  // forced 'read' here; Ryder's 2026-11-09 decision made writes a requirement,
  // so the ceiling is gone and the cross-tenant write path is gated instead by
  // the three live conditions (grant, open window, `platform_admins` row,
  // re-checked on every call in validateApiCredential), audited fail-closed
  // before the write token is minted, and attributed to the admin in the
  // event's provenance. See sync-worker/src/external/support-access.ts and
  // docs/decisions/0009-connector-support-access.md.
  const credential = await credentialMutation(db, user, tx => tx.prepare(
    `WITH claimed AS (
       UPDATE mcp_oauth_codes SET status = 'consumed', credential_id = ?
       WHERE code_hash = ? AND status = 'issued' AND expires_at > statement_timestamp()
       RETURNING user_id, client_name, mode, access, org_id, project_id, org_ids, resource, support_access
     ) INSERT INTO api_credentials
       (id, user_id, name, token_prefix, token_hash, mode, access, org_id, project_id, expires_at, org_ids,
        oauth_resource, support_access, support_access_until)
       SELECT ?, user_id, client_name, ?, ?, mode, access,
              org_id, project_id, now() + (? || ' seconds')::interval, org_ids, COALESCE(resource, ?), support_access,
              CASE WHEN support_access THEN now() + (? || ' hours')::interval ELSE NULL END
       FROM claimed RETURNING id`,
  ).bind(credentialId, codeHash, credentialId, minted.tokenPrefix, minted.tokenHash,
    String(ACCESS_TOKEN_SECONDS), oauthResourceFor(c.env, issuer), String(supportAccessHours(c.env))).first())
  if (!credential) return invalidGrant()
  return c.json({ access_token: minted.token, token_type: "Bearer", expires_in: ACCESS_TOKEN_SECONDS, scope: row.mode })
})

// ── Session surface for the SPA consent page ───────────────────────────────
export const mcpOAuthConsentRoutes = new Hono<AuthHonoEnv>()
mcpOAuthConsentRoutes.use("*", bodyLimit({ maxSize: 8192 }))
mcpOAuthConsentRoutes.use("*", noStore)
mcpOAuthConsentRoutes.use("*", authMiddleware)

/** Validate an authorization request and describe it for the consent page.
 *  Fetches the client's metadata document, so it is session-gated and
 *  throttled per user. */
mcpOAuthConsentRoutes.post("/request", async (c) => {
  const parsed = authorizeSchema.safeParse(await readBody(c.req.raw))
  if (!parsed.success) return c.json({ error: "invalid_request", error_description: "malformed authorization request" }, 400)
  const ident = userIdentifier(c.get("user").id)
  if (await countRecentEvents(c.env.AQUILLA_PG, "mcp_oauth_request", ident, { onlyFailures: false }) >= 30) {
    return c.json({ error: "slow_down" }, 429)
  }
  await recordAuthEvent(c.env.AQUILLA_PG, "mcp_oauth_request", ident, true)
  const issuer = issuerFor(c.env, c.req.url)
  const v = await validateAuthorize(parsed.data, issuer, c.env)
  if (v.kind === "fatal") return c.json({ error: v.error, error_description: v.error_description }, 400)
  if (v.kind === "redirect_error") {
    return c.json({ error: v.error, error_description: v.error_description, redirect: v.redirect }, 400)
  }
  return c.json({
    clientName: v.client.clientName,
    clientHost: v.client.host,
    redirectHost: new URL(v.params.redirect_uri).host,
    mode: v.preRegistered ? "ask" : "act",
    /** The page shows ask/act and read/write choices only for these. */
    scopeChoices: v.preRegistered,
    organizations: await eligibleOrganizations(c.env, String(c.get("user").id)),
    /** AQU-2504: offer the support-access option only to a platform admin who
     *  has already stepped up. Everyone else never learns the option exists. */
    supportAccessAvailable: await maySupportAccess(c),
  })
})

const decisionSchema = authorizeSchema.extend({
  approve: z.boolean(),
  org_ids: z.array(z.string().regex(/^[1-9][0-9]*$/)).min(1).max(1000).optional(),
  mode: z.enum(["ask", "act"]).optional(),
  access: z.enum(["read", "write"]).optional(),
  /** AQU-2504: platform-admin support access instead of an org selection. */
  support_access: z.boolean().optional(),
})

/** Approve or deny. Returns the URL the browser must navigate to; the code is
 *  in it, so the SPA never stores it. */
mcpOAuthConsentRoutes.post("/decision", async (c) => {
  const parsed = decisionSchema.safeParse(await readBody(c.req.raw))
  if (!parsed.success) return c.json({ error: "invalid_request", error_description: "malformed decision" }, 400)
  const input = parsed.data
  const user = c.get("user")
  const ident = userIdentifier(user.id)
  if (await countRecentEvents(c.env.AQUILLA_PG, "mcp_oauth_decision", ident, { onlyFailures: false }) >= 20) {
    return c.json({ error: "slow_down" }, 429)
  }
  await recordAuthEvent(c.env.AQUILLA_PG, "mcp_oauth_decision", ident, true)
  const issuer = issuerFor(c.env, c.req.url)
  // Re-validate from scratch: the browser is not trusted to carry a verdict.
  const v = await validateAuthorize(input, issuer, c.env)
  if (v.kind === "fatal") return c.json({ error: v.error, error_description: v.error_description }, 400)
  if (v.kind === "redirect_error") {
    return c.json({ error: v.error, error_description: v.error_description, redirect: v.redirect }, 400)
  }
  if (!input.approve) {
    return c.json({ redirect: buildRedirect(input.redirect_uri, { error: "access_denied", state: input.state, iss: issuer }) })
  }
  // MCP hosts always get act + read-write (any mode/access sent is ignored);
  // only a pre-registered client's consent page offers the choices.
  const mode: Mode = v.preRegistered ? input.mode ?? "ask" : "act"
  const access: Access = v.preRegistered ? input.access ?? "write" : "write"
  // AQU-2504: support access REPLACES the org picker rather than extending it —
  // the grant is "every org", so selecting some would be a narrower, confusing
  // second answer. Re-checked here from scratch (admin row + active elevation);
  // the browser saying `supportAccessAvailable` was true is not evidence.
  const supportAccess = input.support_access === true
  if (supportAccess && !(await maySupportAccess(c))) {
    return c.json(
      { error: "scope_denied", error_description: "support access requires a platform admin with an active elevation" },
      403,
    )
  }
  const orgIds = supportAccess ? [] : [...new Set(input.org_ids ?? [])]
  if (!supportAccess && !orgIds.length) {
    return c.json({ error: "invalid_request", error_description: "choose at least one organization" }, 400)
  }
  if (!supportAccess) {
    const eligible = new Set((await eligibleOrganizations(c.env, String(user.id))).map((org) => org.id))
    if (orgIds.some((id) => !eligible.has(id))) return c.json({ error: "scope_denied" }, 403)
  }
  const code = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const codeHash = await sha256Hex(code)
  const issued = await credentialMutation(c.env.AQUILLA_PG, user, tx => tx.prepare(
    `INSERT INTO mcp_oauth_codes
       (code_hash, client_id, client_name, redirect_uri, code_challenge, resource,
        user_id, mode, access, org_ids, support_access, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?, now() + interval '${CODE_TTL}')`,
  ).bind(codeHash, v.client.clientId, v.client.clientName, input.redirect_uri,
    input.code_challenge ?? "", v.resource, String(user.id), mode,
    // AQU-2504 (writes): support access no longer forces 'read'. Writes are
    // required — support often needs to change things — and a support engineer
    // connecting an MCP host gets the same read-write access any host gets.
    // The cross-tenant reach is bounded by the support window and the live
    // `platform_admins` row, not by a read-only ceiling.
    access,
    supportAccess ? null : JSON.stringify(orgIds), supportAccess).run())
  if (!issued) return c.json({ error: "invalid_token" }, 401)
  // Bounded retention; codes are useless minutes after issue.
  // The grant has committed. A later request can retry housekeeping.
  try {
    await c.env.AQUILLA_PG.prepare("DELETE FROM mcp_oauth_codes WHERE expires_at < now() - interval '1 day'").run()
  } catch {
    console.warn("[mcp-oauth] expired grant cleanup failed")
  }
  return c.json({ redirect: buildRedirect(input.redirect_uri, { code, state: input.state, iss: issuer }) })
})
