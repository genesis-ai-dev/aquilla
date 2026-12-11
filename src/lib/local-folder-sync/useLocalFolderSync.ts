/**
 * React hook orchestrating live Local Folder Sync for the active Aquilla project.
 *
 * Mounts in `ProjectWorkspace` (and is also usable from Project Settings /
 * Import dialog via the shared IDB store):
 * - Watches the linked local folder (Tauri native `notify` or Web FSA observer/poll).
 * - Syncs changed/added local source files into Aquilla via Phase B virtual revisions.
 * - Debounces target edit / validation notifications (3.5 s) and writes translated
 *   files back into the user's configured subfolder template.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { v7 as uuidv7 } from "uuid"
import { importFile } from "@/lib/import"
import { reimportKeysFor } from "@/lib/import/reimport-keys"
import { createAdapterForLink, pickLocalFolder, type LocalFolderAdapter } from "./adapter"
import { collectWrittenOutputPaths, runLocalFolderSyncPass, type SyncTargetLane } from "./engine"
import { exportFileForLocalSync } from "./export-file"
import { DEFAULT_OUTPUT_TEMPLATE, isIgnoredSourcePath, splitRelPath } from "./path-template"
import {
  deleteLocalFolderLink,
  getLocalFolderLinkById,
  getLocalFolderLinkForProject,
  patchLocalFolderLink,
  subscribeLocalFolderLinks,
  upsertLocalFolderLink,
} from "./store"
import type {
  LocalFolderLink,
  LocalFolderSyncState,
  LocalFolderSyncStats,
} from "./types"

const WRITE_BACK_DEBOUNCE_MS = 3_500

async function withTransientFetchRetry<T>(
  fn: () => Promise<T>,
  delayMs = 600,
): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof TypeError && /fetch|network/i.test(err.message)) {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      return await fn()
    }
    throw err
  }
}

/**
 * Module-level per-link serialization lock.
 *
 * Multiple components can mount `useLocalFolderSync` for the same project at
 * once (e.g. `ProjectWorkspace` with `runWatcher: true` plus `ImportDialog` or
 * `ProjectSettings` with `runWatcher: false`). Without cross-instance
 * serialization, clicking "Link folder" in the dialog and the workspace's
 * watcher effect both run an initial pass concurrently on empty `fileMappings`
 * and import every file twice.
 */
const linkSyncLocks = new Map<string, Promise<void>>()

async function withLinkSyncLock<T>(linkId: string, fn: () => Promise<T>): Promise<T> {
  const prev = linkSyncLocks.get(linkId) ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = prev.then(() => next)
  linkSyncLocks.set(linkId, tail)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (linkSyncLocks.get(linkId) === tail) {
      linkSyncLocks.delete(linkId)
    }
  }
}

export interface UseLocalFolderSyncOptions {
  projectId: string | null | undefined
  projectName?: string
  username: string
  sourceLanguage: string
  targetLanguage: string
  /** All target lanes configured for this project. */
  targetLanes?: readonly SyncTargetLane[]
  /** Existing files in the project (for matching on initial folder link). */
  existingFiles?: ReadonlyArray<{ id: string; name: string }>
  requiredValidations?: number
  getToken: (fileId: string) => Promise<string | null>
  /** Called after source files are imported or revised so the workspace refreshes its file list. */
  onSourcesSynced?: (stats: LocalFolderSyncStats) => void
  /** Only the ProjectWorkspace root should run the live background watcher;
   *  settings/dialog cards set `runWatcher: false` to avoid duplicate watchers. */
  runWatcher?: boolean
}

export interface UseLocalFolderSyncResult {
  link: LocalFolderLink | null
  loading: boolean
  state: LocalFolderSyncState
  linkFolder: () => Promise<LocalFolderLink | null>
  unlinkFolder: () => Promise<void>
  updateLink: (patch: Partial<Pick<
    LocalFolderLink,
    "enabled" | "includeSubfolders" | "writeBackEnabled" | "outputTemplate" | "validatedOnly" | "targetLangs"
  >>) => Promise<void>
  syncNow: () => Promise<LocalFolderSyncStats | null>
  resumePermission: () => Promise<boolean>
  /** Call when a target cell is committed/validated locally or via WS `event.applied`. */
  notifyTargetActivity: (fileId?: string) => void
}

export function useLocalFolderSync(opts: UseLocalFolderSyncOptions): UseLocalFolderSyncResult {
  const {
    projectId,
    projectName,
    username,
    sourceLanguage,
    targetLanguage,
    targetLanes,
    existingFiles,
    requiredValidations = 1,
    getToken,
    onSourcesSynced,
    runWatcher = false,
  } = opts

  const [link, setLink] = useState<LocalFolderLink | null>(null)
  const [loading, setLoading] = useState(Boolean(projectId))
  const [state, setState] = useState<LocalFolderSyncState>({
    status: "idle",
    lastStats: null,
    lastError: null,
    lastSyncAt: null,
  })

  const linkRef = useRef<LocalFolderLink | null>(null)
  linkRef.current = link

  const adapterRef = useRef<LocalFolderAdapter | null>(null)
  const inFlightRef = useRef(false)
  const pendingSourcePathsRef = useRef<Set<string> | null>(null)
  const pendingExportFilesRef = useRef<Set<string> | null>(null)
  const fullResyncQueuedRef = useRef(false)
  const writeBackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const resolvedTargetLanes = useMemo<SyncTargetLane[]>(() => {
    if (targetLanes && targetLanes.length > 0) return [...targetLanes]
    if (targetLanguage) return [{ lang: targetLanguage, laneParam: "" }]
    return []
  }, [targetLanes, targetLanguage])

  const optsRef = useRef({
    projectId,
    username,
    sourceLanguage,
    targetLanguage,
    resolvedTargetLanes,
    existingFiles,
    requiredValidations,
    getToken,
    onSourcesSynced,
  })
  optsRef.current = {
    projectId,
    username,
    sourceLanguage,
    targetLanguage,
    resolvedTargetLanes,
    existingFiles,
    requiredValidations,
    getToken,
    onSourcesSynced,
  }

  // Load and stay subscribed to the project's link in IndexedDB.
  useEffect(() => {
    if (!projectId) {
      setLink(null)
      setLoading(false)
      return
    }
    let cancelled = false
    const reload = async () => {
      try {
        const found = await getLocalFolderLinkForProject(projectId)
        if (!cancelled) {
          setLink(found)
          setState((prev) => ({
            ...prev,
            lastError: found?.lastError ?? prev.lastError,
            lastSyncAt: found?.lastSyncAt ?? prev.lastSyncAt,
          }))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void reload()
    const unsub = subscribeLocalFolderLinks(() => {
      void reload()
    })
    return () => {
      cancelled = true
      unsub()
    }
  }, [projectId])

  const runPass = useCallback(
    async (
      passOpts: {
        onlySourcePaths?: string[]
        skipSources?: boolean
        onlyExportFileIds?: Set<string>
        skipWriteBack?: boolean
        writeBackRevisedOnly?: boolean
        requestPermission?: boolean
      } = {},
    ): Promise<LocalFolderSyncStats | null> => {
      const initialLink = linkRef.current
      const curOpts = optsRef.current
      if (!initialLink || !curOpts.projectId) return null

      if (inFlightRef.current) {
        if (!passOpts.skipSources) {
          if (passOpts.onlySourcePaths) {
            pendingSourcePathsRef.current ??= new Set()
            for (const p of passOpts.onlySourcePaths) pendingSourcePathsRef.current.add(p)
          } else {
            fullResyncQueuedRef.current = true
          }
        }
        if (!passOpts.skipWriteBack) {
          if (passOpts.onlyExportFileIds) {
            pendingExportFilesRef.current ??= new Set()
            for (const f of passOpts.onlyExportFileIds) pendingExportFilesRef.current.add(f)
          } else {
            fullResyncQueuedRef.current = true
          }
        }
        return null
      }

      inFlightRef.current = true
      const linkId = initialLink.id

      try {
        return await withLinkSyncLock(linkId, async () => {
          // Always re-read the freshest link state from IDB inside the lock so
          // a second hook instance (e.g. ProjectWorkspace watcher mounting right
          // after ImportDialog's Link folder) sees the fileMappings just saved
          // and never duplicates imports.
          const currentLink = (await getLocalFolderLinkById(linkId)) ?? linkRef.current
          const latestOpts = optsRef.current
          if (!currentLink || !latestOpts.projectId) return null

          const adapter = adapterRef.current ?? (await createAdapterForLink(currentLink))
          if (!adapter) {
            setState((prev) => ({
              ...prev,
              status: "permission-needed",
              lastError: "Folder handle unavailable on this browser. Relink the folder to resume.",
            }))
            return null
          }
          adapterRef.current = adapter

          const permMode = currentLink.writeBackEnabled ? "readwrite" : "read"
          const perm = await adapter.ensurePermission(permMode, passOpts.requestPermission === true)
          if (perm !== "granted") {
            setState((prev) => ({
              ...prev,
              status: "permission-needed",
              lastError: null,
            }))
            return null
          }

          setState((prev) => ({ ...prev, status: "syncing", lastError: null }))

          const { link: updated, stats } = await runLocalFolderSyncPass(
            currentLink,
            adapter,
            {
              existingProjectFiles: latestOpts.existingFiles,
              saveLink: async (next) => {
                await upsertLocalFolderLink(next)
              },
              importOrReviseSource: async ({ relPath, bytes, existingFileId, existingFileName }) => {
                const { base } = splitRelPath(relPath)
                const copy = new Uint8Array(bytes.byteLength)
                copy.set(bytes)
                const file = new File([copy], base)
                const reimportFileIds = new Map<string, string>()
                if (existingFileId) {
                  for (const key of reimportKeysFor({ name: existingFileName ?? base, originalName: base })) {
                    reimportFileIds.set(key, existingFileId)
                  }
                  reimportFileIds.set(base.toLowerCase(), existingFileId)
                }
                const res = await withTransientFetchRetry(() =>
                  importFile(file, {
                    projectId: latestOpts.projectId!,
                    author: latestOpts.username,
                    sourceLanguage: latestOpts.sourceLanguage,
                    targetLanguage: latestOpts.targetLanguage,
                    getToken: latestOpts.getToken,
                    reimportFileIds: reimportFileIds.size > 0 ? reimportFileIds : undefined,
                  }),
                )
                return res.refs.map((ref) => ({
                  fileId: ref.id,
                  fileName: ref.name,
                  revised: Boolean(existingFileId && ref.id === existingFileId),
                }))
              },
              exportTranslation: async ({ fileId, fileName, sourceExt, lane, validatedOnly }) =>
                withTransientFetchRetry(() =>
                  exportFileForLocalSync({
                    projectId: latestOpts.projectId!,
                    fileId,
                    fileName,
                    sourceExt,
                    sourceLanguage: latestOpts.sourceLanguage,
                    targetLanguage: lane.lang,
                    laneParam: lane.laneParam,
                    validatedOnly,
                    requiredValidations: latestOpts.requiredValidations,
                    username: latestOpts.username,
                    getToken: latestOpts.getToken,
                  }),
                ),
            },
            {
              onlySourcePaths: passOpts.onlySourcePaths,
              skipSources: passOpts.skipSources,
              onlyExportFileIds: passOpts.onlyExportFileIds,
              skipWriteBack: passOpts.skipWriteBack,
              writeBackRevisedOnly: passOpts.writeBackRevisedOnly,
              projectTargetLanes: latestOpts.resolvedTargetLanes,
            },
          )

          linkRef.current = updated
          setLink(updated)

          if (stats.sourcesImported > 0 || stats.sourcesRevised > 0) {
            latestOpts.onSourcesSynced?.(stats)
          }

          setState({
            status: stats.errors.length > 0 ? "error" : updated.enabled ? "watching" : "paused",
            lastStats: stats,
            lastError: stats.errors[0] ?? null,
            lastSyncAt: updated.lastSyncAt ?? new Date().toISOString(),
          })
          return stats
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setState((prev) => ({
          ...prev,
          status: "error",
          lastError: msg,
        }))
        return null
      } finally {
        inFlightRef.current = false
        // Drain any coalesced watcher or write-back requests that arrived mid-pass.
        const full = fullResyncQueuedRef.current
        const nextSources = pendingSourcePathsRef.current
        const nextExports = pendingExportFilesRef.current
        fullResyncQueuedRef.current = false
        pendingSourcePathsRef.current = null
        pendingExportFilesRef.current = null
        if (full) {
          void runPass({})
        } else if (nextSources && nextSources.size > 0) {
          void runPass({ onlySourcePaths: [...nextSources], skipWriteBack: true, writeBackRevisedOnly: true })
        } else if (nextExports && nextExports.size > 0) {
          void runPass({ skipSources: true, onlyExportFileIds: nextExports })
        }
      }
    },
    [],
  )

  // Live watcher lifecycle (only on the designated host, i.e. ProjectWorkspace).
  useEffect(() => {
    if (!runWatcher || !link) {
      adapterRef.current = null
      if (!link) {
        setState({ status: "idle", lastStats: null, lastError: null, lastSyncAt: null })
      }
      return
    }
    if (!link.enabled) {
      setState((prev) => ({ ...prev, status: "paused" }))
      return
    }

    let cancelled = false
    let stopWatch: (() => void) | null = null

    void (async () => {
      const adapter = await createAdapterForLink(link)
      if (cancelled) return
      if (!adapter) {
        setState((prev) => ({ ...prev, status: "permission-needed" }))
        return
      }
      adapterRef.current = adapter
      const perm = await adapter.ensurePermission(link.writeBackEnabled ? "readwrite" : "read", false)
      if (cancelled) return
      if (perm !== "granted") {
        setState((prev) => ({ ...prev, status: "permission-needed" }))
        return
      }

      setState((prev) => ({ ...prev, status: "watching" }))
      stopWatch = adapter.watch({
        includeSubfolders: link.includeSubfolders,
        outputTemplate: link.outputTemplate,
        isIgnored: (relPath) =>
          isIgnoredSourcePath(relPath, {
            outputTemplate: linkRef.current?.outputTemplate ?? link.outputTemplate,
            writtenOutputPaths: linkRef.current
              ? collectWrittenOutputPaths(linkRef.current)
              : undefined,
          }),
        onChange: (changedRelPaths) => {
          void runPass({ onlySourcePaths: changedRelPaths, skipWriteBack: true, writeBackRevisedOnly: true })
        },
      })

      // Kick off an initial sync pass on mount so changes made while offline catch up.
      void runPass({})
    })()

    return () => {
      cancelled = true
      if (stopWatch) stopWatch()
      if (writeBackTimerRef.current) {
        clearTimeout(writeBackTimerRef.current)
        writeBackTimerRef.current = null
      }
    }
  }, [
    runWatcher,
    link?.id,
    link?.enabled,
    link?.includeSubfolders,
    link?.outputTemplate,
    link?.writeBackEnabled,
    runPass,
  ])

  const linkFolder = useCallback(async (): Promise<LocalFolderLink | null> => {
    if (!projectId) return null
    const picked = await pickLocalFolder()
    if (!picked) return null
    const existing = linkRef.current
    const created: LocalFolderLink = {
      id: existing?.id ?? uuidv7(),
      projectId,
      projectName,
      folderName: picked.folderName,
      folderPath: picked.folderPath,
      backend: picked.backend,
      enabled: true,
      includeSubfolders: existing?.includeSubfolders ?? true,
      writeBackEnabled: existing?.writeBackEnabled ?? true,
      outputTemplate: existing?.outputTemplate ?? DEFAULT_OUTPUT_TEMPLATE,
      validatedOnly: existing?.validatedOnly ?? false,
      targetLangs: existing?.targetLangs ?? [],
      fileMappings: {},
      createdAt: new Date().toISOString(),
    }
    adapterRef.current = null
    await upsertLocalFolderLink(created, picked.webHandle)
    linkRef.current = created
    setLink(created)
    // Run an immediate first sync pass right inside the user-gesture flow!
    void runPass({ requestPermission: true })
    return created
  }, [projectId, projectName, runPass])

  const unlinkFolder = useCallback(async () => {
    const current = linkRef.current
    if (!current) return
    adapterRef.current = null
    await deleteLocalFolderLink(current.id)
    setLink(null)
    setState({ status: "idle", lastStats: null, lastError: null, lastSyncAt: null })
  }, [])

  const updateLink = useCallback(
    async (
      patch: Partial<
        Pick<
          LocalFolderLink,
          "enabled" | "includeSubfolders" | "writeBackEnabled" | "outputTemplate" | "validatedOnly" | "targetLangs"
        >
      >,
    ) => {
      const current = linkRef.current
      if (!current) return
      const updated = await patchLocalFolderLink(current.id, (prev) => ({
        ...prev,
        ...patch,
      }))
      if (updated) {
        linkRef.current = updated
        setLink(updated)
      }
    },
    [],
  )

  const syncNow = useCallback(async () => {
    return runPass({ requestPermission: true })
  }, [runPass])

  const resumePermission = useCallback(async (): Promise<boolean> => {
    const current = linkRef.current
    if (!current) return false
    const adapter = adapterRef.current ?? (await createAdapterForLink(current))
    if (!adapter) return false
    adapterRef.current = adapter
    const perm = await adapter.ensurePermission(current.writeBackEnabled ? "readwrite" : "read", true)
    if (perm === "granted") {
      void runPass({})
      return true
    }
    return false
  }, [runPass])

  const pendingDebouncedFilesRef = useRef<Set<string> | "all">(new Set())

  const notifyTargetActivity = useCallback(
    (fileId?: string) => {
      const current = linkRef.current
      if (!current || !current.enabled || !current.writeBackEnabled) return
      if (fileId) {
        // Queue without filtering against a possibly-stale linkRef.fileMappings:
        // the debounced pass reads fresh fileMappings from IDB and skips unmapped files.
        if (pendingDebouncedFilesRef.current !== "all") {
          pendingDebouncedFilesRef.current.add(fileId)
        }
      } else {
        pendingDebouncedFilesRef.current = "all"
      }
      if (writeBackTimerRef.current) clearTimeout(writeBackTimerRef.current)
      writeBackTimerRef.current = setTimeout(() => {
        writeBackTimerRef.current = null
        const queued = pendingDebouncedFilesRef.current
        pendingDebouncedFilesRef.current = new Set()
        void runPass({
          skipSources: true,
          onlyExportFileIds: queued === "all" ? undefined : queued,
        })
      }, WRITE_BACK_DEBOUNCE_MS)
    },
    [runPass],
  )

  return {
    link,
    loading,
    state,
    linkFolder,
    unlinkFolder,
    updateLink,
    syncNow,
    resumePermission,
    notifyTargetActivity,
  }
}
