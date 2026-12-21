// AQU-2835: one take reader — cache, then network, then cache — with an
// optional byte range, and a size-capped fallback when the server ignores it.
import "fake-indexeddb/auto"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { createOpfsFs } from "@/lib/fs/opfs-fs"
import { MemoryDirectoryHandle } from "@/lib/fs/__test__/mem-fs-handles"
import { __flushAudioCacheForTests, __setRootForTests, audioCacheGet, audioCachePut } from "./bytes-cache"
import { getTakeBytes, getTakeRange, parseContentRange, TakeTooLargeError } from "./take-bytes"

const base = { projectId: "p", fileId: "f", audioId: "take-1", ext: "mp3", getSyncToken: async () => "tok" }

function answer(body: Uint8Array, init: ResponseInit = {}): Response {
  return new Response(body as BodyInit, init)
}

beforeEach(() => {
  __setRootForTests(createOpfsFs(new MemoryDirectoryHandle("root") as unknown as FileSystemDirectoryHandle))
})

describe("getTakeBytes", () => {
  it("serves a take on this device without touching the network", async () => {
    await audioCachePut("take-1", "mp3", new Uint8Array([4, 5, 6]))
    const fetchFn = vi.fn<typeof fetch>()
    expect(Array.from(await getTakeBytes({ ...base, fetchFn }))).toEqual([4, 5, 6])
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it("downloads a take that isn't here, and keeps it for next time", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => answer(new Uint8Array([1, 2, 3])))
    expect(Array.from(await getTakeBytes({ ...base, fetchFn }))).toEqual([1, 2, 3])
    await __flushAudioCacheForTests()
    expect(Array.from((await audioCacheGet("take-1", "mp3"))!)).toEqual([1, 2, 3])
    await getTakeBytes({ ...base, fetchFn })
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it("sends the sign-in and no Range for a whole read", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => answer(new Uint8Array([1])))
    await getTakeBytes({ ...base, fetchFn })
    const headers = new Headers(fetchFn.mock.calls[0]![1]!.headers)
    expect(headers.get("Authorization")).toBe("Bearer tok")
    expect(headers.get("Range")).toBeNull()
  })

  it("a deleted take is a 404 the caller can tell apart", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response("gone", { status: 404 }))
    await expect(getTakeBytes({ ...base, fetchFn })).rejects.toMatchObject({ status: 404 })
  })

  it("refuses a download over its size limit", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => answer(new Uint8Array(100)))
    await expect(getTakeBytes({ ...base, fetchFn, maxBytes: 50 })).rejects.toBeInstanceOf(TakeTooLargeError)
  })
})

describe("getTakeRange", () => {
  it("asks for just the range, and says where it sits in the recording", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () =>
      answer(new Uint8Array([9, 9, 9, 9]), { status: 206, headers: { "Content-Range": "bytes 1000-1003/57000000" } }),
    )
    const r = await getTakeRange({ ...base, fetchFn, start: 1000, end: 1004 })
    expect(new Headers(fetchFn.mock.calls[0]![1]!.headers).get("Range")).toBe("bytes=1000-1003")
    expect(r).toMatchObject({ start: 1000, total: 57_000_000, whole: false })
    expect(r.bytes.byteLength).toBe(4)
    // A part is never cached as if it were the recording.
    await __flushAudioCacheForTests()
    expect(await audioCacheGet("take-1", "mp3")).toBeNull()
  })

  it("a recording on this device is served whole from it", async () => {
    await audioCachePut("take-1", "mp3", new Uint8Array(10))
    const fetchFn = vi.fn<typeof fetch>()
    const r = await getTakeRange({ ...base, fetchFn, start: 2, end: 4 })
    expect(r).toMatchObject({ start: 0, total: 10, whole: true })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it("FALLBACK: a 200 (Range ignored) is the whole recording, kept for next time", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => answer(new Uint8Array([1, 2, 3, 4, 5]), { status: 200 }))
    const r = await getTakeRange({ ...base, fetchFn, start: 1, end: 3 })
    expect(r).toMatchObject({ start: 0, total: 5, whole: true })
    await __flushAudioCacheForTests()
    expect((await audioCacheGet("take-1", "mp3"))?.byteLength).toBe(5)
  })

  it("FALLBACK: a 200 bigger than the cap is refused, not downloaded whole", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => answer(new Uint8Array(1000), { status: 200, headers: { "Content-Length": "1000" } }))
    await expect(getTakeRange({ ...base, fetchFn, start: 0, end: 10, maxBytes: 100 })).rejects.toBeInstanceOf(TakeTooLargeError)
  })

  it("a 200 with no length is cut off as it passes the cap", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(40))
        c.close()
      },
    })
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(body, { status: 200 }))
    await expect(getTakeRange({ ...base, fetchFn, start: 0, end: 10, maxBytes: 100 })).rejects.toBeInstanceOf(TakeTooLargeError)
  })
})

describe("parseContentRange", () => {
  it("reads the start and the total", () => {
    expect(parseContentRange("bytes 0-65535/57000000")).toEqual({ start: 0, total: 57_000_000 })
    expect(parseContentRange("bytes 5-9/*")).toEqual({ start: 5, total: null })
    expect(parseContentRange(null)).toBeNull()
  })
})
