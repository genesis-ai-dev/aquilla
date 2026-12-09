// OPSEC review 2026-12-07 (OPS-63): the create-lane offer list is a roster
// read, and it was gated only by the project's language floor.
//
// `GET /api/v2/projects/:id/lanes/grant-candidates` (AQU-2355) returns
// `username` and `displayName` for every direct member below Maintainer who
// holds a grant on another target lane, so the create-lane step can offer them
// the new one. Its only gate was `denyLanguageWrite` — the org's
// `languageEditMinRole`, PROJECT_LEAD (500) unless an org stored something
// stricter.
//
// AQU-1308 says the floor on naming a project's members is the LOWER of the
// org's `rosterViewMinRole` (AQU-485, default 600) and its `assignmentMinRole`
// (AQU-1037, default 500), raised by the project's own stricter value
// (AQU-1771) — and that an org which "genuinely wants the roster hidden from
// its leads must raise `assignmentMinRole` to match". On the defaults that
// resolves to 500, the same as the language floor, so this finding is not
// about the default path and this suite pins that first. It bites where
// someone deliberately set one of those two controls:
//
//   * the org raised `assignmentMinRole` — the documented way to hide the
//     roster from leads — and the offer list kept naming people to them;
//   * the project closed its own roster, which is the case AQU-1771 added
//     `stricterProjectFloor` for in the first place ("that would let a project
//     lead read a roster the project closed to them").
//
// Both are checked here as a READ and as a WRITE: `POST /lanes` validates its
// `grants` picks against the same offer, so a hidden person must also be
// un-grantable rather than merely unlisted.

import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import app from "../index"
import { authHeader, jwtFor, seedUser } from "./helpers/db"

const PROJECT = "p-roster-floor"

const sql = (query: string, ...binds: unknown[]) =>
  env.AQUILLA_PG.prepare(query)
    .bind(...binds)
    .run()

/**
 * 1 = org owner (700), 2 = project lead (500), 3 = contributor (400) holding
 * the one existing lane — the person the offer list names — and 4 = org
 * maintainer (600), who is above the lane wall and is never offered.
 */
beforeEach(async () => {
  await seedUser(1, "owner")
  await seedUser(2, "lead")
  await seedUser(3, "carla")
  await seedUser(4, "maintainer")
  await sql("INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Org', 1)")
  await sql(
    `INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES
       (1, 1, 700, 1), (1, 4, 600, 1)`,
  )
  await sql(
    "INSERT INTO projects (id, name, org_id, created_by) VALUES (?, 'Roster floor', 1, 1)",
    PROJECT,
  )
  await sql(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES
       (?, 1, 700, 1), (?, 2, 500, 1), (?, 3, 400, 1)`,
    PROJECT,
    PROJECT,
    PROJECT,
  )
  await sql(
    `INSERT INTO lanes (id, project_id, role, language, name, legacy_tag, position) VALUES
       ('rf-src', ?, 'source', 'Greek', NULL, NULL, 0),
       ('rf-fr', ?, 'target', 'French', 'French', 'French', 1)`,
    PROJECT,
    PROJECT,
  )
  // The lead needs the lane to read it at all (below Maintainer), and carla
  // holding it is what makes her a candidate.
  await sql(
    `INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level, granted_by) VALUES
       (?, 2, 'rf-fr', 500, 1), (?, 3, 'rf-fr', 400, 1)`,
    PROJECT,
    PROJECT,
  )
})

const setOrgSettings = (settings: Record<string, unknown>) =>
  sql(
    `INSERT INTO org_settings (org_id, settings, version, updated_by) VALUES (1, ?, 0, 1)
       ON CONFLICT (org_id) DO UPDATE SET settings = EXCLUDED.settings`,
    JSON.stringify(settings),
  )

const setProjectSettings = (settings: Record<string, unknown>) =>
  sql(
    `INSERT INTO project_settings (project_id, settings, version, updated_by) VALUES (?, ?, 1, 1)
       ON CONFLICT (project_id) DO UPDATE SET settings = EXCLUDED.settings`,
    PROJECT,
    JSON.stringify(settings),
  )

const candidates = async (
  as: string,
): Promise<{ status: number; people: string[]; teams: unknown[]; rosterHidden?: boolean }> => {
  const res = await app.request(
    `/api/v2/projects/${PROJECT}/lanes/grant-candidates`,
    { headers: authHeader(await jwtFor(as)) },
    env,
  )
  const body = (await res.json().catch(() => ({}))) as {
    people?: { username: string }[]
    teams?: unknown[]
    rosterHidden?: boolean
  }
  return {
    status: res.status,
    people: (body.people ?? []).map((person) => person.username),
    teams: body.teams ?? [],
    ...(body.rosterHidden === undefined ? {} : { rosterHidden: body.rosterHidden }),
  }
}

const createLaneGrantingCarla = (as: string) =>
  app.request(
    `/api/v2/projects/${PROJECT}/lanes`,
    {
      method: "POST",
      headers: authHeader(jwtCacheBust(as)),
      body: JSON.stringify({ name: "Amharic", language: "Amharic", grants: { userIds: [3] } }),
    },
    env,
  )

/** `jwtFor` is async; keep the call sites readable without a second await. */
let tokens: Record<string, string> = {}
const jwtCacheBust = (as: string): string => tokens[as] as string
beforeEach(async () => {
  tokens = {
    owner: await jwtFor("owner"),
    lead: await jwtFor("lead"),
    maintainer: await jwtFor("maintainer"),
  }
})

const lanesOf = async (userId: number): Promise<string[]> => {
  const rows = await env.AQUILLA_PG.prepare(
    "SELECT lane FROM project_member_lane_roles WHERE project_id = ? AND user_id = ? ORDER BY lane",
  )
    .bind(PROJECT, userId)
    .all<{ lane: string }>()
  return (rows.results ?? []).map((row) => row.lane)
}

describe("OPS-63 — the create-lane offer list respects the project-roster floor", () => {
  it("on the defaults a lead is still offered the project's people", async () => {
    // The whole point of the AQU-1308 carve-out: assignmentMinRole (500) is
    // below rosterViewMinRole (600), so a lead may name members. Nothing about
    // this path changes.
    expect(await candidates("lead")).toEqual({ status: 200, people: ["carla"], teams: [] })
  })

  it("and still grants them the new lane", async () => {
    const res = await createLaneGrantingCarla("lead")
    expect(res.status).toBe(201)
    expect((await lanesOf(3)).length).toBe(2)
  })

  describe("the org raised assignmentMinRole to hide the roster from its leads", () => {
    beforeEach(() => setOrgSettings({ assignmentMinRole: 600 }))

    it("the lead is named nobody", async () => {
      expect(await candidates("lead")).toEqual({
        status: 200,
        people: [],
        teams: [],
        rosterHidden: true,
      })
    })

    it("and cannot grant the new lane to someone they may not name", async () => {
      const res = await createLaneGrantingCarla("lead")
      expect(res.status).toBe(400)
      expect(await lanesOf(3)).toEqual(["rf-fr"])
    })

    it("a maintainer, who is above that floor, is still named them", async () => {
      // Everyone below Maintainer holding another lane, the lead included —
      // the offer list excludes only the caller.
      expect(await candidates("maintainer")).toEqual({
        status: 200,
        people: ["carla", "lead"],
        teams: [],
      })
    })
  })

  describe("the project closed its own roster (AQU-1771)", () => {
    beforeEach(() => setProjectSettings({ rosterViewMinRole: 700 }))

    it("the lead is named nobody", async () => {
      const res = await candidates("lead")
      expect(res.people).toEqual([])
      expect(res.rosterHidden).toBe(true)
    })

    it("nor is the maintainer, who is also below an owner-only roster", async () => {
      expect((await candidates("maintainer")).people).toEqual([])
    })

    it("the owner still is", async () => {
      expect((await candidates("owner")).people).toEqual(["carla", "lead"])
    })
  })
})
