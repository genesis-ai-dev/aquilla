/**
 * AQU-2673: the header action batches whole books. A book is a file that
 * carries a book code — or, for scripture-capable files uploaded before
 * plain USFM imports persisted `bookCode` (and migrated Codex files without
 * one), the code read off its name via `fileBookCode`, matching the sidebar's
 * OT/NT grouping. The open-file dialog does not switch files; this list is
 * the other level.
 */
import { compareByCanonicalBookOrder, getBookName } from "@/lib/file-labeling/bible-book-names"
import { fileBookCode } from "@/lib/sidebar/group-by-corpus"

export interface BatchBookFile {
  id: string
  name: string
  bookCode?: string | null
  type?: string
  hasScriptureContent?: boolean
}

export interface BatchBook {
  id: string
  bookCode: string
  /** The book name, with the file name beside it when two files share a code. */
  name: string
}

function resolvedBookCode(file: BatchBookFile): string | undefined {
  const stored = file.bookCode?.trim()
  const code = fileBookCode({
    name: file.name,
    bookCode: stored || undefined,
    type: file.type,
    hasScriptureContent: file.hasScriptureContent,
  })
  return code?.trim().toUpperCase() || undefined
}

export function listBatchBooks(files: readonly BatchBookFile[]): BatchBook[] {
  const withCode: Array<{ file: BatchBookFile; code: string }> = []
  for (const file of files) {
    const code = resolvedBookCode(file)
    if (code) withCode.push({ file, code })
  }
  const counts = new Map<string, number>()
  for (const { code } of withCode) {
    counts.set(code, (counts.get(code) ?? 0) + 1)
  }
  return [...withCode]
    .sort((a, b) => compareByCanonicalBookOrder(a.code, b.code) || a.file.name.localeCompare(b.file.name))
    .map(({ file, code }) => {
      const book = getBookName(code) ?? code
      const shared = (counts.get(code) ?? 0) > 1
      return { id: file.id, bookCode: code, name: shared ? file.name : book }
    })
}
