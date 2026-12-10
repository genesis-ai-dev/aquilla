/**
 * One Codex file, planned as the Aquilla file it becomes.
 *
 * The source side is not taken from Codex. The original InDesign package is
 * read again with Aquilla's own Biblica reader, exactly as a fresh import
 * would read it, so every cell carries the protected style runs the editor and
 * the exporter expect. Codex contributes what a fresh import cannot: the
 * translations, their edit history and their validations, each paired to the
 * paragraph it translates and placed into that paragraph's runs.
 *
 * The plan is then proved by handing it to the app's IDML export and reading
 * the exported package back. A migrated file is done when that package holds
 * every translation, not when the events were accepted.
 */

import { exportIdml as exportWithSharedEngine, parseIdml, validateExport } from "@aquilla/idml-roundtrip"
import type { CellData } from "@/hooks/useCells"
import type { CodexCell, ValidationEntry } from "@/lib/codex-editor/types"
import { exportIdml, type IdmlExportExecutor } from "@/lib/export/exporters/idml"
import { buildBulkCells } from "@/lib/import"
import { normalizeTranslatableStrings, type NormalizedImportFile } from "@/lib/import/normalized-manifest"
import { orderedCodexPairCells } from "@/lib/migrate/idml"
import type { TranslatableString } from "@/lib/parsers/core-types"
import type { BulkImportCell } from "@/lib/sync/bulk-import"
import { BIBLICA_EDITIONS, BIBLICA_NOTES_PROFILE_ID } from "../editions"
import { extractBiblicaStudyNoteStrings, type BiblicaStudyNotesParseResult } from "../parsers/biblica"
import { alignCodexTarget, unstyledTarget, type AlignAsk } from "./align"
import {
  codexHiddenDecision,
  codexValueEdits,
  isLiveCodexCell,
  readCodexCellShape,
  wording,
  type CodexCellShape,
  type CodexSegment,
} from "./codex-cells"
import { pairCodexCells, type PairQuality } from "./pair-cells"
import { placeCodexTarget, type PlacementCell } from "./place-target"
import type { CodexFilePair, OriginalPackage } from "./types"

/**
 * How a translation reached its style runs. `runs` and `single` are carried
 * over from Codex and proved character by character; `model` and `heuristic`
 * are Align styles; `unstyled` kept the words but decided no formatting;
 * `pending` is still waiting for Align styles.
 */
export type PlacementOutcome = "runs" | "single" | "model" | "heuristic" | "unstyled" | "pending"

export interface PlannedCommit {
  /** Position in Codex's edit ledger, which keys the commit's event id. */
  readonly ledgerIndex: number
  readonly author?: string
  readonly timestamp?: number
  readonly value: string
  readonly valueHtml?: string
}

export interface PlannedCell {
  readonly cellId: string
  readonly codexCellId?: string
  readonly pairing?: PairQuality
  readonly source: BulkImportCell
  readonly earliestEditTs?: number
  readonly hidden?: { readonly hidden: boolean; readonly ts?: number }
  commits: PlannedCommit[]
  /** Live validations of the translation as it stands. */
  readonly validations: readonly ValidationEntry[]
  outcome?: PlacementOutcome
  /** The current translation's words, as Codex had them. */
  readonly codexWording?: string
  readonly restyledOnSave?: number
  readonly cutInsideWord?: true
  reason?: string
  notes?: readonly string[]
}

export interface UnpairedCodexCell {
  readonly cellId: string
  readonly source: string
  readonly translation: string
}

export interface ExportProof {
  readonly ok: boolean
  /** Translated paragraphs found, word for word, in the exported package. */
  readonly applied: number
  readonly error?: string
}

export interface FilePlan {
  readonly pair: CodexFilePair
  readonly original: OriginalPackage
  readonly name: string
  readonly normalized: NormalizedImportFile
  readonly bookCodes: readonly string[]
  readonly frontBackMatter: boolean
  readonly cells: PlannedCell[]
  /** Live Codex cells the package has no paragraph for. */
  readonly unpairedCodex: readonly UnpairedCodexCell[]
  readonly codexMilestones: number
  exportProof?: ExportProof
}

export const STUDY_NOTES_EDITION = BIBLICA_EDITIONS["study-notes"]

// The app exports through a worker. The same engine, called in-process.
const directExecutor: IdmlExportExecutor = {
  parse: async (bytes) => parseIdml(bytes),
  export: (bytes, translations) => exportWithSharedEngine(bytes, translations, { strict: true }),
  validate: (bytes, manifest) => validateExport(bytes, manifest),
}

function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

/** Read a package the way the "Biblica study notes" import does. */
export function readBiblicaPackage(bytes: Uint8Array): Promise<BiblicaStudyNotesParseResult> {
  return extractBiblicaStudyNoteStrings(
    arrayBufferOf(bytes),
    (buffer, profile, options) => parseIdml(buffer, profile, options),
    { splitSentences: false },
  )
}

/** Codex named re-imported files "NEW … (updated)"; the Aquilla file is just the book group. */
export function aquillaFileName(displayName: string): string {
  return displayName.replace(/^NEW\s+/i, "").replace(/\s*\(updated\)\s*$/i, "").trim() || displayName
}

/**
 * Codex notebooks that are copies of one file, as groups of their stems.
 *
 * When a package was imported again, Codex kept the earlier notebook beside
 * the new one ("ACT-REV" beside "NEW ACT-REV (updated)"), and both are still
 * in the repository. Migrating both puts the file into Aquilla twice, so two
 * notebooks cut from the same package, or that would get the same Aquilla
 * name, are reported for the operator to choose between. Which one holds the
 * translation is not something the notebooks say.
 */
export function copiesOfOneFile(
  pairs: readonly Pick<CodexFilePair, "stem" | "displayName" | "originalHash">[],
): string[][] {
  // Union-find: a notebook can link two groups, one by name and one by package.
  const parent = pairs.map((_, index) => index)
  const rootOf = (index: number): number => {
    let at = index
    while (parent[at] !== at) at = parent[at]!
    return at
  }
  const firstWith = new Map<string, number>()
  pairs.forEach((pair, index) => {
    const keys = [`name:${aquillaFileName(pair.displayName).toLowerCase()}`]
    if (pair.originalHash) keys.push(`package:${pair.originalHash}`)
    for (const key of keys) {
      const first = firstWith.get(key)
      if (first === undefined) firstWith.set(key, index)
      else parent[rootOf(index)] = rootOf(first)
    }
  })
  const groups = new Map<number, string[]>()
  pairs.forEach((pair, index) => {
    const root = rootOf(index)
    groups.set(root, [...(groups.get(root) ?? []), pair.stem])
  })
  return [...groups.values()].filter((group) => group.length > 1)
}

function earliestEditTs(cell: CodexCell | undefined): number | undefined {
  let earliest: number | undefined
  for (const edit of cell?.metadata.edits ?? []) {
    if (typeof edit.timestamp !== "number" || !Number.isFinite(edit.timestamp)) continue
    if (earliest === undefined || edit.timestamp < earliest) earliest = edit.timestamp
  }
  return earliest
}

function placementCell(string: TranslatableString): PlacementCell {
  return { id: string.id, originalHtml: string.originalHtml, metadata: string.metadata ?? null }
}

export interface PlanFileArgs {
  readonly pair: CodexFilePair
  readonly original: OriginalPackage
  readonly parsed: BiblicaStudyNotesParseResult
}

export async function planFile({ pair, original, parsed }: PlanFileArgs): Promise<FilePlan> {
  const name = aquillaFileName(pair.displayName)
  const normalized = normalizeTranslatableStrings(parsed.strings, {
    fileName: name,
    fileType: "idml",
    profileId: BIBLICA_NOTES_PROFILE_ID,
    profileVersion: "1",
    fidelity: "content-only",
  })

  const sourceById = new Map(pair.source.cells.map((cell) => [cell.metadata.id, cell]))
  const targetById = new Map((pair.target?.cells ?? []).map((cell) => [cell.metadata.id, cell]))
  const ordered = orderedCodexPairCells(pair)
  const live = ordered.filter((cell) => (
    isLiveCodexCell(cell, sourceById.get(cell.metadata.id), targetById.get(cell.metadata.id))
  ))
  const sourceShapes = live.map((cell) => readCodexCellShape((sourceById.get(cell.metadata.id) ?? cell).value ?? ""))
  const pairing = pairCodexCells(
    parsed.strings.map((string) => string.original),
    sourceShapes.map((shape) => shape.plain),
  )

  // A paired paragraph keeps the Codex cell's id, so Codex's comments and
  // audio still find their cell. The export addresses paragraphs by locator,
  // not by id, so this costs nothing.
  const strings = parsed.strings.map((string, index) => {
    const codexIndex = pairing.codexIndexByParsed[index]!
    return codexIndex >= 0 ? { ...string, id: live[codexIndex]!.metadata.id } : string
  })
  const sources = buildBulkCells(strings, { normalizedFile: normalized })

  const planCell = (index: number): PlannedCell => {
    const string = strings[index]!
    const codexIndex = pairing.codexIndexByParsed[index]!
    const base = { cellId: string.id, source: sources[index]! }
    if (codexIndex < 0) return { ...base, commits: [], validations: [] }
    const codexId = live[codexIndex]!.metadata.id
    const sourceCell = sourceById.get(codexId)
    const targetCell = targetById.get(codexId)
    const hidden = codexHiddenDecision(live[codexIndex], sourceCell, targetCell)
    const earliest = earliestEditTs(sourceCell)
    const planned: PlannedCell = {
      ...base,
      codexCellId: codexId,
      pairing: pairing.quality[index]!,
      ...(earliest !== undefined ? { earliestEditTs: earliest } : {}),
      ...(hidden ? { hidden } : {}),
      commits: [],
      validations: [],
    }
    if (!targetCell) return planned
    return planTarget(planned, placementCell(string), sourceShapes[codexIndex]!.segments, targetCell)
  }

  const cells: PlannedCell[] = []
  for (let index = 0; index < strings.length; index += 1) {
    // The DOM left behind by parsing cell HTML is only released between
    // event-loop turns; yield so a large file does not outgrow the heap.
    if (index % 25 === 24) await new Promise<void>((resolve) => setTimeout(resolve, 0))
    cells.push(planCell(index))
  }

  const unpairedCodex = pairing.unpairedCodex.map((index) => {
    const cell = live[index]!
    const target = targetById.get(cell.metadata.id)
    return {
      cellId: cell.metadata.id,
      source: sourceShapes[index]!.plain,
      translation: target ? readCodexCellShape(target.value ?? "").plain : "",
    }
  })

  return {
    pair,
    original,
    name,
    normalized,
    bookCodes: parsed.bookCodes,
    frontBackMatter: parsed.frontBackMatter,
    cells,
    unpairedCodex,
    codexMilestones: ordered.filter((cell) => (cell.metadata.type as string | undefined) === "milestone").length,
  }
}

function planTarget(
  planned: PlannedCell,
  cell: PlacementCell,
  sourceRuns: readonly CodexSegment[],
  target: CodexCell,
): PlannedCell {
  const edits = codexValueEdits(target)
  const history = edits.length > 0
    ? edits.map((entry) => ({
        ledgerIndex: entry.ledgerIndex,
        html: entry.html,
        author: entry.edit.author || undefined,
        timestamp: typeof entry.edit.timestamp === "number" ? entry.edit.timestamp : undefined,
      }))
    : [{ ledgerIndex: 0, html: target.value ?? "", author: undefined, timestamp: undefined }]

  const shapes = new Map<string, CodexCellShape>()
  const shapeOf = (html: string): CodexCellShape => {
    let shape = shapes.get(html)
    if (!shape) {
      shape = readCodexCellShape(html)
      shapes.set(html, shape)
    }
    return shape
  }

  // Codex's importer wrote an empty first edit into every target cell. That
  // is not a translation; history starts where someone wrote something.
  const firstWritten = history.findIndex((entry) => shapeOf(entry.html).plain !== "")
  if (firstWritten < 0) return planned
  const kept = history.slice(firstWritten)
  const head = kept[kept.length - 1]!
  const headShape = shapeOf(head.html)
  const headEdit = edits.find((entry) => entry.ledgerIndex === head.ledgerIndex)?.edit

  const placements = new Map<string, ReturnType<typeof placeCodexTarget>>()
  const place = (html: string): ReturnType<typeof placeCodexTarget> => {
    let placed = placements.get(html)
    if (!placed) {
      placed = placeCodexTarget(cell, sourceRuns, shapeOf(html))
      placements.set(html, placed)
    }
    return placed
  }

  planned.commits = kept.map((entry): PlannedCommit => {
    const shape = shapeOf(entry.html)
    const stamp = {
      ledgerIndex: entry.ledgerIndex,
      ...(entry.author ? { author: entry.author } : {}),
      ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
    }
    if (shape.plain === "") return { ...stamp, value: "" }
    const placed = place(entry.html)
    if (placed.kind === "placed") return { ...stamp, value: placed.value, valueHtml: placed.valueHtml }
    // An earlier edit is history, not what gets exported: keep its words in
    // the paragraph's shell and let the current edit carry the formatting.
    const fallback = unstyledTarget(cell, shape.plain)
    return fallback
      ? { ...stamp, value: fallback.value, valueHtml: fallback.valueHtml }
      : { ...stamp, value: wording(shape.plain) }
  })

  if (headShape.plain === "") return planned
  const headPlacement = place(head.html)
  return {
    ...planned,
    validations: (headEdit?.validatedBy ?? []).filter((validation) => !validation.isDeleted),
    codexWording: headShape.plain,
    ...(headPlacement.kind === "placed"
      ? {
          outcome: headPlacement.how,
          ...(headPlacement.restyledOnSave ? { restyledOnSave: headPlacement.restyledOnSave } : {}),
          ...(headPlacement.cutInsideWord ? { cutInsideWord: true as const } : {}),
        }
      : { outcome: "pending" as const, reason: headPlacement.reason }),
  }
}

export function headValue(cell: PlannedCell): string {
  return cell.commits[cell.commits.length - 1]?.value ?? ""
}

export interface AlignPendingOptions {
  /** The Align styles model. Without one, pending cells stay pending. */
  readonly ask?: AlignAsk
  /** Let the no-model heuristic place what there is no model for. */
  readonly heuristicWithoutModel?: boolean
  readonly concurrency?: number
  readonly onProgress?: (done: number, total: number) => void
}

/** Run Align styles over the translations Codex kept no runs for. */
export async function alignPendingCells(
  plan: FilePlan,
  parsed: BiblicaStudyNotesParseResult,
  options: AlignPendingOptions = {},
): Promise<void> {
  if (!options.ask && !options.heuristicWithoutModel) return
  const work = plan.cells
    .map((cell, index) => ({ cell, index }))
    .filter(({ cell }) => cell.outcome === "pending")
  let cursor = 0
  let done = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const item = work[cursor]
      cursor += 1
      if (!item) return
      const { cell, index } = item
      const head = cell.commits[cell.commits.length - 1]!
      const aligned = await alignCodexTarget(
        placementCell(parsed.strings[index]!),
        cell.codexWording ?? head.value,
        options.ask,
      )
      if (aligned) {
        cell.commits = [...cell.commits.slice(0, -1), { ...head, value: aligned.value, valueHtml: aligned.valueHtml }]
        cell.outcome = aligned.by
        cell.notes = aligned.notes
      }
      done += 1
      options.onProgress?.(done, work.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 4, work.length) }, worker))
}

function exportedWording(text: string): string {
  return wording(text.replace(/[\u00AD\u200B\u2060\uFEFF]/g, ""))
}

/**
 * Export the plan with the app's own exporter and read the result back: the
 * package must hold every translation in the paragraph it belongs to, and the
 * untranslated paragraphs as they were.
 */
export async function proveExport(plan: FilePlan): Promise<ExportProof> {
  const cells = plan.cells.map((cell): CellData => {
    const head = cell.commits[cell.commits.length - 1]
    return {
      id: cell.cellId,
      fileId: "codex-migration",
      original: cell.source.value,
      originalHtml: cell.source.valueHtml,
      translated: head?.value ?? "",
      translatedHtml: head?.valueHtml,
      context: "IDML",
      group: "biblica",
      type: "text",
      status: head?.value ? "unvalidated" : "empty",
      validationStatus: "empty",
      activeValidators: [],
      validationHistory: [],
      history: [],
      threads: [],
      metadata: cell.source.metadata,
    } as CellData
  })
  const translated = cells.filter((cell) => cell.translated.trim()).length
  try {
    const result = await exportIdml(arrayBufferOf(plan.original.bytes), cells, directExecutor)
    if (result.omitted.length > 0) {
      return { ok: false, applied: 0, error: `${result.omitted.length} translated cells have no paragraph in the package` }
    }
    const exported = await readBiblicaPackage(new Uint8Array(await result.blob.arrayBuffer()))
    if (exported.strings.length !== cells.length) {
      return {
        ok: false,
        applied: 0,
        error: `the exported package has ${exported.strings.length} paragraphs, not ${cells.length}`,
      }
    }
    let applied = 0
    const wrong: string[] = []
    cells.forEach((cell, index) => {
      const expected = cell.translated.trim() ? cell.translated : cell.original
      if (exportedWording(exported.strings[index]!.original) === exportedWording(expected)) {
        if (cell.translated.trim()) applied += 1
      } else {
        wrong.push(cell.id)
      }
    })
    if (wrong.length > 0) {
      return {
        ok: false,
        applied,
        error: `${wrong.length} paragraph(s) read differently in the exported package (first: ${wrong.slice(0, 3).join(", ")})`,
      }
    }
    return applied === translated
      ? { ok: true, applied }
      : { ok: false, applied, error: `the exported package holds ${applied} of ${translated} translations` }
  } catch (error) {
    return { ok: false, applied: 0, error: error instanceof Error ? error.message : String(error) }
  }
}
