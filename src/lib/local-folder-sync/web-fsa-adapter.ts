/**
 * Web File System Access API adapter for Local Folder Sync.
 *
 * Supported in Chromium-based browsers (Chrome, Edge, Brave, Arc, Opera).
 * Uses `FileSystemObserver` when available for real-time filesystem notifications
 * and falls back to lightweight metadata polling (size + lastModified, zero
 * file reads unless changed) + window focus / visibility checks.
 */

import { normalizeRelPath } from "./path-template"
import type {
  FolderPermissionState,
  LocalFileEntry,
  LocalFolderAdapter,
  LocalFolderWatchOptions,
  PickedLocalFolder,
} from "./adapter"

interface PermissionCapableHandle extends FileSystemDirectoryHandle {
  queryPermission?: (desc: { mode: "read" | "readwrite" }) => Promise<FolderPermissionState>
  requestPermission?: (desc: { mode: "read" | "readwrite" }) => Promise<FolderPermissionState>
}

interface FileSystemChangeRecordLike {
  relativePathComponents?: string[]
  type?: string
}

interface FileSystemObserverLike {
  observe(handle: FileSystemDirectoryHandle, options?: { recursive?: boolean }): Promise<void>
  disconnect(): void
}

type FileSystemObserverCtor = new (
  callback: (records: FileSystemChangeRecordLike[]) => void,
) => FileSystemObserverLike

type ShowDirectoryPickerFn = (opts?: {
  id?: string
  mode?: "read" | "readwrite"
}) => Promise<FileSystemDirectoryHandle>

const WEB_POLL_INTERVAL_MS = 5_000
const WEB_DEBOUNCE_MS = 400

export function isWebFolderSyncSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function"
  )
}

export async function pickWebFsaFolder(): Promise<PickedLocalFolder | null> {
  const picker = (window as unknown as { showDirectoryPicker?: ShowDirectoryPickerFn }).showDirectoryPicker
  if (typeof picker !== "function") {
    throw new Error("Live folder sync in the browser requires Chrome or Edge (File System Access API), or the Aquilla Desktop app.")
  }
  try {
    const handle = await picker({ id: "aquilla-local-folder-sync", mode: "readwrite" })
    return {
      backend: "web-fsa",
      folderName: handle.name,
      webHandle: handle,
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return null
    }
    throw err
  }
}

async function walkWebDir(
  dir: PermissionCapableHandle,
  prefix: string,
  includeSubfolders: boolean,
  isIgnored: (relPath: string) => boolean,
  out: LocalFileEntry[],
): Promise<void> {
  if (typeof dir.entries !== "function") return
  for await (const [name, entry] of dir.entries()) {
    const relPath = normalizeRelPath(prefix ? `${prefix}/${name}` : name)
    if (entry.kind === "directory") {
      if (!includeSubfolders) continue
      // Skip ignored directories before recursing into them (e.g. .git, translations/).
      if (isIgnored(`${relPath}/__probe__`)) continue
      await walkWebDir(entry as PermissionCapableHandle, relPath, includeSubfolders, isIgnored, out)
    } else if (entry.kind === "file") {
      if (isIgnored(relPath)) continue
      try {
        const file = await (entry as FileSystemFileHandle).getFile()
        out.push({
          relPath,
          size: file.size,
          mtimeMs: file.lastModified,
        })
      } catch {
        // Transient lock or disappeared file; skip until next pass.
      }
    }
  }
}

async function resolveFileHandle(
  root: FileSystemDirectoryHandle,
  relPath: string,
  create: boolean,
): Promise<FileSystemFileHandle> {
  const norm = normalizeRelPath(relPath)
  const segments = norm.split("/").filter(Boolean)
  if (segments.length === 0 || segments.some((s) => s === "..")) {
    throw new Error(`Invalid relative path: "${relPath}"`)
  }
  let dir = root
  for (let i = 0; i < segments.length - 1; i++) {
    dir = await dir.getDirectoryHandle(segments[i], { create })
  }
  return dir.getFileHandle(segments[segments.length - 1], { create })
}

export function createWebFsaFolderAdapter(rawHandle: FileSystemDirectoryHandle): LocalFolderAdapter {
  const handle = rawHandle as PermissionCapableHandle

  const ensurePermission = async (
    mode: "read" | "readwrite",
    request = false,
  ): Promise<FolderPermissionState> => {
    if (typeof handle.queryPermission === "function") {
      const state = await handle.queryPermission({ mode })
      if (state === "granted") return "granted"
      if (request && typeof handle.requestPermission === "function") {
        return handle.requestPermission({ mode })
      }
      return state
    }
    return "granted"
  }

  const listFiles: LocalFolderAdapter["listFiles"] = async ({ includeSubfolders, isIgnored }) => {
    const out: LocalFileEntry[] = []
    await walkWebDir(handle, "", includeSubfolders, isIgnored, out)
    out.sort((a, b) => a.relPath.localeCompare(b.relPath))
    return out
  }

  const readFile: LocalFolderAdapter["readFile"] = async (relPath) => {
    const fh = await resolveFileHandle(handle, relPath, false)
    const file = await fh.getFile()
    return new Uint8Array(await file.arrayBuffer())
  }

  const writeFile: LocalFolderAdapter["writeFile"] = async (relPath, bytes) => {
    const fh = await resolveFileHandle(handle, relPath, true)
    const writable = await fh.createWritable()
    try {
      // Pass a tightly sliced ArrayBuffer so SharedArrayBuffer/offset views never surprise createWritable.
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      await writable.write(copy)
      await writable.close()
    } catch (err) {
      await writable.abort().catch(() => {})
      throw err
    }
  }

  const watch: LocalFolderAdapter["watch"] = (opts: LocalFolderWatchOptions) => {
    let stopped = false
    let observer: FileSystemObserverLike | null = null
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    const pendingPaths = new Set<string>()
    let snapshot = new Map<string, string>()
    let polling = false

    const flushPending = () => {
      if (stopped || pendingPaths.size === 0) return
      const batch = [...pendingPaths]
      pendingPaths.clear()
      opts.onChange(batch)
    }

    const queuePaths = (paths: string[]) => {
      let added = false
      for (const raw of paths) {
        const norm = normalizeRelPath(raw)
        if (!norm || opts.isIgnored(norm)) continue
        pendingPaths.add(norm)
        added = true
      }
      if (!added) return
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(flushPending, WEB_DEBOUNCE_MS)
    }

    const pollOnce = async (emitDiff: boolean) => {
      if (stopped || polling) return
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return
      polling = true
      try {
        const entries = await listFiles({
          includeSubfolders: opts.includeSubfolders,
          outputTemplate: opts.outputTemplate,
          isIgnored: opts.isIgnored,
        })
        const next = new Map<string, string>()
        const changed: string[] = []
        for (const e of entries) {
          const sig = `${e.size}:${e.mtimeMs}`
          next.set(e.relPath, sig)
          if (emitDiff && snapshot.get(e.relPath) !== sig) {
            changed.push(e.relPath)
          }
        }
        snapshot = next
        if (emitDiff && changed.length > 0) {
          queuePaths(changed)
        }
      } catch {
        // Permission may have been revoked or folder moved; surfaced on explicit sync.
      } finally {
        polling = false
      }
    }

    // Seed baseline snapshot without emitting spurious changes.
    void pollOnce(false)

    // Use native FileSystemObserver when supported (Chrome 129+) for instant saves.
    const ObserverCtor = (globalThis as unknown as { FileSystemObserver?: FileSystemObserverCtor }).FileSystemObserver
    if (typeof ObserverCtor === "function") {
      try {
        observer = new ObserverCtor((records) => {
          if (stopped) return
          const paths: string[] = []
          for (const rec of records) {
            if (Array.isArray(rec.relativePathComponents) && rec.relativePathComponents.length > 0) {
              paths.push(rec.relativePathComponents.join("/"))
            }
          }
          if (paths.length > 0) queuePaths(paths)
        })
        void observer.observe(handle, { recursive: opts.includeSubfolders }).catch(() => {
          observer = null
        })
      } catch {
        observer = null
      }
    }

    const interval = setInterval(() => {
      void pollOnce(true)
    }, WEB_POLL_INTERVAL_MS)

    const onFocusOrVisible = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void pollOnce(true)
      }
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocusOrVisible)
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onFocusOrVisible)
    }

    return () => {
      stopped = true
      if (debounceTimer) clearTimeout(debounceTimer)
      clearInterval(interval)
      if (observer) {
        try { observer.disconnect() } catch { /* ignore */ }
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocusOrVisible)
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onFocusOrVisible)
      }
    }
  }

  return {
    backend: "web-fsa",
    ensurePermission,
    listFiles,
    readFile,
    writeFile,
    watch,
  }
}
