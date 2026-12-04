// AQU-2835: the device caches' stand-in for OPFS where the page can't write
// OPFS files. Safari below 26 has `navigator.storage.getDirectory()` but no
// `FileSystemFileHandle.createWritable()` (only the worker-only sync handle),
// so every OPFS write there failed quietly and the audio cache held nothing:
// each replay, measure, Station open and transcription downloaded again.
//
// The same small fs as opfs-fs.ts (the part the caches use), over one
// IndexedDB store: one record per file, keyed by its path, the bytes kept as
// an ArrayBuffer (not a Blob: Blobs in IndexedDB have failed on some Safari
// builds, and the egress cache made the same choice). The caches
// above it keep their own index, budget and eviction, so the rules are the
// same whichever store holds the bytes.

import type { OpfsFs } from "./opfs-fs"

/** The one database every fallback fs shares; sign-out deletes it whole. */
export const IDB_FS_DB_NAME = "aquilla-device-files"
const STORE = "files"

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("indexedDB unavailable"))
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(IDB_FS_DB_NAME, 1)
      req.onerror = () => reject(req.error ?? new Error("IDB open failed"))
      req.onsuccess = () => {
        const db = req.result
        // Another tab deleting the database (sign-out) closes this handle.
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        resolve(db)
      }
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE)
      }
    })
    dbPromise.catch(() => {
      dbPromise = null
    })
  }
  return dbPromise
}

function posixError(code: string, message: string): Error & { code: string; errno: number } {
  const e = new Error(`${code}: ${message}`) as Error & { code: string; errno: number }
  e.code = code
  e.errno = -1
  return e
}

function normalize(path: string): string {
  const out: string[] = []
  for (const seg of path.split("/")) {
    if (!seg || seg === ".") continue
    if (seg === "..") out.pop()
    else out.push(seg)
  }
  return "/" + out.join("/")
}

async function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const req = op(tx.objectStore(STORE))
    let result: T
    req.onsuccess = () => {
      result = req.result as T
    }
    tx.oncomplete = () => resolve(result)
    tx.onerror = () => reject(posixError("EIO", String(tx.error?.message ?? req.error?.message ?? "IndexedDB failed")))
    tx.onabort = () => {
      const name = tx.error?.name ?? ""
      reject(posixError(name === "QuotaExceededError" ? "ENOSPC" : "EIO", String(tx.error?.message ?? "IndexedDB aborted")))
    }
  })
}

const keysUnder = async (dir: string): Promise<string[]> => {
  const prefix = dir === "/" ? "/" : `${dir}/`
  // Every key that starts with the prefix: [prefix, prefix + U+FFFF).
  const range = IDBKeyRange.bound(prefix, `${prefix}￿`)
  return run<string[]>("readonly", (s) => s.getAllKeys(range) as IDBRequest)
}

function stats(type: "file" | "dir", size: number) {
  return {
    type,
    size,
    mode: type === "file" ? 0o100644 : 0o040755,
    ino: 0,
    mtimeMs: 0,
    ctimeMs: 0,
    uid: 1,
    gid: 1,
    dev: 1,
    isFile: () => type === "file",
    isDirectory: () => type === "dir",
    isSymbolicLink: () => false,
  }
}

type Stored = ArrayBuffer | Uint8Array | Blob

async function bytesOf(value: Stored): Promise<Uint8Array> {
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (value instanceof Uint8Array) return value
  const blob = value
  if (typeof blob.arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer())
  // Safari 13 and older: no Blob.arrayBuffer.
  return new Promise<Uint8Array>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer))
    r.onerror = () => reject(r.error ?? new Error("read failed"))
    r.readAsArrayBuffer(blob)
  })
}

/** An OpfsFs over IndexedDB. Directories are implied by the paths under them. */
export function createIdbFs(): OpfsFs {
  const notSupported = async (): Promise<never> => {
    throw posixError("ENOTSUP", "symlinks not supported")
  }
  const fs: OpfsFs = {
    promises: {
      async readFile(path, opts) {
        const value = await run<Stored | undefined>("readonly", (s) => s.get(normalize(path)))
        if (value == null) throw posixError("ENOENT", `no such file: ${path}`)
        const bytes = await bytesOf(value)
        return opts?.encoding === "utf8" ? new TextDecoder().decode(bytes) : bytes
      },
      async writeFile(path, data) {
        const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data)
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        await run("readwrite", (s) => s.put(copy, normalize(path)))
      },
      async unlink(path) {
        await run("readwrite", (s) => s.delete(normalize(path)))
      },
      async mkdir() {
        // Directories need no record of their own.
      },
      async rmdir(path) {
        const dir = normalize(path)
        await run("readwrite", (s) => s.delete(IDBKeyRange.bound(`${dir}/`, `${dir}/￿`)))
      },
      async readdir(path) {
        const dir = normalize(path)
        const prefix = dir === "/" ? "/" : `${dir}/`
        const names = new Set<string>()
        for (const k of await keysUnder(dir)) names.add(k.slice(prefix.length).split("/")[0]!)
        return [...names]
      },
      async stat(path) {
        const p = normalize(path)
        const value = await run<Stored | undefined>("readonly", (s) => s.get(p))
        if (value != null) return stats("file", value instanceof Blob ? value.size : value.byteLength)
        if (p === "/" || (await keysUnder(p)).length > 0) return stats("dir", 0)
        throw posixError("ENOENT", `no such file or directory: ${path}`)
      },
      async lstat(path) {
        return fs.promises.stat(path)
      },
      readlink: notSupported,
      symlink: notSupported,
    },
  }
  return fs
}

/** True when an IndexedDB database can be opened here. */
export async function idbFsAvailable(): Promise<boolean> {
  try {
    await openDb()
    return true
  } catch {
    return false
  }
}

/** Sign-out: delete every file the fallback holds. `strict` rejects when the
 *  delete fails (the same contract as the OPFS purges). */
export async function purgeIdbFs(options: { strict?: boolean } = {}): Promise<void> {
  if (typeof indexedDB === "undefined") return
  try {
    if (dbPromise) {
      try {
        ;(await dbPromise).close()
      } catch {
        /* never opened */
      }
      dbPromise = null
    }
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(IDB_FS_DB_NAME)
      req.onsuccess = () => resolve()
      req.onerror = () => (options.strict ? reject(req.error ?? new Error("device files delete failed")) : resolve())
      // `blocked` still deletes once the other tabs let go.
      req.onblocked = () => resolve()
    })
  } catch (error) {
    if (options.strict) throw error
  }
}
