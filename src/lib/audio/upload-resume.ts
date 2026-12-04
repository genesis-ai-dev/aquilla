// AQU-2837: a big upload picks up where it stopped.
//
// A 1.5 GB film on a 5 Mbps hotspot takes about 40 minutes. Its parts go to an
// R2 multipart upload (multipart-upload.ts), and R2 keeps the parts it has
// acknowledged until the upload is completed or aborted (unfinished uploads
// are cleared after 7 days). So what the upload needs to carry on is kept
// here, in IndexedDB: the upload id, the part size, each acknowledged part's
// etag, and the file it came from (name, size, last modified). Picking the
// same file again for the same file in the project finds the record and
// sends only the parts still missing.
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

export function uploadResumeKey(projectId: string, fileId: string, ext: string, file: PickedFileIdentity): string {
  return [projectId, fileId, ext, file.name, file.size, file.lastModified].join("\u0000")
}

/** A record the next pick of this file can carry on from. */
export function resumableRecord(rec: UploadResumeRecord | null, now: number, size: number, ext: string): UploadResumeRecord | null {
  if (!rec) return null
  if (now - rec.savedAt > UPLOAD_RESUME_MAX_AGE_MS) return null
  if (rec.size !== size || rec.ext !== ext || !(rec.partSize > 0)) return null
  // Only an unbroken run 1…n can be carried on.
  if (!rec.parts.every((p, i) => p.partNumber === i + 1 && typeof p.etag === "string" && p.etag)) return null
  return rec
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
