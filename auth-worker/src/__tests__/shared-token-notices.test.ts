import { env } from "cloudflare:test"
import { beforeEach, expect, it, vi } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"
import { sendSharedExpiryReminders } from "../lib/token-expiry-reminders"

const db = env.AQUILLA_PG
const id = crypto.randomUUID()
const send = vi.fn(async (_message: { to: string[]; text?: string }) => ({ messageId: "mock" }))
const run = () => sendSharedExpiryReminders({ ...env, EMAIL: { send } })
const request = async (who: string, path: string, body?: unknown) => app.request(
  "/api/v2/credentials" + (path ? "/" + path : ""), { headers: authHeader(await jwtFor(who)),
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) }, env,
)
const share = (affected: number[] | null, who = "owner", projectId = "p") =>
  request(who, id + "/notice-project", { projectId, affected })
const ack = (acknowledged: boolean, who = "owner") => request(who, id + "/acknowledgement", { acknowledged })
const read = async (who: string) => (await request(who, "next-expiry")).json()
const setDays = (days: number) => db.prepare("UPDATE api_credentials SET expires_at = now() + (? || ' days')::interval").bind(String(days)).run()

beforeEach(async () => {
  send.mockClear()
  for (const [i, name] of ["owner", "manager", "affected", "other", "outside"].entries()) await seedUser(i+1, name)
  await db.prepare("UPDATE users SET email = username || '@aquilla.app', email_verified_at = now()").run()
  await db.prepare("UPDATE users SET email = 'invalid', email_verified_at = NULL WHERE id = 1").run()
  await db.prepare("INSERT INTO projects(id,name,created_by) VALUES ('p','Book',1),('q','Other',1)").run()
  await db.prepare(`INSERT INTO project_members(project_id,user_id,role_level)
    VALUES ('p',1,600),('p',2,600),('p',3,100),('p',4,400),('q',1,600)`).run()
  await db.prepare(`INSERT INTO api_credentials(id,user_id,project_id,name,token_prefix,token_hash,mode,expires_at)
    VALUES (?, '1','p','private name','aqk_private','secret','act',now() + interval '7 days')`).bind(id).run()
})

it("requires explicit sharing and live authority on a project in scope", async () => {
  await run()
  expect(send).not.toHaveBeenCalled()
  expect(await read("manager")).toEqual({ next: null })
  expect((await share([], "manager")).status).toBe(403)
  expect((await share([], "owner", "q")).status).toBe(403)
  expect((await share([5])).status).toBe(403)
  await db.prepare("UPDATE project_members SET role_level = 400 WHERE user_id = 1").run()
  expect((await share([])).status).toBe(403)
})

it("alerts managers at seven and three days, adding only named current members at two and one", async () => {
  expect((await share([3])).status).toBe(200)
  expect(await read("manager")).toMatchObject({ next: null, shared: [{ project: "Book", manager: true }] })
  expect(await read("affected")).toEqual({ next: null })
  for (const days of [14,7,3,2,1]) {
    await setDays(days)
    send.mockClear()
    await run()
    await run()
    expect(send.mock.calls.map(([msg]) => msg.to[0]).sort()).toEqual(days === 14 ? [] : days > 2
      ? ["manager@aquilla.app"] : ["affected@aquilla.app", "manager@aquilla.app"])
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/private|secret|aqk_/)
  }
  expect(await read("affected")).toMatchObject({ shared: [{ manager: false }] })
  expect(await read("other")).toEqual({ next: null })
  await db.prepare("DELETE FROM project_members WHERE user_id = 3").run()
  expect(await read("affected")).toEqual({ next: null })
  expect((await share(null)).status).toBe(200)
  expect(await read("manager")).toEqual({ next: null })
})

it("only the owner can acknowledge, withdraw or restore privacy after losing their role", async () => {
  expect((await share([3])).status).toBe(200)
  expect((await ack(true, "manager")).status).toBe(404)
  await db.prepare("DELETE FROM project_members WHERE user_id = 1").run()
  expect((await ack(true)).status).toBe(200)
  expect(await read("owner")).toEqual({ next: null })
  expect(await read("manager")).toEqual({ next: null })
  await run()
  expect(send).not.toHaveBeenCalled()
  expect((await ack(false)).status).toBe(200)
  await run()
  expect(send).toHaveBeenCalledOnce()
  expect((await share(null)).status).toBe(200)
  expect(await read("manager")).toEqual({ next: null })
})

it("limits OAuth links to selected organizations and stops alerting after a project transfer", async () => {
  await db.prepare("INSERT INTO organizations(id, name, owner_user_id) VALUES (11,'First',1), (12,'Second',2)").run()
  await db.prepare("UPDATE projects SET org_id = 11").run()
  await db.prepare(`UPDATE api_credentials SET project_id = NULL, oauth_resource = 'mcp', org_ids = '["12"]'`).run()
  expect((await share([3])).status).toBe(403)
  await db.prepare(`UPDATE api_credentials SET org_ids = '["11"]'`).run()
  expect((await share([3])).status).toBe(200)
  const list = await (await request("owner", "")).json()
  expect(list).toMatchObject({ credentials: [{ noticeProjects: [{ projectId: "p", affected: ["3"] }] }] })
  await db.prepare("UPDATE projects SET org_id = 12").run()
  expect(await read("manager")).toEqual({ next: null })
  await run()
  expect(send).not.toHaveBeenCalled()
})

it("keeps unscoped tokens private and excludes suppressed addresses without hiding the banner", async () => {
  await db.prepare("UPDATE api_credentials SET project_id = NULL").run()
  expect((await share([])).status).toBe(403)
  await db.prepare("UPDATE api_credentials SET project_id = 'p'").run()
  expect((await share([3])).status).toBe(200)
  await db.prepare(`INSERT INTO email_suppressions(email,reason,first_failed_at,last_failed_at)
    VALUES ('manager@aquilla.app','bounce',now(),now())`).run()
  await run()
  expect(send).not.toHaveBeenCalled()
  expect(await read("manager")).toMatchObject({ shared: [{ project: "Book" }] })
  await db.prepare("UPDATE api_credentials SET revoked_at = now()").run()
  expect(await read("manager")).toEqual({ next: null })
})
