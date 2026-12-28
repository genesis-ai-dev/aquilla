import { classifyApiHost } from "@/lib/deployment-environment"
import { sessionClaims as jwtClaims } from "./session-claims"
import { passwordResetReturnTo } from "../../../shared/password-reset-return-to"
// Workspace auth module — wraps the aquilla-identity (/api/v2/auth/*).
//
// History: this file previously fetched /api/v1/auth/* against the legacy
// frontier-server (api.frontierrnd.com). Phase D cuts that dependency:
// aquilla-identity is now the canonical identity surface and serves /api/v2/*.
//
// `AUTH_BASE` is re-exported so callers that construct identity URLs directly
// (orgs.ts, members.ts, useUserSearch, frontier-health) work unchanged.
//
// `||` (not `??`) so empty-string env values fall back too — `vi.stubEnv`
// uses "" to simulate "unset" in tests, and accidental empty values in a
// prod .env should also use the default rather than break network calls.
export const AUTH_BASE =
  ((import.meta.env.VITE_AUTH_BASE as string | undefined)?.replace(/\/+$/, "")) ||
  "https://api.aquilla.app/identity";

/** @deprecated Use AUTH_BASE directly. Kept as an alias so existing callers
 *  (orgs.ts, members.ts, useUserSearch) compile without churn. */
export const FRONTIER_BASE = AUTH_BASE;

import type { FrontierSession } from "./types";
import {
  listStoredSessions,
  listSessionsNeedingEmail,
  patchSessionEmails,
  saveSession,
} from "./session-store";
// This module runs outside React (plain fetch-helper code, no hooks), so it
// uses the standalone `t()` — see AQU-820/AQU-832.
import { t } from "../i18n/standalone";
import { clearSessionExpired } from "@/lib/errors/session-expired-signal";
import { LocalizedError } from "@/lib/errors/localized-error";

export class FrontierAuthError extends LocalizedError {
  public status: number;
  constructor(message: string, status: number, options?: ErrorOptions) {
    super(message, options);
    this.status = status;
  }
}

interface LoginArgs { username: string; password: string; }
export interface LoginOptions {
  onMigrationRequired?: () => void;
}
interface RegisterArgs { username: string; email: string; password: string; }

interface AuthResponse {
  access_token: string;
  token_type: string;
}

function requestLogin(args: LoginArgs, continueMigration = false): Promise<Response> {
  return fetch(`${AUTH_BASE}/api/v2/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...args,
      migration_handshake: true,
      ...(continueMigration ? { continue_migration: true } : {}),
    }),
  });
}

/** The `code` field of an error body, or null. Reads a clone, so the caller
 *  can still read the body. */
async function readErrorCode(res: Response): Promise<string | null> {
  try {
    const body = (await res.clone().json()) as { code?: unknown };
    return typeof body.code === "string" ? body.code : null;
  } catch {
    return null;
  }
}

export async function login(
  args: LoginArgs,
  options: LoginOptions = {},
): Promise<FrontierSession> {
  let res = await requestLogin(args);
  if (res.status === 202) {
    const body = (await res.json()) as { status?: string };
    if (body.status !== "migration_required") {
      throw new FrontierAuthError(t("auth.login.failed"), 202);
    }
    options.onMigrationRequired?.();
    res = await requestLogin(args, true);
  }
  if (res.status === 401) {
    throw new FrontierAuthError(t("auth.login.invalidCredentials"), 401);
  }
  // AQU-2469: dev.aquilla.app admits only platform admins and its access list.
  if (res.status === 403 && (await readErrorCode(res)) === "dev_access_restricted") {
    throw new FrontierAuthError(t(classifyApiHost(AUTH_BASE) === "preview" ? "auth.login.previewAccessRestricted" : "auth.login.devAccessRestricted"), 403);
  }
  if (!res.ok) {
    // The status stays on the error object for diagnostics; it isn't in the
    // message, which is the string components render verbatim (AQU-820).
    throw new FrontierAuthError(t("auth.login.failed"), res.status);
  }
  const data = (await res.json()) as AuthResponse;
  return finalizeSession(args.username, data);
}

/**
 * [Pen test] Auth & session mgmt (2026-08-03): best-effort server-side
 * logout — denylists the current access token (POST /api/v2/auth/logout)
 * so a copy that leaked elsewhere (shared device, synced browser history)
 * stops authenticating immediately instead of surviving up to its full
 * 30-day expiry. Never throws: the local sign-out the user asked for
 * (clearSession) must proceed even if this network call fails.
 */
export async function logout(jwt: string): Promise<void> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve(); }, 5_000);
  });
  try {
    await Promise.race([deadline, fetch(`${AUTH_BASE}/api/v2/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}` },
      signal: controller.signal,
    })]);
  } catch {
    // Best-effort — offline or backend hiccup shouldn't block local logout.
  } finally {
    clearTimeout(timer);
  }
}

export async function register(args: RegisterArgs): Promise<FrontierSession> {
  const res = await fetch(`${AUTH_BASE}/api/v2/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    // The server's { detail, error } is English, so it stays on `cause` and
    // the status picks the sentence. (409, "already taken", is worded by the
    // sign-up form.)
    let detail: string | undefined;
    let code: string | undefined;
    try {
      const body = (await res.json()) as { detail?: string; error?: string; code?: string };
      detail = body.detail || body.error || undefined;
      code = body.code;
    } catch {
      // keep generic
    }
    const message = t(
      res.status === 429
        ? "error.network.tooManyRequests"
        : res.status === 403 && code === "dev_access_restricted"
          ? "auth.login.devAccessRestricted"
          : "auth.signup.failedGeneric",
    );
    throw new FrontierAuthError(message, res.status, { cause: detail });
  }
  const data = (await res.json()) as AuthResponse;
  return finalizeSession(args.username, data, args.email);
}

/**
 * Dev-only bypass: hits `/__dev__/login` on the local auth-worker, which
 * upserts a seed user/org/project and mints a JWT. Returns null if the
 * endpoint 404s (i.e. WRANGLER_LOCAL is not set — production), so callers
 * can fall back silently. NEVER call this from a prod build.
 */
export async function devLogin(username = "dev"): Promise<FrontierSession | null> {
  if (!import.meta.env.DEV) return null;
  let res: Response;
  try {
    res = await fetch(`${AUTH_BASE}/__dev__/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username }),
    });
  } catch {
    return null;
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new FrontierAuthError(`Dev login failed (${res.status})`, res.status);
  }
  const data = (await res.json()) as AuthResponse & { username: string };
  return finalizeSession(data.username, data);
}

/**
 * Marketing/demo auto-login. Unlike devLogin this is NOT gated on
 * import.meta.env.DEV — the curated demo is meant to run in production-like
 * builds (the recording harness uses `vite build`, and a public demo build is
 * production). The real gate is server-side: /__marketing__/login 404s unless
 * the auth-worker has it enabled (WRANGLER_LOCAL / demo mode), so a normal
 * prod build simply gets null here and the route shows "demo unavailable".
 */
export async function marketingLogin(): Promise<FrontierSession | null> {
  let res: Response;
  try {
    res = await fetch(`${AUTH_BASE}/__marketing__/login`, { method: "POST" });
  } catch {
    return null;
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new FrontierAuthError(`Marketing login failed (${res.status})`, res.status);
  }
  const data = (await res.json()) as AuthResponse & { username: string };
  return finalizeSession(data.username, data);
}

export interface AccessLinkResult {
  session: FrontierSession;
  /** The project the bound account should land in. */
  projectId: string;
}

/**
 * AQU-626: redeem a per-user deep link + PIN (fresh-browser / diode-zone flow).
 *
 * On success a session for the bound account is persisted (via finalizeSession,
 * like a normal login) and the target project id is returned so the caller can
 * land the fresh browser straight in the workspace, skipping onboarding.
 *
 * Any failure — unknown/expired/revoked/locked link, or a wrong PIN — surfaces
 * as one indistinguishable error. The link + PIN together ARE the credential,
 * so the client never reveals which half was wrong (mirrors the server, which
 * returns the same 401 for every failure path).
 */
export async function redeemAccessLink(token: string, pin: string): Promise<AccessLinkResult> {
  let res: Response;
  try {
    res = await fetch(`${AUTH_BASE}/api/v2/access-links/${encodeURIComponent(token)}/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });
  } catch {
    // Reuses auth.join.networkError (same "couldn't reach the server" copy
    // already used by the invite-accept flow) rather than a new key with
    // identical English — see no-duplicates.test.ts.
    throw new FrontierAuthError(t("auth.join.networkError"), 0);
  }
  if (!res.ok) {
    // AQU-820: never read the response body here. The whole point of this
    // flow (see file-level doc comment) is that every failure — unknown/
    // expired/revoked link, or a wrong PIN — is indistinguishable, so a
    // client guessing PINs against a valid link learns nothing from the
    // response. Reading body.error and showing it verbatim used to both leak
    // raw, unlocalized server English AND risk breaking that no-oracle
    // guarantee the moment the server ever varied its wording per failure.
    throw new FrontierAuthError(t("auth.accessLink.genericError"), res.status);
  }
  const data = (await res.json()) as AuthResponse & { username: string; project_id: string };
  const session = await finalizeSession(data.username, data);
  return { session, projectId: data.project_id };
}

/** Recovery must settle even when the connection never answers. */
async function recoveryFetch(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try { return await fetch(url, { ...init, signal: controller.signal }); }
  catch { throw new FrontierAuthError(t("auth.resetPassword.networkRetry"), 0); }
  finally { clearTimeout(timer); }
}

export async function requestPasswordReset(email: string, returnTo?: string): Promise<void> {
  const res = await recoveryFetch(`${AUTH_BASE}/api/v2/auth/password-reset/request`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, return_to: passwordResetReturnTo(returnTo) }),
  });
  if (!res.ok) {
    // AQU-820: dropped body.detail/body.error — showing it here would both
    // leak raw server English and risk an email-enumeration oracle (a
    // response that varies by whether the address has an account).
    throw new FrontierAuthError(t("auth.resetPassword.failedToSend"), res.status);
  }
}

/** Send a reset only to the authenticated account's server-stored address. */
export async function requestAccountPasswordReset(jwt: string): Promise<void> {
  const res = await recoveryFetch(`${AUTH_BASE}/api/v2/auth/me/password-reset/request`, {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
  });
  if (!res.ok) throw new FrontierAuthError(t("auth.resetPassword.failedToSend"), res.status);
}

/**
 * Verify a password-reset token before showing the new-password form.
 * Returns normally on success; throws FrontierAuthError on invalid/expired.
 *
 * Server contract: POST /api/v2/auth/password-reset/verify { token, username }
 *   200 → { message: "Token is valid", setup: boolean }
 *   400 → { error: "Invalid token" | "Token expired" }
 */
export async function verifyResetToken(token: string, username: string): Promise<{ setup: boolean; hasActiveTokens?: boolean }> {
  const res = await recoveryFetch(`${AUTH_BASE}/api/v2/auth/password-reset/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, username }),
  });
  if (!res.ok) {
    // AQU-820: drop the raw
    // { error: "Invalid token" | "Token expired" } body anyway so this
    // never becomes a second, inconsistent source of unlocalized text.
    throw new FrontierAuthError(t("auth.resetPassword.tokenNoLongerValid"), res.status);
  }
  const result = await res.json() as { setup?: boolean; hasActiveTokens?: boolean };
  return { setup: result.setup === true, ...(result.hasActiveTokens ? { hasActiveTokens: true } : {}) };
}

/**
 * Verify an email-verification token (soft verification).
 * Server contract: POST /api/v2/auth/verify-email { token }
 *   200 → { verified: true }
 *   404 → invalid / already-used · 410 → expired
 */
export async function verifyEmail(token: string): Promise<void> {
  const res = await fetch(`${AUTH_BASE}/api/v2/auth/verify-email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) {
    // AQU-820: this page is purely confirmatory (verification is optional —
    // see VerifyEmailPage's own doc comment), so the 404-vs-410 distinction
    // the server's body could carry doesn't change what the user should do
    // next. Drop it and always use our translated fallback.
    throw new FrontierAuthError(t("auth.verifyEmail.verificationFailed"), res.status);
  }
}

/**
 * Ask the server to mail the signed-in account a fresh verification link
 * (AQU-2636). The address is never passed: the server sends only to the one
 * already stored on the account.
 *
 * Server contract: POST /api/v2/auth/me/resend-verification (Bearer)
 *   200 → { sent: true, email } · 409 → already_verified
 *   429 → rate_limited · 503 → email_delivery_unavailable
 *
 * Resolves with the address the link went to, so the confirmation names it
 * from the server's answer rather than from stale client state. Rejects with
 * the server's error code as the message, which the caller maps to a string.
 */
export async function resendVerificationEmail(jwt: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${AUTH_BASE}/api/v2/auth/me/resend-verification`, {
      method: "POST",
      cache: "no-store",
      headers: { Authorization: `Bearer ${jwt}` },
    });
  } catch {
    throw new FrontierAuthError("unavailable", 0);
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  const body = (data ?? {}) as { sent?: boolean; email?: string; error?: string };
  if (!res.ok || !body.sent) {
    throw new FrontierAuthError(
      typeof body.error === "string" ? body.error : "unavailable",
      res.status,
    );
  }
  return typeof body.email === "string" ? body.email : "";
}

/**
 * Perform the actual password reset.
 * Server contract: POST /api/v2/auth/password-reset/reset { token, username, new_password }
 *   200 → { message: "Password reset successful" }
 *   400 → { error: "Invalid token" | "Token expired" }
 *   500 → { error: "Failed to reset password" }
 */
export async function resetPassword(
  token: string,
  username: string,
  newPassword: string,
  factorCode?: string,
  recovery?: boolean,
): Promise<{ tokensRevoked: boolean } | undefined> {
  const res = await recoveryFetch(`${AUTH_BASE}/api/v2/auth/password-reset/reset`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, username, new_password: newPassword, factor_code: factorCode, recovery }),
  });
  if (!res.ok) {
    if(res.status===403) throw new FrontierAuthError(t("auth.security.resetVerification"),403);
    // AQU-820: the server's { error: "Invalid token" | "Token expired" } (400)
    // vs "Failed to reset password" (500) is dropped in favour of our own
    // translated messages — a 400 here means the token lapsed between the
    // initial verify and this submit, which auth.resetPassword.tokenNoLongerValid
    // tells the user how to recover from; anything else is a generic failure.
    const message =
      res.status === 400
        ? t("auth.resetPassword.tokenNoLongerValid")
        : t("auth.resetPassword.failedToReset");
    throw new FrontierAuthError(message, res.status);
  }
  // A successful reset has spent the link, even with an older or empty response.
  const result = await res.json().catch(() => null) as { tokensRevoked?: boolean } | null;
  return typeof result?.tokensRevoked === "boolean" ? { tokensRevoked: result.tokensRevoked } : undefined;
}

/**
 * True only when a JWT's `exp` claim is provably in the past. Lets the client
 * detect an expired session WITHOUT a network round-trip so flows like the
 * invite JoinPage can re-prompt login instead of mistaking an auth-expiry for
 * an invalid invite (the accept endpoint 401s on an expired token, which the
 * old code surfaced as "this invite link is no longer valid").
 *
 * Conservative by design: returns false whenever expiry can't be determined
 * (no token, malformed, missing/non-numeric `exp`) so a currently-working
 * session is never forced to re-login on a decode hiccup. A small skew avoids
 * accepting a token that's about to lapse mid-request.
 */
export function isJwtExpired(token: string | null | undefined, skewSeconds = 30): boolean {
  const expiresAt = jwtExpiresAtMs(token, skewSeconds);
  return expiresAt != null && Date.now() >= expiresAt;
}

/**
 * The moment (epoch ms) {@link isJwtExpired} starts returning true for this
 * token, or null when its expiry can't be determined.
 */
export function jwtExpiresAtMs(token: string | null | undefined, skewSeconds = 30): number | null {
  if (!token) return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    // atob requires standard base64; JWT uses base64url — swap - and _
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    if (typeof payload.exp !== "number") return null;
    return (payload.exp - skewSeconds) * 1000;
  } catch {
    return null;
  }
}

/**
 * AQU-2259: save the account's display name — the name shown where the app
 * reads COALESCE(display_name, username). Empty clears it. Throws on refusal.
 */
export async function updateMyDisplayName(jwt: string, displayName: string): Promise<void> {
  const res = await fetch(`${AUTH_BASE}/api/v2/auth/me`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    body: JSON.stringify({ display_name: displayName }),
  });
  if (!res.ok) throw new Error(`saving the display name failed (${res.status})`);
}

/** Best-effort email from GET /auth/me — JWTs only carry `sub` today. */
async function resolveAccountEmail(jwt: string): Promise<string | undefined> {
  try {
    const res = await fetch(`${AUTH_BASE}/api/v2/auth/me`, {
      headers: { Authorization: `Bearer ${jwt}` },
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { email?: unknown };
    return typeof body.email === "string" && body.email.length > 0
      ? body.email
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Backfill `email` onto every stored account that is missing it. Called when
 * the account switcher opens so each logged-in row can show its address.
 * Writes once, then notifies session subscribers.
 */
export async function hydrateSessionEmails(): Promise<void> {
  const needing = await listSessionsNeedingEmail();
  if (needing.length === 0) return;
  const updates: Record<string, string> = {};
  await Promise.all(
    needing.map(async ({ key, jwt }) => {
      const email = await resolveAccountEmail(jwt);
      if (email) updates[key] = email;
    }),
  );
  await patchSessionEmails(updates);
}

export async function finalizeSession(
  loginIdentifier: string,
  data: AuthResponse,
  emailHint?: string,
): Promise<FrontierSession> {
  // Resolve the canonical username from the JWT's `sub` claim.
  // The server always mints the token with the user record's username (not
  // the email the caller may have typed). Falling back to loginIdentifier
  // preserves backward-compat for any edge case where decoding fails.
  const claims = jwtClaims(data.access_token);
  const resolvedUsername = claims.sub ?? loginIdentifier;
  const email =
    claims.email ??
    emailHint ??
    (await resolveAccountEmail(data.access_token));
  const session: FrontierSession = {
    jwt: data.access_token,
    username: resolvedUsername,
    createdAt: new Date().toISOString(),
    ...(claims.uid ? { accountId: claims.uid } : {}),
    ...(email ? { email } : {}),
  };
  let legacyOwner: { key: string; jwt: string } | undefined;
  if (claims.uid) {
    const previous = (await listStoredSessions()).find(({ session: old }) => old.username === resolvedUsername && !old.accountId);
    if (previous) {
      // Even an expired historical credential can prove which account owns
      // existing local work. It grants no access: the new JWT authenticates.
      const response = await fetch(`${AUTH_BASE}/api/v2/auth/me/local-data-owner`, {
        method: "POST", cache: "no-store", signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${session.jwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ previousToken: previous.session.jwt }),
      });
      if (!response.ok) throw new FrontierAuthError(t("auth.login.failed"), response.status);
      const proof = await response.json() as { sameAccount: boolean };
      if (typeof proof?.sameAccount !== "boolean") throw new FrontierAuthError(t("auth.login.failed"), 502);
      if (proof.sameAccount === true) legacyOwner = { key: previous.key, jwt: previous.session.jwt };
    }
  }
  await saveSession(session, legacyOwner);
  // AQU-884: every successful auth path funnels through here, so this is the
  // one place that has to lower the session-expired flag — otherwise the
  // banner (which no longer clears on navigation) would outlive the re-login.
  // The ordering matters: saveSession() above committed the new JWT first, so
  // any straggler 401 still carrying the old JWT is provably stale by the time
  // this clear runs (see notifySessionExpiredIfCurrent in ./session-expiry).
  clearSessionExpired();
  return session;
}
