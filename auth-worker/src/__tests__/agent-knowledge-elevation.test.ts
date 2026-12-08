// [Pen test 2026-12-08] The agent-knowledge routers — agent-memory (and the
// project brief it hosts), scene-briefs, style-rules and agent-artifacts —
// resolved their WRITE floors with bare `resolveProjectRole`, which gives every
// platform admin { source: "platform", level: 700 }. An un-elevated operator
// session could therefore propose AND approve a `decisions/` memory on any
// tenant's project, and approving one appends to that project's
// `translationInstructions` (db/shared/agent-memory.ts → project-facts-write),
// which ride in every drafting prompt. OPS-62 closed exactly that write on
// `PATCH /settings`; this was the side door around it.
//
// The rule under test: on these writes, platform power is stripped unless the
// session is elevated (`resolveProjectWriteRole`), then each route's own floor
// is re-applied to the genuine role. Reads stay open, as AQU-2003 priced them.
//
// Base test allowlist is ADMIN_EMAILS=root@example.com (pg-test-env), so the
// seeded "root" user is the platform admin.

import { env } from "cloudflare:test"
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"
import { ROLE } from "../types"

const ROOT_ID = 7

const sql = (query: string, ...binds: unknown[]) =>
  env.AQUILLA_PG.prepare(query)
    .bind(...binds)
    .run()

beforeEach(async () => {
  env.ADMIN_REQUIRE_ELEVATION = "true"
  await seedUser(1, "tenant-owner")
  await seedUser(2, "tenant-lead")
  await seedUser(ROOT_ID, "root")

  // Org 1 is a tenant root reaches only through platform power. Org 2 is
  // root's own, where they hold a genuine Project Lead grant — the control.
  await sql(
    `INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Tenant Org', 1), (2, 'Root Org', ?)`,
    ROOT_ID,
  )
  await sql(
    `INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES
       (1, 1, 700, 1), (1, 2, 500, 1), (2, ?, 600, ?)`,
    ROOT_ID,
    ROOT_ID,
  )
  await sql(
    `INSERT INTO projects (id, name, org_id, created_by) VALUES ('kb', 'Tenant', 1, 1), ('root-kb', 'Root', 2, ?)`,
    ROOT_ID,
  )
  await sql(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES
       ('kb', 2, ?, 1), ('root-kb', ?, ?, ?)`,
    ROLE.PROJECT_LEAD,
    ROOT_ID,
    ROLE.PROJECT_LEAD,
    ROOT_ID,
  )
})

afterEach(() => {
  env.ADMIN_REQUIRE_ELEVATION = undefined
})

const call = async (jwt: string, method: string, path: string, body?: unknown): Promise<Response> =>
  app.request(
    `/api/v2/projects/${path}`,
    {
      method,
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )

const elevate = async (jwt: string) => {
  const req = await app.request(
    "/api/v2/admin/elevation/request",
    { method: "POST", headers: authHeader(jwt) },
    env,
  )
  const { devCode } = (await req.json()) as { devCode?: string }
  const res = await app.request(
    "/api/v2/admin/elevation/verify",
    { method: "POST", headers: authHeader(jwt), body: JSON.stringify({ code: devCode }) },
    env,
  )
  expect(res.status).toBe(200)
}

const instructionsOf = async (projectId: string): Promise<string | undefined> => {
  const row = await env.AQUILLA_PG.prepare("SELECT settings FROM project_settings WHERE project_id = ?")
    .bind(projectId)
    .first<{ settings: string }>()
  return (JSON.parse(row?.settings ?? "{}") as { translationInstructions?: string }).translationInstructions
}

const propose = async (jwt: string, projectId: string, content: string): Promise<Response> =>
  call(jwt, "POST", `${projectId}/agent-memory`, { path: "decisions/x.md", content })

const memoryIdOf = async (res: Response): Promise<string> =>
  ((await res.json()) as { memoryId: string }).memoryId

const styleRule = { instruction: "Always say LORD.", category: "terminology", scope: "global" }

describe("agent-knowledge writes need elevation for platform power", () => {
  it("refuses an un-elevated operator's decision approval on a tenant project", async () => {
    const lead = await jwtFor("tenant-lead")
    const root = await jwtFor("root")

    // The tenant's own lead proposes; the operator tries to approve it.
    const memoryId = await memoryIdOf(await propose(lead, "kb", "Decision — Render Lord as Boss."))
    const review = await call(root, "POST", `kb/agent-memory/${memoryId}/review`, { action: "approve" })
    expect(review.status).toBe(403)
    expect(await instructionsOf("kb")).toBeUndefined()

    // Nor can the operator propose, edit, or touch the brief.
    expect((await propose(root, "kb", "Decision — planted.")).status).toBe(403)
    expect((await call(root, "PATCH", `kb/agent-memory/${memoryId}`, { content: "edited" })).status).toBe(403)
    expect((await call(root, "PUT", "kb/brief", { content: "planted brief", ifMatchVersion: 0 })).status).toBe(403)
  })

  it("refuses an un-elevated operator's style-rule proposal on a tenant project", async () => {
    const root = await jwtFor("root")
    expect((await call(root, "POST", "kb/style-rules", styleRule)).status).toBe(403)
  })

  it("keeps reads open to an un-elevated operator", async () => {
    const root = await jwtFor("root")
    expect((await call(root, "GET", "kb/agent-memory")).status).toBe(200)
    expect((await call(root, "GET", "kb/style-rules")).status).toBe(200)
    expect((await call(root, "GET", "kb/scene-briefs")).status).toBe(200)
  })

  it("lets an elevated operator approve", async () => {
    const lead = await jwtFor("tenant-lead")
    const root = await jwtFor("root")
    await elevate(root)
    const memoryId = await memoryIdOf(await propose(lead, "kb", "Decision — Keep verse numbers."))
    const review = await call(root, "POST", `kb/agent-memory/${memoryId}/review`, { action: "approve" })
    expect(review.status).toBe(200)
    expect(await instructionsOf("kb")).toBe("Keep verse numbers.")
  })

  it("leaves an operator's genuine grant on their own project working", async () => {
    const root = await jwtFor("root")
    const proposed = await propose(root, "root-kb", "Decision — Use guillemets.")
    expect(proposed.status).toBe(201)
    const review = await call(root, "POST", `root-kb/agent-memory/${await memoryIdOf(proposed)}/review`, {
      action: "approve",
    })
    expect(review.status).toBe(200)
    expect((await call(root, "POST", "root-kb/style-rules", styleRule)).status).toBe(201)
  })

  it("leaves an ordinary tenant lead unaffected", async () => {
    const lead = await jwtFor("tenant-lead")
    const memoryId = await memoryIdOf(await propose(lead, "kb", "Decision — Say Señor."))
    expect((await call(lead, "POST", `kb/agent-memory/${memoryId}/review`, { action: "approve" })).status).toBe(200)
    expect((await call(lead, "POST", "kb/style-rules", styleRule)).status).toBe(201)
  })
})
