/**
 * IndexedDB store for Local Folder Sync links + Web FileSystemDirectoryHandles.
 *
 * Both Tauri desktop and Web use this store for link records so the UI and
 * sync engine share one reactive persistence layer. On Web, IndexedDB stores
 * the structured-cloneable `FileSystemDirectoryHandle` alongside the link so
 * folder access persists across reloads (requiring only a 1-click permission
 * re-grant if the browser revoked it).
 */

import { openDB, type IDBPDatabase } from "idb"
import type { LocalFolderLink } from "./types"

const DB_NAME = "aquilla-local-folder-sync"
const DB_VERSION = 1
const LINKS_STORE = "links"
const HANDLES_STORE = "handles"

interface LocalFolderSyncDbSchema {
  [LINKS_STORE]: {
    key: string
    value: LocalFolderLink
    indexes: { "by-project": string }
  }
  [HANDLES_STORE]: {
    key: string
    value: FileSystemDirectoryHandle
  }
}

let dbPromise: Promise<IDBPDatabase<LocalFolderSyncDbSchema>> | null = null

function getDb(): Promise<IDBPDatabase<LocalFolderSyncDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<LocalFolderSyncDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(LINKS_STORE)) {
          const store = db.createObjectStore(LINKS_STORE, { keyPath: "id" })
          store.createIndex("by-project", "projectId", { unique: false })
        }
        if (!db.objectStoreNames.contains(HANDLES_STORE)) {
          db.createObjectStore(HANDLES_STORE)
        }
      },
    })
  }
  return dbPromise
}

type StoreListener = () => void
const listeners = new Set<StoreListener>()

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Ignore listener errors so one subscriber never breaks others.
    }
  }
}

export function subscribeLocalFolderLinks(listener: StoreListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export async function listLocalFolderLinks(): Promise<LocalFolderLink[]> {
  if (typeof indexedDB === "undefined") return []
  const db = await getDb()
  const all = await db.getAll(LINKS_STORE)
  return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

export async function getLocalFolderLinkById(id: string): Promise<LocalFolderLink | null> {
  if (typeof indexedDB === "undefined") return null
  const db = await getDb()
  return (await db.get(LINKS_STORE, id)) ?? null
}

export async function getLocalFolderLinkForProject(projectId: string): Promise<LocalFolderLink | null> {
  if (typeof indexedDB === "undefined") return null
  const db = await getDb()
  const matches = await db.getAllFromIndex(LINKS_STORE, "by-project", projectId)
  return matches[0] ?? null
}

export async function upsertLocalFolderLink(
  link: LocalFolderLink,
  webHandle?: FileSystemDirectoryHandle,
): Promise<void> {
  if (typeof indexedDB === "undefined") return
  const db = await getDb()
  const tx = db.transaction([LINKS_STORE, HANDLES_STORE], "readwrite")
  await tx.objectStore(LINKS_STORE).put(link)
  if (webHandle) {
    await tx.objectStore(HANDLES_STORE).put(webHandle, link.id)
  }
  await tx.done
  notifyListeners()
}

export async function patchLocalFolderLink(
  id: string,
  updater: (current: LocalFolderLink) => LocalFolderLink,
): Promise<LocalFolderLink | null> {
  if (typeof indexedDB === "undefined") return null
  const db = await getDb()
  const current = await db.get(LINKS_STORE, id)
  if (!current) return null
  const next = updater(current)
  await db.put(LINKS_STORE, next)
  notifyListeners()
  return next
}

export async function deleteLocalFolderLink(id: string): Promise<void> {
  if (typeof indexedDB === "undefined") return
  const db = await getDb()
  const tx = db.transaction([LINKS_STORE, HANDLES_STORE], "readwrite")
  await tx.objectStore(LINKS_STORE).delete(id)
  await tx.objectStore(HANDLES_STORE).delete(id)
  await tx.done
  notifyListeners()
}

export async function getWebDirectoryHandle(linkId: string): Promise<FileSystemDirectoryHandle | null> {
  if (typeof indexedDB === "undefined") return null
  const db = await getDb()
  return (await db.get(HANDLES_STORE, linkId)) ?? null
}

/** Test-only reset helper. */
export async function _resetLocalFolderSyncStoreForTests(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise
    db.close()
    dbPromise = null
  }
  if (typeof indexedDB !== "undefined") {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(DB_NAME)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
      req.onblocked = () => resolve()
    })
  }
  listeners.clear()
}
