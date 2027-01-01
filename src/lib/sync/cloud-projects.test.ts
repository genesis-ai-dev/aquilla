// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest"
import {
  createCloudProject,
  DIRECTORY_MAX_WAIT_FACTOR,
  fetchAccessibleProjects,
  fetchAccessibleProjectsResult,
  fetchOrgDeletedFiles,
  listProjectsPage,
  minimalProjectRecord,
  renameProject,
  resolveCloudProject,
  type CloudFileSummary,
  type CloudProjectSummary,
} from "./cloud-projects"
import { UserError } from "@/lib/errors/user-error"
import { clearElevationRequired, isElevationRequired } from "@/lib/errors/elevation-required-signal"

const API = "https://api.example.test"
const originalFetch = global.fetch

function mockFetch(status: number, body: unknown) {
  return vi.fn<typeof fetch>(async () => {
    const text = typeof body === "string" ? body : JSON.stringify(body)
    return new Response(text, {
      status,
      headers: { "Content-Type": "application/json" },
    })
  })
}

describe("fetchAccessibleProjects", () => {
  afterEach(() => { global.fetch = originalFetch })

  it("GETs /api/v2/projects with bearer and returns the parsed list", async () => {
    const fetchMock = mockFetch(200, {
      projects: [
        {
          id: "p-1",
          name: "Alpha",
          gitlabProjectId: null,
          role: { level: 700, name: "owner", source: "creator" },
        },
        {
          id: "p-2",
          name: "Beta",
          gitlabProjectId: 42,
          role: { level: 400, name: "contributor", source: "override" },
        },
      ],
    })
    global.fetch = fetchMock as unknown as typeof fetch

    const result = await fetchAccessibleProjects("jwt-user", undefined, API)

    expect(result).toHaveLength(2)
    expect(result[0].id).toBe("p-1")
    expect(result[1].role.level).toBe(400)

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`${API}/api/v2/projects`)
    expect(init!.method).toBe("GET")
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer jwt-user")
  })

  it("returns empty array on 401/500/network error instead of throwing", async () => {
    global.fetch = mockFetch(401, { error: "unauth" }) as unknown as typeof fetch
    expect(await fetchAccessibleProjects("jwt", undefined, API)).toEqual([])

    global.fetch = mockFetch(500, "boom") as unknown as typeof fetch
    expect(await fetchAccessibleProjects("jwt", undefined, API)).toEqual([])

    global.fetch = vi.fn(async () => { throw new Error("offline") }) as unknown as typeof fetch
    expect(await fetchAccessibleProjects("jwt", undefined, API)).toEqual([])
  })

  it("reports a request that outlasts timeoutMs as unreachable", async () => {
    vi.useFakeTimers()
    try {
      // A stalled network: no answer until the request is aborted.
      global.fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        }),
      ) as unknown as typeof fetch
      let settled = false
      const pending = fetchAccessibleProjectsResult("jwt", undefined, API, undefined, { timeoutMs: 15_000 })
      void pending.then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(14_999)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await pending).toEqual({ ok: false, reason: "unreachable" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps waiting past timeoutMs while keepWaiting says the server is reachable", async () => {
    // The server only sends headers once the directory is built; a slow build
    // on a reachable server must not read as offline.
    vi.useFakeTimers()
    try {
      global.fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
          setTimeout(() => resolve({
            ok: true,
            status: 200,
            json: async () => ({ projects: [{ id: 7 }] }),
          } as unknown as Response), 40_000)
        }),
      ) as unknown as typeof fetch
      const pending = fetchAccessibleProjectsResult("jwt", undefined, API, undefined, {
        timeoutMs: 15_000,
        keepWaiting: () => true,
      })
      await vi.advanceTimersByTimeAsync(40_000)
      expect(await pending).toEqual({ ok: true, projects: [{ id: 7 }] })
    } finally {
      vi.useRealTimers()
    }
  })

  it("aborts at the next timeout once keepWaiting turns false", async () => {
    vi.useFakeTimers()
    try {
      global.fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        }),
      ) as unknown as typeof fetch
      let reachable = true
      let settled = false
      const pending = fetchAccessibleProjectsResult("jwt", undefined, API, undefined, {
        timeoutMs: 15_000,
        keepWaiting: () => reachable,
      })
      void pending.then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(settled).toBe(false)
      reachable = false
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await pending).toEqual({ ok: false, reason: "unreachable" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("gives up at maxWaitMs even while keepWaiting still says reachable", async () => {
    // The probe counts any HTTP answer (an edge error page, a captive portal)
    // as reachable; a server that never answers must not hold the request for good.
    vi.useFakeTimers()
    try {
      global.fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        }),
      ) as unknown as typeof fetch
      let settled = false
      const pending = fetchAccessibleProjectsResult("jwt", undefined, API, undefined, {
        timeoutMs: 15_000,
        keepWaiting: () => true,
        maxWaitMs: 40_000,
      })
      void pending.then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(39_000)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await pending).toEqual({ ok: false, reason: "unreachable" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("caps the wait at DIRECTORY_MAX_WAIT_FACTOR timeouts by default", async () => {
    vi.useFakeTimers()
    try {
      global.fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        }),
      ) as unknown as typeof fetch
      const pending = fetchAccessibleProjectsResult("jwt", undefined, API, undefined, {
        timeoutMs: 15_000,
        keepWaiting: () => true,
      })
      await vi.advanceTimersByTimeAsync(15_000 * DIRECTORY_MAX_WAIT_FACTOR)
      expect(await pending).toEqual({ ok: false, reason: "unreachable" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("does not time out a slow body once the server has answered", async () => {
    // A large directory on a slow link: headers arrive quickly, the body takes
    // longer than timeoutMs. The network is up, so this must not read as offline.
    vi.useFakeTimers()
    try {
      global.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => ({
        ok: true,
        status: 200,
        json: () =>
          new Promise((resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
            setTimeout(() => resolve({ projects: [{ id: 7 }] }), 20_000)
          }),
      })) as unknown as typeof fetch
      const pending = fetchAccessibleProjectsResult("jwt", undefined, API, undefined, { timeoutMs: 15_000 })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await pending).toEqual({ ok: true, projects: [{ id: 7 }] })
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps reading a slow body while keepWaiting says the server is reachable", async () => {
    vi.useFakeTimers()
    try {
      global.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => ({
        ok: true,
        status: 200,
        json: () =>
          new Promise((resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
            setTimeout(() => resolve({ projects: [{ id: 7 }] }), 15_000 * DIRECTORY_MAX_WAIT_FACTOR * 2)
          }),
      })) as unknown as typeof fetch
      const pending = fetchAccessibleProjectsResult("jwt", undefined, API, undefined, {
        timeoutMs: 15_000,
        keepWaiting: () => true,
      })
      await vi.advanceTimersByTimeAsync(15_000 * DIRECTORY_MAX_WAIT_FACTOR * 2)
      expect(await pending).toEqual({ ok: true, projects: [{ id: 7 }] })
    } finally {
      vi.useRealTimers()
    }
  })

  it("aborts a body read once keepWaiting turns false (link dropped mid-download)", async () => {
    vi.useFakeTimers()
    try {
      global.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => ({
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
          }),
      })) as unknown as typeof fetch
      let reachable = true
      let settled = false
      const pending = fetchAccessibleProjectsResult("jwt", undefined, API, undefined, {
        timeoutMs: 15_000,
        keepWaiting: () => reachable,
      })
      void pending.then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(settled).toBe(false)
      reachable = false
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await pending).toEqual({ ok: false, reason: "unreachable" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("sends no abort signal without timeoutMs", async () => {
    const fetchMock = mockFetch(200, { projects: [] })
    global.fetch = fetchMock as unknown as typeof fetch
    await fetchAccessibleProjectsResult("jwt", undefined, API)
    expect(fetchMock.mock.calls[0][1]!.signal).toBeUndefined()
  })
})

describe("listProjectsPage", () => {
  afterEach(() => { global.fetch = originalFetch })

  it("GETs /api/v2/projects with limit, q, cursor, and orgId", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = input instanceof Request ? input.url : String(input)
      expect(url).toContain(`${API}/api/v2/projects?`)
      expect(url).toContain("q=mar")
      expect(url).toContain("limit=40")
      expect(url).toContain("cursor=a%3AActs")
      expect(url).toContain("orgId=1")
      return new Response(
        JSON.stringify({
          projects: [{ id: "pb", name: "Mark", role: { level: 700, name: "owner", source: "creator" } }],
          nextCursor: "pb:Mark",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    })
    global.fetch = fetchMock as unknown as typeof fetch

    const page = await listProjectsPage("jwt-user", {
      q: "mar",
      limit: 40,
      cursor: "a:Acts",
      orgId: 1,
    }, API)
    expect(page).toEqual({
      projects: [{ id: "pb", name: "Mark", role: { level: 700, name: "owner", source: "creator" } }],
      nextCursor: "pb:Mark",
    })
  })
})

describe("minimalProjectRecord", () => {
  const summary: CloudProjectSummary = {
    id: "p-xyz",
    name: "New project",
    gitlabProjectId: null,
    role: { level: 700, name: "owner", source: "creator" },
  }

  it("produces a ProjectRecord with required fields populated", () => {
    const record = minimalProjectRecord(summary)
    expect(record.id).toBe("p-xyz")
    expect(record.name).toBe("New project")
    // Empty defaults the browser can reconcile once the user opens a file.
    expect(record.files).toEqual([])
    expect(record.members).toEqual([])
    // Language fields must be strings (ProjectRecord requires them), even if empty.
    expect(typeof record.sourceLanguage).toBe("string")
    expect(typeof record.targetLanguage).toBe("string")
    expect(typeof record.createdAt).toBe("string")
  })

  it("carries the project's own creation time when the server sends it", () => {
    const record = minimalProjectRecord({ ...summary, createdAt: "2026-04-20T10:00:00.123Z" })
    expect(record.createdAt).toBe("2026-04-20T10:00:00.123Z")
  })

  it("stamps syncRole from the summary's role so Dashboard can gate actions", () => {
    const record = minimalProjectRecord(summary)
    expect(record.syncRole?.level).toBe(700)
    expect(record.syncRole?.name).toBe("owner")
    expect(record.syncRole?.source).toBe("creator")
    expect(typeof record.syncRole?.fetchedAt).toBe("string")
  })

  it("leaves origin undefined — stub records have no git clone metadata", () => {
    const withGitlab: CloudProjectSummary = { ...summary, gitlabProjectId: 99 }
    expect(minimalProjectRecord(withGitlab).origin).toBeUndefined()
    expect(minimalProjectRecord(summary).origin).toBeUndefined()
  })

  it("propagates archivedAt + archivedBy onto deletedAt / deletedBy so Trash UX fires", () => {
    const archived: CloudProjectSummary = {
      ...summary,
      archivedAt: "2026-04-20T10:00:00Z",
      archivedBy: { id: 17, username: "alice" },
    }
    const record = minimalProjectRecord(archived)
    expect(record.deletedAt).toBe("2026-04-20T10:00:00Z")
    expect(record.deletedBy).toBe("alice")
  })

  it("leaves deletedAt unset when the server reports no archive", () => {
    const record = minimalProjectRecord({ ...summary, archivedAt: null })
    expect(record.deletedAt).toBeUndefined()
    expect(record.deletedBy).toBeUndefined()
  })

  it("maps the summary's files[] into FileReference[] on the record", () => {
    // Server-side list endpoint joins codex-db.files; the client should
    // carry those through so the sidebar populates on first hydration
    // without an extra round trip.
    const withFiles: CloudProjectSummary = {
      ...summary,
      files: [
        { id: "f-1", name: "GEN", type: "usfm", cellCount: 1533, declaredSourceLanguage: "en", declaredTargetLanguage: "arb", corpusMarker: "Treasure Hunt Bible", importProfile: "builtin:biblica-treasure-hunt" },
        { id: "f-csv", name: "mapped.csv", type: "csv", cellCount: 31, hasScriptureContent: true },
        { id: "f-2", name: "EXO", type: "usfm", cellCount: 1213 },
      ],
    }
    const record = minimalProjectRecord(withFiles)
    expect(record.files).toHaveLength(3)
    expect(record.files[0].id).toBe("f-1")
    expect(record.files[0].name).toBe("GEN")
    expect(record.files[0].type).toBe("usfm")
    expect(record.files[0].cellCount).toBe(1533)
    // AQU-1596: carried through as declarations, under names that say so.
    expect(record.files[0].declaredSourceLanguage).toBe("en")
    expect(record.files[0].declaredTargetLanguage).toBe("arb")
    expect(record.files[0].corpusMarker).toBe("Treasure Hunt Bible")
    expect(record.files[0].importProfile).toBe("builtin:biblica-treasure-hunt")
    expect(record.files[1].hasScriptureContent).toBe(true)
    expect(typeof record.files[0].createdAt).toBe("string")
  })

  it("defaults files to [] when the summary omits them", () => {
    // Single-project endpoint may not return files; don't crash.
    const record = minimalProjectRecord(summary)
    expect(record.files).toEqual([])
  })

  it("carries role + anchorFileId so a cold load can hide the audio-cue sibling", () => {
    // Cold load is where a fresh browser first learns the sibling exists, and
    // `type` is kind ?? role — "vtt" for both files here. Lose `role` and the
    // sibling is listed, searched and exported like any other subtitle import.
    const withSibling: CloudProjectSummary = {
      ...summary,
      files: [
        { id: "f-text", name: "ep-101", type: "vtt", cellCount: 650 },
        {
          id: "f-cues", name: "ep-101 · audio cues", type: "vtt", cellCount: 548,
          role: "audio-cues", anchorFileId: "f-text",
        },
      ],
    }
    const record = minimalProjectRecord(withSibling)
    expect(record.files[0]).not.toHaveProperty("role")
    expect(record.files[1].role).toBe("audio-cues")
    expect(record.files[1].anchorFileId).toBe("f-text")
  })

  it("carries trackOverrides through verbatim, unknown kinds included", () => {
    // Cold load is the only path that hydrates a file's persisted track deltas,
    // so anything dropped here is a rename the user never sees again. Contents
    // are NOT interpreted: mergeTrackOverrides is the sole validator, and a
    // kind this build cannot draw still has to survive the round trip.
    const withOverrides: CloudProjectSummary = {
      ...summary,
      files: [{
        id: "f-1", name: "ep-101", type: "vtt", cellCount: 12,
        trackOverrides: {
          subtitles: { name: "Script" },
          "trk-x9": { kind: "character-audio", order: 7 },
        },
      }],
    }
    const record = minimalProjectRecord(withOverrides)
    expect(record.files[0].trackOverrides).toEqual({
      subtitles: { name: "Script" },
      "trk-x9": { kind: "character-audio", order: 7 },
    })
  })

  it("omits trackOverrides when the summary has none or sends a non-object", () => {
    // The wire is untyped JSON whatever the declared type says, and an array is
    // `typeof "object"` — it would hydrate as a map with numeric keys.
    expect(minimalProjectRecord({
      ...summary,
      files: [{ id: "f-1", name: "ep-101", type: "vtt", cellCount: 12 }],
    }).files[0]).not.toHaveProperty("trackOverrides")

    expect(minimalProjectRecord({
      ...summary,
      files: [{ id: "f-1", name: "ep-101", type: "vtt", cellCount: 12, trackOverrides: null }],
    }).files[0]).not.toHaveProperty("trackOverrides")

    expect(minimalProjectRecord({
      ...summary,
      files: [{
        id: "f-1", name: "ep-101", type: "vtt", cellCount: 12,
        trackOverrides: [] as unknown as NonNullable<CloudFileSummary["trackOverrides"]>,
      }],
    }).files[0]).not.toHaveProperty("trackOverrides")
  })
})

describe("resolveCloudProject", () => {
  afterEach(() => { global.fetch = originalFetch })

  it("returns the single-project response when that endpoint is available", async () => {
    const calls: string[] = []
    global.fetch = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : (input as Request).url
      calls.push(url)
      return new Response(JSON.stringify({
        id: "p-1",
        name: "Alpha",
        gitlabProjectId: null,
        archivedAt: null,
        archivedBy: null,
        role: { level: 700, name: "owner", source: "creator" },
        files: [],
      }), { status: 200, headers: { "Content-Type": "application/json" } })
    }) as unknown as typeof fetch

    const result = await resolveCloudProject("p-1", "jwt", API)
    expect(result).not.toBeNull()
    expect(result!.id).toBe("p-1")
    // Should hit the single-project endpoint first, no fallback needed.
    expect(calls).toHaveLength(1)
    expect(calls[0]).toBe(`${API}/api/v2/projects/p-1`)
  })

  // Regression: dashboard's cloud card showed N files (from list endpoint join),
  // but clicking the card opened the workspace with 0 files because the
  // single-project endpoint never carried the same join. After hydration, the
  // empty record was written to IDB and the count was lost. The single-project
  // endpoint's files[] shape MUST match the list endpoint's files[] shape so
  // first-open hydration of a cloud-only project produces a record with the
  // correct file list.
  it("carries files[] through from the single-project endpoint into a usable ProjectRecord", async () => {
    global.fetch = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({
        id: "p-1",
        name: "Alpha",
        gitlabProjectId: null,
        archivedAt: null,
        archivedBy: null,
        role: { level: 700, name: "owner", source: "creator" },
        files: [
          { id: "f-1", name: "GEN", type: "usfm", cellCount: 1533 },
          { id: "f-2", name: "EXO", type: "usfm", cellCount: 1213 },
        ],
      }), { status: 200, headers: { "Content-Type": "application/json" } })
    }) as unknown as typeof fetch

    const state = await resolveCloudProject("p-1", "jwt", API)
    expect(state).not.toBeNull()
    // Pipe through the same conversion useProject does on first open.
    const record = minimalProjectRecord(state as CloudProjectSummary)
    expect(record.files).toHaveLength(2)
    expect(record.files[0].id).toBe("f-1")
    expect(record.files[0].name).toBe("GEN")
    expect(record.files[1].cellCount).toBe(1213)
  })

  it("preserves files[] from the list-endpoint fallback when the single endpoint 404s", async () => {
    global.fetch = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : (input as Request).url
      if (url.endsWith("/api/v2/projects/p-1")) {
        return new Response("not found", { status: 404 })
      }
      return new Response(JSON.stringify({
        projects: [
          {
            id: "p-1",
            name: "Alpha",
            gitlabProjectId: null,
            role: { level: 700, name: "owner", source: "creator" },
            files: [{ id: "f-9", name: "PSA", type: "usfm", cellCount: 2461 }],
          },
        ],
      }), { status: 200, headers: { "Content-Type": "application/json" } })
    }) as unknown as typeof fetch

    const state = await resolveCloudProject("p-1", "jwt", API)
    const record = minimalProjectRecord(state as CloudProjectSummary)
    expect(record.files).toHaveLength(1)
    expect(record.files[0].id).toBe("f-9")
  })

  it("falls back to the list endpoint when the single endpoint 404s", async () => {
    // Mirrors the current deployment state where `GET /api/v2/projects/:id`
    // hasn't landed yet but `GET /api/v2/projects` has. Without this fallback
    // URL-paste into a fresh browser dead-ends on "not found".
    const calls: string[] = []
    global.fetch = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : (input as Request).url
      calls.push(url)
      if (url.endsWith("/api/v2/projects/p-1")) {
        return new Response("not found", { status: 404 })
      }
      if (url.endsWith("/api/v2/projects")) {
        return new Response(JSON.stringify({
          projects: [
            { id: "p-1", name: "Alpha", gitlabProjectId: null,
              role: { level: 700, name: "owner", source: "creator" } },
            { id: "p-2", name: "Beta", gitlabProjectId: null,
              role: { level: 400, name: "contributor", source: "override" } },
          ],
        }), { status: 200, headers: { "Content-Type": "application/json" } })
      }
      throw new Error(`unexpected URL: ${url}`)
    }) as unknown as typeof fetch

    const result = await resolveCloudProject("p-1", "jwt", API)
    expect(result).not.toBeNull()
    expect(result!.id).toBe("p-1")
    expect(calls).toHaveLength(2)
  })

  it("returns null when neither endpoint has the project", async () => {
    global.fetch = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : (input as Request).url
      if (url.endsWith("/api/v2/projects/p-missing")) {
        return new Response("not found", { status: 404 })
      }
      return new Response(JSON.stringify({ projects: [] }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await resolveCloudProject("p-missing", "jwt", API)
    expect(result).toBeNull()
  })
})

describe("fetchAccessibleProjects orgId", () => {
  it("appends ?orgId when given and surfaces orgId on results", async () => {
    let url = ""
    global.fetch = vi.fn(async (input) => {
      url = typeof input === "string" ? input : (input as Request).url
      return new Response(JSON.stringify({ projects: [{ id: "p1", name: "John", orgId: 7, role: { level: 700, name: "owner", source: "creator" }, files: [] }] }), { status: 200 })
    }) as unknown as typeof fetch
    const list = await fetchAccessibleProjects("jwt", 7)
    expect(url).toMatch(/\/api\/v2\/projects\?orgId=7$/)
    expect(list[0].orgId).toBe(7)
  })
  it("omits the query param when no orgId is given", async () => {
    let url = ""
    global.fetch = vi.fn(async (input) => { url = typeof input === "string" ? input : (input as Request).url; return new Response(JSON.stringify({ projects: [] }), { status: 200 }) }) as unknown as typeof fetch
    await fetchAccessibleProjects("jwt")
    expect(url).toMatch(/\/api\/v2\/projects$/)
  })
})

// AQU-765: rename a project via PATCH /api/v2/projects/:id (maintainer+).
describe("renameProject", () => {
  afterEach(() => { global.fetch = originalFetch })

  it("PATCHes the project with the new name and returns the parsed row", async () => {
    const fetchMock = mockFetch(200, { id: "p-1", name: "Bible Genesis Project" })
    global.fetch = fetchMock as unknown as typeof fetch

    const result = await renameProject("jwt-user", "p-1", "Bible Genesis Project", API)
    expect(result).toEqual({ id: "p-1", name: "Bible Genesis Project" })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`${API}/api/v2/projects/p-1`)
    expect(init!.method).toBe("PATCH")
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer jwt-user")
    expect(JSON.parse(init!.body as string)).toEqual({ name: "Bible Genesis Project" })
  })

  it("encodes the project id in the path", async () => {
    const fetchMock = mockFetch(200, { id: "a/b", name: "X" })
    global.fetch = fetchMock as unknown as typeof fetch
    await renameProject("jwt", "a/b", "X", API)
    expect(fetchMock.mock.calls[0][0]).toBe(`${API}/api/v2/projects/a%2Fb`)
  })

  it("throws a UserError carrying the status on a 403 (permission block)", async () => {
    global.fetch = mockFetch(403, { error: "maintainer or higher required" }) as unknown as typeof fetch
    await expect(renameProject("jwt", "p-1", "X", API)).rejects.toMatchObject({ status: 403 })
    // and it is specifically a UserError so callers can branch on the type
    await expect(renameProject("jwt", "p-1", "X", API)).rejects.toBeInstanceOf(UserError)
  })
})

describe("fetchOrgDeletedFiles", () => {
  afterEach(() => { global.fetch = originalFetch })

  it("GETs /api/v2/orgs/:id/deleted-files and returns the parsed list", async () => {
    const fetchMock = mockFetch(200, {
      files: [
        {
          fileId: "f-del",
          name: "EXO.usfm",
          projectId: "pa",
          projectName: "John",
          fileType: "usfm",
          cellCount: 20,
          deletedAt: 1700000000000,
        },
      ],
    })
    global.fetch = fetchMock as unknown as typeof fetch
    const files = await fetchOrgDeletedFiles("jwt", 7, API)
    expect(fetchMock.mock.calls[0][0]).toBe(`${API}/api/v2/orgs/7/deleted-files`)
    expect(files).toHaveLength(1)
    expect(files[0].name).toBe("EXO.usfm")
    expect(files[0].projectName).toBe("John")
  })

  it("returns [] when the request fails", async () => {
    global.fetch = mockFetch(403, { error: "not an org member" }) as unknown as typeof fetch
    await expect(fetchOrgDeletedFiles("jwt", 7, API)).resolves.toEqual([])
  })
})

// AQU-1540: create into an org the admin doesn't belong to raises the step-up prompt.
describe("createCloudProject on an elevation-required 403", () => {
  afterEach(() => {
    global.fetch = originalFetch
    clearElevationRequired()
  })

  it("throws a UserError and raises the step-up signal", async () => {
    global.fetch = mockFetch(403, { error: "elevation required to create a project in an org with platform-admin access" }) as unknown as typeof fetch
    const err = await createCloudProject("jwt", { id: "p", name: "P", orgId: 1 }, API).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(UserError)
    expect(isElevationRequired()).toBe(true)
  })

  it("an ordinary 403 still throws without the step-up signal", async () => {
    global.fetch = mockFetch(403, { error: "org role >= maintainer required" }) as unknown as typeof fetch
    await expect(createCloudProject("jwt", { id: "p", name: "P", orgId: 1 }, API)).rejects.toBeInstanceOf(UserError)
    expect(isElevationRequired()).toBe(false)
  })
})
