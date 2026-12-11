// Per-project model pins (GET/PUT /api/v2/admin/project-models) and proof that
// a pin reaches the model actually served: chat for the chat role, the
// brief-summary render for the agent role.
//
// WHY these behaviours are pinned: a pin spends the platform's key on a model
// an admin chose for one project. It must stay admin-only, never name a model
// the AI guard would reject, leave every other project on the platform default,
// and survive an unrelated save of the settings form it shares a row with.
//
// "root" is the platform admin (ADMIN_EMAILS in pg-test-env); elevation is
// unset here so admin routes are exercised directly.

import { env } from "cloudflare:test"
import { describe, it, expect, afterEach, vi } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"
import { applyProjectModelChange } from "../lib/project-models"

const DEFAULT = "openai/gpt-5.6-luna" // env DEFAULT_LLM_MODEL in pg-test-env
const PIN = "anthropic/claude-haiku-4-5"
const OTHER = "anthropic/claude-sonnet-4.5"
const PROJECT = "proj-pinned"
const UNPINNED = "proj-plain"

const listPins = (jwt: string) =>
  app.request("/api/v2/admin/project-models", { headers: authHeader(jwt) }, env)

const putPin = (jwt: string, projectId: string, body: Record<string, unknown>) =>
  app.request(
    `/api/v2/admin/project-models/${projectId}`,
    { method: "PUT", headers: authHeader(jwt), body: JSON.stringify(body) },
    env,
  )

const patchSettings = (jwt: string, body: Record<string, unknown>) =>
  app.request(
    "/api/v2/admin/settings",
    { method: "PATCH", headers: authHeader(jwt), body: JSON.stringify(body) },
    env,
  )

const getSettings = async (jwt: string) =>
  (await (
    await app.request("/api/v2/admin/settings", { headers: authHeader(jwt) }, env)
  ).json()) as {
    version: number
    settings: { projectModels?: Record<string, { chatModel?: string; agentModel?: string }> }
  }

async function seedProjects(): Promise<string> {
  await seedUser(1, "wendi")
  await seedUser(7, "root")
  await env.AQUILLA_PG.prepare(
    `INSERT INTO projects (id, name, org_id, created_by) VALUES (?, 'Pinned', NULL, 1), (?, 'Plain', NULL, 1)`,
  )
    .bind(PROJECT, UNPINNED)
    .run()
  return jwtFor("root")
}

/** Mock OpenRouter, capturing each forwarded model. */
function mockUpstream(models: string[]) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    models.push(JSON.parse(String(init?.body)).model as string)
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "OK", role: "assistant" } }], usage: {} }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  })
}

const chatEnv = () => Object.assign(Object.create(env), { OPENROUTER_API_KEY: "test-key" })

const chat = (jwt: string, body: Record<string, unknown>) =>
  app.request(
    "/api/v1/chat/completions",
    {
      method: "POST",
      headers: authHeader(jwt),
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], stream: false, ...body }),
    },
    chatEnv(),
  )

afterEach(() => {
  vi.restoreAllMocks()
})

describe("GET/PUT /api/v2/admin/project-models", () => {
  it("a non-admin can neither read nor set pins (403)", async () => {
    await seedProjects()
    const jwt = await jwtFor("wendi")
    expect((await listPins(jwt)).status).toBe(403)
    expect((await putPin(jwt, PROJECT, { chatModel: PIN })).status).toBe(403)
  })

  it("lists every project unpinned until an admin pins one", async () => {
    const jwt = await seedProjects()
    const body = (await (await listPins(jwt)).json()) as {
      version: number
      projects: { id: string; name: string; chatModel: string | null; agentModel: string | null }[]
    }
    expect(body.version).toBe(0)
    expect(body.projects.map((p) => p.id).sort()).toEqual([PROJECT, UNPINNED].sort())
    expect(body.projects.every((p) => p.chatModel === null && p.agentModel === null)).toBe(true)
  })

  it("pins one role, leaves the other alone, and reports the new settings version", async () => {
    const jwt = await seedProjects()
    const res = await putPin(jwt, PROJECT, { chatModel: PIN })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ projectId: PROJECT, chatModel: PIN, agentModel: null, version: 1 })

    // A second role on the same project keeps the first.
    const second = await putPin(jwt, PROJECT, { agentModel: OTHER })
    expect(await second.json()).toEqual({ projectId: PROJECT, chatModel: PIN, agentModel: OTHER, version: 2 })

    const listed = (await (await listPins(jwt)).json()) as {
      projects: { id: string; chatModel: string | null; agentModel: string | null }[]
    }
    expect(listed.projects.find((p) => p.id === PROJECT)).toMatchObject({ chatModel: PIN, agentModel: OTHER })
    expect(listed.projects.find((p) => p.id === UNPINNED)).toMatchObject({ chatModel: null, agentModel: null })
  })

  it("clearing the last role removes the project's entry entirely", async () => {
    const jwt = await seedProjects()
    await putPin(jwt, PROJECT, { chatModel: PIN })
    const cleared = await putPin(jwt, PROJECT, { chatModel: null })
    expect(cleared.status).toBe(200)
    expect(await cleared.json()).toMatchObject({ chatModel: null, agentModel: null })
    expect((await getSettings(jwt)).settings.projectModels).toBeUndefined()
  })

  it("rejects a model outside the allowed list, and the server-pick aliases (400)", async () => {
    const jwt = await seedProjects()
    for (const model of ["evil/unlisted-model", "default"]) {
      const res = await putPin(jwt, PROJECT, { chatModel: model })
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: string }).error).toBe("model_not_allowed")
    }
    expect((await getSettings(jwt)).settings.projectModels).toBeUndefined()
  })

  it("rejects an unknown project (404) and an empty body (400)", async () => {
    const jwt = await seedProjects()
    expect((await putPin(jwt, "no-such-project", { chatModel: PIN })).status).toBe(404)
    expect((await putPin(jwt, PROJECT, {})).status).toBe(400)
  })

  it("records an audit-log row naming the project", async () => {
    const jwt = await seedProjects()
    await putPin(jwt, PROJECT, { chatModel: PIN })
    const row = await env.AQUILLA_PG.prepare(
      `SELECT detail FROM admin_audit_log WHERE action = 'project_model.update'`,
    ).first<{ detail: string }>()
    expect(JSON.parse(row!.detail)).toEqual({ projectId: PROJECT, chatModel: PIN })
  })
})

describe("pins and the settings form share one row", () => {
  it("an unrelated settings save keeps every pin", async () => {
    const jwt = await seedProjects()
    await putPin(jwt, PROJECT, { chatModel: PIN })
    const { version } = await getSettings(jwt)
    const res = await patchSettings(jwt, { aiUserDailyLimit: 50, ifMatchVersion: version })
    expect(res.status).toBe(200)
    expect((await getSettings(jwt)).settings.projectModels).toEqual({ [PROJECT]: { chatModel: PIN } })
  })

  it("refuses to shrink the allowed list below a pinned model", async () => {
    const jwt = await seedProjects()
    await putPin(jwt, PROJECT, { agentModel: PIN })
    const { version } = await getSettings(jwt)
    const res = await patchSettings(jwt, { allowedModels: [DEFAULT], ifMatchVersion: version })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string; message: string }
    expect(body.error).toBe("model_not_allowed")
    expect(body.message).toContain(PROJECT)
  })
})

describe("a pin reaches the model actually served", () => {
  it("chat: the pinned project gets its model, every other request the default", async () => {
    const jwt = await seedProjects()
    await putPin(jwt, PROJECT, { chatModel: PIN })
    const forwarded: string[] = []
    mockUpstream(forwarded)
    const wendi = await jwtFor("wendi")

    expect((await chat(wendi, { model: "default", projectId: PROJECT })).status).toBe(200)
    expect((await chat(wendi, { model: "default", projectId: UNPINNED })).status).toBe(200)
    expect((await chat(wendi, { model: "default" })).status).toBe(200)
    expect(forwarded).toEqual([PIN, DEFAULT, DEFAULT])
  })

  it("chat: an explicitly requested model still beats the pin", async () => {
    const jwt = await seedProjects()
    await putPin(jwt, PROJECT, { chatModel: PIN })
    const forwarded: string[] = []
    mockUpstream(forwarded)
    await chat(await jwtFor("wendi"), { model: OTHER, projectId: PROJECT })
    expect(forwarded).toEqual([OTHER])
  })

  it("chat: an agent-only pin does not change what chat serves", async () => {
    const jwt = await seedProjects()
    await putPin(jwt, PROJECT, { agentModel: PIN })
    const forwarded: string[] = []
    mockUpstream(forwarded)
    await chat(await jwtFor("wendi"), { model: "default", projectId: PROJECT })
    expect(forwarded).toEqual([DEFAULT])
  })

  it("chat: a pinned project sits out a 100% A/B experiment", async () => {
    const jwt = await seedProjects()
    await putPin(jwt, PROJECT, { chatModel: PIN })
    const { version } = await getSettings(jwt)
    const ab = await patchSettings(jwt, {
      abTest: { enabled: true, challengerModel: OTHER, trafficPct: 100 },
      ifMatchVersion: version,
    })
    expect(ab.status).toBe(200)
    const forwarded: string[] = []
    mockUpstream(forwarded)
    const wendi = await jwtFor("wendi")

    const pinned = await chat(wendi, { model: "default", projectId: PROJECT })
    expect(pinned.headers.get("X-AB-Request-Id")).toBeNull()
    const plain = await chat(wendi, { model: "default", projectId: UNPINNED })
    expect(plain.headers.get("X-AB-Arm")).toBe("challenger")
    expect(forwarded).toEqual([PIN, OTHER])
  })

  it("agent: the brief-summary render runs on the project's agent pin", async () => {
    const jwt = await seedProjects()
    // The render needs the MAINTAINER role, resolved from membership.
    await env.AQUILLA_PG.prepare(
      `INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, 1, 600), (?, 1, 600)`,
    )
      .bind(PROJECT, UNPINNED)
      .run()
    await putPin(jwt, PROJECT, { agentModel: PIN })
    const forwarded: string[] = []
    mockUpstream(forwarded)
    const agentEnv = Object.assign(Object.create(env), {
      OPENROUTER_API_KEY: "test-key",
      OPENROUTER_BASE_URL: "https://mock-openrouter",
    })
    const brief = (projectId: string) =>
      app.request(
        "/api/v1/ai/agent/internal/brief-summary",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.SYNC_SECRET_KEY}` },
          body: JSON.stringify({ projectId, userId: 1, l2Markdown: "# Translation Brief\n\nPlain speech." }),
        },
        agentEnv,
      )

    expect((await brief(PROJECT)).status).toBe(200)
    expect((await brief(UNPINNED)).status).toBe(200)
    expect(forwarded).toEqual([PIN, DEFAULT])
  })
})

describe("applyProjectModelChange", () => {
  it("leaves an omitted role untouched and never mutates its input", () => {
    const before = { a: { chatModel: "x", agentModel: "y" } }
    const after = applyProjectModelChange(before, "a", { chatModel: "z" })
    expect(after).toEqual({ a: { chatModel: "z", agentModel: "y" } })
    expect(before).toEqual({ a: { chatModel: "x", agentModel: "y" } })
  })

  it("treats null and the empty string as clear, dropping an emptied entry", () => {
    const start = { a: { chatModel: "x", agentModel: "y" }, b: { chatModel: "k" } }
    expect(applyProjectModelChange(start, "a", { chatModel: "" })).toEqual({
      a: { agentModel: "y" },
      b: { chatModel: "k" },
    })
    expect(applyProjectModelChange(start, "b", { chatModel: null })).toEqual({
      a: { chatModel: "x", agentModel: "y" },
    })
  })
})
