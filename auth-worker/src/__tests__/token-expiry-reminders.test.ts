import { env } from "cloudflare:test"
import { beforeEach, expect, it, vi } from "vitest"
import { sendTokenExpiryReminders } from "../lib/token-expiry-reminders"
import app from "../index"
import { seedUser } from "./helpers/db"

const email = "owner@aquilla.app"
const send = vi.fn(async (_message: { text?: string; subject: string; to: string[] }) => ({ messageId: "mock" }))
const run = () => sendTokenExpiryReminders({ ...env, ENVIRONMENT: "production", WRANGLER_LOCAL: "0", EMAIL: { send } })
const db = env.AQUILLA_PG

beforeEach(async () => {
  send.mockClear()
  await seedUser(1, "owner")
  await db.prepare("UPDATE users SET email = ?, email_verified_at = now() WHERE id = 1").bind(email).run()
  await db.prepare(`INSERT INTO api_credentials (id, user_id, name, token_prefix, token_hash, mode, expires_at)
    VALUES (?, '1', 'personal', 'aqk_display', 'private-hash', 'ask', now() + interval '7 days')`)
    .bind(crypto.randomUUID()).run()
})

it.each([
  { ENVIRONMENT: "development", WRANGLER_LOCAL: "0" },
  { ENVIRONMENT: undefined, WRANGLER_LOCAL: "0" },
  { ENVIRONMENT: "production", WRANGLER_LOCAL: "1" },
])("does not claim or send reminders outside production (%j)", async environment => {
  await sendTokenExpiryReminders({ ...env, ...environment, EMAIL: { send } })
  expect(send).not.toHaveBeenCalled()
  expect(await db.prepare("SELECT user_id FROM token_reminder_state").first()).toBeNull()
})

it("honors Hide reminder until expiry for both advance emails and still sends at expiry", async () => {
  await db.prepare("UPDATE api_credentials SET acknowledged_at = now()").run()
  await run()
  await db.prepare("UPDATE api_credentials SET expires_at = now() + interval '12 hours'").run()
  await run()
  expect(send).not.toHaveBeenCalled()
  await db.prepare("UPDATE api_credentials SET expires_at = now() - interval '1 minute'").run()
  await run()
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0][0].subject).toContain("token expired")
})

it("sends once in each reminder window, including overlapping sweeps", async () => {
  for (const days of [15,14,13,8,7,6,5,4,3,2,1,0,-1]) {
    // Advance the owner’s calendar day independently of the simulated deadline.
    await db.prepare("UPDATE token_reminder_state SET sent_on = NULL").run()
    await db.prepare("UPDATE api_credentials SET expires_at = now() + (? || ' days')::interval").bind(String(days)).run()
    send.mockClear()
    await Promise.all([run(), run()])
    await run()
    if ([7,1,0].includes(days)) {
      expect(send).toHaveBeenCalledOnce()
      const message = send.mock.calls[0][0]
      expect(message.to).toEqual([email])
      expect(message.subject).toContain(days === 0 ? "token expired" : `within ${days} ${days === 1 ? "day" : "days"}`)
      expect(message.text).toContain("aqk_display")
      expect(message.text).toContain("New token")
      expect(message.text).toContain("https://aquilla.app/login?next=%2Fpreferences%2Fapi-tokens")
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
  expect(await db.prepare("SELECT user_id FROM token_reminder_state WHERE sent_on IS NOT NULL").first()).toBeNull()
})

it("retries a failed OAuth reminder after the lease without sending missed milestones", async () => {
  await db.prepare("UPDATE api_credentials SET oauth_resource = 'mcp', expires_at = now() + interval '1 day'").run()
  send.mockRejectedValueOnce(new Error("temporary failure"))
  await run()
  await run()
  expect(send).toHaveBeenCalledOnce()
  expect(await db.prepare("SELECT retry_at BETWEEN now() AND now() + interval '1 hour' AS retry FROM token_reminder_state").first())
    .toEqual({ retry: true })
  await db.prepare("UPDATE token_reminder_state SET retry_at = now() - interval '1 minute'").run()
  await run()
  await run()
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][0].text).toContain("Reconnect your agent")
  expect(send.mock.calls[1][0].subject).toContain("1 day")
})

it("preserves a verified plus address and groups mixed milestones before applying the batch limit", async () => {
  await db.prepare("UPDATE users SET email = 'owner+agents@aquilla.app'").run()
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,expires_at,oauth_resource)
    SELECT gen_random_uuid(),'1','private name','extra_' || i,'hash_' || i,'ask',
      CASE WHEN i=1 THEN now() - interval '2 hours' ELSE now() + interval '10 hours' END,'mcp'
    FROM generate_series(1,22) i`).run()
  await Promise.all([run(), run()])
  await run()
  expect(send).toHaveBeenCalledOnce()
  const msg = send.mock.calls[0][0]
  expect(msg.to).toEqual(["owner+agents@aquilla.app"])
  expect(msg.subject).toContain("23 Aquilla API tokens")
  expect(msg.text).toContain("aqk_display")
  expect(msg.text).toContain("extra_1…")
  expect(msg.text).toContain("extra_22…")
  expect(msg.text).toContain("expired on")
  expect(msg.text).toContain("Reconnect your agent")
  expect(msg.text).toContain("New token")
  expect(msg.text).not.toMatch(/private name|hash_/)
  await db.prepare("UPDATE token_reminder_state SET sent_on = sent_on - 1").run()
  await run()
  expect(send).toHaveBeenCalledOnce()
})

it("limits new arrivals on the same UTC day per owner and delivers a still-due item on the next day", async () => {
  await run()
  await seedUser(2, "second")
  await db.prepare("UPDATE users SET email = 'second@aquilla.app', email_verified_at = now() WHERE id = 2").run()
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,expires_at)
    SELECT gen_random_uuid(),id::text,'personal','later_' || id,'hash_' || id,'ask',now() + interval '1 day'
    FROM users`).run()
  await run()
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1][0].to).toEqual(["second@aquilla.app"])
  expect(send.mock.calls[1][0].text).not.toContain("later_1")
  await db.prepare("UPDATE token_reminder_state SET sent_on = sent_on - 1").run()
  await run()
  expect(send).toHaveBeenCalledTimes(3)
  expect(send.mock.calls[2][0].to).toEqual([email])
  expect(send.mock.calls[2][0].text).toContain("later_1")
  expect(send.mock.calls[2][0].text).not.toContain("aqk_display")
})

it("rechecks recipients and revocations while a batch is in flight", async () => {
  await seedUser(2, "other")
  await seedUser(3, "third")
  await db.prepare("UPDATE users SET email = username || '@aquilla.app', email_verified_at = now()").run()
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,expires_at)
    SELECT gen_random_uuid(),id::text,'personal','other_' || id,'hash_' || id,'ask',now() + interval '1 day'
    FROM users WHERE id > 1`).run()
  send.mockImplementationOnce(async message => {
    const first = message.to[0]
    const others = ["owner", "other", "third"].filter(name => name + "@aquilla.app" !== first)
    await db.prepare("UPDATE users SET email_verified_at = NULL WHERE username = ?").bind(others[0]).run()
    await db.prepare("UPDATE api_credentials SET revoked_at = now() WHERE user_id = (SELECT id::text FROM users WHERE username = ?)").bind(others[1]).run()
    return { messageId: "mock" }
  })
  await run()
  expect(send).toHaveBeenCalledOnce()
})

it("does not record delivery when the mail binding drops a suppressed recipient", async () => {
  send.mockResolvedValueOnce({ messageId: "" })
  await run()
  expect(await db.prepare("SELECT user_id FROM token_reminder_state WHERE sent_on IS NOT NULL").first()).toBeNull()
  await db.prepare("UPDATE token_reminder_state SET retry_at = now() - interval '1 minute'").run()
  await run()
  expect(send).toHaveBeenCalledTimes(2)
})

it("retries recording a successful send without delivering the same digest again", async () => {
  const prepare = db.prepare.bind(db)
  let interrupted = false
  const spy = vi.spyOn(db, "prepare").mockImplementation(sql => {
    if (!interrupted && sql.includes("UPDATE token_reminder_state SET sent_on")) {
      interrupted = true
      throw new Error("temporary database outage")
    }
    return prepare(sql)
  })
  try {
    await run()
  } finally {
    spy.mockRestore()
  }
  expect(interrupted).toBe(true)
  await db.prepare("UPDATE token_reminder_state SET retry_at = now() - interval '1 minute'").run()
  await run()
  expect(send).toHaveBeenCalledOnce()
  expect(await db.prepare("SELECT reminder_days FROM api_credentials").first()).toEqual({ reminder_days: 7 })
})

it("protects the rest of the UTC day when delivery succeeds but recording it keeps failing", async () => {
  const prepare = db.prepare.bind(db)
  const spy = vi.spyOn(db, "prepare").mockImplementation(sql => {
    if (sql.includes("UPDATE token_reminder_state SET sent_on")) throw new Error("database unavailable")
    return prepare(sql)
  })
  try {
    await run()
  } finally {
    spy.mockRestore()
  }
  const state = await db.prepare(`
    SELECT (retry_at AT TIME ZONE 'UTC')::date > (now() AT TIME ZONE 'UTC')::date AS protected
    FROM token_reminder_state WHERE user_id = 1
  `).first()
  expect(state).toEqual({ protected: true })
  await run()
  expect(send).toHaveBeenCalledOnce()
})

it("runs scheduled reminders even when the unrelated integration queue fails", async () => {
  const prepare = db.prepare.bind(db)
  let queueFailed = false
  const spy = vi.spyOn(db, "prepare").mockImplementation(sql => {
    if (sql.includes("FROM integration_links")) {
      queueFailed = true
      throw new Error("integration queue unavailable")
    }
    return prepare(sql)
  })
  try {
    await app.scheduled({ cron: "*/5 * * * *" } as ScheduledController, {
      ...env, ENVIRONMENT: "production", WRANGLER_LOCAL: "0",
      DEPLOYMENT_WORKER_NAME: "aquilla-identity",
      SYNC_WORKER_URL: "https://api.aquilla.app/sync", EMAIL: { send },
    }, { waitUntil: vi.fn() } as unknown as ExecutionContext)
  } finally {
    spy.mockRestore()
  }
  expect(queueFailed).toBe(true)
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0][0].to).toEqual([email])
})

it("continues delivering other owners' reminders when a single digest cannot load", async () => {
  await seedUser(2, "second")
  await db.prepare("UPDATE users SET email = 'second@aquilla.app', email_verified_at = now() WHERE id = 2").run()
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,expires_at)
    VALUES (gen_random_uuid(),'2','agent','other','other-hash','ask',now() + interval '2 minutes')`).run()
  const prepare = db.prepare.bind(db)
  let interrupted = false
  const spy = vi.spyOn(db, "prepare").mockImplementation(sql => {
    if (!interrupted && sql.includes("jsonb_agg(jsonb_build_object")) {
      interrupted = true
      throw new Error("one digest unavailable")
    }
    return prepare(sql)
  })
  try {
    await run()
  } finally {
    spy.mockRestore()
  }
  expect(interrupted).toBe(true)
  expect(send).toHaveBeenCalledOnce()
  await db.prepare("UPDATE token_reminder_state SET retry_at = now() WHERE sent_on IS NULL").run()
  await run()
  expect(send.mock.calls.map(([message]) => message.to[0]).sort()).toEqual([email, "second@aquilla.app"])
})

it("leaves time for a retry when the final warning is due to expire within the hour", async () => {
  await db.prepare("UPDATE api_credentials SET expires_at = now() + interval '25 minutes'").run()
  send.mockRejectedValueOnce(new Error("temporary outage"))
  await run()
  expect(await db.prepare("SELECT retry_at < expires_at AS before FROM token_reminder_state CROSS JOIN api_credentials").first())
    .toEqual({ before: true })
})

it.each([true, false])("does not overwrite a replacement lease after a delayed provider response (accepted=%s)", async accepted => {
  send.mockImplementationOnce(async () => {
    await db.prepare("UPDATE token_reminder_state SET retry_at = now() + interval '2 days'").run()
    return { messageId: accepted ? "sent" : "" }
  })
  await run()
  expect(await db.prepare("SELECT retry_at > now() + interval '40 hours' AS protected FROM token_reminder_state").first())
    .toEqual({ protected: true })
})

it("skips an owner whose claim was replaced while delivering the first digest", async () => {
  await seedUser(2, "other")
  await db.prepare("UPDATE users SET email = username || '@aquilla.app', email_verified_at = now()").run()
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,expires_at)
    VALUES (gen_random_uuid(),'2','agent','other','other-hash','ask',now() + interval '2 hours')`).run()
  send.mockImplementationOnce(async message => {
    await db.prepare("UPDATE token_reminder_state SET retry_at = now() + interval '24 hours' WHERE user_id IN (SELECT id FROM users WHERE email <> ?)")
      .bind(message.to[0]).run()
    return { messageId: "sent" }
  })
  await run()
  expect(send).toHaveBeenCalledOnce()
})

it("limits a stalled provider handoff without resending an uncertain delivery", async () => {
  await seedUser(2, "other")
  await db.prepare("UPDATE users SET email = username || '@aquilla.app', email_verified_at = now()").run()
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,expires_at)
    VALUES (gen_random_uuid(),'2','agent','other','other-hash','ask',now() + interval '2 hours')`).run()
  let release!: (value: { messageId: string }) => void
  const stalled = new Promise<{ messageId: string }>(resolve => { release = resolve })
  send.mockImplementationOnce(() => stalled)
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const running = run()
  try {
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(15000)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    await running
    await run()
    expect(send).toHaveBeenCalledTimes(2)
    expect(await db.prepare("SELECT count(*)::int AS n FROM token_reminder_state WHERE retry_at > now() + interval '23 hours'").first()).toEqual({ n: 1 })
  } finally {
    release({ messageId: "late" })
    vi.useRealTimers()
    await running
  }
})

it.each(["6 days 2 minutes", "2 minutes"])("prioritizes an imminent milestone over a backlog with hours left (%s)", async interval => {
  await db.prepare("UPDATE api_credentials SET expires_at = now() + ?::interval").bind(interval).run()
  await db.prepare(`INSERT INTO users (id,username,email,password_hash,email_verified_at)
    SELECT i, 'later' || i, 'later' || i || '@aquilla.app', 'fixture', now() FROM generate_series(2,21) i`).run()
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,expires_at)
    SELECT gen_random_uuid(),id::text,'personal','other_' || id,'hash_' || id,'ask',now() - interval '1 hour'
    FROM users WHERE id > 1`).run()
  await run()
  expect(send).toHaveBeenCalledTimes(20)
  expect(send.mock.calls.some(([message]) => message.to[0] === email)).toBe(true)
  await run()
  expect(send).toHaveBeenCalledTimes(21)
})

it.each(["6 days 25 minutes", "25 minutes", "-23 hours -30 minutes"])("keeps a failed digest lookup retry inside its window (%s)", async interval => {
  await db.prepare("UPDATE api_credentials SET expires_at = now() + ?::interval").bind(interval).run()
  const prepare = db.prepare.bind(db)
  const spy = vi.spyOn(db, "prepare").mockImplementation(sql => {
    if (sql.includes("jsonb_agg(jsonb_build_object")) throw new Error("transient failure")
    return prepare(sql)
  })
  try { await run() } finally { spy.mockRestore() }
  expect(send).not.toHaveBeenCalled()
  expect(await db.prepare("SELECT retry_at <= now() + interval '5 minutes' AS timely FROM token_reminder_state").first()).toEqual({ timely: true })
})

it("sends the soonest closing window first inside the batch regardless of account ID", async () => {
  await seedUser(2, "urgent")
  await db.prepare("UPDATE users SET email = 'urgent@aquilla.app', email_verified_at = now() WHERE id = 2").run()
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,expires_at)
    VALUES (gen_random_uuid(),'2','urgent','urgent','urgent-hash','ask',now() + interval '1 minute')`).run()
  await run()
  expect(send.mock.calls[0][0].to).toEqual(["urgent@aquilla.app"])
})

it("does not spend every batch slot on undeliverable placeholders", async () => {
  await db.prepare(`INSERT INTO users (id,username,email,password_hash,email_verified_at)
    SELECT i, 'unused' || i, 'unused' || i || '@example.com', 'fixture', now() FROM generate_series(2,21) i`).run()
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,expires_at)
    SELECT gen_random_uuid(),id::text,'personal','other_' || id,'hash_' || id,'ask',now() + interval '2 hours'
    FROM users WHERE id > 1`).run()
  await run()
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0][0].to).toEqual([email])
})

async function seedFullBatch(minutes: number) {
  await db.prepare(`INSERT INTO users (id,username,email,password_hash,email_verified_at)
    SELECT i, 'early' || i, 'early' || i || '@aquilla.app', 'fixture', now() FROM generate_series(2,21) i`).run()
  await db.prepare(`INSERT INTO api_credentials (id,user_id,name,token_prefix,token_hash,mode,expires_at)
    SELECT gen_random_uuid(),id::text,'personal','other_' || id,'hash_' || id,'ask',now() + ?::int * interval '1 minute'
    FROM users WHERE id > 1`).bind(minutes).run()
}

it.each([false, true])("keeps a full batch of recurring failures from starving another owner (already retrying %s)", async retrying => {
  await db.prepare("UPDATE api_credentials SET expires_at = now() + interval '15 minutes'").run()
  await seedFullBatch(10)
  for (let i = 0; i < 20; i++) send.mockRejectedValueOnce(new Error("temporary rejection"))
  await run()
  expect(send).toHaveBeenCalledTimes(20)
  expect(send.mock.calls.some(([message]) => message.to[0] === email)).toBe(false)
  // Make the failed batch due for its next attempt.
  await db.prepare("UPDATE token_reminder_state SET retry_at = now() - interval '1 minute'").run()
  if (retrying) await db.prepare("INSERT INTO token_reminder_state (user_id,retry_at) VALUES (1,now() - interval '6 minutes')").run()
  await run()
  expect(send).toHaveBeenCalledTimes(40)
  expect(send.mock.calls.some(([message]) => message.to[0] === email)).toBe(true)
})

it("does not displace final attempts for a retry that can wait for the next sweep", async () => {
  await db.prepare("UPDATE api_credentials SET expires_at = now() + interval '25 minutes'").run()
  await db.prepare("INSERT INTO token_reminder_state (user_id,retry_at) VALUES (1,now() - interval '1 minute')").run()
  await seedFullBatch(2)
  await run()
  expect(send).toHaveBeenCalledTimes(20)
  expect(send.mock.calls.some(([message]) => message.to[0] === email)).toBe(false)
})
