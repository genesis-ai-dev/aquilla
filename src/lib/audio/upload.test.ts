// Guard tests for uploadCellAudio's client-side size handling.
//
// WHY: an oversized audio file used to travel all the way to sync-worker and
// die there (worst case as an opaque 500 mid-arrayBuffer). The client must
// never send one blindly.
//
// AQU-1853 changed what "oversized" means. A file over the single-request cap
// (MAX_AUDIO_UPLOAD_BYTES) is no longer refused — it goes to R2 as a multipart
// upload (routing is covered in multipart-upload.test.ts). Only a file past
// the whole-object ceiling (MAX_AUDIO_OBJECT_BYTES) is refused outright, and
// that refusal still has to happen before any network I/O and explain itself
// in plain language.

import { describe, it, expect, vi, afterEach } from "vitest"
import { HOLD_PATIENCE_MS } from "./hold-rules"
import {
  uploadCellAudio,
  probeCellAudioPresent,
  fetchCellAudio,
  fetchCellAudioRange,
  forgetTakeFailures,
  __resetTakeDownloadsForTests,
  MAX_AUDIO_OBJECT_BYTES,
} from "./upload"

afterEach(() => {
  vi.restoreAllMocks()
  __resetTakeDownloadsForTests()
})

// AQU-2501 (browser pass, Nov 12): on a slow link the same take was asked for
// three times at once — playback, the file's warmer and the waveform.
describe("fetchCellAudio: one take downloaded once at a time, whoever asks", () => {
  const args = { projectId: "p1", fileId: "f1", audioId: "a1", ext: "wav", getSyncToken: async () => "tok" }
  /** A response whose body comes when `release` is called. */
  function slowFetch() {
    let release!: () => void
    const signals: (AbortSignal | undefined)[] = []
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      signals.push((init as RequestInit | undefined)?.signal ?? undefined)
      await new Promise<void>((r) => { release = r })
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    })
    return { spy, signals, release: () => release() }
  }

  /** Copies made of a whole download `size` bytes long. */
  function wholeCopies(size: number) {
    const slice = vi.spyOn(Uint8Array.prototype, "slice")
    return () => slice.mock.contexts.filter((c) => (c as Uint8Array).byteLength === size).length
  }

  it("asked for twice at once: one request, and each asker gets its own bytes — the second a copy, the first the bytes themselves", async () => {
    const f = slowFetch()
    const copies = wholeCopies(3)
    const a = fetchCellAudio(args)
    const b = fetchCellAudio(args)
    await new Promise((r) => setTimeout(r, 0))
    f.release()
    const [x, y] = await Promise.all([a, b])
    expect(f.spy).toHaveBeenCalledTimes(1)
    expect([...x]).toEqual([1, 2, 3])
    expect([...y]).toEqual([1, 2, 3])
    expect(x.buffer).not.toBe(y.buffer)
    expect(copies()).toBe(1)
  })

  // (Browser-fix review, finding 2): every whole download in the app goes
  // through here — exports, the offline cache, transcription, the Station —
  // and a 20-minute WAV was held twice over at its peak.
  /** A response of these chunks, its length told by the server (or not). */
  function chunkedFetch(chunks: number[][], told?: number) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          for (const x of chunks) c.enqueue(new Uint8Array(x))
          c.close()
        },
      })
      return new Response(body, { status: 200, headers: told != null ? { "Content-Length": String(told) } : {} })
    })
  }

  it("asked for by one: read into one buffer the length the server gives, and handed over as it is — never copied", async () => {
    chunkedFetch([[1, 2], [3, 4], [5, 6], [7, 8]], 8)
    const copies = wholeCopies(8)
    const x = await fetchCellAudio(args)
    expect([...x]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(x.buffer.byteLength).toBe(8)
    expect(copies()).toBe(0)
  })

  it("…and no chunk is kept once it is read: each is in that buffer as it comes", async () => {
    // Each chunk is wiped as soon as the next is asked for: one kept to be
    // joined at the end would come back wiped.
    const chunks = [[1, 2], [3, 4], [5, 6], [7, 8]].map((x) => new Uint8Array(x))
    let i = 0
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (i > 0) chunks[i - 1].fill(0)
          if (i < chunks.length) c.enqueue(chunks[i++])
          else c.close()
        },
      }, { highWaterMark: 0 })
      return new Response(body, { status: 200, headers: { "Content-Length": "8" } })
    })
    expect([...await fetchCellAudio(args)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it("a body with no length told, or one running past it: its bytes, exactly", async () => {
    chunkedFetch([[1, 2], [3, 4], [5]])
    expect([...await fetchCellAudio(args)]).toEqual([1, 2, 3, 4, 5])
    vi.restoreAllMocks()
    chunkedFetch([[1, 2], [3, 4], [5]], 3)
    expect([...await fetchCellAudio({ ...args, audioId: "a2" })]).toEqual([1, 2, 3, 4, 5])
    vi.restoreAllMocks()
    chunkedFetch([[1, 2], [3]], 8)
    const short = await fetchCellAudio({ ...args, audioId: "a3" })
    expect([...short]).toEqual([1, 2, 3])
    expect(short.buffer.byteLength).toBe(3)
  })

  it("an asker whose wait is already dropped: no request at all", async () => {
    const spy = chunkedFetch([[1]], 1)
    const gone = new AbortController()
    gone.abort()
    await expect(fetchCellAudio({ ...args, signal: gone.signal })).rejects.toThrow("dropped")
    expect(spy).not.toHaveBeenCalled()
  })

  it("one asker dropping its wait leaves the download for the other; when everyone has dropped it, it is dropped", async () => {
    const f = slowFetch()
    const first = new AbortController()
    const a = fetchCellAudio({ ...args, signal: first.signal })
    const second = new AbortController()
    const b = fetchCellAudio({ ...args, signal: second.signal })
    await new Promise((r) => setTimeout(r, 0))
    first.abort()
    await expect(a).rejects.toThrow("dropped")
    expect(f.signals[0]!.aborted).toBe(false)
    second.abort()
    await expect(b).rejects.toThrow("dropped")
    expect(f.signals[0]!.aborted).toBe(true)
  })
})

// AQU-2501 (browser re-check, Nov 12, C): on a slow link a long take's whole
// download (the warmer's and the waveform's) took half the link from the
// windows playback was reading of the same take, which then held for 10 s.
describe("one stream per take: a window read of a take whose whole download is on its way", () => {
  const args = { projectId: "p1", fileId: "f1", audioId: "w1", ext: "wav", getSyncToken: async () => "tok" }
  const file = Uint8Array.from({ length: 1000 }, (_, i) => i % 251)
  /** A server that sends `file` (ranges too) 100 bytes per `step()`; a
   *  range `stalls` matches never sends a byte, and never fails. */
  function server(stalls?: (range: string | null) => boolean) {
    const requests: { range: string | null; sent: number; aborted: boolean }[] = []
    const waiting: { rec: { aborted: boolean }; send: () => void }[] = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const range = ((init?.headers ?? {}) as Record<string, string>).Range ?? null
      const m = range ? /bytes=(\d+)-(\d*)/.exec(range)! : null
      const from = m ? Number(m[1]) : 0
      const to = m && m[2] ? Number(m[2]) : file.length - 1
      const rec = { range, sent: 0, aborted: false }
      requests.push(rec)
      let at = from
      let ctrl!: ReadableStreamDefaultController<Uint8Array>
      const body = new ReadableStream<Uint8Array>({
        start(c) { ctrl = c },
        pull() {
          return new Promise<void>((resolve) => {
            if (stalls?.(range)) return
            waiting.push({ rec, send: () => {
              const n = Math.min(100, to + 1 - at)
              ctrl.enqueue(file.slice(at, at + n))
              at += n
              rec.sent += n
              if (at > to) ctrl.close()
              resolve()
            } })
          })
        },
      }, { highWaterMark: 0 })
      init?.signal?.addEventListener("abort", () => {
        rec.aborted = true
        try { ctrl.error(new DOMException("aborted", "AbortError")) } catch { /* closed */ }
      })
      const headers: Record<string, string> = { "Content-Length": String(to + 1 - from) }
      if (m) headers["Content-Range"] = `bytes ${from}-${to}/${file.length}`
      return new Response(body, { status: m ? 206 : 200, headers })
    })
    const settle = async () => {
      for (let i = 0; i < 6; i++) await (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(0) : new Promise((r) => setTimeout(r, 0)))
    }
    /** Send the next 100 bytes of whatever is being read, `n` times. */
    const step = async (n = 1) => {
      for (let i = 0; i < n; i++) {
        await settle()
        const i = waiting.findIndex((w) => !w.rec.aborted)
        if (i >= 0) waiting.splice(i, 1)[0].send()
      }
      await settle()
    }
    return { requests, step, settle, sent: () => requests.reduce((t, r) => t + r.sent, 0) }
  }

  it("inside what has come: taken from it, with no request", async () => {
    const net = server()
    const whole = fetchCellAudio(args)
    await net.step(3)
    const bytes = await fetchCellAudioRange({ ...args, start: 50, end: 250 })
    expect([...bytes]).toEqual([...file.slice(50, 250)])
    expect(net.requests).toHaveLength(1)
    await net.step(10)
    expect([...await whole]).toEqual([...file])
  })

  it("past what has come: the download stands aside, the window reads only the rest, its bytes join it, and it carries on from there — every byte read once", async () => {
    const net = server()
    const whole = fetchCellAudio(args)
    await net.step(2) // 200 bytes have come
    const window = fetchCellAudioRange({ ...args, start: 100, end: 500 })
    await net.settle()
    expect(net.requests[0].aborted).toBe(true) // stood aside
    expect(net.requests[1].range).toBe("bytes=200-499")
    await net.step(3)
    expect([...await window]).toEqual([...file.slice(100, 500)])
    await net.settle()
    expect(net.requests[2].range).toBe("bytes=500-") // carries on from where its bytes stop
    await net.step(5)
    expect([...await whole]).toEqual([...file])
    expect(net.sent()).toBe(file.length)
    expect(net.requests.map((r) => r.range)).toEqual([null, "bytes=200-499", "bytes=500-"])
  })

  it("a window let go part way: the bytes it read stay with the download, which carries on from them", async () => {
    const net = server()
    const whole = fetchCellAudio(args)
    await net.step(1)
    const drop = new AbortController()
    const window = fetchCellAudioRange({ ...args, start: 0, end: 600, signal: drop.signal })
    await net.step(2) // 300 bytes have come
    drop.abort()
    await expect(window).rejects.toThrow()
    await net.settle()
    expect(net.requests[2].range).toBe("bytes=300-")
    await net.step(7)
    expect([...await whole]).toEqual([...file])
    expect(net.sent()).toBe(file.length)
  })

  // (Re-check review, finding 4): a window read that stalls without failing
  // held the whole download aside — and an export or save waiting on it — for
  // as long as it stalled; while paused nothing let it go.
  it("a window read that has had no bytes for the patience: the download carries on beside it, and an export waiting on it gets the file", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const net = server((range) => range === "bytes=200-499")
      const whole = fetchCellAudio(args)
      await net.step(2)
      const exportWait = fetchCellAudio(args) // an export, joined to the warmer's download
      const window = fetchCellAudioRange({ ...args, start: 100, end: 500 })
      void window.catch(() => {})
      await net.settle()
      expect(net.requests[0].aborted).toBe(true)
      expect(net.requests[1].range).toBe("bytes=200-499")
      await vi.advanceTimersByTimeAsync(HOLD_PATIENCE_MS - 100)
      await net.settle()
      expect(net.requests).toHaveLength(2) // still standing aside: the patience is not out
      await vi.advanceTimersByTimeAsync(200)
      await net.settle()
      expect(net.requests[2]?.range).toBe("bytes=200-") // carries on beside the stalled read
      await net.step(8)
      expect([...await exportWait]).toEqual([...file])
      expect([...await whole]).toEqual([...file])
    } finally {
      vi.useRealTimers()
    }
  })

  it("a window ahead of it (after a seek): read on its own while the download stands aside, then the download carries on", async () => {
    const net = server()
    const whole = fetchCellAudio(args)
    await net.step(1)
    const window = fetchCellAudioRange({ ...args, start: 700, end: 900 })
    await net.settle()
    expect(net.requests[0].aborted).toBe(true)
    expect(net.requests[1].range).toBe("bytes=700-899")
    await net.step(2)
    expect([...await window]).toEqual([...file.slice(700, 900)])
    await net.settle()
    expect(net.requests[2].range).toBe("bytes=100-")
    await net.step(9)
    expect([...await whole]).toEqual([...file])
    // Only one read of the link at a time: never two of this take at once.
    expect(net.requests.filter((r) => !r.aborted).length).toBe(2)
  })
})

// AQU-2501 (browser re-check, Nov 12, D): with the server failing, a take was
// asked for 3-5 times before its line, by the warmer, the waveform and
// playback fetching ahead, one after another.
// (A 500, not a 503: a busy server's 503 is tried again first, WHOLE_TAKE_LIMITS.)
describe("a download that failed is the answer for those who ask after it in the background", () => {
  const args = { projectId: "p1", fileId: "f1", audioId: "x1", ext: "wav", getSyncToken: async () => "tok" }
  it("the warmer and the waveform get the last failure with no request; a line opening asks afresh, and once it comes it is asked as before", async () => {
    const spy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("down", { status: 500 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Length": "3" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Length": "3" } }))
    await expect(fetchCellAudio(args)).rejects.toThrow("500")
    await expect(fetchCellAudio({ ...args, orLastFailure: true })).rejects.toThrow("500")
    await expect(fetchCellAudio({ ...args, orLastFailure: true })).rejects.toThrow("500")
    expect(spy).toHaveBeenCalledTimes(1)
    expect([...await fetchCellAudio(args)]).toEqual([1, 2, 3]) // asked afresh
    expect(spy).toHaveBeenCalledTimes(2)
    expect([...await fetchCellAudio({ ...args, orLastFailure: true })]).toEqual([1, 2, 3])
    expect(spy).toHaveBeenCalledTimes(3)
  })

  // (Re-check review, finding 2): forgotten when playback forgets its own
  // failed reads — every Stop and jump — and when the browser is back online.
  for (const how of ["a Stop or a jump", "the browser back online"] as const) it(`forgotten at ${how}: the next background ask asks the store again`, async () => {
    const spy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("down", { status: 500 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([4, 5]), { status: 200, headers: { "Content-Length": "2" } }))
    await expect(fetchCellAudio(args)).rejects.toThrow("500")
    await expect(fetchCellAudio({ ...args, orLastFailure: true })).rejects.toThrow("500")
    if (how === "a Stop or a jump") forgetTakeFailures()
    else globalThis.dispatchEvent(new Event("online"))
    expect([...await fetchCellAudio({ ...args, orLastFailure: true })]).toEqual([4, 5])
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it("no access token is not a failed download: a background ask with one asks the store", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([6]), { status: 200, headers: { "Content-Length": "1" } }))
    await expect(fetchCellAudio({ ...args, getSyncToken: async () => null })).rejects.toThrow("no sync token")
    expect(spy).not.toHaveBeenCalled()
    expect([...await fetchCellAudio({ ...args, orLastFailure: true })]).toEqual([6])
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it("a wait dropped is not a failure", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_u, init) => {
      await new Promise<void>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
      return new Response("")
    })
    const drop = new AbortController()
    const a = fetchCellAudio({ ...args, signal: drop.signal })
    await new Promise((r) => setTimeout(r, 0))
    drop.abort()
    await expect(a).rejects.toThrow()
    spy.mockResolvedValue(new Response(new Uint8Array([9]), { status: 200, headers: { "Content-Length": "1" } }))
    expect([...await fetchCellAudio({ ...args, orLastFailure: true })]).toEqual([9])
  })
})

describe("probeCellAudioPresent", () => {
  const args = {
    projectId: "p1", fileId: "f1", audioId: "a1", ext: "webm",
    getSyncToken: async () => "tok",
  }

  it("reports 'missing' on a 404 (R2 object gone)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("gone", { status: 404 }))
    expect(await probeCellAudioPresent(args)).toBe("missing")
  })

  it("reports 'present' on a 206 partial (ranged GET honored)", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("x", { status: 206 }))
    expect(await probeCellAudioPresent(args)).toBe("present")
    // Single-byte ranged GET — never pulls the whole object.
    expect(fetchSpy.mock.calls[0][1]).toMatchObject({ headers: { Range: "bytes=0-0" } })
  })

  it("reports 'present' on a 200 (Range ignored by server)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("x", { status: 200 }))
    expect(await probeCellAudioPresent(args)).toBe("present")
  })

  it("reports 'unknown' on a transient 5xx — never a false 'missing'", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("boom", { status: 500 }))
    expect(await probeCellAudioPresent(args)).toBe("unknown")
  })

  it("reports 'unknown' on a network error", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"))
    expect(await probeCellAudioPresent(args)).toBe("unknown")
  })

  it("reports 'unknown' without fetching when there is no token", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    expect(await probeCellAudioPresent({ ...args, getSyncToken: async () => null })).toBe("unknown")
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe("uploadCellAudio size guard", () => {
  it("throws a friendly error before fetching when the blob exceeds the whole-object ceiling", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    const getSyncToken = vi.fn(async () => "tok")
    // A real 2 GB allocation is pointless in a unit test — only `size` is
    // read before the guard fires.
    const blob = { size: MAX_AUDIO_OBJECT_BYTES + 1, type: "video/mp4" } as Blob

    await expect(
      uploadCellAudio({
        projectId: "p1",
        fileId: "f1",
        audioId: "audio-c1-1-abc",
        ext: "mp4",
        blob,
        getSyncToken,
      }),
    ).rejects.toThrow(/is larger than 2 GB, so it can't be imported/)

    // The guard must run before any token fetch or network round-trip.
    expect(getSyncToken).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("proceeds to upload blobs at or under the cap", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" })

    const result = await uploadCellAudio({
      projectId: "p1",
      fileId: "f1",
      audioId: "audio-c1-1-abc",
      ext: "mp3",
      blob,
      getSyncToken: async () => "tok",
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(result.sizeBytes).toBe(3)
    expect(result.url).toBe("frontier-audio://audio-c1-1-abc.mp3")
  })

  it("sends immutable provenance headers for imported media", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    await uploadCellAudio({
      projectId: "p1",
      fileId: "f1",
      audioId: "audio-import",
      ext: "wav",
      blob: new Blob([new Uint8Array([1])], { type: "audio/wav" }),
      artifactId: "01900000-0000-7000-8000-000000000001",
      artifactName: "Interview 1.wav",
      getSyncToken: async () => "tok",
    })

    const [, init] = fetchSpy.mock.calls[0]
    expect(init?.headers).toMatchObject({
      "X-Artifact-Id": "01900000-0000-7000-8000-000000000001",
      "X-Artifact-Name": "Interview%201.wav",
    })
  })

  it("retries the same immutable upload after a dropped response", async () => {
    const fetchFn = vi.fn()
      .mockRejectedValueOnce(new TypeError("network reset"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    const token = vi.fn(async () => "tok")
    const blob = new Blob([new Uint8Array([1, 2])], { type: "audio/wav" })

    await expect(uploadCellAudio({
      projectId: "p1",
      fileId: "f1",
      audioId: "audio-import",
      ext: "wav",
      blob,
      artifactId: "01900000-0000-7000-8000-000000000001",
      getSyncToken: token,
      fetchFn,
      retryDelaysMs: [0, 0],
    })).resolves.toMatchObject({ audioId: "audio-import", ext: "wav", sizeBytes: 2 })

    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(fetchFn.mock.calls[0][1]).toMatchObject({ body: blob })
    expect(fetchFn.mock.calls[1][1]).toMatchObject({ body: blob })
  })
})

// SUB-29: audioId provenance — the seed embedded at build time distinguishes
// the imported source clip (fileId seed) from user takes (cellId seed).
import { audioIdSeededWith, buildAudioId, buildDenoisedAudioId } from "./upload"

describe("audioIdSeededWith", () => {
  const FILE_ID = "0198f2ab-1111-7000-8000-aaaaaaaaaaaa"
  const CELL_ID = "0198f2ab-2222-7000-8000-bbbbbbbbbbbb"

  it("recognizes a freshly built id's seed (and rejects the other id)", () => {
    const takeId = buildAudioId(CELL_ID)
    expect(audioIdSeededWith(takeId, CELL_ID)).toBe(true)
    expect(audioIdSeededWith(takeId, FILE_ID)).toBe(false)
    const sourceId = buildAudioId(FILE_ID)
    expect(audioIdSeededWith(sourceId, FILE_ID)).toBe(true)
    expect(audioIdSeededWith(sourceId, CELL_ID)).toBe(false)
  })

  it("works with an .ext suffix (import stores audioId.ext)", () => {
    expect(audioIdSeededWith(`${buildAudioId(FILE_ID)}.mp3`, FILE_ID)).toBe(true)
  })

  it("works for denoised takes (dn- prefix)", () => {
    expect(audioIdSeededWith(buildDenoisedAudioId(CELL_ID), CELL_ID)).toBe(true)
  })

  it("is false for missing inputs", () => {
    expect(audioIdSeededWith(undefined, CELL_ID)).toBe(false)
    expect(audioIdSeededWith("audio-x-1-2", "")).toBe(false)
  })
})

// AQU-2835 (review): the shared whole download used the request of whoever
// started it. Playback, the warmer and the waveform start a plain one, so
// the Station, transcription or Join joining it lost the 20 s stall limit and
// the retry. Now the limits are the download's own (WHOLE_TAKE_LIMITS).
describe("every whole-take download has the stall limit and the retry, for every asker", () => {
  const args = { projectId: "p1", fileId: "f1", audioId: "j1", ext: "wav", getSyncToken: async () => "tok" }
  const file = Uint8Array.from({ length: 300 }, (_, i) => i % 251)
  afterEach(() => vi.useRealTimers())

  /** A response that sends `bytes` and then nothing more, never ending. */
  function stalledAfter(bytes: Uint8Array, signal: AbortSignal | null | undefined, total: number): Response {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        if (bytes.byteLength) c.enqueue(bytes)
        signal?.addEventListener("abort", () => { try { c.error(new DOMException("aborted", "AbortError")) } catch { /* closed */ } })
      },
    })
    return new Response(body, { status: 200, headers: { "Content-Length": String(total) } })
  }

  it("a connection that stalls before answering is tried again, and a joiner gets the bytes", async () => {
    vi.useFakeTimers()
    let calls = 0
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      calls += 1
      if (calls === 1) {
        // Never answers; ends only when the request is aborted.
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        })
      }
      return Promise.resolve(new Response(file.slice(), { status: 200, headers: { "Content-Length": String(file.length) } }))
    })
    const starter = fetchCellAudio(args) // playback: a plain ask
    const joiner = fetchCellAudio(args) // the Station joins it
    await vi.advanceTimersByTimeAsync(19_000)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000 + 1_000 + 10) // the stall limit, then the retry's wait
    expect(calls).toBe(2)
    expect([...await joiner]).toEqual([...file])
    expect([...await starter]).toEqual([...file])
  })

  it("a dropped connection is tried again, for the joiner too", async () => {
    vi.useFakeTimers()
    let calls = 0
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      calls += 1
      if (calls === 1) throw new TypeError("Failed to fetch")
      return new Response(file.slice(), { status: 200, headers: { "Content-Length": String(file.length) } })
    })
    void fetchCellAudio(args).catch(() => {})
    const joiner = fetchCellAudio(args)
    await vi.advanceTimersByTimeAsync(1_010)
    expect(calls).toBe(2)
    expect([...await joiner]).toEqual([...file])
  })

  it("a body that stops arriving is carried on from its last byte a few times, then fails, for the joiner too — it never hangs", async () => {
    vi.useFakeTimers()
    let calls = 0
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => { calls += 1; return stalledAfter(file.slice(0, 100), init?.signal, file.length) })
    const starter = fetchCellAudio(args)
    const joiner = fetchCellAudio(args)
    const s = expect(starter).rejects.toMatchObject({ name: "RequestTimeoutError", kind: "stall" })
    const j = expect(joiner).rejects.toMatchObject({ name: "RequestTimeoutError", kind: "stall" })
    // 20 s of nothing, then three tries from its last byte (after 1, 4 and 4 s), each 20 s of nothing.
    await vi.advanceTimersByTimeAsync(20_000 + 1_000 + 20_000 + 4_000 + 20_000 + 4_000 + 20_100)
    await s
    await j
    expect(calls).toBe(4)
  })

  it("a body that drops part-way carries on from its last byte (a range), and every byte arrives once", async () => {
    vi.useFakeTimers()
    const ranges: (string | null)[] = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const range = new Headers(init?.headers).get("Range")
      ranges.push(range)
      if (!range) {
        const body = new ReadableStream<Uint8Array>({
          start(c) { c.enqueue(file.slice(0, 120)) },
          pull(c) { c.error(new TypeError("network error")) },
        })
        return new Response(body, { status: 200, headers: { "Content-Length": String(file.length) } })
      }
      const from = Number(/bytes=(\d+)-/.exec(range)![1])
      return new Response(file.slice(from), { status: 206, headers: { "Content-Length": String(file.length - from) } })
    })
    const got = fetchCellAudio(args)
    await vi.advanceTimersByTimeAsync(1_100)
    expect([...await got]).toEqual([...file])
    expect(ranges).toEqual([null, "bytes=120-"])
  })

  it("a body that ends short of its length is carried on from its last byte, never kept short", async () => {
    vi.useFakeTimers()
    const ranges: (string | null)[] = []
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const range = new Headers(init?.headers).get("Range")
      ranges.push(range)
      if (!range) return new Response(file.slice(0, 200), { status: 200, headers: { "Content-Length": String(file.length) } })
      return new Response(file.slice(200), { status: 206, headers: { "Content-Length": String(file.length - 200) } })
    })
    const got = fetchCellAudio(args)
    await vi.advanceTimersByTimeAsync(1_100)
    expect([...await got]).toEqual([...file])
    expect(ranges).toEqual([null, "bytes=200-"])
  })
})

describe("a size limit is checked on the declared length before any room is made", () => {
  it("refuses on Content-Length without allocating a buffer of that size", async () => {
    const huge = 900 * 1024 * 1024
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) { init?.signal?.addEventListener("abort", () => { try { c.error(new DOMException("aborted", "AbortError")) } catch { /* closed */ } }) },
      })
      return new Response(body, { status: 200, headers: { "Content-Length": String(huge) } })
    })
    const made: number[] = []
    const RealU8 = globalThis.Uint8Array
    const spy = vi.spyOn(globalThis, "Uint8Array").mockImplementation(function (this: unknown, ...a: unknown[]) {
      if (typeof a[0] === "number") made.push(a[0])
      return Reflect.construct(RealU8, a, new.target ?? RealU8) as Uint8Array
    } as unknown as () => Uint8Array)
    try {
      await expect(fetchCellAudio({ projectId: "p1", fileId: "f1", audioId: "big", ext: "wav", getSyncToken: async () => "tok", maxBytes: 1024 })).rejects.toThrow()
    } finally {
      spy.mockRestore()
    }
    expect(made.some((n) => n >= huge)).toBe(false)
  })
})
