import { describe, expect, it, vi } from "vitest"
import type { AquillaDb } from "../../../db/shim/postgres"
import { devAccessRefusal, type DevAccessEnv } from "./dev-access"

type Owner = { email: string | null; admin: boolean | null } | null

function db(owner: Owner | Error) {
  const first = vi.fn(async () => {
    if (owner instanceof Error) throw owner
    return owner
  })
  const bind = vi.fn(() => ({ first }))
  const prepare = vi.fn(() => ({ bind }))
  return { handle: { prepare } as unknown as AquillaDb, prepare, bind }
}

function kv(listed: string[], fail = false): DevAccessEnv["DEV_ACCESS_LIST"] {
  return {
    get: (async (key: string) => {
      if (fail) throw new Error("kv down")
      return listed.includes(key) ? "{}" : null
    }) as KVNamespace["get"],
  }
}

function request(authorization?: string): Request {
  return new Request("https://api.dev.aquilla.app/sync/api/v1/external/me", {
    headers: authorization ? { Authorization: authorization } : {},
  })
}

const TOKEN = "Bearer aqk_" + "a".repeat(40)

describe("devAccessRefusal", () => {
  it("does nothing outside development, without touching the database", async () => {
    for (const ENVIRONMENT of ["production", "local", undefined]) {
      const pg = db({ email: "outsider@example.com", admin: false })
      expect(await devAccessRefusal(request(TOKEN), { ENVIRONMENT, AQUILLA_PG: pg.handle })).toBeNull()
      expect(pg.prepare).not.toHaveBeenCalled()
    }
  })

  it("leaves sync tokens and anonymous requests to the routes", async () => {
    const pg = db({ email: "outsider@example.com", admin: false })
    const env = { ENVIRONMENT: "development", AQUILLA_PG: pg.handle, DEV_ACCESS_LIST: kv([]) }
    expect(await devAccessRefusal(request(), env)).toBeNull()
    expect(await devAccessRefusal(request("Bearer eyJhbGciOi.payload.sig"), env)).toBeNull()
    expect(pg.prepare).not.toHaveBeenCalled()
  })

  it("leaves an unknown token to the route's own 401 and throttle", async () => {
    const env = { ENVIRONMENT: "development", AQUILLA_PG: db(null).handle, DEV_ACCESS_LIST: kv([]) }
    expect(await devAccessRefusal(request(TOKEN), env)).toBeNull()
  })

  it("refuses a valid credential whose owner is not listed", async () => {
    const pg = db({ email: "outsider@example.com", admin: false })
    const env = { ENVIRONMENT: "development", AQUILLA_PG: pg.handle, DEV_ACCESS_LIST: kv(["listed@example.com"]) }
    const res = await devAccessRefusal(request(TOKEN), env)
    expect(res?.status).toBe(403)
    expect(await res?.json()).toMatchObject({ error: { code: "permission_denied" } })
    // The lookup is by hash; the raw token never reaches SQL.
    expect(JSON.stringify(pg.bind.mock.calls)).not.toContain("aqk_")
  })

  it("lets a listed owner and a platform admin through", async () => {
    const listed = { ENVIRONMENT: "development", AQUILLA_PG: db({ email: "listed@example.com", admin: false }).handle, DEV_ACCESS_LIST: kv(["listed@example.com"]) }
    expect(await devAccessRefusal(request(TOKEN), listed)).toBeNull()
    // Admins pass with no KV read, so a KV outage cannot lock them out.
    const admin = { ENVIRONMENT: "development", AQUILLA_PG: db({ email: "admin@example.com", admin: true }).handle, DEV_ACCESS_LIST: kv([], true) }
    expect(await devAccessRefusal(request(TOKEN), admin)).toBeNull()
  })

  it("fails closed when the list is unbound, unreadable, or the lookup throws", async () => {
    const owner = { email: "listed@example.com", admin: false }
    const silence = vi.spyOn(console, "error").mockImplementation(() => {})
    const unbound = await devAccessRefusal(request(TOKEN), { ENVIRONMENT: "development", AQUILLA_PG: db(owner).handle })
    const unreadable = await devAccessRefusal(request(TOKEN), { ENVIRONMENT: "development", AQUILLA_PG: db(owner).handle, DEV_ACCESS_LIST: kv(["listed@example.com"], true) })
    const broken = await devAccessRefusal(request(TOKEN), { ENVIRONMENT: "development", AQUILLA_PG: db(new Error("pg down")).handle, DEV_ACCESS_LIST: kv(["listed@example.com"]) })
    silence.mockRestore()
    expect([unbound?.status, unreadable?.status, broken?.status]).toEqual([403, 403, 403])
  })
})
