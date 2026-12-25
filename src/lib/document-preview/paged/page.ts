import {
  idmlLayoutMasterPage,
  idmlLayoutParagraphKey,
  type IdmlLayoutPage,
  type IdmlLayoutPageItem,
  type IdmlLayoutStory,
} from "@aquilla/idml-roundtrip"
import { layoutDropCaps, layoutLine, type ComposedParagraph, type LaidRun } from "./compose"
import type { DisplayLine, DisplayNote, DisplayOp, DisplayPage, DisplayRun } from "./display"
import type { PagedDocument } from "./document"
import { frameColumns, StoryFlow } from "./flow"
import { evaluateTextVariable, type PageSpan } from "./variables"

/** How deep frames anchored in text anchored in text are followed. */
const MAX_DEPTH = 4

interface Surroundings {
  readonly pageName?: string
  readonly variableText?: (variable: string) => string | undefined
}

class PageBuilder {
  readonly notes = new Set<DisplayNote>()
  readonly unsupported = new Set<string>()
  private readonly emptyStories = new Map<string, boolean>()

  private readonly document: PagedDocument

  constructor(document: PagedDocument) {
    this.document = document
  }

  private isEmpty(story: IdmlLayoutStory): boolean {
    let empty = this.emptyStories.get(story.id)
    if (empty === undefined) {
      empty = story.paragraphs.every((range) => range.items.every((item) => (
        item.kind === "break" || (item.kind === "text" && item.text.length === 0)
      )))
      this.emptyStories.set(story.id, empty)
    }
    return empty
  }

  private runs(laid: readonly LaidRun[], x: number): DisplayRun[] {
    return laid.map((run) => ({
      x: x + run.x,
      text: run.text,
      format: run.format.id,
      wordSpacing: run.wordSpacing,
      elastic: run.elastic,
    }))
  }

  /** The lines of one column of a flow, moved by `dx`,`dy`. */
  column(flow: StoryFlow, index: number, dx: number, dy: number, depth: number, spans?: PageSpan[]): DisplayOp[] {
    const { model, measurer } = this.document
    const column = flow.columns[index]
    const placed = flow.column(index)
    const last = placed[placed.length - 1]
    if (!column || !last) return []

    const frame = model.frames[column.frame]!
    if (frame.rotated) this.unsupported.add("rotated frame")
    let shift = 0
    if (frame.verticalJustification === "BottomAlign" || frame.verticalJustification === "CenterAlign") {
      const { base } = last.lines.format.run
      const room = column.y + column.height - last.baseline - measurer.metrics(base.face).descent * base.size
      if (room > 0) shift = frame.verticalJustification === "BottomAlign" ? room : room / 2
    } else if (frame.verticalJustification === "JustifyAlign") {
      this.unsupported.add("vertically justified frame")
    }

    const under: DisplayOp[] = []
    const over: DisplayOp[] = []
    const x = column.x + dx
    let composed: ComposedParagraph | undefined
    let current = -1
    let shaded: { y: number; height: number } | undefined
    for (const entry of placed) {
      if (entry.paragraph !== current || !composed) {
        composed = flow.restore(entry.paragraph, entry.lines, column)
        current = entry.paragraph
        shaded = undefined
        for (const name of composed.unsupported) this.unsupported.add(name)
        if (Math.abs(composed.width - column.width) > 0.5) this.unsupported.add("columns of different widths")
      }
      const { format } = composed
      const { range } = flow.paragraphs[entry.paragraph]!
      const laid = layoutLine(composed, entry.line)
      const y = entry.baseline + shift + dy
      let slot = -1
      let lastSlot = -1
      for (let item = laid.firstItem; item >= 0 && item <= laid.lastItem; item += 1) {
        const source = range.items[item]
        if (source?.kind !== "text") continue
        if (slot < 0) slot = source.slot
        lastSlot = source.slot
      }
      const line: Omit<DisplayLine, "y" | "runs"> = {
        op: "line",
        key: idmlLayoutParagraphKey(flow.story.memberPath, range.elementPath),
        slot,
        lastSlot,
        left: x + laid.left,
        right: x + laid.right,
        height: composed.leadings[entry.line] ?? format.run.leading,
        letterSpacing: laid.letterSpacing,
        glyphScale: laid.glyphScale,
      }
      if (laid.runs.length > 0) over.push({ ...line, y, runs: this.runs(laid.runs, x) })
      if (entry.line === 0 && composed.dropCount > 0) {
        let drop = y
        for (let below = 1; below < format.dropCapLines; below += 1) {
          drop += composed.leadings[below] ?? format.run.leading
        }
        const caps = layoutDropCaps(composed)
        if (caps.length > 0) {
          over.push({ ...line, y: drop, right: x + laid.left, letterSpacing: 0, glyphScale: 1, runs: this.runs(caps, x) })
        }
      }
      for (const object of laid.objects) {
        over.push(...this.items(object.object.items, x + object.x, y - object.object.height, depth + 1, {}))
      }
      if (spans && laid.firstItem >= 0) {
        spans.push({ flow, paragraph: entry.paragraph, from: laid.firstItem, to: laid.lastItem })
      }

      const { base } = format.run
      const metrics = measurer.metrics(base.face)
      if (format.shading) {
        const { shading } = format
        const top = y - metrics.ascent * base.size - (shaded ? 0 : shading.top)
        const bottom = y + metrics.descent * base.size
          + (entry.line === composed.starts.length - 1 ? shading.bottom : 0)
        if (shaded) {
          shaded.height = bottom - shaded.y
        } else {
          const left = shading.columnWidth ? x - shading.left : x + format.leftIndent - shading.left
          const right = shading.columnWidth
            ? x + column.width + shading.right
            : x + column.width - format.rightIndent + shading.right
          const rect = { op: "rect" as const, x: left, y: top, width: right - left, height: bottom - top, fill: shading.color }
          under.push(rect)
          shaded = rect
        }
      }
      const above = entry.line === 0 ? format.ruleAbove : undefined
      const below = entry.line === composed.starts.length - 1 ? format.ruleBelow : undefined
      for (const rule of [above, below]) {
        if (!rule?.color || rule.weight <= 0) continue
        under.push({
          op: "rule",
          x1: (rule.columnWidth ? x : x + laid.left) + rule.leftIndent,
          x2: (rule.columnWidth ? x + column.width : x + laid.right) - rule.rightIndent,
          y: rule === above ? y - rule.offset - rule.weight / 2 : y + rule.offset + rule.weight / 2,
          weight: rule.weight,
          color: rule.color,
        })
      }
    }
    return [...under, ...over]
  }

  /** The text of one frame: from its story's flow, or set on the spot for a master or anchored frame. */
  frame(index: number, dx: number, dy: number, depth: number, around: Surroundings, spans?: PageSpan[]): DisplayOp[] {
    const { document } = this
    const { model } = document
    const frame = model.frames[index]
    const story = frame && model.stories[frame.story]
    if (!frame || !story || depth > MAX_DEPTH) return []
    let flow = frame.page >= 0 ? document.flowOf(story.id) : undefined
    if (!flow) {
      if (this.isEmpty(story)) return []
      flow = new StoryFlow(story, story.frames.flatMap((each) => frameColumns(model, each)), {
        model,
        formats: document.formats,
        measurer: document.measurer,
        ...around,
      })
      flow.paginate()
    }
    const ops: DisplayOp[] = []
    for (const column of flow.columnsOfFrame(index)) ops.push(...this.column(flow, column, dx, dy, depth, spans))
    return ops
  }

  private shape(item: IdmlLayoutPageItem, dx: number, dy: number): DisplayOp[] {
    const ops: DisplayOp[] = []
    if (item.kind === "text") {
      if (item.fill) {
        ops.push({ op: "rect", x: item.box.x + dx, y: item.box.y + dy, width: item.box.width, height: item.box.height, fill: item.fill })
      }
      return ops
    }
    if (item.fill || item.stroke) {
      ops.push({
        op: "path",
        d: item.path,
        dx,
        dy,
        ...(item.fill ? { fill: item.fill } : {}),
        ...(item.stroke ? { stroke: item.stroke, strokeWidth: item.strokeWeight ?? 1 } : {}),
      })
    }
    if (item.image) {
      const { box, href, name } = item.image
      if (!href) this.notes.add("linked-image")
      ops.push({ op: "image", x: box.x + dx, y: box.y + dy, width: box.width, height: box.height, name, ...(href ? { href } : {}) })
    }
    return ops
  }

  /** Page items back to front. `texts` holds frames whose text was set ahead of time. */
  items(
    items: readonly IdmlLayoutPageItem[],
    dx: number,
    dy: number,
    depth: number,
    around: Surroundings,
    texts?: ReadonlyMap<number, DisplayOp[]>,
  ): DisplayOp[] {
    const ops: DisplayOp[] = []
    for (const item of items) {
      ops.push(...this.shape(item, dx, dy))
      if (item.kind === "text") ops.push(...(texts?.get(item.frame) ?? this.frame(item.frame, dx, dy, depth, around)))
    }
    return ops
  }

  page(page: IdmlLayoutPage): DisplayOp[] {
    const { model } = this.document
    // Body text first: the running headers on the master copy their text from it.
    const spans: PageSpan[] = []
    const texts = new Map<number, DisplayOp[]>()
    for (const item of page.items) {
      if (item.kind === "text") texts.set(item.frame, this.frame(item.frame, 0, 0, 0, { pageName: page.name }, spans))
    }
    const values = new Map<string, string | undefined>()
    const around: Surroundings = {
      pageName: page.name,
      variableText: (variable) => {
        if (!values.has(variable)) values.set(variable, evaluateTextVariable(model.textVariables[variable], spans, model))
        return values.get(variable)
      },
    }
    const ops: DisplayOp[] = []
    const master = idmlLayoutMasterPage(model, page)
    if (master) {
      const replaced = new Set(page.overrides)
      const shown = master.page.items.filter((item) => (
        !replaced.has(item.id) && !item.groups?.some((group) => replaced.has(group))
      ))
      ops.push(...this.items(shown, master.dx, master.dy, 0, around))
    }
    ops.push(...this.items(page.items, 0, 0, 0, around, texts))
    return ops
  }

  /** A page the document does not have, holding the `extra`th column of text that did not fit. */
  overset(extra: number): DisplayOp[] {
    this.notes.add("overset")
    const ops: DisplayOp[] = []
    for (const flow of this.document.flows) {
      if (flow.overset >= extra) ops.push(...this.column(flow, flow.realColumns + extra - 1, 0, 0, 0))
    }
    return ops
  }
}

/** Everything drawn on one page, back to front. */
export function buildDisplayPage(document: PagedDocument, index: number): DisplayPage {
  const builder = new PageBuilder(document)
  const page = document.model.pages[index]
  const ops = page ? builder.page(page) : builder.overset(index - document.model.pages.length + 1)
  if (builder.unsupported.size > 0) builder.notes.add("unsupported")
  return { index, ops, notes: [...builder.notes], unsupported: [...builder.unsupported] }
}
