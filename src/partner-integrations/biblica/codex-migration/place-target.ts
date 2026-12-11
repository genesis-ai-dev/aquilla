/**
 * Put a Codex translation into the package's protected style runs.
 *
 * Codex stored a translation run by run, so which words are bold is already
 * decided — by the translator, in the Codex editor. Re-deriving it (an Align
 * styles call, a heuristic) is what moved bold onto the wrong words when the
 * Portuguese files were repaired after the fact. So the placement here is by
 * position and never by guess: Codex's source runs are located among the
 * package's editable slots, and each translated run goes to the slots its
 * source run occupies.
 *
 * The package is cut finer than Codex cut it (an English possessive is three
 * slots: `Lord`, the typeset apostrophe, `s army`), so one Codex run can own
 * several slots. They share a character style, which is why splitting the
 * translated run between them changes nothing on the page.
 *
 * A cell this cannot place — no runs in the Codex cell, runs that do not line
 * up with the source's — is reported unplaced and left to Align styles.
 */

import { validateIdmlTranslation, type IdmlFormatMetadataV2 } from "@aquilla/idml-roundtrip"
import { idmlReimportPlacement } from "@/lib/idml/align-reimported-targets"
import { stitchIdmlSlotTexts } from "@/lib/idml/completion"
import { idmlPlacementOmitsStyledRuns } from "@/lib/idml/force-align"
import { readSourceDistributionSlots } from "@/lib/idml/segment-distribution"
import { wording, type CodexCellShape, type CodexSegment } from "./codex-cells"

/** One parsed paragraph: what a source cell is built from. */
export interface PlacementCell {
  readonly id: string
  readonly originalHtml?: string
  readonly metadata?: Record<string, unknown> | null
}

export interface PlacedTarget {
  readonly kind: "placed"
  /** `runs`: by Codex's own runs. `single`: the paragraph has one run to hold the words. */
  readonly how: "runs" | "single"
  readonly value: string
  readonly valueHtml: string
  /** Characters the app's normaliser set in another style than Codex had them in. */
  readonly restyledOnSave?: number
  /**
   * One word was divided between two runs of the same style so that neither
   * is empty. Invisible in Latin script; worth a look where letters join.
   */
  readonly cutInsideWord?: true
}

export interface UnplacedTarget {
  readonly kind: "unplaced"
  readonly reason: string
}

export interface PlacementSlot {
  readonly index: number
  readonly style: string
  readonly text: string
  /** The publisher's typeset apostrophe: English typography, never translated. */
  readonly glue: boolean
}

const STYLED_RUN_EMPTY = "a bold or italic run was left empty"
const APOSTROPHES = /[\u2018\u2019\u201B\u02BC\u2032\u00B4'`]/g
const APOSTROPHE_ONLY = /^['\u2018\u2019\u201B\u02BC\u2032\u00B4]+$/
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" })
// Left out when two readings are compared; never removed from a translation.
const INVISIBLE = /\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF/g

// Codex and the package agree on a run's words except where Codex dropped a
// typographic apostrophe or wrote a space for a tab. Try the strict reading
// first so a tolerance is only used where it is needed.
const READINGS: readonly ((text: string) => string)[] = [
  (text) => text.replace(INVISIBLE, ""),
  (text) => text.replace(INVISIBLE, "").replace(APOSTROPHES, ""),
  (text) => text.replace(INVISIBLE, "").replace(APOSTROPHES, "").replace(/\s+/g, ""),
]

export function characterStyleKey(style: string): string {
  let decoded = style
  if (style.includes("%")) {
    try {
      decoded = decodeURIComponent(style)
    } catch {
      decoded = style
    }
  }
  return decoded.replace(/^CharacterStyle\//i, "").replace(/\s+/g, " ").trim().toLowerCase()
}

export function idmlMetadataV2(cell: PlacementCell): IdmlFormatMetadataV2 | undefined {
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
  if (!Array.isArray(indexes) || !indexes.every((index) => Number.isInteger(index))) return undefined
  return candidate as IdmlFormatMetadataV2
}

export function editableSlots(cell: PlacementCell): PlacementSlot[] {
  const metadata = idmlMetadataV2(cell)
  if (!metadata || !cell.originalHtml) return []
  return readSourceDistributionSlots(cell.originalHtml, metadata.editableSlotIndexes).map((slot) => ({
    ...slot,
    glue: /source serif/i.test(slot.style) || APOSTROPHE_ONLY.test(slot.text.trim()),
  }))
}

/**
 * The slots each Codex source run occupies, or nothing when a run boundary
 * falls inside a slot (the two readers cut the paragraph differently).
 */
export function slotsBySourceRun(
  runs: readonly string[],
  slots: readonly PlacementSlot[],
): PlacementSlot[][] | undefined {
  for (const read of READINGS) {
    const groups = groupSlots(runs, slots, read)
    if (groups) return groups
  }
  return undefined
}

function groupSlots(
  runs: readonly string[],
  slots: readonly PlacementSlot[],
  read: (text: string) => string,
): PlacementSlot[][] | undefined {
  if (runs.length === 0) return undefined
  const widths = runs.map((run) => read(run).length)
  const groups: PlacementSlot[][] = runs.map(() => [])
  let run = 0
  let covered = 0
  let end = widths[0]!
  for (const slot of slots) {
    const width = read(slot.text).length
    while (run < runs.length - 1 && covered >= end) {
      // A slot with no width of its own (apostrophe glue, a tab) stays with
      // the run it follows, unless the next run is just as empty.
      const nextIsEmpty = widths[run + 1] === 0 && groups[run]!.length > 0
      if (width === 0 && !nextIsEmpty) break
      run += 1
      end += widths[run]!
      if (width === 0) break
    }
    groups[run]!.push(slot)
    covered += width
    if (covered > end) return undefined
  }
  const spelled = groups.every((group, index) => (
    read(group.map((slot) => slot.text).join("")) === read(runs[index]!)
  ))
  return spelled ? groups : undefined
}

/** Split `text` between same-style slots at word boundaries, by the source's proportions. */
export function splitAtWords(text: string, weights: readonly number[]): string[] {
  const pieces = weights.map(() => "")
  if (weights.length === 0) return pieces
  const tokens = text.split(/(?<=\s)(?=\S)/u)
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1
  let home = 0
  let used = 0
  let boundary = (weights[0]! / total) * text.length
  tokens.forEach((token, position) => {
    while (home < weights.length - 1 && pieces[home] !== "") {
      const tokensLeft = tokens.length - position
      const homesLeft = weights.length - home - 1
      const pastShare = used + token.length / 2 > boundary
      if (!pastShare && tokensLeft > homesLeft) break
      home += 1
      boundary += (weights[home]! / total) * text.length
    }
    pieces[home] += token
    used += token.length
  })
  return pieces
}

/**
 * Split `text` between same-style slots so that each one holds something,
 * cutting inside a word when there are fewer words than slots. The slots are
 * one run of one character style with only an emptied apostrophe between
 * them, so where the cut falls changes nothing on the page — but the app
 * counts a bold run with no text as formatting that was lost.
 */
export function splitInsideWords(text: string, weights: readonly number[]): string[] {
  // Whole graphemes, so a Devanagari conjunct or a vowel sign never parts
  // from its base.
  const characters = Array.from(GRAPHEMES.segment(text), (part) => part.segment)
  const inked = characters.filter((character) => !/\s/u.test(character)).length
  if (inked < weights.length) return splitAtWords(text, weights)
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1
  const pieces = weights.map(() => "")
  let home = 0
  let placed = 0
  let inHome = 0
  let boundary = (weights[0]! / total) * inked
  for (const character of characters) {
    const ink = !/\s/u.test(character)
    if (ink && home < weights.length - 1 && inHome > 0) {
      const homesLeft = weights.length - home - 1
      if (placed >= Math.round(boundary) || inked - placed <= homesLeft) {
        home += 1
        inHome = 0
        boundary += (weights[home]! / total) * inked
      }
    }
    pieces[home] += character
    if (ink) {
      placed += 1
      inHome += 1
    }
  }
  return pieces
}

/**
 * The text each editable slot gets, or the reason the runs cannot be carried
 * over. `fillEverySlot` cuts inside a word rather than leave a slot empty.
 */
export function slotTextsFromRuns(
  groups: readonly PlacementSlot[][],
  runs: readonly CodexSegment[],
  fillEverySlot = false,
): Map<number, string> | string {
  const texts = new Map<number, string>()
  let carried = ""
  let lastHome: PlacementSlot | undefined
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index]!
    const text = carried + (runs[index]?.text ?? "")
    carried = ""
    for (const slot of group) texts.set(slot.index, "")
    const homes = group.filter((slot) => !slot.glue)
    if (homes.length === 0) {
      // The run is only the typeset apostrophe. Whatever the translator left
      // in it belongs to the words beside it, in their style.
      carried = text
      continue
    }
    if (homes.length === 1) {
      texts.set(homes[0]!.index, text)
    } else {
      if (new Set(homes.map((slot) => characterStyleKey(slot.style))).size > 1) {
        return "one Codex run covers package runs in different character styles"
      }
      const weights = homes.map((slot) => Math.max(1, slot.text.length))
      let pieces = splitAtWords(text, weights)
      if (fillEverySlot && pieces.some((piece) => !piece.trim())) pieces = splitInsideWords(text, weights)
      homes.forEach((slot, position) => texts.set(slot.index, pieces[position] ?? ""))
    }
    lastHome = homes[homes.length - 1]
  }
  if (carried.trim()) {
    if (!lastHome) return "the translation has no run to sit in"
    texts.set(lastHome.index, (texts.get(lastHome.index) ?? "") + carried)
  }
  return texts
}

function sameRuns(source: readonly CodexSegment[], target: readonly CodexSegment[]): boolean {
  return source.length === target.length && source.every((segment, index) => (
    segment.index === target[index]!.index
    && characterStyleKey(segment.style) === characterStyleKey(target[index]!.style)
  ))
}

/** Every non-space character with the character style it is set in. */
function styledCharacters(runs: readonly { style: string; text: string }[]): string[] {
  const characters: string[] = []
  for (const run of runs) {
    const style = /source serif/i.test(run.style) ? "*" : characterStyleKey(run.style)
    for (const character of run.text.replace(INVISIBLE, "")) {
      if (!/\s/u.test(character)) characters.push(`${character}\u0000${style}`)
    }
  }
  return characters
}

/**
 * How many characters are set in a different character style than Codex had
 * them in, or nothing when the characters themselves differ. The publisher's
 * apostrophe style is the one exception — its character moves into the words
 * beside it.
 */
function restyledCharacters(
  codexRuns: readonly CodexSegment[],
  placed: readonly { style: string; text: string }[],
): number | undefined {
  const expected = styledCharacters(codexRuns)
  const actual = styledCharacters(placed)
  if (expected.length !== actual.length) return undefined
  let restyled = 0
  for (let index = 0; index < expected.length; index += 1) {
    if (expected[index] === actual[index]) continue
    const [character, style] = expected[index]!.split("\u0000")
    if (!actual[index]!.startsWith(`${character}\u0000`)) return undefined
    if (style !== "*") restyled += 1
  }
  return restyled
}

/**
 * The proof that a placement kept the translator's formatting, before the
 * app's normaliser sees it: every character goes to a slot of the style Codex
 * had it in.
 */
export function slotTextsMatchCodex(
  slots: readonly PlacementSlot[],
  texts: ReadonlyMap<number, string>,
  codexRuns: readonly CodexSegment[],
): boolean {
  return restyledCharacters(
    codexRuns,
    slots.map((slot) => ({ style: slot.style, text: texts.get(slot.index) ?? "" })),
  ) === 0
}

/**
 * The same comparison on the saved HTML. Saving runs the app's normaliser,
 * which keeps a verse-reference run to its reference and a sentence's full
 * stop out of a bold run, so a translator's "22:15–33 Les" in bold is saved
 * with only the reference bold. Those characters are counted here, not
 * refused: the app would make the same correction on the next edit.
 */
export function charactersRestyledOnSave(
  cell: PlacementCell,
  valueHtml: string,
  codexRuns: readonly CodexSegment[],
): number | undefined {
  const metadata = idmlMetadataV2(cell)
  if (!metadata || !cell.originalHtml) return undefined
  const validation = validateIdmlTranslation(cell.originalHtml, valueHtml, metadata)
  if (!validation.valid) return undefined
  return restyledCharacters(codexRuns, editableSlots(cell).map((slot) => ({
    style: slot.style,
    text: validation.slots[slot.index] ?? "",
  })))
}

/**
 * What the app itself would say about this cell after the migration. A cell is
 * done only when the export accepts it (`validateIdmlTranslation`), the words
 * are the ones Codex had, no bold or italic run that carries a word is empty,
 * and the app's own check finds nothing left to place — so neither the export
 * dialog nor a later re-import offers to "align" it again.
 */
export function placementProblem(
  cell: PlacementCell,
  codexPlain: string,
  value: string,
  valueHtml: string,
): string | undefined {
  const metadata = idmlMetadataV2(cell)
  if (!metadata || !cell.originalHtml) return "the paragraph has no protected IDML shell"
  let valid: boolean
  try {
    valid = validateIdmlTranslation(cell.originalHtml, valueHtml, metadata).valid
  } catch {
    valid = false
  }
  if (!valid) return "the export would refuse the placed HTML"
  if (wording(value) !== wording(codexPlain)) return "the placed wording differs from Codex's"
  const alignCell = {
    id: cell.id,
    originalHtml: cell.originalHtml,
    metadata: cell.metadata ?? null,
    translated: value,
    translatedHtml: valueHtml,
  }
  if (idmlPlacementOmitsStyledRuns(alignCell, valueHtml)) return STYLED_RUN_EMPTY
  if (idmlReimportPlacement(alignCell) !== "current") return "the app would still offer to align this cell"
  return undefined
}

export function placeCodexTarget(
  cell: PlacementCell,
  sourceRuns: readonly CodexSegment[],
  target: CodexCellShape,
): PlacedTarget | UnplacedTarget {
  const metadata = idmlMetadataV2(cell)
  if (!metadata || !cell.originalHtml) return { kind: "unplaced", reason: "the paragraph has no protected IDML shell" }
  const slots = editableSlots(cell)
  if (slots.length !== metadata.editableSlotIndexes.length || slots.length === 0) {
    return { kind: "unplaced", reason: "the paragraph has no editable run" }
  }
  const stitchCell = { id: cell.id, originalHtml: cell.originalHtml, metadata: cell.metadata ?? null }
  const finish = (
    texts: ReadonlyMap<number, string>,
    how: PlacedTarget["how"],
    preserve: string,
    runs?: readonly CodexSegment[],
  ): PlacedTarget | UnplacedTarget => {
    let completion
    try {
      completion = stitchIdmlSlotTexts(stitchCell, texts, { preserveWording: preserve })
    } catch (error) {
      return { kind: "unplaced", reason: error instanceof Error ? error.message : String(error) }
    }
    if (completion.valueHtml === undefined) return { kind: "unplaced", reason: "no protected HTML was produced" }
    const problem = placementProblem(cell, target.plain, completion.value, completion.valueHtml)
    if (problem) return { kind: "unplaced", reason: problem }
    if (!runs) return { kind: "placed", how, value: completion.value, valueHtml: completion.valueHtml }
    if (!slotTextsMatchCodex(slots, texts, runs)) {
      return { kind: "unplaced", reason: "a character would change style" }
    }
    const restyled = charactersRestyledOnSave(cell, completion.valueHtml, runs)
    if (restyled === undefined) return { kind: "unplaced", reason: "saving the cell would change its characters" }
    return {
      kind: "placed",
      how,
      value: completion.value,
      valueHtml: completion.valueHtml,
      ...(restyled > 0 ? { restyledOnSave: restyled } : {}),
    }
  }

  const homes = slots.filter((slot) => !slot.glue)
  let reason = "the Codex cell has no style runs"
  if (target.clean && sameRuns(sourceRuns, target.segments)) {
    const groups = slotsBySourceRun(sourceRuns.map((run) => run.text), slots)
    if (groups) {
      const how = homes.length === 1 ? "single" : "runs"
      const preserve = target.segments.map((run) => run.text).join("")
      const texts = slotTextsFromRuns(groups, target.segments)
      if (typeof texts !== "string") {
        let placed = finish(texts, how, preserve, target.segments)
        if (placed.kind === "unplaced" && placed.reason === STYLED_RUN_EMPTY) {
          // A bold run the package cuts in two around its apostrophe, and a
          // translation with one word for it.
          const filled = slotTextsFromRuns(groups, target.segments, true)
          if (typeof filled !== "string") {
            const refilled = finish(filled, how, preserve, target.segments)
            placed = refilled.kind === "placed" ? { ...refilled, cutInsideWord: true } : refilled
          }
        }
        if (placed.kind === "placed" || homes.length !== 1) return placed
        reason = placed.reason
      } else {
        reason = texts
      }
    } else {
      reason = "Codex's source runs do not line up with the package's"
    }
  } else if (target.segments.length > 0) {
    reason = target.clean
      ? "the translation's runs differ from the source's"
      : "the translation has words outside its style runs"
  }
  if (homes.length === 1) {
    // One run holds every word, so there is nothing to decide.
    const texts = new Map<number, string>(slots.map((slot) => [slot.index, ""]))
    texts.set(homes[0]!.index, target.plain)
    return finish(texts, "single", target.plain)
  }
  return { kind: "unplaced", reason }
}
