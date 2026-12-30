// AQU-2837: a big upload picks up where it stopped.
//
// A 1.5 GB film on a 5 Mbps hotspot takes about 40 minutes. Its parts go to an
// R2 multipart upload (multipart-upload.ts), and R2 keeps the parts it has
// acknowledged until the upload is completed or aborted (unfinished uploads
// are cleared after 7 days). So what the upload needs to carry on is kept
// here, in IndexedDB: the upload id, the part size, each acknowledged part's
// etag, and the file it came from (name, size, last modified). Picking the
// same file again in the same project finds the record and sends only the
// parts still missing.
//
// The record is keyed on the project and the picked file alone, never on the
// project file it was going into: an import makes a new project file for each
// pick, so a key with that file's id never matched again. The record says
// which project file it was (`fileId`), and an import picking the same file
// carries on into that one (import.ts `createMediaFileCommit`).
//
// The server can't list an upload's parts (the Workers R2 binding has no
// listParts), so this record is the only list there is. A record the server
// no longer knows (a 409 on a part or on complete) is dropped, and the upload
// starts over.
//
// Fallback: where IndexedDB is missing or refuses, nothing is kept and an
// upload that stops starts over, as before.

import { openDB, type DBSchema, type IDBPDatabase } from "idb"

/** Older than this, R2 has likely cleared the parts: start over. */
export const UPLOAD_RESUME_MAX_AGE_MS = 6 * 24 * 60 * 60 * 1000

export interface UploadResumeRecord {
  /** `uploadResumeKey(...)`. */
  key: string
  projectId: string
  /** The project file the upload goes into: a resumed import reuses it. */
  fileId: string
  /** The object's name, kept so the parts land under the same one. */
  audioId: string
  ext: string
  uploadId: string
  partSize: number
  /** Acknowledged parts, 1…n in order. */
  parts: Array<{ partNumber: number; etag: string }>
  name: string
  size: number
  lastModified: number
  savedAt: number
  /** What the caller says the upload is part of (an import's lines); a pick
   *  with a different tag doesn't carry on from this record. */
  tag?: string
}

export interface UploadResumeStore {
  get(key: string): Promise<UploadResumeRecord | null>
  put(record: UploadResumeRecord): Promise<void>
  delete(key: string): Promise<void>
}

/** What a picked file is, as far as resuming goes. */
export interface PickedFileIdentity {
  name: string
  size: number
  lastModified: number
}

/** The picked file, when the blob is one (a File carries name and date). */
export function pickedFileIdentity(blob: Blob): PickedFileIdentity | null {
  const f = blob as Partial<File>
  if (typeof f.name !== "string" || typeof f.lastModified !== "number") return null
  return { name: f.name, size: blob.size, lastModified: f.lastModified }
}

/** The project plus the picked file (name, size, last modified). */
export function uploadResumeKey(projectId: string, file: PickedFileIdentity): string {
  return [projectId, file.name, file.size, file.lastModified].join("\u0000")
}

/** A record the next pick of this file can carry on from. With `tag`, only a
 *  record saved with the same tag. */
export function resumableRecord(rec: UploadResumeRecord | null, now: number, size: number, ext: string, tag?: string): UploadResumeRecord | null {
  if (!rec) return null
  if (now - rec.savedAt > UPLOAD_RESUME_MAX_AGE_MS) return null
  if (rec.size !== size || rec.ext !== ext || !(rec.partSize > 0)) return null
  if (tag !== undefined && rec.tag !== tag) return null
  // Only an unbroken run 1…n can be carried on.
  if (!rec.parts.every((p, i) => p.partNumber === i + 1 && typeof p.etag === "string" && p.etag)) return null
  return rec
}

/**
 * The unfinished upload an earlier pick of this file left in this project, to
 * carry on from; null when there is none to carry on. A record that can't be
 * carried on (too old, a different file, a different tag) is dropped here, so
 * the pick starts over cleanly.
 */
export async function findUploadResume(
  projectId: string,
  file: PickedFileIdentity,
  ext: string,
  opts: { tag?: string; store?: UploadResumeStore | null; now?: number } = {},
): Promise<UploadResumeRecord | null> {
  const store = opts.store === undefined ? idbUploadResumeStore : opts.store
  if (!store) return null
  const key = uploadResumeKey(projectId, file)
  const found = await store.get(key)
  const kept = resumableRecord(found, opts.now ?? Date.now(), file.size, ext, opts.tag)
  if (found && !kept) await store.delete(key)
  return kept
}

/** Drop the record for this pick (its project file is gone): the next pick starts over. */
export async function forgetUploadResume(projectId: string, file: PickedFileIdentity, store: UploadResumeStore | null = idbUploadResumeStore): Promise<void> {
  await store?.delete(uploadResumeKey(projectId, file))
}

interface ResumeDB extends DBSchema {
  uploads: { key: string; value: UploadResumeRecord }
}

const DB_NAME = "aquilla-upload-resume"

// Kept free of DOM-only types: build scripts reach this through the audio
// upload, and they have no IndexedDB.
interface DeleteRequest {
  onsuccess: (() => void) | null
  onerror: (() => void) | null
  onblocked: (() => void) | null
}
const idbFactory = () => (globalThis as { indexedDB?: { deleteDatabase(name: string): DeleteRequest } }).indexedDB
let dbPromise: Promise<IDBPDatabase<ResumeDB>> | null = null

function db(): Promise<IDBPDatabase<ResumeDB>> {
  if (!idbFactory()) return Promise.reject(new Error("indexedDB unavailable"))
  if (!dbPromise) {
    dbPromise = openDB<ResumeDB>(DB_NAME, 1, {
      upgrade(database) {
        database.createObjectStore("uploads", { keyPath: "key" })
      },
      blocking() {
        void dbPromise?.then((d) => d.close())
        dbPromise = null
      },
    })
    dbPromise.catch(() => {
      dbPromise = null
    })
  }
  return dbPromise
}

/** The device's store; every call is best effort. */
export const idbUploadResumeStore: UploadResumeStore = {
  async get(key) {
    try {
      return (await (await db()).get("uploads", key)) ?? null
    } catch {
      return null
    }
  },
  async put(record) {
    try {
      await (await db()).put("uploads", record)
    } catch {
      /* not kept: an upload that stops starts over */
    }
  },
  async delete(key) {
    try {
      await (await db()).delete("uploads", key)
    } catch {
      /* nothing to do */
    }
  },
}

/** Sign-out: forget every unfinished upload on this device. */
export async function purgeUploadResumeStore(): Promise<void> {
  const factory = idbFactory()
  if (!factory) return
  try {
    if (dbPromise) {
      try {
        ;(await dbPromise).close()
      } catch {
        /* never opened */
      }
      dbPromise = null
    }
    await new Promise<void>((resolve) => {
      const req = factory.deleteDatabase(DB_NAME)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    })
  } catch {
    /* best effort */
  }
}

/** A store in memory, for tests and where IndexedDB is missing. */
export function memoryUploadResumeStore(): UploadResumeStore & { records: Map<string, UploadResumeRecord> } {
  const records = new Map<string, UploadResumeRecord>()
  return {
    records,
    async get(key) {
      const r = records.get(key)
      return r ? structuredClone(r) : null
    },
    async put(record) {
      records.set(record.key, structuredClone(record))
    },
    async delete(key) {
      records.delete(key)
    },
  }
}
