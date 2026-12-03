/**
 * Unified adapter interface for reading, writing, and live-watching a linked
 * folder on either Tauri desktop or a Web browser (File System Access API).
 */

import { isTauriRuntime } from "@/lib/offline/is-tauri"
import type { LocalFolderBackend, LocalFolderLink } from "./types"
import { createTauriFolderAdapter, pickTauriFolder } from "./tauri-adapter"
import {
  createWebFsaFolderAdapter,
  isWebFolderSyncSupported,
  pickWebFsaFolder,
} from "./web-fsa-adapter"
import { getWebDirectoryHandle } from "./store"

export interface LocalFileEntry {
  /** Normalized POSIX relative path inside the linked folder. */
  relPath: string
  size: number
  mtimeMs: number
}

export type FolderPermissionState = "granted" | "prompt" | "denied"

export interface LocalFolderWatchOptions {
  includeSubfolders: boolean
  outputTemplate: string
  isIgnored: (relPath: string) => boolean
  /** Callback receives changed relative paths (or empty array to trigger a full rescan). */
  onChange: (changedRelPaths: string[]) => void
}

export interface LocalFolderAdapter {
  readonly backend: LocalFolderBackend
  ensurePermission(mode: "read" | "readwrite", request?: boolean): Promise<FolderPermissionState>
  listFiles(opts: {
    includeSubfolders: boolean
    outputTemplate: string
    isIgnored: (relPath: string) => boolean
  }): Promise<LocalFileEntry[]>
  readFile(relPath: string): Promise<Uint8Array>
  writeFile(relPath: string, bytes: Uint8Array): Promise<void>
  watch(opts: LocalFolderWatchOptions): () => void
}

export interface PickedLocalFolder {
  backend: LocalFolderBackend
  folderName: string
  folderPath?: string
  webHandle?: FileSystemDirectoryHandle
}

export function isLocalFolderSyncSupported(): boolean {
  return isTauriRuntime() || isWebFolderSyncSupported()
}

export async function pickLocalFolder(title = "Choose folder to sync"): Promise<PickedLocalFolder | null> {
  if (isTauriRuntime()) {
    return pickTauriFolder(title)
  }
  return pickWebFsaFolder()
}

export async function createAdapterForLink(link: LocalFolderLink): Promise<LocalFolderAdapter | null> {
  if (link.backend === "tauri") {
    if (!isTauriRuntime() || !link.folderPath) return null
    return createTauriFolderAdapter(link.folderPath)
  }
  if (!isWebFolderSyncSupported()) return null
  const handle = await getWebDirectoryHandle(link.id)
  if (!handle) return null
  return createWebFsaFolderAdapter(handle)
}
