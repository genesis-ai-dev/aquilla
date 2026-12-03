import { afterEach, describe, expect, it } from "vitest"
import { databaseUrl, redactSecrets } from "./db"

const envKeys = ["DATABASE_URL", "HOSTADDR", "PGURL"] as const
const saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of envKeys) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

describe("databaseUrl", () => {
  it("reads only DATABASE_URL", () => {
    delete process.env.DATABASE_URL
    process.env.PGURL = "ignored"
    expect(() => databaseUrl()).toThrow(/DATABASE_URL/)
  })

  it("rejects a URL that is not a single token", () => {
    process.env.DATABASE_URL = "not a url"
    expect(() => databaseUrl()).toThrow(/single token/)
  })
})

describe("redactSecrets", () => {
  it("removes DSNs and env assignments from an error", () => {
    const dsn = ["postgres", "://", "someone", ":", "longsecret", "@", "db.example/db"].join("")
    expect(redactSecrets(`connect ${dsn} failed`)).toBe("connect [redacted-dsn] failed")
    expect(redactSecrets("DATABASE_URL=secret HOSTADDR=10.0.0.1")).toBe("[redacted] [redacted]")
    expect(redactSecrets("endpoint mismatch")).toBe("endpoint mismatch")
  })
})
