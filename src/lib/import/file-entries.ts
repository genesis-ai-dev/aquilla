// Browser adapter: turn a user's file selection into ProjectEntry[] for the
// Paratext detector. Kept separate from parsers/paratext-project.ts (which is
// pure + node-testable) because this touches the File API + JSZip.

import { isRequiredProjectEntry, type ProjectEntryCollection } from "../parsers/paratext-project"
import { MAX_SOURCE_ARTIFACT_BYTES } from "../../../shared/import-contract"
import { detectFileType, isMediaFileType } from "../parsers/types"
import { assertSafeZipArchive } from "../parsers/zip-safety"
import { KeyedError } from "../errors/localized-error"

/** AQU-1406: a Paratext export from a PTXprint machine can carry a helper file
 *  whose ZIP size metadata is unreadable. Support material is not worth failing
 *  an import over — only a book file or the project metadata is. */
const NOT_SCRIPTURE_CONTENT = "skipped (not scripture content)"

type FileWithPath = File & { webkitRelativePath?: string }
const ZIP_EPOCH = new Date("1980-01-01T00:00:00.000Z")

function relativePath(file: FileWithPath): string {
  return file.webkitRelativePath || file.name
}

/**
 * Convert a file selection into project entries:
 *  - a single .zip → expand its members (a zipped Paratext project)
 *  - a folder selection (webkitdirectory) or multi-select → each file, keyed
 *    by its relative path so nested Settings.xml/BookNames.xml are found.
 */
export async function filesToProjectEntries(files: File[]): Promise<ProjectEntryCollection> {
  if (files.length === 1 && /\.zip$/i.test(files[0].name)) {
    if (files[0].size === 0) throw new KeyedError("The selected Paratext ZIP is empty.", "error.upload.emptyFile")
    if (files[0].size > MAX_SOURCE_ARTIFACT_BYTES) {
      throw new KeyedError("The selected Paratext ZIP exceeds the 95 MB import limit.", "importExport.errors.filesTooLarge", { limit: 95 })
    }
    const JSZip = (await import("jszip")).default
    const originalBytes = await files[0].arrayBuffer()
    const zip = await JSZip.loadAsync(originalBytes)
    const { skipped } = assertSafeZipArchive(zip, "Paratext ZIP", {
      isOptionalEntry: (name) => !isRequiredProjectEntry(name),
    })
    const skippedNames = new Set(skipped)
    const entries: ProjectEntryCollection = []
    zip.forEach((path, entry) => {
      if (entry.dir) return
      if (skippedNames.has(path) || skippedNames.has(entry.name)) return
      entries.push({
        name: path,
        text: () => entry.async("string"),
        bytes: () => entry.async("arraybuffer"),
      })
    })
    if (skipped.length > 0) {
      entries.skippedEntries = skipped.map((name) => ({ name, reason: NOT_SCRIPTURE_CONTENT }))
    }
    entries.sourceArtifact = {
      name: files[0].name,
      format: "paratext-project",
      bytes: async () => originalBytes,
    }
    return entries
  }
  if (files.length > 10_000) throw new KeyedError("The selected folder contains too many files.", "importExport.errors.tooManyFiles", { limit: 10_000 })
  // The caps guard what is read here as text (a project's files). A film or
  // recording is never read here, and has its own 2 GB ceiling where it is
  // uploaded, so it doesn't count (AQU-2344: a dropped episode was refused).
  const textual = files.filter((file) => {
    const type = detectFileType(file.name)
    return !(type && isMediaFileType(type))
  })
  if (textual.some((file) => file.size > 128 * 1024 * 1024)) {
    throw new KeyedError("The selected folder contains a file larger than 128 MB.", "importExport.errors.oneFileTooLarge", { limit: 128 })
  }
  if (textual.reduce((total, file) => total + file.size, 0) > 512 * 1024 * 1024) {
    throw new KeyedError("The selected folder expands beyond the 512 MB safety limit.", "importExport.errors.filesTooLarge", { limit: 512 })
  }
  const entries = files.map((f) => ({
    name: relativePath(f as FileWithPath),
    text: () => f.text(),
    bytes: () => f.arrayBuffer(),
  })) as ProjectEntryCollection
  if (files.length > 1 || files.some((file) => Boolean((file as FileWithPath).webkitRelativePath))) {
    const firstPath = (files[0] as FileWithPath | undefined)?.webkitRelativePath
    const rootName = firstPath?.split("/")[0] || "paratext-project"
    entries.sourceArtifact = {
      name: `${rootName}.zip`,
      format: "paratext-project",
      bytes: async () => {
        const JSZip = (await import("jszip")).default
        const zip = new JSZip()
        // Browser file pickers do not guarantee enumeration order, and JSZip
        // otherwise stamps entries with the current time. Sort paths and use
        // the ZIP epoch so the same folder produces the same checksum on every
        // retry, independent of OS/picker order.
        const ordered = [...files].sort((left, right) =>
          relativePath(left as FileWithPath).localeCompare(relativePath(right as FileWithPath)),
        )
        for (const file of ordered) {
          const path = relativePath(file as FileWithPath)
          zip.file(path, await file.arrayBuffer(), { date: ZIP_EPOCH, createFolders: false })
        }
        return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE", compressionOptions: { level: 6 } })
      },
    }
  }
  return entries
}
