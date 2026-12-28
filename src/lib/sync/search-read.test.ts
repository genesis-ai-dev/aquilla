import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { fetchParallelPassages, fetchProjectSearch, SearchReadError } from "./search-read"

vi.mock("./sync-worker-url", () => ({
  syncWorkerHttpOrigin: () => "https://sync.example.com",
}))

const originalFetch = global.fetch
beforeEach(() => { vi.restoreAllMocks() })
afterEach(() => { global.fetch = originalFetch })

describe("fetchProjectSearch", () => {
  it("constructs the correct URL with q + optional side + limit", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ results: [] }), { status: 200 }),
    ) as unknown as typeof fetch
    await fetchProjectSearch("proj-a", "hello", { side: "target", limit: 25 }, "jwt")
    const url = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][0] as string
    expect(url).toContain("q=hello")
    expect(url).toContain("side=target")
    expect(url).toContain("limit=25")
    expect(url).not.toContain("case=")
    expect(url.startsWith("https://sync.example.com/api/v1/projects/proj-a/search?")).toBe(true)
  })

  it("sends the file to search within, and leaves it off for a project search", async () => {
    global.fetch = vi.fn().mockImplementation(
      async () => new Response(JSON.stringify({ results: [] }), { status: 200 }),
    ) as unknown as typeof fetch
    await fetchProjectSearch("proj-a", "器皿", { fileId: "file-2ki" }, "jwt")
    await fetchProjectSearch("proj-a", "器皿", {}, "jwt")
    const [scoped, project] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map(
      (call) => new URL(call[0] as string).searchParams,
    )
    expect(scoped.get("fileId")).toBe("file-2ki")
    expect(scoped.get("q")).toBe("器皿")
    expect(project.has("fileId")).toBe(false)
  })

  it("sends match case, whole word, and regexp only when they are on", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ results: [] }), { status: 200 }),
    ) as unknown as typeof fetch
    await fetchProjectSearch(
      "proj-a",
      "God",
      { matchCase: true, wholeWord: true, useRegexp: true },
      "jwt",
    )
    const url = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][0] as string
    expect(url).toContain("case=1")
    expect(url).toContain("word=1")
    expect(url).toContain("regexp=1")
  })

  it("returns the page and how many matched in all", async () => {
    const results = [
      {
        cellId: "c1",
        fileId: "f1",
        side: "target" as const,
        value: "hola",
        snippet: "h<mark>o</mark>la",
        rank: -3.2,
      },
    ]
    global.fetch = vi.fn().mockImplementation(async (url: string) =>
      new Response(
        JSON.stringify(url.includes("q=cut") ? { results, total: 63, totalIsLowerBound: false } : { results }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch
    expect(await fetchProjectSearch("proj-a", "cut", {}, "jwt")).toEqual({
      results,
      total: 63,
      totalIsLowerBound: false,
    })
    // A sync-worker that predates `total` sends rows only. They are then all
    // that is known to have matched.
    expect(await fetchProjectSearch("proj-a", "old", {}, "jwt")).toEqual({
      results,
      total: 1,
      totalIsLowerBound: false,
    })
  })

  it("throws SearchReadError on non-2xx", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response("bad", { status: 400 }),
    ) as unknown as typeof fetch
    await expect(fetchProjectSearch("proj-a", "x", {}, "jwt")).rejects.toBeInstanceOf(
      SearchReadError,
    )
  })

  it("omits side / limit when not provided", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ results: [] }), { status: 200 }),
    ) as unknown as typeof fetch
    await fetchProjectSearch("proj-a", "hi", {}, "jwt")
    const url = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][0] as string
    expect(url).not.toContain("side=")
    expect(url).not.toContain("limit=")
  })
})

describe("fetchParallelPassages", () => {
  const row = (cellId: string) => ({ cellId, fileId: "f1", side: "source" as const, value: "v", snippet: "v", rank: 1, pairedValue: null })
  /** Projects named in `failing` answer 502; the rest one row named after the project. */
  function serve(failing: string[]) {
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      const id = /projects\/([^/]+)\//.exec(url)?.[1] ?? ""
      if (failing.includes(id)) return new Response("{}", { status: 502 })
      return new Response(JSON.stringify({ results: [row(`row-${id}`)], total: 1 }), { status: 200 })
    }) as unknown as typeof fetch
  }

  it("puts a fallback's page in the unanswered project's place", async () => {
    serve(["p1"])
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const page = await fetchParallelPassages("q", { projectIds: ["p0", "p1", "p2"] }, async () => "jwt", async (id) => ({
      results: [{ ...row(`local-${id}`), projectId: id }],
      total: 1,
      totalIsLowerBound: false,
    }))
    expect(page.results.map((r) => r.cellId)).toEqual(["row-p0", "local-p1", "row-p2"])
    expect(page.total).toBe(3)
  })

  it("keeps the other projects when the fallback throws, and asks it with null when there is no token", async () => {
    serve(["p1"])
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const asked: Array<[string, unknown]> = []
    const page = await fetchParallelPassages(
      "q",
      { projectIds: ["p0", "p1", "p2"] },
      async (id) => (id === "p2" ? null : "jwt"),
      async (id, err) => {
        asked.push([id, err])
        throw new Error("IDB blocked")
      },
    )
    expect(page.results.map((r) => r.cellId)).toEqual(["row-p0"])
    expect(asked.map(([id, err]) => [id, err === null]).sort()).toEqual([["p1", false], ["p2", true]])
  })
})
