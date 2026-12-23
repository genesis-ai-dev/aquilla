// AQU-2645: the translated `.srt` export, built on the server.
//
// Until this existed the export route handed back the stored upload for a
// subtitle file (`X-Export-Mode: raw-original`), so an Agent API / MCP
// `export_file` on an SRT came back as the original English transcript with no
// translations in it. The in-app exporter already wrote them (`exportSrt`);
// this rebuilds that output from the projection so the two agree, the same
// shape AQU-1472 gave `.txt`:
//
//   - cells in the editor's order (source rows in anchor-chain order, then
//     target-only rows in theirs), then sorted by start time, because a
//     retimed or inserted cue keeps its chain position while its clock moves
//     and a subtitle file out of time order is a broken file (AQU-646);
//   - one cue per timed cell, numbered sequentially from 1 — a cell that
//     absorbed two of the upload's cues at import carries the SPAN of both in
//     its own start/end, so it emits one cue covering both;
//   - the cue's text is the committed translation, falling back to the source
//     cue where the cell is untranslated (the same draft-export rule as USFM
//     round-trip and `exportSrt`);
//   - text decoded the way the cell store decodes it (`decodeHtmlEntities`),
//     source read through `semanticSourceText`;
//   - hidden cells leave the file, and `validatedOnly` omits every cell that
//     is not validated, both as `scopeCellsForExport` does in the app;
//   - an untimed cell cannot be a cue at all and is skipped, exactly as the
//     in-app exporter skips it;
//   - the numbering and timestamp rules come from the shared
//     `export/subtitle-serialize`, so there is no second copy to drift.
//
// Timings are read off the SOURCE row, which is where the importer wrote them
// and where the projection keeps them (a target commit never writes
// `start_ms`). A target-only row — a line someone added over a silence — has
// no source row, so its own timings are used.
//
// Like the plain-text rebuild (AQU-2383) the body comes out LF-terminated and
// BOM-less because that is what the subtitle parser normalized the upload to,
// so the caller passes the source's envelope (`detectTextFidelity`) and it is
// restored here. And for the same reason as there, the caller needs to know
// whether this rebuild says anything the upload does not — a rebuild
// renumbers cues and rewrites every timestamp to strict `HH:MM:SS,mmm`, which
// is the wrong answer for a target nobody has touched:
//
//   - a translation went into a cue (`translatedCues`), or
//   - a cue was left out (`droppedCues`) — hidden in the editor, or filtered
//     by `validatedOnly`.
//
// Both have to be absent before the route may serve the stored bytes instead.

import { walkAnchorChain } from "./cells-read-route"
import { targetLaneDualReadBinds, targetLaneDualReadSql } from "./lane-id-sql"
import { loadVirtualSourceFile, type ManifestR2Bucket } from "../../../db/shared/virtual-source-store"
import { decodeHtmlEntities } from "../../../src/lib/html-entities"
import { semanticSourceText } from "../../../src/lib/semantic-source-text"
import { isUserAddedLine } from "../../../src/lib/timeline/user-line-origin"
import { serializeSrt, type SubtitleCue } from "../../../src/lib/export/subtitle-serialize"
import {
  applyTextFidelity,
  NORMALIZED_TEXT_FIDELITY,
  type TextFidelity,
} from "../../../src/lib/export/text-fidelity"

interface CellRow {
  cell_id: string
  anchor_cell_id: string | null
  event_id: string
  value: string | null
  canonical_ref: string | null
  medium: string | null
  transcription: string | null
  validated: number | null
  hidden_at: number | string | null
  start_ms: number | string | null
  end_ms: number | string | null
  metadata: Record<string, unknown> | string | null
}

const COLUMNS =
  "cell_id, anchor_cell_id, event_id, value, canonical_ref, medium, transcription, " +
  "validated, hidden_at, start_ms, end_ms, metadata"

export interface SubtitleExportOptions {
  validatedOnly?: boolean
  /** The source upload's envelope, from `detectTextFidelity` on its decoded
   *  text. Omitted when the file has no stored blob to read it from, in which
   *  case the body keeps the parser's normalized form. */
  fidelity?: TextFidelity
}

export interface SubtitleExportResult {
  /** The rebuilt SRT, in the source's line terminator and byte-order mark. */
  body: string
  /** Cues the export wrote. */
  cueCount: number
  /** Written cues carrying a committed translation for this lane. */
  translatedCues: number
  /** Cues the export left out: hidden, or filtered by `validatedOnly`. */
  droppedCues: number
  /** AQU-2645: this rebuild says nothing the upload does not, so the upload
   *  itself is the faithful export. True only when no translation went in AND
   *  no cue was left out. */
  untouched: boolean
}

/** `BIGINT` comes back as a string from some drivers; `null` stays null. */
function msValue(raw: number | string | null): number | null {
  if (raw == null) return null
  const n = typeof raw === "number" ? raw : Number(raw)
  return Number.isFinite(n) ? n : null
}

/** `metadata` is JSONB — an object from PG, a string from a driver that hands
 *  JSON back unparsed. Unreadable metadata means "not a user-added line",
 *  which only ever costs a blank cue its slot. */
function metadataOf(raw: CellRow["metadata"]): Record<string, unknown> | null {
  if (raw == null) return null
  if (typeof raw !== "string") return raw
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export async function buildSrtExport(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  lane: string,
  options: SubtitleExportOptions = {},
  r2?: ManifestR2Bucket,
): Promise<SubtitleExportResult> {
  // AQU-2459: a virtual file keeps its cues in the revision manifest, not in
  // `cells`, so the SQL read below would find none and export an empty file.
  const virtualFile = r2 ? await loadVirtualSourceFile(db, r2, projectId, fileId) : null
  const sources: { results?: CellRow[] } = virtualFile
    ? { results: virtualFile.rows }
    : await db
        .prepare(
          `SELECT ${COLUMNS} FROM cells
            WHERE project_id = ? AND file_id = ? AND side = 'source'`,
        )
        .bind(projectId, fileId)
        .all<CellRow>()
  const targets = await db
    .prepare(
      `SELECT ${COLUMNS} FROM cells
        WHERE project_id = ? AND file_id = ? AND side = 'target'
          AND ${targetLaneDualReadSql()}`,
    )
    .bind(projectId, fileId, ...targetLaneDualReadBinds(projectId, lane))
    .all<CellRow>()

  const sourceById = new Map<string, CellRow>()
  const order: string[] = []
  for (const row of walkAnchorChain(sources.results ?? [])) {
    if (sourceById.has(row.cell_id)) continue
    sourceById.set(row.cell_id, row)
    order.push(row.cell_id)
  }
  const targetById = new Map<string, CellRow>()
  for (const row of walkAnchorChain(targets.results ?? [])) {
    if (targetById.has(row.cell_id)) continue
    targetById.set(row.cell_id, row)
    if (!sourceById.has(row.cell_id)) order.push(row.cell_id)
  }

  const timed: (SubtitleCue & { chainIndex: number; translated: boolean })[] = []
  let droppedCues = 0
  for (const [chainIndex, cellId] of order.entries()) {
    const source = sourceById.get(cellId)
    const target = targetById.get(cellId)
    // Hiding is per cell and read off the SOURCE row only (AQU-1422).
    if (source?.hidden_at != null) {
      droppedCues++
      continue
    }
    const translated = decodeHtmlEntities(target?.value ?? "")
    if (options.validatedOnly && !(translated.trim() && Number(target?.validated ?? 0) !== 0)) {
      droppedCues++
      continue
    }
    const startMs = msValue(source?.start_ms ?? null) ?? msValue(target?.start_ms ?? null)
    const endMs = msValue(source?.end_ms ?? null) ?? msValue(target?.end_ms ?? null)
    // No timings, no cue — the same skip the in-app exporter makes. It is not
    // a DROPPED cue: the upload had no cue here either, so skipping it says
    // nothing the upload does not.
    if (startMs == null || endMs == null) continue
    const source_text = semanticSourceText({
      medium: target?.medium ?? source?.medium ?? "text",
      transcription: target?.transcription ?? source?.transcription ?? undefined,
      original: decodeHtmlEntities(source?.value ?? ""),
    })
    const text = (translated || source_text || "").trim()
    // Same carve-out as the in-app exporters: a line someone added keeps its
    // cue even while it is still blank, because its timing is real work.
    if (!text && !isUserAddedLine({ metadata: metadataOf(target?.metadata ?? source?.metadata ?? null) })) {
      continue
    }
    timed.push({ startMs, endMs, text, chainIndex, translated: translated.trim() !== "" })
  }

  // Time order, stable on a tie so cues sharing a start keep document order —
  // `Array.prototype.sort` is stable, and the chain index keeps it so even if
  // a future caller sorts a copy.
  timed.sort((a, b) => a.startMs - b.startMs || a.chainIndex - b.chainIndex)

  const cues: SubtitleCue[] = timed.map(({ startMs, endMs, text }) => ({ startMs, endMs, text }))
  const translatedCues = timed.filter((cue) => cue.translated).length
  return {
    body: applyTextFidelity(serializeSrt(cues), options.fidelity ?? NORMALIZED_TEXT_FIDELITY),
    cueCount: cues.length,
    translatedCues,
    droppedCues,
    untouched: translatedCues === 0 && droppedCues === 0,
  }
}
