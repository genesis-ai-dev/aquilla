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
//
// A file larger than CHUNK_BYTES is kept in CHUNK_BYTES pieces (its own
// record then only says how big it is), so a byte range of it (`readRange`:
// a few seconds of a half-hour chapter WAV) reads just the pieces it needs,
// as OPFS reads part of a file. Before this, every window of a long take
// copied the whole file (60-350 MB) out of IndexedDB, every 8 seconds, on the
// iPads that can least afford it. A file written whole before this change is
// rewritten in pieces the first time a range of it is read.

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

/** The size of each piece of a large file. */
const CHUNK_BYTES_DEFAULT = 1024 * 1024
let CHUNK_BYTES = CHUNK_BYTES_DEFAULT

/** @internal — tests: small pieces (the fake IndexedDB copies bytes slowly). */
export function __setIdbChunkBytesForTests(n: number | null): void {
  CHUNK_BYTES = n ?? CHUNK_BYTES_DEFAULT
}

/** A large file's own record: its pieces are under `chunkKey(path, i)`. */
interface ChunkedFile {
  chunked: true
  size: number
}

function isChunked(value: unknown): value is ChunkedFile {
  return typeof value === "object" && value != null && (value as { chunked?: unknown }).chunked === true
}

/** A piece's key: sorts straight after its file's own key, never listed. */
function chunkKey(path: string, i: number): string {
  return `${path}\u0000${String(i).padStart(7, "0")}`
}

function chunksOf(path: string): IDBKeyRange {
  return IDBKeyRange.bound(`${path}\u0000`, `${path}\u0000\uffff`)
}

/** Put `bytes` at `path` in `store` (inside a readwrite transaction): whole
 *  when small, in pieces when large; an older copy's pieces go first. */
function putFile(store: IDBObjectStore, path: string, bytes: Uint8Array): void {
  store.delete(chunksOf(path))
  if (bytes.byteLength <= CHUNK_BYTES) {
    store.put(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), path)
    return
  }
  for (let i = 0, at = 0; at < bytes.byteLength; i++, at += CHUNK_BYTES) {
    const end = Math.min(at + CHUNK_BYTES, bytes.byteLength)
    store.put(bytes.buffer.slice(bytes.byteOffset + at, bytes.byteOffset + end), chunkKey(path, i))
  }
  const own: ChunkedFile = { chunked: true, size: bytes.byteLength }
  store.put(own, path)
}

/** Run several requests in one transaction; resolves when it commits. */
async function runTx(mode: IDBTransactionMode, op: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    op(tx.objectStore(STORE))
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(posixError("EIO", String(tx.error?.message ?? "IndexedDB failed")))
    tx.onabort = () => {
      const name = tx.error?.name ?? ""
      reject(posixError(name === "QuotaExceededError" ? "ENOSPC" : "EIO", String(tx.error?.message ?? "IndexedDB aborted")))
    }
  })
}

/** Join pieces `[first, ...]` (each CHUNK_BYTES but the last) and cut [start, end). */
function joinPieces(pieces: Stored[], firstIndex: number, start: number, end: number): Uint8Array {
  const out = new Uint8Array(Math.max(0, end - start))
  for (let k = 0; k < pieces.length; k++) {
    const piece = pieces[k]!
    const bytes = piece instanceof ArrayBuffer ? new Uint8Array(piece) : piece instanceof Uint8Array ? piece : null
    if (!bytes) throw posixError("EIO", "unexpected piece")
    const pieceStart = (firstIndex + k) * CHUNK_BYTES
    const from = Math.max(start, pieceStart)
    const to = Math.min(end, pieceStart + bytes.byteLength)
    if (to > from) out.set(bytes.subarray(from - pieceStart, to - pieceStart), from - start)
  }
  return out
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
  const keys = await run<string[]>("readonly", (s) => s.getAllKeys(range) as IDBRequest)
  return keys.filter((k) => !k.includes("\u0000")) // a large file's pieces are not files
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
        const p = normalize(path)
        let value: Stored | ChunkedFile | undefined
        let pieces: Stored[] = []
        await runTx("readonly", (s) => {
          const own = s.get(p)
          own.onsuccess = () => {
            value = own.result as Stored | ChunkedFile | undefined
            if (!isChunked(value)) return
            const all = s.getAll(chunksOf(p))
            all.onsuccess = () => { pieces = all.result as Stored[] }
          }
        })
        if (value == null) throw posixError("ENOENT", `no such file: ${path}`)
        let bytes: Uint8Array
        if (isChunked(value)) {
          // Pieces missing (a write cut short): no file, not a wrong one.
          if (pieces.length !== Math.ceil(value.size / CHUNK_BYTES)) throw posixError("ENOENT", `incomplete file: ${path}`)
          bytes = joinPieces(pieces, 0, 0, value.size)
        } else {
          bytes = await bytesOf(value)
        }
        return opts?.encoding === "utf8" ? new TextDecoder().decode(bytes) : bytes
      },
      async writeFile(path, data) {
        const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data)
        const p = normalize(path)
        await runTx("readwrite", (s) => putFile(s, p, bytes))
      },
      async readRange(path, start, end) {
        const p = normalize(path)
        let value: Stored | ChunkedFile | undefined
        let pieces: Stored[] = []
        let first = 0
        await runTx("readonly", (s) => {
          const own = s.get(p)
          own.onsuccess = () => {
            value = own.result as Stored | ChunkedFile | undefined
            if (!isChunked(value)) return
            const to = Math.min(end, value.size)
            if (start >= to) return
            first = Math.floor(start / CHUNK_BYTES)
            const last = Math.floor((to - 1) / CHUNK_BYTES)
            const some = s.getAll(IDBKeyRange.bound(chunkKey(p, first), chunkKey(p, last)))
            some.onsuccess = () => { pieces = some.result as Stored[] }
          }
        })
        if (value == null) throw posixError("ENOENT", `no such file: ${path}`)
        if (isChunked(value)) {
          const to = Math.min(end, value.size)
          if (start >= to) return new Uint8Array(0)
          const want = Math.floor((to - 1) / CHUNK_BYTES) - Math.floor(start / CHUNK_BYTES) + 1
          if (pieces.length !== want) throw posixError("ENOENT", `incomplete file: ${path}`)
          return joinPieces(pieces, first, start, to)
        }
        // Kept whole: small, or written before files were kept in pieces.
        const bytes = await bytesOf(value)
        if (bytes.byteLength > CHUNK_BYTES) {
          // Once: rewritten in pieces, so the next range reads only its own.
          void runTx("readwrite", (s) => {
            const again = s.get(p)
            // Only if it is still that whole file (not deleted or replaced meanwhile).
            again.onsuccess = () => {
              const now = again.result as Stored | ChunkedFile | undefined
              if (now != null && !isChunked(now) && !(now instanceof Blob) && now.byteLength === bytes.byteLength) putFile(s, p, bytes)
            }
          }).catch(() => { /* stays whole; still readable */ })
        }
        return bytes.slice(start, Math.min(end, bytes.byteLength))
      },
      async unlink(path) {
        const p = normalize(path)
        await runTx("readwrite", (s) => {
          s.delete(p)
          s.delete(chunksOf(p))
        })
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
        const value = await run<Stored | ChunkedFile | undefined>("readonly", (s) => s.get(p))
        if (isChunked(value)) return stats("file", value.size)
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
