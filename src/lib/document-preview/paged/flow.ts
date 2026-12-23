import type { IdmlLayoutModel, IdmlLayoutParagraph, IdmlLayoutStory } from "@aquilla/idml-roundtrip"
import { composeParagraph, paragraphLines, restoreParagraph, type ComposedParagraph, type DropCarry, type ParagraphLines } from "./compose"
import type { PagedFormats } from "./formats"
import { breakAfter, splitRange, type ItemizeContext, type RealParagraph } from "./itemize"
import type { TextMeasurer } from "./measure"

/** Where a column's text begins: a real paragraph of the story and a line of it. */
export interface FrameStart {
  readonly paragraph: number
  readonly line: number
}

/** One column of one text frame: the box a run of lines is poured into. */
export interface Column {
  /** Index into `model.frames`. */
  readonly frame: number
  /** Index into `model.pages`, or -1. */
  readonly page: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly firstBaseline: string
  readonly minimumFirstBaseline: number
  readonly firstInFrame: boolean
  /** The column's page is a right-hand (odd) page. */
  readonly odd: boolean
  /** 0 for a column of the document; n for the nth column added to hold text that does not fit. */
  readonly overset: number
}

export interface PlacedLine {
  readonly paragraph: number
  readonly line: number
  /** Page coordinates. */
  readonly baseline: number
  readonly lines: ParagraphLines
}

export interface FlowContext {
  readonly model: IdmlLayoutModel
  readonly formats: PagedFormats
  readonly measurer: TextMeasurer
  readonly variableText?: (variable: string) => string | undefined
  /** Page label for automatic page numbers when the column is not on a document page. */
  readonly pageName?: string
}

/** How many extra columns a story may take before the rest is given up on. */
const MAX_OVERSET_COLUMNS = 40
const EPSILON = 0.01

/** The columns of one text frame, left to right. */
export function frameColumns(model: IdmlLayoutModel, frameIndex: number): Column[] {
  const frame = model.frames[frameIndex]!
  const page = model.pages[frame.page]
  const [top, left, bottom, right] = frame.insets
  const count = Math.max(1, frame.columns)
  const innerWidth = Math.max(0, frame.box.width - left - right)
  const width = Math.max(0, (innerWidth - (count - 1) * frame.gutter) / count)
  const number = page ? Number.parseInt(page.name, 10) : Number.NaN
  const odd = Number.isFinite(number) ? number % 2 === 1 : page?.side === "right"
  const columns: Column[] = []
  for (let index = 0; index < count; index += 1) {
    columns.push({
      frame: frameIndex,
      page: frame.page,
      x: frame.box.x + left + index * (width + frame.gutter),
      y: frame.box.y + top,
      width,
      height: Math.max(0, frame.box.height - top - bottom),
      firstBaseline: frame.firstBaseline,
      minimumFirstBaseline: frame.minimumFirstBaseline,
      firstInFrame: index === 0,
      odd,
      overset: 0,
    })
  }
  return columns
}

function sameCarry(a: DropCarry | undefined, b: DropCarry | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.lines === b.lines && a.width === b.width)
}

function sameStart(a: FrameStart | undefined, b: FrameStart | undefined): boolean {
  return a !== undefined && b !== undefined && a.paragraph === b.paragraph && a.line === b.line
}

/**
 * One story poured through its chain of columns.
 *
 * What is kept is small: the lines of each paragraph and, per column, the
 * paragraph and line it starts on. A column's content is always rebuilt from
 * its start, so drawing a page and paginating a book run the same code.
 */
export class StoryFlow {
  readonly paragraphs: RealParagraph[] = []
  /** Index of the first real paragraph of each paragraph range. */
  readonly rangeStart: number[] = []
  readonly columns: Column[]
  /** `starts[c]` is where column `c` begins; one entry more than the columns that hold text. */
  starts: FrameStart[] = []
  /** Text is left over after the last extra column. */
  truncated = false
  /** The document's own columns; any after them were added for text that does not fit. */
  readonly realColumns: number
  private records: (ParagraphLines | undefined)[] = []
  /** Paragraphs set while the measurer was guessing. */
  private readonly guessed = new Set<number>()
  private readonly byFrame = new Map<number, number[]>()

  readonly story: IdmlLayoutStory
  private readonly context: FlowContext

  constructor(story: IdmlLayoutStory, columns: Column[], context: FlowContext) {
    this.story = story
    this.context = context
    for (const range of story.paragraphs) {
      this.rangeStart.push(this.paragraphs.length)
      for (const paragraph of splitRange(range)) this.paragraphs.push(paragraph)
    }
    this.rangeStart.push(this.paragraphs.length)
    this.columns = columns
    this.realColumns = columns.length
    columns.forEach((column, index) => {
      const list = this.byFrame.get(column.frame)
      if (list) list.push(index)
      else this.byFrame.set(column.frame, [index])
    })
  }

  /** Indexes of the columns of one frame. */
  columnsOfFrame(frame: number): readonly number[] {
    return this.byFrame.get(frame) ?? []
  }

  /** The story has text on extra columns: it does not fit its frames. */
  get overset(): number {
    return Math.max(0, this.starts.length - 1 - this.realColumns)
  }

  private itemizeContext(column: Column, paragraph: number): ItemizeContext {
    const { context } = this
    const pageName = context.model.pages[column.page]?.name ?? context.pageName
    const format = context.formats.paragraph(this.paragraphs[paragraph]!.range.style, this.paragraphs[paragraph]!.range.props)
    return {
      formats: context.formats,
      measurer: context.measurer,
      ...(pageName !== undefined ? { pageName } : {}),
      ...(context.variableText ? { variableText: context.variableText } : {}),
      ...(format.numbered ? { listNumber: this.listNumber(paragraph) } : {}),
    }
  }

  private listNumber(paragraph: number): number {
    const { formats } = this.context
    const style = this.paragraphs[paragraph]!.range.style
    let number = 1
    for (let index = paragraph - 1; index >= 0; index -= 1) {
      const { range } = this.paragraphs[index]!
      if (range.style !== style || !formats.paragraph(range.style, range.props).numbered) break
      number += 1
    }
    return number
  }

  /** The lines of a paragraph that starts (or, when `continuing`, carries on) in `column`. */
  private record(paragraph: number, column: Column, continuing: boolean): ParagraphLines {
    const cached = this.records[paragraph]
    const carryIn = paragraph > 0 ? this.records[paragraph - 1]?.carryOut : undefined
    if (cached && (continuing || (cached.width === column.width && sameCarry(cached.carryIn, carryIn)))) return cached
    const { measurer } = this.context
    const guesses = measurer.guesses ?? 0
    const lines = paragraphLines(
      composeParagraph(this.paragraphs[paragraph]!, column.width, this.itemizeContext(column, paragraph), carryIn),
    )
    this.records[paragraph] = lines
    if ((measurer.guesses ?? 0) !== guesses) this.guessed.add(paragraph)
    return lines
  }

  /** The atoms of a placed paragraph, to draw its lines. */
  restore(paragraph: number, lines: ParagraphLines, column: Column): ComposedParagraph {
    return restoreParagraph(this.paragraphs[paragraph]!, lines, this.itemizeContext(column, paragraph))
  }

  /** Forget the lines of these paragraphs: their text changed. */
  invalidate(first: number, last: number): void {
    for (let index = first; index <= last; index += 1) this.records[index] = undefined
    // A drop cap reaching into the next paragraphs is re-checked when they are next asked for.
  }

  /** Forget every paragraph set with guessed widths. True when there were any. */
  forgetGuessed(): boolean {
    if (this.guessed.size === 0) return false
    for (const paragraph of this.guessed) this.records[paragraph] = undefined
    this.guessed.clear()
    return true
  }

  /** Forget every line: the fonts changed. */
  reset(): void {
    this.records = []
    this.guessed.clear()
    this.starts = []
    this.columns.length = this.realColumns
  }

  private firstBaseline(column: Column, lines: ParagraphLines, line: number): number {
    const { base } = lines.format.run
    const metrics = this.context.measurer.metrics(base.face)
    let offset: number
    switch (column.firstBaseline) {
      case "LeadingOffset": offset = lines.leadings[line]!; break
      case "FixedHeight": offset = column.minimumFirstBaseline; break
      case "CapHeight": offset = metrics.capHeight * base.size; break
      case "XHeight": offset = metrics.xHeight * base.size; break
      case "EmboxHeight": offset = base.size; break
      default: offset = metrics.ascent * base.size
    }
    return Math.max(offset, column.minimumFirstBaseline)
  }

  /** Whether a paragraph told to start in a new column, frame or page may start here. */
  private mayStart(paragraph: number, start: string, columnIndex: number, atTop: boolean): boolean {
    const forced = paragraph > 0 ? breakAfter(this.paragraphs[paragraph - 1]!) : undefined
    return this.satisfies(start, columnIndex, atTop) && this.satisfies(forced, columnIndex, atTop)
  }

  private satisfies(rule: string | undefined, columnIndex: number, atTop: boolean): boolean {
    if (!rule || rule === "Anywhere") return true
    if (!atTop) return false
    const column = this.columns[columnIndex]!
    // An extra column stands for whatever the text was waiting for, or the flow would never end.
    if (column.overset > 0) return true
    const previous = this.columns[columnIndex - 1]
    const newPage = !previous || previous.page !== column.page
    switch (rule) {
      case "NextFrame": return column.firstInFrame
      case "NextPage": return newPage
      case "NextOddPage": return newPage && column.odd
      case "NextEvenPage": return newPage && !column.odd
      default: return true
    }
  }

  /**
   * Pour text into one column from `start` and return where the next column
   * begins. With `placed`, also list the lines and their baselines.
   */
  fill(columnIndex: number, start: FrameStart, placed?: PlacedLine[]): FrameStart {
    const column = this.columns[columnIndex]!
    const bottom = column.y + column.height + EPSILON
    const count = this.paragraphs.length
    let paragraph = start.paragraph
    let line = start.line
    let baseline = 0
    let atTop = true
    let spaceAfter = 0
    // First paragraph of a run held together by "keep with next", and what was placed before it.
    let chain = -1
    let chainMark = 0
    let keepLines = 0
    const ys: number[] = []

    while (paragraph < count) {
      const lines = this.record(paragraph, column, line > 0)
      const { format } = lines
      if (line === 0 && !this.mayStart(paragraph, format.start, columnIndex, atTop)) break
      const total = lines.starts.length
      const remaining = total - line

      // Two paragraphs of one style can have their own space between them, whatever each asks for.
      const gap = format.sameStyleSpacing !== undefined
        && this.paragraphs[paragraph - 1]?.range.style === this.paragraphs[paragraph]!.range.style
        ? format.sameStyleSpacing
        : spaceAfter + format.spaceBefore

      ys.length = 0
      let y = baseline
      let fit = 0
      for (let index = line; index < total; index += 1) {
        y = atTop && index === line
          ? column.y + this.firstBaseline(column, lines, index)
          : y + lines.leadings[index]! + (index === 0 ? gap : 0)
        ys.push(y)
        if (y > bottom) break
        fit += 1
      }

      let take = fit
      if (fit < remaining) {
        if (format.keepTogether) take = 0
        else {
          if (remaining - take < format.keepLast) take = remaining - format.keepLast
          if (line === 0 && take < format.keepFirst) take = 0
          if (take < 0) take = 0
        }
        // Holding lines back from an empty column would leave it empty for ever.
        if (take === 0 && atTop) take = Math.max(1, fit)
      }

      if (chain !== -1 && line === 0 && take < Math.min(keepLines, total)) {
        if (placed) placed.length = chainMark
        return { paragraph: chain, line: 0 }
      }
      if (take === 0) break

      const mark = placed ? placed.length : 0
      if (placed) {
        for (let index = 0; index < take; index += 1) {
          placed.push({ paragraph, line: line + index, baseline: ys[index]!, lines })
        }
      }
      baseline = ys[take - 1]!
      const wasAtTop = atTop
      atTop = false
      if (take < remaining) return { paragraph, line: line + take }

      if (format.keepWithNext > 0) {
        // A paragraph that opens the column, or came over from the last one, cannot move on.
        if (chain === -1 && line === 0 && !wasAtTop) {
          chain = paragraph
          chainMark = mark
        }
        keepLines = format.keepWithNext
      } else {
        chain = -1
      }
      spaceAfter = format.spaceAfter
      paragraph += 1
      line = 0
    }
    // Stopped by a break the author put in: "keep with next" does not pull the heading over it.
    return { paragraph, line }
  }

  private extraColumn(): boolean {
    const last = this.columns[this.columns.length - 1]
    if (!last || last.overset >= MAX_OVERSET_COLUMNS) return false
    this.columns.push({ ...last, page: -1, firstInFrame: true, overset: last.overset + 1 })
    return true
  }

  /**
   * Pour the story from column `from` on. When `edited` is given, stop at the
   * first column past that paragraph that starts where it did before: nothing
   * after it can have moved. Returns the last column that was poured again.
   */
  private pour(from: number, edited?: number): number {
    const previous = this.starts
    const starts: FrameStart[] = previous.slice(0, from + 1)
    if (from === 0) starts[0] = { paragraph: 0, line: 0 }
    const count = this.paragraphs.length
    this.truncated = false
    let column = from
    for (;;) {
      if (column >= this.columns.length && !this.extraColumn()) {
        this.truncated = true
        column -= 1
        break
      }
      const next = this.fill(column, starts[column]!)
      starts[column + 1] = next
      if (next.paragraph >= count) break
      if (edited !== undefined && next.paragraph > edited && sameStart(next, previous[column + 1])) {
        for (let index = column + 2; index < previous.length; index += 1) starts[index] = previous[index]!
        break
      }
      column += 1
    }
    this.starts = starts
    this.columns.length = Math.max(this.realColumns, starts.length - 1)
    return column
  }

  paginate(): void {
    if (this.columns.length === 0) return
    this.columns.length = this.realColumns
    this.pour(0)
  }

  /** The column a paragraph starts in. */
  columnOf(paragraph: number): number {
    let low = 0
    let high = Math.max(0, this.starts.length - 2)
    while (low < high) {
      const middle = (low + high + 1) >> 1
      const start = this.starts[middle]!
      if (start.paragraph < paragraph || (start.paragraph === paragraph && start.line === 0)) low = middle
      else high = middle - 1
    }
    return low
  }

  /**
   * Paragraphs `first`..`last` changed: set them again and move what follows.
   * Returns the first and last column whose content may differ.
   */
  repaginate(first: number, last: number): { from: number; to: number } {
    if (this.columns.length === 0 || this.starts.length === 0) return { from: 0, to: -1 }
    const before = this.starts.length
    this.invalidate(first, last)
    // One column back: a paragraph that got shorter may now fit at the foot of the column before.
    const from = Math.max(0, this.columnOf(first) - 1)
    const to = this.pour(from, last)
    // Columns that emptied, or extra ones that went away, need clearing too.
    return { from, to: Math.max(to, this.starts.length === before ? to : before - 2) }
  }

  /** The lines of one column, as `fill` places them. */
  column(index: number): PlacedLine[] {
    const start = this.starts[index]
    const placed: PlacedLine[] = []
    if (start && index < this.starts.length - 1) this.fill(index, start, placed)
    return placed
  }

  /** The paragraph range a real paragraph belongs to. */
  rangeOf(paragraph: number): IdmlLayoutParagraph {
    return this.paragraphs[paragraph]!.range
  }
}
