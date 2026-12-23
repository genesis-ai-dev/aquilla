import {
  DEFAULT_CHARACTER_STYLE,
  TRANSPARENT_LITERAL_CONTAINERS,
  analyzeContentLayout,
  processingInstructionFragments,
} from "./engine.js"
import {
  childElements,
  numberAttribute,
  readTextProps,
  tintColor,
} from "./layout-model-styles.js"
import type {
  IdmlLayoutAnchoredObject,
  IdmlLayoutCell,
  IdmlLayoutInline,
  IdmlLayoutMarker,
  IdmlLayoutParagraph,
  IdmlLayoutRunStyle,
  IdmlLayoutTable,
  IdmlLayoutTextProps,
} from "./layout-model-types.js"
import { elementPath, getAttribute } from "./xml.js"
import type { XmlDocument, XmlElement } from "./xml.js"

export interface StoryExtractionContext {
  readonly intern: (props: IdmlLayoutTextProps | undefined) => IdmlLayoutTextProps | undefined
  readonly colors: Readonly<Record<string, string>>
  /** A frame, shape or group that rides in the text. */
  readonly anchoredObject: (element: XmlElement) => IdmlLayoutAnchoredObject | undefined
}

const ANCHORED_OBJECTS: ReadonlySet<string> = new Set([
  "TextFrame",
  "Rectangle",
  "Oval",
  "Polygon",
  "GraphicLine",
  "Group",
])

/** Printed text the engine keeps locked: shown, never a slot. */
const LOCKED_TEXT_CONTAINERS: ReadonlySet<string> = new Set([
  "CrossReferenceSource",
  "CrossReferenceTextSource",
])

/** Never printed, so the page does not show them. */
const UNPRINTED: ReadonlySet<string> = new Set(["Note", "NoteRange"])

const ACE_MARKERS: Readonly<Record<string, IdmlLayoutMarker>> = {
  "3": "end-nested-style",
  "4": "footnote-number",
  "7": "indent-here",
  "8": "right-indent-tab",
  "18": "page-number",
  "19": "section-marker",
}

function markerOf(raw: string): IdmlLayoutMarker {
  const match = raw.match(/^<\?ACE\s+(\d+)\s*\?>$/)
  return (match && ACE_MARKERS[match[1]!]) || "other"
}

/** Paragraph ranges of a story, cell or footnote, in document order, not the ones nested deeper. */
function paragraphRanges(container: XmlElement): XmlElement[] {
  const found: XmlElement[] = []
  const visit = (element: XmlElement): void => {
    for (const child of element.children) {
      if (child.kind !== "element") continue
      if (child.localName === "ParagraphStyleRange") found.push(child)
      else if (child.localName !== "Properties") visit(child)
    }
  }
  visit(container)
  return found
}

export function extractParagraphs(
  document: XmlDocument,
  container: XmlElement,
  context: StoryExtractionContext,
): IdmlLayoutParagraph[] {
  return paragraphRanges(container).map((range) => extractParagraph(document, range, context))
}

function extractTable(
  document: XmlDocument,
  table: XmlElement,
  context: StoryExtractionContext,
): IdmlLayoutTable {
  const cells: IdmlLayoutCell[] = []
  for (const cell of childElements(table, "Cell")) {
    const [column = 0, row = 0] = (getAttribute(cell, "Name") ?? "0:0").split(":").map(Number)
    const fill = context.colors[getAttribute(cell, "FillColor") ?? ""]
    cells.push({
      row: Number.isFinite(row) ? row : 0,
      column: Number.isFinite(column) ? column : 0,
      rowSpan: Math.max(1, numberAttribute(cell, "RowSpan") ?? 1),
      columnSpan: Math.max(1, numberAttribute(cell, "ColumnSpan") ?? 1),
      insets: [
        numberAttribute(cell, "TextTopInset") ?? 4,
        numberAttribute(cell, "TextLeftInset") ?? 4,
        numberAttribute(cell, "TextBottomInset") ?? 4,
        numberAttribute(cell, "TextRightInset") ?? 4,
      ],
      ...(fill ? { fill: tintColor(fill, numberAttribute(cell, "FillTint")) } : {}),
      paragraphs: extractParagraphs(document, cell, context),
    })
  }
  return {
    columnWidths: childElements(table, "Column").map((column) => numberAttribute(column, "SingleColumnWidth") ?? 0),
    rowHeights: childElements(table, "Row").map((row) => (
      getAttribute(row, "AutoGrow") === "false"
        ? numberAttribute(row, "SingleRowHeight") ?? 0
        : numberAttribute(row, "MinimumHeight") ?? 0
    )),
    headerRows: numberAttribute(table, "HeaderRowCount") ?? 0,
    cells,
  }
}

/**
 * One `ParagraphStyleRange` as inline items in document order.
 *
 * Slot numbers must be the engine's: a translation arrives as "slot n of this
 * range is now this text". So this walk takes the engine's route to every
 * `<Content>` (only through its transparent containers) and splits each one
 * with the engine's own `analyzeContentLayout`. The parity test in
 * `layout-model.test.ts` holds the two together.
 */
function extractParagraph(
  document: XmlDocument,
  range: XmlElement,
  context: StoryExtractionContext,
): IdmlLayoutParagraph {
  const items: IdmlLayoutInline[] = []
  let slot = 0

  const pushText = (text: string, index: number, editable: boolean, run: IdmlLayoutRunStyle): void => {
    if (editable) {
      items.push({ kind: "text", text, slot: index, editable, ...run })
      return
    }
    // Locked text can still hold tabs; the composer wants them as items.
    const parts = text.split("\t")
    for (let part = 0; part < parts.length; part += 1) {
      if (part > 0) items.push({ kind: "tab", ...run })
      if (parts[part]) items.push({ kind: "text", text: parts[part]!, slot: index, editable, ...run })
    }
  }

  const pushMarkers = (gap: string, run: IdmlLayoutRunStyle): void => {
    for (const fragment of processingInstructionFragments(gap) ?? []) {
      items.push({ kind: "marker", marker: markerOf(fragment.raw), ...run })
    }
  }

  const content = (element: XmlElement, run: IdmlLayoutRunStyle, literal: boolean, hidden: boolean): void => {
    const layout = analyzeContentLayout(document.source, element)
    if (!literal || layout.opaque) {
      // One locked slot (or none, outside the engine's walk). Keep text and markers in order.
      const index = literal ? slot : -1
      if (literal) slot += 1
      if (hidden) return
      let cursor = element.openEnd
      for (const node of element.children) {
        if (node.kind === "element") {
          cursor = node.end
          continue
        }
        pushMarkers(document.source.slice(cursor, node.start), run)
        pushText(node.value, index, false, run)
        cursor = node.end
      }
      if (!element.selfClosing) pushMarkers(document.source.slice(cursor, element.closeStart), run)
      return
    }
    for (const fragment of layout.fragments) {
      if (fragment.kind === "slot") {
        const index = slot
        slot += 1
        if (!hidden) pushText(fragment.text, index, true, run)
      } else if (hidden) {
        continue
      } else if (fragment.tokenKind === "tab") {
        items.push({ kind: "tab", ...run })
      } else {
        items.push({ kind: "marker", marker: markerOf(fragment.raw), ...run })
      }
    }
  }

  const visit = (element: XmlElement, run: IdmlLayoutRunStyle, literal: boolean, hidden: boolean): void => {
    for (const child of element.children) {
      if (child.kind !== "element") continue
      const name = child.localName
      if (name === "ParagraphStyleRange" || name === "Properties" || UNPRINTED.has(name)) continue
      if (name === "Content") {
        content(child, run, literal, hidden)
      } else if (name === "CharacterStyleRange") {
        const props = context.intern(readTextProps(child))
        visit(child, {
          style: getAttribute(child, "AppliedCharacterStyle") ?? DEFAULT_CHARACTER_STYLE,
          ...(props ? { props } : {}),
        }, literal, hidden)
      } else if (TRANSPARENT_LITERAL_CONTAINERS.has(name)) {
        visit(child, run, literal, hidden || name === "HiddenText")
      } else if (hidden) {
        continue
      } else if (name === "Br") {
        items.push({ kind: "break", ...run })
      } else if (name === "TextVariableInstance") {
        items.push({
          kind: "variable",
          variable: getAttribute(child, "AssociatedTextVariable") ?? "",
          resultText: getAttribute(child, "ResultText") ?? "",
          ...run,
        })
      } else if (name === "Footnote") {
        items.push({ kind: "footnote", paragraphs: extractParagraphs(document, child, context), ...run })
      } else if (name === "Table") {
        items.push({ kind: "table", table: extractTable(document, child, context), ...run })
      } else if (ANCHORED_OBJECTS.has(name)) {
        const object = context.anchoredObject(child)
        items.push(object ? { kind: "object", object, ...run } : { kind: "unsupported", name })
      } else if (LOCKED_TEXT_CONTAINERS.has(name)) {
        visit(child, run, false, hidden)
      } else {
        items.push({ kind: "unsupported", name })
      }
    }
  }

  visit(range, { style: DEFAULT_CHARACTER_STYLE }, true, false)
  const props = context.intern(readTextProps(range))
  return {
    elementPath: elementPath(range),
    style: getAttribute(range, "AppliedParagraphStyle") ?? "",
    ...(props ? { props } : {}),
    items,
  }
}
