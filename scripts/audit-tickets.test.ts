import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { marker } from "../smart-tests/adversarial/fingerprint"
import {
  AuditLeisureClient, auditFingerprint, cargoFindings, groupFindings, holdFor, parseHolds, planTickets,
  ticketBody, ticketTitle, type AuditFinding,
} from "./audit-tickets"
import type { LeisureIssue } from "../smart-tests/adversarial/leisure"

const finding = (over: Partial<AuditFinding>): AuditFinding => ({
  dir: ".", ecosystem: "npm", module: "nanoid", severity: "high", title: "nanoid: loop", ghsa: "GHSA-aaaa-bbbb-cccc",
  url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc", path: ".>@livestore/utils>nanoid", fixedIn: ">=5.1.0",
  allowlisted: false, ...over,
})

const holds = parseHolds(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "..", "docs/DEPENDENCY-RULES.md"), "utf8"))

describe("grouping and fingerprint", () => {
  it("makes one ticket per dir and package, skips allowlisted findings, and takes the highest severity", () => {
    const groups = groupFindings([
      finding({ ghsa: "GHSA-1", severity: "moderate" }),
      finding({ ghsa: "GHSA-2", severity: "high" }),
      finding({ ghsa: "GHSA-3", allowlisted: true }),
      finding({ dir: "zapier", module: "nanoid" }),
    ])
    expect(groups.map((g) => [g.dir, g.module, g.findings.length, g.severity])).toEqual([
      [".", "nanoid", 2, "high"], ["zapier", "nanoid", 1, "high"],
    ])
  })

  it("fingerprints dir + ecosystem + package, not the advisory set", () => {
    const a = auditFingerprint({ dir: ".", ecosystem: "npm", module: "nanoid" })
    expect(a).toMatch(/^[0-9a-f]{12}$/)
    expect(auditFingerprint({ dir: "zapier", ecosystem: "npm", module: "nanoid" })).not.toBe(a)
    expect(auditFingerprint({ dir: ".", ecosystem: "cargo", module: "nanoid" })).not.toBe(a)
  })

  it("files cargo findings one ticket per crate", () => {
    const rows = cargoFindings({ vulnerabilities: { list: [
      { advisory: { id: "RUSTSEC-1", title: "a" }, package: { name: "rustls", version: "0.23.38" }, versions: { patched: [">=0.23.40"] } },
      { advisory: { id: "RUSTSEC-2", title: "b" }, package: { name: "rustls", version: "0.23.38" } },
      { advisory: { id: "RUSTSEC-3", title: "c" }, package: { name: "quinn-proto", version: "0.11.17" } },
    ] } })
    expect(groupFindings(rows).map((g) => [g.module, g.findings.length])).toEqual([["quinn-proto", 1], ["rustls", 2]])
    expect(rows[0]).toMatchObject({ dir: "src-tauri", ecosystem: "cargo", fixedIn: ">=0.23.40" })
  })
})

describe("HITL rule", () => {
  it("reads holds from the rules doc, including prefix patterns", () => {
    expect(holds.flatMap((h) => h.packages)).toEqual(expect.arrayContaining(["postgres", "@livestore/*", "@cloudflare/sandbox", "@tanstack/react-table", "python"]))
  })

  it("holds a package named in a hold, or one pulled in through a held package", () => {
    const [direct] = groupFindings([finding({ module: "postgres", path: null })])
    expect(holdFor(direct, holds)?.heading).toContain("postgres")
    const [viaPath] = groupFindings([finding({})])
    expect(holdFor(viaPath, holds)?.heading).toContain("@livestore")
    const [free] = groupFindings([finding({ module: "form-data", dir: "zapier", path: "zapier-platform-core > form-data" })])
    expect(holdFor(free, holds)).toBeNull()
  })

  it("adds HITL to the planned labels only for held packages", () => {
    const plan = planTickets([finding({}), finding({ module: "form-data", dir: "zapier", path: "zapier-platform-core > form-data" })], holds)
    expect(plan.map((t) => t.labels.includes("HITL"))).toEqual([true, false])
  })
})

describe("ticket text", () => {
  const [group] = groupFindings([finding({ ghsa: "GHSA-1" }), finding({ ghsa: "GHSA-2", severity: "moderate" })])
  const body = ticketBody(group, holdFor(group, holds))

  it("has a plain title", () => {
    expect(ticketTitle(group)).toBe("Dependency audit: nanoid in root has 2 advisories (high)")
    expect(ticketTitle(groupFindings([finding({ dir: "zapier" })])[0])).toBe("Dependency audit: nanoid in zapier has 1 advisory (high)")
  })

  it("puts the readable part first, then a closed Agent notes block, then the marker", () => {
    expect(body.indexOf("GHSA-1")).toBeLessThan(body.indexOf("+++ Agent notes"))
    expect(body).toContain("**Does it ship?** Unknown.")
    expect(body).toContain("[GHSA-1](https://github.com/advisories/GHSA-aaaa-bbbb-cccc)")
    expect(body).toContain("> LiveStore is pre-1.0")
    const lines = body.split("\n")
    expect(lines.filter((l) => l === "+++ Agent notes")).toHaveLength(1)
    expect(lines.filter((l) => l === "+++")).toHaveLength(1)
    expect(lines.indexOf("+++")).toBeGreaterThan(lines.indexOf("+++ Agent notes"))
    expect(body).toContain("never a major version bump without a human")
    expect(body.trimEnd().endsWith(marker(auditFingerprint(group)))).toBe(true)
  })

  it("is deterministic, so an unchanged advisory set leaves the ticket alone", () => {
    expect(ticketBody(group, holdFor(group, holds))).toBe(body)
  })
})

/** Answers Leisure REST calls by route and records every request. */
function fakeLeisure(existing: LeisureIssue | null) {
  const calls: { method: string; url: string; body: Record<string, unknown> | null }[] = []
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    const method = init.method ?? "GET"
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null
    calls.push({ method, url, body })
    if (method === "GET" && url.includes("/v1/issues?")) {
      return new Response(JSON.stringify({ total: existing ? 1 : 0, issues: existing ? [existing] : [] }), { status: 200 })
    }
    if (method === "POST" && url.endsWith("/v1/issues")) {
      return new Response(JSON.stringify({ id: "AQU-5000", status: "Triage", title: body?.title ?? "" }), { status: 201 })
    }
    if (method === "PATCH" && url.includes("/v1/issues/")) {
      return new Response(JSON.stringify({ id: existing?.id ?? "AQU-4000", status: existing?.status ?? "Triage" }), { status: 200 })
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 })
  }) as typeof fetch
  return { calls, client: new AuditLeisureClient("leisure_test_token", fetchImpl, { baseUrl: "https://leisure.test" }) }
}

describe("create versus update", () => {
  const [ticket] = planTickets([finding({})], holds)

  it("creates in Triage with Bug, the dependency label and HITL", async () => {
    const { calls, client } = fakeLeisure(null)
    expect(await client.fileTicket(ticket)).toEqual({ identifier: "AQU-5000", action: "created" })
    const created = calls.find((c) => c.method === "POST" && c.url.endsWith("/v1/issues"))
    expect(created?.body).toMatchObject({
      status: "Triage",
      project: "Prototype Debugging",
      labels: ["Bug", "Infra & Deploy", "HITL"],
      title: ticket.title,
    })
  })

  it("updates title and description only when the advisory set changed, and never touches state", async () => {
    const { calls, client } = fakeLeisure({
      id: "AQU-4000", title: "old", status: "Done", description: `old\n\n${marker(ticket.fingerprint)}`,
    })
    expect(await client.fileTicket(ticket)).toEqual({ identifier: "AQU-4000", action: "updated" })
    const update = calls.find((c) => c.method === "PATCH")
    expect(Object.keys(update!.body!).sort()).toEqual(["description", "title"])
    expect(calls.some((c) => c.method === "POST")).toBe(false)
  })

  it("leaves a ticket untouched when its description already matches", async () => {
    const { calls, client } = fakeLeisure({
      id: "AQU-4000", title: ticket.title, status: "Triage", description: `${ticket.body}\n`,
    })
    expect(await client.fileTicket(ticket)).toEqual({ identifier: "AQU-4000", action: "unchanged" })
    expect(calls.some((c) => c.method === "PATCH" || c.method === "POST")).toBe(false)
  })

  it("finds the ticket in any state (including archived) by its marker", async () => {
    const { calls, client } = fakeLeisure(null)
    await client.fileTicket(ticket)
    const search = calls.find((c) => c.method === "GET")!
    const params = new URL(search.url).searchParams
    expect(params.get("status")).toBeNull()
    expect(params.get("includeArchived")).toBe("true")
    expect(params.get("query")).toBe(marker(ticket.fingerprint))
  })
})
