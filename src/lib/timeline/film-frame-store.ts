// AQU-2837: the film track's frames, kept on the device (film-frames.ts).
//
// A frame is a small JPEG as a data: URL, about 3 KB. Kept in IndexedDB, a
// film's strip comes back after a reload, or the next day, without one seek
// or one byte of the film fetched again: on a hotspot that is the difference
// between a strip that fills at once and one that costs megabytes each visit.
//
// Capped at FRAME_STORE_MAX frames across every film (about 6 MB); the ones
// kept longest go first. Every read and write is best effort: where IndexedDB
// is missing or refuses (a private window), frames live for the session in
// memory, as they always did. Sign-out deletes the store (cache-cleanup.ts).

import { openDB, type DBSchema, type IDBPDatabase } from "idb"
import type { FilmFrameStore } from "./film-frames"

/** Frames kept across all films. */
export const FRAME_STORE_MAX = 2_000
/** Trim to the cap after this many writes. */
const TRIM_EVERY = 50

const DB_NAME = "aquilla-film-frames"

interface FrameRecord {
  id: string
  film: string
  key: string
  url: string
  at: number
}

interface FramesDB extends DBSchema {
  frames: {
    key: string
    value: FrameRecord
    indexes: { film: string; at: number }
  }
}

let dbPromise: Promise<IDBPDatabase<FramesDB>> | null = null

function db(): Promise<IDBPDatabase<FramesDB>> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("indexedDB unavailable"))
  if (!dbPromise) {
    dbPromise = openDB<FramesDB>(DB_NAME, 1, {
      upgrade(database) {
        const store = database.createObjectStore("frames", { keyPath: "id" })
        store.createIndex("film", "film")
        store.createIndex("at", "at")
      },
      blocking() {
        // Another tab deleting it (sign-out): let go.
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

let writes = 0

async function trim(): Promise<void> {
  const d = await db()
  const count = await d.count("frames")
  if (count <= FRAME_STORE_MAX) return
  const tx = d.transaction("frames", "readwrite")
  let extra = count - FRAME_STORE_MAX
  let cursor = await tx.store.index("at").openCursor()
  while (cursor && extra > 0) {
    await cursor.delete()
    extra -= 1
    cursor = await cursor.continue()
  }
  await tx.done
}

export const filmFrameStore: FilmFrameStore = {
  async load(film) {
    try {
      const d = await db()
      const rows = await d.getAllFromIndex("frames", "film", film)
      return new Map(rows.map((r) => [r.key, r.url] as const))
    } catch {
      return new Map()
    }
  },
  put(film, key, url) {
    void (async () => {
      try {
        const d = await db()
        await d.put("frames", { id: `${film}\u0000${key}`, film, key, url, at: Date.now() })
        writes += 1
        if (writes % TRIM_EVERY === 0) await trim()
      } catch {
        /* the session's memory still has it */
      }
    })()
  },
}

/** Sign-out: delete every kept frame. */
export async function purgeFilmFrameStore(options: { strict?: boolean } = {}): Promise<void> {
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
      const req = indexedDB.deleteDatabase(DB_NAME)
      req.onsuccess = () => resolve()
      req.onerror = () => (options.strict ? reject(req.error ?? new Error("film frames delete failed")) : resolve())
      req.onblocked = () => resolve()
    })
  } catch (error) {
    if (options.strict) throw error
  }
}
