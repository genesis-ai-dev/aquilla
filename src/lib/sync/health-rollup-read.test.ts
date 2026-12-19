import { afterEach, describe, expect, it, vi } from "vitest"
import { fetchHealthRollup } from "./health-rollup-read"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("fetchHealthRollup lane", () => {
  it("sends a named lane and a blank lane, and omits an unnamed one", async () => {
    const seen: Array<string | null> = []
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      seen.push(new URL(url).searchParams.get("lane"))
      return {
        ok: true,
        json: async () => ({ projectHealth: 0, fileHealth: {}, totalCells: 0, tookMs: 1 }),
      }
    }))

    await fetchHealthRollup({ projectId: "p", jwt: "t", lane: "es" })
    await fetchHealthRollup({ projectId: "p", jwt: "t", lane: "" })
    await fetchHealthRollup({ projectId: "p", jwt: "t" })
    expect(seen).toEqual(["es", "", null])
  })
})
