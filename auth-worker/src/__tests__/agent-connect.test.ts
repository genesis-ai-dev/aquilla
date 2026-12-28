import { env } from "cloudflare:test"
import { describe, it, expect, vi } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"
import { sha256Hex, validateApiCredential } from "../../../db/shared/api-credentials"
const client_id = "aquilla-agent"
const grant_type = "urn:ietf:params:oauth:grant-type:device_code"
async function post(path: string, data: object, jwt?: string) {
  return app.request(`/api/v2/agent-connect/${path}`, { method: "POST",
    headers: jwt ? authHeader(jwt) : { "Content-Type": "application/json" },
    body: JSON.stringify(data) }, env)
}
async function start(scope = "ask", project_id?: string) {
  const response = await post("device_authorization", { client_id, agent_name: "Test agent", scope, project_id })
  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toBe("no-store")
  return await response.json() as { device_code: string; user_code: string; verification_uri_complete: string; expires_in: number }
}
const poll = (device_code: string) => post("token", { client_id, grant_type, device_code })
async function seed() {
  await seedUser(1, "alice"); await seedUser(2, "bob")
  await env.AQUILLA_PG.prepare("INSERT INTO projects (id, name, created_by) VALUES ('p', 'Project', 1)").run()
  // AQU-2357: creation writes this Owner row. created_by grants nothing.
  await env.AQUILLA_PG.prepare(
    "INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ('p', 1, 700, 1)",
  ).run()
  return jwtFor("alice")
}
const approve = (user_code: string, jwt: string, project_id = "p") => post("decision", {
  user_code, approve: true, code_confirmed: true, project_id,
}, jwt)
describe("browser authorization → existing credential consumer", () => {
  it("delivers one scoped non-expiring credential to the agent, revocable through existing controls", async () => {
    const jwt = await seed(); const request = await start()
    expect(request.verification_uri_complete).toContain("/connect-agent#user_code=")
    expect(request.verification_uri_complete).not.toContain(request.device_code)
    expect(await (await post("request", { user_code: request.user_code }, jwt)).json()).toMatchObject({ serverTime: expect.any(Number), agentName: "Test agent", mode: "ask" })
    expect(await (await approve(request.user_code, jwt)).json()).toEqual({ status: "approved" })
    const response = await poll(request.device_code)
    expect(response.status).toBe(200)
    const token = await response.json() as { access_token: string; credential_id: string; expires_in?: number }
    // Perpetual by design: an agent set up once (e.g. as an MCP server) keeps
    // working until the human revokes it — no silent 30-day breakage.
    expect(token.expires_in).toBeUndefined()
    expect(await env.AQUILLA_PG.prepare("SELECT expires_at FROM api_credentials WHERE id = ?")
      .bind(token.credential_id).first()).toEqual({ expires_at: null })
    expect(await validateApiCredential(env.AQUILLA_PG, token.access_token)).toMatchObject({ userId: "1", mode: "ask", projectId: "p" })
    expect(await (await poll(request.device_code)).json()).toEqual({ error: "expired_token" })
    const rows = JSON.stringify(await env.AQUILLA_PG.prepare("SELECT * FROM agent_authorizations").all())
    for (const secret of [request.device_code, request.user_code, token.access_token]) expect(rows).not.toContain(secret)
    const revoked = await app.request(`/api/v2/credentials/${token.credential_id}`, { method: "DELETE", headers: authHeader(jwt) }, env)
    expect(revoked.status).toBe(200)
    expect(await validateApiCredential(env.AQUILLA_PG, token.access_token)).toBeNull()
  })
  it("keeps a request approvable for a day, because the human is often away when the agent asks", async () => {
    const jwt = await seed(); const request = await start()
    expect(request.expires_in).toBe(86_400)
    // Age the row 23 hours instead of waiting.
    await env.AQUILLA_PG.prepare("UPDATE agent_authorizations SET expires_at = expires_at - interval '23 hours'").run()
    expect(await (await approve(request.user_code, jwt)).json()).toEqual({ status: "approved" })
    expect((await poll(request.device_code)).status).toBe(200)
  })
  it("enforces pending and polling slowdown", async () => {
    const request = await start()
    expect(await (await poll(request.device_code)).json()).toEqual({ error: "authorization_pending" })
    expect(await (await poll(request.device_code)).json()).toEqual({ error: "slow_down" })
    expect(await env.AQUILLA_PG.prepare("SELECT poll_interval FROM agent_authorizations").first()).toEqual({ poll_interval: 10 })
  })
  it("hands an approved credential to an agent that polled too eagerly", async () => {
    // The reported failure: an agent ignores slow_down, ratchets its interval,
    // and every later poll — including after approval — is refused as early.
    // Pacing exists to spare the server while pending, not to withhold a grant.
    const jwt = await seed(); const request = await start()
    for (let i = 0; i < 5; i++) await poll(request.device_code)
    expect(await (await poll(request.device_code)).json()).toEqual({ error: "slow_down" })
    await approve(request.user_code, jwt)
    const response = await poll(request.device_code)
    expect(response.status).toBe(200)
    expect(await response.json()).toHaveProperty("access_token")
  })
  it("keeps an approved grant redeemable after the agent's polling gave up", async () => {
    // A human who approves near the deadline then pastes "approved" to the
    // agent; approval must leave a fresh window for that one redemption.
    const jwt = await seed(); const request = await start()
    await env.AQUILLA_PG.prepare("UPDATE agent_authorizations SET expires_at = now() + interval '5 seconds'").run()
    await approve(request.user_code, jwt)
    const row = await env.AQUILLA_PG.prepare(
      "SELECT expires_at > now() + interval '23 hours' AS fresh FROM agent_authorizations").first()
    expect(row).toEqual({ fresh: true })
  })
  it("lets the approver, and only the approver, take back an approval before the agent collects it", async () => {
    const jwt = await seed(); const bob = await jwtFor("bob"); const request = await start()
    const grants = async (as: string) => (await (await app.request("/api/v2/agent-connect/grants",
      { headers: authHeader(as) }, env)).json() as { grants: { id: string }[] }).grants
    const revoke = async (as: string, id: string) => (await app.request(`/api/v2/agent-connect/grants/${id}`,
      { method: "DELETE", headers: authHeader(as) }, env)).status
    expect(await grants(jwt)).toEqual([])
    await approve(request.user_code, jwt)
    const [grant] = await grants(jwt)
    expect(await (await app.request("/api/v2/agent-connect/grants", { headers: authHeader(jwt) }, env)).json())
      .toMatchObject({ serverTime: expect.any(Number) })
    expect(grant).toMatchObject({ agentName: "Test agent", mode: "ask", projectId: "p", orgId: null })
    // The listed id must not work as the device code.
    expect((await poll(grant.id)).status).toBe(400)
    expect(await grants(bob)).toEqual([])
    expect(await revoke(bob, grant.id)).toBe(404)
    expect(await revoke(jwt, grant.id)).toBe(200)
    expect(await grants(jwt)).toEqual([])
    expect(await (await poll(request.device_code)).json()).toEqual({ error: "access_denied" })
    expect(await env.AQUILLA_PG.prepare("SELECT id FROM api_credentials").first()).toBeNull()
  })
  it("does not claim to have revoked a grant the agent already collected", async () => {
    const jwt = await seed(); const request = await start()
    await approve(request.user_code, jwt)
    const id = await sha256Hex(request.device_code)
    expect((await poll(request.device_code)).status).toBe(200)
    const response = await app.request(`/api/v2/agent-connect/grants/${id}`, { method: "DELETE", headers: authHeader(jwt) }, env)
    expect(response.status).toBe(404)
  })
  it("denial is terminal", async () => {
    const jwt = await seed(); const request = await start()
    expect((await post("decision", { user_code: request.user_code, approve: false }, jwt)).status).toBe(200)
    expect(await (await poll(request.device_code)).json()).toEqual({ error: "access_denied" })
    expect((await approve(request.user_code, jwt)).status).toBe(400)
  })
  it("rejects expired consent and redemption", async () => {
    const jwt = await seed(); const request = await start()
    await env.AQUILLA_PG.prepare("UPDATE agent_authorizations SET expires_at = now() - interval '1 second'").run()
    expect((await approve(request.user_code, jwt)).status).toBe(400)
    expect(await (await poll(request.device_code)).json()).toEqual({ error: "expired_token" })
  })
  it("requires login, code confirmation, current permission and the requested project", async () => {
    const jwt = await seed(); const request = await start("act", "p")
    expect((await approve(request.user_code, "invalid")).status).toBe(401)
    expect((await post("decision", { user_code: request.user_code, approve: true, project_id: "p" }, jwt)).status).toBe(400)
    expect((await approve(request.user_code, await jwtFor("bob"))).status).toBe(403)
    expect((await approve(request.user_code, jwt, "different")).status).toBe(403)
    expect((await approve(request.user_code, jwt)).status).toBe(200)
    await env.AQUILLA_PG.prepare("UPDATE projects SET archived_at = now() WHERE id = 'p'").run()
    expect(await (await poll(request.device_code)).json()).toEqual({ error: "access_denied" })
  })
  it("concurrent redemption creates at most one credential", async () => {
    const jwt = await seed(); const request = await start(); await approve(request.user_code, jwt)
    const responses = await Promise.all([poll(request.device_code), poll(request.device_code)])
    expect(responses.filter(r => r.status === 200)).toHaveLength(1)
    expect(await env.AQUILLA_PG.prepare("SELECT count(*)::int AS n FROM api_credentials").first()).toEqual({ n: 1 })
  })
  it("a password reset withdraws agent access that was approved but not yet collected", async () => {
    // Someone holding a stolen session approves their own device code, the
    // owner resets the password, and the agent then collects a fresh
    // non-expiring credential minted AFTER the reset revoked the others.
    const jwt = await seed(); const request = await start(); await approve(request.user_code, jwt)
    await env.AQUILLA_PG.prepare(
      `INSERT INTO mcp_oauth_codes (code_hash, client_id, client_name, redirect_uri, code_challenge, user_id, mode, project_id, expires_at)
       VALUES ('h', 'c', 'Host', 'https://host.example/cb', 'x', '1', 'ask', 'p', now() + interval '5 minutes')`).run()
    await env.AQUILLA_PG.prepare(
      "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (1, ?, now() + interval '1 hour')",
    ).bind(await sha256Hex("reset-token")).run()
    const reset = await app.request("/api/v2/auth/password-reset/reset", { method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", token: "reset-token", new_password: "NewPassword123!" }) }, env)
    expect(reset.status).toBe(200)
    expect(await (await poll(request.device_code)).json()).toEqual({ error: "expired_token" })
    expect(await env.AQUILLA_PG.prepare("SELECT count(*)::int AS n FROM api_credentials").first()).toEqual({ n: 0 })
    expect(await env.AQUILLA_PG.prepare("SELECT count(*)::int AS n FROM mcp_oauth_codes").first()).toEqual({ n: 0 })
  })
  it("requires maintainer for act mode and throttles public initiation", async () => {
    await seed()
    await env.AQUILLA_PG.prepare("INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ('p', 2, 400, 1)").run()
    const bob = await jwtFor("bob")
    const act = await start("act", "p")
    expect((await approve(act.user_code, bob)).status).toBe(403)
    const ask = await start("ask", "p")
    expect((await approve(ask.user_code, bob)).status).toBe(200)
    await env.AQUILLA_PG.prepare("INSERT INTO auth_rate_limit_events (kind, identifier, success) SELECT 'agent_authorize', 'ip:local', 1 FROM generate_series(1, 20)").run()
    expect((await post("device_authorization", { client_id, agent_name: "CLI" })).status).toBe(429)
  })
  it("rejects code lookup without a browser session", async () => {
    const grant = await start()
    expect((await post("request", { user_code: grant.user_code })).status).toBe(401)
    expect((await post("decision", { user_code: grant.user_code, approve: true, project_id: "p", code_confirmed: true })).status).toBe(401)
  })
  it("mints the mode the human granted, not the one the agent asked for", async () => {
    // The consent screen is the authority on autonomy: an agent that asked for
    // ask must be grantable act, and an agent that asked for act must be
    // downgradable, without either re-running the flow.
    const jwt = await seed(); const request = await start("ask")
    expect((await post("decision", { user_code: request.user_code, approve: true,
      code_confirmed: true, project_id: "p", mode: "act" }, jwt)).status).toBe(200)
    const token = await (await poll(request.device_code)).json() as { access_token: string; scope: string }
    expect(token.scope).toBe("act")
    expect(await validateApiCredential(env.AQUILLA_PG, token.access_token)).toMatchObject({ mode: "act", projectId: "p" })
  })
  it("checks the granted mode's floor, not the requested mode's", async () => {
    // Bob is a contributor: enough for ask, never enough for act — including
    // when the agent politely asked for ask and Bob reaches for act.
    await seed()
    await env.AQUILLA_PG.prepare("INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ('p', 2, 400, 1)").run()
    const bob = await jwtFor("bob"); const request = await start("ask")
    expect((await post("decision", { user_code: request.user_code, approve: true,
      code_confirmed: true, project_id: "p", mode: "act" }, bob)).status).toBe(403)
    expect((await post("decision", { user_code: request.user_code, approve: true,
      code_confirmed: true, project_id: "p", mode: "ask" }, bob)).status).toBe(200)
  })
  it("grants org scope when the agent pinned nothing", async () => {
    await seedUser(1, "alice")
    await env.AQUILLA_PG.prepare("INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Come and See', 1)").run()
    await env.AQUILLA_PG.prepare("INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (1, 1, 700, 1)").run()
    const jwt = await jwtFor("alice"); const request = await start("act")
    expect((await post("decision", { user_code: request.user_code, approve: true,
      code_confirmed: true, org_id: "1", mode: "act" }, jwt)).status).toBe(200)
    const token = await (await poll(request.device_code)).json() as { access_token: string; org_id: string; project_id: string | null }
    expect(token).toMatchObject({ org_id: "1", project_id: null })
    expect(await validateApiCredential(env.AQUILLA_PG, token.access_token)).toMatchObject({ mode: "act", orgId: "1" })
  })
  it("refuses org scope below the mode's floor", async () => {
    await seedUser(1, "alice"); await seedUser(2, "bob")
    await env.AQUILLA_PG.prepare("INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Come and See', 1)").run()
    await env.AQUILLA_PG.prepare("INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (1, 2, 400, 1)").run()
    const bob = await jwtFor("bob")
    const act = await start("act")
    expect((await post("decision", { user_code: act.user_code, approve: true, code_confirmed: true, org_id: "1" }, bob)).status).toBe(403)
    const ask = await start("ask")
    expect((await post("decision", { user_code: ask.user_code, approve: true, code_confirmed: true, org_id: "1" }, bob)).status).toBe(200)
  })
  it("keeps a requested project pinned and takes exactly one scope", async () => {
    // The pin is the agent's guarantee that approval means what it asked for;
    // silently widening it to the whole org would grant beyond what was shown.
    const jwt = await seed()
    await env.AQUILLA_PG.prepare("INSERT INTO organizations (id, name, owner_user_id) VALUES (1, 'Come and See', 1)").run()
    await env.AQUILLA_PG.prepare("INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (1, 1, 700, 1)").run()
    const pinned = await start("ask", "p")
    expect((await post("decision", { user_code: pinned.user_code, approve: true, code_confirmed: true, org_id: "1" }, jwt)).status).toBe(403)
    const open = await start("ask")
    // Neither scope, and both scopes, are equally malformed.
    expect((await post("decision", { user_code: open.user_code, approve: true, code_confirmed: true }, jwt)).status).toBe(400)
    expect((await post("decision", { user_code: open.user_code, approve: true, code_confirmed: true, org_id: "1", project_id: "p" }, jwt)).status).toBe(400)
  })
  it("supports form requests and rejects unknown client IDs", async () => {
    const response = await app.request("/api/v2/agent-connect/device_authorization", { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id, agent_name: "CLI" }).toString() }, env)
    expect(response.status).toBe(200)
    expect((await post("device_authorization", { client_id: "unknown", agent_name: "CLI" })).status).toBe(400)
  })
})

it("still returns a usable device request when old authorization cleanup fails", async () => {
  const jwt = await seed()
  const db = env.AQUILLA_PG
  const prepare = db.prepare.bind(db)
  const spy = vi.spyOn(db, "prepare").mockImplementation(sql => {
    if (sql.includes("DELETE FROM agent_authorizations WHERE expires_at")) throw new Error("pruning unavailable")
    return prepare(sql)
  })
  try {
    const request = await start()
    expect((await approve(request.user_code, jwt)).status).toBe(200)
    expect((await poll(request.device_code)).status).toBe(200)
  } finally { spy.mockRestore() }
})
