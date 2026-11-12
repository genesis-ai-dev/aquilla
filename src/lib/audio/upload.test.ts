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
import {
  uploadCellAudio,
  probeCellAudioPresent,
  fetchCellAudio,
  MAX_AUDIO_OBJECT_BYTES,
} from "./upload"

afterEach(() => {
  vi.restoreAllMocks()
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
    ).rejects.toThrow(/2\.0 GB.*limit is 2\.0 GB.*Split the recording/s)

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
