/**
 * Align styles for the translations Codex kept no runs for.
 *
 * A translator who pasted a paragraph into Codex, or worked in a file Codex
 * imported as plain text, left one block of words with no record of which are
 * bold. There is nothing to carry over, so these cells go through the same
 * Align styles the editor offers: the model is shown the source's runs and the
 * translation, and returns the translation cut into those runs.
 *
 * The no-model heuristic is the fallback, and a translation neither could
 * place is kept whole in the paragraph's shell and reported.
 *
 * Whatever places the words, the result is held to `placementProblem`: the
 * export accepts it, the wording is Codex's, and no styled run is empty.
 */

import { validateIdmlTranslation } from "@aquilla/idml-roundtrip"
import { alignIdmlStyles } from "@/lib/idml/align-styles"
import { stitchIdmlSlotTexts, type IdmlRepairMessage } from "@/lib/idml/completion"
import { forceAlignIdmlStyles } from "@/lib/idml/force-align"
import { distributeTranslationLikeSource } from "@/lib/idml/segment-distribution"
import { wording } from "./codex-cells"
import { editableSlots, idmlMetadataV2, placementProblem, type PlacementCell } from "./place-target"

/** Send a prompt to the Align styles model and return its reply. */
export type AlignAsk = (messages: readonly IdmlRepairMessage[]) => Promise<string>

export type AlignedBy = "model" | "heuristic" | "unstyled"

export interface AlignedTarget {
  readonly by: AlignedBy
  readonly value: string
  readonly valueHtml: string
  /** Why an earlier, better way of placing the words was not used. */
  readonly notes: readonly string[]
}

/**
 * The translation inside the paragraph's protected shell with no formatting
 * decided. It exports, and it is what the cell looks like to the editor
 * before Align styles has run.
 */
export function unstyledTarget(
  cell: PlacementCell,
  plain: string,
): { value: string; valueHtml: string } | undefined {
  const metadata = idmlMetadataV2(cell)
  const slots = editableSlots(cell)
  if (!metadata || !cell.originalHtml || slots.length === 0) return undefined
  let texts = distributeTranslationLikeSource(slots, plain)
  if (!texts) {
    const home = slots.find((slot) => !slot.glue) ?? slots[0]!
    texts = new Map<number, string>(slots.map((slot) => [slot.index, ""]))
    texts.set(home.index, plain)
  }
  try {
    const completion = stitchIdmlSlotTexts(
      { id: cell.id, originalHtml: cell.originalHtml, metadata: cell.metadata ?? null },
      texts,
      { preserveWording: plain },
    )
    if (completion.valueHtml === undefined) return undefined
    if (!validateIdmlTranslation(cell.originalHtml, completion.valueHtml, metadata).valid) return undefined
    if (wording(completion.value) !== wording(plain)) return undefined
    return { value: completion.value, valueHtml: completion.valueHtml }
  } catch {
    return undefined
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Place `plain` into the cell's style runs: the model first, the heuristic
 * when there is no model or its answer is refused, and the unstyled shell
 * when neither holds. Returns nothing only for a cell with no shell at all.
 */
export async function alignCodexTarget(
  cell: PlacementCell,
  plain: string,
  ask: AlignAsk | undefined,
): Promise<AlignedTarget | undefined> {
  const notes: string[] = []
  const unstyled = unstyledTarget(cell, plain)
  const alignCell = {
    id: cell.id,
    ...(cell.originalHtml !== undefined ? { originalHtml: cell.originalHtml } : {}),
    metadata: cell.metadata ?? null,
    translated: plain,
    ...(unstyled ? { translatedHtml: unstyled.valueHtml } : {}),
  }

  if (ask) {
    try {
      const { completion } = await alignIdmlStyles(alignCell, ask)
      const problem = completion.valueHtml === undefined
        ? "the model returned no placement"
        : placementProblem(cell, plain, completion.value, completion.valueHtml)
      if (!problem && completion.valueHtml !== undefined) {
        return { by: "model", value: completion.value, valueHtml: completion.valueHtml, notes }
      }
      notes.push(`model: ${problem}`)
    } catch (error) {
      notes.push(`model: ${describe(error)}`)
    }
  }

  let forced
  try {
    forced = forceAlignIdmlStyles(alignCell)
  } catch (error) {
    notes.push(`heuristic: ${describe(error)}`)
  }
  if (forced?.valueHtml !== undefined) {
    const problem = placementProblem(cell, plain, forced.value, forced.valueHtml)
    if (!problem) return { by: "heuristic", value: forced.value, valueHtml: forced.valueHtml, notes }
    notes.push(`heuristic: ${problem}`)
  } else if (forced) {
    notes.push("heuristic: no placement")
  }

  return unstyled ? { by: "unstyled", ...unstyled, notes } : undefined
}
