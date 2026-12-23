import { afterEach, describe, expect, it, vi } from "vitest"
import { patchOrgSettings, postPromotionRequest, resetProjectOverrides } from "./org-settings"
import type { TranslationRule } from "@/lib/parsers/types"

afterEach(() => vi.restoreAllMocks())

const CALLS = {
  patchOrgSettings: () => patchOrgSettings("jwt", 1, {}, 1, "http://api.test"),
  postPromotionRequest: () => postPromotionRequest("jwt", 1, {} as TranslationRule, "p1", "http://api.test"),
  resetProjectOverrides: () => resetProjectOverrides("jwt", 1, "count-structural", "http://api.test"),
}

// Every settings row prints `message` as it is, so it must be a sentence of ours.
describe.each(Object.entries(CALLS))("%s failure message (AQU-3025)", (_name, call) => {
  it.each(['{"error":"raw server text"}', ""])("never carries the response body %j", async (body) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status: 500 }))
    expect(await call()).toMatchObject({
      kind: "error",
      message: "Something went wrong on the server. Please try again in a moment.",
    })
  })

  it("never carries a thrown network error's text", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"))
    expect(await call()).toMatchObject({ kind: "error", message: "Couldn't save. Try again." })
  })
})
