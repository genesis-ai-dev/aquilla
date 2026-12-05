// AQU-2835: the device caches on Safari below 26 (OPFS opens, but the page
// can't write it) keep their files in IndexedDB, with the same rules.
import "fake-indexeddb/auto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryDirectoryHandle, MemoryFileHandle } from "./__test__/mem-fs-handles"
import { openDeviceFs } from "./device-fs"
import { IDB_FS_DB_NAME, __setIdbChunkBytesForTests, createIdbFs, purgeIdbFs } from "./idb-fs"
import { opfsCanWriteFromPage, createOpfsFs } from "./opfs-fs"
import {
  __setBudgetForTests,
  __flushAudioCacheForTests,
  __setRootForTests,
  audioCacheGet,
  audioCacheGetRange,
  audioCacheHas,
  audioCachePut,
  audioCachePutBlob,
  audioCacheUsage,
} from "@/lib/audio/bytes-cache"
import { __resetOpfsAvailabilityForTests, isOpfsAvailable } from "@/lib/storage/opfs-availability"

/** A directory whose file handles are Safari 15–25's: no createWritable. */
class OldSafariDirectory extends MemoryDirectoryHandle {
  override async getFileHandle(name: string, opts?: { create?: boolean }): Promise<MemoryFileHandle> {
    const h = await super.getFileHandle(name, opts)
    return Object.assign(Object.create(Object.getPrototypeOf(h) as object) as MemoryFileHandle, h, { createWritable: undefined })
  }
}

const dir = (h: MemoryDirectoryHandle) => h as unknown as FileSystemDirectoryHandle

beforeEach(() => __resetOpfsAvailabilityForTests())
afterEach(async () => {
  __setRootForTests(null)
  __setBudgetForTests(null)
  await purgeIdbFs()
})

describe("the createWritable feature test", () => {
  it("is true where file handles can be written from the page", async () => {
    expect(await opfsCanWriteFromPage(dir(new MemoryDirectoryHandle("root")))).toBe(true)
  })

  it("is false on Safari below 26 (getDirectory works, createWritable is missing), and leaves no probe file", async () => {
    const root = new OldSafariDirectory("root")
    expect(await opfsCanWriteFromPage(dir(root))).toBe(false)
    await expect(root.getFileHandle(".aq-write-probe")).rejects.toThrow()
  })

  it("an OPFS write there fails plainly, not with a TypeError", async () => {
    const fs = createOpfsFs(dir(new OldSafariDirectory("root")))
    await expect(fs.promises.writeFile("/b.bin", new Uint8Array([1]))).rejects.toMatchObject({ code: "ENOTSUP" })
  })
})

describe("openDeviceFs", () => {
  it("uses OPFS when the page can write it", async () => {
    const opened = await openDeviceFs({ getDirectory: async () => dir(new MemoryDirectoryHandle("root")) })
    expect(opened?.kind).toBe("opfs")
  })

  it("FALLBACK: uses IndexedDB when OPFS can't be written from the page", async () => {
    const opened = await openDeviceFs({ getDirectory: async () => dir(new OldSafariDirectory("root")) })
    expect(opened?.kind).toBe("idb")
    expect(isOpfsAvailable()).toBe(true)
  })

  it("FALLBACK: no cache when IndexedDB won't open either", async () => {
    const opened = await openDeviceFs({ getDirectory: async () => dir(new OldSafariDirectory("root")), idbAvailable: async () => false })
    expect(opened).toBeNull()
  })

  it("private browsing (getDirectory throws) stays as before: no cache, and the notice shows", async () => {
    const opened = await openDeviceFs({ getDirectory: async () => { throw new DOMException("no", "UnknownError") } })
    expect(opened).toBeNull()
    expect(isOpfsAvailable()).toBe(false)
  })
})

describe("the audio cache over IndexedDB", () => {
  beforeEach(() => __setRootForTests(createIdbFs()))

  it("round-trips bytes and knows what it holds", async () => {
    await audioCachePut("take-1", "webm", new Uint8Array([1, 2, 3]))
    expect(Array.from((await audioCacheGet("take-1", "webm"))!)).toEqual([1, 2, 3])
    expect(await audioCacheHas("take-1", "webm")).toBe(true)
    expect(await audioCacheGet("take-2", "webm")).toBeNull()
  })

  it("keeps the same size budget, evicting the oldest first", async () => {
    __setBudgetForTests(10)
    await audioCachePut("old", "wav", new Uint8Array(6))
    await audioCachePut("new", "wav", new Uint8Array(6))
    expect(await audioCacheGet("old", "wav")).toBeNull()
    expect(await audioCacheGet("new", "wav")).not.toBeNull()
    expect(await audioCacheUsage()).toBe(6)
  })

  it("a Station draft's inserted file survives a reload (a fresh index over the same store)", async () => {
    await audioCachePutBlob("station-insert-abc", "mp3", new Blob([new Uint8Array([7, 8, 9])]))
    // A reload: a new fs over the same database, no in-memory index.
    __setRootForTests(createIdbFs())
    expect(Array.from((await audioCacheGet("station-insert-abc", "mp3"))!)).toEqual([7, 8, 9])
  })

  it("sign-out's purge leaves nothing behind", async () => {
    await audioCachePut("take-1", "webm", new Uint8Array([1]))
    await purgeIdbFs({ strict: true })
    __setRootForTests(createIdbFs())
    expect(await audioCacheGet("take-1", "webm")).toBeNull()
  })
})

describe("the IndexedDB fs", () => {
  it("lists, stats and removes like a directory tree", async () => {
    const fs = createIdbFs().promises
    await fs.writeFile("/d/aa/x.bin", new Uint8Array([1, 2]))
    await fs.writeFile("/d/bb/y.bin", new Uint8Array([3]))
    expect((await fs.readdir("/d")).sort()).toEqual(["aa", "bb"])
    expect((await fs.stat("/d/aa/x.bin")).size).toBe(2)
    expect((await fs.stat("/d")).isDirectory()).toBe(true)
    await fs.unlink("/d/aa/x.bin")
    await expect(fs.readFile("/d/aa/x.bin")).rejects.toMatchObject({ code: "ENOENT" })
    await fs.rmdir("/d")
    await expect(fs.stat("/d/bb/y.bin")).rejects.toMatchObject({ code: "ENOENT" })
  })
})

/** A file whose byte i is i mod 251 (so any misplaced byte shows). */
function patterned(n: number): Uint8Array {
  const b = new Uint8Array(n)
  for (let i = 0; i < n; i++) b[i] = i % 251
  return b
}

/** Byte-for-byte equal (toEqual on millions of elements is far too slow). */
function expectSame(got: Uint8Array | string | null | undefined, want: Uint8Array): void {
  expect(got).toBeInstanceOf(Uint8Array)
  const g = got as Uint8Array
  expect(g.byteLength).toBe(want.byteLength)
  expect(Buffer.compare(Buffer.from(g.buffer, g.byteOffset, g.byteLength), Buffer.from(want.buffer, want.byteOffset, want.byteLength))).toBe(0)
}

/** Every key in the fallback's one store (pieces included). */
async function rawKeys(): Promise<string[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(IDB_FS_DB_NAME)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    return await new Promise<string[]>((resolve, reject) => {
      const req = db.transaction("files").objectStore("files").getAllKeys()
      req.onsuccess = () => resolve(req.result as string[])
      req.onerror = () => reject(req.error)
    })
  } finally {
    db.close()
  }
}

describe("large files in IndexedDB are kept in pieces (a range reads only its own)", () => {
  // Pieces of 1 KB here (1 MB in the app): the fake IndexedDB copies slowly.
  const CHUNK_BYTES = 1024
  const size = 3 * CHUNK_BYTES + 123
  beforeEach(() => __setIdbChunkBytesForTests(CHUNK_BYTES))
  afterEach(() => __setIdbChunkBytesForTests(null))

  it("a large file round-trips whole, stats its size, and lists as one file", async () => {
    const fs = createIdbFs().promises
    const bytes = patterned(size)
    await fs.writeFile("/d/aa/long.wav", bytes)
    const keys = await rawKeys()
    expect(keys.filter((k) => k.startsWith("/d/aa/long.wav")).length).toBe(1 + 4) // its record + 4 pieces
    expect(await fs.readdir("/d/aa")).toEqual(["long.wav"])
    expect((await fs.stat("/d/aa/long.wav")).size).toBe(size)
    expectSame((await fs.readFile("/d/aa/long.wav")) as Uint8Array, bytes)
  })

  it("a range across pieces is exact; past the end is empty; the end is clamped", async () => {
    const fs = createIdbFs().promises
    const bytes = patterned(size)
    await fs.writeFile("/x.wav", bytes)
    const a = CHUNK_BYTES - 10
    const b = 2 * CHUNK_BYTES + 10
    expectSame(await fs.readRange!("/x.wav", a, b), bytes.slice(a, b))
    expectSame(await fs.readRange!("/x.wav", 0, 64), bytes.slice(0, 64))
    expect((await fs.readRange!("/x.wav", size, size + 10)).byteLength).toBe(0)
    expectSame(await fs.readRange!("/x.wav", size - 5, size + 100), bytes.slice(size - 5))
  })

  it("overwriting a large file with a small one, and unlinking, leave no pieces behind", async () => {
    const fs = createIdbFs().promises
    await fs.writeFile("/y.wav", patterned(size))
    await fs.writeFile("/y.wav", new Uint8Array([9, 9]))
    expect((await rawKeys()).filter((k) => k.startsWith("/y.wav"))).toEqual(["/y.wav"])
    expect(Array.from((await fs.readFile("/y.wav")) as Uint8Array)).toEqual([9, 9])
    await fs.writeFile("/y.wav", patterned(size))
    await fs.unlink("/y.wav")
    expect((await rawKeys()).filter((k) => k.startsWith("/y.wav"))).toEqual([])
  })

  it("a file written whole before pieces existed is read, then rewritten in pieces once", async () => {
    const fs = createIdbFs().promises
    const bytes = patterned(size)
    await fs.writeFile("/made.bin", new Uint8Array([1])) // the database and its store exist
    // The old layout: one record holding the whole file.
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(IDB_FS_DB_NAME)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("files", "readwrite")
        tx.objectStore("files").put(bytes.buffer.slice(0), "/old.wav")
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
    expectSame(await fs.readRange!("/old.wav", 100, 200), bytes.slice(100, 200))
    await vi.waitFor(async () => expect((await rawKeys()).filter((k) => k.startsWith("/old.wav")).length).toBe(5))
    expectSame(await fs.readRange!("/old.wav", 100, 200), bytes.slice(100, 200))
    expectSame((await fs.readFile("/old.wav")) as Uint8Array, bytes)
  })

  it("the audio cache's range read on IndexedDB never reads the whole file, and does not rewrite the index each time", async () => {
    const idb = createIdbFs()
    __setRootForTests(idb)
    const bytes = patterned(size)
    await audioCachePut("chapter", "wav", bytes)
    await audioCachePut("other", "wav", new Uint8Array([1]))
    const readFile = vi.spyOn(idb.promises, "readFile")
    const writeFile = vi.spyOn(idb.promises, "writeFile")
    for (let i = 0; i < 6; i++) {
      const at = i * 500
      const got = await audioCacheGetRange("chapter", "wav", at, at + 300)
      expectSame(got!, bytes.slice(at, at + 300))
      await __flushAudioCacheForTests()
    }
    expect(readFile).not.toHaveBeenCalled()
    // Its recency is noted, but the index file is written at most once for it.
    expect(writeFile.mock.calls.filter(([path]) => path.endsWith("index.json")).length).toBeLessThanOrEqual(1)
    expect(await audioCacheGetRange("chapter", "wav", size, size + 10)).toBeNull()
    expect(await audioCacheGetRange("missing", "wav", 0, 10)).toBeNull()
  })

  it("a range read still counts as use: the take being played is not the one evicted", async () => {
    __setRootForTests(createIdbFs())
    __setBudgetForTests(size + 10)
    await audioCachePut("chapter", "wav", patterned(size))
    await audioCachePut("small", "wav", new Uint8Array(5))
    await audioCacheGetRange("chapter", "wav", 0, 64)
    await audioCachePut("next", "wav", new Uint8Array(6)) // over budget: the oldest goes
    expect(await audioCacheHas("chapter", "wav")).toBe(true)
    expect(await audioCacheHas("small", "wav")).toBe(false)
  })
})
