/**
 * Single-file round-trip exporter used by Local Folder Sync write-back.
 *
 * Fetches all paired cells for `(projectId, fileId, targetLang)` from the
 * sync-worker and runs Aquilla's real format exporter matching the original
 * source file extension, honoring `validatedOnly` and hidden cells.
 */

import { buildCellData, type CellData } from "@/hooks/useCells"
import { fetchFileCells } from "@/lib/sync/cells-read"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { fetchRemovedCells, fetchSourceSidecar } from "@/lib/sync/source-export"
import {
  hiddenRoundTripRemovals,
  isHiddenFromExport,
  isValidatedForExport,
  scopeCellsForExport,
  scopeRoundTripCells,
  type ExportContentMode,
} from "@/lib/export/validation-scope"
import { exportPlainTextStructured } from "@/lib/export/exporters/plaintext"
import { exportMarkdownStructured } from "@/lib/export/exporters/markdown"
import { exportHtml } from "@/lib/export/exporters/html"
import { exportTsv } from "@/lib/export/exporters/tsv"
import { exportCsv } from "@/lib/export/exporters/csv"
import { exportXliff12Structured } from "@/lib/export/exporters/xliff12-structured"
import { exportTmxStructured } from "@/lib/export/exporters/tmx-structured"
import { exportSrt } from "@/lib/export/exporters/srt"
import { exportVtt } from "@/lib/export/exporters/vtt"

export interface ExportFileForLocalSyncArgs {
  projectId: string
  fileId: string
  fileName: string
  /** Lowercase extension with leading dot (e.g. ".usfm", ".docx", ".md"). */
  sourceExt: string
  sourceLanguage: string
  targetLanguage: string
  /** Lane parameter passed to sync-worker reads/exports (`""` for default/legacy lane). */
  laneParam: string
  validatedOnly: boolean
  requiredValidations?: number
  username?: string
  getToken: (fileId: string) => Promise<string | null>
}

export interface ExportedLocalFile {
  bytes: Uint8Array
  /** Extension including leading dot (matches source format where lossless). */
  ext: string
}

async function fetchAllFileCells(
  projectId: string,
  fileId: string,
  laneParam: string,
  jwt: string,
): Promise<CellRow[]> {
  const rows: CellRow[] = []
  let cursor: string | undefined
  for (let page = 0; page < 200; page++) {
    const res = await fetchFileCells(
      projectId,
      fileId,
      {
        paired: true,
        limit: 1000,
        cursor,
        ...(laneParam ? { lane: laneParam } : {}),
      },
      jwt,
    )
    rows.push(...res.cells)
    if (!res.nextCursor) break
    cursor = res.nextCursor
  }
  return rows
}

function pairCellRowsToCellData(
  rows: readonly CellRow[],
  fileId: string,
  username: string,
  requiredValidations: number,
): CellData[] {
  const order: string[] = []
  const sources = new Map<string, CellRow>()
  const targets = new Map<string, CellRow>()

  for (const row of rows) {
    if (!sources.has(row.cellId) && !targets.has(row.cellId)) {
      order.push(row.cellId)
    }
    if (row.side === "source") {
      sources.set(row.cellId, row)
    } else if (row.side === "target") {
      targets.set(row.cellId, row)
    }
  }

  return order.map((cellId) =>
    buildCellData(
      cellId,
      sources.get(cellId),
      targets.get(cellId),
      fileId,
      username,
      requiredValidations,
      undefined,
    ),
  )
}

function hasQualifyingTranslation(cells: readonly CellData[], mode: ExportContentMode): boolean {
  return cells.some((c) => {
    if (isHiddenFromExport(c)) return false
    if (!c.translated.trim()) return false
    if (mode === "validated-only" && !isValidatedForExport(c)) return false
    return true
  })
}

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer())
}

/**
 * Export one project file for one target language as raw bytes ready to write
 * to the linked local folder. Returns `null` when the file has no qualifying
 * translations yet (so Aquilla doesn't clutter the folder with untranslated files).
 */
export async function exportFileForLocalSync(
  args: ExportFileForLocalSyncArgs,
): Promise<ExportedLocalFile | null> {
  const jwt = await args.getToken(args.fileId)
  if (!jwt) {
    throw new Error("Could not get a sync token for translation export.")
  }

  const mode: ExportContentMode = args.validatedOnly ? "validated-only" : "current"
  const rows = await fetchAllFileCells(args.projectId, args.fileId, args.laneParam, jwt)
  const cells = pairCellRowsToCellData(
    rows,
    args.fileId,
    args.username ?? "",
    args.requiredValidations ?? 1,
  )

  if (!hasQualifyingTranslation(cells, mode)) {
    return null
  }

  const ext = (args.sourceExt || ".txt").toLowerCase()

  // USFM / Paratext Scripture: server-side surgical injection preserves all markers.
  if (ext === ".usfm" || ext === ".sfm" || ext === ".usx") {
    const buf = await fetchSourceSidecar({
      projectId: args.projectId,
      fileId: args.fileId,
      targetLang: args.laneParam || undefined,
      validatedOnly: args.validatedOnly,
      getToken: args.getToken,
    })
    return { bytes: new Uint8Array(buf), ext: ext === ".usx" ? ".usfm" : ext }
  }

  // Round-trip package formats (DOCX, PPTX, IDML): inject into original sidecar bytes.
  if (ext === ".docx") {
    const [rawBytes, removedFromServer] = await Promise.all([
      fetchSourceSidecar({
        projectId: args.projectId,
        fileId: args.fileId,
        targetLang: args.laneParam || undefined,
        getToken: args.getToken,
      }),
      fetchRemovedCells({ projectId: args.projectId, fileId: args.fileId, getToken: args.getToken }),
    ])
    const { exportDocx } = await import("@/lib/export/exporters/docx")
    const removedCells = [...removedFromServer, ...hiddenRoundTripRemovals(cells)]
    const result = await exportDocx(rawBytes, scopeRoundTripCells(cells, mode), { removedCells })
    return { bytes: await blobToUint8Array(result.blob), ext: ".docx" }
  }

  if (ext === ".pptx") {
    const [rawBytes, removedFromServer] = await Promise.all([
      fetchSourceSidecar({
        projectId: args.projectId,
        fileId: args.fileId,
        targetLang: args.laneParam || undefined,
        getToken: args.getToken,
      }),
      fetchRemovedCells({ projectId: args.projectId, fileId: args.fileId, getToken: args.getToken }),
    ])
    const { exportPptx } = await import("@/lib/export/exporters/pptx")
    const removedCells = [...removedFromServer, ...hiddenRoundTripRemovals(cells)]
    const result = await exportPptx(rawBytes, scopeRoundTripCells(cells, mode), { removedCells })
    return { bytes: await blobToUint8Array(result.blob), ext: ".pptx" }
  }

  if (ext === ".idml") {
    const rawBytes = await fetchSourceSidecar({
      projectId: args.projectId,
      fileId: args.fileId,
      targetLang: args.laneParam || undefined,
      getToken: args.getToken,
    })
    const { exportIdml } = await import("@/lib/export/exporters/idml")
    const result = await exportIdml(rawBytes, scopeRoundTripCells(cells, mode))
    return { bytes: await blobToUint8Array(result.blob), ext: ".idml" }
  }

  const scoped = scopeCellsForExport(cells, mode)
  if (scoped.length === 0) return null

  switch (ext) {
    case ".md":
    case ".markdown":
      return { bytes: await blobToUint8Array(exportMarkdownStructured(scoped)), ext: ".md" }
    case ".html":
    case ".htm":
      return {
        bytes: await blobToUint8Array(
          exportHtml(scoped, {
            fileName: args.fileName,
            validatedOnly: args.validatedOnly,
            lang: args.targetLanguage,
          }),
        ),
        ext: ".html",
      }
    case ".srt":
      return { bytes: await blobToUint8Array(exportSrt(scoped)), ext: ".srt" }
    case ".vtt":
      return { bytes: await blobToUint8Array(exportVtt(scoped, undefined)), ext: ".vtt" }
    case ".xlf":
    case ".xliff":
      return {
        bytes: await blobToUint8Array(
          exportXliff12Structured(scoped, args.sourceLanguage, args.targetLanguage),
        ),
        ext: ext,
      }
    case ".tmx":
      return {
        bytes: await blobToUint8Array(
          exportTmxStructured(scoped, args.sourceLanguage, args.targetLanguage),
        ),
        ext: ".tmx",
      }
    case ".tsv":
      return { bytes: await blobToUint8Array(exportTsv(scoped)), ext: ".tsv" }
    case ".csv":
      return { bytes: await blobToUint8Array(exportCsv(scoped)), ext: ".csv" }
    default:
      return { bytes: await blobToUint8Array(exportPlainTextStructured(scoped)), ext: ".txt" }
  }
}
