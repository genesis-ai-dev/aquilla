import type {
  IdmlLayoutAnchoredObject,
  IdmlLayoutParagraph,
  IdmlLayoutTable,
} from "@aquilla/idml-roundtrip"
import type { PagedCharFormat, PagedFormats, PagedParaFormat, PagedRunFormat } from "./formats"
import type { TextMeasurer } from "./measure"

/** An unbreakable piece of text. */
export const BOX = 0
/** A space: it can stretch, shrink, and end a line. */
export const GLUE = 1
/** A place a line may end with no space: after a hyphen, at a discretionary hyphen. */
export const PENALTY = 2
/** A forced line break inside a paragraph. */
export const LINE_BREAK = 3
export const TAB = 4
/** A frame or shape riding in the line. */
export const OBJECT = 5
/** A drop-cap character: set beside the first lines, outside the line flow. */
export const DROP = 6

export interface Atom {
  kind: number
  /** Points, at the wanted spacing. */
  width: number
  stretch: number
  shrink: number
  /** What is drawn: glyphs for a box, " " for glue, "-" for a hyphen that shows when taken. */
  text: string
  format: PagedCharFormat
  /** The baseline-to-baseline distance this atom asks its line for. */
  leading: number
  /** Index of the source item in its paragraph range. */
  item: number
  chars: number
  /** Glue and penalties only: a line may end here. */
  breakable: boolean
  /** A penalty that prints a hyphen when the line ends on it. */
  hyphen: boolean
  /** A tab that pushes what follows against the right indent. */
  rightIndent?: boolean
  /** Lines after the first start at this atom's position (InDesign's "indent to here"). */
  indentHere?: boolean
  object?: IdmlLayoutAnchoredObject
  /** Index into the paragraph's `footnotes`. */
  footnote?: number
}

/** One real paragraph: the items of a range between two paragraph breaks. */
export interface RealParagraph {
  readonly range: IdmlLayoutParagraph
  readonly from: number
  /** Index of the break that ends it, or the item count. */
  readonly to: number
}

export interface ItemizeContext {
  readonly formats: PagedFormats
  readonly measurer: TextMeasurer
  /** The label of the page the text is on, for automatic page numbers. */
  readonly pageName?: string
  /** The text a text variable shows here; undefined keeps InDesign's last result. */
  readonly variableText?: (variable: string) => string | undefined
  /** Number of the first footnote referenced in this paragraph (or of the footnote itself). */
  readonly footnoteNumber?: number
  readonly listNumber?: number
}

export interface ItemizedParagraph {
  readonly atoms: Atom[]
  readonly format: PagedParaFormat
  /** Leading drop-cap atoms, and the room they take beside the first lines. */
  readonly dropCount: number
  readonly dropWidth: number
  readonly footnotes: readonly (readonly IdmlLayoutParagraph[])[]
  /** The paragraph holds a table: it is set as rows, not lines. */
  readonly table?: IdmlLayoutTable
  /** Constructs met that are drawn approximately or not at all. */
  readonly unsupported: readonly string[]
}

/** Cut a paragraph range at its breaks. A range that ends on a break has no empty tail. */
export function splitRange(range: IdmlLayoutParagraph): RealParagraph[] {
  const paragraphs: RealParagraph[] = []
  let from = 0
  for (let index = 0; index < range.items.length; index += 1) {
    if (range.items[index]!.kind !== "break") continue
    paragraphs.push({ range, from, to: index })
    from = index + 1
  }
  if (from < range.items.length) paragraphs.push({ range, from, to: range.items.length })
  return paragraphs
}

/** How the break that ends this paragraph tells the next one to start (a page break character, say). */
export function breakAfter(paragraph: RealParagraph): string | undefined {
  const item = paragraph.range.items[paragraph.to]
  return item?.kind === "break" ? item.props?.paragraphBreakType : undefined
}

// Captured separators land on odd indexes of the split.
const SEPARATORS = /( |\u00A0|\u00AD|\u200B|\u2028|\n|\t)/
const AFTER_HYPHEN = /(?<=[-\u2010\u2013\u2014])(?=.)/u
const UNSPACED_SCRIPT = /[\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/
const LOWER_RUN = /(\p{Ll}+)/u

let segmenter: Intl.Segmenter | undefined
function unspacedWords(text: string): string[] {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "word" })
  return [...segmenter.segment(text)].map((entry) => entry.segment)
}

class Itemizer {
  readonly atoms: Atom[] = []
  readonly footnotes: (readonly IdmlLayoutParagraph[])[] = []
  readonly unsupported = new Set<string>()
  table: IdmlLayoutTable | undefined

  private readonly context: ItemizeContext
  private readonly format: PagedParaFormat

  constructor(context: ItemizeContext, format: PagedParaFormat) {
    this.context = context
    this.format = format
  }

  private advance(format: PagedCharFormat, text: string): number {
    if (!text) return 0
    return this.context.measurer.width(format.face, text) * format.size * format.horizontalScale
      + text.length * format.tracking
  }

  box(text: string, format: PagedCharFormat, run: PagedRunFormat, item: number): Atom {
    const width = this.advance(format, text)
    const [minLetter, maxLetter] = this.format.letterSpacing
    const [minGlyph, maxGlyph] = this.format.glyphScaling
    const atom: Atom = {
      kind: BOX,
      width,
      stretch: text.length * format.size * maxLetter + width * (maxGlyph - 1),
      shrink: text.length * format.size * -Math.min(0, minLetter) + width * (1 - minGlyph),
      text,
      format,
      leading: run.leading,
      item,
      chars: text.length,
      breakable: false,
      hyphen: false,
    }
    this.atoms.push(atom)
    return atom
  }

  private glue(format: PagedCharFormat, run: PagedRunFormat, item: number, breakable: boolean): void {
    const space = this.advance(format, " ")
    const [min, desired, max] = this.format.wordSpacing
    this.atoms.push({
      kind: GLUE,
      width: space * desired,
      stretch: space * Math.max(0, max - desired),
      shrink: space * Math.max(0, desired - min),
      text: " ",
      format,
      leading: run.leading,
      item,
      chars: 1,
      breakable,
      hyphen: false,
    })
  }

  private mark(kind: number, format: PagedCharFormat, run: PagedRunFormat, item: number, extra: Partial<Atom> = {}): void {
    this.atoms.push({
      kind,
      width: 0,
      stretch: 0,
      shrink: 0,
      text: "",
      format,
      leading: run.leading,
      item,
      chars: 0,
      breakable: true,
      hyphen: false,
      ...extra,
    })
  }

  tab(run: PagedRunFormat, item: number, rightIndent: boolean): void {
    this.mark(TAB, run.base, run, item, { breakable: false, ...(rightIndent ? { rightIndent } : {}) })
  }

  private word(word: string, format: PagedCharFormat, run: PagedRunFormat, item: number): void {
    const pieces = UNSPACED_SCRIPT.test(word) ? unspacedWords(word) : word.split(AFTER_HYPHEN)
    for (let index = 0; index < pieces.length; index += 1) {
      if (index > 0 && !run.noBreak) this.mark(PENALTY, format, run, item)
      this.box(pieces[index]!, format, run, item)
    }
  }

  /** Text of one run: cut into boxes, glue and break opportunities. */
  text(text: string, run: PagedRunFormat, item: number): void {
    if (!text) return
    const cased = run.caps === "all" ? text.toUpperCase() : text
    const segments = run.caps === "small" && run.small ? cased.split(LOWER_RUN) : [cased]
    for (let segment = 0; segment < segments.length; segment += 1) {
      const lower = run.caps === "small" && segment % 2 === 1
      const format = lower && run.small ? run.small : run.base
      const parts = (lower ? segments[segment]!.toUpperCase() : segments[segment]!).split(SEPARATORS)
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index]!
        if (!part) continue
        if (index % 2 === 0) this.word(part, format, run, item)
        else if (part === " ") this.glue(format, run, item, !run.noBreak)
        else if (part === "\u00A0") this.glue(format, run, item, false)
        else if (part === "\t") this.tab(run, item, false)
        else if (part === "\u2028" || part === "\n") this.mark(LINE_BREAK, format, run, item)
        else if (run.noBreak) continue
        else if (part === "\u00AD") this.mark(PENALTY, format, run, item, { hyphen: true, text: "-", width: this.advance(format, "-") })
        else this.mark(PENALTY, format, run, item)
      }
    }
  }

  /**
   * Lift the first `count` characters out of the line flow and scale them so
   * their capitals reach from the first line's cap height to the baseline of
   * line `lines`. Returns how many atoms were lifted and the width they take.
   */
  dropCaps(count: number, lines: number): { dropCount: number; dropWidth: number } {
    const { atoms, context, format } = this
    const { measurer, formats } = context
    const body = format.run
    const target = (lines - 1) * body.leading + measurer.metrics(body.base.face).capHeight * body.base.size
    let remaining = count
    let dropCount = 0
    let dropWidth = 0
    while (remaining > 0 && dropCount < atoms.length) {
      const atom = atoms[dropCount]!
      if (atom.kind !== BOX && atom.kind !== GLUE) break
      if (atom.kind === BOX && atom.chars > remaining) {
        // The drop cap ends inside this word: cut the word in two.
        const rest: Atom = { ...atom, text: atom.text.slice(remaining), chars: atom.chars - remaining }
        rest.width = this.advance(rest.format, rest.text)
        atom.text = atom.text.slice(0, remaining)
        atom.chars = remaining
        atoms.splice(dropCount + 1, 0, rest)
      }
      const scale = target / (measurer.metrics(atom.format.face).capHeight * atom.format.size)
      atom.format = formats.format({
        ...atom.format,
        size: atom.format.size * scale,
        tracking: atom.format.tracking * scale,
        shift: 0,
      })
      atom.kind = DROP
      atom.width = this.advance(atom.format, atom.text)
      atom.stretch = 0
      atom.shrink = 0
      dropWidth += atom.width
      remaining -= atom.chars
      dropCount += 1
    }
    return { dropCount, dropWidth }
  }
}

/** Turn one real paragraph into the atoms the line breaker works on. */
export function itemizeParagraph(paragraph: RealParagraph, context: ItemizeContext): ItemizedParagraph {
  const { range } = paragraph
  const { formats } = context
  const format = formats.paragraph(range.style, range.props)
  const itemizer = new Itemizer(context, format)

  if (format.listPrefix) {
    itemizer.text(format.listPrefix.replace("^#", String(context.listNumber ?? 1)), format.run, paragraph.from)
  }
  for (let index = paragraph.from; index < paragraph.to; index += 1) {
    const item = range.items[index]!
    if (item.kind === "unsupported") {
      itemizer.unsupported.add(item.name)
      continue
    }
    const run = formats.run(range.style, range.props, item.style, item.props)
    switch (item.kind) {
      case "text":
        itemizer.text(item.text, run, index)
        break
      case "tab":
        itemizer.tab(run, index, false)
        break
      case "variable":
        itemizer.text(context.variableText?.(item.variable) ?? item.resultText, run, index)
        break
      case "marker":
        if (item.marker === "page-number") itemizer.text(context.pageName ?? "0", run, index)
        else if (item.marker === "footnote-number") itemizer.text(String(context.footnoteNumber ?? 1), run, index)
        else if (item.marker === "right-indent-tab") itemizer.tab(run, index, true)
        else if (item.marker === "indent-here") itemizer.box("", run.base, run, index).indentHere = true
        break
      case "footnote": {
        const number = (context.footnoteNumber ?? 1) + itemizer.footnotes.length
        itemizer.box(String(number), formats.reference(run), run, index).footnote = itemizer.footnotes.length
        itemizer.footnotes.push(item.paragraphs)
        break
      }
      case "table":
        itemizer.table = item.table
        break
      case "object": {
        const atom = itemizer.box("", run.base, run, index)
        atom.kind = OBJECT
        atom.object = item.object
        atom.width = item.object.width
        atom.leading = Math.max(run.leading, item.object.height)
        if (item.object.position !== "InlinePosition") itemizer.unsupported.add("anchored frame")
        break
      }
      default:
        break
    }
  }

  const drop = format.dropCapCharacters > 0
    ? itemizer.dropCaps(format.dropCapCharacters, format.dropCapLines)
    : { dropCount: 0, dropWidth: 0 }
  return {
    atoms: itemizer.atoms,
    format,
    ...drop,
    footnotes: itemizer.footnotes,
    ...(itemizer.table ? { table: itemizer.table } : {}),
    unsupported: [...itemizer.unsupported],
  }
}
