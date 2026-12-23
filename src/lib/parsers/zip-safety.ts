import type JSZip from "jszip"
import { MAX_SOURCE_ARTIFACT_BYTES } from "../../../shared/import-contract"
import type { ZipLiteArchive } from "./zip-lite"
import { KeyedError } from "../errors/localized-error"

const MAX_ARCHIVE_ENTRIES = 10_000
const MAX_ARCHIVE_ENTRY_BYTES = 128 * 1024 * 1024
const MAX_ARCHIVE_TOTAL_BYTES = 512 * 1024 * 1024
const MAX_COMPRESSION_RATIO = 1_000

interface LoadedZipMetadata {
  compressedSize?: number
  uncompressedSize?: number
}

interface LoadedZipEntry {
  dir: boolean
  name: string
  unsafeOriginalName?: string
  _data?: LoadedZipMetadata
}

export interface ZipArchiveSafetyOptions {
  /**
   * Members the importer does not need. When one of these carries unreadable
   * size metadata it is reported as skipped instead of failing the whole
   * archive (AQU-1406). Path-traversal, entry-count, per-entry size and
   * compression-ratio limits still apply to every member that is kept.
   */
  isOptionalEntry?: (name: string) => boolean
}

export interface ZipArchiveSafetyReport {
  /** Optional members excluded because their size metadata is unreadable. */
  skipped: string[]
}

export function assertSafeArchiveInputSize(byteLength: number, label: string): void {
  if (byteLength === 0) throw new KeyedError(`${label} is empty.`, "error.upload.emptyFile")
  if (byteLength > MAX_SOURCE_ARTIFACT_BYTES) {
    throw new KeyedError(`${label} exceeds the 95 MB import limit.`, "importExport.errors.filesTooLarge", { limit: 95 })
  }
}

/**
 * Validate central-directory metadata before any member is decompressed.
 * JSZip intentionally exposes loaded entry sizes only through its internal
 * data object; keep this small adapter isolated so every browser ZIP importer
 * applies the same bomb/path/entry-count policy.
 */
export function assertSafeZipArchive(
  archive: JSZip,
  label: string,
  options?: ZipArchiveSafetyOptions,
): ZipArchiveSafetyReport {
  const entries = Object.values(archive.files) as LoadedZipEntry[]
  if (entries.length > MAX_ARCHIVE_ENTRIES) {
    throw new KeyedError(`${label} contains too many archive entries (maximum ${MAX_ARCHIVE_ENTRIES.toLocaleString()}).`, "importExport.errors.tooManyFiles", { limit: MAX_ARCHIVE_ENTRIES })
  }

  const skipped: string[] = []
  let totalUncompressed = 0
  let totalCompressed = 0
  for (const entry of entries) {
    if (entry.dir) continue
    // Traversal is rejected for every member, needed or not — a path this
    // archive should never contain is a reason to refuse it, not to skip on.
    if (entry.unsafeOriginalName && entry.unsafeOriginalName !== entry.name) {
      throw new KeyedError(`${label} contains an unsafe archive path: ${entry.unsafeOriginalName}`, "importExport.errors.archiveUnsafe")
    }
    const uncompressed = entry._data?.uncompressedSize
    const compressed = entry._data?.compressedSize
    const sizeUnreadable =
      !Number.isSafeInteger(uncompressed) || uncompressed! < 0 ||
      !Number.isSafeInteger(compressed) || compressed! < 0
    // An unreadable member the importer never reads: leave it out and let the
    // import continue. Its (unknown) size is excluded from the bomb totals.
    if (sizeUnreadable && options?.isOptionalEntry?.(entry.name)) {
      skipped.push(entry.name)
      continue
    }
    if (!Number.isSafeInteger(uncompressed) || uncompressed! < 0) {
      throw new KeyedError(`${label} contains an entry with invalid size metadata: ${entry.name}`, "importExport.errors.archiveUnsafe")
    }
    if (!Number.isSafeInteger(compressed) || compressed! < 0) {
      throw new KeyedError(`${label} contains an entry with invalid compressed-size metadata: ${entry.name}`, "importExport.errors.archiveUnsafe")
    }
    if (uncompressed! > MAX_ARCHIVE_ENTRY_BYTES) {
      throw new KeyedError(`${label} contains an archive entry larger than 128 MB: ${entry.name}`, "importExport.errors.oneFileTooLarge", { limit: 128 })
    }
    totalUncompressed += uncompressed!
    totalCompressed += compressed!
    if (totalUncompressed > MAX_ARCHIVE_TOTAL_BYTES) {
      throw new KeyedError(`${label} expands beyond the 512 MB safety limit.`, "importExport.errors.filesTooLarge", { limit: 512 })
    }
  }

  if (totalCompressed > 0 && totalUncompressed / totalCompressed > MAX_COMPRESSION_RATIO) {
    throw new KeyedError(`${label} has an unsafe compression ratio.`, "importExport.errors.archiveUnsafe")
  }

  return { skipped }
}

/**
 * The same bomb/path/entry-count policy for a `zip-lite` archive (AQU-1237).
 *
 * `zip-lite` reads the central directory verbatim rather than sanitizing paths
 * the way JSZip does, so traversal is rejected here by inspecting the recorded
 * name directly instead of comparing against a sanitized one. Sizes come from
 * the central directory and are therefore available BEFORE any member is
 * inflated — same guarantee the JSZip variant relies on.
 */
export function assertSafeZipLiteArchive(archive: ZipLiteArchive, label: string): void {
  if (archive.entries.length > MAX_ARCHIVE_ENTRIES) {
    throw new KeyedError(`${label} contains too many archive entries (maximum ${MAX_ARCHIVE_ENTRIES.toLocaleString()}).`, "importExport.errors.tooManyFiles", { limit: MAX_ARCHIVE_ENTRIES })
  }

  let totalUncompressed = 0
  let totalCompressed = 0
  for (const entry of archive.entries) {
    if (isUnsafeArchivePath(entry.name)) {
      throw new KeyedError(`${label} contains an unsafe archive path: ${entry.name}`, "importExport.errors.archiveUnsafe")
    }
    if (entry.isDirectory) continue
    if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) {
      throw new KeyedError(`${label} contains an entry with invalid size metadata: ${entry.name}`, "importExport.errors.archiveUnsafe")
    }
    if (!Number.isSafeInteger(entry.compressedSize) || entry.compressedSize < 0) {
      throw new KeyedError(`${label} contains an entry with invalid compressed-size metadata: ${entry.name}`, "importExport.errors.archiveUnsafe")
    }
    if (entry.uncompressedSize > MAX_ARCHIVE_ENTRY_BYTES) {
      throw new KeyedError(`${label} contains an archive entry larger than 128 MB: ${entry.name}`, "importExport.errors.oneFileTooLarge", { limit: 128 })
    }
    totalUncompressed += entry.uncompressedSize
    totalCompressed += entry.compressedSize
    if (totalUncompressed > MAX_ARCHIVE_TOTAL_BYTES) {
      throw new KeyedError(`${label} expands beyond the 512 MB safety limit.`, "importExport.errors.filesTooLarge", { limit: 512 })
    }
  }

  if (totalCompressed > 0 && totalUncompressed / totalCompressed > MAX_COMPRESSION_RATIO) {
    throw new KeyedError(`${label} has an unsafe compression ratio.`, "importExport.errors.archiveUnsafe")
  }
}

/** Absolute paths, drive letters, backslash separators, and `..` traversal. */
export function isUnsafeArchivePath(name: string): boolean {
  if (name.startsWith("/") || name.startsWith("\\")) return true
  if (/^[a-zA-Z]:/.test(name)) return true
  if (name.includes("\\")) return true
  return name.split("/").some((segment) => segment === "..")
}
