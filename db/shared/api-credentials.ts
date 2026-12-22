// Shared external-API credential (PAT) minting + validation for the Agent API
// (AQU-533 §2 "Trust model"). Lives in db/shared/ so both auth-worker (mint,
// list, revoke) and any future command-layer worker (validate on every call)
// speak the same token format and hashing.
//
// Token format:  "aqk_" + base64url(>=32 random bytes)
//   - `aqk_` is a fixed, greppable tag so a leaked token is recognizable.
//   - Only the SHA-256 hex hash is stored; the plaintext is returned once.
//   - `token_prefix` = first 12 chars of the full token (incl. the tag) — a
//     display fragment, never enough to reconstruct the secret.
//
// Live role/membership is re-resolved on every call by the route/command layer
// (see db/shared/project-roles.ts). This module validates token lifetime and
// revocation, and intersects OAuth organization grants with current membership.

import type { AquillaDb } from "../shim/postgres"
import { bumpRateLimit, ipRateLimitIdentifier, peekRateLimit } from "./rate-limit"

/** Fixed tag prefixing every Aquilla API token. */
export const API_TOKEN_TAG = "aqk_"

/**
 * [Pen test] Auth & session mgmt (2026-09-07): every external route
 * (sync-worker /api/v1/external/*) hashes + looks up whatever Bearer value
 * it's handed, valid or not, on every call — an unauthenticated caller
 * flooding any of those routes with garbage tokens costs a DB round-trip
 * each time, with no limiter in front of it (the existing external rate
 * limits in db/shared/rate-limit.ts are keyed by credentialId, which only
 * exists once a token has already validated). Brute-forcing the 256-bit
 * token itself is infeasible regardless of any throttle here; this exists
 * to bound DB load from repeated invalid attempts, the same "throttle it
 * anyway" reasoning already applied to the reset-token and access-link-PIN
 * flows despite their tokens being equally unguessable. Failures only, per
 * source IP, 15-minute window — a caller presenting the same valid token
 * over and over is never counted or throttled.
 */
const INVALID_CREDENTIAL_RATE_LIMIT_KIND = "external_credential_invalid"
const MAX_INVALID_ATTEMPTS_PER_IP = 30

/** Number of chars of the full token kept for display (incl. the tag). */
export const TOKEN_PREFIX_LEN = 12

/** Random secret bytes (before the tag/base64url encoding). */
const TOKEN_RANDOM_BYTES = 32

/**
 * AQU-1242: the credential's ACCESS ceiling — may this token change anything?
 *
 * Orthogonal to `mode`, which is the autonomy dial for writes that are already
 * permitted ('ask' parks them at the approval page, 'act' applies them). A
 * read-only token is refused at every write surface regardless of mode.
 */
export type ApiCredentialAccess = "read" | "write"

/** The resolved credential context handed to the command/permission layer. */
export interface ApiCredentialContext {
  credentialId: string
  /** OAuth resource ceiling; absent for existing device/PAT credentials. */
  oauthResource?: string
  userId: string
  username: string
  mode: "ask" | "act"
  /**
   * AQU-1242: 'read' refuses every write surface; 'write' is the original
   * all-or-nothing grant. REQUIRED rather than optional on purpose — the
   * permissive value is the back-compatible one, so an optional field would let
   * a new principal fail OPEN by simply forgetting it. Every construction site
   * (including session-routes' browser principal) must say which it is.
   */
  access: ApiCredentialAccess
  orgId: string | null
  /** OAuth organization allowlist, intersected with live membership. */
  orgIds?: string[]
  projectId: string | null
  /**
   * AQU-2504: is connector SUPPORT ACCESS live on this call — the platform
   * admin's time-boxed, read-only reach into orgs and projects they are not a
   * member of?
   *
   * OPTIONAL, and absent means NO, for the same reason `pii` is: the safe value
   * has to be the one you get by forgetting the field. True requires all three
   * of the credential's `support_access` grant, an unexpired
   * `support_access_until`, and a live `platform_admins` row for `userId` — so
   * the window lapsing, or the operator leaving the allowlist, silently returns
   * the credential to ordinary member scope rather than failing loudly.
   *
   * It widens READS only (orgs-list.ts, projects-list.ts,
   * sync-worker/src/external/read-auth.ts). A support credential is minted
   * `access: 'read'`, so every write surface refuses it exactly as it refuses
   * any read-only token — there is no cross-tenant write path to audit.
   */
  supportAccess?: boolean
  /**
   * AQU-1180: may this credential see real human identities in agent-facing
   * responses? OPTIONAL, and absent means NO — the safe default has to be the
   * one you get by forgetting the field, not the one you get by remembering
   * it. Only an OWNER of the credential's scope can mint a token with it on
   * (auth-worker/src/routes/credentials.ts); a project's `agentAuthorship:
   * none` setting overrides it back off (external/pii.ts).
   */
  pii?: boolean
  /**
   * Opt-IN autonomous project creation (migration 0230): may this org-scoped
   * `act` write credential commit `CreateProject` inside `orgId` without
   * per-project human approval? OPTIONAL, and absent means NO — safe default.
   * Only an org OWNER may mint a token with it on.
   */
  canCreateProjects?: boolean
}

/** Product of minting a token: the plaintext (shown once) + what to persist. */
export interface MintedApiToken {
  /** Plaintext token — returned to the caller exactly once, never stored. */
  token: string
  /** SHA-256 hex hash of `token` — the stored secret. */
  tokenHash: string
  /** First 12 chars of `token` — stored for display. */
  tokenPrefix: string
}

/** base64url (no padding) of a byte array. */
function base64url(bytes: Uint8Array): string {
  let bin = ""
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** SHA-256 hex of a UTF-8 string, via Web Crypto (Workers + vitest). */
export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input)
  const digest = await crypto.subtle.digest("SHA-256", data)
  const bytes = new Uint8Array(digest)
  let hex = ""
  for (const b of bytes) hex += b.toString(16).padStart(2, "0")
  return hex
}

/**
 * Mint a fresh API token. Returns the plaintext (to hand to the caller once)
 * plus the hash and display prefix to persist. Does NOT touch the database —
 * the route owns the INSERT so it can attach scope/mode/expiry.
 */
export async function mintApiToken(): Promise<MintedApiToken> {
  const random = new Uint8Array(TOKEN_RANDOM_BYTES)
  crypto.getRandomValues(random)
  const token = API_TOKEN_TAG + base64url(random)
  const tokenHash = await sha256Hex(token)
  return { token, tokenHash, tokenPrefix: token.slice(0, TOKEN_PREFIX_LEN) }
}

/**
 * Live-authority floor for re-filtering an OAuth credential's organization
 * allowlist (AQU-1529) on every call: org MAINTAINER, or the org's owner.
 *
 * [Pen test] Auth & session mgmt (2026-10-05, OPS-43). This must equal the
 * floor in `eligibleOrganizations()` (auth-worker/src/routes/mcp-oauth.ts),
 * which gates both the consent screen and the mint-time re-check. It was
 * VIEWER (100) here, so of the three places the grant floor is applied, the
 * only one that runs AFTER the token exists was the one a demotion could not
 * narrow — and that is the one the module header advertises as the live-role
 * check. The practical blast radius was bounded by the per-project live-role
 * gate every external route runs (`scopeCredentialToProject`,
 * `mintInternalSyncToken`), which is why this is drift rather than a breach:
 * the allowlist had stopped meaning "orgs this user may still delegate".
 *
 * Mirrors ROLE.MAINTAINER (auth-worker/src/types.ts); redeclared here because
 * db/shared must not import from a worker package.
 * `auth-worker/src/__tests__/mcp-oauth.test.ts` pins the two together.
 */
export const OAUTH_ORG_ALLOWLIST_FLOOR = 600

/**
 * AQU-2504: is this user on the platform-admin allowlist *right now*, by a row
 * in `platform_admins` matched to their account email?
 *
 * The `platform_admins` TABLE only — deliberately not the `ADMIN_EMAILS`
 * bootstrap that `auth-worker/src/middleware/platform-admin.ts` also honours.
 * That var exists so a local dev, e2e run or self-hoster can have an admin
 * before any row exists (AQU-1239); hanging a cross-tenant read grant off an
 * environment variable is a different proposition, and db/shared is handed no
 * env on this path anyway. A deployment that wants connector support access
 * writes the row, which is what docs/DEPLOYMENT-ENVIRONMENTS.md already tells
 * operators to do.
 *
 * Its own try/catch, rather than a subquery inside the credential SELECT: a
 * missing or unreadable `platform_admins` (migration not yet applied) must cost
 * one credential its support access, not break authentication for every token
 * the Agent API is handed. Fails CLOSED, like every other read of this table.
 *
 * Only reached for a credential that already carries the grant and an open
 * window, so an ordinary credential pays nothing for it.
 */
export async function isPlatformAdminUser(db: AquillaDb, userId: string): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        `SELECT 1 AS ok FROM platform_admins pa
           JOIN users u ON lower(u.email) = lower(pa.email)
          WHERE u.id::text = ?`,
      )
      .bind(String(userId))
      .first<{ ok: number }>()
    return row != null
  } catch (err) {
    console.error("[api-credentials] platform_admins lookup failed; failing closed:", err)
    return false
  }
}

interface CredentialRow {
  id: string
  oauth_resource: string | null
  user_id: string
  mode: "ask" | "act"
  access: string | null
  org_id: string | null
  org_ids: string[] | null
  project_id: string | null
  expires_at: string | null
  revoked_at: string | null
  last_used_at: string | null
  username: string
  pii: boolean | null
  can_create_projects: boolean | null
  support_access: boolean | null
  /** True when `support_access_until` is still in the future (computed in SQL
   *  so the window is judged by the database's clock, not the Worker's). */
  support_window_open: boolean | null
}

/** Shared by token validation and the upload-ticket re-check below. */
const CREDENTIAL_SELECT = `SELECT ac.id AS id, ac.user_id AS user_id, ac.mode AS mode,
              ac.access AS access, ac.oauth_resource AS oauth_resource,
              ac.org_id AS org_id, ac.project_id AS project_id,
              ac.expires_at AS expires_at, ac.revoked_at AS revoked_at,
              ac.last_used_at AS last_used_at, u.username AS username,
              ac.pii AS pii, ac.can_create_projects AS can_create_projects,
              ac.support_access AS support_access,
              (ac.support_access_until IS NOT NULL
                 AND ac.support_access_until > now()) AS support_window_open,
              CASE WHEN ac.org_ids IS NULL THEN NULL ELSE COALESCE((
                SELECT jsonb_agg(o.id::text ORDER BY o.id)
                FROM organizations o
                WHERE jsonb_exists(ac.org_ids, o.id::text) AND (
                  o.owner_user_id::text = ac.user_id OR EXISTS (
                    SELECT 1 FROM org_members om
                    WHERE om.org_id = o.id AND om.user_id::text = ac.user_id
                      AND om.role_level >= ${OAUTH_ORG_ALLOWLIST_FLOOR}
                  )
                )
              ), '[]'::jsonb) END AS org_ids
         FROM api_credentials ac
         JOIN users u ON u.id::text = ac.user_id`

/**
 * Validate an inbound API token. Returns the credential context, or null when
 * the token is malformed, unknown, revoked, or expired.
 *
 * Side effect: bumps `last_used_at`, throttled to once per 5 minutes so a busy
 * agent doesn't write on every request. The bump is a single conditional
 * UPDATE (no read-modify-write); a failed bump never fails validation.
 */
export async function validateApiCredential(
  db: AquillaDb,
  token: string,
  /** Caller's source IP (e.g. the `CF-Connecting-IP` header), for the
   *  invalid-attempt throttle above. Omit to skip throttling (e.g. tests). */
  ipIdentifier?: string | null,
  expectedResource?: string,
): Promise<ApiCredentialContext | null> {
  if (!token || !token.startsWith(API_TOKEN_TAG)) return null

  const throttleKey = ipIdentifier ? ipRateLimitIdentifier(ipIdentifier) : null
  if (throttleKey) {
    // AQU-1843: peek + bump rather than the shared enforceRateLimit, because
    // this counter is FAILURES ONLY — a caller presenting the same valid token
    // all day must never be counted, let alone throttled. The peek is now a
    // primary-key lookup on rate_limit_counters instead of a COUNT(*) over an
    // event log, so the per-call cost on this hot path drops accordingly.
    //
    // Fail OPEN (a null peek means the lookup itself failed, and is not
    // treated as "over limit"): this throttle exists to bound DB load from
    // repeated invalid attempts, not to stand between an attacker and a
    // 256-bit token, so a limiter hiccup must not reject every valid
    // credential the Agent API is handed.
    const recentFailures = await peekRateLimit(db, INVALID_CREDENTIAL_RATE_LIMIT_KIND, throttleKey)
    if (recentFailures !== null && recentFailures >= MAX_INVALID_ATTEMPTS_PER_IP) return null
  }

  const fail = async (): Promise<null> => {
    if (throttleKey) await bumpRateLimit(db, INVALID_CREDENTIAL_RATE_LIMIT_KIND, throttleKey)
    return null
  }

  const tokenHash = await sha256Hex(token)
  const row = await db
    .prepare(
      `${CREDENTIAL_SELECT}
        WHERE ac.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<CredentialRow>()

  if (!row || row.revoked_at || !credentialAudienceMatches(row, expectedResource)) return fail()
  if (credentialExpired(row)) {
    // An actual presentation of the expired secret can reopen a dismissed
    // notice. A polling integration must not keep interrupting the owner.
    try {
      await db.prepare(`
        UPDATE api_credentials SET expiry_failed_at = now(), expiry_dismissed_at = NULL
        WHERE id = ? AND revoked_at IS NULL AND expires_at <= now()
          AND expiry_dismissed_at IS NOT NULL
          AND (expiry_failed_at IS NULL OR expiry_failed_at <= now() - interval '24 hours')
      `).bind(row.id).run()
    } catch {
      // A notification failure must never change the authentication result.
      console.warn("[api-credentials] Could not reopen expiry notice")
    }
    return fail()
  }

  // Throttled last-used bump: only when the row hasn't been touched in 5min.
  // Single set-based UPDATE — no read-modify-write. Fire-and-forget: a failed
  // bump is non-fatal to authentication.
  try {
    await db
      .prepare(
        `UPDATE api_credentials
            SET last_used_at = now()
          WHERE id = ?
            AND (last_used_at IS NULL
                 OR last_used_at < now() - interval '5 minutes')`,
      )
      .bind(row.id)
      .run()
  } catch (err) {
    console.warn("[validateApiCredential] last_used_at bump failed (non-fatal):", err)
  }

  return credentialContext(db, row)
}

/** Revoked, expired or wrong-audience rows never authenticate. */
function credentialRowUsable(row: CredentialRow, expectedResource: string | undefined): boolean {
  return !row.revoked_at && credentialAudienceMatches(row, expectedResource) && !credentialExpired(row)
}

function credentialAudienceMatches(row: CredentialRow, expectedResource: string | undefined): boolean {
  return row.oauth_resource == null || oauthResourceAccepted(row.oauth_resource, expectedResource)
}

function credentialExpired(row: CredentialRow): boolean {
  return row.expires_at != null && new Date(row.expires_at).getTime() <= Date.now()
}

async function credentialContext(db: AquillaDb, row: CredentialRow): Promise<ApiCredentialContext> {
  // AQU-2504: the grant and its window are necessary but not sufficient — the
  // owner must ALSO still be on the platform-admin allowlist, which is a
  // separate guarded read so a missing `platform_admins` table can never break
  // ordinary credential validation (see isPlatformAdminUser).
  const supportAccess =
    row.support_access === true &&
    row.support_window_open === true &&
    (await isPlatformAdminUser(db, row.user_id))

  return {
    credentialId: row.id,
    ...(row.oauth_resource != null ? { oauthResource: row.oauth_resource } : {}),
    userId: row.user_id,
    username: row.username,
    mode: row.mode,
    // AQU-1242: only an explicit 'read' narrows the token. Any other stored
    // value — including a NULL from a row written before 0113 landed — is the
    // original read-write grant, so existing tokens keep working unchanged.
    access: row.access === "read" ? "read" : "write",
    orgId: row.org_id,
    ...(row.org_ids !== null ? { orgIds: row.org_ids } : {}),
    projectId: row.project_id,
    // Only an explicit true opts in — a NULL (pre-0091 row) stays scrubbed.
    pii: row.pii === true,
    // Only an explicit true opts in — a NULL/false keeps CreateProject ask-mode.
    ...(row.can_create_projects === true ? { canCreateProjects: true } : {}),
    // Only an explicit true opts in, exactly like `pii` above.
    ...(supportAccess ? { supportAccess: true } : {}),
  }
}

/**
 * Re-check a credential that already authenticated, by its id, when the caller
 * no longer holds its token: a signed upload URL (sync-worker
 * external/upload-tickets.ts) is used after the MCP call that minted it ended.
 * Applies the same revoked / expired / audience checks as a token, so revoking
 * the credential also kills every upload URL it minted.
 */
export async function revalidateApiCredentialById(
  db: AquillaDb,
  credentialId: string,
  expectedResource: string | undefined,
): Promise<ApiCredentialContext | null> {
  const row = await db
    .prepare(`${CREDENTIAL_SELECT}
        WHERE ac.id::text = ?`)
    .bind(credentialId)
    .first<CredentialRow>()
  if (!row || !credentialRowUsable(row, expectedResource)) return null
  return credentialContext(db, row)
}

/** Both the legacy scope and an OAuth allowlist constrain access. */
export function credentialAllowsOrganization(
  cred: ApiCredentialContext,
  orgId: string | null,
): boolean {
  return (cred.orgId == null || cred.orgId === orgId)
    && (cred.orgIds === undefined || (orgId !== null && cred.orgIds.includes(orgId)))
}

/** Trusted in-process delegation after MCP authenticated the resource.
 * A network client cannot manufacture this JavaScript Request subtype.
 * Each delegated route still revalidates revocation and live permissions. */
export class McpDelegatedRequest extends Request {
  readonly oauthResource: string

  constructor(resource: string, input: RequestInfo | URL, init?: RequestInit) {
    super(input, init)
    this.oauthResource = resource
  }
}

/** OAuth audience for the external REST API (Zapier). MCP's audience is
 *  `${REST}/mcp`, so the two never match each other. */
export const REST_OAUTH_RESOURCE_SUFFIX = "/api/v1/external"

/** MCP passes its exact resource URL. REST passes none and accepts only a
 *  REST-audience token: the sync-worker cannot see its public mount prefix,
 *  and every row here was minted by this deployment, so the suffix is enough. */
function oauthResourceAccepted(resource: string, expected: string | undefined): boolean {
  return expected !== undefined ? resource === expected : resource.endsWith(REST_OAUTH_RESOURCE_SUFFIX)
}

/** External REST never accepts an OAuth credential for a different resource. */
export function validateApiCredentialRequest(db: AquillaDb, request: Request) {
  const header = request.headers.get("Authorization") ?? ""
  const token = header.startsWith("Bearer ") ? header.slice(7) : ""
  return validateApiCredential(
    db, token, request.headers.get("CF-Connecting-IP"),
    request instanceof McpDelegatedRequest ? request.oauthResource : undefined,
  )
}
