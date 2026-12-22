/**
 * Tauri desktop adapter for Local Folder Sync.
 *
 * Talks to `src-tauri/src/local_folder_sync.rs` for native OS directory
 * walking, atomic file writes, and `notify`-backed recursive live watching.
 */

import { normalizeRelPath, outputRootPrefix } from "./path-template"
import type {
  LocalFileEntry,
  LocalFolderAdapter,
  LocalFolderWatchOptions,
  PickedLocalFolder,
} from "./adapter"

interface TauriLocalFileEntry {
  relPath: string
  size: number
  mtimeMs: number
}

interface TauriFolderChangedPayload {
  rootPath: string
  relPaths: string[]
}

async function tauriInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core")
  return invoke<T>(cmd, args)
}

export async function pickTauriFolder(title = "Choose folder to sync"): Promise<PickedLocalFolder | null> {
  const { open } = await import("@tauri-apps/plugin-dialog")
  const selected = await open({ directory: true, multiple: false, title })
  if (typeof selected !== "string" || !selected) return null
  const trimmed = selected.replace(/[\\/]+$/, "")
  const parts = trimmed.split(/[\\/]/)
  const folderName = parts[parts.length - 1] || trimmed
  return {
    backend: "tauri",
    folderName,
    folderPath: selected,
  }
}

export function createTauriFolderAdapter(rootPath: string): LocalFolderAdapter {
  const normalizedRoot = rootPath.replace(/[\\/]+$/, "")

  return {
    backend: "tauri",
    async ensurePermission() {
      return "granted"
    },
    async listFiles({ includeSubfolders, outputTemplate, isIgnored }) {
      const ignorePrefix = outputRootPrefix(outputTemplate)
      const raw = await tauriInvoke<TauriLocalFileEntry[]>("local_folder_list", {
        rootPath,
        includeSubfolders,
        ignorePrefix,
      })
      const entries: LocalFileEntry[] = []
      for (const item of raw) {
        const relPath = normalizeRelPath(item.relPath)
        if (!relPath || isIgnored(relPath)) continue
        entries.push({
          relPath,
          size: item.size,
          mtimeMs: item.mtimeMs,
        })
      }
      entries.sort((a, b) => a.relPath.localeCompare(b.relPath))
      return entries
    },
    async readFile(relPath) {
      const bytes = await tauriInvoke<number[]>("local_folder_read", {
        rootPath,
        relPath: normalizeRelPath(relPath),
      })
      return new Uint8Array(bytes)
    },
    async writeFile(relPath, bytes) {
      await tauriInvoke<void>("local_folder_write", {
        rootPath,
        relPath: normalizeRelPath(relPath),
        data: Array.from(bytes),
      })
    },
    watch(opts: LocalFolderWatchOptions) {
      let stopped = false
      let unlisten: (() => void) | null = null
      const ignorePrefix = outputRootPrefix(opts.outputTemplate)

      void (async () => {
        try {
          const { listen } = await import("@tauri-apps/api/event")
          if (stopped) return
          const stopListener = await listen<TauriFolderChangedPayload>("local-folder:changed", (event) => {
            if (stopped) return
            const payload = event.payload
            const eventRoot = (payload?.rootPath ?? "").replace(/[\\/]+$/, "")
            if (eventRoot !== normalizedRoot) return
            const relevant = (payload.relPaths ?? [])
              .map(normalizeRelPath)
              .filter((p) => p && !opts.isIgnored(p))
            if (relevant.length > 0) {
              opts.onChange(relevant)
            }
          })
          if (stopped) {
            stopListener()
            return
          }
          unlisten = stopListener
          await tauriInvoke<void>("local_folder_watch", {
            rootPath,
            includeSubfolders: opts.includeSubfolders,
            ignorePrefix,
          })
        } catch {
          // Watcher failure is non-fatal; explicit sync still works.
        }
      })()

      return () => {
        stopped = true
        if (unlisten) {
          unlisten()
          unlisten = null
        }
        void tauriInvoke<void>("local_folder_unwatch", { rootPath }).catch(() => {})
      }
    },
  }
}
