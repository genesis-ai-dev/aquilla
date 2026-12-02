import { env } from "cloudflare:test"
import { beforeEach, expect, it } from "vitest"
import app from "../index"
import { authHeader, jwtFor } from "./helpers/db"
import { seedAccessFixture } from "./helpers/access-fixture"

beforeEach(seedAccessFixture)

async function read(user: string, query = "") {
  return app.request("/api/v2/orgs/1/comments" + query, { headers: authHeader(await jwtFor(user)) }, env)
}

it("checks the org floor, excludes foreign and archived projects, and reports frozen ones", async () => {
  await env.AQUILLA_PG.prepare("UPDATE projects SET is_active = false WHERE id = 'p2'").run()
  await env.AQUILLA_PG.prepare(
    "INSERT INTO comments (project_id, comment_id, scope_kind, body, author_id, created_at, updated_at) SELECT id, 'same', 'project', id, '1', 1, 1 FROM projects",
  ).run()
  expect((await read("external")).status).toBe(403)
  expect((await read("org_lead")).status).toBe(403)
  expect((await read("maintainer", "?cursor=bad")).status).toBe(400)
  const response = await read("maintainer")
  expect(response.status).toBe(200)
  const body = await response.json() as { comments: { projectId: string }[]; failedProjects: string[] }
  expect(body.comments.map(c => c.projectId)).toEqual(["p1", "p3"])
  expect(body.failedProjects).toHaveLength(1)
})

it("rechecks permissions at the page boundary", async () => {
  await env.AQUILLA_PG.prepare(
    "INSERT INTO comments (project_id, comment_id, scope_kind, body, author_id, created_at, updated_at) SELECT 'p1', n::text, 'project', '', '1', 1, 1 FROM generate_series(1,201) n",
  ).run()
  const first = await (await read("maintainer")).json() as { comments: unknown[]; nextCursor: string }
  expect(first.comments).toHaveLength(200)
  const query = "?" + new URLSearchParams({ cursor: first.nextCursor })
  expect(await (await read("maintainer", query)).json()).toMatchObject({ comments: [expect.anything()], nextCursor: null })
  await env.AQUILLA_PG.prepare("UPDATE org_members SET role_level = 100 WHERE user_id = 2 AND org_id = 1").run()
  expect((await read("maintainer", query)).status).toBe(403)
})
