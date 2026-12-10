/**
 * AQU-2320 — POST /api/v2/orgs/:orgId/access/preview, the Give access dry run.
 *
 * The dialog's primary button waits on this answer, and its "What changes"
 * panel is only this answer drawn. So it has to (1) say what the resolver
 * would actually do — a redundant grant must read as redundant, a raise as a
 * raise — and (2) refuse every grant the write route would refuse, naming
 * the place, the role and the cap, so the denial explains itself.
 *
 * Fixture (helpers/access-fixture.ts): team 1 "fixture/translators" opens
 * p1, p2 at Contributor; team 2 "fixture/leads" opens p3 at Owner.
 */
import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import app from "../index"
import { authHeader, jwtFor } from "./helpers/db"
import { FIXTURE_ORG_ID, FIXTURE_USERS, seedAccessFixture, type FixtureUser } from "./helpers/access-fixture"

interface Effective { roleLevel: number; source: string; via: { type: string; id: string; name: string } }
interface Preview {
  placePath: { type: string; name: string }[]
  here: { before: Effective | null; after: Effective | null }
  replaces: number | null
  changes: { project: { id: string }; before: Effective | null; after: Effective | null }[]
  redundant: boolean
  guest: { before: boolean; after: boolean }
  includesFutureProjects: boolean
  invite: boolean
}

type Person = { userId: string } | { email: string } | { username: string }
const person = (who: FixtureUser): Person => ({ userId: String(FIXTURE_USERS[who]) })

async function preview(viewer: FixtureUser, body: { place: { type: string; id: string }; roleLevel: number; person: Person }) {
  const res = await app.request(
    `/api/v2/orgs/${FIXTURE_ORG_ID}/access/preview`,
    { method: "POST", headers: { ...authHeader(await jwtFor(viewer)), "Content-Type": "application/json" }, body: JSON.stringify(body) },
    env,
  )
  return { status: res.status, body: (await res.json()) as { preview?: Preview; error?: string; code?: string; cap?: number | null } }
}

const levels = (p: Preview) => Object.fromEntries(p.changes.map((c) => [c.project.id, [c.before?.roleLevel ?? null, c.after?.roleLevel ?? null]]))

beforeEach(async () => {
  await seedAccessFixture()
  await env.AQUILLA_PG.prepare(
    `INSERT INTO lanes (id, project_id, role, language, name, position) VALUES
       ('lanefr01', 'p1', 'target', 'French', 'French', 0)`,
  ).run()
})

describe("AQU-2320 Give access dry run", () => {
  it("names a grant that adds nothing, then the write leaves the inherited team row beside the new direct row", async () => {
    // team_only reaches p2 as Reviewer through fixture/translators.
    await env.AQUILLA_PG.prepare("UPDATE group_project_grants SET role_level = 300 WHERE group_id = 1 AND project_id = 'p2'").run()
    const { status, body } = await preview("owner", { place: { type: "project", id: "p2" }, roleLevel: 300, person: person("team_only") })
    expect(status).toBe(200)
    expect(body.preview?.redundant).toBe(true)
    expect(body.preview?.changes).toEqual([])
    expect(body.preview?.here.before).toMatchObject({ roleLevel: 300, source: "team", via: { type: "team", name: "fixture/translators" } })

    // Submitting goes through the existing project-member route, unchanged.
    const write = await app.request(
      "/api/v2/projects/p2/members",
      {
        method: "POST",
        headers: { ...authHeader(await jwtFor("owner")), "Content-Type": "application/json" },
        body: JSON.stringify({ username: "team_only", role: 300, allCurrentLanes: true }),
      },
      env,
    )
    expect(write.status).toBe(200)
    const access = (await (await app.request(`/api/v2/orgs/${FIXTURE_ORG_ID}/access`, { headers: authHeader(await jwtFor("owner")) }, env)).json()) as {
      tree: { scope: { type: string; id: string }; children: unknown[]; directGrantees: { displayName: string; roleLevel: number }[]; inherited: { kind: string; from: { name: string }; roleLevel: number }[] }[]
    }
    type N = (typeof access.tree)[number]
    const flat = (n: N): N[] => [n, ...(n.children as N[]).flatMap(flat)]
    const p2 = access.tree.flatMap(flat).find((n) => n.scope.type === "project" && n.scope.id === "p2")
    expect(p2?.directGrantees).toContainEqual(expect.objectContaining({ displayName: "team_only", roleLevel: 300 }))
    expect(p2?.inherited).toContainEqual(expect.objectContaining({ kind: "team", roleLevel: 300, from: expect.objectContaining({ name: "fixture/translators" }) }))
  })

  it("reports a raise on every project a team-scope role lifts", async () => {
    // team_only already sits on fixture/translators at Contributor (via p1, p2).
    const { body } = await preview("owner", { place: { type: "team", id: "1" }, roleLevel: 600, person: person("team_only") })
    expect(levels(body.preview as Preview)).toEqual({ p1: [400, 600], p2: [400, 600] })
    expect(body.preview?.redundant).toBe(false)
    expect(body.preview?.includesFutureProjects).toBe(true)
  })

  it("a team grant to someone with no org row keeps them a Guest and opens the team's projects", async () => {
    // external: no org_members row, direct Reviewer on p2.
    const { body } = await preview("owner", { place: { type: "team", id: "1" }, roleLevel: 600, person: person("external") })
    expect(body.preview?.guest).toEqual({ before: true, after: true })
    expect(levels(body.preview as Preview)).toEqual({ p1: [null, 600], p2: [300, 600] })
  })

  it("an org grant ends Guest status; an org invite does too", async () => {
    const account = await preview("owner", { place: { type: "org", id: "1" }, roleLevel: 600, person: person("external") })
    expect(account.body.preview?.guest).toEqual({ before: true, after: false })
    const invite = await preview("owner", { place: { type: "org", id: "1" }, roleLevel: 600, person: { email: "New@Example.com" } })
    expect(invite.body.preview).toMatchObject({ invite: true, guest: { before: true, after: false } })
  })

  it("a lowered direct row is not called redundant even when another path keeps the level", async () => {
    // direct_below: direct Reviewer on p1, team Contributor. Re-granting Viewer replaces the direct row.
    const { body } = await preview("owner", { place: { type: "project", id: "p1" }, roleLevel: 100, person: person("direct_below") })
    expect(body.preview?.replaces).toBe(300)
    expect(body.preview?.changes).toEqual([])
    expect(body.preview?.redundant).toBe(false)
  })

  it("a lane grant opens one lane for someone not yet on the project, and adds one for someone already there", async () => {
    const fresh = await preview("owner", { place: { type: "lane", id: "lanefr01" }, roleLevel: 400, person: person("org_contrib") })
    expect(fresh.status).toBe(200)
    expect(fresh.body.preview?.placePath.map((s) => s.name)).toEqual(["Fixture Org", "Alpha", "French"])
    expect(fresh.body.preview?.here.after).toMatchObject({ roleLevel: 400, source: "lane" })

    // AQU-2322: the lane write is additive (one lane row), so someone already on
    // the project is no longer refused; their project access does not move.
    const onProject = await preview("owner", { place: { type: "lane", id: "lanefr01" }, roleLevel: 300, person: person("team_only") })
    expect(onProject.status).toBe(200)
    expect(onProject.body.preview?.changes).toEqual([])
    expect(onProject.body.preview?.here.before).toMatchObject({ roleLevel: 400, source: "lane" })
  })

  it.each<[string, FixtureUser, { type: string; id: string }, number, Person, number, string, RegExp]>([
    ["only an Owner grants at the org", "maintainer", { type: "org", id: "1" }, 600, person("org_contrib"), 403, "owner_only", /Maintainer at org "Fixture Org".*your role there: Maintainer/],
    // direct_above sees its own team (org role Reviewer, below the roster floor).
    ["a team needs an org Maintainer", "direct_above", { type: "team", id: "1" }, 100, person("direct_below"), 403, "maintainer_only", /Viewer at team "fixture\/translators".*your role there: Reviewer/],
    ["a team holding Owner on a project is closed to a Maintainer", "maintainer", { type: "team", id: "2" }, 100, person("org_contrib"), 403, "team_above_you", /team "fixture\/leads"/],
    ["a project offers no Maintainer", "owner", { type: "project", id: "p1" }, 600, person("org_contrib"), 400, "role_not_offered", /Maintainer at project "Alpha".*Project lead, Contributor/],
    ["a lane offers no Project lead", "owner", { type: "lane", id: "lanefr01" }, 500, person("org_contrib"), 400, "role_not_offered", /lane "French"/],
    ["Owner is never handed over by an invite", "owner", { type: "org", id: "1" }, 700, { email: "x@example.com" }, 403, "above_invite_cap", /Owner at org.*at most Maintainer/],
    ["a team has no invitation", "owner", { type: "team", id: "1" }, 100, { email: "x@example.com" }, 409, "no_team_invite", /team "fixture\/translators"/],
    ["nobody changes their own access here", "direct_above", { type: "project", id: "p1" }, 300, person("direct_above"), 409, "self_grant", /own access/],
  ])("refuses: %s", async (_why, viewer, place, roleLevel, who, status, code, message) => {
    const { status: got, body } = await preview(viewer, { place, roleLevel, person: who })
    expect(got).toBe(status)
    expect(body.code).toBe(code)
    expect(body.error).toMatch(message)
  })

  it("a project lead's project cap stops them at a member who outranks them", async () => {
    // org_lead and org_contrib both hold Project lead directly on p3. The route
    // (AQU-285) refuses a non-Owner changing a member at or above their own level.
    await env.AQUILLA_PG.prepare(
      "INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ('p3', 3, 500, 1), ('p3', 4, 500, 1)",
    ).run()
    const { status, body } = await preview("org_lead", { place: { type: "project", id: "p3" }, roleLevel: 300, person: person("org_contrib") })
    expect(status).toBe(403)
    expect(body.code).toBe("target_outranks")
    expect(body.cap).toBe(500)
  })

  it("a project lead learns nothing about places, people or orgs their lenses do not show: one identical refusal", async () => {
    // direct_above leads p1 (direct 600) and sees only fixture/translators › p1.
    // Removing the place gate, the person gate or the org gate makes one of these differ.
    const asLead = async (orgId: number, body: object) => {
      const res = await app.request(
        `/api/v2/orgs/${orgId}/access/preview`,
        { method: "POST", headers: { ...authHeader(await jwtFor("direct_above")), "Content-Type": "application/json" }, body: JSON.stringify(body) },
        env,
      )
      return { status: res.status, body: await res.json() }
    }
    const visible = { place: { type: "project", id: "p1" }, roleLevel: 100 }
    const answers = await Promise.all([
      asLead(FIXTURE_ORG_ID, { ...visible, place: { type: "project", id: "p2" }, person: person("team_only") }), // hidden project
      asLead(FIXTURE_ORG_ID, { ...visible, place: { type: "org", id: "1" }, person: person("team_only") }), // org they cannot see
      asLead(FIXTURE_ORG_ID, { ...visible, person: person("external") }), // person only on p2
      asLead(FIXTURE_ORG_ID, { ...visible, person: person("personal") }), // person in another org
      asLead(FIXTURE_ORG_ID, { ...visible, person: { userId: "999999" } }), // no such person
      asLead(2, { ...visible, person: person("team_only") }), // foreign org
      asLead(999999, { ...visible, person: person("team_only") }), // no such org
    ])
    for (const answer of answers) expect(answer).toEqual({ status: 403, body: { error: "no access to this roster" } })
    // The same lead, asking about a visible place and a visible person, is answered.
    const ok = await asLead(FIXTURE_ORG_ID, { ...visible, person: person("team_only") })
    expect(ok.status).toBe(200)
  })

  it("previews someone outside the org when they are named by exact username, and the org grant makes them a member", async () => {
    const onProject = await preview("owner", { place: { type: "project", id: "p1" }, roleLevel: 500, person: { username: "Personal" } })
    expect(onProject.status).toBe(200)
    expect(levels(onProject.body.preview!)).toEqual({ p1: [null, 500] })
    expect(onProject.body.preview?.guest).toEqual({ before: true, after: true })
    const onOrg = await preview("owner", { place: { type: "org", id: "1" }, roleLevel: 600, person: { username: "personal" } })
    expect(onOrg.body.preview?.guest).toEqual({ before: true, after: false })
  })

  it("a username already on the viewer's lens is previewed with what they really hold", async () => {
    const byName = await preview("owner", { place: { type: "project", id: "p1" }, roleLevel: 300, person: { username: "team_only" } })
    const byId = await preview("owner", { place: { type: "project", id: "p1" }, roleLevel: 300, person: person("team_only") })
    expect(byName).toEqual(byId)
  })

  it("naming someone by username never tells a project lead that they hold access out of sight", async () => {
    // direct_above leads p1 and cannot see the org roster. "external" holds p2 and
    // "org_contrib" is an org member, both hidden; "personal" holds nothing here.
    const ask = (username: string) => preview("direct_above", { place: { type: "project", id: "p1" }, roleLevel: 100, person: { username } })
    const stranger = await ask("personal")
    expect(stranger.status).toBe(200)
    expect(await ask("external")).toEqual(stranger)
    expect(await ask("org_contrib")).toEqual(stranger)
    // Membership is unknown to this viewer, so the preview claims neither way.
    expect(stranger.body.preview?.guest).toEqual({ before: false, after: false })
  })

  it("a username is looked up only where the viewer may grant, and only so many times per window", async () => {
    const hidden = { status: 403, body: { error: "no access to this roster" } }
    const ask = (viewer: FixtureUser, place: { type: string; id: string }, username: string) =>
      preview(viewer, { place, roleLevel: 100, person: { username } })
    // A team direct_above is on but may not grant at: a real name and a made-up one answer alike.
    expect(await ask("direct_above", { type: "team", id: "1" }, "personal")).toEqual(hidden)
    expect(await ask("direct_above", { type: "team", id: "1" }, "nobody-here")).toEqual(hidden)
    expect(await ask("direct_above", { type: "project", id: "p1" }, "nobody-here")).toEqual(hidden)
    await env.AQUILLA_PG.prepare("UPDATE rate_limit_counters SET hits = 60 WHERE kind = 'access_named_person'").run()
    expect((await ask("direct_above", { type: "project", id: "p1" }, "personal")).status).toBe(429)
  })

  it("never names the org to a viewer without the org roster", async () => {
    const { body } = await preview("direct_above", { place: { type: "project", id: "p1" }, roleLevel: 100, person: person("team_only") })
    expect(JSON.stringify(body)).not.toContain("Fixture Org")
  })
})
