import { env } from "cloudflare:test"
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"
import { validateApiCredential } from "../../../db/shared/api-credentials"
import { CREDENTIAL_MINT_MAX_PER_USER } from "../utils/rate-limit"
import { sendTokenExpiryReminders } from "../lib/token-expiry-reminders"

type CreateResponse = {
  token: string
  credential: {
    id: string
    name: string
    mode: "ask" | "act"
    access: "read" | "write"
    orgId: string | null
    projectId: string | null
    tokenPrefix: string
    createdAt: string
    expiresAt: string | null
    lastUsedAt: string | null
    revokedAt: string | null
  }
}

async function seedProject(id: string, createdBy: number, orgId: number | null = null): Promise<void> {
  await env.AQUILLA_PG.prepare(
    "INSERT INTO projects (id, name, org_id, created_by) VALUES (?, ?, ?, ?)",
  )
    .bind(id, `Project ${id}`, orgId, createdBy)
    .run()
}

async function grantProjectRole(projectId: string, userId: number, level: number, grantedBy: number): Promise<void> {
  await env.AQUILLA_PG.prepare(
    "INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES (?, ?, ?, ?)",
  )
    .bind(projectId, userId, level, grantedBy)
    .run()
}

async function mint(
  username: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return app.request(
    "/api/v2/credentials",
    { method: "POST", headers: authHeader(await jwtFor(username)), body: JSON.stringify(body) },
    env,
  )
}

describe("POST /api/v2/credentials + validateApiCredential", () => {
  it("mints an unscoped ask credential and validates it back (roundtrip)", async () => {
    await seedUser(1, "alice")
    const res = await mint("alice", { name: "my token", mode: "ask" })
    expect(res.status).toBe(201)
    const body = (await res.json()) as CreateResponse
    expect(body.token.startsWith("aqk_")).toBe(true)
    expect(body.credential.tokenPrefix).toBe(body.token.slice(0, 12))
    expect(body.credential.mode).toBe("ask")

    const ctx = await validateApiCredential(env.AQUILLA_PG, body.token)
    expect(ctx).not.toBeNull()
    expect(ctx).toMatchObject({
      credentialId: body.credential.id,
      userId: "1",
      username: "alice",
      mode: "ask",
      orgId: null,
      projectId: null,
    })
  })

  it("returns null for an unknown / malformed token", async () => {
    expect(await validateApiCredential(env.AQUILLA_PG, "not-a-token")).toBeNull()
    expect(await validateApiCredential(env.AQUILLA_PG, "aqk_deadbeef")).toBeNull()
    expect(await validateApiCredential(env.AQUILLA_PG, "")).toBeNull()
  })

  it("throttles invalid-credential attempts per source IP, without punishing other IPs or opted-out callers", async () => {
    await seedUser(1, "alice")
    const body = (await (await mint("alice", { name: "t", mode: "ask" })).json()) as CreateResponse

    const attackerIp = "203.0.113.7"
    // Exhaust the per-IP invalid-attempt budget with garbage tokens.
    for (let i = 0; i < 30; i++) {
      expect(await validateApiCredential(env.AQUILLA_PG, "aqk_" + "0".repeat(40), attackerIp)).toBeNull()
    }
    // The budget is now spent — even a genuinely valid token from that IP is
    // rejected without a DB lookup, since the whole point is to stop the flood
    // regardless of whether any individual guess would have succeeded.
    expect(await validateApiCredential(env.AQUILLA_PG, body.token, attackerIp)).toBeNull()

    // A different source IP was never recorded against and isn't throttled.
    expect(await validateApiCredential(env.AQUILLA_PG, body.token, "198.51.100.9")).not.toBeNull()

    // Callers that don't pass an IP (e.g. legacy call sites) skip throttling
    // entirely rather than sharing one global bucket.
    expect(await validateApiCredential(env.AQUILLA_PG, body.token)).not.toBeNull()
  })

  it("never throttles repeated attempts with the correct token", async () => {
    await seedUser(1, "alice")
    const body = (await (await mint("alice", { name: "t", mode: "ask" })).json()) as CreateResponse
    const ip = "203.0.113.8"
    for (let i = 0; i < 40; i++) {
      expect(await validateApiCredential(env.AQUILLA_PG, body.token, ip)).not.toBeNull()
    }
  })

  it("rejects an expired credential", async () => {
    await seedUser(1, "alice")
    const body = (await (await mint("alice", { name: "t", mode: "ask" })).json()) as CreateResponse
    // Backdate expiry to the past.
    await env.AQUILLA_PG.prepare(
      "UPDATE api_credentials SET expires_at = now() - interval '1 hour' WHERE id = ?",
    )
      .bind(body.credential.id)
      .run()
    expect(await validateApiCredential(env.AQUILLA_PG, body.token)).toBeNull()
  })

  it("rejects a revoked credential (and revoke is idempotent)", async () => {
    await seedUser(1, "alice")
    const body = (await (await mint("alice", { name: "t", mode: "ask" })).json()) as CreateResponse

    const del1 = await app.request(
      `/api/v2/credentials/${body.credential.id}`,
      { method: "DELETE", headers: authHeader(await jwtFor("alice")) },
      env,
    )
    expect(del1.status).toBe(200)
    expect(await validateApiCredential(env.AQUILLA_PG, body.token)).toBeNull()

    // Repeat revoke — still 200, revoked_at unchanged.
    const before = await env.AQUILLA_PG.prepare(
      "SELECT revoked_at FROM api_credentials WHERE id = ?",
    ).bind(body.credential.id).first<{ revoked_at: string }>()
    const del2 = await app.request(
      `/api/v2/credentials/${body.credential.id}`,
      { method: "DELETE", headers: authHeader(await jwtFor("alice")) },
      env,
    )
    expect(del2.status).toBe(200)
    const after = await env.AQUILLA_PG.prepare(
      "SELECT revoked_at FROM api_credentials WHERE id = ?",
    ).bind(body.credential.id).first<{ revoked_at: string }>()
    expect(String(after?.revoked_at)).toBe(String(before?.revoked_at))
  })

  it("lets a maintainer mint an act credential scoped to their project", async () => {
    await seedUser(1, "alice")
    await seedUser(2, "owner")
    await seedProject("proj-1", 2)
    await grantProjectRole("proj-1", 1, 600, 2) // MAINTAINER
    const res = await mint("alice", { name: "act token", mode: "act", projectId: "proj-1" })
    expect(res.status).toBe(201)
    const body = (await res.json()) as CreateResponse
    expect(body.credential.mode).toBe("act")
    expect(body.credential.projectId).toBe("proj-1")

    const ctx = await validateApiCredential(env.AQUILLA_PG, body.token)
    expect(ctx?.mode).toBe("act")
    expect(ctx?.projectId).toBe("proj-1")
  })

  it("lets a contributor mint an ask credential but not an act one", async () => {
    await seedUser(1, "alice")
    await seedUser(2, "owner")
    await seedProject("proj-1", 2)
    await grantProjectRole("proj-1", 1, 400, 2) // CONTRIBUTOR

    const ask = await mint("alice", { name: "ask", mode: "ask", projectId: "proj-1" })
    expect(ask.status).toBe(201)

    const act = await mint("alice", { name: "act", mode: "act", projectId: "proj-1" })
    expect(act.status).toBe(403)
    expect(((await act.json()) as { error: string }).error).toBe("scope_denied")
  })

  it("forbids scoping a credential to a project the caller is not a member of", async () => {
    await seedUser(1, "alice")
    await seedUser(2, "owner")
    await seedProject("proj-1", 2) // alice has no membership
    const res = await mint("alice", { name: "t", mode: "ask", projectId: "proj-1" })
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: string }).error).toBe("scope_denied")
  })

  it("requires a scope for act-mode credentials", async () => {
    await seedUser(1, "alice")
    const res = await mint("alice", { name: "t", mode: "act" })
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: string }).error).toBe("scope_denied")
  })

  // [Pen test] API security & data exposure (2026-08-13): guards the
  // credential_mint throttle in utils/rate-limit.ts.
  it("throttles a caller minting more than the per-user limit", async () => {
    await seedUser(1, "alice")
    for (let i = 0; i < CREDENTIAL_MINT_MAX_PER_USER; i++) {
      const res = await mint("alice", { name: `t${i}`, mode: "ask" })
      expect(res.status).toBe(201)
    }
    const throttled = await mint("alice", { name: "one-too-many", mode: "ask" })
    expect(throttled.status).toBe(429)
    expect(((await throttled.json()) as { error: string }).error).toBe("rate_limited")
  })

  it("does not let one user's minting throttle a different user", async () => {
    await seedUser(1, "alice")
    await seedUser(2, "bob")
    for (let i = 0; i < CREDENTIAL_MINT_MAX_PER_USER; i++) {
      expect((await mint("alice", { name: `t${i}`, mode: "ask" })).status).toBe(201)
    }
    expect((await mint("alice", { name: "throttled", mode: "ask" })).status).toBe(429)
    expect((await mint("bob", { name: "still-fine", mode: "ask" })).status).toBe(201)
  })
})

describe("GET /api/v2/credentials", () => {
  it("lists the caller's credentials and never exposes hashes", async () => {
    await seedUser(1, "alice")
    await mint("alice", { name: "one", mode: "ask" })
    await mint("alice", { name: "two", mode: "ask" })

    const res = await app.request(
      "/api/v2/credentials",
      { headers: authHeader(await jwtFor("alice")) },
      env,
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { credentials: Record<string, unknown>[] }
    expect(body).toMatchObject({ serverTime: expect.any(Number) })
    expect(body.credentials).toHaveLength(2)
    for (const cred of body.credentials) {
      expect(cred).not.toHaveProperty("token_hash")
      expect(cred).not.toHaveProperty("tokenHash")
      expect(cred).toHaveProperty("tokenPrefix")
    }
  })

  it("does not list another user's credentials", async () => {
    await seedUser(1, "alice")
    await seedUser(2, "bob")
    await mint("alice", { name: "alice-token", mode: "ask" })

    const res = await app.request(
      "/api/v2/credentials",
      { headers: authHeader(await jwtFor("bob")) },
      env,
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { credentials: unknown[] }
    expect(body.credentials).toHaveLength(0)
  })
})

describe("DELETE /api/v2/credentials/:id", () => {
  it("404s a non-owner's revoke attempt the same as an unknown id (no existence oracle)", async () => {
    await seedUser(1, "alice")
    await seedUser(2, "bob")
    const body = (await (await mint("alice", { name: "t", mode: "ask" })).json()) as CreateResponse

    const forbidden = await app.request(
      `/api/v2/credentials/${body.credential.id}`,
      { method: "DELETE", headers: authHeader(await jwtFor("bob")) },
      env,
    )
    // [Pen test] Auth & session mgmt (2026-08-24): must be indistinguishable
    // from the "no such id" case below, or the status code itself leaks
    // whether a given credential id exists.
    expect(forbidden.status).toBe(404)
    // Still valid — not revoked by the failed attempt.
    expect(await validateApiCredential(env.AQUILLA_PG, body.token)).not.toBeNull()

    const missing = await app.request(
      `/api/v2/credentials/${crypto.randomUUID()}`,
      { method: "DELETE", headers: authHeader(await jwtFor("alice")) },
      env,
    )
    expect(missing.status).toBe(404)
  })

  // AQU-1180 — the `pii` flag decides whether an agent token can see the names
  // of everyone who has edited the project. That is a decision about other
  // people's safety, so it is off by default and an owner's call to turn on.
  describe("pii flag (AQU-1180)", () => {
    it("defaults to off when the field is omitted", async () => {
      await seedUser(1, "alice")
      const body = (await (await mint("alice", { name: "t", mode: "ask" })).json()) as CreateResponse
      const ctx = await validateApiCredential(env.AQUILLA_PG, body.token)
      expect(ctx?.pii).toBe(false)
    })

    it("lets an owner mint a pii credential scoped to their project", async () => {
      await seedUser(1, "alice")
      await seedProject("proj-1", 1)
      await grantProjectRole("proj-1", 1, 700, 1) // OWNER
      const res = await mint("alice", {
        name: "pii token",
        mode: "ask",
        projectId: "proj-1",
        pii: true,
      })
      expect(res.status).toBe(201)
      const body = (await res.json()) as CreateResponse
      const ctx = await validateApiCredential(env.AQUILLA_PG, body.token)
      expect(ctx?.pii).toBe(true)
    })

    it("denies a non-owner (maintainer) minting pii: on", async () => {
      await seedUser(1, "alice")
      await seedUser(2, "owner")
      await seedProject("proj-1", 2)
      await grantProjectRole("proj-1", 1, 600, 2) // MAINTAINER — write access, not ownership
      const res = await mint("alice", {
        name: "pii token",
        mode: "ask",
        projectId: "proj-1",
        pii: true,
      })
      expect(res.status).toBe(403)
      expect((await res.json()) as { error: string }).toMatchObject({ error: "permission_denied" })
    })

    it("denies pii: on for an unscoped credential — there is no owner to decide", async () => {
      await seedUser(1, "alice")
      const res = await mint("alice", { name: "pii token", mode: "ask", pii: true })
      expect(res.status).toBe(403)
      expect((await res.json()) as { error: string }).toMatchObject({ error: "permission_denied" })
    })

    it("a maintainer can still mint a normal (scrubbed) credential", async () => {
      await seedUser(1, "alice")
      await seedUser(2, "owner")
      await seedProject("proj-1", 2)
      await grantProjectRole("proj-1", 1, 600, 2)
      const res = await mint("alice", { name: "t", mode: "act", projectId: "proj-1", pii: false })
      expect(res.status).toBe(201)
      const body = (await res.json()) as CreateResponse
      expect((await validateApiCredential(env.AQUILLA_PG, body.token))?.pii).toBe(false)
    })
  })

  /**
   * AQU-1242 — the access ceiling.
   *
   * The regression these guard is not "a field round-trips": it is that the
   * whole read-only feature is only as good as what `validateApiCredential`
   * reports, because every enforcement point in sync-worker branches on that one
   * value. A token minted `read` that validates back as `write` is not a cosmetic
   * bug — it is a token the partner believes cannot touch their translations,
   * silently able to.
   */
  describe("access ceiling (AQU-1242)", () => {
    it("mints a read-only credential that validates back as read-only", async () => {
      await seedUser(1, "alice")
      const res = await mint("alice", { name: "reporting agent", mode: "ask", access: "read" })
      expect(res.status).toBe(201)
      const body = (await res.json()) as CreateResponse
      expect(body.credential.access).toBe("read")

      const ctx = await validateApiCredential(env.AQUILLA_PG, body.token)
      expect(ctx?.access).toBe("read")
    })

    it("omitting access mints a read-write credential — every existing caller is unchanged", async () => {
      await seedUser(1, "alice")
      const res = await mint("alice", { name: "legacy caller", mode: "ask" })
      expect(res.status).toBe(201)
      const body = (await res.json()) as CreateResponse
      expect(body.credential.access).toBe("write")
      expect((await validateApiCredential(env.AQUILLA_PG, body.token))?.access).toBe("write")
    })

    it("rejects read-only + act mode rather than silently picking one", async () => {
      await seedUser(1, "alice")
      await seedUser(2, "owner")
      await seedProject("proj-1", 2)
      await grantProjectRole("proj-1", 1, 600, 2)
      const res = await mint("alice", {
        name: "contradiction",
        mode: "act",
        access: "read",
        projectId: "proj-1",
      })
      expect(res.status).toBe(400)
      expect((await res.json()) as { error: string }).toMatchObject({ error: "validation_failed" })

      // Nothing was minted — a rejected request must not leave a token behind.
      const rows = await env.AQUILLA_PG.prepare("SELECT id FROM api_credentials").all()
      expect(rows.results ?? []).toHaveLength(0)
    })

    it("reports access in the list so a human auditing their tokens can see which can write", async () => {
      await seedUser(1, "alice")
      await mint("alice", { name: "ro", mode: "ask", access: "read" })
      await mint("alice", { name: "rw", mode: "ask", access: "write" })

      const res = await app.request(
        "/api/v2/credentials",
        { headers: authHeader(await jwtFor("alice")) },
        env,
      )
      expect(res.status).toBe(200)
      const { credentials } = (await res.json()) as { credentials: CreateResponse["credential"][] }
      expect(
        Object.fromEntries(credentials.map((c) => [c.name, c.access])),
      ).toEqual({ ro: "read", rw: "write" })
    })

    it("a read-only credential still carries its scope and pii decisions", async () => {
      await seedUser(1, "alice")
      await seedUser(2, "owner")
      await seedProject("proj-1", 2, null)
      await grantProjectRole("proj-1", 1, 800, 2) // owner-level on the project
      const res = await mint("alice", {
        name: "read-only auditor",
        mode: "ask",
        access: "read",
        projectId: "proj-1",
        pii: true,
      })
      expect(res.status).toBe(201)
      const body = (await res.json()) as CreateResponse
      const ctx = await validateApiCredential(env.AQUILLA_PG, body.token)
      // Access is orthogonal to both: reading real names and reading only are
      // different questions, and narrowing one must not quietly reset the other.
      expect(ctx).toMatchObject({ access: "read", projectId: "proj-1", pii: true })
    })
  })
})

describe("credential scope: platform admin needs elevation (OPS-44)", () => {
  // A PAT outlives the session that minted it, so minting one on bare
  // platform-admin authority yields a PERMANENT cross-tenant credential that
  // no later elevation check can reach. "root" is the test ADMIN_EMAILS entry
  // (pg-test-env) and holds no grant on anything seeded here.
  beforeEach(async () => {
    await seedUser(1, "alice")
    await seedUser(7, "root")
    await env.AQUILLA_PG.prepare(
      "INSERT INTO organizations (id, name, owner_user_id) VALUES (50, 'Tenant', 1)",
    ).run()
    await env.AQUILLA_PG.prepare(
      "INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (50, 1, 700, 1)",
    ).run()
    await seedProject("tenant-proj", 1, 50)
    env.ADMIN_REQUIRE_ELEVATION = "true"
  })

  afterEach(() => {
    env.ADMIN_REQUIRE_ELEVATION = undefined
  })

  const elevate = async (jwt: string) => {
    const req = await app.request("/api/v2/admin/elevation/request", { method: "POST", headers: authHeader(jwt) }, env)
    const { devCode } = (await req.json()) as { devCode?: string }
    const res = await app.request(
      "/api/v2/admin/elevation/verify",
      { method: "POST", headers: authHeader(jwt), body: JSON.stringify({ code: devCode }) },
      env,
    )
    expect(res.status).toBe(200)
  }

  it("un-elevated admin cannot scope a credential to a foreign project", async () => {
    const res = await mint("root", { name: "k", mode: "ask", projectId: "tenant-proj" })
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: string }).error).toBe("scope_denied")
  })

  it("un-elevated admin cannot scope a credential to a foreign org", async () => {
    const res = await mint("root", { name: "k", mode: "ask", orgId: "50" })
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: string }).error).toBe("scope_denied")
  })

  it("un-elevated admin cannot mint an ACT credential on a foreign project", async () => {
    const res = await mint("root", { name: "k", mode: "act", projectId: "tenant-proj" })
    expect(res.status).toBe(403)
  })

  it("un-elevated admin cannot mint a PII credential on a foreign project", async () => {
    const res = await mint("root", { name: "k", mode: "ask", projectId: "tenant-proj", pii: true })
    expect(res.status).toBe(403)
  })

  it("an elevated admin still can", async () => {
    const jwt = await jwtFor("root")
    await elevate(jwt)
    const res = await app.request(
      "/api/v2/credentials",
      { method: "POST", headers: authHeader(jwt), body: JSON.stringify({ name: "k", mode: "act", projectId: "tenant-proj" }) },
      env,
    )
    expect(res.status).toBe(201)
  })

  it("a genuine member is unaffected while un-elevated", async () => {
    const res = await mint("alice", { name: "k", mode: "act", projectId: "tenant-proj" })
    expect(res.status).toBe(201)
  })
})

describe("POST /api/v2/credentials — canCreateProjects opt-in", () => {
  beforeEach(async () => {
    await seedUser(1, "alice")
    await seedUser(2, "bob")
    await env.AQUILLA_PG.prepare(
      "INSERT INTO organizations (id, name, owner_user_id) VALUES (60, 'Rosetta Org', 1)",
    ).run()
    await env.AQUILLA_PG.prepare(
      "INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (60, 1, 700, 1)",
    ).run()
    await env.AQUILLA_PG.prepare(
      "INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (60, 2, 600, 1)",
    ).run()
    await seedProject("proj-60", 1, 60)
  })

  it("allows an org OWNER to mint an org-scoped act write credential with canCreateProjects", async () => {
    const res = await mint("alice", {
      name: "rosetta-bot",
      mode: "act",
      access: "write",
      orgId: "60",
      canCreateProjects: true,
    })
    expect(res.status).toBe(201)
    const body = (await res.json()) as { credential: { canCreateProjects: boolean } }
    expect(body.credential.canCreateProjects).toBe(true)

    const listRes = await app.request(
      "/api/v2/credentials",
      { headers: authHeader(await jwtFor("alice")) },
      env,
    )
    const listed = (await listRes.json()) as { credentials: Array<{ name: string; canCreateProjects: boolean }> }
    expect(listed.credentials.find((c) => c.name === "rosetta-bot")?.canCreateProjects).toBe(true)
  })

  it.each([
    ["org maintainer (non-owner)", "bob", { name: "k", mode: "act", orgId: "60", canCreateProjects: true }, 403],
    ["ask-mode token", "alice", { name: "k", mode: "ask", orgId: "60", canCreateProjects: true }, 400],
    ["read-only token", "alice", { name: "k", mode: "ask", access: "read", orgId: "60", canCreateProjects: true }, 400],
    ["project-scoped token", "alice", { name: "k", mode: "act", projectId: "proj-60", canCreateProjects: true }, 403],
  ])("rejects canCreateProjects for %s", async (_label, who, payload, expectedStatus) => {
    const res = await mint(who, payload)
    expect(res.status).toBe(expectedStatus)
  })
})

it("shows only the signed-in user's next active expiry even without a usable email", async () => {
  await seedUser(1, "alice")
  await seedUser(2, "bob")
  const headers = authHeader(await jwtFor("alice"))
  const read = async () => (await app.request("/api/v2/credentials/next-expiry", { headers }, env)).json()
  async function issue(username: string, days: number) {
    const expiresAt = new Date(Date.now() + days * 86400_000).toISOString()
    const response = await mint(username, { name: "integration", mode: "ask", expiresAt })
    expect(response.status).toBe(201)
    return ((await response.json()) as CreateResponse).credential
  }
  await issue("bob", 1)
  await issue("alice", 15)
  await mint("alice", { name: "permanent", mode: "ask" })
  const revoked = await issue("alice", 2)
  await env.AQUILLA_PG.prepare("UPDATE api_credentials SET revoked_at = now() WHERE id = ?").bind(revoked.id).run()
  expect(await read()).toEqual({ next: null })
  await issue("alice", 14)
  await issue("alice", 3)
  await issue("alice", 2)
  expect(await read()).toEqual({ next: null })
  const first = await issue("alice", 7)
  await env.AQUILLA_PG.prepare("UPDATE users SET email = 'invalid' WHERE id = 1").run()
  expect(await read()).toEqual({ next: { id: first.id, days: 7, prefix: first.tokenPrefix, expiresAt: first.expiresAt, remainingMs: expect.any(Number), oauth: false } })
  const sooner = await issue("alice", 1)
  const others = [{ id: first.id, days: 7 }]
  expect(await read()).toMatchObject({ next: { prefix: sooner.tokenPrefix, count: 2, others } })
  const response = await app.request("/api/v2/credentials/dismiss-notices", {
    headers, method: "POST", body: JSON.stringify({ ids: [], upcoming: { id: sooner.id, days: 1, others } }),
  }, env)
  expect(response.status).toBe(200)
  expect(await read()).toEqual({ next: null })
  const unseen = await issue("alice", 1)
  expect(await read()).toEqual({ next: null })
  await env.AQUILLA_PG.prepare("UPDATE token_reminder_state SET dismissed_at = now() - interval '25 hours'").run()
  expect(await read()).toEqual({ next: { id: unseen.id, days: 1, prefix: unseen.tokenPrefix, expiresAt: unseen.expiresAt, remainingMs: expect.any(Number), oauth: false } })
})

it("directs seven-day reminders to the contributor who owns the token, not the project owner or other members", async () => {
  await seedUser(1, "contributor")
  await seedUser(2, "projectowner")
  await seedUser(3, "viewer")
  await seedProject("shared", 2)
  await grantProjectRole("shared", 1, 400, 2)
  await grantProjectRole("shared", 3, 100, 2)
  await env.AQUILLA_PG.prepare(
    "UPDATE users SET email = username || '@aquilla.app', email_verified_at = now()",
  ).run()
  const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString()
  const res = await mint("contributor", { name: "review", mode: "ask", projectId: "shared", expiresAt })
  expect(res.status).toBe(201)
  const { credential } = (await res.json()) as CreateResponse

  const send = vi.fn(async () => ({ messageId: "mock" }))
  await sendTokenExpiryReminders({ ...env, ENVIRONMENT: "production", WRANGLER_LOCAL: "0", EMAIL: { send } })
  expect(send).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: ["contributor@aquilla.app"] }))

  async function reminder(username: string) {
    const response = await app.request("/api/v2/credentials/next-expiry", {
      headers: authHeader(await jwtFor(username)),
    }, env)
    expect(response.status).toBe(200)
    return response.json()
  }
  expect(await reminder("projectowner")).toEqual({ next: null })
  expect(await reminder("viewer")).toEqual({ next: null })
  expect(await reminder("contributor")).toMatchObject({ next: { prefix: credential.tokenPrefix } })
})

it("keeps expiry notices owner-only and resurfaces dismissed notices on actual failed use, at most daily", async () => {
  await seedUser(1, "owner")
  await seedUser(2, "other")
  const expiresAt = new Date(Date.now() + 86400_000).toISOString()
  const { token, credential } = await (await mint("owner", { name: "private", mode: "ask", expiresAt })).json() as CreateResponse
  const db = env.AQUILLA_PG
  const request = async (who: string, path: string, body?: unknown) => app.request(
    "/api/v2/credentials/" + path, { headers: authHeader(await jwtFor(who)),
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) }, env,
  )
  const read = async (who = "owner") => (await request(who, "next-expiry")).json()
  const dismiss = (who = "owner") => request(who, "dismiss-notices", { ids: [credential.id] })
  const acknowledged = { acknowledged: true }
  expect((await request("other", credential.id + "/acknowledgement", acknowledged)).status).toBe(404)
  expect((await request("owner", credential.id + "/acknowledgement", acknowledged)).status).toBe(200)
  expect(await read()).toEqual({ next: null })
  await db.prepare("UPDATE api_credentials SET expires_at = now() - interval '1 hour'").run()
  await dismiss("other")
  expect(await read("other")).toEqual({ next: null })
  expect(await read()).toEqual({ next: null, expired: [
    { id: credential.id, prefix: credential.tokenPrefix, oauth: false, retried: false },
  ] })
  expect((await dismiss()).status).toBe(200)
  expect(await read()).toEqual({ next: null })
  expect(await validateApiCredential(db, token)).toBeNull()
  expect(await read()).toEqual({ next: null })
  await db.prepare("UPDATE token_reminder_state SET dismissed_at = now() - interval '25 hours'").run()
  const reopened = await read() as { expired: { failureVersion: string }[] }
  expect(reopened).toMatchObject({ expired: [{ retried: true, failureVersion: expect.any(String) }] })
  await request("owner", "dismiss-notices", {
    ids: [credential.id], failureVersions: { [credential.id]: reopened.expired[0].failureVersion },
  })
  expect(await validateApiCredential(db, token)).toBeNull()
  expect(await read()).toEqual({ next: null })
  await db.prepare("UPDATE api_credentials SET expiry_failed_at = now() - interval '25 hours'").run()
  expect(await validateApiCredential(db, token)).toBeNull()
  expect(await read()).toEqual({ next: null })
  await db.prepare("UPDATE token_reminder_state SET dismissed_at = now() - interval '25 hours'").run()
  expect(await read()).toMatchObject({ expired: [{ retried: true }] })
  await db.prepare("UPDATE api_credentials SET revoked_at = now()").run()
  expect(await validateApiCredential(db, token)).toBeNull()
  expect(await read()).toEqual({ next: null })
})

it("does not let a stale tab dismiss a newer failed-use notice", async () => {
  await seedUser(1, "alice")
  const expiresAt = new Date(Date.now() + 60_000).toISOString()
  const { credential, token } = await (await mint("alice", { name: "private", mode: "ask", expiresAt })).json() as CreateResponse
  const headers = authHeader(await jwtFor("alice"))
  const db = env.AQUILLA_PG
  await db.prepare("UPDATE api_credentials SET expires_at = now() - interval '1 hour'").run()
  const read = async () => (await app.request("/api/v2/credentials/next-expiry", { headers }, env)).json()
  const dismiss = () => app.request("/api/v2/credentials/dismiss-notices", {
    headers, method: "POST", body: JSON.stringify({ ids: [credential.id] }),
  }, env)
  await dismiss()
  await db.prepare("UPDATE token_reminder_state SET dismissed_at = now() - interval '25 hours'").run()
  expect(await validateApiCredential(db, token)).toBeNull()
  expect(await read()).toMatchObject({ expired: [{ retried: true }] })
  await dismiss()
  expect(await read()).toMatchObject({ expired: [{ retried: true }] })
})

it("uses one database snapshot for both sides of the expiry deadline", async () => {
  await seedUser(1, "alice")
  async function issue(name: string) {
    const expiresAt = new Date(Date.now() + 60_000).toISOString()
    return ((await (await mint("alice", { name, mode: "ask", expiresAt })).json()) as CreateResponse).credential
  }
  const older = await issue("expired")
  const upcoming = await issue("upcoming")
  const headers = authHeader(await jwtFor("alice"))
  const db = env.AQUILLA_PG
  await db.prepare("UPDATE api_credentials SET expires_at = now() - interval '1 second' WHERE id = ?").bind(older.id).run()
  // Two statements can see the same credential before and after its deadline.
  const spy = vi.spyOn(db, "prepare")
  try {
    const result = await (await app.request("/api/v2/credentials/next-expiry", { headers }, env)).json()
    expect(result).toEqual({
      next: { id: upcoming.id, days: 1, prefix: upcoming.tokenPrefix, expiresAt: upcoming.expiresAt, remainingMs: expect.any(Number), oauth: false },
      expired: [{ id: older.id, prefix: older.tokenPrefix, oauth: false, retried: false }],
    })
    expect(spy.mock.calls.filter(([sql]) => sql.includes("FROM api_credentials"))).toHaveLength(1)
  } finally {
    spy.mockRestore()
  }
})

it.each(["expired", "revoked", "next milestone"])("ignores an outdated advance dismissal after a token change (%s)", async change => {
  await seedUser(1, "alice")
  const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString()
  const { credential } = await (await mint("alice", { name: "old", mode: "ask", expiresAt })).json() as CreateResponse
  const headers = authHeader(await jwtFor("alice"))
  const read = async () => (await app.request("/api/v2/credentials/next-expiry", { headers }, env)).json()
  expect(await read()).toMatchObject({ next: { prefix: credential.tokenPrefix } })
  const db = env.AQUILLA_PG
  if (change === "expired") await db.prepare("UPDATE api_credentials SET expires_at = now() - interval '1 minute'").run()
  if (change === "next milestone") await db.prepare("UPDATE api_credentials SET expires_at = now() + interval '12 hours'").run()
  if (change === "revoked") await db.prepare("UPDATE api_credentials SET revoked_at = now()").run()
  await mint("alice", { name: "new", mode: "ask", expiresAt })
  const current = await read() as { next: { remainingMs: number } }
  expect(current.next.remainingMs).toBeGreaterThan(0)
  const response = await app.request("/api/v2/credentials/dismiss-notices", {
    headers, method: "POST", body: JSON.stringify({ ids: [], upcoming: { id: credential.id, days: 7 } }),
  }, env)
  expect(response.status).toBe(200)
  const after = await read() as typeof current
  expect(after.next.remainingMs).toBeLessThanOrEqual(current.next.remainingMs)
  expect(after).toEqual({ ...current, next: { ...current.next, remainingMs: expect.any(Number) } })
})

it("keeps a missed seven-day banner available between milestones without adding email or repeating a dismissal", async () => {
  await seedUser(1, "alice")
  const headers = authHeader(await jwtFor("alice"))
  const read = async () => (await app.request("/api/v2/credentials/next-expiry", { headers }, env)).json()
  const db = env.AQUILLA_PG
  const expiresAt = new Date(Date.now() + 4 * 86400_000).toISOString()
  const { credential } = await (await mint("alice", { name: "integration", mode: "ask", expiresAt })).json() as CreateResponse
  await db.prepare("UPDATE api_credentials SET created_at = now() - interval '86 days'").run()
  await db.prepare("UPDATE users SET email_verified_at = NULL").run()
  expect(await read()).toMatchObject({ next: { id: credential.id, days: 7, expiresAt } })
  await db.prepare("UPDATE users SET email = 'owner@aquilla.app', email_verified_at = now()").run()
  const send = vi.fn(async () => ({ messageId: "mock" }))
  await sendTokenExpiryReminders({ ...env, ENVIRONMENT: "production", WRANGLER_LOCAL: "0", EMAIL: { send } })
  expect(send).not.toHaveBeenCalled()
  const response = await app.request("/api/v2/credentials/dismiss-notices", {
    headers, method: "POST", body: JSON.stringify({ ids: [], upcoming: { id: credential.id, days: 7 } }),
  }, env)
  expect(response.status).toBe(200)
  expect(await read()).toEqual({ next: null })
  await db.prepare("UPDATE token_reminder_state SET dismissed_at = now() - interval '25 hours'").run()
  expect(await read()).toEqual({ next: null })
  await db.prepare("UPDATE api_credentials SET expires_at = now() + interval '12 hours'").run()
  expect(await read()).toMatchObject({ next: { id: credential.id, days: 1 } })
})

it("does not dismiss an unseen deadline or let another tab replay yesterday's dismissal", async () => {
  await seedUser(1, "alice")
  const db = env.AQUILLA_PG
  const headers = authHeader(await jwtFor("alice"))
  const read = async () => (await app.request("/api/v2/credentials/next-expiry", { headers }, env)).json()
  async function issue(name: string) {
    const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString()
    return (await (await mint("alice", { name, mode: "ask", expiresAt })).json() as CreateResponse).credential
  }
  const first = await issue("first")
  expect(await read()).toMatchObject({ next: { id: first.id } })
  const later = await issue("later")
  const dismiss = () => app.request("/api/v2/credentials/dismiss-notices", {
    headers, method: "POST", body: JSON.stringify({ ids: [], upcoming: { id: first.id, days: 7 } }),
  }, env)
  expect((await dismiss()).status).toBe(200)
  expect(await read()).toEqual({ next: null })
  await db.prepare("UPDATE token_reminder_state SET dismissed_at = now() - interval '25 hours'").run()
  await db.prepare("UPDATE api_credentials SET created_at = now() - interval '85 days', expires_at = now() + interval '5 days'").run()
  expect(await read()).toMatchObject({ next: { id: later.id } })
  expect((await dismiss()).status).toBe(200)
  expect(await read()).toMatchObject({ next: { id: later.id } })
})

it.each([30, 90])("uses the selected %i day preset even when a client's clock is wrong", async days => {
  await seedUser(1, "alice")
  const response = await mint("alice", {
    name: "replacement", mode: "ask", lifetimeDays: days,
    expiresAt: new Date(Date.now() + (days + 10) * 86400_000).toISOString(),
  })
  expect(response.status).toBe(201)
  const { credential } = await response.json() as CreateResponse
  expect(Math.abs(Date.parse(credential.expiresAt!) - Date.parse(credential.createdAt) - days * 86400_000)).toBeLessThan(1000)
})

it("rejects an unknown lifetime instead of creating a permanent token", async () => {
  await seedUser(1, "alice")
  expect((await mint("alice", { name: "replacement", mode: "ask", lifetimeDays: 0 })).status).toBe(400)
})

it("matches the owner banner and digest to each credential's lifecycle and delivery history", async () => {
  await seedUser(1, "matrix")
  const db = env.AQUILLA_PG
  await db.prepare("UPDATE users SET email = 'matrix+owner@aquilla.app', email_verified_at = now() WHERE id = 1").run()
  // Hours from now, advance milestone visible in the app, email due this sweep.
  const windows = [
    [null, null, null], [169, null, null], [167, 7, 7], [145, 7, 7],
    [143, 7, null], [25, 7, null], [23, 1, 1], [1, 1, 1],
    [-1, null, 0], [-23, null, 0], [-25, null, null],
  ] as const
  const cases = []
  const upcoming: string[] = [], expired: string[] = [], mailed: string[] = []
  for (const [hours, advance, due] of windows) {
    for (const state of ["active", "revoked", "acknowledged", "dismiss7", "dismiss1", "dismissExpired"]) {
      for (const previous of [null, 7, 1, 0]) {
        const id = crypto.randomUUID()
        const prefix: string = "aqk_" + String(cases.length).padStart(4, "0")
        cases.push({ id, hours, state, previous, prefix })
        if (state === "revoked") continue
        if (hours !== null && hours < 0 && state !== "dismissExpired") expired.push(id)
        if (advance && state !== "acknowledged" && state !== "dismiss" + advance) upcoming.push(id)
        if (due !== null && (previous === null || previous > due) &&
            (due === 0 || state !== "acknowledged")) mailed.push(prefix)
      }
    }
  }
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,created_at,
      expires_at,revoked_at,acknowledged_at,advance_dismissed_days,expiry_dismissed_at,reminder_days)
    SELECT id,'1','fixture',prefix,prefix,'ask',now() - interval '80 days',now() + hours * interval '1 hour',
      CASE WHEN state = 'revoked' THEN now() END, CASE WHEN state = 'acknowledged' THEN now() END,
      CASE state WHEN 'dismiss7' THEN 7 WHEN 'dismiss1' THEN 1 END,
      CASE WHEN state = 'dismissExpired' THEN now() END,previous
    FROM jsonb_to_recordset(?::text::jsonb) AS sample(id uuid, hours int, state text, previous int, prefix text)`)
    .bind(JSON.stringify(cases)).run()
  const headers = authHeader(await jwtFor("matrix"))
  const response = await app.request("/api/v2/credentials/next-expiry", { headers }, env)
  const result = await response.json() as { next: { id: string; others: { id: string }[] }; expired: { id: string }[] }
  expect([result.next.id, ...result.next.others.map(item => item.id)].sort()).toEqual(upcoming.sort())
  expect(result.expired.map(item => item.id).sort()).toEqual(expired.sort())
  const send = vi.fn(async (_message: { text?: string }) => ({ messageId: "mock" }))
  await sendTokenExpiryReminders({ ...env, ENVIRONMENT: "production", WRANGLER_LOCAL: "0", EMAIL: { send } })
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0][0].text?.match(/aqk_\d{4}/g)?.sort()).toEqual(mailed.sort())
})
