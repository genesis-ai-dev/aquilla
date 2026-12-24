import { act, renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { CellSummary } from "@/hooks/useActiveCellStore"

const lang = vi.hoisted(() => {
  const en = (key: string) => `en:${key}`
  const fr = (key: string) => `fr:${key}`
  return { en, fr, current: en, scored: 0 }
})
vi.mock("@/lib/i18n/I18nProvider", () => ({ useT: () => lang.current }))
vi.mock("@/lib/completion/draft-health-spans", () => ({ isUnvalidatedAiDraft: () => true }))
vi.mock("@/lib/health/fastiso-worker-client", () => ({
  FastIsoWorkerClient: class {
    async fitIso() { return { lexicalSize: 8 } }
    async fitNat() { return { corpusSize: 8 } }
    async scoreCells(items: { id: string }[]) {
      lang.scored += 1
      return { scores: items.map(({ id }) => ({ id, health: 1 })) }
    }
    async localizeCells(items: { id: string }[]) {
      const flags = [{ token: "casa", kind: "swap_calque", byteStart: 0, byteEnd: 4 }]
      return { reports: items.map(({ id }) => ({ id, natReport: { flags } })) }
    }
    dispose() {}
  },
}))

const { useFastIsoHealth } = await import("./useFastIsoHealth")

const cells = [
  ...Array.from({ length: 8 }, (_, i) => ({ id: `v${i}`, original: `house ${i}`, translated: `casa ${i}`, status: "validated" })),
  { id: "draft", original: "house", translated: "casa", status: "draft" },
] as unknown as CellSummary[]

describe("useFastIsoHealth", () => {
  it("shows a word's reason in the new language after a switch, without checking again", async () => {
    const { result, rerender } = renderHook(() => useFastIsoHealth({ cells, enabled: true }))
    await waitFor(() => expect(result.current.spansByCellId.get("draft")?.[0]?.title).toMatch(/^en:/))
    const scored = lang.scored
    lang.current = lang.fr
    await act(async () => rerender())
    expect(result.current.spansByCellId.get("draft")?.[0]?.title).toMatch(/^fr:/)
    expect(lang.scored).toBe(scored)
  })
})
