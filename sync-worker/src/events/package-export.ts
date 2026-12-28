// Server-side round-trip package export (DOCX and IDML) for sync-worker.
//
// Shared by:
//   - GET /api/v1/projects/:projectId/files/:fileId/source?inject=1
//   - GET /api/v1/external/projects/:projectId/files/:fileId/export
//   - Server-side cloud folder sync (Google Drive / Dropbox / Box write-back)
//
// Reads paired source + target cells (supporting both Phase B virtual source
// files in R2 and materialized Postgres rows), honors hidden cells and
// `?validated=1` through `scopeRoundTripCells`, and invokes the exact same
// DOM-free exporters (`exportDocxBytes`, `exportIdmlBytes`) the browser uses.

import {
  exportIdml as exportIdmlPackage,
  parseIdml as parseIdmlPackage,
  validateExport as validateIdmlExport,
  type IdmlFormatMetadataV2,
} from '@aquilla/idml-roundtrip'
import { workerPartnerIdmlNormalizers } from '@partner-idml-normalizers'
import type { AquillaDb } from '../../../db/shim/postgres'
import { cellMetadataWireSql } from '../../../db/shared/cell-metadata-sql'
import { loadVirtualSourceFile, type ManifestR2Bucket } from '../../../db/shared/virtual-source-store'
import { decodeHtmlEntities } from '../../../src/lib/html-entities'
import { laneLanguageCode } from '../../../src/lib/lanes/lane-display'
import type { RoundTripCell } from '../../../src/lib/export/roundtrip-cell'
import { hiddenRoundTripRemovals, scopeRoundTripCells } from '../../../src/lib/export/validation-scope'
import { exportDocxBytes } from '../../../src/lib/export/exporters/docx'
import {
  exportIdmlBytes,
  IdmlWebExportError,
  type IdmlExportExecutor,
} from '../../../src/lib/export/exporters/idml-core'
import { walkAnchorChain } from './cells-read-route'
import { targetLaneDualReadBinds, targetLaneDualReadSql } from './lane-id-sql'
import { removedCellsForFile } from './removed-cells'

export { IdmlWebExportError }

interface CellRow {
  cell_id: string
  anchor_cell_id: string | null
  event_id: string
  value: string | null
  value_html: string | null
  canonical_ref: string | null
  validated: number | null
  hidden_at: number | string | null
  metadata: unknown
}

export interface PackageExportOptions {
  validatedOnly?: boolean
  targetLanguage?: string | null
}

function parseCellMetadata(raw: unknown): Record<string, unknown> | null {
  if (raw == null) return null
  let value: unknown = raw
  for (let i = 0; i < 2 && typeof value === 'string'; i++) {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function hasAnyContribution(cells: readonly RoundTripCell[]): boolean {
  return cells.some(
    (cell) => cell.translated.trim().length > 0 || (cell.translatedHtml ?? '').trim().length > 0,
  )
}

async function resolveTargetLanguage(
  db: AquillaDb,
  projectId: string,
  lane: string,
): Promise<string | null> {
  try {
    const row = await db
      .prepare(
        `SELECT language, name, lang_code, legacy_tag FROM public.lanes
          WHERE project_id = ? AND role = 'target' AND legacy_tag = ?
          LIMIT 1`,
      )
      .bind(projectId, lane)
      .first<{
        language: string | null
        name: string | null
        lang_code: string | null
        legacy_tag: string | null
      }>()
    if (!row) return null
    return laneLanguageCode(
      { role: 'target', language: row.language, name: row.name, langCode: row.lang_code },
      { role: 'target', legacyTag: row.legacy_tag ?? lane },
    )
  } catch {
    return null
  }
}

function normalizeWorkerIdmlTargetHtml(
  cellMetadata: Record<string, unknown> | null | undefined,
  sourceHtml: string,
  targetHtml: string,
  metadata: IdmlFormatMetadataV2,
): string {
  return workerPartnerIdmlNormalizers.reduce(
    (html, normalize) => normalize(cellMetadata, sourceHtml, html, metadata),
    targetHtml,
  )
}

async function loadRoundTripCells(
  db: AquillaDb,
  r2: ManifestR2Bucket,
  projectId: string,
  fileId: string,
  lane: string,
): Promise<RoundTripCell[]> {
  const columns =
    `cell_id, anchor_cell_id, event_id, value, value_html, canonical_ref, validated, hidden_at, ${cellMetadataWireSql()} AS metadata`

  const virtualFile = await loadVirtualSourceFile(db, r2, projectId, fileId)
  const sourceRows: CellRow[] = virtualFile
    ? virtualFile.rows.map((r): CellRow => ({
        cell_id: r.cell_id,
        anchor_cell_id: r.anchor_cell_id,
        event_id: r.event_id,
        value: r.value,
        value_html: r.value_html,
        canonical_ref: r.canonical_ref,
        validated: 0,
        hidden_at: r.hidden_at,
        metadata: r.metadata,
      }))
    : (
        await db
          .prepare(
            `SELECT ${columns} FROM cells
              WHERE project_id = ? AND file_id = ? AND side = 'source'
                AND tombstoned_at IS NULL`,
          )
          .bind(projectId, fileId)
          .all<CellRow>()
      ).results ?? []

  const targetsRes = await db
    .prepare(
      `SELECT ${columns} FROM cells
        WHERE project_id = ? AND file_id = ? AND side = 'target'
          AND tombstoned_at IS NULL
          AND ${targetLaneDualReadSql()}`,
    )
    .bind(projectId, fileId, ...targetLaneDualReadBinds(projectId, lane))
    .all<CellRow>()

  const sourceById = new Map<string, CellRow>()
  const order: string[] = []
  for (const row of walkAnchorChain(sourceRows)) {
    if (sourceById.has(row.cell_id)) continue
    sourceById.set(row.cell_id, row)
    order.push(row.cell_id)
  }
  const targetById = new Map<string, CellRow>()
  for (const row of walkAnchorChain(targetsRes.results ?? [])) {
    if (targetById.has(row.cell_id)) continue
    targetById.set(row.cell_id, row)
    if (!sourceById.has(row.cell_id)) order.push(row.cell_id)
  }

  return order.map((cellId): RoundTripCell => {
    const source = sourceById.get(cellId)
    const target = targetById.get(cellId)
    const sourceMeta = parseCellMetadata(source?.metadata)
    const targetMeta = parseCellMetadata(target?.metadata)
    const metadata = sourceMeta ?? targetMeta
    const rawLabel = metadata?.cellLabel
    const cellLabel = typeof rawLabel === 'string' && rawLabel !== '' ? rawLabel : undefined
    const translated = decodeHtmlEntities(target?.value ?? '')
    const original = decodeHtmlEntities(source?.value ?? '')
    const status: RoundTripCell['status'] = !translated.trim()
      ? 'empty'
      : Number(target?.validated ?? 0) !== 0
        ? 'validated'
        : 'unvalidated'

    return {
      id: cellId,
      cellLabel,
      original,
      originalHtml: source?.value_html ?? undefined,
      translated,
      translatedHtml: target?.value_html ?? undefined,
      group: target?.canonical_ref ?? source?.canonical_ref ?? '',
      status,
      hidden: source?.hidden_at != null ? true : undefined,
      metadata,
    }
  })
}

const directIdmlExecutor: IdmlExportExecutor = {
  parse: async (bytes) => {
    const { manifest, units } = await parseIdmlPackage(bytes)
    return { manifest, units }
  },
  export: (bytes, translations) =>
    exportIdmlPackage(bytes, translations, { strict: true }),
  validate: (bytes, manifest) => validateIdmlExport(bytes, manifest),
}

export async function buildDocxExport(
  db: AquillaDb,
  r2: ManifestR2Bucket,
  projectId: string,
  fileId: string,
  lane: string,
  rawBytes: Uint8Array,
  options: PackageExportOptions = {},
): Promise<{ bytes: Uint8Array; untouched: boolean; injected: number }> {
  const mode = options.validatedOnly ? 'validated-only' : 'current'
  const cells = await loadRoundTripCells(db, r2, projectId, fileId, lane)
  const scopedCells = scopeRoundTripCells(cells, mode)
  const removedFromServer = await removedCellsForFile(db, projectId, fileId, r2)
  const allRemoved = [...removedFromServer, ...hiddenRoundTripRemovals(cells)]

  if (!hasAnyContribution(scopedCells) && allRemoved.length === 0) {
    return { bytes: rawBytes, untouched: true, injected: 0 }
  }

  const targetLanguage =
    options.targetLanguage !== undefined
      ? options.targetLanguage
      : await resolveTargetLanguage(db, projectId, lane)

  const result = await exportDocxBytes(exactArrayBuffer(rawBytes), scopedCells, {
    removedCells: allRemoved,
    targetLanguage,
  })
  if (result.packageUntouched) {
    return { bytes: rawBytes, untouched: true, injected: result.injected }
  }
  return { bytes: result.bytes, untouched: false, injected: result.injected }
}

export async function buildIdmlExport(
  db: AquillaDb,
  r2: ManifestR2Bucket,
  projectId: string,
  fileId: string,
  lane: string,
  rawBytes: Uint8Array,
  options: PackageExportOptions = {},
): Promise<{ bytes: Uint8Array; untouched: boolean }> {
  const mode = options.validatedOnly ? 'validated-only' : 'current'
  const cells = await loadRoundTripCells(db, r2, projectId, fileId, lane)
  const scopedCells = scopeRoundTripCells(cells, mode)

  if (!hasAnyContribution(scopedCells)) {
    return { bytes: rawBytes, untouched: true }
  }

  const result = await exportIdmlBytes(
    exactArrayBuffer(rawBytes),
    scopedCells,
    directIdmlExecutor,
    { normalizeTargetHtml: normalizeWorkerIdmlTargetHtml },
  )
  if (result.untouched) {
    return { bytes: rawBytes, untouched: true }
  }
  return { bytes: result.bytes, untouched: false }
}
