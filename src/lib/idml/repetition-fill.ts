// AQU-2923 — the HTML a repeated IDML cell receives from repetition auto-fill.
//
// Auto-fill used to hand every repeated cell the confirmed cell's
// `translatedHtml` verbatim, on the reasoning that rows sharing a source
// string share its rich text. For IDML that is false: two paragraphs can read
// the same and still carry different protected structure — a forced line
// break one of them ends with, an extra locked run, different slot
// boundaries. Copying the shell then wrote a target that does not match the
// receiving cell's own source contract: protected anchors went missing and the
// editable slot came out empty while the plain `value` said otherwise. Such a
// cell fails `validateIdmlTranslation`, which blocks Find & replace for the
// whole file, and exports as the publisher set it (untranslated) because
// `idmlTargetHoldsTranslation` reads an empty editable slot as "nothing typed".
//
// So the fill is REBUILT per receiving cell, on that cell's own source shell,
// through `stitchIdmlSlotTexts` — the same path an AI draft and a slot repair
// use — and validated before it is emitted. When the text cannot be placed
// safely the cell is refused: the caller leaves it untouched and reports it,
// rather than writing something invalid.

import { validateIdmlTranslation, type IdmlFormatMetadataV2 } from "@aquilla/idml-roundtrip"
import { stitchIdmlSlotTexts } from "./completion"
import { hasIdmlMetadata, idmlEditableSlotText } from "./protected-html"

/** The slice of a cell this planner reads; satisfied by `CellData`. */
export interface IdmlRepetitionCell {
  readonly id: string
  readonly originalHtml?: string
  readonly translatedHtml?: string
  readonly metadata?: Record<string, unknown> | null
}

/** Why a repeated IDML cell was left alone instead of filled. */
export type IdmlRepetitionRefusal =
  /** The cell has IDML metadata but no protected source HTML to rebuild on. */
  | "missing-source-contract"
  /** Metadata this version of the app cannot read (not v2). */
  | "unsupported-metadata"
  /** Every run is locked: there is nowhere to put a translation. */
  | "no-editable-slot"
  /** The two paragraphs split their text differently, so no safe mapping. */
  | "slot-boundaries-differ"
  /** The rebuilt paragraph did not validate against its own source. */
  | "rebuild-invalid"

export type IdmlRepetitionFill =
  /** Not an IDML cell: the caller's existing plain/rich copy applies. */
  | { readonly kind: "plain" }
  /** Rebuilt on the receiving cell's own contract, already validated. */
  | { readonly kind: "rebuilt"; readonly value: string; readonly valueHtml: string }
  | { readonly kind: "refused"; readonly reason: IdmlRepetitionRefusal }

/**
 * What a repeated cell should receive for `value`/`valueHtml`.
 *
 * `value` is the plain translation being propagated (the confirmed cell's
 * text); `origin` is the cell it came from, read only to recover the
 * translated text slot by slot. A cell with no IDML metadata returns `plain`
 * and the caller keeps its previous behaviour exactly.
 *
 * Outside a browser (`document` undefined) a rebuild cannot be done, so IDML
 * cells are refused rather than filled with a shell: a skipped fill is a
 * nuisance, an invalid target blocks the whole file.
 */
export function planIdmlRepetitionFill(
  cell: IdmlRepetitionCell,
  value: string,
  origin?: IdmlRepetitionCell,
): IdmlRepetitionFill {
  if (!hasIdmlMetadata(cell)) return { kind: "plain" }
  const metadata = idmlV2Metadata(cell)
  if (!metadata) return { kind: "refused", reason: "unsupported-metadata" }
  if (!cell.originalHtml) return { kind: "refused", reason: "missing-source-contract" }
  if (metadata.editableSlotIndexes.length === 0) {
    return { kind: "refused", reason: "no-editable-slot" }
  }

  const slotTexts = resolveSlotTexts(cell, metadata, value, origin)
  if (!slotTexts) return { kind: "refused", reason: "slot-boundaries-differ" }
  try {
    const stitched = stitchIdmlSlotTexts(cell, slotTexts)
    if (!stitched.valueHtml) return { kind: "refused", reason: "rebuild-invalid" }
    return { kind: "rebuilt", value: stitched.value, valueHtml: stitched.valueHtml }
  } catch {
    // `stitchIdmlSlotTexts` validates the rebuilt paragraph and throws when it
    // does not match the source contract. That is a refusal, not a crash.
    return { kind: "refused", reason: "rebuild-invalid" }
  }
}

/**
 * AQU-2923 repair: a cell's target rebuilt from its OWN source contract and
 * its plain translation, for a target that no longer validates — one an
 * earlier propagation wrote another paragraph's shell into. Undefined when the
 * cell cannot be rebuilt mechanically (more than one editable slot, locked
 * runs that hold words, metadata this app cannot read); the caller then leaves
 * it alone and says so, rather than writing a guess.
 *
 * The plain translation is the only thing such a cell still holds correctly,
 * which is why it is the input: the shell it was given is what is wrong.
 */
export function rebuiltIdmlTargetHtml(
  cell: IdmlRepetitionCell,
  plainValue: string,
): string | undefined {
  if (!plainValue.trim()) return undefined
  const fill = planIdmlRepetitionFill(cell, plainValue)
  return fill.kind === "rebuilt" ? fill.valueHtml : undefined
}

/**
 * The translated text to put in each editable slot of the receiving cell, or
 * undefined when there is no mapping this module is willing to make.
 */
function resolveSlotTexts(
  cell: IdmlRepetitionCell,
  metadata: IdmlFormatMetadataV2,
  value: string,
  origin: IdmlRepetitionCell | undefined,
): Map<number, string> | undefined {
  const editable = metadata.editableSlotIndexes
  const sourceSlots = slotTextsOf(cell.originalHtml!, cell.originalHtml!, metadata)
  if (!sourceSlots) return undefined
  const from = readOrigin(origin)
  if (from.kind === "opaque") return undefined

  // Both paragraphs split their source the same way: carry the origin's
  // translated slots across position by position. The receiving cell keeps
  // its OWN protected tokens and locked runs, which is the whole fix — the
  // reported case differs only by a trailing <br> token.
  if (
    from.kind === "slots"
    && from.metadata.editableSlotIndexes.length === editable.length
    && sameSlotTexts(from.sourceSlots, sourceSlots)
  ) {
    const texts = new Map<number, string>()
    editable.forEach((index, position) => {
      const originIndex = from.metadata.editableSlotIndexes[position]
      texts.set(index, from.targetSlots[originIndex] ?? "")
    })
    return texts
  }

  // One editable slot and no locked words: the whole translation belongs in
  // it, whatever shape the origin had. Locked runs hold the publisher's own
  // literal text, so a cell that has any cannot take a whole-paragraph string
  // without duplicating them.
  if (editable.length === 1 && lockedSlotsAreBlank(sourceSlots, editable)) {
    const text = from.kind === "slots"
      ? idmlEditableSlotText(from.targetSlots, from.metadata.editableSlotIndexes)
      : value
    return new Map([[editable[0], stripTrailingNewlines(text)]])
  }
  return undefined
}

type OriginRead =
  /** No IDML origin: `value` is the plain translation and nothing else. */
  | { readonly kind: "text" }
  /** An IDML origin whose target validates: its slots can be read. */
  | {
      readonly kind: "slots"
      readonly metadata: IdmlFormatMetadataV2
      readonly sourceSlots: readonly string[]
      readonly targetSlots: readonly string[]
    }
  /** An IDML origin this module cannot reason about: refuse. */
  | { readonly kind: "opaque" }

/**
 * How much of the origin cell can be trusted. An IDML origin whose own target
 * is unreadable (absent, already corrupted, or still an unplaced preview whose
 * editable slots are empty — what the editor writes when a translator types
 * into an untranslated cell) is `text` only when its source locks nothing —
 * then its plain translation is its editable text; otherwise the plain text
 * may carry the publisher's words too and must not be re-placed.
 */
function readOrigin(origin: IdmlRepetitionCell | undefined): OriginRead {
  if (!origin || !hasIdmlMetadata(origin)) return { kind: "text" }
  const metadata = idmlV2Metadata(origin)
  if (!metadata || !origin.originalHtml) return { kind: "opaque" }
  const sourceSlots = slotTextsOf(origin.originalHtml, origin.originalHtml, metadata)
  if (!sourceSlots) return { kind: "opaque" }
  const targetSlots = origin.translatedHtml
    ? slotTextsOf(origin.originalHtml, origin.translatedHtml, metadata)
    : undefined
  // A valid empty-slot preview shell (`emptyIdmlEditableHtml`) passes
  // `validateIdmlTranslation` with "" in every editable slot while the plain
  // `value` holds the typed translation. Treating those empty slots as placed
  // wording would try to stitch "" into the receiving cell and refuse every
  // repeat; fall through to the plain text when the source locks no words.
  if (targetSlots && hasEditableSlotText(targetSlots, metadata.editableSlotIndexes)) {
    return { kind: "slots", metadata, sourceSlots, targetSlots }
  }
  return lockedSlotsAreBlank(sourceSlots, metadata.editableSlotIndexes)
    ? { kind: "text" }
    : { kind: "opaque" }
}

function hasEditableSlotText(
  slots: readonly string[],
  editable: readonly number[],
): boolean {
  return editable.some(
    (index) => (slots[index] ?? "").replace(/\u200b/g, "").trim().length > 0,
  )
}

/** Slot texts of a validating source/target pair; undefined when invalid. */
function slotTextsOf(
  sourceHtml: string,
  targetHtml: string,
  metadata: IdmlFormatMetadataV2,
): readonly string[] | undefined {
  try {
    const validation = validateIdmlTranslation(sourceHtml, targetHtml, metadata)
    return validation.valid ? validation.slots : undefined
  } catch {
    return undefined
  }
}

function sameSlotTexts(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((text, index) => text === b[index])
}

function lockedSlotsAreBlank(
  sourceSlots: readonly string[],
  editable: readonly number[],
): boolean {
  const editableSet = new Set(editable)
  return sourceSlots.every(
    (text, index) => editableSet.has(index) || text.trim().length === 0,
  )
}

/**
 * A protected token renders as a newline in the plain text, so a translation
 * carried from a paragraph that ends in one would otherwise add a line break
 * INSIDE the receiving slot on top of that cell's own token. The app's own
 * equality rule (`idmlPlainMatchesTranslation`) already ignores trailing
 * newlines, so dropping them changes no wording.
 */
function stripTrailingNewlines(text: string): string {
  return text.replace(/\n+$/g, "")
}

function idmlV2Metadata(cell: IdmlRepetitionCell): IdmlFormatMetadataV2 | undefined {
  const candidate = cell.metadata?.idml
  if (
    typeof candidate !== "object"
    || candidate === null
    || Array.isArray(candidate)
    || (candidate as { version?: unknown }).version !== 2
  ) {
    return undefined
  }
  return candidate as IdmlFormatMetadataV2
}
