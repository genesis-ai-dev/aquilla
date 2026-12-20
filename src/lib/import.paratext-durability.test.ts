import { afterEach, describe, expect, it, vi } from "vitest"
import {
  commitParatextProject,
  importParatextAsTarget,
  importedBookIdsForValidation,
  type ParatextPlan,
} from "./import"

afterEach(() => vi.unstubAllGlobals())

const TARGET_USFM = "\\id GEN\n\\c 1\n\\s Creation\n\\p\n\\v 1 Au commencement.\n"

function makePlan(): ParatextPlan {
  const book = {
    fileName: "01GEN.SFM",
    bookId: "GEN",
    displayName: "Genesis",
    corpusMarker: "OT" as const,
    order: 0,
    rawSource: TARGET_USFM,
    verseCount: 1,
  }
  return {
    project: {
      settings: {
        name: "fra",
        fullName: "French",
        language: "French",
        languageIsoCode: "fra",
        versification: "4",
        encoding: "65001",
        rightToLeft: false,
        naming: { prePart: "", postPart: ".SFM", bookNameForm: "41MAT" },
      },
      bookNames: new Map(),
      books: [book],
    },
    books: [{
      book,
      strings: [{
        id: "gen-1-1",
        original: "Au commencement.",
        translated: "",
        context: "GEN 1:1",
        group: "GEN 1:1",
        globalReferences: ["GEN 1:1"],
        type: "verse",
      }],
      duplicateRefs: [],
      structureFindings: [],
      cellCount: 1,
    }],
    sourceArtifact: {
      name: "French.zip",
      format: "paratext-project",
      bytes: async () => new TextEncoder().encode("complete paratext package").buffer,
    },
  }
}

describe("Paratext target import durability", () => {
  it("keeps the book staged until target USFM and the complete package are preserved", async () => {
    const calls: Array<{ url: string; init?: RequestInit; body?: Record<string, unknown> }> = []
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined
      calls.push({ url, init, body })
      if (url.includes("/source")) {
        return new Response(JSON.stringify({ artifactId: "a", key: "k", sha256: "f".repeat(64) }), { status: 200 })
      }
      return new Response(JSON.stringify({ accepted: 1 }), { status: 200 })
    }))
    const plan = makePlan()

    const result = await importParatextAsTarget(
      plan,
      [{ ref: "GEN 1:1", text: "In the beginning." }],
      { projectId: "p1", author: "alice", targetLang: "fr", getToken: async () => "tok" },
    )

    expect(result.refs).toHaveLength(1)
    expect(result.skipped).toEqual([])
    const staged = calls.findIndex((call) => call.body?.complete && !call.body.publishEventId)
    const published = calls.findIndex((call) => typeof call.body?.publishEventId === "string")
    const sourceUploads = calls
      .map((call, index) => ({ ...call, index }))
      .filter((call) => call.url.includes("/source") && !call.url.includes("source-bindings"))
    expect(sourceUploads).toHaveLength(2)
    expect(sourceUploads[0].init?.headers).toMatchObject({
      "X-Artifact-Binding-Role": "target",
      "X-Artifact-Target-Lang": "fr",
    })
    expect(new TextDecoder().decode(sourceUploads[0].init?.body as ArrayBuffer)).toBe(TARGET_USFM)
    expect(sourceUploads[1].init?.headers).toMatchObject({
      "X-Artifact-Binding-Role": "target",
      "X-Artifact-Target-Lang": "fr",
      "X-Update-Source-Sidecar": "false",
    })
    expect(staged).toBeGreaterThan(-1)
    expect(published).toBeGreaterThan(sourceUploads[1].index)
    // AQU-2997: the translation is validated by the request that saves it.
    const withTargets = calls.filter((call) => Array.isArray(call.body?.targets) && call.body.targets.length > 0)
    expect(withTargets.length).toBeGreaterThan(0)
    expect(withTargets.every((call) => call.body?.validateTargets === true)).toBe(true)
  })

  // AQU-2997: turned off, the import asks for no validation and leaves the
  // receipt that offers "Validate imported books" afterwards.
  it("imports unvalidated and offers the books for validation when the option is off", async () => {
    const calls: Array<Record<string, unknown> | undefined> = []
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(typeof init?.body === "string" ? JSON.parse(init.body) : undefined)
      if (url.includes("/source")) {
        return new Response(JSON.stringify({ artifactId: "a", key: "k", sha256: "f".repeat(64) }), { status: 200 })
      }
      return new Response(JSON.stringify({ accepted: 1 }), { status: 200 })
    }))

    const result = await importParatextAsTarget(
      makePlan(),
      [{ ref: "GEN 1:1", text: "In the beginning." }],
      { projectId: "p1", author: "alice", targetLang: "fr", getToken: async () => "tok", validateImportedTargets: false },
    )

    expect(calls.some((body) => Array.isArray(body?.targets) && body.targets.length > 0)).toBe(true)
    expect(calls.some((body) => body?.validateTargets !== undefined)).toBe(false)
    expect(importedBookIdsForValidation(result.refs)).toEqual(result.refs.map((ref) => ref.id))
  })

  // AQU-1406: a support member the archive reader could not read is reported in
  // the import summary, not swallowed — and it does not hold back the books.
  it.each([
    ["source", async (plan: ParatextPlan) => commitParatextProject(
      plan,
      { projectId: "p1", author: "alice", getToken: async () => "tok" },
    )],
    ["target", async (plan: ParatextPlan) => importParatextAsTarget(
      plan,
      [{ ref: "GEN 1:1", text: "In the beginning." }],
      { projectId: "p1", author: "alice", targetLang: "fr", getToken: async () => "tok" },
    )],
  ])("reports an unreadable archive member alongside a successful %s import", async (_mode, run) => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/source")) {
        return new Response(JSON.stringify({ artifactId: "a", key: "k", sha256: "f".repeat(64) }), { status: 200 })
      }
      return new Response(JSON.stringify({ accepted: 1 }), { status: 200 })
    }))
    const plan = makePlan()
    plan.skippedEntries = [{
      name: "shared/ptxprint/Default/FRTlocal.sfm",
      reason: "skipped (not scripture content)",
    }]

    const result = await run(plan)
    // AQU-2997: this import validated its own text, so there is nothing left
    // to offer in "Validate imported books" for either direction.
    expect(importedBookIdsForValidation(result.refs)).toEqual([])

    expect(result.refs).toHaveLength(1)
    expect(result.skipped).toEqual([{
      book: "shared/ptxprint/Default/FRTlocal.sfm",
      reason: "skipped (not scripture content)",
    }])
  })

  it.each([
    ["source", async (plan: ParatextPlan) => commitParatextProject(
      plan,
      { projectId: "p1", author: "alice", getToken: async () => "tok" },
    )],
    ["target", async (plan: ParatextPlan) => importParatextAsTarget(
      plan,
      [{ ref: "GEN 1:1", text: "In the beginning." }],
      { projectId: "p1", author: "alice", targetLang: "fr", getToken: async () => "tok" },
    )],
  ])("does not publish a fresh %s book when its complete package cannot be preserved", async (_mode, run) => {
    const calls: Array<{ url: string; init?: RequestInit; body?: Record<string, unknown> }> = []
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined
      calls.push({ url, init, body })
      const format = new Headers(init?.headers).get("X-Source-Format")
      if (format === "paratext-project") {
        return new Response("package storage unavailable", { status: 400 })
      }
      if (url.includes("/source")) {
        return new Response(JSON.stringify({ artifactId: "a", key: "k", sha256: "f".repeat(64) }), { status: 200 })
      }
      return new Response(JSON.stringify({ accepted: 1 }), { status: 200 })
    }))

    const result = await run(makePlan())

    expect(result.refs).toEqual([])
    expect(result.skipped).toEqual([
      expect.objectContaining({
        book: "Genesis",
        reason: expect.stringMatching(/not published.*package preservation failed.*400/i),
      }),
    ])
    expect(calls.some((call) => typeof call.body?.publishEventId === "string")).toBe(false)
    expect(calls.some((call) => call.body?.complete === true && !call.body.publishEventId)).toBe(true)
  })
})
