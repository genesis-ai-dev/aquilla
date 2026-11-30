import { requireSettingsProof, requireCurrentSecuritySession, securityFactor, deployment, grant, securityAttempt } from "../lib/account-security"
import { accountMutation } from "../lib/account-mutation"
import { googleLoginSchemaReady } from "../lib/google-login-schema"
// Google is contacted only after the SPA's explicit button action. No GIS SDK,
// cookies, automatic prompts, profile images, or provider tokens are persisted.
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { createRemoteJWKSet, jwtVerify } from "jose"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { JWTService } from "../auth/jwt"
import { sha256Hex } from "../../../db/shared/api-credentials"
import { countRecentEvents, ipIdentifier, recordAuthEvent } from "../utils/rate-limit"
import { verifyPassword } from "../utils/password"
import { devAccessRefusal, isAcceptableUsername, legacyD1Config, legacyMigrationRuntime } from "./auth"
import { migrateLegacyUserCandidate, verifyLegacyUserForLogin, LegacyUserMigrationError } from "../services/legacy-user-migration"
import { findLegacyUsersByIdentifier, hasLegacyIdentityCollision } from "../services/frontier-d1"
import { withPostResponseDb } from "../lib/post-response-db"
import { sendWelcomeEmail } from "../services/email"
import { parseAdminEmails } from "../middleware/platform-admin"

import { checkDevAccess } from "../services/dev-access"

const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"), { timeoutDuration: 10_000 })
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("")
export async function pkceChallenge(verifier: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}
interface Flow { state_hash: string; browser_challenge: string; google_verifier: string; nonce: string; app_origin: string; subject: string; email: string; authoritative_email: boolean }
interface Account { id: number; username: string; email: string; password_hash: string | null; session_version: number }
const proof = z.object({ code: z.string().regex(/^[a-f0-9]{64}$/), verifier: z.string().regex(/^[a-f0-9]{64}$/) })
const routes = new Hono<AuthHonoEnv>()
routes.use("*", bodyLimit({ maxSize: 8192 }), async (c, next) => {
  c.header("Cache-Control", "no-store")
  c.header("Referrer-Policy", "no-referrer")
  if (!["/config", "/methods", "/disconnect"].some(path => c.req.path.endsWith(path)) && !configured(c.env)) return c.json({ error: "unavailable" }, 503)
  await next()
})
function configured(env: AuthHonoEnv["Bindings"]): boolean {
  return !!(env.SECRET_KEY && env.ALGORITHM && env.GOOGLE_LOGIN_CLIENT_ID && env.GOOGLE_LOGIN_CLIENT_SECRET && env.GOOGLE_LOGIN_REDIRECT_URI && env.GOOGLE_LOGIN_APP_ORIGINS)
}
routes.get("/config", async c => {
  if (!configured(c.env)) return c.json({ enabled: false })
  if (!await googleLoginSchemaReady(c.env.AQUILLA_PG)) return c.json({ error: "unavailable" }, 503)
  return c.json({ enabled: true, desktop: true })
})
// Account management never contacts Google merely to read connection status.
routes.get("/methods", authMiddleware, async c => {
  const user = c.get("user")
  // AQU-2636: email_verified rides along here because this is the read the
  // account-settings email row already makes. An unverified address stops the
  // account resolving in Add members and in email-bound invites, so settings
  // has to be able to say so (and offer /me/resend-verification).
  const row = await c.env.AQUILLA_PG.prepare(`SELECT email, password_hash IS NOT NULL AS password,
    email_verified_at IS NOT NULL AS email_verified,
    EXISTS(SELECT 1 FROM provider_identities p WHERE p.user_id=users.id AND p.provider='google') AS google
    FROM users WHERE id=?`).bind(user.id).first<{ email: string; password: boolean; email_verified: boolean; google: boolean }>()
  if (!row) return c.json({ error: "unavailable" }, 401)
  return c.json({ ...row, google_available: configured(c.env) })
})
const managementProof = z.object({ password: z.string().min(1).max(1024) })
// Read the password fresh, not from the session cache. Both mutations also
// compare its hash in their write to reject a concurrent password reset.
async function managementAccount(c: import("hono").Context<AuthHonoEnv>) {
  const user = c.get("user")
  const key = `social-manage:${user.id}`
  if (await countRecentEvents(c.env.AQUILLA_PG, "social_link", key, { onlyFailures: false }) >= 8) return null
  await recordAuthEvent(c.env.AQUILLA_PG, "social_link", key, true)
  return c.env.AQUILLA_PG.prepare("SELECT id, username, email, password_hash, session_version FROM users WHERE id=?").bind(user.id).first<Account>()
}
routes.post("/disconnect", authMiddleware, zValidator("json", managementProof), async c => {
  await requireSettingsProof(c)
  const account = await managementAccount(c)
  if (!account) return c.json({ error: "rate_limited" }, 429)
  if (!account.password_hash) return c.json({ error: "last_login_method" }, 409)
  if (!(await verifyPassword(c.req.valid("json").password, account.password_hash)).isValid) return c.json({ error: "invalid_password" }, 401)
  const removed = await accountMutation(c.env.AQUILLA_PG,account.id,async db=>{await requireSettingsProof(c,db);return db.prepare(`DELETE FROM provider_identities p
    WHERE p.provider='google' AND p.user_id=? AND EXISTS (
      SELECT 1 FROM users u WHERE u.id=p.user_id AND u.password_hash=?
    ) RETURNING user_id`).bind(account.id, account.password_hash).first() })
  if (!removed) return c.json({ error: "restart" }, 409)
  return c.json({ disconnected: true })
})
routes.post("/connect", authMiddleware, zValidator("json", proof.merge(managementProof)), async c => {
  await requireSettingsProof(c)
  const account = await managementAccount(c)
  if (!account) return c.json({ error: "rate_limited" }, 429)
  const { code, verifier, password } = c.req.valid("json")
  if (!(await verifyPassword(password, account.password_hash)).isValid) return c.json({ error: "invalid_password" }, 401)
  // The Google proof must belong to this selected account's email. Never adopt
  // another account or create one as a side effect of managing login methods.
  try {
    const linked = await accountMutation(c.env.AQUILLA_PG, account.id, async tx => { await requireSettingsProof(c,tx); return tx.prepare(`WITH claimed AS (
      UPDATE social_login_flows SET status='consumed', code_hash=NULL
      WHERE code_hash=? AND browser_challenge=? AND status='ready' AND expires_at>now()
        AND LOWER(email)=LOWER(?) AND EXISTS (
          SELECT 1 FROM users WHERE id=? AND password_hash=? AND LOWER(email)=LOWER(?) AND session_version=?
        ) RETURNING subject
    ) INSERT INTO provider_identities(provider,subject,user_id)
      SELECT 'google',subject,? FROM claimed RETURNING user_id`)
      .bind(await sha256Hex(code), await pkceChallenge(verifier), account.email,
        account.id, account.password_hash, account.email, account.session_version, account.id).first() })
    if (!linked) return c.json({ error: "account_mismatch" }, 409)
    return c.json({ connected: true })
  } catch (error) { if (error instanceof Error && ["settings_verification_required", "fresh_verification_required"].includes(error.message)) throw error; return c.json({ error: "identity_taken" }, 409) }
})
// A Google proof grants settings reauthentication only to its existing linked account.
routes.post("/reauthenticate",authMiddleware,zValidator("json",proof),async c=>{
 await securityAttempt(c)
 const {code,verifier}=c.req.valid("json")
 const challenge=await pkceChallenge(verifier),hash=await sha256Hex(code)
 const ok=await accountMutation(c.env.AQUILLA_PG,c.get("user").id,async db=>{
 await requireCurrentSecuritySession(c,db)
 const used=await db.prepare(`UPDATE social_login_flows SET status='consumed',code_hash=NULL WHERE code_hash=? AND browser_challenge=? AND status='ready' AND expires_at>now()
 AND EXISTS(SELECT 1 FROM provider_identities p JOIN users u ON u.id=p.user_id WHERE p.provider='google' AND p.subject=social_login_flows.subject AND u.id=? AND LOWER(u.email)=LOWER(social_login_flows.email)) RETURNING subject`).bind(hash,challenge,c.get("user").id).first<{subject:string}>()
 if(!used) return false
 await grant(c,db,"google",used.subject)
 return true
 })
 return ok?c.json({verified:true}):c.json({error:"account_mismatch"},403)
})
// POST avoids prefetch/link scanners starting sign-in. Only exact configured SPA
// origins may receive a handoff; never accept an arbitrary return URL.
routes.post("/start", zValidator("json", z.object({ challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/), desktop: z.boolean().optional() })), async c => {
  if (!await googleLoginSchemaReady(c.env.AQUILLA_PG)) return c.json({ error: "unavailable" }, 503)
  if (!configured(c.env)) return c.json({ error: "unavailable" }, 503)
  const origin = c.req.header("Origin") ?? ""
  const allowed = c.env.GOOGLE_LOGIN_APP_ORIGINS!.split(",").map(s => s.trim())
  const desktop = c.req.valid("json").desktop === true
  // Native origins are accepted only for the fixed native return target. They
  // never become arbitrary redirect destinations or bypass Google verification.
  const nativeOrigins = ["app://localhost", "http://app.localhost", "https://app.localhost", "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]
  if (!allowed.includes(origin) && !(desktop && nativeOrigins.includes(origin))) return c.json({ error: "invalid_origin" }, 400)
  const ip = ipIdentifier(c.req.header("CF-Connecting-IP") || "unknown")
  if (await countRecentEvents(c.env.AQUILLA_PG, "social_login", ip, { onlyFailures: false }) >= 30) return c.json({ error: "rate_limited" }, 429)
  await recordAuthEvent(c.env.AQUILLA_PG, "social_login", ip, true)
  const state = random(), verifier = random(), nonce = random()
  await c.env.AQUILLA_PG.prepare("DELETE FROM social_login_flows WHERE expires_at < now()").run()
  await c.env.AQUILLA_PG.prepare(`INSERT INTO social_login_flows
    (state_hash, browser_challenge, google_verifier, nonce, app_origin, status) VALUES (?, ?, ?, ?, ?, 'started')`)
    .bind(await sha256Hex(state), c.req.valid("json").challenge, verifier, nonce, desktop ? "aquilla://auth" : origin).run()
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth")
  url.search = new URLSearchParams({ client_id: c.env.GOOGLE_LOGIN_CLIENT_ID!, redirect_uri: c.env.GOOGLE_LOGIN_REDIRECT_URI!, response_type: "code", scope: "openid email", state, nonce, code_challenge: await pkceChallenge(verifier), code_challenge_method: "S256", prompt: "select_account" }).toString()
  return c.json({ authorization_url: url.href, ...(desktop ? { desktop: true } : {}) })
})
routes.get("/callback", async c => {
  const state = c.req.query("state") ?? ""
  if (!configured(c.env) || !/^[a-f0-9]{64}$/.test(state)) return c.json({ error: "invalid_request" }, 400)
  // Consume state atomically before any provider contact. Callback replay cannot
  // exchange a second Google code, even on concurrent Worker instances.
  const flow = await c.env.AQUILLA_PG.prepare(`UPDATE social_login_flows SET status = 'callback'
    WHERE state_hash = ? AND status = 'started' AND expires_at > now() RETURNING *`).bind(await sha256Hex(state)).first<Flow>()
  if (!flow) return c.json({ error: "expired_request" }, 400)
  const desktop = flow.app_origin === "aquilla://auth"
  const back = new URL(desktop ? "/google" : "/auth/google/return", flow.app_origin)
  const returnParams = (values: Record<string, string>) => new URLSearchParams({ ...values, ...(desktop ? { state: flow.browser_challenge } : {}) }).toString()
  const fail = (error: string) => { back.hash = returnParams({ error }); return c.redirect(back.href, 303) }
  if (c.req.query("error")) return fail("cancelled")
  const code = c.req.query("code")
  if (!code || code.length > 4096) return fail("invalid_request")
  let stage = "token_exchange"
  try {
    const response = await fetch("https://oauth2.googleapis.com/token", {
      // Workers does not support redirect: "error". Return redirects untouched
      // and reject their non-2xx status below so credentials never follow them.
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: c.env.GOOGLE_LOGIN_CLIENT_ID!, client_secret: c.env.GOOGLE_LOGIN_CLIENT_SECRET!, code, code_verifier: flow.google_verifier, redirect_uri: c.env.GOOGLE_LOGIN_REDIRECT_URI!, grant_type: "authorization_code" }),
    })
    if (!response.ok) {
      // Only a fixed category and HTTP status: never log provider bodies,
      // authorization codes, tokens, email addresses or the client secret.
      console.warn("[social-login] token exchange rejected", response.status)
      return fail("provider_failed")
    }
    stage = "token_body"
    const data = await response.json() as { id_token?: unknown }
    if (typeof data.id_token !== "string") return fail("provider_failed")
    stage = "token_verification"
    const { payload } = await jwtVerify(data.id_token, googleKeys, {
      issuer: ["https://accounts.google.com", "accounts.google.com"], audience: c.env.GOOGLE_LOGIN_CLIENT_ID!, algorithms: ["RS256"], requiredClaims: ["exp", "iat", "sub", "nonce", "email", "email_verified"], maxTokenAge: "10m",
    })
    if (payload.nonce !== flow.nonce || payload.email_verified !== true || typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 255 || typeof payload.email !== "string" || !z.string().email().max(320).safeParse(payload.email).success || (payload.azp !== undefined && payload.azp !== c.env.GOOGLE_LOGIN_CLIENT_ID)) return fail("provider_failed")
    const handoff = random()
    stage = "handoff_storage"
    await c.env.AQUILLA_PG.prepare(`UPDATE social_login_flows SET status='ready', code_hash=?, google_verifier=NULL, subject=?, email=?, authoritative_email=?, expires_at=now()+interval '5 minutes' WHERE state_hash=? AND status='callback'`)
      .bind(await sha256Hex(handoff), payload.sub, payload.email, payload.email.toLowerCase().endsWith("@gmail.com") || (typeof payload.hd === "string" && payload.hd.length > 0), flow.state_hash).run()
    // Fragment isn't sent in HTTP requests/referrers. The SPA removes it before
    // rendering and requires its tab-local verifier to redeem it.
    back.hash = returnParams({ code: handoff })
    return c.redirect(back.href, 303)
  } catch {
    console.warn("[social-login] callback failed", stage)
    return fail("provider_failed")
  }
})
async function accountFor(db: AquillaDb, flow: Flow): Promise<{ account: Account | null; linked: boolean; mismatch?: boolean }> {
  const linked = await db.prepare("SELECT u.id, u.username, u.email, u.password_hash, u.session_version FROM provider_identities p JOIN users u ON u.id=p.user_id WHERE p.provider='google' AND p.subject=?").bind(flow.subject).first<Account>()
  if (linked) return { account: linked, linked: true, mismatch: linked.email.toLowerCase() !== flow.email.toLowerCase() }
  const account = await db.prepare("SELECT id, username, email, password_hash, session_version FROM users WHERE LOWER(email)=LOWER(?)").bind(flow.email).first<Account>()
  return { account, linked: false }
}
async function session(env: AuthHonoEnv["Bindings"], username: string, accountId: number, created: boolean, linked = false, expectedSessionVersion?: number) {
  const { token } = await new JWTService(env).createAccessTokenWithPayload(username, undefined, undefined, accountId, expectedSessionVersion)
  try { await env.AQUILLA_PG.prepare("INSERT INTO activity_logs (user_id, activity_type, description) SELECT id, ?, ? FROM users WHERE username=?")
    .bind(created ? "register" : "login", created ? "Account created with Google" : linked ? "Google linked and signed in" : "Signed in with Google", username).run()
  } catch { console.warn("[social-login] activity log insert failed (non-fatal)") }
  return { access_token: token, token_type: "bearer", username, created }
}
routes.post("/exchange", zValidator("json", proof), async c => {
  const { code, verifier } = c.req.valid("json")
  const nextCode = random()
  const flow = await c.env.AQUILLA_PG.prepare(`UPDATE social_login_flows SET status='pending', code_hash=?
    WHERE code_hash=? AND browser_challenge=? AND status='ready' AND expires_at>now() RETURNING *`)
    .bind(await sha256Hex(nextCode), await sha256Hex(code), await pkceChallenge(verifier)).first<Flow>()
  if (!flow) return c.json({ error: "expired_request" }, 400)
  const { account, linked, mismatch } = await accountFor(c.env.AQUILLA_PG, flow)
  if (mismatch) return c.json({ error: "account_mismatch" }, 409)
  // Apply the same dev-only access policy as password login, before writes or JWTs.
  const access = await checkDevAccess(c.env, account?.email ?? flow.email)
  if (!access.allowed) return devAccessRefusal(c, access.reason)
  if (linked && account) {
    await c.env.AQUILLA_PG.prepare("UPDATE social_login_flows SET status='consumed', code_hash=NULL WHERE state_hash=?").bind(flow.state_hash).run()
    try { return c.json(await session(c.env, account.username, account.id, false, false, account.session_version)) }
    catch { return c.json({ error: "session_failed" }, 503) }
  }
  if (!account) {
    try {
      const d1 = legacyD1Config(c.env)
      const matches = d1 ? await findLegacyUsersByIdentifier(d1, flow.email) : []
      if (matches.length > 0) {
        if (matches.length !== 1 || matches[0].email.toLowerCase() !== flow.email.toLowerCase()) return c.json({ error: "identity_taken" }, 409)
        return c.json({ continuation: nextCode, step: "legacy", email: flow.email })
      }
    } catch { return c.json({ error: "unavailable" }, 503) }
  }
  return c.json({ continuation: nextCode, step: account ? "link" : "signup", email: flow.email, ...(account ? { username: account.username } : {}) })
})

export async function pruneSocialLoginFlows(db: AquillaDb): Promise<void> {
  try { await db.prepare("DELETE FROM social_login_flows WHERE expires_at < now()").run() }
  catch { console.warn("[social-login] expired flow cleanup failed") }
}

routes.post("/finish", zValidator("json", proof.extend({ username: z.string().trim().min(3).max(50).optional(), password: z.string().max(1024).optional() })), async c => {
  const { code, verifier, username, password } = c.req.valid("json")
  const hash = await sha256Hex(code), challenge = await pkceChallenge(verifier)
  const flow = await c.env.AQUILLA_PG.prepare("SELECT * FROM social_login_flows WHERE code_hash=? AND browser_challenge=? AND status='pending' AND expires_at>now()")
    .bind(hash, challenge).first<Flow>()
  if (!flow) return c.json({ error: "expired_request" }, 400)
  const ip = ipIdentifier(c.req.header("CF-Connecting-IP") || "unknown")
  const ownerKey = `social:${await sha256Hex(flow.email.toLowerCase())}`
  if (await countRecentEvents(c.env.AQUILLA_PG, "social_link", ip, { onlyFailures: false }) >= 20 || await countRecentEvents(c.env.AQUILLA_PG, "social_link", ownerKey, { onlyFailures: false }) >= 8) return c.json({ error: "rate_limited" }, 429)
  await recordAuthEvent(c.env.AQUILLA_PG, "social_link", ip, true)
  await recordAuthEvent(c.env.AQUILLA_PG, "social_link", ownerKey, true)
  const current = await accountFor(c.env.AQUILLA_PG, flow)
  let account = current.account
  const { linked, mismatch } = current
  if (mismatch) return c.json({ error: "account_mismatch" }, 409)
  // Apply the same dev-only access policy as password login, before writes or JWTs.
  const access = await checkDevAccess(c.env, account?.email ?? flow.email)
  if (!access.allowed) return devAccessRefusal(c, access.reason)
  if (linked) return c.json({ error: "restart" }, 409)
  if (!account && password && !username) {
    try {
      const runtime = legacyMigrationRuntime(c.env)
      const source = runtime && await verifyLegacyUserForLogin(flow.email, password, runtime)
      if (!runtime || !source || source.email.toLowerCase() !== flow.email.toLowerCase()) return c.json({ error: "invalid_password" }, 401)
      let version: number | undefined
      const migrated = await migrateLegacyUserCandidate(c.env.AQUILLA_PG, source, runtime, "jit", undefined, async (tx, userId) => {
        const claim = await tx.prepare(`UPDATE social_login_flows SET status='consumed',code_hash=NULL
          WHERE code_hash=? AND browser_challenge=? AND status='pending' AND expires_at>now() RETURNING subject`)
          .bind(hash, challenge).first<{ subject: string }>()
        if (!claim) throw new LegacyUserMigrationError("conflict", "Google continuation expired")
        await tx.prepare("INSERT INTO provider_identities(provider,subject,user_id) VALUES ('google',?,?)").bind(claim.subject, userId).run()
        const user = await tx.prepare("SELECT session_version FROM users WHERE id=?").bind(userId).first<{session_version:number}>()
        if (!user) throw new Error("Missing migrated account")
        version = user.session_version
      })
      if (migrated.created) {
        try { return c.json(await session(c.env, migrated.username, migrated.userId, false, true, version)) }
        catch { return c.json({ error: "session_failed" }, 503) }
      }
      // Another importer committed first. Use the current password and session
      // version via the normal linking path, never the stale Frontier proof.
      const refreshed = await accountFor(c.env.AQUILLA_PG, flow)
      account = refreshed.account
      if (!account || Number(account.id) !== Number(migrated.userId) || refreshed.linked || refreshed.mismatch) return c.json({ error: "restart" }, 409)
    } catch (error) {
      if (error instanceof LegacyUserMigrationError && error.code === "conflict") return c.json({ error: "restart" }, 409)
      return c.json({ error: "unavailable" }, 503)
    }
  }
  if (account) {
    if ((await securityFactor(c.env.AQUILLA_PG,account.id,deployment(c)))?.enabled) return c.json({error:"settings_verification_required"},403)
    // Require proof of the existing Aquilla account, not merely matching email.
    if (!password || !(await verifyPassword(password, account.password_hash)).isValid) return c.json({ error: "invalid_password" }, 401)
    // The single SQL statement atomically claims the continuation and links.
    // Compare the password hash too: a concurrent reset invalidates this proof.
    let result: { id: number; username: string } | null
    try { result = await accountMutation(c.env.AQUILLA_PG, account.id, async tx => { if ((await securityFactor(tx,account.id,deployment(c)))?.enabled) throw new Error("settings_verification_required"); return tx.prepare(`WITH claimed AS (
      UPDATE social_login_flows SET status='consumed', code_hash=NULL
      WHERE code_hash=? AND browser_challenge=? AND status='pending' AND expires_at>now()
      AND EXISTS (SELECT 1 FROM users WHERE id=? AND password_hash=? AND LOWER(email)=LOWER(?) AND session_version=?)
      RETURNING subject
    ), linked AS (
      INSERT INTO provider_identities (provider, subject, user_id) SELECT 'google', subject, ? FROM claimed RETURNING user_id
    ) SELECT u.id, u.username FROM users u JOIN linked l ON u.id=l.user_id`)
      .bind(hash, challenge, account.id, account.password_hash, flow.email, account.session_version, account.id).first<{ id: number; username: string }>() })
    } catch { return c.json({ error: "restart" }, 409) }
    if (!result) return c.json({ error: "restart" }, 409)
    try { return c.json(await session(c.env, result.username, result.id, false, true, account.session_version)) }
    catch { return c.json({ error: "session_failed" }, 503) }
  }
  if (!username) return c.json({ error: "username_required" }, 400)
  // The two username rules /register enforces (routes/auth.ts), which this
  // second way of creating an account did not: no invisible, bidi or control
  // characters (a name that renders as someone else's and passes the
  // uniqueness check), and not a platform admin's address, which login would
  // resolve as this username before the admin's email. The Google address
  // itself is proven, so only the chosen name is checked against the table.
  // Answered as "taken": the form already lets the person pick another name.
  if (!isAcceptableUsername(username)) return c.json({ error: "identity_taken" }, 409)
  const adminAddress = await c.env.AQUILLA_PG.prepare("SELECT 1 AS ok FROM platform_admins WHERE email = LOWER(?)")
    .bind(username).first<{ ok: number }>()
  if (adminAddress) return c.json({ error: "identity_taken" }, 409)
  if (c.env.ENVIRONMENT !== "production") {
    const reserved = parseAdminEmails(c.env)
    if (reserved.has(flow.email.toLowerCase()) || reserved.has(username.toLowerCase())) return c.json({ error: "identity_taken" }, 409)
  }
  const existing = await c.env.AQUILLA_PG.prepare("SELECT id FROM users WHERE LOWER(username)=LOWER(?) OR LOWER(email)=LOWER(?) OR LOWER(email)=LOWER(?) OR LOWER(username)=LOWER(?)")
    .bind(username, flow.email, username, flow.email).first()
  if (existing) return c.json({ error: "identity_taken" }, 409)
  try {
    const d1 = legacyD1Config(c.env)
    if (d1 && await hasLegacyIdentityCollision(d1, username, flow.email)) return c.json({ error: "identity_taken" }, 409)
  } catch { return c.json({ error: "unavailable" }, 503) }
  let result: { id: number; username: string } | null
  try {
    result = await c.env.AQUILLA_PG.prepare(`WITH claimed AS (
      UPDATE social_login_flows SET status='consumed', code_hash=NULL
      WHERE code_hash=? AND browser_challenge=? AND status='pending' AND expires_at>now() RETURNING subject, email, authoritative_email
    ), created AS (
      INSERT INTO users (username, email, password_hash, email_verified_at)
      SELECT ?, email, NULL, CASE WHEN authoritative_email THEN now() ELSE NULL END FROM claimed RETURNING id, username
    ), linked AS (
      INSERT INTO provider_identities (provider, subject, user_id)
      SELECT 'google', c.subject, u.id FROM claimed c CROSS JOIN created u RETURNING user_id
    ) SELECT u.id, u.username FROM created u JOIN linked l ON u.id=l.user_id`)
      .bind(hash, challenge, username).first<{ id: number; username: string }>()
  } catch {
    // The creation transaction rolled back; no account was committed.
    return c.json({ error: "signup_failed" }, 409)
  }
  if (!result) return c.json({ error: "expired_request" }, 400)
  const created = result
  // Preserve the ordinary signup verification path for addresses for which
  // Google is not authoritative. Email delivery must not strand a new account.
  const welcome = () => withPostResponseDb(c.env, async db => {
    let verifyUrl: string | undefined
    if (!flow.authoritative_email) {
      const verifyToken = random()
      await db.prepare(`INSERT INTO email_verification_tokens (user_id, token_hash, expires_at)
        SELECT id, ?, now()+interval '7 days' FROM users WHERE id=?`)
        .bind(await sha256Hex(verifyToken), created.id).run()
      verifyUrl = `${c.env.BASE_URL || "https://aquilla.app"}/verify-email?token=${verifyToken}`
    }
    await sendWelcomeEmail(c.env, flow.email, created.username, verifyUrl)
  })
  const delivery = welcome().catch(() => { console.warn("[social-login] welcome delivery failed (non-fatal)") })
  try { c.executionCtx.waitUntil(delivery) } catch { await delivery }
  try { return c.json(await session(c.env, created.username, created.id, true)) }
  catch {
    // The account and provider link exist. Restarting Google login recovers
    // them; never misreport this as a failed/rolled-back signup.
    return c.json({ error: "session_failed" }, 503)
  }
})

export default routes
