// Tests for the client side of direct-to-R2 multipart upload (AQU-1853).
//
// The point of this path is that a file too big for one request body still
// uploads, and that a network drop mid-transfer costs one part rather than the
// whole upload. Both are asserted here against an injected fetch.

import { describe, it, expect, vi } from "vitest"
import { MAX_ONLINE_NETWORK_TRIES, QUICK_NETWORK_TRIES, uploadCellAudioMultipart } from "./multipart-upload"
import { memoryUploadResumeStore, resumableRecord, uploadResumeKey } from "./upload-resume"
import { uploadCellAudio, MAX_AUDIO_OBJECT_BYTES, MAX_AUDIO_UPLOAD_BYTES } from "./upload"

const getSyncToken = async () => "tok"
const NO_DELAYS = [0, 0, 0] as const

interface Call {
  phase: string | null
  partNumber: string | null
  uploadId: string | null
  method: string
  headers: Record<string, string>
  body: unknown
}

/** A fetch stand-in that implements the four phases and records every call. */
function makeServer(opts: { failOnce?: Set<number>; failHard?: number } = {}) {
  const calls: Call[] = []
  const failedOnce = new Set<number>()
  const fetchFn = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    const phase = url.searchParams.get("multipart")
    const partNumber = url.searchParams.get("partNumber")
    calls.push({
      phase,
      partNumber,
      uploadId: url.searchParams.get("uploadId"),
      method: init.method ?? "GET",
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body,
    })
    if (phase === "create") {
      return Response.json({ uploadId: "up-1", key: "k", partSizeBytes: 4 })
    }
    if (phase === "part") {
      const n = Number(partNumber)
      if (opts.failHard === n) return new Response("forbidden", { status: 403 })
      if (opts.failOnce?.has(n) && !failedOnce.has(n)) {
        failedOnce.add(n)
        return new Response("flaky", { status: 503 })
      }
      return Response.json({ partNumber: n, etag: `etag-${n}` })
    }
    if (phase === "complete") return Response.json({ ok: true, key: "k", bytes: 10 })
    if (phase === "abort") return Response.json({ ok: true })
    return new Response("unexpected", { status: 500 })
  }) as unknown as typeof fetch
  return { fetchFn, calls }
}

const baseArgs = (blob: Blob) => ({
  projectId: "p1",
  fileId: "f1",
  audioId: "audio-c1-1-abc",
  ext: "mp4",
  blob,
  getSyncToken,
  retryDelaysMs: NO_DELAYS,
})

/** 10 bytes, part size 4 => parts of 4, 4, 2. */
const tenBytes = () => new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])])

describe("uploadCellAudioMultipart", () => {
  it("runs create → parts → complete and returns the frontier-audio url", async () => {
    const { fetchFn, calls } = makeServer()
    const result = await uploadCellAudioMultipart({ ...baseArgs(tenBytes()), fetchFn })

    expect(result).toEqual({
      audioId: "audio-c1-1-abc",
      ext: "mp4",
      url: "frontier-audio://audio-c1-1-abc.mp4",
      sizeBytes: 10,
    })
    expect(calls.map((c) => c.phase)).toEqual(["create", "part", "part", "part", "complete"])
    expect(calls.map((c) => c.method)).toEqual(["POST", "PUT", "PUT", "PUT", "POST"])
    expect(calls.filter((c) => c.phase === "part").map((c) => c.partNumber)).toEqual(["1", "2", "3"])
    // Every phase carries the file-scoped token.
    for (const call of calls) expect(call.headers.Authorization).toBe("Bearer tok")
  })

  it("declares the total size and media type up front so the server can refuse early", async () => {
    const { fetchFn, calls } = makeServer()
    const blob = new Blob([new Uint8Array(10)], { type: "video/mp4" })
    await uploadCellAudioMultipart({ ...baseArgs(blob), fetchFn })
    const create = calls.find((c) => c.phase === "create")!
    expect(create.headers["X-Upload-Total-Bytes"]).toBe("10")
    expect(create.headers["X-Upload-Content-Type"]).toBe("video/mp4")
  })

  it("sends the parts and declared size on complete", async () => {
    const { fetchFn, calls } = makeServer()
    await uploadCellAudioMultipart({ ...baseArgs(tenBytes()), fetchFn })
    const complete = JSON.parse(calls.find((c) => c.phase === "complete")!.body as string)
    expect(complete.parts).toEqual([
      { partNumber: 1, etag: "etag-1" },
      { partNumber: 2, etag: "etag-2" },
      { partNumber: 3, etag: "etag-3" },
    ])
    expect(complete.sizeBytes).toBe(10)
  })

  it("re-sends only the part that failed, never the whole upload", async () => {
    // The resume guarantee: a 503 on part 2 costs part 2, and parts 1 and 3
    // are each still sent exactly once.
    const { fetchFn, calls } = makeServer({ failOnce: new Set([2]) })
    await uploadCellAudioMultipart({ ...baseArgs(tenBytes()), fetchFn })
    const sent = calls.filter((c) => c.phase === "part").map((c) => c.partNumber)
    expect(sent).toEqual(["1", "2", "2", "3"])
    expect(calls.filter((c) => c.phase === "complete")).toHaveLength(1)
  })

  it("retries a part through a network drop and completes", async () => {
    // Mirrors "toggle offline for 30 s, go online": fetch rejects outright
    // rather than returning a status.
    let thrown = false
    const inner = makeServer()
    const fetchFn = (async (input: string, init: RequestInit = {}) => {
      const phase = new URL(input).searchParams.get("multipart")
      if (phase === "part" && !thrown) {
        thrown = true
        throw new TypeError("Failed to fetch")
      }
      return (inner.fetchFn as unknown as typeof fetch)(input, init)
    }) as unknown as typeof fetch

    const result = await uploadCellAudioMultipart({ ...baseArgs(tenBytes()), fetchFn })
    expect(result.sizeBytes).toBe(10)
    expect(inner.calls.filter((c) => c.phase === "part")).toHaveLength(3)
  })

  it("aborts the upload and rethrows when a part is refused outright", async () => {
    const { fetchFn, calls } = makeServer({ failHard: 2 })
    await expect(
      uploadCellAudioMultipart({ ...baseArgs(tenBytes()), fetchFn }),
    ).rejects.toThrow(/multipart part 2 failed \(403\)/)
    // No dangling parts left behind.
    expect(calls.at(-1)).toMatchObject({ phase: "abort", method: "DELETE", uploadId: "up-1" })
    expect(calls.filter((c) => c.phase === "complete")).toHaveLength(0)
  })

  it("reports cumulative progress per acknowledged part", async () => {
    const { fetchFn } = makeServer()
    const seen: number[] = []
    await uploadCellAudioMultipart({
      ...baseArgs(tenBytes()),
      fetchFn,
      onProgress: (p) => {
        seen.push(p.uploadedBytes)
        expect(p.totalBytes).toBe(10)
        expect(p.partCount).toBe(3)
      },
    })
    expect(seen).toEqual([4, 8, 10])
  })

  it("refreshes the sync token on a 401 and carries on", async () => {
    let served401 = false
    const tokens = vi.fn(async () => (served401 ? "tok2" : "tok"))
    const calls: { phase: string | null; auth: string }[] = []
    const fetchFn = (async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      const phase = url.searchParams.get("multipart")
      const auth = (init.headers as Record<string, string>).Authorization
      calls.push({ phase, auth })
      if (phase === "part" && !served401) {
        served401 = true
        return new Response("expired", { status: 401 })
      }
      if (phase === "create") return Response.json({ uploadId: "up-1", partSizeBytes: 16 })
      if (phase === "part") return Response.json({ partNumber: 1, etag: "e1" })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch

    await uploadCellAudioMultipart({
      ...baseArgs(tenBytes()),
      getSyncToken: tokens,
      fetchFn,
    })
    expect(calls.filter((c) => c.phase === "part").map((c) => c.auth)).toEqual([
      "Bearer tok",
      "Bearer tok2",
    ])
  })

  it("computes the object's sha256 only when artifact provenance is requested", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const expected = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer)),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("")

    const withArtifact = makeServer()
    await uploadCellAudioMultipart({
      ...baseArgs(new Blob([bytes])),
      artifactId: "0198abc1-2345-7def-89ab-0123456789ab",
      artifactName: "clip.mp4",
      fetchFn: withArtifact.fetchFn,
    })
    const body = JSON.parse(withArtifact.calls.find((c) => c.phase === "complete")!.body as string)
    // Hashed in 4-byte parts, yet byte-identical to a one-shot digest of the
    // whole object — so an artifact row matches the single-shot path's value.
    expect(body.sha256).toBe(expected)
    expect(body.artifactId).toBe("0198abc1-2345-7def-89ab-0123456789ab")
    expect(body.artifactName).toBe("clip.mp4")

    const plain = makeServer()
    await uploadCellAudioMultipart({ ...baseArgs(new Blob([bytes])), fetchFn: plain.fetchFn })
    const plainBody = JSON.parse(plain.calls.find((c) => c.phase === "complete")!.body as string)
    expect(plainBody.sha256).toBeUndefined()
    expect(plainBody.artifactId).toBeUndefined()
  })

  it("refuses an object past the whole-object ceiling before any network I/O", async () => {
    const { fetchFn, calls } = makeServer()
    const blob = { size: MAX_AUDIO_OBJECT_BYTES + 1, type: "video/mp4" } as Blob
    await expect(
      uploadCellAudioMultipart({ ...baseArgs(blob), fetchFn }),
    ).rejects.toThrow(/is larger than 2 GB, so it can't be imported\./)
    expect(calls).toHaveLength(0)
  })

  // Import map D#20: one sentence for the limit, the importer's, naming the file.
  it("says it the importer's way, naming the file", async () => {
    const { fetchFn } = makeServer()
    const blob = { size: MAX_AUDIO_OBJECT_BYTES + 1, type: "video/mp4" } as Blob
    await expect(
      uploadCellAudioMultipart({ ...baseArgs(blob), artifactName: "Episode 101.mov", fetchFn }),
    ).rejects.toThrow("Episode 101.mov is larger than 2 GB, so it can't be imported. Save a smaller copy and import that.")
  })

  it("refuses a part size that would exceed R2's part limit, before uploading", async () => {
    // A 2 GB file at a 1 KB part size is 2 million parts. Fail here with a
    // clear message rather than on a rejected part 10 001 half-way through.
    const { fetchFn, calls } = makeServer()
    const blob = { size: 2 * 1024 * 1024 * 1024, type: "video/mp4" } as Blob
    await expect(
      uploadCellAudioMultipart({ ...baseArgs(blob), fetchFn, partSizeBytes: 1024 }),
    ).rejects.toThrow(/exceeds the 10000-part limit/)
    // `create` is allowed to have happened; no part ever is.
    expect(calls.filter((c) => c.phase === "part")).toHaveLength(0)
  })

  it("refuses an empty file", async () => {
    const { fetchFn, calls } = makeServer()
    await expect(
      uploadCellAudioMultipart({ ...baseArgs(new Blob([])), fetchFn }),
    ).rejects.toThrow(/empty/)
    expect(calls).toHaveLength(0)
  })

  it("stops without completing when the caller aborts", async () => {
    const { fetchFn, calls } = makeServer()
    const controller = new AbortController()
    controller.abort()
    await expect(
      uploadCellAudioMultipart({ ...baseArgs(tenBytes()), fetchFn, signal: controller.signal }),
    ).rejects.toThrow(/cancelled/)
    expect(calls.filter((c) => c.phase === "complete")).toHaveLength(0)
  })
})

describe("uploadCellAudio routing", () => {
  it("sends a blob over the single-request cap through the multipart path", async () => {
    // The regression this ticket is about: a 96 MB file used to be rejected
    // client-side. It must now upload.
    const { fetchFn, calls } = makeServer()
    const big = new Blob([new Uint8Array(32)])
    Object.defineProperty(big, "size", { value: MAX_AUDIO_UPLOAD_BYTES + 1024 * 1024 })

    const result = await uploadCellAudio({
      ...baseArgs(big),
      fetchFn,
      // Real part size, so this is 2 parts rather than 25 million 4-byte ones.
      partSizeBytes: MAX_AUDIO_UPLOAD_BYTES,
    })
    expect(result.url).toBe("frontier-audio://audio-c1-1-abc.mp4")
    expect(calls.map((c) => c.phase)).toContain("create")
    expect(calls.map((c) => c.phase)).toContain("complete")
  })

  it("keeps a small clip on the single PUT path", async () => {
    const { fetchFn, calls } = makeServer()
    const fetchSpy = vi.fn(
      async (_url: string, _init?: RequestInit) => Response.json({ ok: true, bytes: 3 }),
    )
    await uploadCellAudio({
      ...baseArgs(new Blob([new Uint8Array([1, 2, 3])])),
      fetchFn: fetchSpy as unknown as typeof fetch,
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][1]).toMatchObject({ method: "PUT" })
    // The multipart server was never consulted.
    expect(calls).toHaveLength(0)
    expect(fetchFn).toBeTypeOf("function")
  })
})

// AQU-2837: a big film on a slow hotspot.
describe("uploadCellAudioMultipart on a weak connection (AQU-2837)", () => {
  const tenFile = () => new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])], "Episode 1.mp4", { lastModified: 1_700_000_000_000 })
  const shaOf = async (bytes: Uint8Array) => Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("")

  it("pauses while the connection is gone, says so, and carries on without deleting anything", async () => {
    const inner = makeServer()
    let down = 5
    const fetchFn = (async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      if (url.searchParams.get("multipart") === "part" && url.searchParams.get("partNumber") === "2" && down > 0) {
        down -= 1
        throw new TypeError("Failed to fetch")
      }
      return (inner.fetchFn as unknown as typeof fetch)(input, init)
    }) as unknown as typeof fetch
    const waits: number[] = []
    const seen: Array<{ waiting: boolean; sent: number }> = []
    const result = await uploadCellAudioMultipart({
      ...baseArgs(tenBytes()),
      fetchFn,
      waitForConnection: async () => { waits.push(1) },
      onProgress: (p) => seen.push({ waiting: p.waiting, sent: p.sentBytes }),
    })
    expect(result.sizeBytes).toBe(10)
    // Five drops: more than the six tries a status gets, and none of them counted.
    expect(waits.length).toBe(5 - (QUICK_NETWORK_TRIES - 1))
    expect(seen.some((p) => p.waiting)).toBe(true)
    expect(seen.at(-1)).toEqual({ waiting: false, sent: 10 })
    expect(inner.calls.some((c) => c.phase === "abort")).toBe(false)
    expect(inner.calls.filter((c) => c.phase === "complete")).toHaveLength(1)
  })

  it("Cancel while waiting stops it and deletes the parts", async () => {
    const inner = makeServer()
    const controller = new AbortController()
    const fetchFn = (async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      if (url.searchParams.get("multipart") === "part") throw new TypeError("Failed to fetch")
      return (inner.fetchFn as unknown as typeof fetch)(input, init)
    }) as unknown as typeof fetch
    await expect(uploadCellAudioMultipart({
      ...baseArgs(tenBytes()),
      fetchFn,
      signal: controller.signal,
      waitForConnection: async () => { controller.abort() },
    })).rejects.toThrow(/cancelled/)
    expect(inner.calls.at(-1)).toMatchObject({ phase: "abort", uploadId: "up-1" })
  })

  it("keeps what an upload stopped part way had sent, and the same file picked again sends only the rest", async () => {
    const store = memoryUploadResumeStore()
    // The first page goes away while part 2 is on its way: it never answers.
    const first = makeServer()
    const hang = (async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      if (url.searchParams.get("multipart") === "part" && url.searchParams.get("partNumber") === "2") return new Promise(() => {})
      return (first.fetchFn as unknown as typeof fetch)(input, init)
    }) as unknown as typeof fetch
    void uploadCellAudioMultipart({ ...baseArgs(tenFile()), fetchFn: hang, resumeStore: store })
    await vi.waitFor(() => expect([...store.records.values()][0]?.parts).toEqual([{ partNumber: 1, etag: "etag-1" }]))
    const kept = [...store.records.values()][0]!
    expect(kept).toMatchObject({ uploadId: "up-1", partSize: 4, audioId: "audio-c1-1-abc", name: "Episode 1.mp4", size: 10 })

    // Picked again (a new name minted for it): the kept upload carries on.
    const second = makeServer()
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const seen: number[] = []
    const result = await uploadCellAudioMultipart({
      ...baseArgs(tenFile()),
      audioId: "audio-new-name",
      artifactId: "0198abc1-2345-7def-89ab-0123456789ab",
      fetchFn: second.fetchFn,
      resumeStore: store,
      onProgress: (p) => seen.push(p.resumedBytes),
    })
    expect(second.calls.some((c) => c.phase === "create")).toBe(false)
    expect(second.calls.filter((c) => c.phase === "part").map((c) => [c.partNumber, c.uploadId])).toEqual([["2", "up-1"], ["3", "up-1"]])
    const body = JSON.parse(second.calls.find((c) => c.phase === "complete")!.body as string)
    expect(body.parts.map((p: { etag: string }) => p.etag)).toEqual(["etag-1", "etag-2", "etag-3"])
    // The whole file's hash, the kept part hashed again on this device.
    expect(body.sha256).toBe(await shaOf(bytes))
    expect(result.audioId).toBe("audio-c1-1-abc")
    expect(seen[0]).toBe(4)
    // Done: nothing kept.
    expect(store.records.size).toBe(0)
  })

  it("a kept upload the server no longer knows starts over", async () => {
    const store = memoryUploadResumeStore()
    const file = tenFile()
    await store.put({
      key: uploadResumeKey("p1", { name: file.name, size: file.size, lastModified: file.lastModified }),
      projectId: "p1", fileId: "f1", audioId: "audio-old", ext: "mp4", uploadId: "gone", partSize: 4,
      parts: [{ partNumber: 1, etag: "etag-old" }], name: file.name, size: 10, lastModified: file.lastModified, savedAt: Date.now(),
    })
    const inner = makeServer()
    const fetchFn = (async (input: string, init: RequestInit = {}) => {
      if (new URL(input).searchParams.get("uploadId") === "gone") return new Response("multipart upload not found", { status: 409 })
      return (inner.fetchFn as unknown as typeof fetch)(input, init)
    }) as unknown as typeof fetch
    const result = await uploadCellAudioMultipart({ ...baseArgs(file), fetchFn, resumeStore: store })
    expect(result.audioId).toBe("audio-c1-1-abc")
    expect(inner.calls.filter((c) => c.phase === "create")).toHaveLength(1)
    expect(inner.calls.filter((c) => c.phase === "part").map((c) => c.partNumber)).toEqual(["1", "2", "3"])
    expect(store.records.size).toBe(0)
  })

  it("an old or different kept upload is not carried on", () => {
    const rec = {
      key: "k", projectId: "p1", fileId: "f1", audioId: "a", ext: "mp4", uploadId: "u", partSize: 4,
      parts: [{ partNumber: 1, etag: "e1" }], name: "x", size: 10, lastModified: 1, savedAt: 0,
    }
    expect(resumableRecord(rec, 1000, 10, "mp4")).toBe(rec)
    expect(resumableRecord(rec, 7 * 24 * 60 * 60 * 1000, 10, "mp4")).toBeNull()
    expect(resumableRecord(rec, 1000, 11, "mp4")).toBeNull()
    expect(resumableRecord({ ...rec, parts: [{ partNumber: 2, etag: "e2" }] }, 1000, 10, "mp4")).toBeNull()
  })

  it("carries on only into the project file the kept upload was going into, with the same tag", async () => {
    const file = tenFile()
    const kept = {
      key: uploadResumeKey("p1", file),
      projectId: "p1", fileId: "f-other", audioId: "audio-old", ext: "mp4", uploadId: "up-old", partSize: 4,
      parts: [{ partNumber: 1, etag: "etag-old" }], name: file.name, size: 10, lastModified: file.lastModified, savedAt: Date.now(),
      tag: "lines-a",
    }
    // Another project file: its parts are under that file, so not carried on.
    const store = memoryUploadResumeStore()
    await store.put(kept)
    const a = makeServer()
    await uploadCellAudioMultipart({ ...baseArgs(file), fetchFn: a.fetchFn, resumeStore: store, resumeTag: "lines-a" })
    expect(a.calls.filter((c) => c.phase === "create")).toHaveLength(1)
    // The same project file, other lines: not carried on.
    await store.put({ ...kept, fileId: "f1" })
    const b = makeServer()
    await uploadCellAudioMultipart({ ...baseArgs(file), fetchFn: b.fetchFn, resumeStore: store, resumeTag: "lines-b" })
    expect(b.calls.filter((c) => c.phase === "create")).toHaveLength(1)
    // The same file and lines: carried on.
    await store.put({ ...kept, fileId: "f1" })
    const c = makeServer()
    await uploadCellAudioMultipart({ ...baseArgs(file), fetchFn: c.fetchFn, resumeStore: store, resumeTag: "lines-a" })
    expect(c.calls.filter((x) => x.phase === "create")).toHaveLength(0)
    expect(c.calls.filter((x) => x.phase === "part").map((x) => x.partNumber)).toEqual(["2", "3"])
  })

  it("a kept upload is keyed on the project and the picked file, not the project file", () => {
    const picked = { name: "Episode 1.mp4", size: 10, lastModified: 5 }
    expect(uploadResumeKey("p1", picked)).toBe(uploadResumeKey("p1", { ...picked }))
    expect(uploadResumeKey("p1", picked)).not.toBe(uploadResumeKey("p2", picked))
    expect(uploadResumeKey("p1", picked)).not.toBe(uploadResumeKey("p1", { ...picked, lastModified: 6 }))
  })
})

describe("uploadCellAudioMultipart: the end of a weak-network upload (review)", () => {
  it("a complete whose answer was lost, asked again and told the file is already stored, has finished", async () => {
    const inner = makeServer()
    let completes = 0
    const fetchFn = (async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      if (url.searchParams.get("multipart") === "complete") {
        completes += 1
        // The server joined the parts; the answer never came back.
        if (completes === 1) throw new TypeError("Failed to fetch")
        return new Response("audio already stored under this id", { status: 409 })
      }
      return (inner.fetchFn as unknown as typeof fetch)(input, init)
    }) as unknown as typeof fetch
    const result = await uploadCellAudioMultipart({ ...baseArgs(tenBytes()), fetchFn, waitForConnection: async () => {} })
    expect(result.sizeBytes).toBe(10)
    expect(completes).toBe(2)
    expect(inner.calls.some((c) => c.phase === "abort")).toBe(false)
  })

  it("a first complete told the name is taken still fails", async () => {
    const inner = makeServer()
    const fetchFn = (async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      if (url.searchParams.get("multipart") === "complete") return new Response("audio already stored under this id", { status: 409 })
      return (inner.fetchFn as unknown as typeof fetch)(input, init)
    }) as unknown as typeof fetch
    await expect(uploadCellAudioMultipart({ ...baseArgs(tenBytes()), fetchFn, resumeStore: null })).rejects.toThrow(/409/)
  })

  it("gives up after failing again and again while the browser says it is online", async () => {
    const inner = makeServer()
    let tries = 0
    const fetchFn = (async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      // An error page without CORS headers fails like a dropped connection.
      if (url.searchParams.get("multipart") === "part") {
        tries += 1
        throw new TypeError("Failed to fetch")
      }
      return (inner.fetchFn as unknown as typeof fetch)(input, init)
    }) as unknown as typeof fetch
    await expect(uploadCellAudioMultipart({ ...baseArgs(tenBytes()), fetchFn, waitForConnection: async () => {}, resumeStore: null })).rejects.toThrow(/Failed to fetch/)
    expect(tries).toBe(MAX_ONLINE_NETWORK_TRIES)
    expect(inner.calls.some((c) => c.phase === "abort")).toBe(true)
  })

  it("with the browser offline, it says it is waiting at once, waits, and sends the part again when back", async () => {
    const inner = makeServer()
    let online = true
    vi.spyOn(globalThis.navigator, "onLine", "get").mockImplementation(() => online)
    let part2 = 0
    const fetchFn = (async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      if (url.searchParams.get("multipart") === "part" && url.searchParams.get("partNumber") === "2") {
        part2 += 1
        if (part2 === 1) {
          online = false
          throw new TypeError("Failed to fetch")
        }
      }
      return (inner.fetchFn as unknown as typeof fetch)(input, init)
    }) as unknown as typeof fetch
    const seen: boolean[] = []
    let waitedWhileShown = false
    const result = await uploadCellAudioMultipart({
      ...baseArgs(tenBytes()),
      fetchFn,
      resumeStore: null,
      onProgress: (p) => seen.push(p.waiting),
      waitForConnection: async () => { waitedWhileShown = seen.at(-1) === true; online = true },
    })
    expect(result.sizeBytes).toBe(10)
    expect(waitedWhileShown).toBe(true)
    expect(part2).toBe(2)
    expect(seen.at(-1)).toBe(false)
    vi.restoreAllMocks()
  })

  it("the amount sent never goes back when a part is sent again", async () => {
    const inner = makeServer()
    let dropped = false
    const fetchFn = (async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      if (url.searchParams.get("multipart") === "part" && url.searchParams.get("partNumber") === "2" && !dropped) {
        dropped = true
        throw new TypeError("Failed to fetch")
      }
      return (inner.fetchFn as unknown as typeof fetch)(input, init)
    }) as unknown as typeof fetch
    const sent: number[] = []
    await uploadCellAudioMultipart({ ...baseArgs(tenBytes()), fetchFn, waitForConnection: async () => {}, onProgress: (p) => sent.push(p.sentBytes) })
    for (let i = 1; i < sent.length; i++) expect(sent[i]).toBeGreaterThanOrEqual(sent[i - 1]!)
    expect(sent.at(-1)).toBe(10)
  })
})
