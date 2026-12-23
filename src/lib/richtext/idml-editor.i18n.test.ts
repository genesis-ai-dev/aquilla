import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/i18n/standalone", () => ({ t: (key: string) => `⟦${key}⟧` }))

const { resolveIdmlEditorConfiguration, validateIdmlEditorCommit } = await import("./idml-editor")

// AQU-3025: why an InDesign cell refuses an edit was said in English only.
describe("InDesign cell refusals", () => {
  it("takes the reason from the catalog", () => {
    for (const version of [1, 3]) {
      const configuration = resolveIdmlEditorConfiguration({ idml: { version } }, "<p>a</p>")
      expect(validateIdmlEditorCommit(configuration, "<p>a</p>")).toMatch(/^⟦editor\.idml\./)
    }
  })
})
