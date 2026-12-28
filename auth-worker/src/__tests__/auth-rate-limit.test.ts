import { env } from "cloudflare:test"
import { describe, it, expect } from "vitest"
import app from "../index"
import { sha256Hex } from "../../../db/shared/api-credentials"
import { withoutPoolGuard } from "../../../db/shared/test-pool-guard"
import {
  LOGIN_MAX_FAILURES_PER_IDENTIFIER,
  PASSWORD_RESET_ATTEMPT_MAX_FAILURES,
  RESET_REQUEST_MAX_PER_IDENTIFIER,
} from "../utils/rate-limit"

// [Pen test] Auth & session mgmt (2026-07-20): POST /token and
// /password-reset/request previously had no attempt limiting at all —
// unthrottled credential stuffing / password guessing, and unthrottled
// password-reset email bombing of a victim's inbox. These guard the fix.

async function reqJson(path: string, body: unknown): Promise<Response> {
  return app.request(
    path,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    env,
  )
}

function register(username: string, email: string, password: string): Promise<Response> {
  return reqJson("/api/v2/auth/register", { username, email, password })
}

function login(username: string, password: string): Promise<Response> {
  return reqJson("/api/v2/auth/token", { username, password })
}

describe("login attempt throttling", () => {
  it("locks out further attempts after too many failures for the same account", async () => {
    await register("rl1", "rl1@example.com", "correct-password-1")

    for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IDENTIFIER; i++) {
      const res = await login("rl1", "wrong-password")
      expect(res.status).toBe(401)
    }

    // The next attempt is throttled — even with the CORRECT password, proving
    // this is a hard lockout and not just "still guessing wrong".
    const throttled = await login("rl1", "correct-password-1")
    expect(throttled.status).toBe(429)
  })

  it("does not throttle a user who only fails a couple of times", async () => {
    await register("rl2", "rl2@example.com", "correct-password-1")
    await login("rl2", "wrong-password")
    await login("rl2", "wrong-password")

    const res = await login("rl2", "correct-password-1")
    expect(res.status).toBe(200)
  })

  it("throttling one account does not lock out a different account", async () => {
    await register("rl3", "rl3@example.com", "correct-password-1")
    await register("rl3b", "rl3b@example.com", "correct-password-1")

    for (let i = 0; i < LOGIN_MAX_FAILURES_PER_IDENTIFIER; i++) {
      await login("rl3", "wrong-password")
    }
    expect((await login("rl3", "correct-password-1")).status).toBe(429)

    // A different account, same test run — unaffected.
    expect((await login("rl3b", "correct-password-1")).status).toBe(200)
  })
})

// [Pen test] Auth & session (2026-12-28): the failure count was read before
// the password hash and written after it, so guesses sent together were all
// compared. Each attempt is now charged atomically first and refunded on
// success.
describe("login lockout holds against guesses sent together", () => {
  it("compares no more than the limit, and does not charge correct sign-ins", async () => {
    await register("rlburst", "rlburst@example.com", "correct-password-1")

    // More successful sign-ins than the limit: a right password is refunded.
    for (let i = 0; i <= LOGIN_MAX_FAILURES_PER_IDENTIFIER; i++) {
      expect((await login("rlburst", "correct-password-1")).status).toBe(200)
    }

    // Many requests at once on purpose: the guard models one request's pool.
    const burst = await withoutPoolGuard(() =>
      Promise.all(
        Array.from({ length: LOGIN_MAX_FAILURES_PER_IDENTIFIER * 2 }, (_, i) =>
          app.request(
            "/api/v2/auth/token",
            {
              method: "POST",
              headers: { "Content-Type": "application/json", "CF-Connecting-IP": `10.8.0.${i}` },
              body: JSON.stringify({ username: "rlburst", password: `wrong-password-${i}` }),
            },
            env,
          ),
        ),
      ),
    )
    const statuses = burst.map((r) => r.status)
    expect(statuses.filter((s) => s === 401)).toHaveLength(LOGIN_MAX_FAILURES_PER_IDENTIFIER)
    expect(statuses.filter((s) => s === 429)).toHaveLength(LOGIN_MAX_FAILURES_PER_IDENTIFIER)
  })
})

describe("password-reset request throttling", () => {
  it("keeps returning the generic message past the per-address limit (no oracle)", async () => {
    await register("rl4", "rl4@example.com", "correct-password-1")

    for (let i = 0; i < RESET_REQUEST_MAX_PER_IDENTIFIER + 3; i++) {
      const res = await reqJson("/api/v2/auth/password-reset/request", { email: "rl4@example.com" })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ message: "Password reset link sent to your email" })
    }

    // No reset token should exist beyond the allowed number of requests —
    // proves the throttle actually stopped minting new tokens, not just that
    // the response stayed generic.
    const u = await env.AQUILLA_PG.prepare("SELECT id FROM users WHERE username = 'rl4'")
      .first<{ id: number }>()
    const tokens = await env.AQUILLA_PG.prepare(
      "SELECT COUNT(*)::int AS n FROM password_reset_tokens WHERE user_id = ?",
    )
      .bind(u!.id)
      .first<{ n: number }>()
    // ON CONFLICT(token_hash) DO UPDATE means most iterations mint fresh distinct
    // tokens (crypto.randomUUID()) up to the throttle, then stop entirely.
    expect(tokens!.n).toBeLessThanOrEqual(RESET_REQUEST_MAX_PER_IDENTIFIER)
  })
})

// [Pen test] Auth & session mgmt (2026-08-10): /password-reset/verify and
// /password-reset/reset were the only two auth endpoints with no attempt
// limiting at all. Guard the throttle so a caller who repeatedly submits a
// wrong token for the same username gets locked out, and so a legitimate
// user's own successful reset is never affected by someone else's failures.
describe("password-reset verify/reset attempt throttling", () => {
  it("locks out further verify attempts after too many wrong tokens for the same username", async () => {
    await register("rl5", "rl5@example.com", "correct-password-1")

    for (let i = 0; i < PASSWORD_RESET_ATTEMPT_MAX_FAILURES; i++) {
      const res = await reqJson("/api/v2/auth/password-reset/verify", {
        username: "rl5",
        token: "not-a-real-token",
      })
      expect(res.status).toBe(400)
    }

    // The next wrong token is throttled...
    const throttled = await reqJson("/api/v2/auth/password-reset/verify", {
      username: "rl5",
      token: "not-a-real-token",
    })
    expect(throttled.status).toBe(429)
    // ...and the real link is not. This asserted 429 until 2026-12-07: the
    // username is not a secret, so the lock let anyone who knew it keep the
    // owner's real link dead (routes/auth.ts refuseResetAttempt).
    await seedToken("rl5", "rl5-real-token", soon())
    const real = await reqJson("/api/v2/auth/password-reset/verify", {
      username: "rl5",
      token: "rl5-real-token",
    })
    expect(real.status).toBe(200)
  })

  it("locks out further reset attempts after too many wrong tokens for the same username", async () => {
    await register("rl6", "rl6@example.com", "correct-password-1")

    for (let i = 0; i < PASSWORD_RESET_ATTEMPT_MAX_FAILURES; i++) {
      const res = await reqJson("/api/v2/auth/password-reset/reset", {
        username: "rl6",
        token: "not-a-real-token",
        new_password: "new-password-1",
      })
      expect(res.status).toBe(400)
    }

    const throttled = await reqJson("/api/v2/auth/password-reset/reset", {
      username: "rl6",
      token: "not-a-real-token",
      new_password: "new-password-1",
    })
    expect(throttled.status).toBe(429)
    // The real link still resets the password (see the verify test above).
    await seedToken("rl6", "rl6-real-token", soon())
    const real = await reqJson("/api/v2/auth/password-reset/reset", {
      username: "rl6",
      token: "rl6-real-token",
      new_password: "new-password-1",
    })
    expect(real.status).toBe(200)
  })

  it("does not throttle a user who only fails a couple of verify attempts", async () => {
    await register("rl7", "rl7@example.com", "correct-password-1")
    await reqJson("/api/v2/auth/password-reset/verify", { username: "rl7", token: "wrong" })
    await reqJson("/api/v2/auth/password-reset/verify", { username: "rl7", token: "wrong" })

    await seedToken("rl7", "rl7-real-token", soon())
    const res = await reqJson("/api/v2/auth/password-reset/verify", {
      username: "rl7",
      token: "rl7-real-token",
    })
    expect(res.status).toBe(200)
  })

  it("throttling one username does not lock out a different username", async () => {
    await register("rl8", "rl8@example.com", "correct-password-1")
    await register("rl8b", "rl8b@example.com", "correct-password-1")

    for (let i = 0; i < PASSWORD_RESET_ATTEMPT_MAX_FAILURES; i++) {
      await reqJson("/api/v2/auth/password-reset/verify", { username: "rl8", token: "wrong" })
    }
    const throttled = await reqJson("/api/v2/auth/password-reset/verify", {
      username: "rl8",
      token: "wrong",
    })
    expect(throttled.status).toBe(429)

    await seedToken("rl8b", "rl8b-real-token", soon())
    const other = await reqJson("/api/v2/auth/password-reset/verify", {
      username: "rl8b",
      token: "rl8b-real-token",
    })
    expect(other.status).toBe(200)
  })
})

/** Plant a reset token in the shape the route actually writes: digest only
 *  (OPS-20/OPS-31). The plaintext is never stored, so a test that needs a
 *  usable token has to hash it in the same way the handler will. */
async function seedToken(username: string, token: string, expiresAt: string): Promise<void> {
  const u = await env.AQUILLA_PG.prepare("SELECT id FROM users WHERE username = ?")
    .bind(username)
    .first<{ id: number }>()
  await env.AQUILLA_PG.prepare(
    "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
  )
    .bind(u!.id, await sha256Hex(token), expiresAt)
    .run()
}

const soon = () => new Date(Date.now() + 3600_000).toISOString()

// [Pen test] Auth & session mgmt (2026-11-02): username and email resolve to the
// same account, so the lockout must be shared between them.
describe("login lockout is per account, not per typed identifier", () => {
  it("counts failures made via email and via username against one budget", async () => {
    const username = "lockshared"
    const email = "lockshared@example.com"
    const reg = await app.request(
      "/api/v2/auth/register",
      { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.9.0.1" }, body: JSON.stringify({ username, email, password: "correct-horse-1" }) },
      env,
    )
    expect(reg.status).toBe(200)
    const attempt = (who: string, ip: string) =>
      app.request(
        "/api/v2/auth/token",
        { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip }, body: JSON.stringify({ username: who, password: "wrong-password" }) },
        env,
      )
    // 4 by username + 4 by email = 8 failures, each from a fresh IP.
    for (let i = 0; i < 4; i++) expect((await attempt(username, `10.9.1.${i}`)).status).toBe(401)
    for (let i = 0; i < 4; i++) expect((await attempt(email, `10.9.2.${i}`)).status).toBe(401)
    // 9th attempt through either spelling is now locked out.
    expect((await attempt(email, "10.9.3.1")).status).toBe(429)
    expect((await attempt(username.toUpperCase(), "10.9.3.2")).status).toBe(429)
  })
})
