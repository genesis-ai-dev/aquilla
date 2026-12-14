// OPS-64: the smart-edits router resolved BOTH of its write floors with bare
// `resolveProjectRole`, which pushes { source: "platform", level: 700 } for
// every platform operator. On a tenant project an un-elevated operator holds
// no genuine grant at all, so platform power is the only thing that admits
// them — and it cleared both floors:
//
//   * POST /feedback (ROLE.VIEWER 100) writes a smart_edit_feedback row
//     attributed to the operator. A `dismiss` is counter-evidence the scorer
//     reads (lib/smart-edits/suggest.ts), so the row steers what the tenant's
//     translators are shown next.
//   * POST /llm (ROLE.CONTRIBUTOR 400) makes a paid OpenRouter call billed to
//     the PROJECT's org — `SELECT org_id FROM projects` — not the caller's.
//
// POST /api/v1/ai/transcript-cleanup is a line-for-line copy of /llm's
// authorization + billing preamble (same CONTRIBUTOR floor, same refusal
// wording, same `SELECT org_id FROM projects`, same "llm" rail), so it is
// closed and covered here rather than left as a known-identical hole.
//
// The rule under test: on these writes platform power is stripped unless
// the session is elevated (`resolveProjectWriteRole`), then the route's own
// floor is re-applied to the genuine role. `/suggest` stays open as a read,
// as AQU-2003 priced un-elevated platform access.
//
// Base test allowlist is ADMIN_EMAILS=root@example.com (pg-test-env), so the
// seeded "root" user is the platform admin.

import { env } from "cloudflare:test"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import app from "../index"
import { authHeader, jwtFor, seedUser } from "./helpers/db"
import { ROLE } from "../types"

const ROOT_ID = 7
const TENANT = "se-tenant"
const OWN = "se-root-own"

const sql = (query: string, ...binds: unknown[]) =>
  env.AQUILLA_PG.prepare(query)
    .bind(...binds)
    .run()

/** The meter off + an org_billing row is the shape paid-llm-paths.test.ts
 *  uses: it lets a genuinely-authorised caller reach the model, so a 403 in
 *  this file is always the authorization gate and never a billing refusal. */
function llmEnv(): typeof env {
  return Object.assign(Object.create(env), {
    OPENROUTER_API_KEY: "test-key",
    OPENROUTER_BASE_URL: "http://127.0.0.1:9456/api/v1/",
    AI_BUDGET_ENFORCE: "false",
    BILLING_METER_MODE: "off",
  })
}

beforeEach(async () => {
  env.ADMIN_REQUIRE_ELEVATION = "true"
  await seedUser(1, "tenant-owner")
  await seedUser(2, "tenant-contributor")
  await seedUser(3, "tenant-viewer")
  await seedUser(ROOT_ID, "root")

  // Org 1 is a tenant root reaches only through platform power. Org 2 is
  // root's own, where they hold a genuine Contributor grant — the control.
  await sql(
    `INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Tenant Org', 1), (2, 'Root Org', ?)`,
    ROOT_ID,
  )
  await sql(`INSERT INTO org_billing (org_id, tier) VALUES (1, 'free'), (2, 'free')`)
  await sql(
    `INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (1, 1, 700, 1), (2, ?, 400, ?)`,
    ROOT_ID,
    ROOT_ID,
  )
  await sql(
    `INSERT INTO projects (id, name, org_id, created_by) VALUES (?, 'Tenant', 1, 1), (?, 'Root Own', 2, ?)`,
    TENANT,
    OWN,
    ROOT_ID,
  )
  await sql(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES
       (?, 2, ?, 1), (?, 3, ?, 1), (?, ?, ?, ?)`,
    TENANT,
    ROLE.CONTRIBUTOR,
    TENANT,
    ROLE.VIEWER,
    OWN,
    ROOT_ID,
    ROLE.CONTRIBUTOR,
    ROOT_ID,
  )
})

afterEach(() => {
  env.ADMIN_REQUIRE_ELEVATION = undefined
  vi.restoreAllMocks()
})

const feedback = (jwt: string, projectId: string, action: "accept" | "dismiss" = "dismiss") =>
  app.request(
    "/api/v1/ai/smart-edits/feedback",
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        fileId: "f1",
        cellId: "c3",
        oldNorm: "the lord",
        newNorm: "yahweh",
        action,
        tier: "memory",
      }),
    },
    env,
  )

const llm = (jwt: string, projectId: string, e = llmEnv()) =>
  app.request(
    "/api/v1/ai/smart-edits/llm",
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        fileId: "f1",
        cellId: "c3",
        source: "יְהוָה רֹעִי",
        target: "the Lord is my shepherd",
      }),
    },
    e,
  )

const cleanup = (jwt: string, projectId: string, e = llmEnv()) =>
  app.request(
    "/api/v1/ai/transcript-cleanup",
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, heard: "the lord is my shepherd" }),
    },
    e,
  )

const suggest = (jwt: string, projectId: string) =>
  app.request(
    "/api/v1/ai/smart-edits/suggest",
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        cells: [{ fileId: "f1", cellId: "c3", source: "יְהוָה רֹעִי", target: "the Lord is my shepherd" }],
        verify: false,
      }),
    },
    env,
  )

const feedbackRows = async (projectId: string): Promise<{ user_id: string; action: string }[]> => {
  const { results } = await env.AQUILLA_PG.prepare(
    "SELECT user_id, action FROM smart_edit_feedback WHERE project_id = ?",
  )
    .bind(projectId)
    .all<{ user_id: string; action: string }>()
  return results ?? []
}

const modelReply = () =>
  new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ edits: [{ old: "the Lord", new: "Yahweh", reason: "r" }] }) } }],
      usage: { cost: 0.0004 },
    }),
    { status: 200 },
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

describe("OPS-64 — smart-edits writes need elevation for platform power", () => {
  it("refuses an un-elevated operator's feedback row on a tenant project", async () => {
    const res = await feedback(await jwtFor("root"), TENANT)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      error: "permission_denied",
      message: "Project access is required.",
    })
    // The steering row itself is what matters, not just the status.
    expect(await feedbackRows(TENANT)).toEqual([])
  })

  it("refuses an un-elevated operator's paid LLM call on a tenant project, before the model is called", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => modelReply())
    const res = await llm(await jwtFor("root"), TENANT)
    expect(res.status).toBe(403)
    // Asserted on the BODY, not the status: a billing refusal is also a 403,
    // and this must be the authorization gate.
    expect(await res.json()).toEqual({
      error: "permission_denied",
      message: "Contributor access is required.",
    })
    // Nothing was spent on the tenant's org.
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  // ── controls: these pass before the fix and must keep passing ──────────

  it("leaves the tenant's own contributor alone", async () => {
    const jwt = await jwtFor("tenant-contributor")
    expect((await feedback(jwt, TENANT)).status).toBe(200)
    expect(await feedbackRows(TENANT)).toEqual([{ user_id: "2", action: "dismiss" }])

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => modelReply())
    expect((await llm(jwt, TENANT)).status).toBe(200)
  })

  it("keeps the below-floor refusals byte-identical", async () => {
    const viewer = await jwtFor("tenant-viewer")
    // A Viewer may send feedback (the floor is VIEWER) but not spend credits.
    expect((await feedback(viewer, TENANT)).status).toBe(200)
    const res = await llm(viewer, TENANT)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      error: "permission_denied",
      message: "Contributor access is required.",
    })

    // A stranger to the project is refused as before.
    await seedUser(9, "outsider")
    expect((await feedback(await jwtFor("outsider"), TENANT)).status).toBe(403)
  })

  it("lets the operator write un-elevated on their OWN org's project", async () => {
    // The point of roleWithoutUnelevatedAdmin: strip the superpower, not the
    // request. Root genuinely holds Contributor in org 2.
    const root = await jwtFor("root")
    expect((await feedback(root, OWN)).status).toBe(200)
    expect(await feedbackRows(OWN)).toEqual([{ user_id: String(ROOT_ID), action: "dismiss" }])

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => modelReply())
    expect((await llm(root, OWN)).status).toBe(200)
  })

  it("admits an ELEVATED operator on the tenant project, and the write then happens", async () => {
    const root = await jwtFor("root")
    await elevate(root)

    expect((await feedback(root, TENANT, "accept")).status).toBe(200)
    expect(await feedbackRows(TENANT)).toEqual([{ user_id: String(ROOT_ID), action: "accept" }])

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => modelReply())
    expect((await llm(root, TENANT)).status).toBe(200)
    expect(fetchSpy).toHaveBeenCalled()
  })

  it("refuses an un-elevated operator's transcript cleanup, the same paid rail", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => modelReply())
    const res = await cleanup(await jwtFor("root"), TENANT)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      error: "permission_denied",
      message: "Contributor access is required.",
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("leaves transcript cleanup working for the tenant's contributor and the elevated operator", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => modelReply())
    expect((await cleanup(await jwtFor("tenant-contributor"), TENANT)).status).toBe(200)

    const root = await jwtFor("root")
    // Un-elevated on root's OWN org project: admitted on the genuine grant.
    expect((await cleanup(root, OWN)).status).toBe(200)
    await elevate(root)
    expect((await cleanup(root, TENANT)).status).toBe(200)
  })

  it("leaves the /suggest read open, as AQU-2003 priced it", async () => {
    const res = await suggest(await jwtFor("root"), TENANT)
    expect(res.status).toBe(200)
  })
})
