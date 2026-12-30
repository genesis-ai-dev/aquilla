import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import {
  adjacentChapters,
  fetchHelloaoChapter,
  fetchHelloaoComplete,
  flattenHelloaoContent,
  HelloaoChapterNotFoundError,
  parseHelloaoChapterStrings,
  parseHelloaoComplete,
  prefetchHelloaoChapter,
  __resetHelloaoChapterCache,
  type HelloaoChapter,
  type HelloaoComplete,
} from "./helloao"
import { parseCanonicalRef } from "@/components/parallel-bibles/ReferenceBibles"

function chapter(number: number, content: HelloaoChapter["content"]): HelloaoChapter {
  return { number, content }
}

afterEach(() => vi.unstubAllGlobals())

describe("fetchHelloaoComplete", () => {
  it("returns the parsed response while retaining the exact downloaded JSON", async () => {
    const raw = '{"translation":{"id":"TST"},"books":[]}\n'
    vi.stubGlobal("fetch", vi.fn(async () => new Response(raw, { status: 200 })))
    const onRawSource = vi.fn()

    const result = await fetchHelloaoComplete("TST", undefined, undefined, onRawSource)

    expect(result.translation.id).toBe("TST")
    expect(onRawSource).toHaveBeenCalledWith(raw)
  })
})

describe("fetchHelloaoChapter", () => {
  // AQU-849: a version that simply doesn't carry the chapter is an absence the
  // sidebar renders as "no text", so it must be distinguishable from a failure.
  it("reports a missing chapter as HelloaoChapterNotFoundError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })))

    await expect(fetchHelloaoChapter("TST", "GEN", 99)).rejects.toBeInstanceOf(
      HelloaoChapterNotFoundError,
    )
  })

  it("reports any other bad status as a plain error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })))

    const err = await fetchHelloaoChapter("TST", "EXO", 1).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(HelloaoChapterNotFoundError)
    expect((err as Error).message).toContain("503")
  })

  // A translation id can be a project's stored team default, so it reaches the
  // URL as one encoded segment and can never name a different resource.
  it("encodes the translation id and book as single path segments", async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response("", { status: 404 }))
    vi.stubGlobal("fetch", fetchMock)

    await fetchHelloaoChapter("../../evil?x=", "GEN/..", 1).catch(() => {})

    const url = fetchMock.mock.calls[0][0]
    expect(url.endsWith("/api/..%2F..%2Fevil%3Fx%3D/GEN%2F../1.json")).toBe(true)

    await fetchHelloaoChapter("..", "GEN", 1).catch(() => {})
    expect(fetchMock.mock.calls[1][0].endsWith("/api/_/GEN/1.json")).toBe(true)
  })
})

describe("flattenHelloaoContent", () => {
  it("joins strings and formatted-text objects, dropping notes and breaks", () => {
    expect(
      flattenHelloaoContent([
        "In the beginning",
        { noteId: 1 },
        { text: "God created", poem: 1 },
        { lineBreak: true },
        { text: "the heavens and the earth.", wordsOfJesus: false },
      ])
    ).toBe("In the beginning God created the heavens and the earth.")
  })

  it("collapses runs of whitespace from joined pieces", () => {
    expect(flattenHelloaoContent(["a ", { text: " b" }])).toBe("a b")
  })
})

describe("parseHelloaoChapterStrings", () => {
  const ch = chapter(1, [
    { type: "heading", content: ["The Creation"] },
    { type: "verse", number: 1, content: ["In the beginning God created the heavens and the earth."] },
    { type: "line_break" },
    { type: "verse", number: 2, content: [{ text: "Now the earth was formless", poem: 1 }, { noteId: 0 }] },
    { type: "verse", number: 3, content: [] }, // empty — must be skipped, not emitted blank
  ])

  it("emits verse cells with USFM-style refs matching the editor's canonicalRef scheme", () => {
    const out = parseHelloaoChapterStrings("GEN", ch)
    const verses = out.filter((s) => s.type === "verse")
    // The ref drives target-import matching and sidebar tracking — it must be
    // exactly "BOOK C:V" or cross-feature ref joins silently miss.
    expect(verses.map((v) => v.context)).toEqual(["GEN 1:1", "GEN 1:2"])
    expect(verses[0].group).toBe("GEN 1:1")
    expect(verses[0].globalReferences).toEqual(["GEN 1:1"])
    expect(verses[0].section).toBe("GEN 1")
    expect(verses[1].original).toBe("Now the earth was formless")
  })

  it("keeps headings as heading cells scoped to the chapter, without verse refs", () => {
    const out = parseHelloaoChapterStrings("GEN", ch)
    expect(out[0].type).toBe("heading")
    expect(out[0].original).toBe("The Creation")
    expect(out[0].section).toBe("GEN 1")
    // Headings aren't verses — a globalReference would pollute ref-keyed joins.
    expect(out[0].globalReferences).toBeUndefined()
  })

  it("preserves document order (heading before its verses)", () => {
    const out = parseHelloaoChapterStrings("GEN", ch)
    expect(out.map((s) => s.type)).toEqual(["heading", "verse", "verse"])
  })
})

describe("parseHelloaoComplete", () => {
  const complete = {
    translation: { id: "TST" },
    books: [
      // Deliberately out of order — the parser must sort by `order` so the
      // imported file reads in canonical book order.
      {
        id: "MAT",
        order: 40,
        chapters: [
          { chapter: chapter(1, [{ type: "verse", number: 1, content: ["The genealogy."] }]) },
        ],
      },
      {
        id: "GEN",
        order: 1,
        chapters: [
          { chapter: chapter(1, [{ type: "verse", number: 1, content: ["In the beginning."] }]) },
          { chapter: chapter(2, [{ type: "verse", number: 1, content: ["Thus were completed."] }]) },
        ],
      },
    ],
  } as unknown as HelloaoComplete

  it("imports every book in canonical order when no selection is given", () => {
    const out = parseHelloaoComplete(complete, null)
    expect(out.map((s) => s.context)).toEqual(["GEN 1:1", "GEN 2:1", "MAT 1:1"])
  })

  it("filters to the selected books — the book/testament picker contract", () => {
    const out = parseHelloaoComplete(complete, new Set(["MAT"]))
    expect(out.map((s) => s.context)).toEqual(["MAT 1:1"])
  })

  it("treats an empty selection as no filter (whole bible)", () => {
    const out = parseHelloaoComplete(complete, new Set())
    expect(out).toHaveLength(3)
  })
})

describe("parseCanonicalRef", () => {
  it("parses verse, chapter-only, and numbered-book refs", () => {
    expect(parseCanonicalRef("GEN 1:1")).toEqual({ book: "GEN", chapter: 1, verse: 1 })
    expect(parseCanonicalRef("GEN 1")).toEqual({ book: "GEN", chapter: 1, verse: null })
    expect(parseCanonicalRef("1SA 17:4")).toEqual({ book: "1SA", chapter: 17, verse: 4 })
  })

  it("treats USFM heading refs (GEN 1:s:1) as chapter-scoped, not a verse", () => {
    // Heading cells carry refs like "GEN 1:s:1" — the sidebar must keep
    // tracking the chapter without inventing a verse number from "s".
    expect(parseCanonicalRef("GEN 1:s:1")).toEqual({ book: "GEN", chapter: 1, verse: null })
  })

  it("returns null for non-scripture groups (uuid groups from prose files)", () => {
    expect(parseCanonicalRef("3f9c2a10-aaaa-bbbb-cccc-000000000000")).toBeNull()
    expect(parseCanonicalRef("")).toBeNull()
  })
})

describe("adjacentChapters (AQU-843)", () => {
  it("warms forward first, then back", () => {
    expect(adjacentChapters(5, 50)).toEqual([6, 4])
  })

  it("never walks off the end of the book", () => {
    expect(adjacentChapters(50, 50)).toEqual([49])
  })

  it("never asks for chapter 0", () => {
    expect(adjacentChapters(1, 50)).toEqual([2])
  })

  it("has nothing to warm in a single-chapter book", () => {
    expect(adjacentChapters(1, 1)).toEqual([])
  })
})

describe("prefetchHelloaoChapter (AQU-843)", () => {
  const chapterJson = JSON.stringify({
    translation: { id: "BSB" },
    book: { id: "GEN", numberOfChapters: 50 },
    chapter: { number: 2, content: [] },
  })

  beforeEach(() => __resetHelloaoChapterCache())

  it("populates the cache so the later in-view fetch costs no request", async () => {
    const fetchMock = vi.fn(async () => new Response(chapterJson, { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    prefetchHelloaoChapter("BSB", "GEN", 2)
    const res = await fetchHelloaoChapter("BSB", "GEN", 2)

    expect(res.chapter.number).toBe(2)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("swallows a failed warm — a preload miss is not a user-visible error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 404 })))

    // Would be an unhandled rejection if the prefetch didn't catch.
    expect(() => prefetchHelloaoChapter("BSB", "GEN", 51)).not.toThrow()
    await Promise.resolve()
  })

  it("leaves a failed warm retryable rather than caching the failure", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("boom", { status: 503 }))
      .mockResolvedValueOnce(new Response(chapterJson, { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    prefetchHelloaoChapter("BSB", "GEN", 2)
    await new Promise((resolve) => setTimeout(resolve, 0))

    // The chapter the translator then scrolls to must still be fetchable.
    await expect(fetchHelloaoChapter("BSB", "GEN", 2)).resolves.toMatchObject({
      chapter: { number: 2 },
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
