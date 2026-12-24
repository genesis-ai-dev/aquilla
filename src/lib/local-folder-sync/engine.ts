/**
 * Core Local Folder Sync orchestration engine.
 *
 * Pure dependency-injected pass runner so unit tests can drive full
 * source-in + translation-write-back flows with an in-memory adapter and zero
 * DOM/network mocks.
 */

import { t } from "@/lib/i18n/standalone"
import { detectFileType, isMediaFileType } from "@/lib/parsers/types"
import type { LocalFolderAdapter } from "./adapter"
import {
  isIgnoredSourcePath,
  normalizeRelPath,
  resolveOutputPath,
  splitRelPath,
  outputTemplateErrorText,
  validateOutputTemplate,
} from "./path-template"
import type {
  LocalFileCursor,
  LocalFolderLink,
  LocalFolderSyncStats,
} from "./types"

export interface SyncTargetLane {
  /** Human/canonical language tag used in `{lang}` template token (e.g. "fr"). */
  lang: string
  /** Wire `lane` query parameter sent to sync-worker (`""` for default/legacy lane). */
  laneParam: string
}

export interface ImportedLocalFileResult {
  fileId: string
  fileName: string
  revised: boolean
}

export interface SyncEngineDependencies {
  /** Import a brand-new file or revise an existing file in Aquilla (Phase B virtual). */
  importOrReviseSource: (args: {
    relPath: string
    bytes: Uint8Array
    existingFileId?: string
    existingFileName?: string
  }) => Promise<ImportedLocalFileResult[]>
  /** Export translated bytes for a mapped file + target lane (`null` = skip, no translations yet). */
  exportTranslation: (args: {
    fileId: string
    fileName: string
    sourceExt: string
    lane: SyncTargetLane
    validatedOnly: boolean
  }) => Promise<{ bytes: Uint8Array; ext: string } | null>
  /** Optional lookup of existing project files by normalized basename/stem so
   *  first-time linking attaches to existing files instead of creating duplicates. */
  existingProjectFiles?: ReadonlyArray<{ id: string; name: string }>
  /** Persist updated link record (called once at the end of a pass if anything changed). */
  saveLink: (next: LocalFolderLink) => Promise<void>
  /** Optional clock for deterministic tests. */
  now?: () => string
  /** Optional sha256 implementation override for environments without WebCrypto. */
  sha256?: (bytes: Uint8Array) => Promise<string>
}

export interface SyncPassOptions {
  /** Only scan these changed source relative paths (from a live watcher event). */
  onlySourcePaths?: readonly string[]
  /** Skip the source->Aquilla pass (e.g. when triggered solely by a target edit). */
  skipSources?: boolean
  /** Only write back translations for these Aquilla fileIds. */
  onlyExportFileIds?: ReadonlySet<string>
  /** Skip the Aquilla->local write-back pass unless `writeBackRevisedOnly` is set. */
  skipWriteBack?: boolean
  /** When `skipWriteBack` is true, still write back translations for any source file
   *  that revised in this pass (so layout edits immediately refresh `./translations/`). */
  writeBackRevisedOnly?: boolean
  /** Target lanes to write back when `link.targetLangs` is empty. */
  projectTargetLanes: readonly SyncTargetLane[]
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest("SHA-256", copy)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

/** Collect every relative output path Aquilla has written for this link so the
 *  source scanner and live watcher never re-import our own exported files. */
export function collectWrittenOutputPaths(link: LocalFolderLink): Set<string> {
  const set = new Set<string>()
  for (const cursor of Object.values(link.fileMappings)) {
    for (const p of cursor.writtenOutputPaths ?? []) {
      set.add(normalizeRelPath(p))
    }
  }
  return set
}

/** Supported source files for local folder sync (all text/document/scripture
 *  formats Aquilla parses; excludes raw media files which are huge binaries). */
export function isSyncableSourceFile(relPath: string): boolean {
  const { base } = splitRelPath(relPath)
  const fileType = detectFileType(base)
  if (!fileType) return false
  return !isMediaFileType(fileType)
}

function resolveLanesForWriteBack(
  link: LocalFolderLink,
  projectTargetLanes: readonly SyncTargetLane[],
): SyncTargetLane[] {
  if (projectTargetLanes.length === 0) return []
  if (link.targetLangs.length === 0) return [...projectTargetLanes]
  const wanted = new Set(link.targetLangs.map((l) => l.toLowerCase()))
  return projectTargetLanes.filter((lane) => wanted.has(lane.lang.toLowerCase()))
}

function matchExistingProjectFile(
  relPath: string,
  existing: ReadonlyArray<{ id: string; name: string }> | undefined,
): { id: string; name: string } | undefined {
  if (!existing || existing.length === 0) return undefined
  const { base, stem } = splitRelPath(relPath)
  const baseLower = base.toLowerCase()
  const stemLower = stem.toLowerCase()
  return existing.find((f) => {
    const n = f.name.trim().toLowerCase()
    return n === baseLower || n === stemLower
  })
}

/**
 * Run one Local Folder Sync pass:
 * 1. Source files on disk → Aquilla virtual revisions (short-circuited by mtime/size/sha256).
 * 2. Aquilla target translations → local output subfolder (short-circuited by export sha256).
 */
export async function runLocalFolderSyncPass(
  link: LocalFolderLink,
  adapter: LocalFolderAdapter,
  deps: SyncEngineDependencies,
  opts: SyncPassOptions,
): Promise<{ link: LocalFolderLink; stats: LocalFolderSyncStats }> {
  const hashFn = deps.sha256 ?? sha256Hex
  const nowIso = (deps.now ?? (() => new Date().toISOString()))()
  const stats: LocalFolderSyncStats = {
    sourcesImported: 0,
    sourcesRevised: 0,
    sourcesSkipped: 0,
    translationsWritten: 0,
    translationsSkipped: 0,
    errors: [],
  }

  // Deep-clone mappings so failed partial passes never mutate caller references.
  const nextMappings: Record<string, LocalFileCursor> = {}
  for (const [k, v] of Object.entries(link.fileMappings)) {
    nextMappings[k] = {
      ...v,
      lastExportHashByLang: { ...v.lastExportHashByLang },
      writtenOutputPaths: [...(v.writtenOutputPaths ?? [])],
    }
  }
  const writtenOutputs = collectWrittenOutputPaths(link)
  const revisedFileIds = new Set<string>()
  let dirty = false

  const isIgnored = (relPath: string) =>
    isIgnoredSourcePath(relPath, {
      outputTemplate: link.outputTemplate,
      writtenOutputPaths: writtenOutputs,
    })

  // ── 1. Source files on disk → Aquilla virtual revisions ────────────────────
  if (!opts.skipSources) {
    const allEntries = await adapter.listFiles({
      includeSubfolders: link.includeSubfolders,
      outputTemplate: link.outputTemplate,
      isIgnored,
    })

    const filterSet = opts.onlySourcePaths
      ? new Set(opts.onlySourcePaths.map(normalizeRelPath))
      : null

    const candidates = allEntries.filter((entry) => {
      if (filterSet && !filterSet.has(entry.relPath)) return false
      return isSyncableSourceFile(entry.relPath)
    })

    for (const entry of candidates) {
      const existingCursor = nextMappings[entry.relPath]
      // Fast metadata check: unchanged size + mtime avoids even reading bytes from disk.
      if (
        existingCursor &&
        existingCursor.lastSourceMtimeMs === entry.mtimeMs &&
        existingCursor.lastSourceSize === entry.size &&
        entry.mtimeMs > 0
      ) {
        stats.sourcesSkipped++
        continue
      }

      try {
        const bytes = await adapter.readFile(entry.relPath)
        const sha256 = await hashFn(bytes)

        if (existingCursor && existingCursor.lastSourceSha256 === sha256) {
          existingCursor.lastSourceMtimeMs = entry.mtimeMs
          existingCursor.lastSourceSize = entry.size
          dirty = true
          stats.sourcesSkipped++
          continue
        }

        const matchedProjectFile = existingCursor
          ? { id: existingCursor.fileId, name: existingCursor.fileName }
          : matchExistingProjectFile(entry.relPath, deps.existingProjectFiles)

        const results = await deps.importOrReviseSource({
          relPath: entry.relPath,
          bytes,
          existingFileId: matchedProjectFile?.id,
          existingFileName: matchedProjectFile?.name,
        })

        const primary = results[0]
        if (primary) {
          const { ext } = splitRelPath(entry.relPath)
          nextMappings[entry.relPath] = {
            fileId: primary.fileId,
            fileName: primary.fileName,
            sourceExt: ext.toLowerCase() || ".txt",
            lastSourceSha256: sha256,
            lastSourceMtimeMs: entry.mtimeMs,
            lastSourceSize: entry.size,
            lastExportHashByLang: existingCursor?.lastExportHashByLang ?? {},
            writtenOutputPaths: existingCursor?.writtenOutputPaths ?? [],
            lastSyncedAt: nowIso,
          }
          dirty = true
          if (primary.revised || existingCursor) {
            stats.sourcesRevised++
            for (const r of results) revisedFileIds.add(r.fileId)
          } else {
            stats.sourcesImported++
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        stats.errors.push(`${entry.relPath}: ${msg}`)
      }
    }
  }

  // ── 2. Aquilla translations → local output subfolder ───────────────────────
  const shouldWriteBack =
    link.writeBackEnabled &&
    (!opts.skipWriteBack || (opts.writeBackRevisedOnly === true && revisedFileIds.size > 0))
  if (shouldWriteBack) {
    const trackedSources = new Set(Object.keys(nextMappings))
    const templateCheck = validateOutputTemplate(link.outputTemplate, {
      sourceRelPaths: [...trackedSources],
    })
    if (!templateCheck.ok) {
      stats.errors.push(t("importExport.localFolder.invalidTemplate", { reason: outputTemplateErrorText(templateCheck.error, t) }))
    } else {
      const lanes = resolveLanesForWriteBack(link, opts.projectTargetLanes)
      const exportFileFilter: ReadonlySet<string> | null = opts.skipWriteBack
        ? opts.onlyExportFileIds
          ? new Set([...revisedFileIds].filter((id) => opts.onlyExportFileIds!.has(id)))
          : revisedFileIds
        : opts.onlyExportFileIds ?? null
      for (const [relPath, cursor] of Object.entries(nextMappings)) {
        if (exportFileFilter && !exportFileFilter.has(cursor.fileId)) {
          continue
        }
        for (const lane of lanes) {
          try {
            const exported = await deps.exportTranslation({
              fileId: cursor.fileId,
              fileName: cursor.fileName,
              sourceExt: cursor.sourceExt,
              lane,
              validatedOnly: link.validatedOnly,
            })
            if (!exported) {
              stats.translationsSkipped++
              continue
            }
            const exportHash = await hashFn(exported.bytes)
            const outPath = resolveOutputPath(link.outputTemplate, {
              relPath,
              fileName: cursor.fileName,
              lang: lane.lang,
              exportExt: exported.ext,
            })

            // The template check uses the source extension; an exporter that
            // changes it could still land on another tracked source. Never write there.
            if (trackedSources.has(outPath)) {
              stats.errors.push(`export ${relPath} (${lane.lang}): refusing to overwrite source file ${outPath}`)
              continue
            }

            // Skip writing if identical bytes were already written to this exact output path.
            if (
              cursor.lastExportHashByLang[lane.lang] === exportHash &&
              cursor.writtenOutputPaths.includes(outPath)
            ) {
              stats.translationsSkipped++
              continue
            }

            // Register output path BEFORE writing so the live watcher ignores it immediately.
            writtenOutputs.add(outPath)
            if (!cursor.writtenOutputPaths.includes(outPath)) {
              cursor.writtenOutputPaths.push(outPath)
            }

            await adapter.writeFile(outPath, exported.bytes)
            cursor.lastExportHashByLang[lane.lang] = exportHash
            cursor.lastSyncedAt = nowIso
            dirty = true
            stats.translationsWritten++
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            stats.errors.push(`export ${relPath} (${lane.lang}): ${msg}`)
          }
        }
      }
    }
  }

  const nextError = stats.errors.length > 0 ? stats.errors[0] : null
  const updatedLink: LocalFolderLink = {
    ...link,
    fileMappings: nextMappings,
    lastSyncAt: nowIso,
    lastError: nextError,
  }

  if (dirty || link.lastError !== nextError || !link.lastSyncAt) {
    await deps.saveLink(updatedLink)
  }

  return { link: updatedLink, stats }
}
