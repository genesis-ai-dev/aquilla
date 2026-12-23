// AQU-2022: every editor draft mode asks for passages of the project's uploaded
// documents and puts them in its prompt, and none of them depends on the answer.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"

vi.mock("@/lib/posthog", () => ({ default: { scope() { return { ...this, enabled: () => true } }, capture: vi.fn(), captureException: vi.fn() } }))
vi.mock("@/lib/completion/frontier-health", () => ({ useFrontierHealth: () => ({ available: true }) }))
vi.mock("@/lib/store/user-provider-override", () => ({
  getUserProviderOverride: () => null,
  useUserProviderOverride: () => null,
}))
vi.mock("@/lib/store/user-api-keys", () => ({
  resolveApiKey: (_: string, key: string | undefined) => key ?? null,
  useUserApiKey: () => undefined,
}))

import { useCompletion } from "./useCompletion"
import { DEFAULT_DRAFT_CONTEXT } from "@/lib/completion/draft-context"
import { clearBatchCompletionProgress } from "@/lib/completion/batch-completion"
import { fetchDraftingKnowledge } from "@/lib/frontier/knowledge-base"
import { KNOWLEDGE_BLOCK_HEADING, knowledgeBlock, type KnowledgeHint } from "../../db/shared/prompt-blocks"

const CELLS = [
  { id: "c1", fileId: "f", original: "The shepherd came", translated: "", status: "draft", paragraphStart: true },
  { id: "c2", fileId: "f", original: "He counted sheep", translated: "", status: "draft" },
]
const PASSAGES = [{ docName: "guide.md", snippet: "Shepherds lead." }]

type Hook = ReturnType<typeof useCompletion>
const MODES: [string, (hook: Hook) => Promise<unknown>, string[]][] = [
  ["single", (h) => h.completeSingle(CELLS[0] as never), ["The shepherd came"]],
  ["batch", (h) => h.completeBatch(CELLS as never), ["The shepherd came", "He counted sheep"]],
  ["paragraph", (h) => h.completeParagraph("c1"), ["The shepherd came", "He counted sheep"]],
]

async function systemPrompt(
  draft: (hook: Hook) => Promise<unknown>,
  fetchKnowledge?: (sourceTexts: string[]) => Promise<KnowledgeHint[]>,
): Promise<string> {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ choices: [{ message: { content: "<v1>a</v1>\n<v2>b</v2>" } }] }),
    body: null,
  })
  vi.stubGlobal("fetch", fetchMock)
  const search = vi.fn().mockResolvedValue([])
  const { result } = renderHook(() =>
    useCompletion(
      { provider: "custom", endpoint: "http://localhost:9999", model: "m", maxTokens: 512, temperature: 0 } as never,
      "English", "French", search, search,
      { jwt: "jwt", username: "u", createdAt: "2026-01-01T00:00:00Z" } as never,
      vi.fn().mockResolvedValue(undefined) as never, [], CELLS as never, undefined, DEFAULT_DRAFT_CONTEXT,
      "", undefined, undefined, undefined, undefined, undefined, fetchKnowledge,
    ),
  )
  await act(async () => { await draft(result.current) })
  const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as { messages: { content: string }[] }
  return body.messages[0].content
}

describe.each(MODES)("useCompletion %s draft — uploaded documents", (_mode, draft, sources) => {
  beforeEach(() => clearBatchCompletionProgress())
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it("adds the passages for the cells it drafts, and nothing else changes", async () => {
    const fetchKnowledge = vi.fn().mockResolvedValue(PASSAGES)
    const without = await systemPrompt(draft)
    const withKnowledge = await systemPrompt(draft, fetchKnowledge)
    expect(fetchKnowledge).toHaveBeenCalledWith(sources)
    expect(withKnowledge).toContain(knowledgeBlock(PASSAGES))
    expect(withKnowledge.replace(`\n\n${knowledgeBlock(PASSAGES)}`, "")).toBe(without)
  })

  it("drafts the same prompt when nothing matches or the request fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const without = await systemPrompt(draft)
    expect(await systemPrompt(draft, vi.fn().mockResolvedValue([]))).toBe(without)
    expect(await systemPrompt(draft, vi.fn().mockRejectedValue(new Error("offline")))).toBe(without)
  })
})

describe("useCompletion single draft with fetchDraftingKnowledge", () => {
  beforeEach(() => clearBatchCompletionProgress())
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it("includes passages in the model request even when /knowledge/drafting-context takes >2s", async () => {
    vi.useFakeTimers()
    const snippets = [{ docId: "d1", docName: "guide.md", snippet: "Render ekklesia as ASSEMBLYX." }]
    let completionSystemPrompt = ""
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/knowledge/drafting-context")) {
        return new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(
            () => resolve(new Response(JSON.stringify({ snippets }), { status: 200, headers: { "Content-Type": "application/json" } })),
            2_600,
          )
          init?.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(init.signal?.reason) })
        })
      }
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
      completionSystemPrompt = body.messages[0].content
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ choices: [{ message: { content: "ASSEMBLYX" } }] }),
        body: null,
      })
    })
    vi.stubGlobal("fetch", fetchMock)
    const search = vi.fn().mockResolvedValue([])
    const { result } = renderHook(() =>
      useCompletion(
        { provider: "custom", endpoint: "http://localhost:9999", model: "m", maxTokens: 512, temperature: 0 } as never,
        "English", "French", search, search,
        { jwt: "jwt", username: "u", createdAt: "2026-01-01T00:00:00Z" } as never,
        vi.fn().mockResolvedValue(undefined) as never, [], CELLS as never, undefined, DEFAULT_DRAFT_CONTEXT,
        "", undefined, undefined, undefined, undefined, undefined,
        (sourceTexts) => fetchDraftingKnowledge("p1", "jwt", sourceTexts),
      ),
    )

    let done!: Promise<boolean>
    act(() => { done = result.current.completeSingle({ ...CELLS[0], original: "The ekklesia gathered" } as never) })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_600)
      await done
    })

    expect(completionSystemPrompt).toContain(KNOWLEDGE_BLOCK_HEADING)
    expect(completionSystemPrompt).toContain("ASSEMBLYX")
  })
})
