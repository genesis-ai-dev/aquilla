import {
  mergeIdmlSliceTargetHtml,
  projectIdmlUnitToLocator,
  releaseOversizedNoBreakInPackage,
  validateIdmlTranslation,
  type IdmlDiagnostic,
  type IdmlExportReport,
  type IdmlFormatMetadataV2,
  type IdmlLocator,
  type IdmlSliceTranslation,
  type IdmlSourceManifest,
  type IdmlTranslation,
  type IdmlTranslationUnit,
} from "@aquilla/idml-roundtrip"
import type { RoundTripCell } from "@/lib/export/roundtrip-cell"
import { isUserAddedLine } from "@/lib/timeline/user-line-origin"
import {
  idmlRejoinGroupKey,
  readIdmlRejoinMetadata,
  type IdmlRejoinMetadata,
} from "@/lib/idml/rejoin"
import {
  chooseIdmlHtmlMatchingTranslation,
  idmlEditableSlotText,
  idmlTargetHoldsTranslationLite,
} from "@/lib/idml/protected-html-core"

export interface IdmlBytesExportResult {
  bytes: Uint8Array
  report: IdmlExportReport
  diagnostics: readonly IdmlDiagnostic[]
  /** Translated cells left out because their paragraph is not in this package. */
  omitted: readonly IdmlOmittedTranslation[]
  /** True when nothing was translated so `bytes` holds the original package verbatim. */
  untouched: boolean
}

export interface IdmlOmittedTranslation {
  readonly cellId: string
  readonly cellLabel: string
  readonly text: string
}

export interface IdmlExportExecutor {
  parse(bytes: ArrayBuffer): Promise<{
    manifest: IdmlSourceManifest
    /** Needed to rebuild units that were imported as several cells. */
    units: readonly IdmlTranslationUnit[]
  }>
  export(
    bytes: ArrayBuffer,
    translations: readonly IdmlTranslation[],
  ): Promise<{ bytes: Uint8Array; report: IdmlExportReport }>
  validate(
    bytes: ArrayBuffer,
    manifest: IdmlSourceManifest,
  ): Promise<readonly IdmlDiagnostic[]>
}

export type IdmlTargetHtmlNormalizer = (
  metadata: Record<string, unknown> | null | undefined,
  originalHtml: string,
  targetHtml: string,
  formatMetadata: IdmlFormatMetadataV2,
) => string

export interface ExportIdmlBytesOptions {
  normalizeTargetHtml?: IdmlTargetHtmlNormalizer
}

/**
 * Runtime-agnostic IDML package export (runs in both browser workers and
 * Cloudflare Workers). Returns the original bytes verbatim when untouched.
 */
export async function exportIdmlBytes(
  rawIdmlBytes: ArrayBuffer,
  cells: readonly RoundTripCell[],
  executor: IdmlExportExecutor,
  options: ExportIdmlBytesOptions = {},
): Promise<IdmlBytesExportResult> {
  const parsed = await executor.parse(rawIdmlBytes.slice(0))
  const { translations, omitted } = buildTranslations(cells, parsed.units, options.normalizeTargetHtml)
  if (omitted.length > 0 && omitted.length > translations.length) {
    throw new IdmlWebExportError(
      `${omitted.length} of ${omitted.length + translations.length} translated cells are not part of this IDML package; the file's original does not match its cells. Re-import the original IDML to repair it.`,
    )
  }
  if (translations.length === 0) {
    return {
      bytes: new Uint8Array(rawIdmlBytes),
      report: {
        translated: 0,
        unchanged: parsed.units.length,
        missing: 0,
        rejected: 0,
        unsupported: 0,
        changedMemberPaths: [],
        originalByteLength: rawIdmlBytes.byteLength,
        exportedByteLength: rawIdmlBytes.byteLength,
        sizeDelta: 0,
        warnings: [],
      },
      diagnostics: [],
      omitted,
      untouched: true,
    }
  }
  const exported = await executor.export(rawIdmlBytes, translations)
  const validationBytes = exactArrayBuffer(exported.bytes)
  const diagnostics = await executor.validate(validationBytes, parsed.manifest)
  const errors = diagnostics.filter((entry) => entry.severity === "error")
  if (errors.length > 0) {
    throw new IdmlWebExportError(
      "Exported IDML failed structural validation; no translated download was created.",
      errors,
    )
  }
  if (exported.report.missing > 0 || exported.report.rejected > 0) {
    throw new IdmlWebExportError(
      "IDML export did not map every protected translation; no translated download was created.",
      exported.report.warnings,
    )
  }
  // The proof above still sees NoBreak. A translated run can outgrow the
  // column and stop composition; release that only on the bytes we hand back.
  const repaired = await releaseOversizedNoBreakInPackage(exported.bytes)
  return {
    bytes: repaired,
    report: exported.report,
    diagnostics,
    omitted,
    untouched: false,
  }
}

export class IdmlWebExportError extends Error {
  readonly diagnostics: readonly IdmlDiagnostic[]

  constructor(message: string, diagnostics: readonly IdmlDiagnostic[] = []) {
    super(diagnostics[0]?.message ? `${message} ${diagnostics[0].message}` : message)
    this.name = "IdmlWebExportError"
    this.diagnostics = diagnostics
  }
}

/**
 * What one cell says about its part of the package: where it goes, and the
 * text of each of its slots once the target has passed the anchor proof and
 * the partner's normalizer.
 *
 * This is the export's per-cell step, and the paged preview's too
 * (src/lib/document-preview/paged/patches.ts): the preview draws the slot
 * texts this returns, so a page never shows words the download would not hold.
 */
export interface IdmlCellContract {
  readonly cell: RoundTripCell
  readonly locator: IdmlLocator
  readonly metadata: IdmlFormatMetadataV2
  readonly sourceHtml: string
  readonly targetHtml: string
  /** Validated target text per slot of this cell. */
  readonly targetSlots: readonly string[]
  readonly hasTranslation: boolean
  /** Present when the cell is one slice of a larger unit. */
  readonly rejoin?: IdmlRejoinMetadata
}

function buildTranslations(
  cells: readonly RoundTripCell[],
  units: readonly IdmlTranslationUnit[],
  normalizeTargetHtml?: ExportIdmlBytesOptions["normalizeTargetHtml"],
): { translations: readonly IdmlTranslation[]; omitted: readonly IdmlOmittedTranslation[] } {
  const translations: IdmlTranslation[] = []
  const omitted: IdmlOmittedTranslation[] = []
  const groups = new Map<string, IdmlCellContract[]>()

  for (const cell of cells) {
    if (isUserAddedLine(cell)) continue
    const contract = idmlCellContract(cell, normalizeTargetHtml)
    if (contract.rejoin) {
      const key = idmlRejoinGroupKey(contract.locator)
      groups.set(key, [...(groups.get(key) ?? []), contract])
      continue
    }
    if (!contract.hasTranslation) continue
    if (!packageParagraph(contract.locator, units)) {
      omitted.push(omittedTranslation(contract))
      continue
    }
    translations.push({
      unitId: contract.cell.id,
      locator: contract.locator,
      metadata: contract.metadata,
      sourceHtml: contract.sourceHtml,
      targetHtml: contract.targetHtml,
    })
  }

  for (const group of groups.values()) {
    const first = group[0]
    if (first && !packageParagraph(first.locator, units)) {
      for (const sibling of group) {
        if (sibling.hasTranslation) omitted.push(omittedTranslation(sibling))
      }
      continue
    }
    const merged = mergeSlicedUnit(group, units)
    if (merged) translations.push(merged)
  }
  return { translations, omitted }
}

function omittedTranslation(contract: IdmlCellContract): IdmlOmittedTranslation {
  const { cell } = contract
  const source = cell.original.replace(/\s+/g, " ").trim()
  return {
    cellId: cell.id,
    cellLabel: cell.cellLabel ?? (source.length > 48 ? `${source.slice(0, 47)}…` : source || cell.id),
    text: cell.translated,
  }
}

function packageParagraph(
  locator: IdmlLocator,
  units: readonly IdmlTranslationUnit[],
): IdmlTranslationUnit | undefined {
  return units.find((unit) => (
    unit.locator.memberPath === locator.memberPath
    && unit.locator.elementPath === locator.elementPath
    && (!locator.elementId || unit.locator.elementId === locator.elementId)
  ))
}

function mergeSlicedUnit(
  group: readonly IdmlCellContract[],
  units: readonly IdmlTranslationUnit[],
): IdmlTranslation | null {
  const siblings = [...group].sort((left, right) => rejoinOf(left).index - rejoinOf(right).index)
  const first = siblings[0]
  if (!first) return null
  const label = cellLabel(first.cell)
  const count = rejoinOf(first).count

  const complete = siblings.length === count && siblings.every((sibling, index) => (
    rejoinOf(sibling).index === index && rejoinOf(sibling).count === count
  ))
  if (!complete) {
    throw new IdmlWebExportError(
      `Cell ${label} is one of ${count} cells that make up a single IDML note block, and ${count - siblings.length} of them are missing from this export. Export the whole file, or re-import the original IDML to repair it.`,
    )
  }
  if (!siblings.some((sibling) => sibling.hasTranslation)) return null

  const owner = ownerUnit(first.locator, units, label)
  const slices = siblings.map((sibling): IdmlSliceTranslation => {
    const { ranges } = rejoinOf(sibling)
    if (ranges.length !== sibling.metadata.slotCount) {
      throw new IdmlWebExportError(
        `Cell ${cellLabel(sibling.cell)} does not describe the part of its note block it holds. Re-import the original IDML to repair it.`,
      )
    }
    return {
      ranges,
      slotTexts: ranges.map((_, position) => (
        sibling.hasTranslation ? sibling.targetSlots[position] ?? "" : undefined
      )),
    }
  })

  try {
    return {
      unitId: owner.id,
      locator: owner.locator,
      metadata: owner.metadata,
      sourceHtml: owner.sourceHtml,
      targetHtml: mergeIdmlSliceTargetHtml(owner, slices),
    }
  } catch (error) {
    throw new IdmlWebExportError(
      `The note block containing cell ${label} could not be reassembled for export. ${
        error instanceof Error ? error.message : String(error)
      } Re-import the original IDML to repair it.`,
    )
  }
}

function ownerUnit(
  locator: IdmlLocator,
  units: readonly IdmlTranslationUnit[],
  label: string,
): IdmlTranslationUnit {
  const paragraph = packageParagraph(locator, units)
  const owner = paragraph ? projectIdmlUnitToLocator(paragraph, locator) : undefined
  if (!owner) {
    throw new IdmlWebExportError(
      `Cell ${label} belongs to a note block this IDML file no longer has. Re-import the original IDML to repair it.`,
    )
  }
  return owner
}

function rejoinOf(contract: IdmlCellContract): IdmlRejoinMetadata {
  if (!contract.rejoin) {
    throw new IdmlWebExportError(
      `Cell ${cellLabel(contract.cell)} lost the record of which note block it belongs to. Re-import the original IDML to repair it.`,
    )
  }
  return contract.rejoin
}

function cellLabel(cell: RoundTripCell): string {
  return cell.cellLabel ?? cell.id
}

/** Throws `IdmlWebExportError` for a cell the export would refuse. */
export function idmlCellContract(
  cell: RoundTripCell,
  normalizeTargetHtml?: ExportIdmlBytesOptions["normalizeTargetHtml"],
): IdmlCellContract {
  const metadata = idmlMetadata(cell.metadata)
  const locator = idmlLocator(cell.metadata)
  if (!metadata || !locator) {
    throw new IdmlWebExportError(
      `Cell ${cellLabel(cell)} has no supported IDML v2 locator. Re-import the original IDML to repair it.`,
    )
  }
  if (!cell.originalHtml) {
    throw new IdmlWebExportError(
      `Cell ${cellLabel(cell)} is missing protected source HTML. Re-import the original IDML to repair it.`,
    )
  }
  const rejoin = readIdmlRejoinMetadata(cell.metadata)
  const untranslated = cell.translated.trim().length === 0
    && !idmlTargetHoldsTranslationLite(cell.translatedHtml)
  if (!cell.translatedHtml) {
    if (untranslated) return untranslatedContract(cell, locator, metadata, rejoin)
    throw new IdmlWebExportError(
      `Cell ${cellLabel(cell)} is missing protected target HTML. Re-import the original IDML to repair it.`,
    )
  }

  const validation = validateIdmlTranslation(
    cell.originalHtml,
    cell.translatedHtml,
    metadata,
  )
  if (!validation.valid) {
    if (untranslated) return untranslatedContract(cell, locator, metadata, rejoin)
    throw new IdmlWebExportError(
      `Cell ${cellLabel(cell)} changed a protected IDML anchor.`,
      validation.diagnostics,
    )
  }

  let targetHtml = cell.translatedHtml
  let targetSlots = validation.slots
  if (normalizeTargetHtml) {
    const reflowedHtml = normalizeTargetHtml(
      isRecord(cell.metadata) ? cell.metadata : undefined,
      cell.originalHtml,
      targetHtml,
      metadata,
    )
    if (reflowedHtml !== targetHtml) {
      const reflowed = validateIdmlTranslation(cell.originalHtml, reflowedHtml, metadata)
      if (reflowed.valid) {
        const chosen = chooseIdmlHtmlMatchingTranslation(
          targetHtml,
          reflowedHtml,
          idmlEditableSlotText(targetSlots, metadata.editableSlotIndexes),
          idmlEditableSlotText(reflowed.slots, metadata.editableSlotIndexes),
          cell.translated,
        )
        if (chosen !== targetHtml) {
          targetHtml = reflowedHtml
          targetSlots = reflowed.slots
        }
      }
    }
  }

  const hasTranslation = metadata.editableSlotIndexes.some((slotIndex) => (
    (targetSlots[slotIndex] ?? "").length > 0
  ))
  if (!hasTranslation && cell.translated.trim().length > 0) {
    throw new IdmlWebExportError(
      `Cell ${cellLabel(cell)} has translated plain text but no text inside its protected IDML slots. Re-open the cell or re-import the original IDML to repair it.`,
    )
  }
  return {
    cell,
    locator,
    metadata,
    sourceHtml: cell.originalHtml,
    targetHtml,
    targetSlots,
    hasTranslation,
    ...(rejoin ? { rejoin } : {}),
  }
}

function untranslatedContract(
  cell: RoundTripCell,
  locator: IdmlLocator,
  metadata: IdmlFormatMetadataV2,
  rejoin: IdmlRejoinMetadata | undefined,
): IdmlCellContract {
  return {
    cell,
    locator,
    metadata,
    sourceHtml: cell.originalHtml ?? "",
    targetHtml: "",
    targetSlots: [],
    hasTranslation: false,
    ...(rejoin ? { rejoin } : {}),
  }
}

function idmlMetadata(metadata: RoundTripCell["metadata"]): IdmlFormatMetadataV2 | undefined {
  if (!isRecord(metadata)) return undefined
  const candidate = metadata.idml
  if (!isRecord(candidate) || candidate.version !== 2) return undefined
  return candidate as unknown as IdmlFormatMetadataV2
}

/** The package locator a cell was imported with, from either place an importer has stored it. */
export function idmlLocator(metadata: RoundTripCell["metadata"]): IdmlLocator | undefined {
  if (!isRecord(metadata)) return undefined
  const aquillaImport = metadata.aquillaImport
  const candidate = isRecord(aquillaImport)
    ? aquillaImport.sourceLocator
    : metadata.idmlLocator
  if (!isRecord(candidate) || candidate.kind !== "idml") return undefined
  return candidate as unknown as IdmlLocator
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer
}
