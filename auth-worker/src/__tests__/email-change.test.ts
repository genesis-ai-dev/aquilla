import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it, vi } from "vitest"
import app from "../index"
import { seedUser, jwtFor, authHeader } from "./helpers/db"
import { hashPasswordWerkzeugScrypt } from "../utils/password"
import { sha256Hex } from "../../../db/shared/api-credentials"
import { pkceChallenge } from "../routes/oauth-google"
import { pg } from "./helpers/pg-test-env"
const send = vi.fn(async (_mail: { text: string }) => {})
let jwt: string
const testEnv = Object.assign(Object.create(env), { EMAIL: { send } })
const post = (path: string, body: object) =>
  app.request(
    `/api/v2/auth/email-change/${path}`,
    { method: "POST", headers: authHeader(jwt), body: JSON.stringify(body) },
    testEnv,
  )
const code = () => send.mock.calls.at(-1)![0].text.match(/\b[0-9]{6}\b/)![0]
beforeEach(async () => {
  testEnv.EMAIL = { send }
  send.mockReset()
  send.mockResolvedValue(undefined)
  delete testEnv.DEPLOYMENT_WORKER_NAME
  delete testEnv.DEV_ACCESS_LIST
  delete testEnv.ADMIN_REQUIRE_ELEVATION
  delete testEnv.WRANGLER_LOCAL
  delete testEnv.ADMIN_EMAILS
  await seedUser(1, "alice")
  await env.AQUILLA_PG.prepare("UPDATE users SET password_hash=? WHERE id=1")
    .bind(await hashPasswordWerkzeugScrypt("a strong password"))
    .run()
  jwt = await jwtFor("alice")
})
const request = () =>
  post("request", { email: "new@example.com", password: "a strong password" })
describe("verified email changes", () => {
  it("reaches email-change through the production identity prefix", async () => {
    const response = await app.request("/identity/api/v2/auth/email-change/request", {
      method: "POST", headers: authHeader(jwt),
      body: JSON.stringify({ email: "new@example.com", password: "a strong password" }),
    }, testEnv, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ sent: true })
    expect(send).toHaveBeenCalledOnce()
  })
  it("changes only after mailbox proof, unlinks Google and revokes the old session", async () => {
    await env.AQUILLA_PG.prepare(
      "INSERT INTO provider_identities(provider,subject,user_id) VALUES('google','stable-sub',1)",
    ).run()
    expect((await request()).status).toBe(200)
    expect(
      await env.AQUILLA_PG.prepare(
        "SELECT email FROM users WHERE id=1",
      ).first(),
    ).toEqual({ email: "alice@example.com" })
    expect((await post("confirm", { token: code() })).status).toBe(200)
    expect(
      await env.AQUILLA_PG.prepare(
        "SELECT email,session_version FROM users WHERE id=1",
      ).first(),
    ).toEqual({ email: "new@example.com", session_version: 1 })
    expect(
      await env.AQUILLA_PG.prepare(
        "SELECT subject,user_id FROM provider_identities",
      ).first(),
    ).toBeNull()
    expect(
      (
        await app.request(
          "/api/v2/auth/me",
          { headers: authHeader(jwt) },
          testEnv,
        )
      ).status,
    ).toBe(401)
  })
  it.each(["users", "provider_identities"])("rolls back every account change if %s mutation fails", async table => {
    await env.AQUILLA_PG.prepare("INSERT INTO provider_identities(provider,subject,user_id) VALUES('google','stable-sub',1)").run()
    await env.AQUILLA_PG.prepare("INSERT INTO platform_admins(email) VALUES('alice@example.com')").run()
    await env.AQUILLA_PG.prepare("INSERT INTO password_reset_tokens(user_id,token_hash,expires_at) VALUES(1,'reset',now()+interval '1 day')").run()
    await request()
    const token=code()
    await pg.exec(`CREATE FUNCTION fail_email_change() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected failure'; END $$;
      CREATE TRIGGER fail_change BEFORE ${table==="users"?"UPDATE":"DELETE"} ON ${table}
      FOR EACH ROW EXECUTE FUNCTION fail_email_change();`)
    try {
      expect((await post("confirm",{token})).status).toBe(409)
      expect(await env.AQUILLA_PG.prepare("SELECT email,session_version FROM users WHERE id=1").first()).toEqual({email:"alice@example.com",session_version:0})
      expect(await env.AQUILLA_PG.prepare("SELECT subject FROM provider_identities WHERE user_id=1").first()).toEqual({subject:"stable-sub"})
      expect(await env.AQUILLA_PG.prepare("SELECT email FROM platform_admins").first()).toEqual({email:"alice@example.com"})
      expect(await env.AQUILLA_PG.prepare("SELECT token_hash FROM password_reset_tokens WHERE user_id=1").first()).toEqual({token_hash:"reset"})
      expect((await app.request("/api/v2/auth/me",{headers:authHeader(jwt)},testEnv)).status).toBe(200)
    } finally {
      await pg.exec(`DROP TRIGGER fail_change ON ${table}; DROP FUNCTION fail_email_change();`)
    }
    // The valid code remains retryable after a transaction failure.
    expect((await post("confirm",{token})).status).toBe(200)
  })
  it("rejects outstanding codes issued under the former Google-proof policy", async () => {
    await request()
    const token=code()
    const encoder=new TextEncoder()
    const key=await crypto.subtle.importKey("raw",encoder.encode(env.SECRET_KEY),{name:"HMAC",hash:"SHA-256"},false,["sign"])
    const digest=await crypto.subtle.sign("HMAC",key,encoder.encode(`email-change:1:${token}`))
    const oldHash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("")
    await env.AQUILLA_PG.prepare("UPDATE email_change_requests SET token_hash=? WHERE user_id=1").bind(oldHash).run()
    expect((await post("confirm",{token})).status).toBe(400)
    expect(await env.AQUILLA_PG.prepare("SELECT email FROM users WHERE id=1").first()).toEqual({email:"alice@example.com"})
    expect((await request()).status).toBe(200)
    expect((await post("confirm",{token:code()})).status).toBe(200)
  })

  it("atomically limits concurrent guesses and permits a fresh request after lockout", async () => {
    await request()
    const valid = code()
    const wrong = valid === "000000" ? "111111" : "000000"
    const responses = await Promise.all(Array.from({ length: 10 }, () => post("confirm", { token: wrong })))
    expect(responses.every(r => r.status === 400)).toBe(true)
    expect(await env.AQUILLA_PG.prepare("SELECT confirmation_attempts FROM email_change_requests WHERE user_id=1").first()).toEqual({ confirmation_attempts: 5 })
    expect((await post("confirm", { token: valid })).status).toBe(400)
    expect((await request()).status).toBe(200)
    expect((await post("confirm", { token: code() })).status).toBe(200)
  })
  it("caps wrong codes per account and change emails per address over a day, across fresh requests", async () => {
    // A new request used to reset the five guesses, so guessing never ran out.
    for (let round = 0; round < 3; round++) {
      // Each round is a new request; age the request throttle so only the day cap is in play.
      await env.AQUILLA_PG.prepare("DELETE FROM auth_rate_limit_events WHERE kind='social_link'").run()
      expect((await post("request", { email: `guess${round}@example.com`, password: "a strong password" })).status).toBe(200)
      const wrong = code() === "000000" ? "111111" : "000000"
      for (let i = 0; i < 5; i++) expect((await post("confirm", { token: wrong })).status).toBe(400)
    }
    await env.AQUILLA_PG.prepare("DELETE FROM auth_rate_limit_events WHERE kind='social_link'").run()
    send.mockClear()
    expect((await request()).status).toBe(429)
    expect(send).not.toHaveBeenCalled()
    expect((await post("confirm", { token: "123456" })).status).toBe(429)

    // Another account, same destination: the address stops receiving codes.
    await seedUser(2, "bob")
    await env.AQUILLA_PG.prepare("UPDATE users SET password_hash=(SELECT password_hash FROM users WHERE id=1) WHERE id=2").run()
    jwt = await jwtFor("bob")
    const statuses: number[] = []
    for (let i = 0; i < 7; i++) {
      await env.AQUILLA_PG.prepare("DELETE FROM auth_rate_limit_events WHERE kind='social_link'").run()
      statuses.push((await request()).status)
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429])
  })
  it("allows a correct fifth attempt and rejects malformed codes", async () => {
    await request()
    const valid = code()
    for (const token of ["12345", "1234567", "abcdef"]) expect((await post("confirm", { token })).status).toBe(400)
    const wrong = valid === "000000" ? "111111" : "000000"
    for (let i=0; i<4; i++) expect((await post("confirm", {token:wrong})).status).toBe(400)
    expect((await post("confirm", {token:valid})).status).toBe(200)
  })
  it("reports incorrect passwords before checking mail availability and sends nothing", async () => {
    for (const available of [true, false]) {
      testEnv.EMAIL = available ? { send } : undefined
      const response = await post("request", { email: "new@example.com", password: "wrong" })
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({ error: "incorrect_password" })
    }
    expect((await request()).status).toBe(503)
    testEnv.EMAIL = { send }
    expect((await request()).status).toBe(200)
    expect(send).toHaveBeenCalledOnce()
  })
  it("rejects reserved admin addresses", async () => {
    await env.AQUILLA_PG.prepare(
      "INSERT INTO platform_admins(email) VALUES('new@example.com')",
    ).run()
    expect((await request()).status).toBe(403)
    expect(send).not.toHaveBeenCalled()
  })
  it("keeps email unchanged if delivery fails", async () => {
    send.mockRejectedValueOnce(new Error("unavailable"))
    expect((await request()).status).toBe(503)
    expect(
      await env.AQUILLA_PG.prepare(
        "SELECT count(*)::int n FROM email_change_requests",
      ).first(),
    ).toEqual({ n: 0 })
  })
  it("expires mailbox proofs", async () => {
    await request()
    const token = code()
    await env.AQUILLA_PG.prepare(
      "UPDATE email_change_requests SET expires_at=now()-interval '1 second'",
    ).run()
    expect((await post("confirm", { token })).status).toBe(400)
  })
  it("invalidates a previous request when a replacement is sent", async () => {
    await request()
    const token = code()
    await request()
    expect((await post("confirm", { token })).status).toBe(400)
  })
  it("does not grant dev access for a new destination", async () => {
    testEnv.DEPLOYMENT_WORKER_NAME = "aquilla-auth-preview"
    testEnv.DEV_ACCESS_LIST = {
      get: async (email: string) =>
        email === "alice@example.com" ? "allowed" : null,
    }
    expect((await request()).status).toBe(403)
    expect(send).not.toHaveBeenCalled()
  })
  it("requires password setup even with a fresh Google proof linked to this account", async () => {
    await env.AQUILLA_PG.prepare(
      "UPDATE users SET password_hash=NULL WHERE id=1",
    ).run()
    await env.AQUILLA_PG.prepare(
      "INSERT INTO provider_identities(provider,subject,user_id) VALUES('google','stable-sub',1)",
    ).run()
    const googleCode = "c".repeat(64),
      verifier = "d".repeat(64)
    await env.AQUILLA_PG.prepare(
      `INSERT INTO social_login_flows(state_hash,browser_challenge,google_verifier,nonce,app_origin,status,subject,email,code_hash,expires_at)
   VALUES('state',?,'v','n','https://example.com','ready','stable-sub','old-google@example.com',?,now()+interval '5 minutes')`,
    )
      .bind(await pkceChallenge(verifier), await sha256Hex(googleCode))
      .run()
    const response = await post("request", {
      email: "new@example.com", google: { code: googleCode, verifier },
    })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({error:"password_required"})
    expect(send).not.toHaveBeenCalled()
    expect(await env.AQUILLA_PG.prepare("SELECT email FROM users WHERE id=1").first()).toEqual({email:"alice@example.com"})

  })
  it("preserves database admin grant atomically", async () => {
    await env.AQUILLA_PG.prepare(
      "INSERT INTO platform_admins(email) VALUES('alice@example.com')",
    ).run()
    expect((await request()).status).toBe(200)
    expect((await post("confirm", { token: code() })).status).toBe(200)
    expect(
      await env.AQUILLA_PG.prepare("SELECT email FROM platform_admins").first(),
    ).toEqual({ email: "new@example.com" })
  })
  it("refuses a destination taken after the email was sent", async () => {
    await request()
    const token = code()
    await seedUser(2, "new")
    expect((await post("confirm", { token })).status).toBe(403)
    expect(
      await env.AQUILLA_PG.prepare(
        "SELECT email FROM users WHERE id=1",
      ).first(),
    ).toEqual({ email: "alice@example.com" })
  })
  it("allows exactly one concurrent confirmation", async () => {
    await request()
    const token = code()
    const results = await Promise.all([
      post("confirm", { token }),
      post("confirm", { token }),
    ])
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    expect(
      await env.AQUILLA_PG.prepare(
        "SELECT session_version FROM users WHERE id=1",
      ).first(),
    ).toEqual({ session_version: 1 })
  })
  it("rejects a proof after a password reset generation change", async () => {
    await request()
    const token = code()
    await env.AQUILLA_PG.prepare(
      "UPDATE users SET session_version=session_version+1 WHERE id=1",
    ).run()
    expect((await post("confirm", { token })).status).not.toBe(200)
    expect(
      await env.AQUILLA_PG.prepare(
        "SELECT email FROM users WHERE id=1",
      ).first(),
    ).toEqual({ email: "alice@example.com" })
  })
  it("deletes old reset and email-verification capabilities", async () => {
    await env.AQUILLA_PG.prepare("INSERT INTO password_reset_tokens(user_id,token_hash,expires_at) VALUES(1,'old-reset',now()+interval '1 day')").run()
    await env.AQUILLA_PG.prepare("INSERT INTO email_verification_tokens(user_id,token_hash,expires_at) VALUES(1,'old-verification',now()+interval '1 day')").run()
    await request()
    expect((await post("confirm",{token:code()})).status).toBe(200)
    expect(await env.AQUILLA_PG.prepare("SELECT count(*)::int n FROM password_reset_tokens").first()).toEqual({n:0})
    expect(await env.AQUILLA_PG.prepare("SELECT count(*)::int n FROM email_verification_tokens").first()).toEqual({n:0})
  })
  it("requires admin step-up on production", async () => {
    testEnv.DEPLOYMENT_WORKER_NAME="aquilla-identity"
    testEnv.ADMIN_REQUIRE_ELEVATION="true"
    testEnv.WRANGLER_LOCAL="0"
    await env.AQUILLA_PG.prepare("INSERT INTO platform_admins(email) VALUES('alice@example.com')").run()
    expect((await request()).status).toBe(403)
    expect(send).not.toHaveBeenCalled()
  })

  it("rejects an email that is another account's username", async () => {
    await seedUser(2,"new@example.com")
    expect((await request()).status).toBe(403)
    expect(send).not.toHaveBeenCalled()
  })

  it.each(["alice@example.com",null])("rejects delayed old-mailbox reset proof: %s", async (emailAtIssue) => {
    await request()
    expect((await post("confirm",{token:code()})).status).toBe(200)
    const token="delayed-reset-token"
    await env.AQUILLA_PG.prepare("INSERT INTO password_reset_tokens(user_id,token_hash,expires_at,email_at_issue) VALUES(1,?,now()+interval '1 day',?)").bind(await sha256Hex(token),emailAtIssue).run()
    const response=await app.request("/api/v2/auth/password-reset/reset",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:"alice",token,new_password:"a replacement password"})},testEnv)
    expect(response.status).toBe(400)
    expect(await env.AQUILLA_PG.prepare("SELECT session_version FROM users WHERE id=1").first()).toEqual({session_version:1})
  })

  // [Pen test] 2026-11-16: the code only reaches the new mailbox, so the old
  // one is otherwise never told its account moved.
  it("tells the old address once the change lands, and only then", async () => {
    await request()
    const sent = () => (send.mock.calls as unknown as [{ to: string[]; subject: string; text: string }][]).map(([mail]) => mail)
    expect(sent().map(mail => mail.to)).toEqual([["new@example.com"]])
    const token = code()
    expect((await post("confirm", { token: token === "000000" ? "000001" : "000000" })).status).toBe(400)
    expect(sent()).toHaveLength(1)
    expect((await post("confirm", { token })).status).toBe(200)
    const notice = sent().at(-1)!
    expect(sent()).toHaveLength(2)
    expect(notice.to).toEqual(["alice@example.com"])
    expect(notice.subject).toBe("Your Aquilla account email was changed")
    // No code and no new address: the notice proves nothing and leaks nothing.
    expect(notice.text).not.toMatch(/[0-9]{6}|new@example\.com/)
  })

  it("still changes the email when the old-address notice cannot be delivered", async () => {
    await request()
    const token = code()
    send.mockRejectedValueOnce(new Error("unavailable"))
    expect((await post("confirm", { token })).status).toBe(200)
    expect(await env.AQUILLA_PG.prepare("SELECT email FROM users WHERE id=1").first()).toEqual({ email: "new@example.com" })
  })

  it("accepts password recovery issued to the newly verified email", async () => {
    await request()
    expect((await post("confirm",{token:code()})).status).toBe(200)
    send.mockClear()
    expect((await app.request("/api/v2/auth/password-reset/request",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"new@example.com"})},testEnv)).status).toBe(200)
    const mail=send.mock.calls.at(-1)![0].text
    const token=new URL(mail.replace("Reset your password: ","")).searchParams.get("token")
    expect(token).toBeTruthy()
    const response=await app.request("/api/v2/auth/password-reset/reset",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:"alice",token,new_password:"a replacement password"})},testEnv)
    expect(response.status).toBe(200)
  })

})
