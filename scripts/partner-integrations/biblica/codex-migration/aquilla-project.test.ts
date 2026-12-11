import { afterEach, describe, expect, it, vi } from "vitest"
import { setLaneLanguages } from "./aquilla-project"

describe("setting source and target lane languages on the migrated project", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("patches blank source and default target lanes and leaves already-named lanes alone", async () => {
    const patches: { url: string; body: unknown }[] = []
    let lanes = [
      { id: "src00001", role: "source", language: "", legacyTag: null },
      { id: "tgt00001", role: "target", language: "", legacyTag: "" },
    ]
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET"
      if (method === "GET") {
        return { ok: true, status: 200, json: async () => ({ lanes }), text: async () => "" }
      }
      if (method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { language: string }
        patches.push({ url: String(url), body })
        const laneId = String(url).split("/").pop()
        lanes = lanes.map((lane) => (lane.id === laneId ? { ...lane, language: body.language } : lane))
        return { ok: true, status: 200, json: async () => ({ lane: lanes.find((lane) => lane.id === laneId) }), text: async () => "" }
      }
      throw new Error(`unexpected ${method} ${String(url)}`)
    })

    const session = { authBase: "https://auth.example.invalid", jwt: "jwt-token" }

    const first = await setLaneLanguages(session, "proj-1", { source: "English", target: "French" })
    expect(first).toEqual({ source: "English", target: "French", updated: ["source", "target"] })
    expect(patches).toEqual([
      { url: "https://auth.example.invalid/api/v2/projects/proj-1/lanes/src00001", body: { language: "English" } },
      { url: "https://auth.example.invalid/api/v2/projects/proj-1/lanes/tgt00001", body: { language: "French" } },
    ])

    // Re-running after a maintainer renamed a lane leaves it untouched.
    patches.length = 0
    lanes = lanes.map((lane) => (lane.role === "target" ? { ...lane, language: "French (Revised)" } : lane))
    const second = await setLaneLanguages(session, "proj-1", { source: "English", target: "French" })
    expect(second).toEqual({ source: "English", target: "French (Revised)", updated: [] })
    expect(patches).toEqual([])
  })
})
