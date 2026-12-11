/**
 * Local Folder Sync — shared types for desktop (Tauri) and web (File System Access API).
 *
 * Links a folder on the user's computer to an Aquilla project:
 * - Source files edited/added in the folder sync into Aquilla as Phase B
 *   virtual `file.revision` updates (0 Postgres source rows, automatic
 *   content-hash staleness detection).
 * - Translated files export back to a configurable subfolder template
 *   (default: `translations/{stem}_{lang}{ext}`), never re-imported as source.
 */

export type LocalFolderBackend = "tauri" | "web-fsa"

export type LocalFolderRuntimeStatus =
  | "idle"
  | "watching"
  | "syncing"
  | "permission-needed"
  | "paused"
  | "error"

/** Per-file sync state stored in the link record so unchanged files short-circuit
 *  on (mtimeMs, size) or sha256 without parsing or network writes. */
export interface LocalFileCursor {
  fileId: string
  fileName: string
  /** Original file extension (lowercase with leading dot, e.g. ".usfm", ".docx"). */
  sourceExt: string
  lastSourceSha256: string
  lastSourceMtimeMs: number
  lastSourceSize: number
  /** Map of target language tag -> sha256 of last written export bytes. */
  lastExportHashByLang: Record<string, string>
  /** Relative paths written by Aquilla for this file, excluded from source scanning. */
  writtenOutputPaths: string[]
  lastSyncedAt: string
}

export interface LocalFolderLink {
  id: string
  projectId: string
  projectName?: string
  /** Display name of the linked directory (basename). */
  folderName: string
  /** Native absolute path on Tauri desktop; omitted on web-fsa (handle stored in IDB). */
  folderPath?: string
  backend: LocalFolderBackend
  /** Whether live watching + automatic sync is enabled. */
  enabled: boolean
  /** Scan nested subdirectories for source files (always skipping output subfolder & dot-dirs). */
  includeSubfolders: boolean
  /** Write translated exports back into the linked folder. */
  writeBackEnabled: boolean
  /** Path template relative to the linked folder root. Default: `translations/{stem}_{lang}{ext}`. */
  outputTemplate: string
  /** When true, write-back includes only cells meeting the project's validation threshold. */
  validatedOnly: boolean
  /** Specific target languages to write back; empty means all target languages in the project. */
  targetLangs: string[]
  /** Relative source path (POSIX `/` separators) -> sync cursor. */
  fileMappings: Record<string, LocalFileCursor>
  lastSyncAt?: string
  lastError?: string | null
  createdAt: string
}

export interface LocalFolderSyncStats {
  sourcesImported: number
  sourcesRevised: number
  sourcesSkipped: number
  translationsWritten: number
  translationsSkipped: number
  errors: string[]
}

export interface LocalFolderSyncState {
  status: LocalFolderRuntimeStatus
  lastStats: LocalFolderSyncStats | null
  lastError: string | null
  lastSyncAt: string | null
}
