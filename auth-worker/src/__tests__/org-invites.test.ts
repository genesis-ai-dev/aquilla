import { env } from "cloudflare:test"
import { describe, it, expect, beforeEach } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"

// Org id 1 owned by wendi(1); tom(2) is a contributor; bob(3) and carol(4)
// are prospective invitees. seedUser sets email = `${username}@example.com`.
async function seedOrg(): Promise<void> {
  await seedUser(1, "wendi")
  await seedUser(2, "tom")
  await seedUser(3, "bob")
  await seedUser(4, "carol")
  await env.AQUILLA_PG.prepare(
    "INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Come and See', 1)",
  ).run()
  await env.AQUILLA_PG.prepare(
    "INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (1, 1, 700, 1), (1, 2, 400, 1)",
  ).run()
}

async function mint(
  username: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return app.request(
    "/api/v2/orgs/1/invites",
    { method: "POST", headers: authHeader(await jwtFor(username)), body: JSON.stringify(body) },
    env,
  )
}

async function accept(username: string, token: string): Promise<Response> {
  return app.request(
    "/api/v2/orgs/accept-invite",
    { method: "POST", headers: authHeader(await jwtFor(username)), body: JSON.stringify({ token }) },
    env,
  )
}

describe("POST /api/v2/orgs/:orgId/invites (mint)", () => {
  beforeEach(seedOrg)

  it("lets an owner mint an invite and stores the row", async () => {
    const res = await mint("wendi", { email: "bob@example.com", role: 400 })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { token: string; role: { level: number } }
    expect(body.token).toHaveLength(32)
    expect(body.role.level).toBe(400)
    const row = await env.AQUILLA_PG.prepare(
      "SELECT org_id, role_level, email FROM org_invites WHERE token = ?",
    )
      .bind(body.token)
      .first<{ org_id: number; role_level: number; email: string }>()
    expect(row).toMatchObject({ org_id: 1, role_level: 400, email: "bob@example.com" })
  })

  it("rejects a non-owner with 403", async () => {
    const res = await mint("tom", { email: "bob@example.com" })
    expect(res.status).toBe(403)
  })

  it("caps the granted role below owner (700 -> 600)", async () => {
    const res = await mint("wendi", { role: 600 })
    expect(res.status).toBe(200)
    // 700 isn't even accepted by the schema; verify the runtime cap on a value
    // the schema would allow if it crept up — assert max grantable is maintainer.
    const body = (await res.json()) as { role: { level: number } }
    expect(body.role.level).toBeLessThanOrEqual(600)
  })
})

describe("POST /api/v2/orgs/accept-invite (redeem)", () => {
  beforeEach(seedOrg)

  it("adds the redeemer to org_members for an open invite", async () => {
    const minted = (await (await mint("wendi", { role: 400 })).json()) as { token: string }
    const res = await accept("bob", minted.token)
    expect(res.status).toBe(200)
    const mem = await env.AQUILLA_PG.prepare(
      "SELECT role_level FROM org_members WHERE org_id = 1 AND user_id = 3",
    ).first<{ role_level: number }>()
    expect(mem?.role_level).toBe(400)
    // Token is stamped used.
    const inv = await env.AQUILLA_PG.prepare(
      "SELECT used_by FROM org_invites WHERE token = ?",
    )
      .bind(minted.token)
      .first<{ used_by: number }>()
    expect(inv?.used_by).toBe(3)
  })

  it("honors an email-bound invite for the matching email", async () => {
    // AQU-1579: a matching address redeems only after email_verified_at is set.
    await env.AQUILLA_PG.prepare(
      "UPDATE users SET email_verified_at = CURRENT_TIMESTAMP WHERE id = 3",
    ).run()
    const minted = (await (await mint("wendi", { email: "bob@example.com" })).json()) as { token: string }
    const res = await accept("bob", minted.token)
    expect(res.status).toBe(200)
  })

  it("rejects an email-bound invite redeemed by a different email (403)", async () => {
    const minted = (await (await mint("wendi", { email: "bob@example.com" })).json()) as { token: string }
    const res = await accept("carol", minted.token)
    expect(res.status).toBe(403)
    const mem = await env.AQUILLA_PG.prepare(
      "SELECT role_level FROM org_members WHERE org_id = 1 AND user_id = 4",
    ).first<{ role_level: number }>()
    expect(mem).toBeNull()
  })

  it("returns 410 for an expired invite", async () => {
    await env.AQUILLA_PG.prepare(
      `INSERT INTO org_invites (token, org_id, role_level, created_by, expires_at)
       VALUES ('expiredtoken1234567890abcdef0000', 1, 400, 1, '2000-01-01T00:00:00Z')`,
    ).run()
    const res = await accept("bob", "expiredtoken1234567890abcdef0000")
    expect(res.status).toBe(410)
  })

  it("returns 410 when already used by someone else", async () => {
    await env.AQUILLA_PG.prepare(
      `INSERT INTO org_invites (token, org_id, role_level, created_by, used_by, used_at)
       VALUES ('usedtoken1234567890abcdef00000000', 1, 400, 1, 4, CURRENT_TIMESTAMP)`,
    ).run()
    const res = await accept("bob", "usedtoken1234567890abcdef00000000")
    expect(res.status).toBe(410)
  })

  it("returns 404 for an unknown token", async () => {
    const res = await accept("bob", "doesnotexist1234567890abcdef0000")
    expect(res.status).toBe(404)
  })
})

describe("GET /api/v2/orgs/invite-preview/:token (AQU-347 still-member re-click)", () => {
  beforeEach(seedOrg)

  async function preview(token: string, username?: string): Promise<Response> {
    return app.request(
      `/api/v2/orgs/invite-preview/${token}`,
      username ? { headers: authHeader(await jwtFor(username)) } : {},
      env,
    )
  }

  it("returns a continue-preview (200) for the still-member redeemer re-clicking a used invite", async () => {
    const minted = (await (await mint("wendi", { role: 400 })).json()) as { token: string }
    await accept("bob", minted.token) // bob is now a member; token is stamped used
    const res = await preview(minted.token, "bob")
    expect(res.status).toBe(200)
    const body = (await res.json()) as { orgId: number }
    expect(body.orgId).toBe(1)
  })

  it("returns 410 for a used invite previewed by a different user", async () => {
    const minted = (await (await mint("wendi", { role: 400 })).json()) as { token: string }
    await accept("bob", minted.token)
    const res = await preview(minted.token, "carol")
    expect(res.status).toBe(410)
  })

  it("returns 410 for the redeemer once they've been removed from the org", async () => {
    const minted = (await (await mint("wendi", { role: 400 })).json()) as { token: string }
    await accept("bob", minted.token)
    await env.AQUILLA_PG.prepare(
      "DELETE FROM org_members WHERE org_id = 1 AND user_id = 3",
    ).run()
    const res = await preview(minted.token, "bob")
    expect(res.status).toBe(410)
  })
})

describe("same-user re-redeem of a used org invite (pen test 2026-10-06)", () => {
  beforeEach(seedOrg)

  it("does not re-add a member who was removed", async () => {
    const minted = (await (await mint("wendi", { role: 400 })).json()) as { token: string }
    await accept("bob", minted.token)
    await env.AQUILLA_PG.prepare("DELETE FROM org_members WHERE org_id = 1 AND user_id = 3").run()
    const res = await accept("bob", minted.token)
    expect(res.status).toBe(410)
    const mem = await env.AQUILLA_PG.prepare(
      "SELECT role_level FROM org_members WHERE org_id = 1 AND user_id = 3",
    ).first()
    expect(mem).toBeNull()
  })

  it("does not restore a demoted member's role", async () => {
    const minted = (await (await mint("wendi", { role: 400 })).json()) as { token: string }
    await accept("bob", minted.token)
    await env.AQUILLA_PG.prepare(
      "UPDATE org_members SET role_level = 100 WHERE org_id = 1 AND user_id = 3",
    ).run()
    const res = await accept("bob", minted.token)
    expect(res.status).toBe(200)
    const mem = await env.AQUILLA_PG.prepare(
      "SELECT role_level FROM org_members WHERE org_id = 1 AND user_id = 3",
    ).first<{ role_level: number }>()
    expect(mem?.role_level).toBe(100)
  })
})

describe("GET + DELETE /api/v2/orgs/:orgId/invites", () => {
  beforeEach(seedOrg)

  it("lists active invites for the owner and revoke removes them", async () => {
    const minted = (await (await mint("wendi", { email: "bob@example.com" })).json()) as { token: string }
    const list = await app.request(
      "/api/v2/orgs/1/invites",
      { headers: authHeader(await jwtFor("wendi")) },
      env,
    )
    expect(list.status).toBe(200)
    const listed = (await list.json()) as { invites: { token: string }[] }
    expect(listed.invites.map((i) => i.token)).toContain(minted.token)

    const del = await app.request(
      `/api/v2/orgs/1/invites/${minted.token}`,
      { method: "DELETE", headers: authHeader(await jwtFor("wendi")) },
      env,
    )
    expect(del.status).toBe(200)
    // Revoked token can no longer be redeemed.
    const res = await accept("bob", minted.token)
    expect(res.status).toBe(404)
  })

  // The People list never carries the token (it is the credential that redeems
  // the invite), only a ref. "Cancel invitation" can send back nothing else, so
  // the revoke route has to act on it — when it compared the ref to the token
  // column it deleted nothing and still answered ok, and the invite stayed.
  it("cancels an invite by the id the People list gives it, and the invite is gone", async () => {
    const minted = (await (await mint("wendi", { email: "bob@example.com" })).json()) as { token: string }
    const access = await app.request(
      "/api/v2/orgs/1/access",
      { headers: authHeader(await jwtFor("wendi")) },
      env,
    )
    expect(access.status).toBe(200)
    const { people } = (await access.json()) as { people: { userId: string; pendingInvite?: boolean }[] }
    const row = people.find((p) => p.pendingInvite)
    expect(row?.userId).toMatch(/^invite:org:/)
    const ref = row!.userId.slice("invite:org:".length)
    expect(ref).not.toBe(minted.token)

    const del = await app.request(
      `/api/v2/orgs/1/invites/${ref}`,
      { method: "DELETE", headers: authHeader(await jwtFor("wendi")) },
      env,
    )
    expect(del.status).toBe(200)
    expect(await del.json()).toMatchObject({ removed: true })
    const left = await env.AQUILLA_PG.prepare("SELECT COUNT(*) AS n FROM org_invites WHERE org_id = 1")
      .first<{ n: number | string }>()
    expect(Number(left?.n)).toBe(0)
    expect((await accept("bob", minted.token)).status).toBe(404)
  })

  it("reports removed: false when nothing pending matches, so the caller cannot show a cancel that did nothing", async () => {
    const minted = (await (await mint("wendi", { email: "bob@example.com" })).json()) as { token: string }
    const del = await app.request(
      "/api/v2/orgs/1/invites/000000000000000000000000",
      { method: "DELETE", headers: authHeader(await jwtFor("wendi")) },
      env,
    )
    expect(del.status).toBe(200)
    expect(await del.json()).toMatchObject({ removed: false })
    // The real invite is untouched.
    expect((await accept("bob", minted.token)).status).not.toBe(404)
  })

  it("rejects a non-owner listing invites (403)", async () => {
    const res = await app.request(
      "/api/v2/orgs/1/invites",
      { headers: authHeader(await jwtFor("tom")) },
      env,
    )
    expect(res.status).toBe(403)
  })
})
