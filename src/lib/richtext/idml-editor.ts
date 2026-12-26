import { Extension, Node as TiptapNode, mergeAttributes } from "@tiptap/core"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, type Selection } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import {
  validateIdmlTranslation,
  type IdmlDiagnostic,
  type IdmlFormatMetadataV2,
  type IdmlProtectedTokenKind,
  type IdmlStyleCatalog,
} from "@aquilla/idml-roundtrip"
import {
  idmlParagraphStyleFromMetadata,
  idmlStyleCatalogFromMetadata,
} from "@/lib/idml/style-catalog"
import { repairInvalidIdmlTargetHtml } from "@/lib/idml/repair-invalid-target"
import { sanitizeIdmlEditorHtml } from "@/lib/richtext/editor-content"
import { decorateIdmlStyleElement, syncIdmlStyleSegmentEmpty } from "@/lib/richtext/idml-style-display"
import { t } from "@/lib/i18n/standalone"

export const IDML_PARAGRAPH_NODE_NAME = "idmlParagraph"
export const IDML_SLOT_NODE_NAME = "idmlSlot"
export const IDML_TOKEN_NODE_NAME = "idmlToken"

const IDML_TOKEN_KINDS = new Set<IdmlProtectedTokenKind>([
  "br",
  "tab",
  "inline-object",
  "variable",
  "cross-reference",
  "unknown",
])

export interface IdmlEditorContext {
  sourceHtml: string
  metadata: IdmlFormatMetadataV2
  styleCatalog?: IdmlStyleCatalog
  paragraphStyleId?: string
}

export type IdmlEditorConfiguration =
  | { kind: "ready"; context: IdmlEditorContext }
  | { kind: "error"; error: string }

export interface PreparedIdmlEditorContent {
  html: string
  error: string | null
}

interface IdmlGuardOptions {
  context: IdmlEditorContext
  onRejected: (diagnostic: IdmlDiagnostic) => void
}

/** Style context the guard extension exposes so node views can render emphasis. */
export interface IdmlGuardStorage {
  styleCatalog?: IdmlStyleCatalog
  paragraphStyleId?: string
}

declare module "@tiptap/core" {
  interface Storage {
    /** Present only when `createIdmlGuardExtension` is part of the editor. */
    idmlTransactionGuard?: IdmlGuardStorage
  }
}

/**
 * Returns a valid text-selection position inside an editable protected slot.
 * Empty inline slots have no ordinary text position for ProseMirror's click
 * resolver to discover, so callers may optionally name the clicked slot.
 */
export function idmlEditableSlotPosition(
  doc: ProseMirrorNode,
  requestedSlot?: number,
  edge: "start" | "end" = "start",
): number | null {
  let firstEditable: number | null = null
  let requested: number | null = null
  doc.descendants((node, position) => {
    if (node.type.name !== IDML_SLOT_NODE_NAME) return true
    if (node.attrs.editable !== true) return false
    const contentPosition = position + 1 + (edge === "end" ? node.content.size : 0)
    firstEditable ??= contentPosition
    if (
      requestedSlot !== undefined
      && node.attrs.slot === requestedSlot
    ) {
      requested = contentPosition
    }
    return false
  })
  return requested ?? firstEditable
}

/** Resolve a read-surface text offset to the same position in an editable slot. */
export function idmlEditableSlotOffsetPosition(
  doc: ProseMirrorNode,
  requestedSlot: number,
  requestedOffset: number,
): number | null {
  let requested: number | null = null
  doc.descendants((node, position) => {
    if (node.type.name !== IDML_SLOT_NODE_NAME) return true
    if (
      node.attrs.editable === true
      && node.attrs.slot === requestedSlot
    ) {
      const offset = Math.min(Math.max(0, requestedOffset), node.content.size)
      requested = position + 1 + offset
    }
    return false
  })
  return requested
}

/** Map the flattened IDML text shown by the read surface back into a slot. */
export function idmlEditablePlainOffsetPosition(
  doc: ProseMirrorNode,
  requestedOffset: number,
): number | null {
  let cursor = 0
  let requested: number | null = null
  doc.descendants((node, position) => {
    if (requested !== null) return false
    if (node.type.name === IDML_SLOT_NODE_NAME) {
      const end = cursor + node.content.size
      if (
        requestedOffset >= cursor
        && requestedOffset <= end
        && node.attrs.editable === true
      ) {
        requested = position + 1 + (requestedOffset - cursor)
      }
      cursor = end
      return false
    }
    if (node.type.name === IDML_TOKEN_NODE_NAME) {
      const kind = node.attrs.tokenKind as IdmlProtectedTokenKind
      if (kind === "tab" || kind === "br") cursor += 1
      return false
    }
    return true
  })
  return requested
}

interface EditableSlotRange {
  /** First text position inside the slot. */
  start: number
  /** Last text position inside the slot (equals `start` while it is empty). */
  end: number
}

function editableSlotRanges(doc: ProseMirrorNode): EditableSlotRange[] {
  const ranges: EditableSlotRange[] = []
  doc.descendants((node, position) => {
    if (node.type.name !== IDML_SLOT_NODE_NAME) return true
    if (node.attrs.editable === true) {
      ranges.push({ start: position + 1, end: position + 1 + node.content.size })
    }
    return false
  })
  return ranges
}

export interface IdmlRange {
  from: number
  to: number
}

/**
 * The parts of `[from, to]` that lie in editable slot text — the only content a
 * translator owns. Protected tokens and locked slots fall out, so a selection
 * spanning them can be cleared without touching the IDML structure.
 */
export function editableIdmlRangesIn(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): IdmlRange[] {
  return editableSlotRanges(doc)
    .map((range) => ({ from: Math.max(from, range.start), to: Math.min(to, range.end) }))
    .filter((range) => range.from < range.to)
}

function editableSlotAt(
  doc: ProseMirrorNode,
  position: number,
): { start: number; node: ProseMirrorNode } | null {
  let found: { start: number; node: ProseMirrorNode } | null = null
  doc.descendants((node, nodePosition) => {
    if (found) return false
    if (node.type.name !== IDML_SLOT_NODE_NAME) return true
    const start = nodePosition + 1
    if (
      node.attrs.editable === true
      && position >= start
      && position <= start + node.content.size
    ) {
      found = { start, node }
    }
    return false
  })
  return found
}

/**
 * A slot holds only text and hard breaks, so its content maps 1:1 onto a string
 * — one ProseMirror position per character, with a hard break counting as "\n".
 */
function slotPlainText(slot: ProseMirrorNode): string {
  let text = ""
  slot.forEach((child) => {
    text += child.isText ? child.text ?? "" : child.type.name === "hardBreak" ? "\n" : ""
  })
  return text
}

function segmentBoundaries(text: string, granularity: "grapheme" | "word"): number[] {
  const boundaries = [0]
  const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity })
    : null
  if (segmenter) {
    for (const { segment } of segmenter.segment(text)) {
      boundaries.push((boundaries[boundaries.length - 1] ?? 0) + segment.length)
    }
    return boundaries
  }
  // Code points keep surrogate pairs intact where Intl.Segmenter is missing.
  for (const codePoint of text) {
    boundaries.push((boundaries[boundaries.length - 1] ?? 0) + codePoint.length)
  }
  return boundaries
}

interface IdmlWordSegment {
  start: number
  end: number
  whitespace: boolean
}

function wordSegments(text: string): IdmlWordSegment[] {
  const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "word" })
    : null
  if (segmenter) {
    return Array.from(segmenter.segment(text), ({ segment, index }) => ({
      start: index,
      end: index + segment.length,
      whitespace: /^\s+$/u.test(segment),
    }))
  }

  // Keep the fallback useful in runtimes without Intl.Segmenter: whitespace,
  // word characters, and punctuation each form one deletion unit.
  return Array.from(text.matchAll(/\s+|[\p{L}\p{N}\p{M}_]+|[^\s\p{L}\p{N}\p{M}_]+/gu), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    whitespace: /^\s+$/u.test(match[0]),
  }))
}

/**
 * Native word deletion treats whitespace beside the caret as part of the
 * adjacent word operation. Intl.Segmenter exposes that whitespace as its own
 * segment, so using every raw segment boundary made Option/Ctrl+Backspace
 * remove only a trailing space on its first press.
 */
function wordDeletionBoundary(
  text: string,
  offset: number,
  direction: IdmlDeleteDirection,
): number | null {
  const segments = wordSegments(text)
  if (direction === "backward") {
    let index = segments.findLastIndex((segment) => segment.start < offset)
    if (index < 0) return null

    // Consume whitespace immediately before the caret, then the adjacent word
    // (or punctuation unit). Whitespace before that word remains the separator
    // from the preceding word.
    while (index >= 0 && segments[index]?.whitespace) index -= 1
    const boundary = segments[index]?.start ?? 0
    return boundary < offset ? boundary : null
  }

  let index = segments.findIndex((segment) => segment.end > offset)
  if (index < 0) return null
  // Consume whitespace immediately after the caret, the following word (or
  // punctuation unit), and its trailing whitespace up to the next word.
  while (index < segments.length && segments[index]?.whitespace) index += 1
  if (index >= segments.length) return text.length > offset ? text.length : null
  index += 1
  while (index < segments.length && segments[index]?.whitespace) index += 1
  const boundary = segments[index - 1]?.end
  return boundary !== undefined && boundary > offset ? boundary : null
}

function lineBoundaries(text: string): number[] {
  const boundaries = [0]
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") boundaries.push(index + 1)
  }
  boundaries.push(text.length)
  return boundaries
}

export type IdmlDeleteDirection = "backward" | "forward"
export type IdmlDeleteGranularity = "character" | "word" | "line"

interface IdmlParagraphChild {
  node: ProseMirrorNode
  /** First text position inside the child (meaningful for slots). */
  contentStart: number
}

/** The paragraph's inline children — slots and protected tokens — in order. */
function idmlParagraphChildren(doc: ProseMirrorNode): IdmlParagraphChild[] {
  if (doc.childCount !== 1) return []
  const paragraph = doc.child(0)
  if (paragraph.type.name !== IDML_PARAGRAPH_NODE_NAME) return []
  const children: IdmlParagraphChild[] = []
  let position = 1
  for (let index = 0; index < paragraph.childCount; index += 1) {
    const node = paragraph.child(index)
    children.push({ node, contentStart: position + 1 })
    position += node.nodeSize
  }
  return children
}

/** The range one keypress removes inside a single slot, or null at its edge. */
function slotDeletionRange(
  slotStart: number,
  text: string,
  offset: number,
  direction: IdmlDeleteDirection,
  granularity: IdmlDeleteGranularity,
): IdmlRange | null {
  const position = slotStart + offset
  if (granularity === "word") {
    const boundary = wordDeletionBoundary(text, offset, direction)
    if (boundary === null) return null
    return direction === "backward"
      ? { from: slotStart + boundary, to: position }
      : { from: position, to: slotStart + boundary }
  }
  const boundaries = granularity === "line"
    ? lineBoundaries(text)
    : segmentBoundaries(text, "grapheme")
  if (direction === "backward") {
    const previous = boundaries.filter((boundary) => boundary < offset).pop()
    if (previous === undefined) return null
    return { from: slotStart + previous, to: position }
  }
  const next = boundaries.find((boundary) => boundary > offset)
  if (next === undefined) return null
  return { from: position, to: slotStart + next }
}

/**
 * AQU-1174: the character on the far side of a slot boundary.
 *
 * A style run one character long — the "source serif" apostrophe glue Biblica's
 * English InDesign templates set inside possessives — renders as its own
 * one-character span. Clicking just after it puts the caret at the *start* of
 * the following slot, where the deletion above finds nothing before the caret
 * and Backspace did nothing at all: the character looked locked. Deletion
 * therefore steps into the adjacent editable slot, exactly as the caret would
 * cross a style boundary in any other editor.
 *
 * Emptying a slot is legal (that is how an untranslated slot already looks), so
 * this never touches the protected anchor sequence. Empty slots on the way are
 * transparent, and the walk stops at a protected token — those are structure,
 * not text, and are never deletable.
 */
function adjacentSlotDeletionRange(
  doc: ProseMirrorNode,
  slotStart: number,
  direction: IdmlDeleteDirection,
  granularity: IdmlDeleteGranularity,
): IdmlRange | null {
  const children = idmlParagraphChildren(doc)
  const origin = children.findIndex((child) => (
    child.node.type.name === IDML_SLOT_NODE_NAME && child.contentStart === slotStart
  ))
  if (origin < 0) return null
  const step = direction === "backward" ? -1 : 1
  for (let index = origin + step; index >= 0 && index < children.length; index += step) {
    const child = children[index]
    if (
      !child
      || child.node.type.name !== IDML_SLOT_NODE_NAME
      || child.node.attrs.editable !== true
    ) return null
    const text = slotPlainText(child.node)
    if (text.length === 0) continue
    const range = slotDeletionRange(
      child.contentStart,
      text,
      direction === "backward" ? text.length : 0,
      direction,
      granularity,
    )
    if (range) return range
  }
  return null
}

/**
 * AQU-740: the range a Backspace/Delete press should remove, expressed in
 * ProseMirror positions and confined to one editable slot.
 *
 * IDML deletes cannot be left to the browser. Removing a slot's last character
 * makes the browser drop the emptied `<span>`, which reaches ProseMirror as
 * "an anchor disappeared" and is refused by the round-trip guard — so the final
 * character of every slot was undeletable. Computing the range ourselves keeps
 * the empty slot (legal, and how an untranslated unit already looks) and never
 * lets the DOM diverge from the document.
 *
 * Returns null when there is nothing deletable, e.g. Backspace at a slot's
 * start, where the neighbour is protected structure.
 */
export function idmlDeletionRange(
  doc: ProseMirrorNode,
  selection: Selection,
  direction: IdmlDeleteDirection,
  granularity: IdmlDeleteGranularity,
): IdmlRange | null {
  if (!selection.empty) return { from: selection.from, to: selection.to }
  const caret = editableSlotForCaret(doc, selection.from)
  if (!caret) return null
  const within = slotDeletionRange(
    caret.slot.start,
    slotPlainText(caret.slot.node),
    caret.position - caret.slot.start,
    direction,
    granularity,
  )
  return within ?? adjacentSlotDeletionRange(doc, caret.slot.start, direction, granularity)
}

/**
 * AQU-1962: the position to read or write at for a caret that sits *between*
 * two protected runs instead of inside one.
 *
 * Adjacent runs put a caret position in the paragraph itself, outside every
 * slot — the paragraph's content is slot and token nodes, so it is a textblock
 * and that boundary is a real place to click. Nothing there belongs to a slot,
 * so a caret left at the boundary read as "not in an editable slot": a typed
 * character was re-aimed at the cell's FIRST editable run (so a space typed
 * between "Иафета" and "и" appeared at the start of the cell, which reads as
 * the cell refusing it) and Backspace/Delete found no range at all. Separating
 * a word pair InDesign split across runs is exactly the edit that lands here.
 *
 * The run before the caret wins, the way a caret inserts into the text on its
 * left; a boundary against a protected token or the paragraph edge has no
 * editable run to take the edit and stays unresolved.
 */
export function idmlBoundarySlotPosition(
  doc: ProseMirrorNode,
  position: number,
): number | null {
  if (position < 0 || position > doc.content.size) return null
  const resolved = doc.resolve(position)
  if (resolved.parent.type.name !== IDML_PARAGRAPH_NODE_NAME) return null
  const before = resolved.nodeBefore
  if (before?.type.name === IDML_SLOT_NODE_NAME && before.attrs.editable === true) {
    return position - 1
  }
  const after = resolved.nodeAfter
  if (after?.type.name === IDML_SLOT_NODE_NAME && after.attrs.editable === true) {
    return position + 1
  }
  return null
}

/** The editable slot a caret edits, snapping a run boundary into its run. */
function editableSlotForCaret(
  doc: ProseMirrorNode,
  position: number,
): { position: number; slot: { start: number; node: ProseMirrorNode } } | null {
  const direct = editableSlotAt(doc, position)
  if (direct) return { position, slot: direct }
  const snapped = idmlBoundarySlotPosition(doc, position)
  if (snapped === null) return null
  const slot = editableSlotAt(doc, snapped)
  return slot ? { position: snapped, slot } : null
}

export function isEditableIdmlSelection(selection: {
  $from: { depth: number; node: (depth: number) => ProseMirrorNode }
  $to: { depth: number; node: (depth: number) => ProseMirrorNode }
}): boolean {
  const editableSlotAt = (
    resolved: { depth: number; node: (depth: number) => ProseMirrorNode },
  ): ProseMirrorNode | null => {
    for (let depth = resolved.depth; depth >= 0; depth -= 1) {
      const node = resolved.node(depth)
      if (node.type.name === IDML_SLOT_NODE_NAME) {
        return node.attrs.editable === true ? node : null
      }
    }
    return null
  }
  const fromSlot = editableSlotAt(selection.$from)
  const toSlot = editableSlotAt(selection.$to)
  return fromSlot !== null && fromSlot === toSlot
}

const IdmlDocument = TiptapNode.create({
  name: "doc",
  topNode: true,
  content: IDML_PARAGRAPH_NODE_NAME,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function hasIdmlCellMetadata(
  cellMetadata: Record<string, unknown> | null | undefined,
): boolean {
  return Boolean(
    cellMetadata
    && Object.prototype.hasOwnProperty.call(cellMetadata, "idml"),
  )
}

function diagnosticMessage(diagnostic: IdmlDiagnostic | undefined): string {
  if (!diagnostic) return t("editor.idml.anchorsInvalid")
  switch (diagnostic.code) {
    case "ANCHOR_MISSING":
      return t("editor.idml.anchorMissing")
    case "ANCHOR_DUPLICATED":
      return t("editor.idml.anchorDuplicated")
    case "ANCHOR_REORDERED":
      return t("editor.idml.anchorReordered")
    case "UNSUPPORTED_SCHEMA_VERSION":
      return t("editor.idml.newerMetadata")
    default:
      return diagnostic.message || t("editor.idml.anchorsInvalid")
  }
}

/**
 * Resolves the persisted cell metadata into an editor contract. The presence
 * of any `metadata.idml` value opts the cell into fail-closed IDML handling:
 * malformed and future versions never fall back to the generic rich editor.
 */
export function resolveIdmlEditorConfiguration(
  cellMetadata: Record<string, unknown> | null | undefined,
  sourceHtml: string | undefined,
): IdmlEditorConfiguration | null {
  if (!hasIdmlCellMetadata(cellMetadata)) return null
  const raw = cellMetadata?.idml
  if (!isRecord(raw)) {
    return { kind: "error", error: t("editor.idml.invalidMetadataError") }
  }
  if (raw.version !== 2) {
    return {
      kind: "error",
      error: typeof raw.version === "number" && raw.version > 2
        ? t("editor.idml.newerMetadata")
        : t("editor.idml.unsupportedMetadata"),
    }
  }
  if (!sourceHtml) {
    return { kind: "error", error: t("editor.idml.missingSourceHtmlError") }
  }

  const metadata = raw as unknown as IdmlFormatMetadataV2
  const proof = validateIdmlTranslation(sourceHtml, sourceHtml, metadata)
  if (!proof.valid) {
    return { kind: "error", error: diagnosticMessage(proof.diagnostics[0]) }
  }
  const styleCatalog = idmlStyleCatalogFromMetadata(cellMetadata)
  const paragraphStyleId = idmlParagraphStyleFromMetadata(cellMetadata)
  return {
    kind: "ready",
    context: {
      sourceHtml,
      metadata,
      ...(styleCatalog ? { styleCatalog } : {}),
      ...(paragraphStyleId ? { paragraphStyleId } : {}),
    },
  }
}

function emptyEditableSlots(sourceHtml: string, metadata: IdmlFormatMetadataV2): string {
  if (typeof document === "undefined") return sourceHtml
  const template = document.createElement("template")
  template.innerHTML = sourceHtml
  const editable = new Set(metadata.editableSlotIndexes)
  for (const slot of template.content.querySelectorAll<HTMLElement>(
    "span[data-idml-protected=\"slot\"][data-idml-slot]",
  )) {
    const index = Number(slot.getAttribute("data-idml-slot"))
    if (Number.isSafeInteger(index) && editable.has(index)) slot.replaceChildren()
  }
  const container = document.createElement("div")
  container.append(template.content.cloneNode(true))
  return container.innerHTML
}

/**
 * Hydrates canonical target HTML. A genuinely untranslated cell receives an
 * empty copy of its source slots. Plain-only translated data is never
 * redistributed across formatting slots. A target whose slots still hold the
 * translation but whose protected tokens belong to another paragraph is
 * restitched onto this cell's source shell so the editor can open it.
 */
export function prepareIdmlEditorContent(
  configuration: IdmlEditorConfiguration,
  targetHtml: string | undefined,
  targetPlain: string,
): PreparedIdmlEditorContent {
  if (configuration.kind === "error") return { html: "", error: configuration.error }
  const { context } = configuration
  const safeSource = sanitizeIdmlEditorHtml(context.sourceHtml)
  const sourceProof = validateIdmlTranslation(context.sourceHtml, safeSource, context.metadata)
  if (!sourceProof.valid) {
    return { html: "", error: diagnosticMessage(sourceProof.diagnostics[0]) }
  }

  let candidate: string
  if (targetHtml?.trim()) {
    candidate = sanitizeIdmlEditorHtml(targetHtml)
  } else if (targetPlain.length > 0) {
    return {
      html: emptyEditableSlots(safeSource, context.metadata),
      error: t("editor.idml.plainTextNoAnchorsError"),
    }
  } else {
    candidate = emptyEditableSlots(safeSource, context.metadata)
  }

  const result = validateIdmlTranslation(context.sourceHtml, candidate, context.metadata)
  if (!result.valid) {
    const repaired = repairInvalidIdmlTargetHtml({
      id: "editor",
      originalHtml: context.sourceHtml,
      translatedHtml: candidate,
      translated: targetPlain,
      metadata: { idml: context.metadata },
    })
    if (repaired) return { html: repaired.valueHtml, error: null }
    return {
      html: emptyEditableSlots(safeSource, context.metadata),
      error: diagnosticMessage(result.diagnostics[0]),
    }
  }
  return { html: candidate, error: null }
}

/** Returns an actionable error for a commit that must be blocked. */
export function validateIdmlEditorCommit(
  configuration: IdmlEditorConfiguration | null,
  targetHtml: string,
): string | null {
  if (!configuration) return null
  if (configuration.kind === "error") return configuration.error
  const result = validateIdmlTranslation(
    configuration.context.sourceHtml,
    targetHtml,
    configuration.context.metadata,
  )
  return result.valid ? null : diagnosticMessage(result.diagnostics[0])
}

function integerAttribute(element: HTMLElement, name: string): number | false {
  const raw = element.getAttribute(name)
  if (!raw || !/^(?:0|[1-9][0-9]*)$/.test(raw)) return false
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : false
}

function exactAttributes(element: HTMLElement, expected: ReadonlySet<string>): boolean {
  return [...element.attributes].every((attribute) => expected.has(attribute.name))
    && [...expected].every((name) => element.hasAttribute(name))
}

const IdmlParagraph = TiptapNode.create({
  name: IDML_PARAGRAPH_NODE_NAME,
  group: "block",
  content: `( ${IDML_SLOT_NODE_NAME} | ${IDML_TOKEN_NODE_NAME} )*`,
  defining: true,
  isolating: true,
  priority: 1_000,

  addAttributes() {
    return { version: { default: 2 } }
  },

  parseHTML() {
    return [{
      tag: "p[data-idml-version]",
      getAttrs: (element) => {
        if (!(element instanceof HTMLElement)) return false
        if (
          element.getAttribute("data-idml-version") !== "2"
          || !exactAttributes(element, new Set(["data-idml-version"]))
        ) return false
        return { version: 2 }
      },
    }]
  },

  renderHTML({ HTMLAttributes }) {
    return ["p", { "data-idml-version": String(HTMLAttributes.version ?? 2) }, 0]
  },
})

const IdmlSlot = TiptapNode.create({
  name: IDML_SLOT_NODE_NAME,
  priority: 1_000,
  group: "inline",
  inline: true,
  content: "(text | hardBreak)*",
  marks: "",
  isolating: true,
  selectable: false,
  defining: true,
  /**
   * AQU-1962: a slot's text is translator content, so its spaces are content
   * too — including the one at a run boundary, which is the whole point of the
   * edit when InDesign split a word pair across runs ("книги" | "Бытие").
   *
   * ProseMirror's default parse normalization drops whitespace at the edges of
   * a node's inline content, so without this the schema does NOT hold that
   * invariant: a boundary space survives today only because `TranslatedEditor`
   * passes `preserveWhitespace: "full"`, by hand, at each of the two places it
   * parses a slot document. Any third parse — another editor, a `setContent`
   * that forgets the option — silently merged the words back together, and the
   * next commit then wrote the merged text. Declaring it on the node puts the
   * invariant where it cannot be forgotten.
   */
  whitespace: "pre",

  addAttributes() {
    return {
      slot: { default: null },
      characterStyle: { default: null },
      editable: { default: true },
    }
  },

  parseHTML() {
    return [{
      tag: "span[data-idml-protected=\"slot\"]",
      getAttrs: (element) => {
        if (!(element instanceof HTMLElement)) return false
        const editable = element.getAttribute("contenteditable") !== "false"
        const required = new Set([
          "data-idml-slot",
          "data-idml-character-style",
          "data-idml-protected",
          ...(editable ? [] : ["contenteditable"]),
        ])
        const slot = integerAttribute(element, "data-idml-slot")
        const characterStyle = element.getAttribute("data-idml-character-style")
        if (
          slot === false
          || !characterStyle
          || !exactAttributes(element, required)
          || (!editable && element.getAttribute("contenteditable") !== "false")
        ) return false
        return { slot, characterStyle, editable }
      },
    }]
  },

  renderHTML({ HTMLAttributes }) {
    const attributes: Record<string, string> = {
      "data-idml-slot": String(HTMLAttributes.slot),
      "data-idml-character-style": String(HTMLAttributes.characterStyle),
      "data-idml-protected": "slot",
    }
    if (HTMLAttributes.editable === false) attributes.contenteditable = "false"
    return ["span", attributes, 0]
  },

  addNodeView() {
    return ({ node, editor }) => {
      const dom = document.createElement("span")
      const render = (currentNode: ProseMirrorNode) => {
        const slot = currentNode.attrs.slot
        const characterStyle = String(currentNode.attrs.characterStyle ?? "")
        dom.setAttribute("data-idml-slot", String(slot))
        dom.setAttribute("data-idml-character-style", characterStyle)
        dom.setAttribute("data-idml-protected", "slot")
        if (currentNode.attrs.editable === false) dom.setAttribute("contenteditable", "false")
        else dom.removeAttribute("contenteditable")
        decorateIdmlStyleElement(
          dom,
          characterStyle,
          editor.storage.idmlTransactionGuard?.styleCatalog,
          editor.storage.idmlTransactionGuard?.paragraphStyleId,
        )
        let text = ""
        let hasBreak = false
        currentNode.forEach((child) => {
          if (child.type.name === "hardBreak") hasBreak = true
          else if (child.isText) text += child.text ?? ""
        })
        syncIdmlStyleSegmentEmpty(dom, text, hasBreak)
      }
      render(node)
      return {
        dom,
        contentDOM: dom,
        update(updatedNode) {
          if (updatedNode.type.name !== IDML_SLOT_NODE_NAME) return false
          render(updatedNode)
          return true
        },
      }
    }
  },
})

const IdmlToken = TiptapNode.create({
  name: IDML_TOKEN_NODE_NAME,
  priority: 1_000,
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  draggable: false,
  isolating: true,

  addAttributes() {
    return {
      token: { default: null },
      tokenKind: { default: null },
    }
  },

  parseHTML() {
    const parse = (element: HTMLElement): false | Record<string, unknown> => {
      const token = integerAttribute(element, "data-idml-token")
      const tokenKind = element.getAttribute("data-idml-token-kind") as IdmlProtectedTokenKind | null
      if (
        token === false
        || !tokenKind
        || !IDML_TOKEN_KINDS.has(tokenKind)
        || element.getAttribute("contenteditable") !== "false"
        || !exactAttributes(element, new Set([
          "data-idml-token",
          "data-idml-token-kind",
          "data-idml-protected",
          "contenteditable",
        ]))
      ) return false
      return { token, tokenKind }
    }
    return [
      {
        tag: "span[data-idml-protected=\"token\"]",
        getAttrs: (element) => element instanceof HTMLElement ? parse(element) : false,
      },
      {
        tag: "br[data-idml-protected=\"token\"]",
        getAttrs: (element) => element instanceof HTMLElement ? parse(element) : false,
      },
    ]
  },

  renderHTML({ HTMLAttributes }) {
    const tokenKind = String(HTMLAttributes.tokenKind)
    const attributes = mergeAttributes({
      "data-idml-token": String(HTMLAttributes.token),
      "data-idml-token-kind": tokenKind,
      "data-idml-protected": "token",
      contenteditable: "false",
    })
    return tokenKind === "br" ? ["br", attributes] : ["span", attributes]
  },

  renderText({ node }) {
    switch (node.attrs.tokenKind as IdmlProtectedTokenKind) {
      case "br":
        return "\n"
      case "tab":
        return "\t"
      default:
        return ""
    }
  },
})

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function serializeSlotContent(slot: ProseMirrorNode): string | null {
  let html = ""
  for (let index = 0; index < slot.childCount; index += 1) {
    const child = slot.child(index)
    if (child.isText) {
      // AQU-810: zero-width spaces are never translator content — the only
      // way one enters a slot is the transient composition sentinel below, so
      // a commit or export can never carry it.
      html += escapeText((child.text ?? "").replace(/\u200b/g, ""))
    } else if (child.type.name === "hardBreak") {
      html += "<br>"
    } else {
      return null
    }
  }
  return html
}

/**
 * Serializes the deliberately tiny IDML editor schema. It returns null rather
 * than allowing ProseMirror's generic DOM serializer to normalize or omit a
 * protected attribute.
 */
export function serializeIdmlEditorDocument(doc: ProseMirrorNode): string | null {
  if (doc.childCount !== 1) return null
  const paragraph = doc.child(0)
  if (paragraph.type.name !== IDML_PARAGRAPH_NODE_NAME || paragraph.attrs.version !== 2) return null
  let html = "<p data-idml-version=\"2\">"
  for (let index = 0; index < paragraph.childCount; index += 1) {
    const child = paragraph.child(index)
    if (child.type.name === IDML_SLOT_NODE_NAME) {
      const content = serializeSlotContent(child)
      if (
        content === null
        || !Number.isSafeInteger(child.attrs.slot)
        || typeof child.attrs.characterStyle !== "string"
        || child.attrs.characterStyle.length === 0
        || typeof child.attrs.editable !== "boolean"
      ) return null
      html += `<span data-idml-slot="${child.attrs.slot}" data-idml-character-style="${escapeText(child.attrs.characterStyle)}" data-idml-protected="slot"${child.attrs.editable ? "" : " contenteditable=\"false\""}>${content}</span>`
      continue
    }
    if (child.type.name !== IDML_TOKEN_NODE_NAME) return null
    const kind = child.attrs.tokenKind as IdmlProtectedTokenKind
    if (!Number.isSafeInteger(child.attrs.token) || !IDML_TOKEN_KINDS.has(kind)) return null
    const attributes = `data-idml-token="${child.attrs.token}" data-idml-token-kind="${kind}" data-idml-protected="token" contenteditable="false"`
    html += kind === "br" ? `<br ${attributes}>` : `<span ${attributes}></span>`
  }
  return `${html}</p>`
}

/**
 * AQU-740: where the paragraph needs a synthetic trailing `<br>` so the caret
 * keeps a layout box, or null.
 *
 * ProseMirror appends `<br class="ProseMirror-trailingBreak">` to a textblock
 * whose content ends in a hard break — without it, the caret position after a
 * trailing `<br>` has no line box and the browser paints the cursor at the
 * block's first line instead ("the cursor sticks at the beginning while I
 * type"). IDML slots are inline nodes, not textblocks, so they never receive
 * that compensation. This finds the paragraph's last box-producing child and,
 * when it is an editable slot ending in a hard break, returns the position of
 * that slot's content end. Empty slots and non-break protected tokens render
 * no line box of their own and are skipped; a protected `br` token already
 * ends the flow with its own break, where a second `<br>` would paint a
 * spurious blank line.
 */
function idmlTrailingBreakPosition(doc: ProseMirrorNode): number | null {
  if (doc.childCount !== 1) return null
  const paragraph = doc.child(0)
  if (paragraph.type.name !== IDML_PARAGRAPH_NODE_NAME) return null
  for (let index = paragraph.childCount - 1; index >= 0; index -= 1) {
    const child = paragraph.child(index)
    if (child.type.name === IDML_TOKEN_NODE_NAME) {
      if ((child.attrs.tokenKind as IdmlProtectedTokenKind) === "br") return null
      continue
    }
    if (child.type.name !== IDML_SLOT_NODE_NAME) return null
    if (child.content.size === 0) continue
    const last = child.child(child.childCount - 1)
    if (last.type.name !== "hardBreak" || child.attrs.editable !== true) return null
    let position = 1
    for (let sibling = 0; sibling < index; sibling += 1) {
      position += paragraph.child(sibling).nodeSize
    }
    return position + 1 + child.content.size
  }
  return null
}

export function createIdmlTrailingBreakExtension(): Extension {
  return Extension.create({
    name: "idmlTrailingBreak",
    addProseMirrorPlugins() {
      return [new Plugin({
        props: {
          decorations(state) {
            const position = idmlTrailingBreakPosition(state.doc)
            if (position === null) return DecorationSet.empty
            return DecorationSet.create(state.doc, [
              // A zero-width space, not a second <br>: it gives the empty last
              // line a text box for the caret without terminating another line
              // (Chrome draws a spurious third line for double breaks inside an
              // inline span). side 1 keeps the widget after the caret position
              // so typed text lands before it; the stable key reuses the DOM
              // node across redraws.
              Decoration.widget(position, () => {
                const compensation = document.createElement("span")
                compensation.className = "idml-trailing-break"
                compensation.textContent = "\u200b"
                return compensation
              }, { side: 1, key: "idml-trailing-break" }),
            ])
          },
        },
      })]
    },
  })
}

/**
 * AQU-810: an empty inline slot gives the DOM caret no *editable* text box,
 * so the browser hoists the caret — and any IME insertion — up to the
 * paragraph. Composed text then lands outside the slot span, the guard has to
 * reject it, and the resulting redraw aborts the IME session on every
 * keystroke (doubled characters, leaked romaji). Decoration widgets cannot
 * fix this: ProseMirror renders them `contenteditable="false"`, so their text
 * box is not an editable position either.
 *
 * The editor therefore inserts this real zero-width-space sentinel into the
 * slot on `compositionstart`, giving the browser a genuinely editable text
 * node to compose inside — ProseMirror's composition-preserving DOM sync then
 * applies the composed text like any populated slot. The sentinel is deleted
 * once the composition ends, and `serializeSlotContent` strips zero-width
 * spaces besides, so it can never reach a commit or an export.
 */
export const IDML_COMPOSITION_SENTINEL = "\u200b"

/**
 * Every composition sentinel currently inside an editable slot, in document
 * order. The editor deletes these once a composition has ended; the
 * serializer above also strips them, so one can never leak into a commit.
 */
export function idmlCompositionSentinelRanges(doc: ProseMirrorNode): IdmlRange[] {
  const ranges: IdmlRange[] = []
  doc.descendants((node, position) => {
    if (node.type.name !== IDML_SLOT_NODE_NAME) return true
    if (node.attrs.editable !== true) return false
    node.forEach((child, offset) => {
      if (!child.isText || !child.text) return
      for (
        let index = child.text.indexOf(IDML_COMPOSITION_SENTINEL);
        index !== -1;
        index = child.text.indexOf(IDML_COMPOSITION_SENTINEL, index + 1)
      ) {
        const from = position + 1 + offset + index
        ranges.push({ from, to: from + 1 })
      }
    })
    return false
  })
  return ranges
}

export function createIdmlGuardExtension({ context, onRejected }: IdmlGuardOptions): Extension {
  return Extension.create({
    name: "idmlTransactionGuard",
    priority: 10_000,
    addStorage(): IdmlGuardStorage {
      return {
        styleCatalog: context.styleCatalog,
        paragraphStyleId: context.paragraphStyleId,
      }
    },
    addProseMirrorPlugins() {
      return [new Plugin({
        filterTransaction(transaction) {
          if (!transaction.docChanged) return true
          const html = serializeIdmlEditorDocument(transaction.doc)
          if (html === null) {
            onRejected({
              code: "ANCHOR_INVALID",
              severity: "error",
              message: t("editor.idml.editWouldChangeStructureError"),
            })
            return false
          }
          const result = validateIdmlTranslation(context.sourceHtml, html, context.metadata)
          if (result.valid) return true
          onRejected(result.diagnostics[0] ?? {
            code: "ANCHOR_INVALID",
            severity: "error",
            message: t("editor.idml.editWouldChangeFormattingError"),
          })
          return false
        },
      })]
    },
  })
}

export function idmlEditorExtensions(options: IdmlGuardOptions) {
  return [
    IdmlDocument,
    IdmlParagraph,
    IdmlSlot,
    IdmlToken,
    createIdmlTrailingBreakExtension(),
    createIdmlGuardExtension(options),
  ]
}

export function idmlDiagnosticMessage(diagnostic: IdmlDiagnostic | undefined): string {
  return diagnosticMessage(diagnostic)
}

/**
 * AQU-758: strip whitespace that would enter an IDML slot as *spurious* — the
 * leading, trailing, and doubled spaces InDesign renders as unintended breaks
 * and the "Extra whitespace in translation" health check (`double-space`)
 * otherwise flags only after the fact. Prevent them at entry instead of
 * accepting-then-flagging.
 *
 * `\n` is preserved (it becomes an InDesign `<Br/>`); a run of spaces/tabs is
 * collapsed to a single space. A space that would abut a line break or an
 * existing space is dropped. A paste also drops a space at either edge of the
 * slot. While typing, a space at the slot start is kept: it is the first
 * character of that Bold or Regular run, and the word can follow it. A lone
 * trailing space typed at the end of a word is kept too, so the next word can
 * follow. Only literal ASCII spaces and tabs are touched, so meaningful
 * non-breaking spaces and other Unicode whitespace pass through unchanged.
 *
 * `before`/`after` are the slot characters flanking the insertion point (empty
 * at a slot edge or against a protected token / line break).
 */
export function sanitizeIdmlSlotInsertion(
  text: string,
  before: string,
  after: string,
  mode: "paste" | "type" = "paste",
): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n")
  const lastIndex = lines.length - 1
  return lines
    .map((line, index) => {
      let next = line.replace(/[ \t]+/g, " ")
      // Trim a leading space after a line break, against an existing space, or
      // — on paste — at the slot start. Typing may begin the run with a space.
      if (index > 0 || before.endsWith(" ") || (mode === "paste" && before === "")) {
        next = next.replace(/^ +/, "")
      }
      // Trim a trailing space when it would abut a following line break (any
      // line but the last) or an existing space. On paste, a space landing at
      // the slot end is trailing whitespace too; while typing it is left alone.
      if (index < lastIndex || after.startsWith(" ") || (mode === "paste" && after === "")) {
        next = next.replace(/ +$/, "")
      }
      return next
    })
    .join("\n")
}
