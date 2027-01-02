// AQU-153: regression guard for the per-cell example count.
//
// Symptom (2026-06-04 walkthrough): the first draft in a brand-new project
// reported that it "used 5 examples" although nothing in the project had been
// translated yet. Branching search ranks SOURCE cells, so an untranslated cell
// is a legitimate retrieval hit — it just is not a translation example, because
// there is no target for the model to imitate. The evidence surfaces counted
// raw hits, so they over-reported whenever the retriever handed back unpaired
// cells.
//
// The rule these tests pin: a hit becomes an example only once it carries a
// real source→target pair, in the single-cell path AND the batch path, and the
// committed provenance count agrees with what the editor shows.

import { describe, it, expect, vi, beforeEach } from "vitest"

interface MinimalCell {
  id: string
  fileId: string
  original: string
  translated: string
  status: string
  /** AQU-1362: `heading` / `paratext` mark STRUCTURE; absent is content. */
  type?: string
}

vi.mock("@/lib/posthog", () => ({ default: { scope() { return { ...this, enabled: () => true } }, capture: vi.fn(), captureException: vi.fn() } }))
vi.mock("@/lib/completion/frontier-health", () => ({
  useFrontierHealth: () => ({ available: true }),
}))
vi.mock("@/lib/store/user-provider-override", () => ({
  getUserProviderOverride: () => null,
  useUserProviderOverride: () => null,
}))
vi.mock("@/lib/store/user-api-keys", () => ({
  resolveApiKey: (_: string, key: string | undefined) => key ?? null,
  useUserApiKey: () => undefined,
}))
vi.mock("@/lib/completion/batch-completion", () => ({
  resetBatchCompletionState: vi.fn(() => "run-1"),
  clearBatchCompletionProgress: vi.fn(),
  incrementBatchCompletionDone: vi.fn(),
  isBatchCompletionCancelled: vi.fn(() => false),
  getBatchCompletionSignal: vi.fn(() => new AbortController().signal),
  cancelBatchCompletion: vi.fn(),
  // AQU-2654 additions to the store surface the hook now calls.
  finishBatchCompletion: vi.fn(),
  recordBatchCompletionDone: vi.fn(),
  recordBatchCompletionFailed: vi.fn(),
  noteBatchCompletionActivity: vi.fn(),
  registerBatchCompletionResumer: vi.fn(() => () => {}),
  getCurrentBatchRunId: vi.fn(() => "run-1"),
  getCompletionBatchProgress: vi.fn(() => null),
}))

import type { CompletionSettings } from "@/lib/parsers/types"
import type { FrontierSession } from "@/lib/frontier/types"
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/completion/completion-service"
import { renderHook, act } from "@testing-library/react"
import { useCompletion } from "./useCompletion"
import { DEFAULT_DRAFT_CONTEXT } from "@/lib/completion/draft-context"

const SESSION: FrontierSession = {
  jwt: "jwt-test",
  username: "tester",
  createdAt: new Date().toISOString(),
}

const SETTINGS: CompletionSettings = {
  provider: "custom",
  endpoint: "http://localhost:9999",
  model: "test-model",
  maxTokens: 512,
  temperature: 0.3,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
}

const CELL: MinimalCell = {
  id: "cell-1",
  fileId: "file-a",
  original: "In the beginning God created",
  translated: "",
  status: "draft",
}

const searchMock = vi.fn().mockResolvedValue([])
const searchPassagesMock = vi.fn().mockResolvedValue([])

function hit(cellId: string, source: string, target: string) {
  return { cellId, fileId: "file-a", source, target, score: 1, matchedTokens: ["beginning"], coverageWeight: 1 }
}

function mockFetchReturning(content = "Au commencement") {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ choices: [{ message: { content } }] }),
        body: null,
      }),
    ),
  )
}

function renderCompletion(commitMock: ReturnType<typeof vi.fn>, cells: MinimalCell[] = [CELL]) {
  return renderHook(() =>
    useCompletion(
      SETTINGS, "English", "French",
      searchMock, searchPassagesMock,
      SESSION, commitMock as never, [],
      cells as never, undefined, DEFAULT_DRAFT_CONTEXT,
    ),
  )
}

describe("example evidence requires a real source→target pair (AQU-153)", () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    searchMock.mockReset()
    searchMock.mockResolvedValue([])
    searchPassagesMock.mockReset()
    searchPassagesMock.mockResolvedValue([])
  })

  it("reports no examples when every retrieval hit is an untranslated source cell", async () => {
    mockFetchReturning()
    // A brand-new project: the source is imported, so the query matches, but
    // nothing has been translated — every hit comes back with an empty target.
    searchMock.mockResolvedValue([
      hit("c1", "In the beginning", ""),
      hit("c2", "God created the heavens", ""),
      hit("c3", "And the earth was formless", ""),
      hit("c4", "Darkness was over the deep", ""),
      hit("c5", "And God said", ""),
    ])
    const commitMock = vi.fn().mockResolvedValue(undefined)
    const { result } = renderCompletion(commitMock)

    await act(async () => {
      await result.current.completeSingle(CELL as never)
    })

    // The editor's per-cell evidence panel counts this map — it used to show
    // "5 examples" here.
    expect(result.current.examples.get("cell-1") ?? []).toEqual([])
    expect(commitMock.mock.calls[0][3]).toMatchObject({
      exampleIds: [],
      projectState: { approvedExampleCount: 0 },
    })
  })

  it("keeps the genuinely paired hits and drops the unpaired ones alongside them", async () => {
    mockFetchReturning()
    searchMock.mockResolvedValue([
      hit("paired", "In the beginning", "Au commencement"),
      hit("unpaired", "God created the heavens", ""),
      hit("blank-target", "And the earth was formless", "   "),
    ])
    const commitMock = vi.fn().mockResolvedValue(undefined)
    const { result } = renderCompletion(commitMock)

    await act(async () => {
      await result.current.completeSingle(CELL as never)
    })

    expect((result.current.examples.get("cell-1") ?? []).map((e) => e.cellId)).toEqual(["paired"])
    expect(commitMock.mock.calls[0][3]).toMatchObject({
      exampleIds: ["paired"],
      projectState: { approvedExampleCount: 1 },
    })
  })

  it("applies the same pair requirement to the batch path's passage hits", async () => {
    mockFetchReturning("<v1>Au commencement</v1>")
    searchPassagesMock.mockResolvedValue([
      {
        fileId: "file-a",
        cells: [
          { cellId: "p-unpaired", source: "God created the heavens", target: "", hit: true },
          { cellId: "p-paired", source: "In the beginning", target: "Au commencement", hit: true },
        ],
      },
    ])
    const commitMock = vi.fn().mockResolvedValue(undefined)
    const { result } = renderCompletion(commitMock)

    await act(async () => {
      await result.current.completeBatch([CELL] as never)
    })

    expect((result.current.examples.get("cell-1") ?? []).map((e) => e.cellId)).toEqual(["p-paired"])
  })
})

// A line the project has already translated elsewhere is the best example the
// model can be given — the Examples panel calls it a 100% match. The drafted
// cell used to be kept out of the prompt by its source TEXT, which silently
// dropped every such match too, so the draft picked its own word.
describe("an exact match from another cell reaches the model", () => {
  const SOURCE = "Mercy: Exodus 32:1–35."
  const sentUserMessage = (): string => {
    const [, init] = (vi.mocked(fetch).mock.calls as [string, RequestInit][])[0]
    const body = JSON.parse(String(init.body)) as { messages: { role: string; content: string }[] }
    return body.messages.find((m) => m.role === "user")?.content ?? ""
  }
  // The drafted cell already carries an approved translation (a regenerate):
  // the local fallback would offer it back as its own example.
  const DRAFTED: MinimalCell = {
    id: "cell-1", fileId: "file-a", original: SOURCE, translated: "ITS OWN OLD ANSWER", status: "validated",
  }

  beforeEach(() => {
    vi.unstubAllGlobals()
    searchMock.mockReset()
    searchMock.mockResolvedValue([])
    searchPassagesMock.mockReset()
    searchPassagesMock.mockResolvedValue([])
  })

  it("single: sends the identical line's translation, never the cell's own", async () => {
    mockFetchReturning("Милосердие: Исход 32:1–35.")
    searchMock.mockResolvedValue([
      hit("other-1", SOURCE, "Милосердие: Исход 32:1–35."),
      hit("other-2", SOURCE, "Милосердие: Исход 32:1–35."),
    ])
    const commitMock = vi.fn().mockResolvedValue(undefined)
    const { result } = renderCompletion(commitMock, [DRAFTED])

    await act(async () => {
      await result.current.completeSingle(DRAFTED as never)
    })

    const user = sentUserMessage()
    expect(user).toContain(`Source: ${SOURCE}\nTranslation: Милосердие: Исход 32:1–35.`)
    expect(user).not.toContain("ITS OWN OLD ANSWER")
    expect(commitMock.mock.calls[0][3]).toMatchObject({ exampleIds: ["other-1"] })
  })

  it("batch: sends the identical line's translation, never the cell's own", async () => {
    mockFetchReturning("<v1>Милосердие: Исход 32:1–35.</v1>")
    searchPassagesMock.mockResolvedValue([
      {
        fileId: "file-b",
        cells: [{ cellId: "other-1", source: SOURCE, target: "Милосердие: Исход 32:1–35.", hit: true }],
      },
    ])
    const commitMock = vi.fn().mockResolvedValue(undefined)
    const { result } = renderCompletion(commitMock, [DRAFTED])

    await act(async () => {
      await result.current.completeBatch([DRAFTED] as never)
    })

    const user = sentUserMessage()
    expect(user).toContain("Милосердие: Исход 32:1–35.")
    expect(user).not.toContain("ITS OWN OLD ANSWER")
  })
})

// AQU-2342: the copilot sends the fixed role text plus the ONE project
// instructions text. A device's stored `completionSettings.systemPrompt` is a
// legacy migrate-on-read source only — it must never reach the request itself.
describe("project instructions reach every copilot request (AQU-2342)", () => {
  const sentSystemMessages = (): string[] =>
    (vi.mocked(fetch).mock.calls as [string, RequestInit][]).map(([, init]) => {
      const body = JSON.parse(String(init.body)) as { messages: { role: string; content: string }[] }
      return body.messages.find((m) => m.role === "system")?.content ?? ""
    })

  it.each(["single", "batch"] as const)("%s: instructions after the default role text; the legacy prompt is not sent", async (path) => {
    mockFetchReturning(path === "batch" ? "<v1>Au commencement</v1>" : "Au commencement")
    searchMock.mockResolvedValue([])
    searchPassagesMock.mockResolvedValue([])
    const commitMock = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() =>
      useCompletion(
        { ...SETTINGS, systemPrompt: "LEGACY DEVICE PROMPT" }, "English", "French",
        searchMock, searchPassagesMock,
        SESSION, commitMock as never, [],
        [CELL] as never, "Use the formal register.", DEFAULT_DRAFT_CONTEXT,
      ),
    )
    await act(async () => {
      if (path === "batch") await result.current.completeBatch([CELL] as never)
      else await result.current.completeSingle(CELL as never)
    })
    const [sys] = sentSystemMessages()
    expect(sys).toContain("Project instructions (follow these):\nUse the formal register.")
    expect(sys.indexOf("Project instructions")).toBeGreaterThan(sys.indexOf("You are a translation assistant"))
    expect(sys).not.toContain("LEGACY DEVICE PROMPT")
  })
})

// AQU-1362: a verse's draft came back with the book title in it ("Acts of the
// Apostles"), intermittently. The title is a `paratext` cell sitting in
// document order immediately above Acts 1:1 and its translated target is a real
// validated pair, so it reached the model twice over: as the line before the
// verse in the discourse window, and as something to imitate in the example
// pool. Structure is the frame around the passage, not a neighbour in it.
describe("structure never reaches a verse's draft (AQU-1362)", () => {
  const TITLE = "Acts of the Apostles"
  const TITLE_TARGET = "Деяния апостолов"
  const HEADING = "The Promise of the Holy Spirit"
  const HEADING_TARGET = "Обетование Святого Духа"

  // One book, in document order: \mt title, \s section head, a translated
  // verse, then the verse being drafted.
  const title: MinimalCell = {
    id: "title-1", fileId: "file-a", type: "paratext",
    original: TITLE, translated: TITLE_TARGET, status: "validated",
  }
  const heading: MinimalCell = {
    id: "head-1", fileId: "file-a", type: "heading",
    original: HEADING, translated: HEADING_TARGET, status: "validated",
  }
  const verse1: MinimalCell = {
    id: "v-1", fileId: "file-a", type: "verse",
    original: "The former account I made, O Theophilus", translated: "Первую книгу написал я, Феофил", status: "validated",
  }
  const verse2: MinimalCell = {
    id: "cell-1", fileId: "file-a", type: "verse",
    original: "until the day in which He was taken up", translated: "", status: "draft",
  }
  const BOOK = [title, heading, verse1, verse2]

  const sentUserMessage = (): string => {
    const [, init] = (vi.mocked(fetch).mock.calls as [string, RequestInit][])[0]
    const body = JSON.parse(String(init.body)) as { messages: { role: string; content: string }[] }
    return body.messages.find((m) => m.role === "user")?.content ?? ""
  }

  beforeEach(() => {
    vi.unstubAllGlobals()
    searchMock.mockReset()
    searchMock.mockResolvedValue([])
    searchPassagesMock.mockReset()
    searchPassagesMock.mockResolvedValue([])
  })

  it("single: the title and the section head are in neither the discourse window nor the example pool", async () => {
    mockFetchReturning("до того дня, в который Он вознёсся")
    // The retriever offers the title back as a 100% validated pair, which is
    // exactly what it is — and exactly what must not be imitated here.
    searchMock.mockResolvedValue([
      hit("title-1", TITLE, TITLE_TARGET),
      hit("v-1", verse1.original, verse1.translated),
    ])
    const commitMock = vi.fn().mockResolvedValue(undefined)
    const { result } = renderCompletion(commitMock, BOOK)

    await act(async () => {
      await result.current.completeSingle(verse2 as never)
    })

    const user = sentUserMessage()
    expect(user).not.toContain(TITLE)
    expect(user).not.toContain(TITLE_TARGET)
    expect(user).not.toContain(HEADING)
    expect(user).not.toContain(HEADING_TARGET)
    // The real preceding verse still carries the discourse.
    expect(user).toContain(verse1.translated)
    const exampleIds = (result.current.examples.get("cell-1") ?? []).map((e) => e.cellId)
    expect(exampleIds).not.toContain("title-1")
    expect(exampleIds).not.toContain("head-1")
  })

  it("batch: the same rule holds for the passage path", async () => {
    mockFetchReturning("<v1>до того дня, в который Он вознёсся</v1>")
    searchPassagesMock.mockResolvedValue([
      {
        fileId: "file-a",
        cells: [
          { cellId: "title-1", source: TITLE, target: TITLE_TARGET, hit: true },
          { cellId: "v-1", source: verse1.original, target: verse1.translated, hit: true },
        ],
      },
    ])
    const commitMock = vi.fn().mockResolvedValue(undefined)
    const { result } = renderCompletion(commitMock, BOOK)

    await act(async () => {
      await result.current.completeBatch([verse2] as never)
    })

    const user = sentUserMessage()
    expect(user).not.toContain(TITLE)
    expect(user).not.toContain(TITLE_TARGET)
  })

  it("drafting a heading itself still sees the structure around it", async () => {
    mockFetchReturning("Обетование Святого Духа")
    const draftedHeading: MinimalCell = { ...heading, translated: "", status: "draft" }
    const commitMock = vi.fn().mockResolvedValue(undefined)
    const { result } = renderCompletion(commitMock, [title, draftedHeading, verse1, verse2])

    await act(async () => {
      await result.current.completeSingle(draftedHeading as never)
    })

    // The book title is this heading's neighbour, and its translation is the
    // best guide there is for how this team renders structure.
    expect(sentUserMessage()).toContain(TITLE_TARGET)
  })
})
