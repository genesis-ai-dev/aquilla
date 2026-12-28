// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest"
import JSZip from "jszip"
import { downloadProjectZip, downloadSourceFile, fetchRawOriginalSource, fetchSourceSidecar } from "./source-export"

describe("source export lane routing", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("qualifies an export request with the active target lane", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("\\id GEN\n", {
      headers: { "Content-Type": "text/plain" },
    }))
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})

    await downloadSourceFile({
      projectId: "project / one",
      fileId: "file / one",
      downloadName: "GEN.SFM",
      targetLang: "fr-CA",
      getToken: async () => "token",
    })

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toContain(
      "/projects/project%20%2F%20one/files/file%20%2F%20one/source?lane=fr-CA",
    )
  })

  // AQU-1148: USFM is injected server-side, so a validated-only export has to
  // cross the wire — the client never assembles the file and cannot filter it.
  it("asks for validated text only when the export mode says so", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("\\id GEN\n"))
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})

    await downloadSourceFile({
      projectId: "p1",
      fileId: "f1",
      downloadName: "GEN.SFM",
      getToken: async () => "token",
      validatedOnly: true,
    })

    expect(String(fetchMock.mock.calls[0][0])).toContain("validated=1")
  })

  it("omits the validated param in the default mode, preserving today's contract", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("\\id GEN\n"))
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})

    await downloadSourceFile({
      projectId: "p1",
      fileId: "f1",
      downloadName: "GEN.SFM",
      getToken: async () => "token",
    })

    expect(String(fetchMock.mock.calls[0][0])).not.toContain("validated")
  })

  it("sidecar fetch sends no query params beyond the lane (server has no raw mode)", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new ArrayBuffer(4)))

    await fetchSourceSidecar({
      projectId: "p1",
      fileId: "f1",
      getToken: async () => "token",
    })

    expect(fetchMock).toHaveBeenCalledOnce()
    // The export route parses only ?lane= — an unknown param like mode=raw is
    // silently ignored server-side, which would mislabel injected USFM as the
    // byte-exact upload. Callers must not send one until the server supports it.
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/projects\/p1\/files\/f1\/source$/)
  })
})

// AQU-2930: the document preview is not an export. Its bytes come from
// `…/preview-source`, which the worker gates on read access to the file in the
// active lane instead of on the org's export floor, so a Project Lead or a
// translator sees the document. Every download keeps reading `…/source`.
describe("preview reads its own path", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("routes a sidecar read marked `preview` to /preview-source, lane and all", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new ArrayBuffer(4)))

    await fetchSourceSidecar({
      projectId: "p1",
      fileId: "f1",
      targetLang: "pt-BR",
      preview: true,
      getToken: async () => "token",
    })

    expect(String(fetchMock.mock.calls[0][0])).toContain("/projects/p1/files/f1/preview-source?lane=pt-BR")
  })

  it("routes the Bible-book preview's raw read to /preview-source", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new ArrayBuffer(4)))

    await fetchRawOriginalSource({
      projectId: "p1",
      fileId: "f1",
      preview: true,
      getToken: async () => "token",
    })

    expect(String(fetchMock.mock.calls[0][0])).toContain("/projects/p1/files/f1/preview-source?mode=raw")
  })

  it("keeps a download on /source — the export floor still applies to it", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new ArrayBuffer(4)))

    await fetchRawOriginalSource({
      projectId: "p1",
      fileId: "f1",
      getToken: async () => "token",
    })

    expect(String(fetchMock.mock.calls[0][0])).toContain("/projects/p1/files/f1/source?mode=raw")
  })

  it("zips a project under one-segment names, keeping files that share a name", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("\\id GEN\n"))
    let saved: Blob | undefined
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      saved = blob as Blob
      return "blob:test"
    })
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})

    await downloadProjectZip({
      projectId: "p1",
      projectName: "P",
      files: ["../../evil.usfm", "GEN.usfm", "GEN.usfm"].map((name, i) => ({ id: `f${i}`, name, type: "usfm" })),
      getToken: async () => "token",
    })

    const zip = await JSZip.loadAsync(await saved!.arrayBuffer())
    const entries = Object.values(zip.files).map((e) => (e as { unsafeOriginalName?: string }).unsafeOriginalName ?? e.name)
    expect(entries.sort()).toEqual([".._.._evil.usfm", "GEN (2).usfm", "GEN.usfm"])
  })
})
