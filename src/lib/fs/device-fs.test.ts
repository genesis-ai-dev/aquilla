// AQU-2835: the device caches on Safari below 26 (OPFS opens, but the page
// can't write it) keep their files in IndexedDB, with the same rules.
import "fake-indexeddb/auto"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { MemoryDirectoryHandle, MemoryFileHandle } from "./__test__/mem-fs-handles"
import { openDeviceFs } from "./device-fs"
import { createIdbFs, purgeIdbFs } from "./idb-fs"
import { opfsCanWriteFromPage, createOpfsFs } from "./opfs-fs"
import {
  __setBudgetForTests,
  __setRootForTests,
  audioCacheGet,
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
