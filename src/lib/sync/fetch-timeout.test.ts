import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fetchWithTimeout, isNetworkFailure, RequestTimeoutError } from "./fetch-timeout"
import { resetUploadSpeedForTests, slowUploadSeen } from "@/lib/net/upload-speed"

/** A fetch that answers with `respond()` unless its signal aborts first. */
function fakeFetch(respond: (call: number) => Promise<Response> | Response) {
  let call = 0
  return vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
    const n = call++
    return new Promise<Response>((resolve, reject) => {
      const signal = init?.signal
      const onAbort = () => reject(new DOMException("The operation was aborted.", "AbortError"))
      if (signal?.aborted) return onAbort()
      signal?.addEventListener("abort", onAbort)
      Promise.resolve(respond(n)).then(resolve, reject)
    })
  }) as unknown as typeof fetch & { mock: { calls: unknown[] } }
}

/** A body that sends one chunk every `everyMs`, `count` times, then ends; or stops after `count` when `hang`. */
function tricklingBody(everyMs: number, count: number, hang = false): ReadableStream<Uint8Array> {
  let sent = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (sent >= count) {
        if (hang) return new Promise<void>(() => {})
        controller.close()
        return
      }
      await new Promise((r) => setTimeout(r, everyMs))
      sent += 1
      controller.enqueue(new Uint8Array([sent]))
    },
  })
}

const never = () => new Promise<Response>(() => {})

/** Read a body to its end through its stream (the test DOM rewraps errors
 *  from `arrayBuffer()`; a browser passes the stream's own error on). */
async function readAll(res: Response): Promise<number[]> {
  const reader = res.body!.getReader()
  const out: number[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return out
    out.push(...value)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe("fetchWithTimeout (AQU-2836)", () => {
  it("as a number it is the old fixed limit, with the old message", async () => {
    const fetchFn = fakeFetch(never)
    const p = fetchWithTimeout("/x", {}, { totalMs: 15_000, fetchFn })
    const seen = expect(p).rejects.toThrow("Request timed out after 15s — server may be unreachable")
    await vi.advanceTimersByTimeAsync(15_000)
    await seen
  })

  it("a stall timeout gives up when nothing has come back for that long", async () => {
    const fetchFn = fakeFetch(never)
    const p = fetchWithTimeout("/x", {}, { stallMs: 5_000, totalMs: 600_000, fetchFn })
    const seen = expect(p).rejects.toMatchObject({ name: "RequestTimeoutError", kind: "stall" })
    await vi.advanceTimersByTimeAsync(5_000)
    await seen
  })

  it("an answer that keeps moving is never cut off by the stall clock", async () => {
    const fetchFn = fakeFetch(() => new Response(tricklingBody(4_000, 10)))
    const res = await fetchWithTimeout("/x", {}, { stallMs: 5_000, totalMs: 600_000, fetchFn })
    const read = readAll(res)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(await read).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it("an answer that stops part way fails as stalled while it is read", async () => {
    const fetchFn = fakeFetch(() => new Response(tricklingBody(1_000, 2, true)))
    const res = await fetchWithTimeout("/x", {}, { stallMs: 5_000, totalMs: 600_000, fetchFn })
    const seen = expect(readAll(res)).rejects.toBeInstanceOf(RequestTimeoutError)
    await vi.advanceTimersByTimeAsync(10_000)
    await seen
  })

  it("the total cap still ends a request that trickles forever", async () => {
    const fetchFn = fakeFetch(() => new Response(tricklingBody(1_000, 1_000)))
    const res = await fetchWithTimeout("/x", {}, { stallMs: 5_000, totalMs: 20_000, fetchFn })
    const seen = expect(readAll(res)).rejects.toMatchObject({ kind: "total" })
    await vi.advanceTimersByTimeAsync(21_000)
    await seen
  })

  it("retries a dropped connection and a busy server after the given waits", async () => {
    const fetchFn = fakeFetch((n) => {
      if (n === 0) throw new TypeError("Failed to fetch")
      if (n === 1) return new Response("busy", { status: 503 })
      return new Response("ok")
    })
    const p = fetchWithTimeout("/x", {}, { retryDelaysMs: [1_000, 3_000], fetchFn })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(await (await p).text()).toBe("ok")
    expect(fetchFn.mock.calls.length).toBe(3)
  })

  it("does not retry without retry waits (a request not safe to send twice)", async () => {
    const fetchFn = fakeFetch(() => {
      throw new TypeError("Failed to fetch")
    })
    await expect(fetchWithTimeout("/x", { method: "POST", body: "a" }, { fetchFn })).rejects.toThrow("Failed to fetch")
    expect(fetchFn.mock.calls.length).toBe(1)
  })

  it("the caller's own Cancel is an abort, not a timeout, and is not retried", async () => {
    const fetchFn = fakeFetch(never)
    const controller = new AbortController()
    const p = fetchWithTimeout("/x", { signal: controller.signal }, { stallMs: 5_000, retryDelaysMs: [1_000], fetchFn })
    const seen = expect(p).rejects.toMatchObject({ name: "AbortError" })
    controller.abort()
    await seen
    expect(fetchFn.mock.calls.length).toBe(1)
  })

  it("names network failures, not server refusals", () => {
    expect(isNetworkFailure(new TypeError("Load failed"))).toBe(true)
    expect(isNetworkFailure(new RequestTimeoutError("stall", 5_000))).toBe(true)
    expect(isNetworkFailure(new Error("audio upload failed (403): no"))).toBe(false)
  })
})

/** An XHR stand-in: the upload takes `uploadMs` (one progress event halfway,
 *  one at the end), then the server answers after `serverMs`. */
function fakeXhr(uploadMs: number, serverMs: number) {
  return class {
    status = 0
    statusText = ""
    response: Blob | null = null
    responseType = ""
    upload: { onprogress: ((e: ProgressEvent) => void) | null; onload: ((e: ProgressEvent) => void) | null } = {
      onprogress: null,
      onload: null,
    }
    onprogress: (() => void) | null = null
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    onabort: (() => void) | null = null
    open() {}
    setRequestHeader() {}
    getAllResponseHeaders() {
      return ""
    }
    abort() {
      this.onabort?.()
    }
    send(body: Blob) {
      const total = body.size
      const ev = (loaded: number) => ({ loaded, total }) as ProgressEvent
      setTimeout(() => this.upload.onprogress?.(ev(total / 2)), uploadMs / 2)
      setTimeout(() => {
        this.upload.onprogress?.(ev(total))
        this.upload.onload?.(ev(total))
      }, uploadMs)
      setTimeout(() => {
        this.status = 200
        this.statusText = "OK"
        this.response = new Blob(["ok"])
        this.onload?.()
      }, uploadMs + serverMs)
    }
  }
}

describe("fetchWithTimeout: the Save data upload meter (AQU-2836)", () => {
  const MB = 1024 * 1024
  const realXhr = globalThis.XMLHttpRequest
  beforeEach(() => resetUploadSpeedForTests())
  afterEach(() => {
    globalThis.XMLHttpRequest = realXhr
    resetUploadSpeedForTests()
  })

  it("a quick upload with a slow server answer is not a slow link", async () => {
    // 1 MB in 1 s is 8 Mbit/s; the server then takes 30 s to answer.
    globalThis.XMLHttpRequest = fakeXhr(1_000, 30_000) as unknown as typeof XMLHttpRequest
    const p = fetchWithTimeout("/up", { method: "POST", body: new Blob([new Uint8Array(MB)]) }, { stallMs: 60_000, totalMs: 120_000, useXhr: true })
    await vi.advanceTimersByTimeAsync(31_000)
    expect((await p).ok).toBe(true)
    expect(slowUploadSeen()).toBe(false)
  })

  it("a slow upload is a slow link, however fast the server answers", async () => {
    // 1 MB in 20 s is about 0.4 Mbit/s.
    globalThis.XMLHttpRequest = fakeXhr(20_000, 10) as unknown as typeof XMLHttpRequest
    const p = fetchWithTimeout("/up", { method: "POST", body: new Blob([new Uint8Array(MB)]) }, { stallMs: 60_000, totalMs: 120_000, useXhr: true })
    await vi.advanceTimersByTimeAsync(21_000)
    expect((await p).ok).toBe(true)
    expect(slowUploadSeen()).toBe(true)
  })

  it("an upload with no progress events (plain fetch) is not measured", async () => {
    const fetchFn = fakeFetch(() => new Promise((r) => setTimeout(() => r(new Response("ok")), 30_000)))
    const p = fetchWithTimeout("/up", { method: "POST", body: new Blob([new Uint8Array(MB)]) }, { totalMs: 120_000, fetchFn })
    await vi.advanceTimersByTimeAsync(31_000)
    expect((await p).ok).toBe(true)
    expect(slowUploadSeen()).toBe(false)
  })
})

describe("fetchWithTimeout: the server's work after an upload (answerMs)", () => {
  const realXhr = globalThis.XMLHttpRequest
  afterEach(() => {
    globalThis.XMLHttpRequest = realXhr
  })

  it("without it, an answer slower than the stall limit after the upload is a stall", async () => {
    globalThis.XMLHttpRequest = fakeXhr(1_000, 40_000) as unknown as typeof XMLHttpRequest
    const p = fetchWithTimeout("/up", { method: "POST", body: new Blob([new Uint8Array(1024)]) }, { stallMs: 30_000, totalMs: 600_000, useXhr: true })
    const r = expect(p).rejects.toMatchObject({ name: "RequestTimeoutError", kind: "stall" })
    await vi.advanceTimersByTimeAsync(31_100)
    await r
  })

  it("with it, a server that reads what it was sent for longer than the stall limit is waited for", async () => {
    globalThis.XMLHttpRequest = fakeXhr(1_000, 40_000) as unknown as typeof XMLHttpRequest
    const p = fetchWithTimeout("/up", { method: "POST", body: new Blob([new Uint8Array(1024)]) }, { stallMs: 30_000, totalMs: 600_000, answerMs: 600_000, useXhr: true })
    await vi.advanceTimersByTimeAsync(41_100)
    expect((await p).ok).toBe(true)
  })
})
