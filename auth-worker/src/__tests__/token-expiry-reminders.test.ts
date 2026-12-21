import { env } from "cloudflare:test"
import { beforeEach, expect, it, vi } from "vitest"
import { sendTokenExpiryReminders } from "../lib/token-expiry-reminders"
import { seedUser } from "./helpers/db"

const email = "owner@aquilla.app"
const send = vi.fn(async (_message: { text?: string; subject: string; to: string[] }) => ({ messageId: "mock" }))
const run = () => sendTokenExpiryReminders({ ...env, EMAIL: { send } })
const db = env.AQUILLA_PG

beforeEach(async () => {
  send.mockClear()
  await seedUser(1, "owner")
  await db.prepare("UPDATE users SET email = ?, email_verified_at = now() WHERE id = 1").bind(email).run()
  await db.prepare(`INSERT INTO api_credentials (id, user_id, name, token_prefix, token_hash, mode, expires_at)
    VALUES (?, '1', 'personal', 'aqk_display', 'private-hash', 'ask', now() + interval '14 days')`)
    .bind(crypto.randomUUID()).run()
})

it("sends once in each reminder window, including overlapping sweeps", async () => {
  for (const days of [15,14,13,8,7,6,5,4,3,2,1,0,-1]) {
    await db.prepare("UPDATE api_credentials SET expires_at = now() + (? || ' days')::interval").bind(String(days)).run()
    send.mockClear()
    await Promise.all([run(), run()])
    await run()
    if ([14,7,3,2,1,0].includes(days)) {
      expect(send).toHaveBeenCalledOnce()
      const message = send.mock.calls[0][0]
      expect(message.to).toEqual([email])
      expect(message.subject).toContain(days === 0 ? "token expired" : `within ${days} ${days === 1 ? "day" : "days"}`)
      expect(message.text).toContain("aqk_display")
      expect(message.text).toContain("New token")
      expect(message.text).toContain("/preferences/api-tokens")
      expect(message.text).not.toContain("private-hash")
    } else expect(send).not.toHaveBeenCalled()
  }
})

it.each([
  "UPDATE api_credentials SET revoked_at = now()",
  "UPDATE api_credentials SET expires_at = NULL",
  "UPDATE users SET email_verified_at = NULL",
  "UPDATE users SET email = 'bad..address@aquilla.app'",
  "UPDATE users SET email = 'noemail@aquilla.app'",
  "UPDATE users SET email = 'person@example.com'",
  "INSERT INTO email_suppressions(email,reason,first_failed_at,last_failed_at) VALUES ('owner@aquilla.app','bounce',now(),now())",
])("skips ineligible reminders for %s", async sql => {
  await db.prepare(sql).run()
  await run()
  expect(send).not.toHaveBeenCalled()
})

it("retries a failed OAuth reminder after the lease without sending missed milestones", async () => {
  await db.prepare("UPDATE api_credentials SET oauth_resource = 'mcp', expires_at = now() + interval '2 days'").run()
  send.mockRejectedValueOnce(new Error("temporary failure"))
  await run()
  await run()
  expect(send).toHaveBeenCalledOnce()
  await db.prepare("UPDATE api_credentials SET reminder_retry_at = now() - interval '1 minute'").run()
  await run()
  await run()
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][0].text).toContain("Reconnect your agent")
  expect(send.mock.calls[1][0].subject).toContain("2 days")
})
