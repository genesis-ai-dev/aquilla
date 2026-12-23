import type { IdmlLayoutAnchoredObject, IdmlLayoutTabStop } from "@aquilla/idml-roundtrip"
import type { PagedCharFormat, PagedParaFormat } from "./formats"
import {
  BOX,
  DROP,
  GLUE,
  LINE_BREAK,
  OBJECT,
  PENALTY,
  TAB,
  itemizeParagraph,
  type Atom,
  type ItemizeContext,
  type ItemizedParagraph,
  type RealParagraph,
} from "./itemize"
import { breakLines } from "./linebreak"

/** A drop cap taller than its paragraph keeps indenting the lines that follow. */
export interface DropCarry {
  readonly lines: number
  readonly width: number
}

/** What is kept of every set paragraph: its lines, not its atoms. */
export interface ParagraphLines {
  readonly format: PagedParaFormat
  /** The column width the lines were broken for. */
  readonly width: number
  /** First atom of each line. */
  readonly starts: readonly number[]
  /** The atom each line ends on: glue, a penalty, a forced break, or the atom count. */
  readonly ends: readonly number[]
  /** Baseline-to-baseline distance of each line from the one above it. */
  readonly leadings: readonly number[]
  readonly dropCount: number
  readonly dropWidth: number
  readonly carryIn?: DropCarry
  readonly carryOut?: DropCarry
  /** Left edge of the lines after the first, when the text sets it with "indent to here". */
  readonly indentHere?: number
  /** How many footnotes each line refers to; absent when the paragraph has none. */
  readonly footnoteLines?: readonly number[]
  readonly unsupported: readonly string[]
}

/** A set paragraph with its atoms: what drawing a line needs. */
export interface ComposedParagraph extends ParagraphLines {
  readonly itemized: ItemizedParagraph
}

type LineShape = Pick<ParagraphLines, "format" | "dropCount" | "dropWidth" | "carryIn" | "indentHere">

const DEFAULT_TAB_INTERVAL = 36
const NO_NOTES: readonly string[] = []

/** The first stop right of `x`, and right of a stop at `after` that was passed over. */
function nextStop(x: number, format: PagedParaFormat, after = -Infinity): IdmlLayoutTabStop {
  const from = Math.max(x, after)
  for (const stop of format.tabStops) {
    if (stop.position > from + 0.01) return stop
  }
  // A hanging indent is a tab stop: "1.<tab>Text" lines its text up with the lines below.
  if (format.firstLineIndent < 0 && from < format.leftIndent - 0.01) {
    return { position: format.leftIndent, alignment: "LeftAlign", leader: "" }
  }
  return {
    position: (Math.floor((from + 0.01) / DEFAULT_TAB_INTERVAL) + 1) * DEFAULT_TAB_INTERVAL,
    alignment: "LeftAlign",
    leader: "",
  }
}

function freeze(atom: Atom): void {
  if (atom.kind === GLUE || atom.kind === PENALTY) atom.breakable = false
  atom.stretch = 0
  atom.shrink = 0
}

function advances(atom: Atom): boolean {
  return atom.kind !== PENALTY && atom.kind !== LINE_BREAK
}

/**
 * Give every tab its width.
 *
 * A tab's width depends on where it falls on its line, which the line breaker
 * cannot know while it is still choosing lines. So tabs are taken to belong to
 * the first line (as they do in lists, verse numbers and running headers):
 * what stands before the last tab is set there unbroken and unstretched, and
 * only the text after it is broken into lines. A tab met after the first line
 * is already full is a plain fixed space, and the text before it wraps.
 *
 * Text too long to stand against a right or centre stop goes on to the next
 * stop, as in InDesign: a list style with a right stop for a number and a left
 * stop for the text sets "bullet, tab, text" with the text at the left stop.
 */
function resolveTabs(atoms: Atom[], start: number, format: PagedParaFormat, width: number, left: number): void {
  let lastTab = -1
  for (let index = atoms.length - 1; index >= start; index -= 1) {
    if (atoms[index]!.kind === TAB) {
      lastTab = index
      break
    }
  }
  if (lastTab === -1) return
  const right = width - format.rightIndent
  let x = left
  let overflowed = false
  /** The last tab that stands on the first line: what is before it cannot wrap. */
  let held = start
  for (let index = start; index <= lastTab; index += 1) {
    const atom = atoms[index]!
    if (atom.kind !== TAB) {
      if (advances(atom)) x += atom.width
      if (x > right + 0.01) overflowed = true
      continue
    }
    if (overflowed) {
      atom.width = atom.format.size
      continue
    }
    let segment = 0
    for (let next = index + 1; next < atoms.length && atoms[next]!.kind !== TAB; next += 1) {
      if (advances(atoms[next]!)) segment += atoms[next]!.width
    }
    const place = (stop: IdmlLayoutTabStop): number => (
      stop.alignment === "RightAlign"
        ? stop.position - segment
        : stop.alignment === "CenterAlign"
          ? stop.position - segment / 2
          : stop.position
    )
    let stop: IdmlLayoutTabStop = atom.rightIndent
      ? { position: right, alignment: "RightAlign", leader: "" }
      : nextStop(x, format)
    let target = place(stop)
    while (!atom.rightIndent && target < x - 0.01) {
      stop = nextStop(x, format, stop.position)
      target = place(stop)
    }
    atom.width = Math.max(0, target - x)
    x += atom.width
    if (x > right + 0.01) {
      overflowed = true
      continue
    }
    held = index
    // Text pushed against a stop is one piece: it cannot wrap or stretch away from it.
    if (index === lastTab && (stop.alignment === "RightAlign" || stop.alignment === "CenterAlign")) {
      for (let rest = index + 1; rest < atoms.length; rest += 1) freeze(atoms[rest]!)
    }
  }
  for (let index = start; index < held; index += 1) {
    if (atoms[index]!.kind !== TAB) freeze(atoms[index]!)
  }
}

/** Where line `line`'s text starts, from the column's left edge. */
export function lineLeft(shape: LineShape, line: number): number {
  const { format, carryIn } = shape
  return (line === 0 ? format.leftIndent + format.firstLineIndent : shape.indentHere ?? format.leftIndent)
    + (shape.dropCount > 0 && line < format.dropCapLines ? shape.dropWidth : 0)
    + (carryIn && line < carryIn.lines ? carryIn.width : 0)
}

interface Prepared extends LineShape {
  readonly itemized: ItemizedParagraph
}

/** Everything about a paragraph that does not depend on where its lines break. */
function prepare(paragraph: RealParagraph, width: number, context: ItemizeContext, carryIn: DropCarry | undefined): Prepared {
  const itemized = itemizeParagraph(paragraph, context)
  const { atoms, format, dropCount, dropWidth } = itemized
  const shape: LineShape = { format, dropCount, dropWidth, ...(carryIn ? { carryIn } : {}) }
  resolveTabs(atoms, dropCount, format, width, lineLeft(shape, 0))
  const marker = atoms.findIndex((atom) => atom.indentHere)
  if (marker === -1) return { ...shape, itemized }
  let indentHere = lineLeft(shape, 0)
  for (let index = dropCount; index < marker; index += 1) {
    if (advances(atoms[index]!)) indentHere += atoms[index]!.width
  }
  return { ...shape, indentHere, itemized }
}

/** Set one real paragraph in a column `width` points wide. */
export function composeParagraph(
  paragraph: RealParagraph,
  width: number,
  context: ItemizeContext,
  carryIn?: DropCarry,
): ComposedParagraph {
  const prepared = prepare(paragraph, width, context, carryIn)
  const { itemized, format, dropCount } = prepared
  const { atoms } = itemized
  const right = width - format.rightIndent
  const dropLines = dropCount > 0 ? format.dropCapLines : 0
  const { starts, ends } = breakLines({
    atoms,
    start: dropCount,
    lineWidth: (line) => right - lineLeft(prepared, line),
    uniformFrom: Math.max(1, dropLines, carryIn?.lines ?? 0),
    justified: format.alignment === "justify" || format.alignment === "justify-all",
    raggedStretch: 3 * format.run.base.size,
  })

  const footnoteLines: number[] = []
  const leadings = starts.map((start, line) => {
    let leading = 0
    let footnotes = 0
    for (let index = start; index < ends[line]!; index += 1) {
      const atom = atoms[index]!
      if (atom.kind !== PENALTY && atom.leading > leading) leading = atom.leading
      if (atom.footnote !== undefined) footnotes += 1
    }
    footnoteLines.push(footnotes)
    return leading > 0 ? leading : format.run.leading
  })

  const lines = starts.length
  const carryOut: DropCarry | undefined = dropLines > lines
    ? { lines: dropLines - lines, width: itemized.dropWidth }
    : carryIn && carryIn.lines > lines
      ? { lines: carryIn.lines - lines, width: carryIn.width }
      : undefined
  return {
    ...prepared,
    width,
    starts,
    ends,
    leadings,
    ...(carryOut ? { carryOut } : {}),
    ...(itemized.footnotes.length > 0 ? { footnoteLines } : {}),
    unsupported: itemized.unsupported.length > 0 ? itemized.unsupported : NO_NOTES,
  }
}

/** Drop the atoms: what stays is small enough to keep for every paragraph of a book. */
export function paragraphLines(composed: ComposedParagraph): ParagraphLines {
  const { itemized: _atoms, ...lines } = composed
  return lines
}

/** Rebuild the atoms of a paragraph whose lines are known, to draw it. */
export function restoreParagraph(paragraph: RealParagraph, lines: ParagraphLines, context: ItemizeContext): ComposedParagraph {
  const prepared = prepare(paragraph, lines.width, context, lines.carryIn)
  // The breaks index the atoms. A page number that grew a digit can leave them out of step.
  if (lines.ends[lines.ends.length - 1] !== prepared.itemized.atoms.length) {
    return composeParagraph(paragraph, lines.width, context, lines.carryIn)
  }
  return { ...lines, itemized: prepared.itemized }
}

/** A stretch of one line in one format, drawn as one piece of text. */
export interface LaidRun {
  readonly x: number
  text: string
  readonly format: PagedCharFormat
  /** Points added to (or taken from) each space in the run, on top of how the font draws it. */
  wordSpacing: number
  /** Source item of the run's first atom. */
  readonly item: number
  /** The line's letter spacing and glyph scaling apply to this run (text held at a tab stop is left alone). */
  readonly elastic: boolean
}

export interface LaidObject {
  readonly x: number
  readonly object: IdmlLayoutAnchoredObject
}

export interface LaidLine {
  readonly runs: LaidRun[]
  readonly objects: LaidObject[]
  /** Points added after every character of the line. */
  readonly letterSpacing: number
  /** Factor every glyph of the line is widened by. */
  readonly glyphScale: number
  /** Left and right edge of the text. */
  readonly left: number
  readonly right: number
  /** Source items of the line's first and last atom; -1 for an empty line. */
  readonly firstItem: number
  readonly lastItem: number
}

/**
 * Place the atoms of one line: alignment, then justification.
 *
 * To fill a justified line InDesign opens the word spaces first, then the
 * letter spacing, then widens the glyphs, each as far as the style allows;
 * whatever is still missing goes back into the word spaces.
 */
export function layoutLine(composed: ComposedParagraph, line: number): LaidLine {
  const { itemized, format, width } = composed
  const { atoms } = itemized
  const start = composed.starts[line]!
  const rawEnd = composed.ends[line]!
  let end = rawEnd
  while (end > start && atoms[end - 1]!.kind === GLUE) end -= 1
  const ending = atoms[rawEnd]
  const hyphen = ending && ending.kind === PENALTY && ending.hyphen ? ending : undefined
  const last = line === composed.starts.length - 1
  const forced = ending?.kind === LINE_BREAK

  let natural = hyphen ? hyphen.width : 0
  let glueWidth = 0
  let glueStretch = 0
  let glueShrink = 0
  let boxWidth = 0
  let boxStretch = 0
  let boxShrink = 0
  let characters = 0
  let letterRoom = 0
  for (let index = start; index < end; index += 1) {
    const atom = atoms[index]!
    if (!advances(atom)) continue
    natural += atom.width
    if (atom.kind === GLUE) {
      if (atom.stretch > 0 || atom.shrink > 0) glueWidth += atom.width
      glueStretch += atom.stretch
      glueShrink += atom.shrink
    } else if (atom.kind === BOX) {
      boxWidth += atom.width
      boxStretch += atom.stretch
      boxShrink += atom.shrink
      if (atom.stretch > 0) {
        characters += atom.chars
        letterRoom += atom.chars * atom.format.size * format.letterSpacing[1]
      }
    }
  }

  const left = lineLeft(composed, line)
  const difference = width - format.rightIndent - left - natural
  const justify = format.alignment === "justify-all" || (format.alignment === "justify" && !last && !forced)
  let glueRatio = 0
  let glueExtra = 0
  let letterSpacing = 0
  let glyphScale = 1
  let x = left
  if (justify) {
    if (difference >= 0 && (glueStretch > 0 || glueWidth > 0)) {
      const byGlue = Math.min(difference, glueStretch)
      glueRatio = glueStretch > 0 ? byGlue / glueStretch : 0
      const byBox = Math.min(difference - byGlue, boxStretch)
      const byLetters = Math.min(byBox, letterRoom)
      letterSpacing = characters > 0 ? byLetters / characters : 0
      glyphScale = boxWidth > 0 ? 1 + (byBox - byLetters) / boxWidth : 1
      glueExtra = glueWidth > 0 ? (difference - byGlue - byBox) / glueWidth : 0
    } else if (difference < 0) {
      const byGlue = Math.min(-difference, glueShrink)
      glueRatio = glueShrink > 0 ? -byGlue / glueShrink : 0
      const byBox = Math.min(-difference - byGlue, boxShrink)
      glyphScale = boxWidth > 0 ? 1 - byBox / boxWidth : 1
    }
  } else {
    const alignment = format.alignment === "justify" ? format.lastLine : format.alignment
    if (alignment === "center") x += difference / 2
    else if (alignment === "right") x += difference
  }

  const runs: LaidRun[] = []
  const objects: LaidObject[] = []
  let current: LaidRun | undefined
  let firstItem = -1
  let lastItem = -1
  const emit = (atom: Atom, text: string, spacing: number): void => {
    // Text with no fill takes its room and is not drawn.
    if (atom.format.color === undefined) {
      current = undefined
      return
    }
    if (current && current.format === atom.format && (atom.kind !== GLUE || current.wordSpacing === spacing || !current.text.includes(" "))) {
      current.text += text
    } else {
      current = { x, text, format: atom.format, wordSpacing: 0, item: atom.item, elastic: atom.stretch > 0 || atom.shrink > 0 }
      runs.push(current)
    }
    if (atom.kind === GLUE) current.wordSpacing = spacing
  }
  for (let index = start; index < end; index += 1) {
    const atom = atoms[index]!
    if (atom.kind === PENALTY || atom.kind === LINE_BREAK) continue
    if (firstItem === -1) firstItem = atom.item
    lastItem = atom.item
    if (atom.kind === BOX) {
      if (atom.text) emit(atom, atom.text, 0)
      x += atom.stretch > 0 || atom.shrink > 0 ? atom.width * glyphScale + atom.chars * letterSpacing : atom.width
    } else if (atom.kind === GLUE) {
      const elastic = atom.stretch > 0 || atom.shrink > 0
      const set = atom.width
        + (glueRatio >= 0 ? glueRatio * atom.stretch : glueRatio * atom.shrink)
        + (elastic ? glueExtra * atom.width : 0)
      // What the font draws for this space, so the drawing code knows how much to add.
      const drawn = atom.width / format.wordSpacing[1] * (elastic ? glyphScale : 1) + (elastic ? letterSpacing : 0)
      emit(atom, " ", set - drawn)
      x += set
    } else if (atom.kind === TAB) {
      current = undefined
      x += atom.width
    } else if (atom.kind === OBJECT && atom.object) {
      current = undefined
      objects.push({ x, object: atom.object })
      x += atom.width
    }
  }
  if (hyphen) {
    emit(hyphen, "-", 0)
    x += hyphen.width
  }
  return { runs, objects, letterSpacing, glyphScale, left, right: x, firstItem, lastItem }
}

/** The drop-cap characters of a paragraph, placed from the first line's left edge. */
export function layoutDropCaps(composed: ComposedParagraph): LaidRun[] {
  const { itemized } = composed
  const runs: LaidRun[] = []
  let x = lineLeft(composed, 0) - composed.dropWidth
  for (let index = 0; index < composed.dropCount; index += 1) {
    const atom = itemized.atoms[index]!
    if (atom.kind !== DROP) continue
    if (atom.format.color !== undefined && atom.text.trim()) {
      runs.push({ x, text: atom.text, format: atom.format, wordSpacing: 0, item: atom.item, elastic: false })
    }
    x += atom.width
  }
  return runs
}
