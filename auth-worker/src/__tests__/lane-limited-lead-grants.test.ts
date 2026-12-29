import { env } from "cloudflare:test"
import { describe, it, expect } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"
import { NO_LANE_SCOPE } from "../../../src/lib/lanes/no-lane-access"

// [Pen test 2026-12-29] A lane-limited Project Lead hands out only lanes they
// hold.
//
// Lena is a Project Lead with one lane scope row: Tshangla (lane0001). The
// lane read wall hides Dzongkha (lane0002) from her. The lanes editor already
// refuses to let her grant Dzongkha ("you can only grant lanes you hold").
// Adding a member and minting an invite link did not ask, so she could add a
// second account with "every current lane", or name Dzongkha outright, and
// read and write the lane she was walled from.

async function seed() {
  await seedUser(1, "olga") // Owner
  await seedUser(2, "lena") // lane-limited lead
  await seedUser(3, "sock") // the account Lena adds
  await seedUser(4, "dana") // an existing Dzongkha contributor
  await seedUser(5, "wide") // an unlimited lead (no lane rows)
  await env.AQUILLA_PG.prepare(
    "INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Org', 1)",
  ).run()
  await env.AQUILLA_PG.prepare(
    `INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (1, 1, 700, 1)`,
  ).run()
  await env.AQUILLA_PG.prepare(
    `INSERT INTO projects (id, name, org_id, created_by) VALUES
       ('p1', 'Shared', 1, 1), ('p2', 'Other', 1, 1)`,
  ).run()
  await env.AQUILLA_PG.prepare(
    `INSERT INTO lanes (id, project_id, role, name, legacy_tag, position) VALUES
       ('src00001', 'p1', 'source', 'Greek', NULL, 0),
       ('lane0001', 'p1', 'target', 'Tshangla', '', 1),
       ('lane0002', 'p1', 'target', 'Dzongkha', 'dz', 2),
       ('src00002', 'p2', 'source', 'Greek', NULL, 0),
       ('lane0003', 'p2', 'target', 'Nepali', '', 1)`,
  ).run()
  await env.AQUILLA_PG.prepare(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES
       ('p1', 2, 500, 1), ('p1', 4, 400, 1), ('p1', 5, 500, 1), ('p2', 2, 500, 1)`,
  ).run()
  await env.AQUILLA_PG.prepare(
    `INSERT INTO project_member_scopes (project_id, user_id, kind, value, created_by, created_at) VALUES
       ('p1', 2, 'lane', 'lane0001', 1, 1), ('p1', 4, 'lane', 'lane0002', 1, 1)`,
  ).run()
  await env.AQUILLA_PG.prepare(
    `INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level, granted_by) VALUES
       ('p1', 2, 'lane0001', 500, 1), ('p1', 4, 'lane0002', 400, 1)`,
  ).run()
}

async function post(as: string, path: string, body: unknown) {
  return app.request(
    path,
    { method: "POST", headers: authHeader(await jwtFor(as)), body: JSON.stringify(body) },
    env,
  )
}

const addMember = (as: string, body: Record<string, unknown>) => post(as, "/api/v2/projects/p1/members", body)

async function grantsFor(userId: number): Promise<string[]> {
  const { results } = await env.AQUILLA_PG.prepare(
    `SELECT lane FROM project_member_lane_roles WHERE project_id = 'p1' AND user_id = ? ORDER BY lane`,
  )
    .bind(userId)
    .all<{ lane: string }>()
  return (results ?? []).map((r) => r.lane)
}

async function scopesFor(userId: number): Promise<string[]> {
  const { results } = await env.AQUILLA_PG.prepare(
    `SELECT value FROM project_member_scopes
      WHERE project_id = 'p1' AND user_id = ? AND kind = 'lane' ORDER BY value`,
  )
    .bind(userId)
    .all<{ value: string }>()
  return (results ?? []).map((r) => r.value)
}

describe("[Pen test 2026-12-29] a lane-limited lead grants only lanes they hold", () => {
  it("add member with every current lane gives the lanes the lead holds, not the hidden one", async () => {
    await seed()
    const res = await addMember("lena", { username: "sock", role: 400, allCurrentLanes: true })
    expect(res.status).toBe(200)
    expect(await grantsFor(3)).toEqual(["lane0001"])
    // Stored as a named lane, so a lane created later is not theirs either.
    expect(await scopesFor(3)).toEqual(["lane0001"])
  })

  it("add member naming the hidden lane is refused and writes nothing", async () => {
    await seed()
    const res = await addMember("lena", { username: "sock", role: 400, scopeLanes: ["lane0002"] })
    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toContain("You can only grant lanes you hold")
    expect(await grantsFor(3)).toEqual([])
    const member = await env.AQUILLA_PG.prepare(
      "SELECT 1 AS present FROM project_members WHERE project_id = 'p1' AND user_id = 3",
    ).first()
    expect(member).toBeNull()
  })

  it("a new lead added by a limited lead is snapshotted onto the adder's lanes only", async () => {
    await seed()
    const res = await addMember("lena", { username: "sock", role: 500 })
    expect(res.status).toBe(200)
    expect(await grantsFor(3)).toEqual(["lane0001"])
  })

  it("adding the lead's own lane to an existing member keeps the lane the lead cannot see", async () => {
    await seed()
    const res = await addMember("lena", { username: "dana", role: 400, scopeLanes: ["lane0001"] })
    expect(res.status).toBe(200)
    expect(await grantsFor(4)).toEqual(["lane0001", "lane0002"])
  })

  it("every current lane on an existing member adds the lead's lanes and removes none", async () => {
    await seed()
    const res = await addMember("lena", { username: "dana", role: 400, allCurrentLanes: true })
    expect(res.status).toBe(200)
    expect(await grantsFor(4)).toEqual(["lane0001", "lane0002"])
    expect(await scopesFor(4)).toEqual(["lane0001", "lane0002"])
  })

  it("no lanes on an existing member leaves the lane the lead cannot see", async () => {
    await seed()
    const res = await addMember("lena", { username: "dana", role: 400, scopeLanes: [NO_LANE_SCOPE] })
    expect(res.status).toBe(200)
    expect(await grantsFor(4)).toEqual(["lane0002"])
  })

  it("an invite link for every current lane carries only the lead's lanes", async () => {
    await seed()
    const res = await post("lena", "/api/v2/projects/p1/invites", { role: 400, allCurrentLanes: true })
    expect(res.status).toBe(200)
    const { token } = (await res.json()) as { token: string }
    const accepted = await post("sock", "/api/v2/projects/accept-invite", { token })
    expect(accepted.status).toBe(200)
    expect(await grantsFor(3)).toEqual(["lane0001"])
  })

  it("an invite link naming the hidden lane is refused", async () => {
    await seed()
    const res = await post("lena", "/api/v2/projects/p1/invites", { role: 400, scopeLanes: ["lane0002"] })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: "lane_not_held" })
    const invites = await env.AQUILLA_PG.prepare("SELECT token FROM project_invites WHERE project_id = 'p1'").all()
    expect(invites.results ?? []).toHaveLength(0)
  })

  it("a several-project link for every current lane is refused where the lead is limited", async () => {
    await seed()
    const res = await post("lena", "/api/v2/invites/multi", {
      projectIds: ["p1", "p2"],
      roleLevel: 400,
      allCurrentLanes: true,
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: "lane_not_held", unmatched: ["lane0002"] })
    const invites = await env.AQUILLA_PG.prepare("SELECT token FROM project_invites").all()
    expect(invites.results ?? []).toHaveLength(0)
  })

  it("a several-project link naming lanes the lead holds is still minted", async () => {
    await seed()
    const res = await post("lena", "/api/v2/invites/multi", {
      projectIds: ["p1", "p2"],
      roleLevel: 400,
      scopeLanes: ["lane0001", "lane0003"],
    })
    expect(res.status).toBe(200)
  })

  it("a lead with no lane rows, and an Owner, are unaffected", async () => {
    await seed()
    expect((await addMember("wide", { username: "sock", role: 400, allCurrentLanes: true })).status).toBe(200)
    expect(await grantsFor(3)).toEqual(["lane0001", "lane0002"])
    expect(await scopesFor(3)).toEqual([])
    const res = await addMember("olga", { username: "sock", role: 400, scopeLanes: ["lane0002"] })
    expect(res.status).toBe(200)
    expect(await grantsFor(3)).toEqual(["lane0002"])
  })
})
