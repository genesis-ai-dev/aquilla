// Frontier-style JWT signing + user lookup. Same wire format as the legacy
// frontier-server (HS256, claim `sub` = username, configurable expiry) so
// tokens minted here verify against the old server and vice versa.
//
// Ported from frontier-server/cloudflare/src/auth/jwt.ts, narrowed to AQUILLA_PG
// and the strict UserRow shape (no `any`).

import { sign, verify } from "hono/jwt"
import { JwtTokenExpired } from "hono/utils/jwt/types"
import type { Env, AuthUser, JWTPayload, UserRow } from "../types"

/**
 * AQU-994: a user lookup that FAILED (DB unreachable, query error) is not the
 * same as a user that doesn't exist. Swallowing the error into `null` made
 * authMiddleware answer 401 "User not found" during Postgres/Hyperdrive blips,
 * which the SPA treated as a dead credential and force-logged users out
 * mid-editing. Callers catch this to answer 503 (retryable) instead.
 */
export class UserLookupError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause })
    this.name = "UserLookupError"
  }
}

/**
 * Outcome of {@link JWTService.verifyTokenDetailed}. AQU-995: callers need to
 * tell a lapsed token apart from a malformed/forged one. Both are 401s, but
 * only one of them is a normal, expected event in a long-lived session — and
 * conflating them is what made the identity logs unreadable (thousands of
 * `Invalid or expired token` 401s a day, almost all of them routine expiry).
 */
export type TokenVerification =
  | { ok: true; payload: JWTPayload }
  | { ok: false; reason: "expired" | "invalid" }

/**
 * True when hono/jwt rejected the token specifically because `exp` has passed.
 * `instanceof` is the primary check; the `name` comparison covers the case
 * where the throwing hono copy isn't the one we imported (each worker package
 * installs its own — see the per-package lockfiles).
 */
function isExpiredTokenError(error: unknown): boolean {
  if (error instanceof JwtTokenExpired) return true
  return error instanceof Error && error.name === "JwtTokenExpired"
}

/**
 * AQU-995: a token becomes refreshable once it is past the half-way point of
 * its own lifetime. Expressed as a fraction of `exp - iat` rather than a fixed
 * number of days so it tracks ACCESS_TOKEN_EXPIRE_MINUTES automatically, and
 * so a client that polls more often than the half-life simply gets its own
 * token back instead of minting a new one on every call.
 *
 * A non-positive lifetime can only come from a hand-crafted token, which
 * cannot outlive `exp` anyway — treat it as refreshable rather than special.
 */
export function isPastHalfLife(
  payload: Pick<JWTPayload, "iat" | "exp">,
  nowSeconds: number,
): boolean {
  const lifetime = payload.exp - payload.iat
  if (!Number.isFinite(lifetime) || lifetime <= 0) return true
  return nowSeconds - payload.iat >= lifetime / 2
}

export class SessionInvalidatedError extends Error {}

export class JWTService {
  private env: Env

  constructor(env: Env) {
    this.env = env
  }

  async createAccessToken(
    username: string,
    sessionStartedAt?: number,
    expectedUserId?: number,
    expectedSessionVersion?: number,
  ): Promise<string> {
    const { token } = await this.createAccessTokenWithPayload(
      username,
      sessionStartedAt,
      undefined,
      expectedUserId,
      expectedSessionVersion,
    )
    return token
  }

  /**
   * Mint a token and hand back its claims too, so a caller that needs to tell
   * the client when the new credential lapses doesn't have to re-verify the
   * token it just signed (or duplicate the lifetime arithmetic).
   *
   * `sessionStartedAt` is the original login time, carried forward by the
   * sliding refresh in POST /auth/refresh (AQU-995). Omit it on a real login.
   */
  async createAccessTokenWithPayload(
    username: string,
    sessionStartedAt?: number,
    sessionId?: string,
    expectedUserId?: number,
    expectedSessionVersion?: number,
  ): Promise<{ token: string; payload: JWTPayload }> {
    if (!this.env.SECRET_KEY) {
      throw new Error("SECRET_KEY is not configured for JWT signing")
    }
    if (!this.env.ALGORITHM) {
      throw new Error("ALGORITHM is not configured for JWT signing")
    }
    // Keep sub compatible with existing clients, but never let a username
    // lookup during refresh or login transfer proof to a replacement account.
    const user = await this.getUserByUsername(username)
    if (!user || (expectedUserId !== undefined && user.id !== expectedUserId)) {
      throw new Error("Account identity changed; log in again")
    }
    if (expectedSessionVersion !== undefined && (user.session_version ?? 0) !== expectedSessionVersion) {
      throw new SessionInvalidatedError("Session invalidated; log in again")
    }
    const now = Math.floor(Date.now() / 1000)
    const expiresIn =
      parseInt(this.env.ACCESS_TOKEN_EXPIRE_MINUTES || "43200", 10) * 60

    const payload: JWTPayload = {
      sub: user.username,
      uid: String(user.id),
      sv: user.session_version ?? 0,
      iat: now,
      exp: now + expiresIn,
      // [Pen test] Auth & session mgmt (2026-08-03): unique id so a logged-out
      // token can be denylisted individually — see utils/token-revocation.ts.
      jti: crypto.randomUUID(),
      // AQU-995: when the *session* began, as distinct from when this token was
      // minted. A refreshed token gets a fresh iat/exp, so without this claim
      // the chain forgets the original login and "how old is this session"
      // stops being answerable after the first refresh.
      sst: sessionStartedAt ?? now,
      // [Pen test] Auth & session mgmt (2026-10-19): session family id,
      // carried across refreshes. Refresh deliberately leaves the previous
      // token valid, so revoking only the presented `jti` at logout left every
      // earlier token in the chain (and the ability to /auth/refresh from it)
      // alive for up to 30/90 days. See utils/token-revocation.ts.
      sid: sessionId ?? crypto.randomUUID(),
    }

    // hono/jwt's `sign` typing rejects arbitrary strings for `alg`, but we
    // validated the value above; cast narrowly to its allowed union.
    const token = await sign(
      payload,
      this.env.SECRET_KEY,
      this.env.ALGORITHM as "HS256",
    )
    return { token, payload }
  }

  async verifyToken(token: string): Promise<JWTPayload | null> {
    const result = await this.verifyTokenDetailed(token)
    return result.ok ? result.payload : null
  }

  /**
   * Same verification as {@link verifyToken}, but says *why* it failed.
   * Routine expiry is deliberately not logged: in a 30-day-token deployment it
   * is the single most common rejection and drowns out the malformed-token
   * cases that actually warrant a look (AQU-995).
   */
  async verifyTokenDetailed(token: string): Promise<TokenVerification> {
    if (!this.env.SECRET_KEY || !this.env.ALGORITHM) {
      return { ok: false, reason: "invalid" }
    }
    try {
      const payload = await verify(
        token,
        this.env.SECRET_KEY,
        this.env.ALGORITHM as "HS256",
      )
      return { ok: true, payload: payload as unknown as JWTPayload }
    } catch (error) {
      if (isExpiredTokenError(error)) return { ok: false, reason: "expired" }
      console.error("JWT verification failed:", error)
      return { ok: false, reason: "invalid" }
    }
  }

  /** Ownership proof only, never authentication. The caller must already be
   * authenticated as `user`. Expired credentials can identify local work but
   * cannot grant a session, permissions or access to any other account. */
  async ownsHistoricalToken(token: string, user: AuthUser): Promise<boolean> {
    if (!this.env.SECRET_KEY || !this.env.ALGORITHM) return false
    try {
      const payload = await verify(token, this.env.SECRET_KEY, { alg: this.env.ALGORITHM as "HS256", exp: false })
      if (typeof payload.sub !== "string" || payload.sub.toLowerCase() !== user.username.toLowerCase() ||
          typeof payload.exp !== "number" || typeof payload.iat !== "number") return false
      if (payload.uid !== undefined) return payload.uid === String(user.id)
      const started = typeof payload.sst === "number" ? payload.sst : payload.iat
      const created = Math.floor(new Date(user.created_at).getTime()/1000)
      return Number.isFinite(created) && Number.isFinite(started) && started > created && payload.iat > created
    } catch { return false }
  }

  /**
   * Lenient parser for the Authorization header. Accepts the canonical
   * `Bearer <jwt>`, a bare JWT, and a few non-standard schemes seen in the
   * wild (e.g. `token <jwt>`). Kept permissive to match the legacy
   * frontier-server's behaviour exactly.
   */
  extractTokenFromHeader(authHeader: string | null): string | null {
    if (!authHeader) return null
    const trimmed = authHeader.trim()
    const parts = trimmed.split(/\s+/)
    if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
      return parts[1]
    }
    if (parts.length === 1 && parts[0].split(".").length === 3) {
      return parts[0]
    }
    for (const segment of parts) {
      if (segment.split(".").length === 3) return segment
    }
    return null
  }

  /**
   * Returns null ONLY when no row matches. A query failure throws
   * UserLookupError (AQU-994) — it must never read as "user doesn't exist".
   */
  async getUserByUsername(username: string): Promise<AuthUser | null> {
    try {
      const result = await this.env.AQUILLA_PG.prepare(
        "SELECT * FROM users WHERE LOWER(username) = LOWER(?)",
      )
        .bind(username)
        .first<UserRow>()
      if (!result) return null
      return rowToUser(result)
    } catch (error) {
      console.error("Error fetching user by username:", error)
      throw new UserLookupError("user lookup by username failed", error)
    }
  }

  /** Same contract as getUserByUsername: null = no row, throw = lookup failed. */
  async getUserByEmail(email: string): Promise<AuthUser | null> {
    try {
      const result = await this.env.AQUILLA_PG.prepare(
        "SELECT * FROM users WHERE LOWER(email) = LOWER(?)",
      )
        .bind(email)
        .first<UserRow>()
      if (!result) return null
      return rowToUser(result)
    } catch (error) {
      console.error("Error fetching user by email:", error)
      throw new UserLookupError("user lookup by email failed", error)
    }
  }
}

export function rowToUser(row: UserRow): AuthUser {
  let prefs: Record<string, unknown> = {}
  if (row.preferences) {
    try {
      const parsed = JSON.parse(row.preferences) as unknown
      if (parsed && typeof parsed === "object") {
        prefs = parsed as Record<string, unknown>
      }
    } catch {
      // Bad JSON in legacy rows -> empty prefs; don't fail the login.
      prefs = {}
    }
  }
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    display_name: row.display_name ?? null,
    password_hash: row.password_hash,
    preferences: prefs,
    created_at: row.created_at,
    updated_at: row.updated_at,
    password_changed_at: row.password_changed_at ?? null,
    session_version: row.session_version ?? 0,
  }
}
