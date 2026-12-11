// Email suppressions: we stop mailing addresses that failed for good, because
// every such bounce counts against the whole account's sending reputation and
// a high rate can make Cloudflare pause ALL our mail (password resets too).
// These tests pin what blocks an address, what must never block one, and that
// "allow again" really lets the next message through.

import { env } from "cloudflare:test"
import { afterEach, describe, it, expect, vi } from "vitest"
import app from "../index"
import type { Env } from "../types"
import { seedUser, jwtFor, authHeader } from "./helpers/db"
import {
  clearEmailSuppression,
  findLastDeliveries,
  findSuppressedEmails,
  isPermanentFailure,
  isReservedEmailDomain,
  listEmailSuppressions,
  recordEmailDeliveries,
  recordEmailFailures,
  withEmailSuppressions,
  type SendLogEvent,
} from "../../../db/shared/email-suppressions"
import { importEmailSuppressions } from "../lib/email-suppression-import"
import type { AquillaDb } from "../../../db/shim/postgres"

afterEach(() => {
  vi.restoreAllMocks()
})

const db = () => env.AQUILLA_PG as AquillaDb

const failure = (over: Partial<SendLogEvent>): SendLogEvent => ({
  datetime: "2026-12-03T13:25:10Z",
  status: "rejected",
  envelopeTo: "desk@helpdesk.invalid-co.net",
  errorCause: "suppressed",
  errorDetail: "Cannot send emails to this recipient.",
  from: "noreply@support.aquilla.app",
  subject: "[Aquilla support] Org / Project",
  ...over,
})

describe("isPermanentFailure", () => {
  // Shapes copied from the real send log of 2026-12-09.
  it("blocks addresses Cloudflare already refuses and 5xx bounces", () => {
    expect(isPermanentFailure(failure({}))).toBe(true)
    for (const [cause, detail] of [
      ["block_relaying_denied", "Permanent Unknown error: permanent error (550): 5.7.1 Relaying denied"],
      ["upstream_nxdomain", "Permanent: no available upstream: NXDOMAIN: protn.me"],
      ["mailbox_dsn_hard_bounce", "dsn_hard_bounce 5.1.3"],
      ["mailbox_gmail_unknown", "Permanent Unknown error: permanent error (550): 5.1.1 The email account ..."],
      ["routing_unknown_address", "Permanent Unknown error: permanent error (550): 5.1.1 Address does not exist"],
    ]) {
      expect(isPermanentFailure({ status: "deliveryFailed", errorCause: cause, errorDetail: detail })).toBe(true)
    }
  })

  it("never blocks an address for a temporary failure or a problem on our side", () => {
    // A full mailbox today may be empty tomorrow.
    expect(
      isPermanentFailure({ status: "deliveryFailed", errorCause: "mailbox_full", errorDetail: "Temporary: 4.2.2 full" }),
    ).toBe(false)
    // Our sender not being verified is our fault; blocking the recipient would hide it.
    expect(
      isPermanentFailure({ status: "rejected", errorCause: "sender_not_verified", errorDetail: "E_SENDER_NOT_VERIFIED" }),
    ).toBe(false)
    expect(isPermanentFailure({ status: "delivered", errorCause: null, errorDetail: null })).toBe(false)
  })
})

describe("isReservedEmailDomain", () => {
  it("knows the domains that can never receive mail", () => {
    for (const e of ["a@example.com", "a@sub.example.org", "a@foo.test", "a@x.invalid", "a@localhost", "A@EXAMPLE.NET"]) {
      expect(isReservedEmailDomain(e)).toBe(true)
    }
    for (const e of ["a@biblica.com", "a@example.co", "a@testing.com", "a@frontierrnd.com"]) {
      expect(isReservedEmailDomain(e)).toBe(false)
    }
  })
})

describe("recording and clearing", () => {
  it("records a failure once however often the cron sees it, and keeps the newest reason", async () => {
    const e = failure({ envelopeTo: "Twice@Bounce.co" })
    expect(await recordEmailFailures(db(), [e, e])).toBe(2)
    await recordEmailFailures(db(), [
      failure({
        envelopeTo: "twice@bounce.co",
        datetime: "2026-12-04T00:00:00Z",
        status: "deliveryFailed",
        errorCause: "mailbox_dsn_hard_bounce",
        errorDetail: "dsn_hard_bounce 5.1.3",
      }),
      // An older event arriving late must not overwrite the newer reason.
      failure({ envelopeTo: "twice@bounce.co", datetime: "2026-12-01T00:00:00Z", errorCause: "suppressed" }),
    ])
    const row = (await listEmailSuppressions(db())).find((s) => s.email === "twice@bounce.co")
    expect(row?.reason).toBe("mailbox_dsn_hard_bounce")
    expect(new Date(row!.firstFailedAt).toISOString()).toBe("2026-12-01T00:00:00.000Z")
    expect(new Date(row!.lastFailedAt).toISOString()).toBe("2026-12-04T00:00:00.000Z")
  })

  it("ignores delivered and temporary events", async () => {
    const n = await recordEmailFailures(db(), [
      failure({ envelopeTo: "fine@ok.co", status: "delivered", errorCause: null, errorDetail: null }),
      failure({ envelopeTo: "later@ok.co", status: "deliveryFailed", errorCause: "x", errorDetail: "Temporary: try later" }),
    ])
    expect(n).toBe(0)
    expect(await findSuppressedEmails(db(), ["fine@ok.co", "later@ok.co"])).toEqual(new Set())
  })

  it("allow again lets mail through until a NEWER failure, not an old one replayed", async () => {
    await seedUser(901, "sup-admin")
    await recordEmailFailures(db(), [failure({ envelopeTo: "retry@desk.co", datetime: "2026-12-03T00:00:00Z" })])
    expect(await clearEmailSuppression(db(), "Retry@Desk.co", 901)).toBe(true)
    expect(await clearEmailSuppression(db(), "retry@desk.co", 901)).toBe(false)
    expect((await findSuppressedEmails(db(), ["retry@desk.co"])).size).toBe(0)

    // The cron reads overlapping windows: the same old failure comes round again.
    await recordEmailFailures(db(), [failure({ envelopeTo: "retry@desk.co", datetime: "2026-12-03T00:00:00Z" })])
    expect((await findSuppressedEmails(db(), ["retry@desk.co"])).size).toBe(0)

    // The next real message fails too: blocked again.
    const future = new Date(Date.now() + 60_000).toISOString()
    await recordEmailFailures(db(), [failure({ envelopeTo: "retry@desk.co", datetime: future })])
    expect(await findSuppressedEmails(db(), ["retry@desk.co"])).toEqual(new Set(["retry@desk.co"]))
  })
})

describe("recordEmailDeliveries", () => {
  it("keeps the newest delivery, whatever order events arrive in", async () => {
    const at = (datetime: string) => failure({ envelopeTo: "Inbox@ok.co", status: "delivered", datetime })
    await recordEmailDeliveries(db(), [at("2026-12-04T00:00:00Z"), at("2026-12-02T00:00:00Z")])
    await recordEmailDeliveries(db(), [at("2026-12-01T00:00:00Z"), failure({ envelopeTo: "no@ok.co" })])
    expect(await findLastDeliveries(db(), ["inbox@ok.co", "no@ok.co"])).toEqual(
      new Map([["inbox@ok.co", "2026-12-04T00:00:00.000Z"]]),
    )
  })
})

describe("withEmailSuppressions", () => {
  const binding = () => {
    const send = vi.fn(async (_m: { to: string[]; from: string; subject: string }) => ({ messageId: "m1" }))
    return { send }
  }

  it("drops suppressed and test-domain recipients and keeps the rest of the message", async () => {
    await recordEmailFailures(db(), [failure({ envelopeTo: "gone@desk.co" })])
    const raw = binding()
    const wrapped = withEmailSuppressions(raw, db())!
    await wrapped.send({ from: "f@x.co", subject: "s", to: ["staff@biblica.co", "GONE@desk.co", "p@example.com"] })
    expect(raw.send).toHaveBeenCalledTimes(1)
    expect(raw.send.mock.calls[0]![0]).toEqual({ from: "f@x.co", subject: "s", to: ["staff@biblica.co"] })
  })

  it("sends nothing when every recipient is blocked", async () => {
    const raw = binding()
    const res = await withEmailSuppressions(raw, db())!.send({ from: "f", subject: "s", to: ["a@example.com"] })
    expect(raw.send).not.toHaveBeenCalled()
    expect(res.messageId).toBe("")
  })

  it("fails open: a lookup error must not stop the mail", async () => {
    const broken = {
      prepare: () => {
        throw new Error("relation \"email_suppressions\" does not exist")
      },
    } as unknown as AquillaDb
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const raw = binding()
    await withEmailSuppressions(raw, broken)!.send({ from: "f", subject: "s", to: ["a@biblica.co", "b@example.com"] })
    expect(raw.send.mock.calls[0]![0].to).toEqual(["a@biblica.co"])
  })

  it("wrapping twice queries once", async () => {
    const raw = binding()
    const once = withEmailSuppressions(raw, db())
    expect(withEmailSuppressions(once, db())).toBe(once)
  })
})

describe("importEmailSuppressions", () => {
  const cfEnv = (over: Partial<Env> = {}) =>
    ({ ...env, CF_EMAIL_LOG_API_TOKEN: "tok", EMAIL_SENDING_ACCOUNT_ID: "acct", ...over }) as unknown as Env

  it("is skipped without a token, so dev stacks and e2e need no Cloudflare access", async () => {
    const fetchImpl = vi.fn()
    expect(await importEmailSuppressions(cfEnv({ CF_EMAIL_LOG_API_TOKEN: undefined }), new Date(), fetchImpl)).toEqual({
      status: "skipped",
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  const logOf = (events: SendLogEvent[]) =>
    Response.json({ data: { viewer: { accounts: [{ emailSendingAdaptive: events }] } } })
  const delivery = (over: Partial<SendLogEvent>) =>
    failure({ status: "delivered", errorCause: null, errorDetail: null, ...over })

  it("backfills 30 days on the first run, then reads short windows, and does not block a recovered inbox", async () => {
    await env.AQUILLA_PG.prepare("DELETE FROM email_deliveries").run()
    const froms: string[] = []
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      froms.push((JSON.parse(String(init.body)) as { variables: { from: string } }).variables.from)
      return logOf([
        // Bounced, then received mail: it works today.
        failure({ envelopeTo: "back@desk.co", datetime: "2026-11-15T00:00:00Z" }),
        delivery({ envelopeTo: "Back@desk.co", datetime: "2026-12-01T00:00:00Z" }),
        // Received mail, then bounced: it is dead today.
        delivery({ envelopeTo: "died@desk.co", datetime: "2026-11-15T00:00:00Z" }),
        failure({ envelopeTo: "died@desk.co", datetime: "2026-12-01T00:00:00Z" }),
      ])
    }) as unknown as typeof fetch
    const now = new Date("2026-12-09T05:00:00Z")
    expect(await importEmailSuppressions(cfEnv(), now, fetchImpl)).toEqual({
      status: "ok",
      events: 4,
      recorded: 1,
      delivered: 2,
    })
    await importEmailSuppressions(cfEnv(), now, fetchImpl)
    expect(froms).toEqual(["2026-11-09T05:00:00.000Z", "2026-12-09T04:30:00.000Z"])
    expect(await findSuppressedEmails(db(), ["back@desk.co", "died@desk.co"])).toEqual(new Set(["died@desk.co"]))
  })

  it("never marks an account verified because mail reached its address", async () => {
    // Anyone can sign up with someone else's address; our welcome mail then
    // reaches the real owner. Verified would let the impostor take their invites.
    await seedUser(903, "sup-impostor")
    await env.AQUILLA_PG.prepare(
      "UPDATE users SET email = 'victim@desk.co', email_verified_at = NULL WHERE id = 903",
    ).run()
    const fetchImpl = vi.fn(async () => logOf([delivery({ envelopeTo: "victim@desk.co" })])) as unknown as typeof fetch
    await importEmailSuppressions(cfEnv(), new Date("2026-12-09T05:00:00Z"), fetchImpl)
    expect((await findLastDeliveries(db(), ["victim@desk.co"])).size).toBe(1)
    const row = await env.AQUILLA_PG.prepare("SELECT email_verified_at FROM users WHERE id = 903").first<{
      email_verified_at: string | null
    }>()
    expect(row?.email_verified_at).toBeNull()
  })

  it("reads the last 30 minutes for the account and records the permanent failures", async () => {
    await recordEmailDeliveries(db(), [delivery({ envelopeTo: "seen@desk.co" })])
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { variables: Record<string, string> }
      expect(body.variables).toEqual({
        account: "acct",
        from: "2026-12-09T04:30:00.000Z",
        to: "2026-12-09T05:00:00.000Z",
      })
      return Response.json({
        data: {
          viewer: {
            accounts: [
              {
                emailSendingAdaptive: [
                  failure({ envelopeTo: "cron@desk.co" }),
                  failure({ envelopeTo: "soft@desk.co", status: "deliveryFailed", errorDetail: "Temporary: busy" }),
                ],
              },
            ],
          },
        },
      })
    })
    const out = await importEmailSuppressions(cfEnv(), new Date("2026-12-09T05:00:00Z"), fetchImpl as unknown as typeof fetch)
    expect(out).toEqual({ status: "ok", events: 2, recorded: 1, delivered: 0 })
    expect(await findSuppressedEmails(db(), ["cron@desk.co", "soft@desk.co"])).toEqual(new Set(["cron@desk.co"]))
  })

  it("throws on an API error instead of reporting an empty log", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ data: null, errors: [{ message: "authz" }] }))
    await expect(importEmailSuppressions(cfEnv(), new Date(), fetchImpl as unknown as typeof fetch)).rejects.toThrow(
      /authz/,
    )
  })
})

describe("admin routes", () => {
  const req = (jwt: string, method: string, path: string) =>
    app.request(`/api/v2/admin${path}`, { method, headers: authHeader(jwt) }, env)

  it("rejects non-admins", async () => {
    await seedUser(902, "sup-plain")
    expect((await req(await jwtFor("sup-plain"), "GET", "/email-suppressions")).status).toBe(403)
  })

  it("lists suppressions, allows one again with an audit row, and marks route inboxes", async () => {
    await seedUser(7, "root")
    const jwt = await jwtFor("root")
    await recordEmailFailures(db(), [failure({ envelopeTo: "listed@desk.co" })])

    const list = (await (await req(jwt, "GET", "/email-suppressions")).json()) as {
      suppressions: { email: string; reason: string }[]
    }
    expect(list.suppressions.find((s) => s.email === "listed@desk.co")?.reason).toBe("suppressed")

    // A feedback route naming it shows the address as undeliverable.
    await env.AQUILLA_PG.prepare(
      "INSERT INTO organizations (id, name, owner_user_id, billing_scope) VALUES (8201, 'Sup Org', 7, 'team')",
    ).run()
    await env.AQUILLA_PG.prepare(
      "INSERT INTO feedback_routes (org_id, project_ids, emails, created_by) VALUES (8201, '[]', ?, 7)",
    )
      .bind(JSON.stringify(["listed@desk.co", "staff@biblica.co", "x@example.com"]))
      .run()
    await recordEmailDeliveries(db(), [
      failure({ envelopeTo: "staff@biblica.co", status: "delivered", datetime: "2026-12-05T00:00:00Z" }),
    ])
    const routes = (await (await req(jwt, "GET", "/feedback-routes")).json()) as {
      routes: { orgId: number; undeliverable: string[]; lastDelivered: Record<string, string> }[]
    }
    expect(routes.routes.find((r) => r.orgId === 8201)?.lastDelivered).toEqual({
      "staff@biblica.co": "2026-12-05T00:00:00.000Z",
    })
    expect(routes.routes.find((r) => r.orgId === 8201)?.undeliverable).toEqual(["listed@desk.co", "x@example.com"])

    expect((await req(jwt, "DELETE", `/email-suppressions/${encodeURIComponent("Listed@Desk.co")}`)).status).toBe(200)
    expect((await req(jwt, "DELETE", "/email-suppressions/listed%40desk.co")).status).toBe(404)
    const audit = await env.AQUILLA_PG.prepare(
      "SELECT detail FROM admin_audit_log WHERE action = 'email_suppression.clear'",
    ).all<{ detail: string }>()
    expect((audit.results ?? []).map((a) => JSON.parse(a.detail).email)).toContain("listed@desk.co")
  })
})
