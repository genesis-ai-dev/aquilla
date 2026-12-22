import type {
  OrgFileDiffSummary,
  OrgFileExportPreviewCellDto,
  OrgFileExportPreviewRemovedDto,
} from "../../../../shared/org-files"
import type { CellData } from "@/hooks/useCells"
import {
  countReimportDiff,
  type ReimportChangeCounts,
  type ReimportCountedCell,
} from "@/lib/import/reimport-diff"
import { detectFileType, type FileType, type TranslatableString } from "@/lib/parsers/types"
import type { RemovedCellRecord } from "@/lib/sync/source-export"

export interface ParsedOrgFilePreviewData {
  fileType: FileType | null
  parseable: boolean
  countedCells: ReimportCountedCell[]
  cells: CellData[]
  rawText: string | null
}

function buildCellMetadata(s: TranslatableString): Record<string, unknown> | null {
  const base: Record<string, unknown> = s.metadata ? { ...s.metadata } : {}
  if (s.sourceLocator) {
    const prev =
      typeof base.aquillaImport === "object" && base.aquillaImport !== null
        ? (base.aquillaImport as Record<string, unknown>)
        : {}
    base.aquillaImport = { ...prev, sourceLocator: s.sourceLocator }
  }
  if (s.paragraphStart) base.paragraphStart = true
  if (s.paragraphMarker) base.paragraphMarker = s.paragraphMarker
  return Object.keys(base).length > 0 ? base : null
}

function makeCellData(args: {
  id: string
  fileId: string
  original: string
  originalHtml?: string
  translated?: string
  translatedHtml?: string
  context?: string
  type?: string | null
  globalReferences?: string[]
  hidden?: boolean
  metadata?: Record<string, unknown> | null
}): CellData {
  const translated = args.translated ?? ""
  return {
    id: args.id,
    fileId: args.fileId,
    original: args.original,
    ...(args.originalHtml !== undefined ? { originalHtml: args.originalHtml } : {}),
    translated,
    ...(args.translatedHtml !== undefined ? { translatedHtml: args.translatedHtml } : {}),
    context: args.context ?? "",
    group: args.globalReferences?.[0] ?? "",
    ...(args.globalReferences ? { globalReferences: args.globalReferences } : {}),
    type: args.type ?? "text",
    status: translated.trim() ? "unvalidated" : "empty",
    validationStatus: translated.trim() ? "none" : "empty",
    activeValidators: [],
    validationHistory: [],
    history: [],
    threads: [],
    ...(args.hidden !== undefined ? { hidden: args.hidden } : {}),
    ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
  }
}

function decodeUtf8IfText(bytes: ArrayBuffer): string | null {
  const view = new Uint8Array(bytes)
  const sampleLen = Math.min(view.byteLength, 4096)
  for (let i = 0; i < sampleLen; i++) {
    if (view[i] === 0) return null
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes)
}

export async function parseOrgFileBytesToPreviewData(
  bytes: ArrayBuffer,
  fileName: string,
): Promise<ParsedOrgFilePreviewData> {
  const fileType = detectFileType(fileName)
  const textFormats = new Set<FileType>([
    "txt",
    "md",
    "json",
    "po",
    "properties",
    "obs",
    "vtt",
    "srt",
    "sbv",
    "csv",
    "tsv",
    "usfm",
    "html",
    "xliff",
    "tmx",
  ])

  let rawText: string | null = null
  if (!fileType || textFormats.has(fileType)) {
    rawText = decodeUtf8IfText(bytes)
  }

  if (fileType) {
    try {
      const { parseFile } = await import("@/lib/import")
      const file = new File([bytes], fileName)
      const results = await parseFile(file, fileType)
      const countedCells: ReimportCountedCell[] = []
      const cells: CellData[] = []
      let prevId: string | null = null
      for (const result of results) {
        if (result.rawSource && rawText == null) {
          rawText = result.rawSource
        }
        for (const s of result.strings) {
          const metadata = buildCellMetadata(s)
          const canonicalRef = s.globalReferences?.[0] ?? null
          countedCells.push({
            cellId: s.id,
            value: s.original,
            valueHtml: s.originalHtml ?? null,
            canonicalRef,
            anchorCellId: prevId,
            metadata: metadata ?? undefined,
          })
          cells.push(
            makeCellData({
              id: s.id,
              fileId: fileName,
              original: s.original,
              originalHtml: s.originalHtml,
              context: s.context,
              type: s.type,
              globalReferences: s.globalReferences,
              metadata,
            }),
          )
          prevId = s.id
        }
      }
      return {
        fileType,
        parseable: true,
        countedCells,
        cells,
        rawText,
      }
    } catch {
      // Fall through to plain-line text handling below if UTF-8 text.
    }
  }

  if (rawText != null) {
    const lines = rawText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    const countedCells: ReimportCountedCell[] = lines.map((line, idx) => ({
      cellId: `line-${idx + 1}`,
      value: line,
      anchorCellId: idx > 0 ? `line-${idx}` : null,
    }))
    const cells: CellData[] = lines.map((line, idx) =>
      makeCellData({
        id: `line-${idx + 1}`,
        fileId: fileName,
        original: line,
      }),
    )
    return {
      fileType,
      parseable: true,
      countedCells,
      cells,
      rawText,
    }
  }

  return {
    fileType,
    parseable: false,
    countedCells: [],
    cells: [],
    rawText: null,
  }
}

export async function computeOrgFileVersionDiff(
  prevBytes: ArrayBuffer,
  prevName: string,
  nextBytes: ArrayBuffer,
  nextName: string,
): Promise<{
  parseable: boolean
  summary: OrgFileDiffSummary
  changes: ReimportChangeCounts
}> {
  const [prevParsed, nextParsed] = await Promise.all([
    parseOrgFileBytesToPreviewData(prevBytes, prevName),
    parseOrgFileBytesToPreviewData(nextBytes, nextName),
  ])

  const byteDelta = nextBytes.byteLength - prevBytes.byteLength
  if (!prevParsed.parseable || !nextParsed.parseable) {
    const sameBytes = bytesEqual(prevBytes, nextBytes)
    return {
      parseable: false,
      summary: {
        added: 0,
        updated: 0,
        removed: 0,
        unitCount: 0,
        byteDelta,
        unchanged: sameBytes,
      },
      changes: {
        added: 0,
        updated: 0,
        removed: 0,
        addedCells: [],
        updatedCells: [],
        removedCells: [],
      },
    }
  }

  const changes = countReimportDiff(nextParsed.countedCells, prevParsed.countedCells)
  const unchanged =
    changes.added === 0 &&
    changes.updated === 0 &&
    changes.removed === 0 &&
    bytesEqual(prevBytes, nextBytes)

  return {
    parseable: true,
    summary: {
      added: changes.added,
      updated: changes.updated,
      removed: changes.removed,
      unitCount: nextParsed.countedCells.length,
      byteDelta,
      unchanged,
    },
    changes,
  }
}

function bytesEqual(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false
  const av = new Uint8Array(a)
  const bv = new Uint8Array(b)
  for (let i = 0; i < av.length; i++) {
    if (av[i] !== bv[i]) return false
  }
  return true
}

export function exportCellsToPlainPreview(
  cells: readonly OrgFileExportPreviewCellDto[],
  fileId: string,
): CellData[] {
  return cells.map((cell) =>
    makeCellData({
      id: cell.id,
      fileId,
      original: cell.source,
      ...(cell.sourceHtml ? { originalHtml: cell.sourceHtml } : {}),
      translated: cell.translated,
      ...(cell.translatedHtml ? { translatedHtml: cell.translatedHtml } : {}),
      type: cell.type,
      ...(cell.canonicalRef ? { globalReferences: [cell.canonicalRef] } : {}),
      hidden: cell.hidden,
      metadata: cell.metadata,
    }),
  )
}

export function exportRemovedToRecords(
  removed: readonly OrgFileExportPreviewRemovedDto[],
): RemovedCellRecord[] {
  return removed.map((r) => ({
    cellId: r.cellId,
    canonicalRef: r.canonicalRef,
    metadata: r.metadata,
  }))
}
