// A repetition auto-fill used to copy one IDML paragraph's HTML onto another
// that read the same but was built differently. The words in the slots are
// still the translation; the protected tokens (usually a trailing line break)
// are the other paragraph's. `validateIdmlTranslation` then refuses the cell,
// the editor opens empty, and the extra break shows up as trailing whitespace.
//
// When every editable slot is still present, the repair copies those slot
// texts onto THIS cell's source shell, so a missing break comes back and an
// extra one is dropped. A one-slot cell whose slots cannot be read falls back
// to the plain-text rebuild.

import {
  validateIdmlTranslation,
  type IdmlFormatMetadataV2,
} from "@aquilla/idml-roundtrip"
import {
  plainTextFromProtectedHtml,
  type ProtectedIdmlSnapshot,
} from "./protected-html"
import {
  readProtectedIdmlSlots,
  replaceProtectedIdmlSlotTexts,
} from "./protected-html-core"
import { idmlTargetIsPreview } from "./preview-segment"
import { rebuiltIdmlTargetHtml, type IdmlRepetitionCell } from "./repetition-fill"

export interface RepairableIdmlCell extends IdmlRepetitionCell {
  readonly translated?: string
}

/** A valid target rebuilt on the cell's own source, or undefined when it
 *  already validates or cannot be repaired without guessing. */
export function repairInvalidIdmlTargetHtml(
  cell: RepairableIdmlCell,
): ProtectedIdmlSnapshot | undefined {
  const metadata = idmlV2(cell)
  if (!metadata || !cell.originalHtml || !cell.translatedHtml?.trim()) return undefined
  let currentValid = false
  try {
    currentValid = validateIdmlTranslation(
      cell.originalHtml,
      cell.translatedHtml,
      metadata,
    ).valid
  } catch {
    return undefined
  }
  if (currentValid) return undefined

  const restitched = restitchEditableSlots(cell.originalHtml, cell.translatedHtml, metadata)
  if (restitched) return restitched

  const plain = cell.translated ?? ""
  if (!plain.trim()) return undefined
  const preview = idmlTargetIsPreview(cell.translatedHtml, cell.metadata ?? null)
  if (!preview && metadata.editableSlotIndexes.length !== 1) return undefined
  const rebuilt = rebuiltIdmlTargetHtml(cell, plain)
  if (!rebuilt) return undefined
  try {
    const proof = validateIdmlTranslation(cell.originalHtml, rebuilt, metadata)
    if (!proof.valid) return undefined
    return { value: plainTextFromProtectedHtml(rebuilt, proof.slots), valueHtml: rebuilt }
  } catch {
    return undefined
  }
}

function restitchEditableSlots(
  sourceHtml: string,
  targetHtml: string,
  metadata: IdmlFormatMetadataV2,
): ProtectedIdmlSnapshot | undefined {
  const targetSlots = readProtectedIdmlSlots(targetHtml)
  const replacements = new Map<number, string>()
  for (const index of metadata.editableSlotIndexes) {
    const slot = targetSlots.get(index)
    if (!slot) return undefined
    replacements.set(index, slot.text)
  }
  if (![...replacements.values()].some((text) => text.replace(/\u200b/g, "").length > 0)) {
    return undefined
  }
  const valueHtml = replaceProtectedIdmlSlotTexts(sourceHtml, replacements)
  if (valueHtml === sourceHtml && replacements.size > 0) {
    const sourceSlots = readProtectedIdmlSlots(sourceHtml)
    const unchanged = [...replacements].every(([index, text]) => sourceSlots.get(index)?.text === text)
    if (!unchanged) return undefined
  }
  try {
    const proof = validateIdmlTranslation(sourceHtml, valueHtml, metadata)
    if (!proof.valid) return undefined
    return { value: plainTextFromProtectedHtml(valueHtml, proof.slots), valueHtml }
  } catch {
    return undefined
  }
}

function idmlV2(cell: RepairableIdmlCell): IdmlFormatMetadataV2 | undefined {
  const candidate = cell.metadata?.idml
  if (
    typeof candidate !== "object"
    || candidate === null
    || Array.isArray(candidate)
    || (candidate as { version?: unknown }).version !== 2
  ) {
    return undefined
  }
  const indexes = (candidate as { editableSlotIndexes?: unknown }).editableSlotIndexes
  if (!Array.isArray(indexes) || !indexes.every((index) => Number.isInteger(index))) {
    return undefined
  }
  return candidate as IdmlFormatMetadataV2
}
