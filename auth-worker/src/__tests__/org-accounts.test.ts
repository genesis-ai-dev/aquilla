import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it, vi } from "vitest"
import app from "../index"
import { authHeader, jwtFor, seedUser } from "./helpers/db"

// Org 1 "Come and See": wendi owner, mara maintainer, tom contributor, olga a
// second maintainer. Org 2 "Elsewhere" is owned by zed. Seeded ids start at
// 101 so they stay clear of the ids the accounts created here are given.
const WENDI = 101, MARA = 102, TOM = 103, OLGA = 104, ZED = 105
async function seedOrg(): Promise<void> {
  await seedUser(WENDI, "wendi")
  await seedUser(MARA, "mara")
  await seedUser(TOM, "tom")
  await seedUser(OLGA, "olga")
  await seedUser(ZED, "zed")
  await env.AQUILLA_PG.prepare(
    `INSERT INTO organizations (id, name, owner_user_id, billing_scope) VALUES (1, 'Come and See', ${WENDI}, 'team'), (2, 'Elsewhere', ${ZED}, 'team')`,
  ).run()
  await env.AQUILLA_PG.prepare(
    `INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES
       (1, ${WENDI}, 700, ${WENDI}), (1, ${MARA}, 600, ${WENDI}), (1, ${TOM}, 400, ${WENDI}),
       (1, ${OLGA}, 600, ${WENDI}), (2, ${ZED}, 700, ${ZED})`,
  ).run()
}

type Sent = { to: string[]; subject: string; text: string }

/** An env whose EMAIL binding records what it was asked to send. */
function mailbox() {
  const sent: Sent[] = []
  const send = vi.fn(async (message: Sent) => {
    sent.push(message)
    return { messageId: "test" }
  })
  return { sent, env: { ...env, EMAIL: { send } } }
}

async function post(as: string, path: string, body: unknown, withEnv: unknown = env): Promise<Response> {
  return app.request(
    path,
    { method: "POST", headers: authHeader(await jwtFor(as)), body: JSON.stringify(body) },
    withEnv as typeof env,
  )
}

const create = (as: string, body: Record<string, unknown>, withEnv?: unknown) =>
  post(as, "/api/v2/orgs/1/accounts", body, withEnv)
const rescue = (as: string, userId: number | string, withEnv?: unknown) =>
  post(as, `/api/v2/orgs/1/accounts/${userId}/rescue`, {}, withEnv)

function linkParts(text: string): { token: string; username: string; setup: string | null } {
  const url = new URL(text.match(/https?:\/\/\S+/)![0])
  return {
    token: url.searchParams.get("token")!,
    username: url.searchParams.get("username")!,
    setup: url.searchParams.get("setup"),
  }
}

async function redeem(token: string, username: string, password: string): Promise<Response> {
  return app.request(
    "/api/v2/auth/password-reset/reset",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, username, new_password: password }) },
    env,
  )
}

async function login(username: string, password: string): Promise<Response> {
  return app.request(
    "/api/v2/auth/token",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) },
    env,
  )
}

async function userRow(username: string) {
  return env.AQUILLA_PG.prepare(
    "SELECT id, email, password_hash, email_verified_at, created_by_user_id, created_in_org_id FROM users WHERE username = ?",
  )
    .bind(username)
    .first<{
      id: number; email: string; password_hash: string | null; email_verified_at: string | null
      created_by_user_id: number | null; created_in_org_id: number | null
    }>()
}

/** Create "nia" as `as` and return her id plus the mailed setup link. */
async function createNia(as = "wendi", role = 400) {
  const box = mailbox()
  const res = await create(as, { username: "nia", email: "nia@example.com", role }, box.env)
  expect(res.status).toBe(201)
  const body = (await res.json()) as { userId: number; emailSent: boolean }
  return { id: Number(body.userId), body, sent: box.sent }
}

describe("POST /api/v2/orgs/:orgId/accounts — an org creates an account for a team member", () => {
  beforeEach(seedOrg)

  it("creates a password-less account that is an org member at once, and records who made it for which org", async () => {
    const { id, body } = await createNia("mara")
    expect(body.emailSent).toBe(true)
    const row = await userRow("nia")
    // No password exists for anyone to know, the creator included.
    expect(row).toMatchObject({ password_hash: null, email_verified_at: null, created_in_org_id: 1, created_by_user_id: MARA })
    const member = await env.AQUILLA_PG.prepare("SELECT role_level, granted_by FROM org_members WHERE org_id = 1 AND user_id = ?")
      .bind(id).first<{ role_level: number; granted_by: number }>()
    expect(member).toMatchObject({ role_level: 400, granted_by: MARA })
  })

  it("mails the member a link naming the creator, the org and the username, and never returns the link to the creator", async () => {
    const box = mailbox()
    const res = await create("wendi", { username: "nia", email: "nia@example.com", role: 400 }, box.env)
    const raw = await res.text()
    expect(box.sent).toHaveLength(1)
    expect(box.sent[0].to).toEqual(["nia@example.com"])
    expect(box.sent[0].subject).toBe("wendi created an Aquilla account for you in Come and See")
    expect(box.sent[0].text).toContain("Your username is nia")
    // The creator must not be able to redeem the first link: that is what
    // makes redeeming it proof of the mailbox.
    expect(raw).not.toContain(linkParts(box.sent[0].text).token)
    expect(raw).not.toContain("reset-password")
  })

  it("lets the member set a password from the mailed link, sign in with it, and counts the address as verified", async () => {
    const { sent } = await createNia()
    const { token, username, setup } = linkParts(sent[0].text)
    expect(setup).toBe("1")
    expect((await login("nia", "anything-at-all")).status).toBe(401)
    expect((await redeem(token, username, "nias-own-password-1")).status).toBe(200)
    expect((await login("nia", "nias-own-password-1")).status).toBe(200)
    expect((await userRow("nia"))?.email_verified_at).not.toBeNull()
    // Single use.
    expect((await redeem(token, username, "second-try-password-1")).status).toBe(400)
  })

  it("says so when no mail could be sent, rather than claiming a link is on its way", async () => {
    const res = await create("wendi", { username: "nia", email: "nia@example.com", role: 400 })
    expect(res.status).toBe(201)
    expect(((await res.json()) as { emailSent: boolean }).emailSent).toBe(false)
  })

  it("refuses anyone below Maintainer, and a member of another org", async () => {
    expect((await create("tom", { username: "nia", email: "nia@example.com", role: 100 })).status).toBe(403)
    expect((await create("zed", { username: "nia", email: "nia@example.com", role: 100 })).status).toBe(403)
    expect(await userRow("nia")).toBeNull()
  })

  it("gives a platform admin who is not a member no power here", async () => {
    // zed owns another org and is a platform admin: neither is authority over
    // org 1's accounts, which are identities and the means to sign in as them.
    await env.AQUILLA_PG.prepare("INSERT INTO platform_admins (email) VALUES ('zed@example.com')").run()
    expect((await create("zed", { username: "nia", email: "nia@example.com", role: 100 })).status).toBe(403)
    expect(await userRow("nia")).toBeNull()
    const { id } = await createNia()
    expect((await rescue("zed", id)).status).toBe(403)
  })

  it("never creates an Owner; a Maintainer can create up to their own level", async () => {
    expect((await create("wendi", { username: "nia", email: "nia@example.com", role: 700 })).status).toBe(400)
    expect(await userRow("nia")).toBeNull()
    expect((await create("mara", { username: "nia", email: "nia@example.com", role: 600 })).status).toBe(201)
  })

  it("refuses a username or email that already belongs to someone, in any casing or crossed over", async () => {
    for (const body of [
      { username: "TOM", email: "fresh@example.com" },
      { username: "fresh", email: "Tom@Example.com" },
      // A username equal to someone's email would shadow that person's login.
      { username: "tom@example.com", email: "fresh@example.com" },
    ]) {
      const res = await create("wendi", { ...body, role: 400 })
      expect(res.status).toBe(409)
      expect(((await res.json()) as { code: string }).code).toBe("account_exists")
    }
    const count = await env.AQUILLA_PG.prepare("SELECT COUNT(*)::int AS n FROM users").first<{ n: number }>()
    expect(count?.n).toBe(5)
  })

  it("refuses an address that is a platform admin identity, so creating an account is not a way to become one", async () => {
    await env.AQUILLA_PG.prepare("INSERT INTO platform_admins (email) VALUES ('boss@example.com')").run()
    const res = await create("wendi", { username: "boss", email: "boss@example.com", role: 400 })
    expect(res.status).toBe(409)
    expect(await userRow("boss")).toBeNull()
  })
})

describe("POST /api/v2/orgs/:orgId/accounts/:userId/rescue — the org rescues an account it created", () => {
  beforeEach(seedOrg)

  it("gives an Owner a working set-password link for an account the org created, and mails it too", async () => {
    const { id, sent } = await createNia("mara")
    const first = linkParts(sent[0].text)
    await redeem(first.token, first.username, "forgotten-password-1")

    const box = mailbox()
    const res = await rescue("wendi", id, box.env)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { link: string; emailSent: boolean; linkWithheld: string | null }
    expect(body).toMatchObject({ emailSent: true, linkWithheld: null })
    expect(box.sent[0].to).toEqual(["nia@example.com"])
    expect(box.sent[0].subject).toBe("wendi sent you a link to set a new Aquilla password")

    const { token, username } = linkParts(body.link)
    // Minting the link changes nothing by itself: the old password still works.
    expect((await login("nia", "forgotten-password-1")).status).toBe(200)
    expect((await redeem(token, username, "rescued-password-2")).status).toBe(200)
    expect((await login("nia", "rescued-password-2")).status).toBe(200)
    expect((await login("nia", "forgotten-password-1")).status).toBe(401)
  })

  it("lets the Maintainer who created the account rescue it, but not another Maintainer", async () => {
    const { id } = await createNia("mara")
    expect((await rescue("mara", id)).status).toBe(200)
    expect((await rescue("olga", id)).status).toBe(403)
    expect((await rescue("tom", id)).status).toBe(403)
  })

  it("never rescues an account its holder registered themselves, whatever the caller's role", async () => {
    // tom registered on his own and joined the org: the org did not make his account.
    const res = await rescue("wendi", TOM)
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe("not_rescuable")
    const tokens = await env.AQUILLA_PG.prepare("SELECT COUNT(*)::int AS n FROM password_reset_tokens").first<{ n: number }>()
    expect(tokens?.n).toBe(0)
  })

  it("is refused from an org that did not create the account, and for an account that has left the org", async () => {
    const { id } = await createNia()
    // zed owns org 2; nia was created in org 1.
    await env.AQUILLA_PG.prepare("INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (2, ?, 400, ?)").bind(id, ZED).run()
    expect((await post("zed", `/api/v2/orgs/2/accounts/${id}/rescue`, {})).status).toBe(403)
    await env.AQUILLA_PG.prepare("DELETE FROM org_members WHERE org_id = 1 AND user_id = ?").bind(id).run()
    expect((await rescue("wendi", id)).status).toBe(403)
  })

  it("does not let a creator rescue an account since promoted to their own level", async () => {
    const { id } = await createNia("mara")
    await env.AQUILLA_PG.prepare("UPDATE org_members SET role_level = 600 WHERE org_id = 1 AND user_id = ?").bind(id).run()
    expect((await rescue("mara", id)).status).toBe(403)
    expect((await rescue("wendi", id)).status).toBe(200)
  })

  it("withholds the copyable link once the account has standing in another organization, and still mails it", async () => {
    const { id } = await createNia()
    await env.AQUILLA_PG.prepare("INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (2, ?, 400, ?)").bind(id, ZED).run()
    const box = mailbox()
    const res = await rescue("wendi", id, box.env)
    expect(res.status).toBe(200)
    // Otherwise org 1's owner could sign in as nia and read org 2's work.
    expect(await res.json()).toMatchObject({ link: null, linkWithheld: "outside_access", emailSent: true })
    expect(box.sent).toHaveLength(1)
  })

  it("does not mark the address verified when a rescue link is redeemed, since it may not have come by mail", async () => {
    const { id } = await createNia()
    const body = (await (await rescue("wendi", id)).json()) as { link: string }
    const { token, username } = linkParts(body.link)
    expect((await redeem(token, username, "rescued-password-2")).status).toBe(200)
    expect((await userRow("nia"))?.email_verified_at).toBeNull()
  })

  it("records the rescue in the account's own activity log, naming who did it", async () => {
    const { id } = await createNia()
    await rescue("wendi", id)
    const log = await env.AQUILLA_PG.prepare(
      "SELECT description FROM activity_logs WHERE user_id = ? AND activity_type = 'password_reset_requested'",
    ).bind(id).first<{ description: string }>()
    expect(log?.description).toBe("Set-password link created by wendi (Come and See)")
  })

  it("stops minting links for one account after five in an hour", async () => {
    const { id } = await createNia()
    for (let i = 0; i < 5; i++) expect((await rescue("wendi", id)).status).toBe(200)
    expect((await rescue("wendi", id)).status).toBe(429)
  })
})

describe("GET /api/v2/orgs/:orgId/accounts — which accounts the caller may rescue", () => {
  beforeEach(seedOrg)

  const list = async (as: string) =>
    app.request("/api/v2/orgs/1/accounts", { headers: authHeader(await jwtFor(as)) }, env)

  it("shows an Owner every account the org created and a Maintainer only their own, with whether a password is set", async () => {
    const { sent } = await createNia("mara")
    await create("olga", { username: "pat", email: "pat@example.com", role: 400 })
    const nia = linkParts(sent[0].text)
    await redeem(nia.token, nia.username, "nias-own-password-1")

    const owner = (await (await list("wendi")).json()) as { accounts: { username: string; passwordSet: boolean }[] }
    expect(owner.accounts.map((a) => [a.username, a.passwordSet])).toEqual([["nia", true], ["pat", false]])
    const maintainer = (await (await list("mara")).json()) as { accounts: { username: string }[] }
    expect(maintainer.accounts.map((a) => a.username)).toEqual(["nia"])
    expect((await list("tom")).status).toBe(403)
  })
})
