// OPS-65: the five paid AI rails OPS-64 handed forward.
//
// OPS-64 closed `ai-smart-edits.ts` and `ai-transcript-cleanup.ts` and found
// its fix was a class, not a coincidence: a grep for its exact shape —
// `SELECT org_id FROM projects` feeding `admitPaidCall`/`creditGuard`, with
// the authority resolved by bare `resolveProjectRole` — matched five more
// route modules. `resolveProjectRole` pushes { source: "platform", level: 700 }
// for every platform operator, so in each of them the payer is read off the
// PROJECT while the authority is satisfied by power that reaches every project
// on the platform.
//
// Closed here, each on its own terms rather than by the same swap:
//
//   * import-classify.ts      POST /api/v1/import/classify          (500)
//   * import-recording-names  POST /api/v1/import/recording-names   (500)
//                             POST/DELETE …/recording-names/saved   (500 + org)
//   * transcription.ts        POST /api/v1/audio/transcriptions      (400)
//                             POST /api/v1/audio/transcriptions/warm (400)
//   * agent.ts                POST /api/v1/ai/agent/run              (any role)
//   * chat.ts                 POST /api/v1/chat/completions      (attribution)
//
// Three of these are NOT a plain floor swap, and those three are the point of
// this file:
//
//   * chat.ts resolves a role only to decide WHO PAYS — it never refuses on
//     it. De-escalating there de-attributes instead of refusing: the spend
//     falls back to org 0 rather than a tenant's ledger. The project-less path
//     must keep working.
//   * import-recording-names.ts gates its saved-rule writes on a project floor
//     AND an org-membership check, and `getEffectiveOrgRole` answers
//     Math.max(membership ?? 0, 700) for an operator — so BOTH halves are
//     platform-winnable and stripping one leaves the gate open.
//   * transcription.ts's `memberMay` serves one write (warm, which starts a
//     paid GPU container) and one read (status). The decision cannot live
//     inside it unconditionally.
//
// Reads stay open on platform power, as AQU-2003 priced them: GET
// …/recording-names/saved, GET /api/v1/audio/transcriptions/status and GET
// /api/v1/ai/agent/runs are asserted as still-200 controls below.
//
// Base test allowlist is ADMIN_EMAILS=root@example.com (pg-test-env), so the
// seeded "root" user is the platform admin.

import { env } from "cloudflare:test"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import app from "../index"
import { authHeader, jwtFor, seedUser } from "./helpers/db"
import { ROLE } from "../types"
import { resetTranscriptionRateCache } from "../lib/billing/transcription-usage"

const ROOT_ID = 7
const TENANT = "pr-tenant"
const OWN = "pr-root-own"

const sql = (query: string, ...binds: unknown[]) =>
  env.AQUILLA_PG.prepare(query)
    .bind(...binds)
    .run()

/** The meter off + an org_billing row is the shape paid-llm-paths.test.ts and
 *  OPS-64's suite use: it lets a genuinely-authorised caller reach the model,
 *  so a 403 in this file is always the authorization gate and never a billing
 *  refusal. */
function llmEnv(extra: Record<string, unknown> = {}): typeof env {
  return Object.assign(Object.create(env), {
    OPENROUTER_API_KEY: "test-key",
    OPENROUTER_BASE_URL: "http://127.0.0.1:9456/api/v1/",
    AI_BUDGET_ENFORCE: "false",
    BILLING_METER_MODE: "off",
    ...extra,
  })
}

beforeEach(async () => {
  env.ADMIN_REQUIRE_ELEVATION = "true"
  await seedUser(1, "tenant-owner")
  await seedUser(2, "tenant-lead")
  await seedUser(3, "tenant-viewer")
  await seedUser(ROOT_ID, "root")

  // Org 1 is a tenant root reaches only through platform power. Org 2 is
  // root's own, where they hold a genuine Project Lead grant — the control
  // that proves this strips the superpower, not the request.
  await sql(
    `INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Tenant Org', 1), (2, 'Root Org', ?)`,
    ROOT_ID,
  )
  await sql(`INSERT INTO org_billing (org_id, tier) VALUES (1, 'free'), (2, 'free')`)
  // tenant-lead is a member of org 1 as well as of the project: keeping a
  // naming for the team requires BOTH (mayChangeSaved), and a project-only
  // lead is refused there for reasons that predate this pass.
  await sql(
    `INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (1, 1, 700, 1), (1, 2, ?, 1), (2, ?, 700, ?)`,
    ROLE.PROJECT_LEAD,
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
    ROLE.PROJECT_LEAD,
    TENANT,
    ROLE.VIEWER,
    OWN,
    ROOT_ID,
    ROLE.PROJECT_LEAD,
    ROOT_ID,
  )
})

afterEach(() => {
  env.ADMIN_REQUIRE_ELEVATION = undefined
  resetTranscriptionRateCache()
  vi.restoreAllMocks()
})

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

// Each call gets a FRESH Response: a `Response` body is single-use, and the
// `mockResolvedValue(oneResponse)` idiom hands every call the same object, so
// a second upstream call reads a drained body and the route answers 502
// (the trap OPS-64 recorded while writing its own suite).
const modelReply = (content: string) => async () =>
  new Response(
    JSON.stringify({
      choices: [{ message: { content, role: "assistant" } }],
      usage: { cost: 0.0004, prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  )

// ───────────────────────────────────────────────────────────────────────────
// import-classify.ts — POST /api/v1/import/classify, floor MIN_IMPORT_ROLE
// ───────────────────────────────────────────────────────────────────────────

const classifyReply = modelReply(
  JSON.stringify({
    category: "scripture",
    confidence: 0.9,
    explanation: "verse per line",
    recipe: { name: "lines", inputFormat: "text", config: { recordMode: "line" } },
  }),
)

const classify = (jwt: string, projectId: string, e = llmEnv()) =>
  app.request(
    "/api/v1/import/classify",
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        fileName: "mat.txt",
        mime: "text/plain",
        sample: "In the beginning\nGod created\n",
      }),
      },
    e,
  )

describe("OPS-65 — import classify is a paid call billed to the project's org", () => {
  it("refuses an un-elevated operator on a tenant project, before the model is called", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(classifyReply)
    const res = await classify(await jwtFor("root"), TENANT)
    expect(res.status).toBe(403)
    // Asserted on the BODY, not the status: a billing refusal is also a 403,
    // and this must be the authorization gate.
    expect(await res.json()).toEqual({
      error: "project_lead_required",
      message: "Project Lead access is required to import files.",
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("leaves the tenant's own lead, root's own project, and an elevated operator alone", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(classifyReply)
    expect((await classify(await jwtFor("tenant-lead"), TENANT)).status).toBe(200)

    const root = await jwtFor("root")
    // Un-elevated on root's OWN org project: admitted on the genuine grant.
    expect((await classify(root, OWN)).status).toBe(200)
    await elevate(root)
    expect((await classify(root, TENANT)).status).toBe(200)
  })

  it("keeps the below-floor refusal byte-identical for an ordinary viewer", async () => {
    const res = await classify(await jwtFor("tenant-viewer"), TENANT)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      error: "project_lead_required",
      message: "Project Lead access is required to import files.",
    })
  })
})

// ───────────────────────────────────────────────────────────────────────────
// import-recording-names.ts — the paid ask AND the saved-rule writes, whose
// gate has a project half and an org half, both platform-winnable.
// ───────────────────────────────────────────────────────────────────────────

const GOOD_RULE = {
  templates: [{ pattern: "{book}-ch{chapter}_v{verse}" }],
  books: { Mt: "MAT" },
  explanation: "Mt is Matthew, then the chapter and the verse.",
}
const SAVED = "/api/v1/import/recording-names/saved"

const askNames = (jwt: string, projectId: string, e = llmEnv()) =>
  app.request(
    "/api/v1/import/recording-names",
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        names: ["Mt-ch19_v01.ogg", "Mt-ch19_v02.ogg"],
        outline: "MAT (Matthew): verses per chapter 25,23,17",
      }),
    },
    e,
  )

const keepRule = (jwt: string, projectId: string) =>
  app.request(
    SAVED,
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, shapes: ["mt-ch#_v#.ogg"], rule: GOOD_RULE }),
    },
    llmEnv(),
  )

const forgetRule = (jwt: string, projectId: string) =>
  app.request(
    SAVED,
    {
      method: "DELETE",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, shapes: ["mt-ch#_v#.ogg"] }),
    },
    llmEnv(),
  )

const readSaved = (jwt: string, projectId: string) =>
  app.request(`${SAVED}?projectId=${projectId}`, { headers: authHeader(jwt) }, llmEnv())

const storedShapes = async (orgId: number): Promise<string[]> => {
  const row = await env.AQUILLA_PG.prepare("SELECT settings FROM org_settings WHERE org_id = ?")
    .bind(orgId)
    .first<{ settings: string }>()
  const saved = (JSON.parse(row?.settings ?? "{}") as { recordingNameRules?: Record<string, unknown> })
    .recordingNameRules
  return Object.keys(saved ?? {}).sort()
}

const namesReply = modelReply(JSON.stringify({ templates: [{ pattern: "{book}-ch{chapter}_v{verse}" }], books: { Mt: "MAT" } }))

describe("OPS-65 — recording-name rules: the paid ask and the team's saved rules", () => {
  it("refuses an un-elevated operator's paid ask on a tenant project", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(namesReply)
    const res = await askNames(await jwtFor("root"), TENANT)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      error: "project_lead_required",
      message: "Project Lead access is required to import files.",
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("refuses an un-elevated operator keeping or forgetting a tenant team's rule", async () => {
    const root = await jwtFor("root")
    const kept = await keepRule(root, TENANT)
    expect(kept.status).toBe(403)
    expect(await kept.json()).toEqual({
      error: "project_lead_required",
      message: "Project Lead access is required to keep a naming for the team.",
    })
    // The org_settings row itself is what matters, not just the status.
    expect(await storedShapes(1)).toEqual([])

    // And the destructive twin: a rule the tenant's own lead kept stays kept.
    expect((await keepRule(await jwtFor("tenant-lead"), TENANT)).status).toBe(200)
    expect(await storedShapes(1)).toEqual(["mt-ch#_v#.ogg"])
    expect((await forgetRule(root, TENANT)).status).toBe(403)
    expect(await storedShapes(1)).toEqual(["mt-ch#_v#.ogg"])
  })

  it("strips the ORG half of the gate too, not just the project floor", async () => {
    // The decisive case for the second de-escalation. Give root a GENUINE
    // Project Lead grant on the tenant project, so the project half is
    // satisfied without platform power — but leave them out of org 1. The org
    // check is then the only thing standing, and `getEffectiveOrgRole` hands a
    // platform operator Math.max(membership ?? 0, 700), which clears it.
    await sql(
      `INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES (?, ?, ?, 1)`,
      TENANT,
      ROOT_ID,
      ROLE.PROJECT_LEAD,
    )
    const root = await jwtFor("root")
    const res = await keepRule(root, TENANT)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      error: "org_member_required",
      message: "Only a member of the project's organization can keep a naming for the team.",
    })
    expect(await storedShapes(1)).toEqual([])
  })

  it("leaves the tenant's lead, root's own org and an elevated operator alone", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(namesReply)
    expect((await askNames(await jwtFor("tenant-lead"), TENANT)).status).toBe(200)

    const root = await jwtFor("root")
    // Root genuinely owns org 2 and leads its project: un-elevated is fine.
    expect((await askNames(root, OWN)).status).toBe(200)
    expect((await keepRule(root, OWN)).status).toBe(200)
    expect(await storedShapes(2)).toEqual(["mt-ch#_v#.ogg"])

    await elevate(root)
    expect((await askNames(root, TENANT)).status).toBe(200)
    expect((await keepRule(root, TENANT)).status).toBe(200)
    expect(await storedShapes(1)).toEqual(["mt-ch#_v#.ogg"])
  })

  it("keeps the saved-rule READ open, and stops it advertising a button that now refuses", async () => {
    const root = await jwtFor("root")
    const res = await readSaved(root, TENANT)
    // The read itself stays open on platform power, as AQU-2003 priced it.
    expect(res.status).toBe(200)
    // But `canKeep` drives the preview's "Forget this naming for the team"
    // affordance, and its contract is "by the same gate as those routes".
    expect(await res.json()).toEqual({ rules: {}, canKeep: false })

    // Elevated, the same read offers the button — and the write then works.
    await elevate(root)
    const elevated = await readSaved(root, TENANT)
    expect(((await elevated.json()) as { canKeep: boolean }).canKeep).toBe(true)
  })

  it("still says canKeep for the tenant's own lead", async () => {
    const res = await readSaved(await jwtFor("tenant-lead"), TENANT)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { canKeep: boolean }).canKeep).toBe(true)
  })
})

// ───────────────────────────────────────────────────────────────────────────
// transcription.ts — a paid GPU rail. One write and one read share a helper.
// ───────────────────────────────────────────────────────────────────────────

const audio = { data: "", format: "wav" as const }

beforeAll(async () => {
  const producerPath = new URL("../../../src/lib/audio/transcription-request.ts", import.meta.url)
    .pathname
  const { buildTranscriptionRequest } = await import(producerPath)
  audio.data = (await buildTranscriptionRequest(new Float32Array(16000), TENANT)).input_audio.data
})

const asrEnv = () =>
  llmEnv({ OPENROUTER_BASE_URL: "https://upstream.example/api/v1/", OPENROUTER_API_KEY: "platform-secret" })

const transcribeReq = (jwt: string, projectId: string) =>
  app.request(
    "/api/v1/audio/transcriptions",
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, input_audio: audio }),
    },
    asrEnv(),
  )

const warmReq = (jwt: string, projectId: string) =>
  app.request(
    "/api/v1/audio/transcriptions/warm",
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, model: "ctc" }),
    },
    asrEnv(),
  )

const statusReq = (jwt: string, projectId: string) =>
  app.request(
    `/api/v1/audio/transcriptions/status?projectId=${projectId}&model=ctc`,
    { headers: authHeader(jwt) },
    asrEnv(),
  )

describe("OPS-65 — transcription: the write spends GPU, the read does not", () => {
  it("refuses an un-elevated operator's transcription on a tenant project, before any spend", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    const res = await transcribeReq(await jwtFor("root"), TENANT)
    expect(res.status).toBe(403)
    // This route's own wording, NOT the internal twin's `permission_denied`.
    expect(await res.json()).toEqual({ error: "forbidden" })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("refuses an un-elevated operator's warm-up, which starts a paid GPU container", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    const res = await warmReq(await jwtFor("root"), TENANT)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: "forbidden" })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("keeps the status READ open to an un-elevated operator — the helper's two callers differ", async () => {
    // The whole reason `memberMay` took a `write` flag. Not configured here,
    // so the proxy answers 503 — but it got PAST the role gate, which is the
    // claim. A 403 would mean the read had been closed along with the write.
    const res = await statusReq(await jwtFor("root"), TENANT)
    expect(res.status).not.toBe(403)
  })

  it("leaves a tenant contributor and root's own project alone", async () => {
    // The tenant's lead (500) is above TRANSCRIBE_MIN_ROLE (400).
    const lead = await transcribeReq(await jwtFor("tenant-lead"), TENANT)
    expect(lead.status).not.toBe(403)
    const own = await transcribeReq(await jwtFor("root"), OWN)
    expect(own.status).not.toBe(403)
  })

  it("admits an elevated operator on the tenant project", async () => {
    const root = await jwtFor("root")
    await elevate(root)
    const res = await transcribeReq(root, TENANT)
    expect(res.status).not.toBe(403)
  })

  it("still refuses a tenant viewer below the floor, byte-identically", async () => {
    const res = await transcribeReq(await jwtFor("tenant-viewer"), TENANT)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: "forbidden" })
  })
})

// ───────────────────────────────────────────────────────────────────────────
// agent.ts — a run stages changesets, spends the "agent" rail, and carries
// `role.level` into the loop as the agent's OWN commit authority.
// ───────────────────────────────────────────────────────────────────────────

const runAgent = (jwt: string, projectId: string) =>
  app.request(
    "/api/v1/ai/agent/run",
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        messages: [{ role: "user", content: "Draft the empty verses in this chapter" }],
      }),
    },
    llmEnv(),
  )

describe("OPS-65 — an agent run is a write on the tenant's money and the tenant's text", () => {
  it("refuses an un-elevated operator's run on a tenant project", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(modelReply("done"))
    const res = await runAgent(await jwtFor("root"), TENANT)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: "forbidden", message: "No access to this project" })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("leaves root's own project and an elevated operator alone", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(modelReply("done"))
    const root = await jwtFor("root")
    expect((await runAgent(root, OWN)).status).not.toBe(403)
    await elevate(root)
    expect((await runAgent(root, TENANT)).status).not.toBe(403)
  })

  it("keeps the /runs ledger READ open — one of the two sites is not a write", async () => {
    // The ledger recorded agent.ts as "TWO resolve sites". The second is a
    // read-only rollup, and it stays on bare `resolveProjectRole`.
    const res = await app.request(
      `/api/v1/ai/agent/runs?projectId=${TENANT}`,
      { headers: authHeader(await jwtFor("root")) },
      llmEnv(),
    )
    expect(res.status).toBe(200)
  })
})

// ───────────────────────────────────────────────────────────────────────────
// chat.ts — the one that de-attributes instead of refusing.
// ───────────────────────────────────────────────────────────────────────────

const chat = (jwt: string, projectId?: string) =>
  app.request(
    "/api/v1/chat/completions",
    {
      method: "POST",
      headers: { ...authHeader(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "anthropic/claude-sonnet-4.5",
        messages: [{ role: "user", content: "Hello" }],
        stream: false,
        ...(projectId ? { projectId } : {}),
      }),
    },
    llmEnv({ OPENROUTER_BASE_URL: undefined }),
  )

const llmLedger = async (): Promise<Array<{ org_id: number; user_id: number }>> => {
  const res = await env.AQUILLA_PG.prepare(
    `SELECT org_id, user_id FROM org_credit_usage_daily WHERE rail = 'llm'`,
  ).all<{ org_id: number; user_id: number }>()
  return res.results ?? []
}

describe("OPS-65 — chat spend attribution is itself a write on the tenant's plan", () => {
  it("stops an un-elevated operator's chat billing the tenant's org", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(modelReply("OK"))
    const res = await chat(await jwtFor("root"), TENANT)
    // Chat is never refused on attribution — that is this route's contract,
    // and AQU-414's own rule is that attribution must never break chat.
    expect(res.status).toBe(200)
    // It lands on org 0, the no-org fallback, instead of the tenant's ledger.
    expect(await llmLedger()).toEqual([{ org_id: 0, user_id: ROOT_ID }])
  })

  it("still bills the tenant's own lead to the tenant's org", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(modelReply("OK"))
    expect((await chat(await jwtFor("tenant-lead"), TENANT)).status).toBe(200)
    expect(await llmLedger()).toEqual([{ org_id: 1, user_id: 2 }])
  })

  it("leaves the project-less path exactly as it was", async () => {
    // The gate must not refuse a chat that names no project: the helper
    // returns before any role is resolved.
    vi.spyOn(globalThis, "fetch").mockImplementation(modelReply("OK"))
    expect((await chat(await jwtFor("root"))).status).toBe(200)
    expect(await llmLedger()).toEqual([{ org_id: 0, user_id: ROOT_ID }])
  })

  it("still bills an elevated operator to the project's org", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(modelReply("OK"))
    const root = await jwtFor("root")
    await elevate(root)
    expect((await chat(root, TENANT)).status).toBe(200)
    expect(await llmLedger()).toEqual([{ org_id: 1, user_id: ROOT_ID }])
  })

  it("still bills root's own org for root's own project", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(modelReply("OK"))
    expect((await chat(await jwtFor("root"), OWN)).status).toBe(200)
    expect(await llmLedger()).toEqual([{ org_id: 2, user_id: ROOT_ID }])
  })
})
