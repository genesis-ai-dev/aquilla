import {
  idmlLayoutParagraphKey,
  type IdmlLayoutInline,
  type IdmlLayoutModel,
  type IdmlLayoutParagraph,
} from "@aquilla/idml-roundtrip"
import type { DisplayFormat, DisplayPage, DisplayPageBox } from "./display"
import { frameColumns, StoryFlow, type FlowContext } from "./flow"
import { PagedFormats } from "./formats"
import { itemizeParagraph, splitRange } from "./itemize"
import type { TextMeasurer } from "./measure"
import { buildDisplayPage } from "./page"

/** New text for part of a slot: characters `start` to `end` of its source text. `null` keeps them. */
export type PagedPatchPiece = readonly [slot: number, start: number, end: number, text: string | null]

/** New text for some slots of one paragraph range. `null` puts the source text back. */
export interface PagedPatch {
  /** `memberPath#elementPath`, as `idmlLayoutParagraphKey` builds it. */
  readonly key: string
  readonly slots: readonly (readonly [slot: number, text: string | null])[]
  /**
   * For a paragraph imported as several cells, each holding part of a slot.
   * Every piece of a slot comes in one patch; what no piece covers keeps the
   * source text, as the export's merge does (`mergeIdmlSliceTargetHtml`).
   */
  readonly pieces?: readonly PagedPatchPiece[]
}

/** A slot's text with its pieces written in. Pieces that overlap an earlier one are dropped. */
function stitchPieces(source: string, pieces: readonly PagedPatchPiece[]): string {
  const ordered = [...pieces].sort((left, right) => left[1] - right[1])
  let cursor = 0
  let text = ""
  for (const [, start, end, replacement] of ordered) {
    const from = Math.min(Math.max(start, 0), source.length)
    const to = Math.min(Math.max(end, from), source.length)
    if (from < cursor) continue
    text += source.slice(cursor, from) + (replacement ?? source.slice(from, to))
    cursor = to
  }
  return text + source.slice(cursor)
}

/** What a set of patches touched, before anything is set again. */
export interface PagedEdit {
  readonly flows: Map<StoryFlow, [first: number, last: number][]>
  /** The paragraph ranges whose text changed. */
  readonly touched: readonly IdmlLayoutParagraph[]
  /** Text outside the body stories changed (a master frame, a frame anchored in text). */
  readonly loose: boolean
}

export interface PagedChange {
  /** Pages whose drawing may differ. */
  readonly pages: number[]
  /** Every page may differ. */
  readonly all: boolean
}

interface RangeEntry {
  readonly range: IdmlLayoutParagraph
  readonly flow?: StoryFlow
  /** Real paragraphs of the top-level range this one sits in. */
  readonly first: number
  readonly last: number
}

/** Past this many separate edits in one story, setting it whole is cheaper than chasing each. */
const MAX_INCREMENTAL_EDITS = 12

function nested(item: IdmlLayoutInline): readonly (readonly IdmlLayoutParagraph[])[] {
  if (item.kind === "footnote") return [item.paragraphs]
  if (item.kind === "table") return item.table.cells.map((cell) => cell.paragraphs)
  return []
}

/**
 * A package set on its pages: one flow per story that has frames on document
 * pages, and the page lists built from them on request.
 */
export class PagedDocument {
  readonly formats: PagedFormats
  readonly flows: StoryFlow[] = []
  private readonly flowOfStory = new Map<string, StoryFlow>()
  private readonly ranges = new Map<string, RangeEntry>()
  private readonly originals = new WeakMap<object, string>()
  private paginated = false
  readonly model: IdmlLayoutModel
  readonly measurer: TextMeasurer

  constructor(model: IdmlLayoutModel, measurer: TextMeasurer) {
    this.model = model
    this.measurer = measurer
    this.formats = new PagedFormats(model)
    const context: FlowContext = { model, formats: this.formats, measurer }
    for (const story of Object.values(model.stories)) {
      const onPages = story.frames.some((frame) => model.frames[frame]!.page >= 0)
      const flow = onPages
        ? new StoryFlow(story, story.frames.flatMap((frame) => frameColumns(model, frame)), context)
        : undefined
      if (flow) {
        this.flows.push(flow)
        this.flowOfStory.set(story.id, flow)
      }
      story.paragraphs.forEach((range, index) => {
        const first = flow ? flow.rangeStart[index]! : 0
        const last = flow ? flow.rangeStart[index + 1]! - 1 : -1
        const register = (paragraph: IdmlLayoutParagraph): void => {
          this.ranges.set(idmlLayoutParagraphKey(story.memberPath, paragraph.elementPath), {
            range: paragraph,
            ...(flow ? { flow } : {}),
            first,
            last,
          })
          for (const item of paragraph.items) {
            for (const list of nested(item)) list.forEach(register)
          }
        }
        register(range)
      })
    }
  }

  flowOf(story: string): StoryFlow | undefined {
    return this.flowOfStory.get(story)
  }

  /** Itemize ranges, and what is nested in them, so the measurer hears of every piece of text. */
  private itemize(ranges: readonly IdmlLayoutParagraph[]): void {
    const context = { formats: this.formats, measurer: this.measurer }
    for (const range of ranges) {
      for (const paragraph of splitRange(range)) itemizeParagraph(paragraph, context)
      for (const item of range.items) {
        for (const list of nested(item)) this.itemize(list)
      }
    }
  }

  /**
   * Touch every piece of text once, so the measurer knows what to ask the
   * browser for and every face the package uses is listed.
   */
  warm(): void {
    for (const story of Object.values(this.model.stories)) this.itemize(story.paragraphs)
  }

  paginate(): void {
    for (const flow of this.flows) flow.paginate()
    this.paginated = true
  }

  /** Set again what was set with guessed widths. True when something was. */
  settle(): boolean {
    let any = false
    for (const flow of this.flows) {
      if (flow.forgetGuessed()) {
        flow.paginate()
        any = true
      }
    }
    return any
  }

  /** The fonts changed: every width is stale. */
  reset(): void {
    for (const flow of this.flows) flow.reset()
    this.paginated = false
  }

  /** Pages the document has, plus the ones added for text that does not fit. */
  get pageCount(): number {
    let extra = 0
    for (const flow of this.flows) extra = Math.max(extra, flow.overset)
    return this.model.pages.length + extra
  }

  pageBoxes(): DisplayPageBox[] {
    const { pages } = this.model
    const boxes: DisplayPageBox[] = pages.map((page) => ({
      width: page.width,
      height: page.height,
      name: page.name,
      spread: page.spread,
      side: page.side,
    }))
    const last = pages[pages.length - 1]
    for (let index = pages.length; index < this.pageCount; index += 1) {
      boxes.push({ width: last?.width ?? 0, height: last?.height ?? 0, name: "", spread: -1, side: "right" })
    }
    return boxes
  }

  /** Write the new text into the model. Nothing is set again yet. */
  apply(patches: readonly PagedPatch[]): PagedEdit {
    const flows = new Map<StoryFlow, [number, number][]>()
    const touched: IdmlLayoutParagraph[] = []
    let loose = false
    for (const patch of patches) {
      const entry = this.ranges.get(patch.key)
      if (!entry) continue
      let changed = false
      const whole = new Map(patch.slots)
      const pieces = new Map<number, PagedPatchPiece[]>()
      for (const piece of patch.pieces ?? []) {
        const list = pieces.get(piece[0])
        if (list) list.push(piece)
        else pieces.set(piece[0], [piece])
      }
      for (const item of entry.range.items) {
        if (item.kind !== "text" || !item.editable) continue
        const parts = pieces.get(item.slot)
        if (!parts && !whole.has(item.slot)) continue
        if (!this.originals.has(item)) this.originals.set(item, item.text)
        const source = this.originals.get(item) ?? item.text
        const next = parts ? stitchPieces(source, parts) : whole.get(item.slot) ?? source
        if (item.text === next) continue
        item.text = next
        changed = true
      }
      if (!changed) continue
      touched.push(entry.range)
      if (!entry.flow) {
        loose = true
      } else if (entry.last >= entry.first) {
        const spans = flows.get(entry.flow)
        if (spans) spans.push([entry.first, entry.last])
        else flows.set(entry.flow, [[entry.first, entry.last]])
      }
    }
    return { flows, touched, loose }
  }

  /** Itemize what an edit touched, so its new words get measured before it is set. */
  warmEdit(edit: PagedEdit): void {
    this.itemize(edit.touched)
  }

  private pageOfColumn(flow: StoryFlow, column: number): number {
    const entry = flow.columns[column]
    if (!entry) return -1
    return entry.overset > 0 ? this.model.pages.length + entry.overset - 1 : entry.page
  }

  /** Set the edited paragraphs again and move what follows them. */
  repaginate(edit: PagedEdit): PagedChange {
    if (!this.paginated) return { pages: [], all: true }
    const before = this.pageCount
    const pages = new Set<number>()
    let all = edit.loose
    for (const [flow, spans] of edit.flows) {
      if (spans.length > MAX_INCREMENTAL_EDITS) {
        for (const [first, last] of spans) flow.invalidate(first, last)
        flow.paginate()
        all = true
        continue
      }
      spans.sort((left, right) => left[0] - right[0])
      for (const [first, last] of spans) {
        const { from, to } = flow.repaginate(first, last)
        for (let column = from; column <= to; column += 1) {
          const page = this.pageOfColumn(flow, column)
          if (page >= 0) pages.add(page)
        }
      }
    }
    if (this.pageCount !== before) all = true
    return { pages: [...pages].sort((left, right) => left - right), all }
  }

  /** The page a paragraph range starts on, or -1 when it is not on one (master text, a frame anchored in text). */
  pageOf(key: string): number {
    const entry = this.ranges.get(key)
    if (!entry?.flow || !this.paginated || entry.last < entry.first) return -1
    return this.pageOfColumn(entry.flow, entry.flow.columnOf(entry.first))
  }

  page(index: number): DisplayPage {
    return buildDisplayPage(this, index)
  }

  /** Formats from `from` on, for the drawing code: it is sent each one once. */
  displayFormats(from: number): DisplayFormat[] {
    const { formats, faces } = this.formats
    const list: DisplayFormat[] = []
    for (let index = from; index < formats.length; index += 1) {
      const format = formats[index]!
      const face = faces[format.face]!
      list.push({
        id: format.id,
        family: face.family,
        style: face.style,
        ligatures: face.ligatures,
        size: format.size,
        horizontalScale: format.horizontalScale,
        tracking: format.tracking,
        shift: format.shift,
        skew: format.skew,
        color: format.color ?? "",
        ...(format.stroke ? { stroke: format.stroke, strokeWidth: format.strokeWidth } : {}),
        underline: format.underline,
        strike: format.strike,
      })
    }
    return list
  }
}
