import { describe, it, expect } from "vitest"
import { renderReport, publishReport, evidenceDefect } from "./smart-test-comment.mjs"

const sha = "a".repeat(40)
const title = "Jev project outcome: comment"
function suite() {
  return { schemaVersion: 2, build: sha, dirty: false, status: "passed", planned: [title],
    tests: [{ title, status: "passed", durationMs: 1200, evidence: {
      "smart-testing-evidence": { build: sha, dirty: false, inputObserved: true,
        outcome: { verdict: "passed", checks: { durable: true, fresh: true } },
        agent: { status: "done", modelCalls: [{ usage: { cost: 0.001 } }] } },
    } }] }
}
const render = (value) => renderReport({ sha, phase: "finished", suite: value })
describe("truthful outcome report", () => {
  it("allows only scoped opaque Hetzner evidence links", () => {
    const url = `https://aquilla-qa.5-161-201-46.sslip.io/aquilla-qa/artifacts/${"a".repeat(64)}/suite.json`
    const report = renderReport({ sha, phase: "finished", suite: suite(), runUrl: url })
    expect(report).toContain("expires after seven days")
    for (const runUrl of ["https://evil.example/suite.json", url + "?redirect=evil", url.replace("https:", "http:")]) {
      expect(() => renderReport({ sha, phase: "finished", runUrl })).toThrow("Invalid workflow URL")
    }
  })
  it("renders independent passes, cost, and commit identity", () => {
    expect(render(suite())).toContain("**PASS — all listed outcomes verified.**")
    expect(render(suite())).toContain("VERIFIED PASS")
    expect(render(suite())).toContain("$0.001000 (1/1 calls")
    expect(render(suite())).toContain(sha)
  })
  it("never treats setup as a pass", () => {
    const report = renderReport({ sha, phase: "running" })
    expect(report).toContain("No outcome has passed yet")
    expect(report).not.toContain("VERIFIED PASS")
  })
  it("shows live progress per finished step and journey without claiming an outcome", () => {
    const progress = { stage: "tests", elapsedS: 212.4,
      steps: [{ name: "dependencies", seconds: 2.1, detail: "reused" }, { name: "build", seconds: 20.7, detail: "test-mode dist" },
        { name: "stack", seconds: 31, detail: "workers and preview up" }],
      total: 12,
      journeys: [{ title: "DOM audit: surfaces", state: "finished" }, { title: "Jev edit | durability", state: "failed" },
        { title: "Jev project outcome: rename", state: "running" }] }
    const report = renderReport({ sha, phase: "running", progress })
    expect(report).toContain("**Running.** No outcome has passed yet. 212 s elapsed.")
    expect(report).toContain("- Dependencies: 2.1 s (reused)")
    expect(report).toContain("- App build: 20.7 s (test-mode dist)")
    expect(report).toContain("- Journeys: 2 of 12 finished, 1 failed so far")
    expect(report).toContain("| Jev edit &#124; durability | FAILED |")
    expect(report).toContain("| Jev project outcome: rename | running… |")
    expect(report).toContain("| DOM audit: surfaces | finished — outcome pending |")
    expect(report).not.toContain("VERIFIED PASS")
    expect(report).not.toContain("PASS —")
  })
  it("falls back to the starting line when progress is missing or malformed", () => {
    for (const progress of [undefined, null, "x", { steps: "no", journeys: 3 }]) {
      const report = renderReport({ sha, phase: "running", progress })
      expect(report).toContain("No outcome has passed yet")
      expect(report).not.toContain("| Journey | Progress |")
    }
  })
  it("reports elapsed parallel time rather than adding overlapping test durations", () => {
    const value = { ...suite(), parallel: { shards: 4, wallMs: 51000, longestShardTestMs: 30000 } }
    expect(render(value)).toContain("4 isolated stacks; 51.0 s including setup; 30.0 s for the slowest test shard")
  })
  for (const [name, change] of [
    ["dirty checkout", (s) => { s.dirty = true }],
    ["wrong commit", (s) => { s.build = "b".repeat(40) }],
    ["unfinished suite", (s) => { s.status = "running" }],
    ["missing test", (s) => { s.planned.push("missing") }],
    ["duplicate result", (s) => { s.tests.push(s.tests[0]) }],
    ["no planned tests", (s) => { s.planned = [] }],
    ["failed Playwright result", (s) => { s.tests[0].status = "failed" }],
    ["stale journey evidence", (s) => { s.tests[0].evidence["smart-testing-evidence"].build = "b".repeat(40) }],
    ["wrong server outcome", (s) => { s.tests[0].evidence["smart-testing-evidence"].outcome.checks.durable = false }],
    ["empty checks", (s) => { s.tests[0].evidence["smart-testing-evidence"].outcome.checks = {} }],
    ["unobserved input", (s) => { s.tests[0].evidence["smart-testing-evidence"].inputObserved = false }],
    ["driver error", (s) => { s.tests[0].evidence["smart-testing-evidence"].agent.status = "driver_error" }],
    ["blocked agent", (s) => { s.tests[0].evidence["smart-testing-evidence"].agent.status = "blocked" }],
    ["no evidence", (s) => { s.tests[0].evidence = {} }],
  ]) {
    it(`does not pass ${name}`, () => {
      const value = suite()
      change(value)
      expect(render(value)).not.toContain("**PASS — all listed outcomes verified.**")
    })
  }
  it("does not pass a setup failure or missing artifact", () => {
    expect(render(undefined)).toContain("HARNESS UNAVAILABLE")
    expect(render(undefined)).toContain("No complete, clean-checkout evidence matches this commit")
    expect(renderReport({ sha, phase: "finished", suite: suite(), jobStatus: "failure" }))
      .not.toContain("**PASS — all listed outcomes verified.**")
  })
  it("preserves a product failure and lists missing journeys", () => {
    const value = suite()
    value.tests[0].evidence["smart-testing-evidence"].outcome.verdict = "product_failure"
    value.planned.push("Unrun journey")
    expect(render(value)).toContain("PRODUCT FAILURE")
    expect(render(value)).toContain("| Unrun journey | NOT RUN |")
  })
  it("names which precondition disqualified the evidence", () => {
    // AQU-1354: the wholesale mode said only "setup, execution, or evidence
    // collection failed", so an operator could not tell a stale harness image
    // from a dirty checkout without root-only host logs.
    expect(render(undefined)).toContain("No evidence file reached the reporter")
    expect(render({ ...suite(), schemaVersion: 1 })).toContain("does not match this reporter")
    expect(render({ ...suite(), build: "b".repeat(40) })).toContain("not this PR head")
    expect(render({ ...suite(), dirty: true })).toContain("was not clean")
    expect(render({ ...suite(), planned: [] })).toContain("no journey plan")
    expect(render({ ...suite(), tests: null })).toContain("no journey results")
    expect(evidenceDefect(suite(), sha)).toBe(null)
  })
  it("does not let hostile evidence fields break out of the reason sentence", () => {
    // Evidence is written by the harness container, so a defect reason must not
    // become a new table row or a new line in the report.
    const report = render({ ...suite(), build: "bb|x\n**PASS - verified.**" })
    expect(report).toContain("&#124;")
    expect(report).not.toContain("|x")
    // The reason stays one line inside one sentence: no new row, no new line,
    // and no verdict of its own.
    expect(report.split("\n").length).toBe(render({ ...suite(), build: "b".repeat(40) }).split("\n").length)
    expect(report).not.toContain("**PASS — all listed outcomes verified.**")
    // Long values are truncated, so evidence cannot append prose of its own.
    const long = render({ ...suite(), build: "c".repeat(200) })
    expect(long).toContain("c".repeat(40))
    expect(long).not.toContain("c".repeat(41))
  })
  it("separates a real model-free failure from an unknown outcome", () => {
    // Both are "not a pass", but only one is evidence about the product. Sharing
    // one word is what made the DOM-audit row unreadable for weeks.
    const domAudit = (status, { besideSelfTest = false } = {}) => {
      const value = suite()
      value.tests[0].title = "DOM audit: project surfaces and editor activation use Jev's actual snapshot"
      value.tests[0].status = status
      value.tests[0].evidence = { "dom-audit": { reports: [] } }
      value.planned = [value.tests[0].title]
      if (besideSelfTest) {
        value.planned.unshift(selfTest)
        value.tests.unshift({ title: selfTest, status: "passed", durationMs: 1300,
          evidence: { "oracle-qualification": { real: true } } })
      }
      return render(value)
    }
    expect(domAudit("failed")).toContain("FAIL (model-free check)")
    expect(domAudit("failed")).not.toContain("INCONCLUSIVE")
    expect(domAudit("failed")).toContain("**NOT A PASS")
    for (const status of ["timedOut", "interrupted", "skipped"]) {
      // AQU-1350: alone, an unknown outcome is a run with no verdict at all,
      // which withholds its rows. The label is read beside a passing self-test.
      const report = domAudit(status, { besideSelfTest: true })
      expect(report).toContain("INCONCLUSIVE")
      expect(report).not.toContain("FAIL (model-free check)")
      expect(domAudit(status)).toContain("HARNESS UNAVAILABLE")
      expect(domAudit(status)).not.toContain("FAIL (model-free check)")
    }
    expect(domAudit("passed")).toContain("PASS (model-free check)")
  })
  it("states plainly that the same commit cannot be re-run, and who can requeue it", () => {
    for (const value of [suite(), undefined]) {
      const report = render(value)
      expect(report).toContain("Re-runs on this commit are not available")
      expect(report).toContain("discarded as a duplicate")
      expect(report).toContain("Push a new commit")
      expect(report).toContain("QA host operator")
    }
  })
  it("escapes title markup instead of manufacturing table rows", () => {
    const value = suite()
    value.tests[0].title = "Jev test | fake\n<b>"
    value.planned = [value.tests[0].title]
    expect(render(value)).toContain("Jev test &#124; fake &lt;b&gt;")
  })
})

const selfTest = "oracle qualification: rejects a missing write and accepts a real durable edit"
/** A run carrying the oracle self-test alongside one live journey. */
function qualified({ selfTestStatus = "passed", journeyStatus = "passed" } = {}) {
  const value = suite()
  value.status = selfTestStatus === "passed" && journeyStatus === "passed" ? "passed" : "failed"
  value.planned = [selfTest, title]
  value.tests[0].status = journeyStatus
  value.tests.unshift({
    title: selfTest, status: selfTestStatus, durationMs: 1300,
    evidence: selfTestStatus === "passed" ? { "oracle-qualification": { real: true } } : {},
  })
  return value
}
describe("a dead harness is not a finding about the commit", () => {
  it("withholds journey rows when the oracle self-test did not pass", () => {
    const report = render(qualified({ selfTestStatus: "failed", journeyStatus: "failed" }))
    expect(report).toContain("HARNESS UNAVAILABLE")
    expect(report).toContain("It is not a product finding, and it is not a pass.")
    expect(report).toContain(`1 of 1: ${selfTest}`)
    // The per-journey table is what reads as the pull request's fault.
    expect(report).not.toContain("| Journey | Result | Duration |")
    expect(report).not.toContain("NOT A PASS")
    expect(report).not.toContain("**PASS — all listed outcomes verified.**")
  })
  it("does not publish an unqualified run's product failure as a product finding", () => {
    const value = qualified({ selfTestStatus: "failed" })
    value.tests[1].evidence["smart-testing-evidence"].outcome.verdict = "product_failure"
    expect(render(value)).toContain("HARNESS UNAVAILABLE")
    expect(render(value)).not.toContain("PRODUCT FAILURE")
  })
  it("reports a real product failure once the self-test qualifies the run", () => {
    const value = qualified()
    value.tests[1].evidence["smart-testing-evidence"].outcome.verdict = "product_failure"
    const report = render(value)
    expect(report).toContain("PRODUCT FAILURE")
    expect(report).toContain("| Journey | Result | Duration |")
    expect(report).not.toContain("HARNESS UNAVAILABLE")
  })
  it("still reports a fully qualified pass", () => {
    const report = render(qualified())
    expect(report).toContain("**PASS — all listed outcomes verified.**")
    expect(report).toContain("PASS (model-free check)")
    expect(report).not.toContain("HARNESS UNAVAILABLE")
  })
  it("calls a run with no verdict at all unavailable even without a self-test", () => {
    const value = suite()
    value.tests[0].evidence = {}
    const report = render(value)
    expect(report).toContain("HARNESS UNAVAILABLE")
    expect(report).toContain("No journey reached a verdict (0 of 1 planned).")
  })
})

function harness({ comments = [], currentSha = sha, secondSha = currentSha, state = "open" } = {}) {
  const writes = []
  let reads = 0
  const pull = (head) => ({ state, head: { sha: head, repo: { full_name: "genesis-ai-dev/aquilla" } } })
  const fetchImpl = async (url, options) => {
    let result
    if (options.method !== "GET") {
      result = { id: 12, ...JSON.parse(options.body) }
      writes.push({ url, method: options.method, ...result })
    } else if (url.includes("/comments?")) {
      const page = Number(new URL(url).searchParams.get("page"))
      result = comments.slice((page - 1) * 100, page * 100)
    } else result = pull(++reads === 1 ? currentSha : secondSha)
    return { ok: true, json: async () => result }
  }
  return { writes, options: { pr: 716, sha, body: render(suite()), token: "fake", author: "qa", fetchImpl } }
}
describe("PR publication", () => {
  it("posts and updates only the reporting identity's comment", async () => {
    const h = harness()
    expect(await publishReport(h.options)).toBe("created")
    expect(h.writes[0].method).toBe("POST")
    const own = { id: 12, user: { login: "qa" }, body: "<!-- aquilla-smart-tests --> old" }
    const update = harness({ comments: [own] })
    expect(await publishReport(update.options)).toBe("updated")
    expect(update.writes[0].method).toBe("PATCH")
    const unchanged = harness({ comments: [{ ...own, body: h.options.body }] })
    expect(await publishReport(unchanged.options)).toBe("unchanged")
    expect(unchanged.writes).toEqual([])
    const other = harness({ comments: [{ ...own, user: { login: "someone-else" } }] })
    expect(await publishReport(other.options)).toBe("created")
  })
  it("finds its existing comment beyond the first page", async () => {
    const comments = Array.from({ length: 100 }, (_, id) => ({ id, body: "other" }))
    comments.push({ id: 101, user: { login: "qa" }, body: "<!-- aquilla-smart-tests --> old" })
    const h = harness({ comments })
    expect(await publishReport(h.options)).toBe("updated")
    expect(h.writes[0].url).toContain("/issues/comments/101")
  })
  for (const config of [{ currentSha: "b".repeat(40) }, { secondSha: "b".repeat(40) }, { state: "closed" }]) {
    it(`does not overwrite a newer or closed PR: ${JSON.stringify(config)}`, async () => {
      const h = harness(config)
    expect(await publishReport(h.options)).toBe("superseded")
    expect(h.writes).toEqual([])
    })
  }
})

const releaseRef = "release/2026/10/07-01"
describe("release HEAD publication", () => {
  it("states the deploy rule for each result", () => {
    const pass = renderReport({ sha, phase: "finished", suite: qualified(), releaseRef })
    expect(pass).toContain("**PASS — a person may deploy this release HEAD.**")
    expect(pass).toContain("Only a result for this branch's current HEAD counts.")
    expect(pass).not.toContain("Advisory coverage, not a release guarantee")

    const failed = qualified()
    failed.tests[1].evidence["smart-testing-evidence"].outcome.verdict = "product_failure"
    const fail = renderReport({ sha, phase: "finished", suite: failed, releaseRef })
    expect(fail).toContain("**FAIL — this release HEAD does not deploy.**")

    const unknown = qualified()
    unknown.tests[1].status = "timedOut"
    unknown.tests[1].evidence = { "dom-audit": { reports: [] } }
    unknown.tests[1].title = "DOM audit: kept beside the self-test"
    unknown.planned = [selfTest, unknown.tests[1].title]
    const inconclusive = renderReport({ sha, phase: "finished", suite: unknown, releaseRef })
    expect(inconclusive).toContain("**INCONCLUSIVE — this does not hold the deploy.**")
    expect(inconclusive).not.toContain("**FAIL — this release HEAD does not deploy.**")

    const unavailable = renderReport({ sha, phase: "finished", releaseRef })
    expect(unavailable).toContain("**HARNESS UNAVAILABLE does not hold this deploy.**")
    expect(unavailable).not.toContain("**FAIL — this release HEAD does not deploy.**")
  })

  it("posts a commit comment and drops a moved branch", async () => {
    const writes = []
    const fetchImpl = async (url, options) => {
      if (options.method !== "GET") {
        writes.push({ url, method: options.method })
        return { ok: true, json: async () => ({ id: 4 }) }
      }
      if (url.includes("/comments")) return { ok: true, json: async () => [] }
      return { ok: true, json: async () => ({ sha }) }
    }
    const body = renderReport({ sha, phase: "running", releaseRef })
    expect(await publishReport({ ref: releaseRef, sha, body, token: "fake", author: "qa", fetchImpl })).toBe("created")
    expect(writes[0].url).toContain(`/commits/${sha}/comments`)
    expect(writes[0].method).toBe("POST")

    const moved = async (url, options) => {
      if (options.method !== "GET") throw new Error("should not write")
      return { ok: true, json: async () => ({ sha: "b".repeat(40) }) }
    }
    expect(await publishReport({ ref: releaseRef, sha, body, token: "fake", author: "qa", fetchImpl: moved })).toBe("superseded")
  })

  it("updates the existing commit comment at GitHub's /comments/{id} route", async () => {
    // The runner posts "Starting" first, then rewrites that same comment with
    // the verdict. GitHub updates a commit comment at /repos/{o}/{r}/comments/{id};
    // a /commits/comments/{id} path is read as a commit lookup and fails, so the
    // verdict never lands and the deploy check waits forever.
    const writes = []
    const fetchImpl = async (url, options) => {
      if (options.method !== "GET") {
        writes.push({ url, method: options.method })
        return { ok: true, json: async () => ({ id: 207830084 }) }
      }
      if (url.includes("/comments")) {
        return { ok: true, json: async () => [{ id: 207830084, user: { login: "qa" }, body: `${renderReport({ sha, phase: "running", releaseRef })}` }] }
      }
      return { ok: true, json: async () => ({ sha }) }
    }
    const body = renderReport({ sha, phase: "finished", releaseRef })
    expect(await publishReport({ ref: releaseRef, sha, body, token: "fake", author: "qa", fetchImpl })).toBe("updated")
    expect(writes[0].method).toBe("PATCH")
    expect(writes[0].url).toMatch(/\/repos\/genesis-ai-dev\/aquilla\/comments\/207830084$/)
  })
})
