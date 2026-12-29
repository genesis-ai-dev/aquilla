// Moves a translation's words onto a source paragraph that is split into a
// different number of runs than the paragraph the words were copied from.
//
// A contents entry "1.1 How God shows himself" is one run; the heading of the
// same words is two, a bold number and plain text. An old repetition fill put
// the entry's one-run HTML on the heading, and the slots no longer correspond
// by number. They still correspond by line and by character style, and that is
// what this reads: line for line between forced breaks, then run for run where
// both sides change style in the same order, else by the anchors the two texts
// share (a number, a "Name:" label, a reference).
//
// No word is changed, dropped or invented. When the words cannot all be placed
// the answer is undefined and the caller leaves the cell as it is.

import type { IdmlFormatMetadataV2 } from "@aquilla/idml-roundtrip"
import { parseInertHtml } from "@/lib/richtext/inert-html"
import { readProtectedIdmlSlots } from "./protected-html-core"
import { distributeTranslationLikeSource } from "./segment-distribution"

interface LineSlot {
  readonly index: number
  readonly style: string
  readonly text: string
}

type Line = readonly LineSlot[]

/** The text for each editable source slot, or undefined when it cannot be read. */
export function realignIdmlSlotTexts(
  sourceHtml: string,
  targetHtml: string,
  metadata: IdmlFormatMetadataV2,
): Map<number, string> | undefined {
  if (typeof document === "undefined") return undefined
  const editable = new Set(metadata.editableSlotIndexes)
  const sourceLines = readLines(sourceHtml)
  const targetLines = readLines(targetHtml)
  if (!sourceLines || !targetLines) return undefined
  // Locked runs hold the publisher's own words. In a copied target they cannot
  // be told apart from the translation, so such a paragraph is left alone.
  if (hasLockedWords(sourceHtml) || hasLockedWords(targetHtml)) return undefined

  const lines = withoutTrailingBlankLines(targetLines)
  if (lines.length === 0 || lines.length > sourceLines.length) return undefined

  const texts = new Map<number, string>()
  for (const index of metadata.editableSlotIndexes) texts.set(index, "")
  for (const [position, line] of lines.entries()) {
    if (!lineText(line)) continue
    const home = sourceLines[position].filter((slot) => editable.has(slot.index))
    const placed = placeLine(home, line)
    if (!placed) return undefined
    for (const [index, text] of placed) texts.set(index, text)
  }
  return texts
}

function placeLine(source: Line, target: Line): Map<number, string> | undefined {
  if (source.length === 0) return undefined
  const sourceRuns = styleRuns(source)
  const targetRuns = styleRuns(target)
  if (
    sourceRuns.length === targetRuns.length
    && sourceRuns.every((run, index) => run[0].style === targetRuns[index][0].style)
  ) {
    const texts = new Map<number, string>()
    sourceRuns.forEach((run, index) => {
      const words = targetRuns[index]
      if (run.length === words.length) {
        run.forEach((slot, at) => texts.set(slot.index, words[at].text))
      } else {
        texts.set(run[0].index, lineText(words))
      }
    })
    return texts
  }
  return distributeTranslationLikeSource(source, lineText(target))
}

/** Neighbouring slots in one character style: InDesign splits those freely. */
function styleRuns(line: Line): LineSlot[][] {
  const runs: LineSlot[][] = []
  for (const slot of line) {
    const open = runs.at(-1)
    if (open && open[0].style === slot.style) open.push(slot)
    else runs.push([slot])
  }
  return runs
}

/** The paragraph's slots in order, split at its forced line breaks. */
function readLines(html: string): Line[] | undefined {
  const texts = readProtectedIdmlSlots(html)
  const nodes = parseInertHtml(html).querySelectorAll<HTMLElement>("[data-idml-protected]")
  const seen = new Set<number>()
  const lines: LineSlot[][] = [[]]
  for (const node of nodes) {
    if (node.dataset.idmlProtected === "token") {
      if (node.dataset.idmlTokenKind === "br") lines.push([])
      continue
    }
    const index = Number(node.dataset.idmlSlot)
    const slot = texts.get(index)
    if (!slot || seen.has(index)) return undefined
    seen.add(index)
    lines.at(-1)!.push({
      index,
      style: node.dataset.idmlCharacterStyle ?? "",
      text: slot.text.replace(/\u200b/g, ""),
    })
  }
  return seen.size > 0 ? lines : undefined
}

function hasLockedWords(html: string): boolean {
  const locked = parseInertHtml(html).querySelectorAll(
    'span[data-idml-protected="slot"][contenteditable="false"]',
  )
  return [...locked].some((slot) => (slot.textContent ?? "").trim().length > 0)
}

function withoutTrailingBlankLines(lines: readonly Line[]): Line[] {
  let end = lines.length
  while (end > 0 && !lineText(lines[end - 1]).trim()) end -= 1
  return lines.slice(0, end)
}

function lineText(line: Line): string {
  return line.map((slot) => slot.text).join("")
}
