import { describe, expect, it } from "vitest"
import { buildCheckRunPayload, postCheckRun } from "./release-risk-check.mjs"

describe("release-risk-check", () => {
  const SHA = "abcdef1234567890abcdef1234567890abcdef12"

  it("builds a completed neutral check run payload for needs-a-person holds", () => {
    const payload = buildCheckRunPayload({
      name: "replay-gate",
      headSha: SHA,
      conclusion: "neutral",
      title: "Needs a person: golden.json changed",
      summary: "Review the golden diff and add release:approved.",
    })
    expect(payload).toEqual({
      name: "replay-gate",
      head_sha: SHA,
      status: "completed",
      conclusion: "neutral",
      output: {
        title: "Needs a person: golden.json changed",
        summary: "Review the golden diff and add release:approved.",
      },
    })
  })

  it("rejects invalid conclusions or SHAs", () => {
    expect(() =>
      buildCheckRunPayload({
        name: "replay-gate",
        headSha: "not-a-sha",
        conclusion: "neutral",
        title: "x",
      }),
    ).toThrow(/invalid headSha/)

    expect(() =>
      buildCheckRunPayload({
        name: "replay-gate",
        headSha: SHA,
        conclusion: "skipped" as "neutral",
        title: "x",
      }),
    ).toThrow(/invalid conclusion/)
  })

  it("posts the payload to the GitHub check-runs endpoint", async () => {
    let capturedUrl = ""
    let capturedBody = ""
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      capturedUrl = url
      capturedBody = String(init?.body ?? "")
      return new Response(JSON.stringify({ id: 42 }), { status: 201 })
    }) as typeof fetch

    const res = await postCheckRun(
      { name: "risk-review", headSha: SHA, conclusion: "neutral", title: "Needs a person: touches infra" },
      { token: "test-token", fetchImpl },
    )
    expect(res).toEqual({ id: 42 })
    expect(capturedUrl).toBe("https://api.github.com/repos/genesis-ai-dev/aquilla/check-runs")
    expect(JSON.parse(capturedBody)).toMatchObject({
      name: "risk-review",
      head_sha: SHA,
      status: "completed",
      conclusion: "neutral",
    })
  })
})
