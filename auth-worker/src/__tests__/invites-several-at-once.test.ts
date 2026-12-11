// AQU-2844: several invites sent to one person at the same time.
//
// People & access writes one invite per place, so giving a person two
// languages of one project sends two invites for that project. Each invite is
// a promise the inviter made; accepting the second must not be a silent no-op
// just because the first already made the person a member. These tests mint
// the invites together and redeem them through both accept routes (JoinPage
// calls /invites/:token/accept first, /projects/accept-invite as fallback).
import { env } from "cloudflare:test"
import { describe, it, expect, beforeEach } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"

async function seed(): Promise<void> {
  await seedUser(1, "alice")
  await seedUser(2, "bob")
  await env.AQUILLA_PG.prepare(
    "UPDATE users SET email_verified_at = CURRENT_TIMESTAMP WHERE id = 2",
  ).run()
  await env.AQUILLA_PG.prepare(
    "INSERT INTO projects (id, name, org_id, created_by) VALUES ('p1', 'Project p1', NULL, 1)",
  ).run()
  await env.AQUILLA_PG.prepare(
    "INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ('p1', 1, 700, 1)",
  ).run()
  for (const [id, name] of [["lane-es", "Spanish"], ["lane-fr", "French"], ["lane-de", "German"]]) {
    await env.AQUILLA_PG.prepare(
      "INSERT INTO lanes (id, project_id, role, name, legacy_tag, position) VALUES (?, 'p1', 'target', ?, NULL, 0)",
    )
      .bind(id, name)
      .run()
  }
}

async function mint(body: Record<string, unknown>): Promise<string> {
  const res = await app.request(
    "/api/v2/projects/p1/invites",
    {
      method: "POST",
      headers: authHeader(await jwtFor("alice")),
      body: JSON.stringify({ email: "bob@example.com", role: 400, ...body }),
    },
    env,
  )
  expect(res.status).toBe(200)
  return ((await res.json()) as { token: string }).token
}

type AcceptRoute = "multi" | "single"

async function accept(route: AcceptRoute, token: string): Promise<Response> {
  const headers = authHeader(await jwtFor("bob"))
  return route === "multi"
    ? app.request(`/api/v2/invites/${token}/accept`, { method: "POST", headers }, env)
    : app.request(
        "/api/v2/projects/accept-invite",
        { method: "POST", headers, body: JSON.stringify({ token }) },
        env,
      )
}

async function scopes(): Promise<string[]> {
  const { results } = await env.AQUILLA_PG.prepare(
    "SELECT value FROM project_member_scopes WHERE project_id = 'p1' AND user_id = 2 AND kind = 'lane' ORDER BY value",
  ).all<{ value: string }>()
  return (results ?? []).map((r) => r.value)
}

async function grants(): Promise<string[]> {
  const { results } = await env.AQUILLA_PG.prepare(
    "SELECT lane FROM project_member_lane_roles WHERE project_id = 'p1' AND user_id = 2 ORDER BY lane",
  ).all<{ lane: string }>()
  return (results ?? []).map((r) => r.lane)
}

async function role(): Promise<number | undefined> {
  const row = await env.AQUILLA_PG.prepare(
    "SELECT role_level FROM project_members WHERE project_id = 'p1' AND user_id = 2",
  ).first<{ role_level: number }>()
  return row?.role_level
}

describe.each<AcceptRoute>(["multi", "single"])(
  "AQU-2844 two invites to one project, sent together (%s accept)",
  (route) => {
    beforeEach(seed)

    it("gives the person both languages when the invites are accepted one after the other", async () => {
      const [es, fr] = await Promise.all([
        mint({ scopeLanes: ["lane-es"] }),
        mint({ scopeLanes: ["lane-fr"] }),
      ])
      expect((await accept(route, es)).status).toBe(200)
      expect((await accept(route, fr)).status).toBe(200)
      // The second invite used to be stamped used while granting nothing.
      expect(await scopes()).toEqual(["lane-es", "lane-fr"])
      expect(await grants()).toEqual(["lane-es", "lane-fr"])
    })

    it("gives the person both languages when the invites are accepted at the same moment", async () => {
      const [es, fr] = await Promise.all([
        mint({ scopeLanes: ["lane-es"] }),
        mint({ scopeLanes: ["lane-fr"] }),
      ])
      const results = await Promise.all([accept(route, es), accept(route, fr)])
      expect(results.map((r) => r.status)).toEqual([200, 200])
      expect(await scopes()).toEqual(["lane-es", "lane-fr"])
      expect(await grants()).toEqual(["lane-es", "lane-fr"])
    })

    it("opens every language when a whole-project invite follows a one-language invite", async () => {
      const [es, all] = await Promise.all([
        mint({ scopeLanes: ["lane-es"] }),
        mint({ allCurrentLanes: true }),
      ])
      expect((await accept(route, es)).status).toBe(200)
      expect((await accept(route, all)).status).toBe(200)
      expect(await scopes()).toEqual([])
      expect(await grants()).toEqual(["lane-de", "lane-es", "lane-fr"])
    })

    it("keeps every language when a one-language invite follows a whole-project invite", async () => {
      const [all, es] = await Promise.all([
        mint({ allCurrentLanes: true }),
        mint({ scopeLanes: ["lane-es"] }),
      ])
      expect((await accept(route, all)).status).toBe(200)
      expect((await accept(route, es)).status).toBe(200)
      // A narrower invite never takes away what a broader one gave.
      expect(await scopes()).toEqual([])
      expect(await grants()).toEqual(["lane-de", "lane-es", "lane-fr"])
    })

    it("adds no languages from an invite below the role the person already holds", async () => {
      // Role on a lane = max(project role, lane row). A contributor who gained
      // lanes from a viewer invite would write in them, which nobody offered.
      const [es, viewerAll, viewerFr] = await Promise.all([
        mint({ role: 400, scopeLanes: ["lane-es"] }),
        mint({ role: 100, allCurrentLanes: true }),
        mint({ role: 100, scopeLanes: ["lane-fr"] }),
      ])
      expect((await accept(route, es)).status).toBe(200)
      expect((await accept(route, viewerAll)).status).toBe(200)
      expect((await accept(route, viewerFr)).status).toBe(200)
      expect(await role()).toBe(400)
      expect(await scopes()).toEqual(["lane-es"])
      expect(await grants()).toEqual(["lane-es"])
    })

    it("keeps the higher role when two invites at different roles are accepted at the same moment", async () => {
      const [viewer, contributor] = await Promise.all([
        mint({ role: 100, scopeLanes: ["lane-es"] }),
        mint({ role: 400, scopeLanes: ["lane-es"] }),
      ])
      const results = await Promise.all([accept(route, viewer), accept(route, contributor)])
      expect(results.map((r) => r.status)).toEqual([200, 200])
      expect(await role()).toBe(400)
    })
  },
)
