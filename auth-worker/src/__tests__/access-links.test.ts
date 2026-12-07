// AQU-626: per-user deep link + PIN (fresh-browser / diode-zone flow).
import { env } from "cloudflare:test"
import { describe, it, expect } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"

// Decode a JWT payload without verifying (env uses HS256 / frontier-test-secret).
function jwtSub(token: string): string {
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString())
  return payload.sub as string
}

async function seedProjectWithCreator(
  projectId: string,
  creatorId: number,
  creator: string,
  options?: { grantOwner?: boolean },
) {
  await seedUser(creatorId, creator)
  await env.AQUILLA_PG.prepare(
    "INSERT INTO projects (id, name, org_id, created_by) VALUES (?, ?, NULL, ?)",
  )
    .bind(projectId, "Test", creatorId)
    .run()
  // AQU-2357: creation writes this Owner row. created_by is history and
  // grants nothing, so a fixture that stops at the project row has no access.
  // The footprint test opts out: created_by still marks an account that has
  // created a project, and that mark is not a role.
  if (options?.grantOwner === false) return
  await env.AQUILLA_PG.prepare(
    "INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES (?, ?, 700, ?)",
  )
    .bind(projectId, creatorId, creatorId)
    .run()
}

async function mintLink(
  projectId: string,
  creator: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return app.request(
    "/api/v2/access-links",
    { method: "POST", headers: authHeader(await jwtFor(creator)), body: JSON.stringify(body) },
    env,
  )
}

async function redeem(token: string, pin: string): Promise<Response> {
  return app.request(
    `/api/v2/access-links/${token}/redeem`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }) },
    env,
  )
}

describe("POST /api/v2/access-links (mint)", () => {
  it("mints a per-user link, caps role at contributor, and ensures membership", async () => {
    await seedProjectWithCreator("proj-1", 1, "alice")
    await seedUser(2, "translator")

    const res = await mintLink("proj-1", "alice", {
      projectId: "proj-1",
      userId: 2,
      pin: "4821",
      roleLevel: 700, // request owner; must be capped to contributor
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { token: string; projectId: string; userId: number; role: number }
    expect(body.projectId).toBe("proj-1")
    expect(body.userId).toBe(2)
    expect(body.role).toBe(400)
    expect(body.token.length).toBeGreaterThan(16)

    // PIN is stored hashed (scrypt), never in plaintext.
    const row = await env.AQUILLA_PG.prepare(
      "SELECT pin_hash FROM project_access_links WHERE token = ?",
    )
      .bind(body.token)
      .first<{ pin_hash: string }>()
    expect(row?.pin_hash.startsWith("scrypt:")).toBe(true)
    // Asserted on the hash's own three sections, NOT with
    // `expect(pin_hash).not.toContain("4821")`, which is what this line was
    // until the OPSEC pass of 2026-12-07 caught it failing at random in a
    // full `auth-worker` run. The digest is 128 random hex characters, so a
    // four-digit PIN turns up somewhere inside it about once in 520 runs
    // (~125 positions x 16^-4) — a real flake in a required shard, and the
    // assertion proved nothing either way: a hash legitimately contains
    // arbitrary digit runs, and one containing none would still be a hash.
    // The property worth pinning is that nothing stored IS the PIN.
    const [scheme, salt, digest] = (row?.pin_hash ?? "").split("$")
    expect(scheme?.startsWith("scrypt:")).toBe(true)
    expect(salt).toBeTruthy()
    expect(digest).toMatch(/^[0-9a-f]{128}$/)
    expect([row?.pin_hash, scheme, salt, digest]).not.toContain("4821")

    // Membership was ensured for the bound account so it can read on arrival.
    const member = await env.AQUILLA_PG.prepare(
      "SELECT role_level FROM project_members WHERE project_id = 'proj-1' AND user_id = 2",
    ).first<{ role_level: number }>()
    expect(member?.role_level).toBe(400)
  })

  it("rejects a caller without project_lead+ with 403", async () => {
    await seedProjectWithCreator("proj-1", 99, "creator")
    await seedUser(2, "bob")
    await env.AQUILLA_PG.prepare(
      "INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ('proj-1', 2, 400, 99)",
    ).run()
    await seedUser(3, "translator")

    const res = await mintLink("proj-1", "bob", { projectId: "proj-1", userId: 3, pin: "1234" })
    expect(res.status).toBe(403)
  })

  it("404s when the target user does not exist", async () => {
    await seedProjectWithCreator("proj-1", 1, "alice")
    const res = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 4242, pin: "1234" })
    expect(res.status).toBe(404)
  })

  it("404s when the project does not exist", async () => {
    await seedUser(1, "alice")
    await seedUser(2, "translator")
    const res = await mintLink("nope", "alice", { projectId: "nope", userId: 2, pin: "1234" })
    expect(res.status).toBe(404)
  })

  it("rejects a non-numeric or too-short PIN with 400", async () => {
    await seedProjectWithCreator("proj-1", 1, "alice")
    await seedUser(2, "translator")
    const bad = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 2, pin: "abc" })
    expect(bad.status).toBe(400)
    const short = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 2, pin: "12" })
    expect(short.status).toBe(400)
  })

  // [Pen test] Authorization & access control (2026-09-08): redemption mints a
  // full, unscoped login session for the bound account (see the "mints a
  // session..." test below) — so minting must not let a project_lead+ caller
  // pick an arbitrary EXISTING account. Every user clears project_lead+ on
  // their own personal project, so without this check any user could target
  // any other user's real account and redeem a login as them.
  it("rejects targeting an existing account that already has access elsewhere (account-takeover IDOR)", async () => {
    await seedProjectWithCreator("proj-1", 1, "alice")
    // "victim" is an established user with their own, unrelated project —
    // NOT a pre-provisioned translator account for proj-1.
    await seedUser(2, "victim")
    await env.AQUILLA_PG.prepare(
      "INSERT INTO projects (id, name, org_id, created_by) VALUES ('victim-proj', 'Victim project', NULL, 2)",
    ).run()
    await env.AQUILLA_PG.prepare(
      "INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ('victim-proj', 2, 700, 2)",
    ).run()

    const res = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 2, pin: "4821" })
    expect(res.status).toBe(403)

    // Confirm no membership was granted and no link was created for the attack.
    const member = await env.AQUILLA_PG.prepare(
      "SELECT 1 FROM project_members WHERE project_id = 'proj-1' AND user_id = 2",
    ).first()
    expect(member).toBeNull()
  })

  // [Pen test] 2026-11-16: power that leaves no membership row. Each of these
  // accounts passed the footprint check as "fresh", so any user could mint a
  // link for it from their own project and redeem a full sign-in as it.
  it("rejects a platform admin target, who needs no membership row to hold power", async () => {
    await seedProjectWithCreator("proj-1", 1, "alice")
    await seedUser(2, "operator")
    await env.AQUILLA_PG.prepare("INSERT INTO platform_admins (email) VALUES ('operator@example.com')").run()

    const res = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 2, pin: "4821" })
    expect(res.status).toBe(403)
    const links = await env.AQUILLA_PG.prepare("SELECT 1 FROM project_access_links").all()
    expect(links.results.length).toBe(0)
  })

  it("rejects a target who owns another project through the creator fallback alone", async () => {
    await seedProjectWithCreator("proj-1", 1, "alice")
    // No Owner row. created_by grants bob nothing, and it is still a
    // footprint: this account created a project, so it is not a fresh translator.
    await seedProjectWithCreator("proj-theirs", 2, "bob", { grantOwner: false })

    const res = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 2, pin: "4821" })
    expect(res.status).toBe(403)
  })

  it("rejects a target who sits in a team", async () => {
    await seedProjectWithCreator("proj-1", 1, "alice")
    await seedUser(2, "teammate")
    await env.AQUILLA_PG.prepare("INSERT INTO group_members (group_id, user_id) VALUES (77, 2)").run()

    const res = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 2, pin: "4821" })
    expect(res.status).toBe(403)
  })

  it("allows re-minting for a translator already a member of the SAME project", async () => {
    await seedProjectWithCreator("proj-1", 1, "alice")
    await seedUser(2, "translator")
    const first = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 2, pin: "4821" })
    expect(first.status).toBe(200)

    // Re-mint (e.g. after revoking a leaked link) — the translator's only
    // membership is proj-1 itself, so this must still be allowed.
    const second = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 2, pin: "9999" })
    expect(second.status).toBe(200)
  })
})

describe("POST /api/v2/access-links/:token/redeem", () => {
  async function setup(pin = "4821"): Promise<string> {
    await seedProjectWithCreator("proj-1", 1, "alice")
    await seedUser(2, "translator")
    const res = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 2, pin })
    const body = (await res.json()) as { token: string }
    return body.token
  }

  it("mints a session for the bound account on the correct PIN", async () => {
    const token = await setup("4821")
    const res = await redeem(token, "4821")
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      access_token: string
      token_type: string
      username: string
      project_id: string
    }
    expect(body.token_type).toBe("bearer")
    expect(body.username).toBe("translator")
    expect(body.project_id).toBe("proj-1")
    // The minted JWT authenticates the BOUND account, not the minter.
    expect(jwtSub(body.access_token)).toBe("translator")
  })

  it("kills the link once the bound account gains access outside the project (stale-link takeover)", async () => {
    const token = await setup("4821")
    // Account later joins an unrelated project of its own.
    await env.AQUILLA_PG.prepare(
      "INSERT INTO projects (id, name, org_id, created_by) VALUES ('own-proj', 'Own', NULL, 2)",
    ).run()
    await env.AQUILLA_PG.prepare(
      "INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ('own-proj', 2, 700, 2)",
    ).run()
    const res = await redeem(token, "4821")
    expect(res.status).toBe(401)
  })

  it("kills the link once the bound account becomes a platform admin", async () => {
    const token = await setup()
    expect((await redeem(token, "4821")).status).toBe(200)
    const bound = await env.AQUILLA_PG.prepare(
      "SELECT u.email FROM project_access_links l JOIN users u ON u.id = l.user_id WHERE l.token = ?",
    )
      .bind(token)
      .first<{ email: string }>()
    await env.AQUILLA_PG.prepare("INSERT INTO platform_admins (email) VALUES (LOWER(?))").bind(bound!.email).run()

    const res = await redeem(token, "4821")
    expect(res.status).toBe(401)
  })

  it("treats a wrong PIN as a dead link and increments the attempt counter", async () => {
    const token = await setup("4821")
    const res = await redeem(token, "0000")
    expect(res.status).toBe(401)
    const body = (await res.json()) as { error: string }
    expect(body.error).toBe("This link is invalid or has expired.")

    const row = await env.AQUILLA_PG.prepare(
      "SELECT failed_attempts FROM project_access_links WHERE token = ?",
    )
      .bind(token)
      .first<{ failed_attempts: number }>()
    expect(row?.failed_attempts).toBe(1)
  })

  it("returns the SAME dead-link response for an unknown token (no oracle)", async () => {
    const res = await redeem("deadbeefdeadbeefdeadbeefdeadbeef", "4821")
    expect(res.status).toBe(401)
    const body = (await res.json()) as { error: string }
    expect(body.error).toBe("This link is invalid or has expired.")
  })

  it("locks the link after repeated wrong PINs — even the correct PIN then fails", async () => {
    const token = await setup("4821")
    for (let i = 0; i < 5; i++) {
      const r = await redeem(token, "0000")
      expect(r.status).toBe(401)
    }
    // Now locked: the correct PIN is rejected while the lockout window is open.
    const locked = await redeem(token, "4821")
    expect(locked.status).toBe(401)
    const row = await env.AQUILLA_PG.prepare(
      "SELECT locked_until FROM project_access_links WHERE token = ?",
    )
      .bind(token)
      .first<{ locked_until: string | null }>()
    expect(row?.locked_until).not.toBeNull()
  })

  it("compares at most five guesses when many are sent together", async () => {
    // [Pen test] Auth & session (2026-12-07): the lock was judged from the row
    // read before the slow hash and the failure counted after it, so guesses
    // sent together were all compared — the counter reached N, which is what
    // this test used to assert, and the five-guess lock stopped none of them.
    // Each guess is now charged, and the lock re-read, before it is compared.
    const token = await setup("4821")
    const N = 8 // the test pool allows eight statements in flight
    const results = await Promise.all(Array.from({ length: N }, () => redeem(token, "0000")))
    for (const r of results) expect(r.status).toBe(401)

    const row = await env.AQUILLA_PG.prepare(
      "SELECT failed_attempts, locked_until FROM project_access_links WHERE token = ?",
    )
      .bind(token)
      .first<{ failed_attempts: number; locked_until: string | null }>()
    expect(row?.failed_attempts).toBe(5)
    expect(row?.locked_until).not.toBeNull()
  })

  it("does not let the right PIN through alongside a burst of wrong ones once the lock trips", async () => {
    const token = await setup("4821")
    for (let i = 0; i < 5; i++) expect((await redeem(token, "0000")).status).toBe(401)
    const results = await Promise.all(Array.from({ length: 6 }, () => redeem(token, "4821")))
    for (const r of results) expect(r.status).toBe(401)
  })

  it("revokes the link once lifetime failures hit the cap, even after lockouts expire", async () => {
    // [Pen test] Auth & session mgmt (2026-10-26): failed_attempts never reset
    // between lockouts, so a short PIN could be ground down ~96 guesses/day.
    const token = await setup("4821")
    await env.AQUILLA_PG.prepare(
      "UPDATE project_access_links SET failed_attempts = 49, locked_until = NULL WHERE token = ?",
    )
      .bind(token)
      .run()
    expect((await redeem(token, "0000")).status).toBe(401)
    const row = await env.AQUILLA_PG.prepare(
      "SELECT revoked_at FROM project_access_links WHERE token = ?",
    )
      .bind(token)
      .first<{ revoked_at: string | null }>()
    expect(row?.revoked_at).not.toBeNull()
    // The correct PIN no longer works.
    expect((await redeem(token, "4821")).status).toBe(401)
  })

  it("resets the attempt counter on a successful redemption", async () => {
    const token = await setup("4821")
    await redeem(token, "0000") // one failure
    await redeem(token, "4821") // success resets
    const row = await env.AQUILLA_PG.prepare(
      "SELECT failed_attempts, locked_until, last_used_at FROM project_access_links WHERE token = ?",
    )
      .bind(token)
      .first<{ failed_attempts: number; locked_until: string | null; last_used_at: string | null }>()
    expect(row?.failed_attempts).toBe(0)
    expect(row?.locked_until).toBeNull()
    expect(row?.last_used_at).not.toBeNull()
  })

  it("is reusable — re-opening the link after a browser wipe works identically", async () => {
    const token = await setup("4821")
    const first = await redeem(token, "4821")
    expect(first.status).toBe(200)
    const second = await redeem(token, "4821")
    expect(second.status).toBe(200)
    const b = (await second.json()) as { username: string }
    expect(b.username).toBe("translator")
  })

  it("treats an expired link as dead", async () => {
    const token = await setup("4821")
    await env.AQUILLA_PG.prepare(
      "UPDATE project_access_links SET expires_at = '2000-01-01T00:00:00Z' WHERE token = ?",
    )
      .bind(token)
      .run()
    const res = await redeem(token, "4821")
    expect(res.status).toBe(401)
  })

  it("treats a revoked link as dead", async () => {
    const token = await setup("4821")
    const revoke = await app.request(
      `/api/v2/access-links/${token}/revoke`,
      { method: "POST", headers: authHeader(await jwtFor("alice")) },
      env,
    )
    expect(revoke.status).toBe(200)
    const res = await redeem(token, "4821")
    expect(res.status).toBe(401)
  })

  it("throttles by IP across many distinct tokens once the per-IP failure cap is hit", async () => {
    // [Pen test] Auth & session mgmt (2026-08-31): the per-token lockout alone
    // doesn't stop a caller who holds several real tokens (e.g. a leaked
    // distribution list) from guessing PINs across them — each token gets its
    // own 5-guess budget. A shared IP-scoped counter closes that gap.
    await seedProjectWithCreator("proj-1", 1, "alice")
    await seedUser(2, "translator")
    const tokens: string[] = []
    for (let i = 0; i < 31; i++) {
      const mint = await mintLink("proj-1", "alice", {
        projectId: "proj-1",
        userId: 2,
        pin: "4821",
      })
      const { token } = (await mint.json()) as { token: string }
      tokens.push(token)
    }

    // Wrong PIN against 30 distinct tokens trips the per-IP cap (each is only
    // its first failure, well under any single token's own 5-attempt lockout).
    for (let i = 0; i < 30; i++) {
      const r = await redeem(tokens[i], "0000")
      expect(r.status).toBe(401)
    }

    // The 31st attempt — even with the CORRECT PIN, on a fresh, unlocked
    // token — is rejected by the IP throttle before the PIN is ever checked.
    const res = await redeem(tokens[30], "4821")
    expect(res.status).toBe(429)
  })
})

describe("POST /api/v2/access-links/:token/revoke", () => {
  it("requires project_lead+ on the link's project", async () => {
    await seedProjectWithCreator("proj-1", 1, "alice")
    await seedUser(2, "translator")
    const mint = await mintLink("proj-1", "alice", { projectId: "proj-1", userId: 2, pin: "4821" })
    const { token } = (await mint.json()) as { token: string }

    // A contributor (below project_lead) cannot revoke.
    await seedUser(3, "mallory")
    await env.AQUILLA_PG.prepare(
      "INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ('proj-1', 3, 400, 1)",
    ).run()
    const res = await app.request(
      `/api/v2/access-links/${token}/revoke`,
      { method: "POST", headers: authHeader(await jwtFor("mallory")) },
      env,
    )
    expect(res.status).toBe(403)
  })
})
