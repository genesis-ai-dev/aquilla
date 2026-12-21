import { describe, expect, it } from "vitest"
import { LeisureClient, rollupBody, ticketBody, type Finding, type LeisureIssue, type RunSummary } from "./leisure"
import { marker } from "./fingerprint"

const finding: Finding = {
  fingerprint: "abc123def456", attackId: "edit.reload-mid-type", mode: "condition", journey: "edit",
  reason: "Failed: requirementsMet.", failedChecks: ["requirementsMet"], diffs: [], unmet: ["target-value"],
  goal: "Change row one.", secondGoal: null, mutator: "reload", fuzzSeed: null,
  runId: "run-1", target: "dev", deployedSha: "6cf6da7", evidencePath: "smart-tests/results/adv-run-1/suite.json",
  projectIds: ["p1"],
}

interface RecordedCall {
  method: string
  url: string
  auth: string | null
  body: Record<string, unknown> | null
}

/** Records every Leisure REST call and answers by route. */
function fakeLeisure(existing: LeisureIssue | null) {
  const calls: RecordedCall[] = []
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    const method = init.method ?? "GET"
    const headers = new Headers(init.headers)
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null
    calls.push({ method, url, auth: headers.get("Authorization"), body })
    if (method === "GET" && url.includes("/v1/issues?")) {
      return new Response(JSON.stringify({ total: existing ? 1 : 0, issues: existing ? [existing] : [] }), { status: 200 })
    }
    if (method === "POST" && url.endsWith("/v1/issues")) {
      return new Response(JSON.stringify({ id: "AQU-9999", status: "Triage", title: body?.title ?? "" }), { status: 201 })
    }
    if (method === "POST" && url.endsWith("/comments")) {
      return new Response(JSON.stringify({ id: "AQU-1400", comment: { id: "c1", body: body?.body } }), { status: 201 })
    }
    return new Response(JSON.stringify({ error: "unexpected route" }), { status: 404 })
  }) as typeof fetch
  return { calls, client: new LeisureClient("leisure_test_token", fetchImpl, { baseUrl: "https://leisure.test" }) }
}

describe("Leisure filing", () => {
  it("creates new findings in Triage linked to AQU-1330, never in Todo", async () => {
    const { calls, client } = fakeLeisure(null)
    expect(await client.fileFinding(finding)).toBe("AQU-9999")
    const created = calls.find((call) => call.method === "POST" && call.url.endsWith("/v1/issues"))
    expect(created?.auth).toBe("Bearer leisure_test_token")
    expect(created?.body).toMatchObject({
      status: "Triage",
      project: "Prototype Debugging",
      labels: ["Bug"],
      relatedTo: ["AQU-1330"],
    })
    expect(String(created?.body?.description)).toContain("adv-fp:abc123def456")
  })

  it("comments on the open ticket with the same fingerprint instead of opening a duplicate", async () => {
    const { calls, client } = fakeLeisure({
      id: "AQU-1400",
      title: "Existing",
      description: `Prior finding\n\n${marker(finding.fingerprint)}`,
      status: "Triage",
    })
    expect(await client.fileFinding(finding)).toBe("AQU-1400")
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/v1/issues"))).toBe(false)
    const comment = calls.find((call) => call.url.endsWith("/v1/issues/AQU-1400/comments"))
    expect(comment?.method).toBe("POST")
    expect(String(comment?.body?.body)).toContain("run `run-1`")
  })

  it("opens a new ticket if the matching fingerprint ticket is already Done or Canceled", async () => {
    const { calls, client } = fakeLeisure({
      id: "AQU-1400",
      title: "Closed",
      description: `Prior finding\n\n${marker(finding.fingerprint)}`,
      status: "Done",
    })
    expect(await client.fileFinding(finding)).toBe("AQU-9999")
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/v1/issues"))).toBe(true)
  })

  it("posts the rollup comment on AQU-1338", async () => {
    const { calls, client } = fakeLeisure(null)
    const summary: RunSummary = { runId: "run-1", target: "dev", deployedSha: null, harnessAvailable: true, harnessReason: "",
      counts: { passed: 3 }, inconclusive: [], navigability: [], tickets: [], evidencePath: "x" }
    await client.postRollup(summary)
    expect(calls.at(-1)?.url).toBe("https://leisure.test/v1/issues/AQU-1338/comments")
  })
})

describe("ticket and rollup text", () => {
  it("carries the exact goal, condition and build, so a human can reproduce it", () => {
    const body = ticketBody(finding)
    expect(body).toContain("> Change row one.")
    expect(body).toContain("`reload`")
    expect(body).toContain("`6cf6da7`")
  })

  it("leads with HARNESS UNAVAILABLE when the harness is dead", () => {
    const text = rollupBody({ runId: "r", target: "dev", deployedSha: null, harnessAvailable: false,
      harnessReason: "The canary health check failed (1 of 2).", counts: {}, inconclusive: [], navigability: [], tickets: [], evidencePath: "x" })
    expect(text.startsWith("**HARNESS UNAVAILABLE**")).toBe(true)
    expect(text).toContain("No tickets were filed")
  })
})
