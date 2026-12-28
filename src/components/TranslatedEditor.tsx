// Phase 2c-β: plain TipTap editor — no Y.Doc, no collaboration extension.
//
// Architecture (AD-2 / AD-3 v1):
//   - Read path:  `initialHtml` (or `initialPlain`) hydrates the editor when
//                 the cell mounts or when remote content lands and we're not
//                 focused. After a remote `event.applied` arrives while the
//                 user IS focused, the parent surfaces a banner and lets the
//                 user choose discard-and-reload vs. keep-my-edits.
//   - Write path: editor onUpdate is debounced to COMMIT_IDLE_MS; on idle
//                 (or blur, or programmatic flush) we serialize editor →
//                 HTML + plain text and call `onCommit({ value, valueHtml })`.
//                 The caller emits a `target.cell.commit` via the outbox,
//                 chained off `cell.targetEventId` and pinned to
//                 `cell.sourceEventId` (AD-9 staleness pin).
//
// Lock model (AD-1): the parent owns the WS focus lock via `useFocusLock`
// and passes `heldByLabel` here. When that's set the editor is read-only;
// collaborator identity is rendered on the live remote caret by the parent.

import { FLUSH_PENDING_EDITS_EVENT } from "@/lib/sync/pending-edits"
import { useEditor, EditorContent, type Editor as TiptapEditor } from "@tiptap/react"
import { BubbleMenu } from "@tiptap/react/menus"
import { Fragment, type Node as ProseMirrorNode, type ResolvedPos } from "@tiptap/pm/model"
import { TextSelection } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import StarterKit from "@tiptap/starter-kit"
import { HighlightMark } from "@/lib/richtext/highlight-mark"
import { Sparkles } from "lucide-react"
import { cn } from "@/lib/utils"
import { forwardRef, useCallback, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type MutableRefObject, type RefObject } from "react"
import type { RuleInfraction } from "@/lib/parsers/types"
import { createViolationDecorationExtension, violationPluginKey } from "@/lib/richtext/violation-decoration-plugin"
import {
  createHealthScoreDecorationExtension,
  healthScorePluginKey,
  type HealthScoreDecorationSpan,
} from "@/lib/richtext/health-score-decoration-plugin"
import { createSmartEditDecorationExtension, smartEditPluginKey, smartEditRange } from "@/lib/richtext/smart-edit-decoration-plugin"
import { suggestionId } from "@/lib/smart-edits/store"
import type { SmartEditSuggestion } from "@/lib/smart-edits/client"
import { SmartEditPopover } from "@/components/SmartEditPopover"
import { IntelligentProgress } from "@/components/IntelligentProgress"
import type { AskLlmResult } from "@/hooks/useSmartEdits"
import { createKaraokeExtension, karaokePluginKey, type KaraokePluginState } from "@/lib/richtext/karaoke-plugin"
import { createSmartQuotesExtension, smartQuoteMarks, type SmartQuoteMarks } from "@/lib/richtext/smart-quotes"
import type { QuoteMarksProfile } from "../../db/shared/language-profile"
import { createTerminologyChipExtension, terminologyChipPluginKey } from "@/lib/richtext/terminology-chip-plugin"
import { createFootnoteDecorationExtension, footnoteDecorationPluginKey } from "@/lib/richtext/footnote-decoration-plugin"
import { acceptGhostText, createGhostTextExtension, getGhostText, handleGhostKeyDown, type GhostTextEvent } from "@/lib/richtext/ghost-text-plugin"
import posthog from "@/lib/posthog"
import type { ForecastClient } from "@/lib/forecast/forecast-client"
import { useForecast } from "@/context/ForecastContext"
import { FormattingBubbleToolbar } from "@/components/FormattingBubbleToolbar"
import { UsfmFootnote } from "@/lib/richtext/footnote-node"
import { resolveEditorClickTarget } from "@/lib/richtext/editor-click-target"
import { bubbleAnchorElement } from "@/lib/richtext/bubble-anchor"
import {
  IDML_PARAGRAPH_NODE_NAME,
  IDML_SLOT_NODE_NAME,
  editableIdmlRangesIn,
  idmlBoundarySlotPosition,
  idmlDeletionRange,
  idmlEditableSlotPosition,
  idmlEditableSlotOffsetPosition,
  idmlEditablePlainOffsetPosition,
  idmlCompositionSentinelRanges,
  idmlDiagnosticMessage,
  idmlEditorExtensions,
  IDML_COMPOSITION_SENTINEL,
  isEditableIdmlSelection,
  prepareIdmlEditorContent,
  sanitizeIdmlSlotInsertion,
  serializeIdmlEditorDocument,
  type IdmlDeleteDirection,
  type IdmlDeleteGranularity,
  type IdmlEditorConfiguration,
} from "@/lib/richtext/idml-editor"
import {
  idmlPointerIsBelowEditableSlots,
  type IdmlPointerSelection,
} from "@/lib/richtext/idml-caret"
import { createIdmlActiveSegmentExtension, idmlSegmentCaretStep } from "@/lib/richtext/idml-segment-caret"
import { applyIdmlSegmentEdge, segmentPiecesFromDoc } from "@/lib/richtext/idml-segment-edge"
import { useStyleSegmentEdgeDrag } from "@/components/cell/useStyleSegmentEdgeDrag"
import { getVisibleStyleSegments, useVisibleStyleSegments } from "@/lib/store/visible-style-segments-pref"
import {
  FOOTNOTE_NODE_NAME,
  buildUsfmPlainTextMap,
  pmToPlainOffset,
} from "@/lib/richtext/usfm-plain-text"
import {
  prepareEditorContent,
  sanitizeEditorHtml,
  sanitizeIdmlEditorHtml,
} from "@/lib/richtext/editor-content"
import { validateIdmlTranslation } from "@aquilla/idml-roundtrip"
import { extractUsfmFootnotes } from "@/lib/footnotes/extract"
import type { Concept, TermMatchingSettings } from "@/lib/terminology/types"
import { findActiveTimingIndex } from "@/lib/audio/timings"
import type { WordTiming } from "@/lib/codex-editor/types"
import type { TargetPresenceSelection } from "@/lib/sync/presence-store"
import { useT } from "@/lib/i18n/I18nProvider"
import {
  detectStrongTextDirection,
  type DirectionMode,
  type TextDirection,
} from "@/lib/text-direction"
import { sliceGraphemes } from "@/lib/text/graphemes"

/** Window before a quiet keystroke pause counts as a commit-worthy idle. */
export const COMMIT_IDLE_MS = 1_200
/**
 * AQU-664: much shorter debounce for the live terminology-violation check. The
 * blot recomputes off the live buffer at this cadence so a forbidden rendering
 * lights up nearly as-you-type instead of waiting on the commit-idle window.
 */
export const LIVE_CHECK_MS = 150
const PRESENCE_SELECTION_THROTTLE_MS = 120
export const PRESENCE_DRAFT_IDLE_MS = 650
export const PRESENCE_WORD_BATCH_SIZE = 2
/** Keep presence frames lightweight even if a malformed/imported cell is huge. */
export const MAX_PRESENCE_DRAFT_LENGTH = 16_384
const EMPTY_HEALTH_SPANS: readonly HealthScoreDecorationSpan[] = []

/**
 * "Suggest next words" acceptance rate = accepted / shown. No text is sent:
 * only which guesser produced the word and how it was accepted.
 */
function captureGhostTextEvent(event: GhostTextEvent): void {
  if (event.type === "shown") posthog.capture("next word suggestion shown", { source: event.source })
  else posthog.capture("next word suggestion accepted", { source: event.source, how: event.how })
}

/**
 * After an IDML composition ends, wait until the DOM and the document agree on
 * their text (bounded retries), then drop the composition sentinels.
 * ProseMirror absorbs the final composition text through deferred reads (a
 * microtask flush plus a 20ms compose-end pass); deleting the sentinel
 * redraws the slot from state, so doing it while a read is still pending
 * would wipe the tail of the composition. Module-level because it retries
 * itself, which the React Compiler cannot compile inside a component.
 */
function scheduleIdmlCompositionCleanup(
  view: EditorView,
  resetTimerRef: MutableRefObject<number | undefined>,
  composingRef: MutableRefObject<boolean>,
  attempt: number,
): void {
  const settled = () => {
    const domText = (view.dom.textContent ?? "").replace(new RegExp(IDML_COMPOSITION_SENTINEL, "g"), "")
    const docText = view.state.doc
      .textBetween(0, view.state.doc.content.size)
      .replace(new RegExp(IDML_COMPOSITION_SENTINEL, "g"), "")
    return domText === docText
  }
  resetTimerRef.current = window.setTimeout(() => {
    // The editor may have been torn down (blur commits swap the
    // cell back to its read view) since compositionend fired.
    if (!view.dom.isConnected) return
    if (attempt < 5 && (view.composing || !settled())) {
      scheduleIdmlCompositionCleanup(view, resetTimerRef, composingRef, attempt + 1)
      return
    }
    composingRef.current = false
    const sentinels = idmlCompositionSentinelRanges(view.state.doc)
    if (sentinels.length === 0) return
    const transaction = view.state.tr.setMeta("addToHistory", false)
    for (let index = sentinels.length - 1; index >= 0; index -= 1) {
      const range = sentinels[index]
      if (range) transaction.delete(range.from, range.to)
    }
    view.dispatch(transaction)
  }, 32)
}

/**
 * A stable reader for a ref, for an editor plugin to call when it draws or
 * handles a key — never during render. The decoration and input-rule
 * factories below only store the getter they are given, but the React
 * Compiler cannot see into them, and a getter built inline would bail the
 * whole editor out of compilation.
 */
function useRefReader<T>(ref: RefObject<T>): () => T {
  return useCallback(() => ref.current, [ref])
}

function placeDomCaretAtProseMirrorPosition(view: EditorView, position: number): void {
  const selection = view.dom.ownerDocument.getSelection()
  if (!selection) return
  const mapped = view.domAtPos(position)
  const range = view.dom.ownerDocument.createRange()
  try {
    range.setStart(mapped.node, mapped.offset)
  } catch {
    return
  }
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

/**
 * A one-paragraph ProseMirror document holding `text` verbatim (AQU-1393).
 *
 * `setContent` parses a bare string as HTML, so a stored target containing "<"
 * or "&" would arrive as markup instead of the characters the translator saved.
 * Handing it a doc node with an explicit text node keeps it literal. Empty text
 * yields an empty paragraph — a text node may not hold an empty string.
 */
function plainTextDocument(text: string): Record<string, unknown> {
  return {
    type: "doc",
    content: [{
      type: "paragraph",
      ...(text ? { content: [{ type: "text", text }] } : {}),
    }],
  }
}

function presenceWords(text: string): string[] {
  // Unicode letters/numbers/marks keep this useful outside English. Treat
  // apostrophes and hyphens inside a token as part of the same word so one
  // contraction or compound does not accidentally satisfy a two-word batch.
  return text.match(/[\p{L}\p{N}\p{M}]+(?:[-'’\u2010-\u2015][\p{L}\p{N}\p{M}]+)*/gu) ?? []
}

export function shouldPublishPresenceDraft(previous: string, next: string): boolean {
  const before = presenceWords(previous)
  const after = presenceWords(next)
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1
  }
  const changedBefore = before.length - prefix - suffix
  const changedAfter = after.length - prefix - suffix
  return Math.max(changedBefore, changedAfter) >= PRESENCE_WORD_BATCH_SIZE
}

/**
 * What the typing-idle timer should do with the current draft.
 *
 * The word-boundary + two-word batch gates keep a live draft from leaking half
 * a word on every pause, but a continuous typist who stops mid-word (or types
 * one long word) would otherwise never be seen typing at all. So a draft that
 * fails the gates is deferred exactly ONCE — the next idle window publishes it
 * regardless, as long as the text actually changed. "typing…" then shows up
 * within two idle windows (~1.3s) for any typist.
 */
export function presenceDraftIdleAction(args: {
  atWordBoundary: boolean
  alreadyDeferred: boolean
  previous: string
  next: string
}): "publish" | "defer" | "skip" {
  const { atWordBoundary, alreadyDeferred, previous, next } = args
  if (next === previous) return "skip"
  if (atWordBoundary && shouldPublishPresenceDraft(previous, next)) return "publish"
  return alreadyDeferred ? "publish" : "defer"
}

export function isPresenceWordBoundary(text: string, caretOffset: number): boolean {
  if (caretOffset <= 0) return false
  const preceding = Array.from(text.slice(0, caretOffset)).at(-1)
  return preceding !== undefined && /[\s\p{P}]/u.test(preceding)
}

export interface TranslatedEditorCommit {
  /** Plain-text value derived from editor content. */
  value: string
  /** HTML form of editor content (only the allowed inline marks survive). */
  valueHtml: string
  /**
   * Set on the one commit an exact-match Insert produces (AQU-1393), and on no
   * other. That text is another cell's translation dropped in whole — not
   * wording the translator has reviewed for THIS cell — so a host that
   * validates human edits on commit must leave this one unvalidated.
   */
  tmInsert?: true
}

export interface FootnoteInsertionAnchor {
  position: number
  from: number
  to: number
  plainPosition: number
  source: "selection" | "word" | "cursor" | "end"
  previewText?: string
  previewBefore?: string
  previewAfter?: string
}

interface IdmlInsertedRange {
  from: number
  to: number
}

/**
 * AQU-758: the slot character immediately before/after an insertion point,
 * used to decide whether an inserted space would create spurious whitespace.
 * Returns "" at a slot edge or against a protected token / line break — anything
 * that is not literal slot text reads as a boundary.
 */
function idmlSlotBoundaryChar(
  doc: ProseMirrorNode,
  pos: number,
  side: "before" | "after",
): string {
  const resolved = doc.resolve(pos)
  if (resolved.parent.type.name !== IDML_SLOT_NODE_NAME) return ""
  const offset = resolved.parentOffset
  if (side === "before") {
    if (offset <= 0) return adjacentIdmlSlotEdgeChar(resolved, "before")
    return resolved.parent.textBetween(offset - 1, offset)
  }
  if (offset >= resolved.parent.content.size) return adjacentIdmlSlotEdgeChar(resolved, "after")
  return resolved.parent.textBetween(offset, offset + 1)
}

/**
 * AQU-1962: at a slot edge the neighbouring character lives in the *next*
 * protected run, not in this slot, so the doubling rule has to read across the
 * boundary. Now that a boundary space survives the hydrate round trip, a space
 * typed at the start of "Бытие" has to see the one already ending "книги " —
 * otherwise separating a word pair InDesign split across runs is the one place
 * the AQU-758 no-doubled-space invariant could not hold. Only an adjacent slot
 * counts: a protected token or the paragraph edge is not slot text, and reads
 * as a boundary exactly as before.
 */
function adjacentIdmlSlotEdgeChar(resolved: ResolvedPos, side: "before" | "after"): string {
  const depth = resolved.depth - 1
  if (depth < 0) return ""
  const paragraph = resolved.node(depth)
  if (paragraph.type.name !== IDML_PARAGRAPH_NODE_NAME) return ""
  const index = resolved.index(depth)
  const sibling = paragraph.maybeChild(side === "before" ? index - 1 : index + 1)
  if (!sibling || sibling.type.name !== IDML_SLOT_NODE_NAME) return ""
  const size = sibling.content.size
  if (size === 0) return ""
  return side === "before" ? sibling.textBetween(size - 1, size) : sibling.textBetween(0, 1)
}

/**
 * The character of the paragraph beside `pos`, for AQU-758 in a plain editor.
 * A paragraph edge or a line break reads as "", the way a slot edge does.
 */
function plainBoundaryChar(doc: ProseMirrorNode, pos: number, side: "before" | "after"): string {
  const resolved = doc.resolve(pos)
  const offset = resolved.parentOffset
  if (side === "before") {
    return offset > 0 ? resolved.parent.textBetween(offset - 1, offset, "", "") : ""
  }
  return offset < resolved.parent.content.size
    ? resolved.parent.textBetween(offset, offset + 1, "", "")
    : ""
}

/**
 * AQU-758 for a plain editor: write `text` over `from`–`to` with the run
 * editor's whitespace rules applied. Line breaks become hard breaks. Returns
 * false when the rules leave the text as it is, so the editor's own input
 * handling (and its input rules) still runs.
 */
function writeSanitizedPlainText(
  view: EditorView,
  from: number,
  to: number,
  text: string,
  mode: "paste" | "type",
): boolean {
  const { state } = view
  const sanitized = sanitizeIdmlSlotInsertion(
    text,
    plainBoundaryChar(state.doc, from, "before"),
    plainBoundaryChar(state.doc, to, "after"),
    mode,
  )
  if (mode === "type" && sanitized === text) return false
  if (sanitized === "" && from === to) return true
  const hardBreak = state.schema.nodes.hardBreak
  const lines = sanitized.split("\n")
  const tr = lines.length === 1 || !hardBreak
    ? state.tr.insertText(lines.join(" "), from, to)
    : state.tr.replaceWith(from, to, lines.flatMap((line, index) => [
        ...(index > 0 ? [hardBreak.create()] : []),
        ...(line ? [state.schema.text(line)] : []),
      ]))
  view.dispatch(tr.scrollIntoView())
  return true
}

/**
 * The slot text a write should land in. A selection is cut down to the editable
 * parts it covers, so text spanning protected anchors is replaced slot by slot
 * instead of dragging the IDML structure with it.
 */
function idmlWriteRanges(view: EditorView): IdmlInsertedRange[] {
  const selection = view.state.selection
  if (selection.from !== selection.to) {
    const editable = editableIdmlRangesIn(view.state.doc, selection.from, selection.to)
    if (editable.length > 0) return editable
  }
  // AQU-1962: a caret parked between two adjacent runs belongs to no slot, so
  // it is snapped into the run it abuts before falling back to the cell's first
  // editable run — otherwise a character typed at a run boundary silently
  // appeared at the start of the cell.
  const position = isEditableIdmlSelection(selection)
    ? selection.from
    : idmlBoundarySlotPosition(view.state.doc, selection.from)
      ?? idmlEditableSlotPosition(view.state.doc)
  return position === null ? [] : [{ from: position, to: position }]
}

/**
 * Writes `text` over every editable range, clearing the rest. Ranges are applied
 * back to front so the earlier positions stay valid, which leaves the caret at
 * the first range — where the text lands.
 */
function replaceIdmlRangesWithPlainText(
  view: EditorView,
  ranges: IdmlInsertedRange[],
  text: string,
): IdmlInsertedRange | null {
  const first = ranges[0]
  if (!first) return null

  const normalized = text.replace(/\r\n?/g, "\n")
  const lines = normalized.split("\n")
  const nodes = lines.flatMap((line, index) => [
    ...(line.length > 0 ? [view.state.schema.text(line)] : []),
    ...(index < lines.length - 1 && view.state.schema.nodes.hardBreak
      ? [view.state.schema.nodes.hardBreak.create()]
      : []),
  ])
  const replacement = Fragment.fromArray(nodes)
  const transaction = view.state.tr
  for (let index = ranges.length - 1; index > 0; index -= 1) {
    const range = ranges[index]
    if (range) transaction.delete(range.from, range.to)
  }
  if (nodes.length > 0) transaction.replaceWith(first.from, first.to, replacement)
  else if (first.to > first.from) transaction.delete(first.from, first.to)
  // Explicit caret placement: ReplaceStep maps a cursor at `from` with
  // assoc=-1 back to the *start* of the inserted text. Without setSelection
  // here, a desynced native DOM caret (EditorTable's selectNodeContents
  // collapse-to-end on empty IDML slots) keeps inserting at the same offset
  // and typed characters appear in reverse order.
  const caret = first.from + replacement.size
  transaction.setSelection(TextSelection.create(transaction.doc, caret))
  view.dispatch(transaction.scrollIntoView())
  return { from: first.from, to: caret }
}

function replaceIdmlSelectionWithPlainText(
  view: EditorView,
  text: string,
  mode: "paste" | "type" = "type",
): IdmlInsertedRange | null {
  const ranges = idmlWriteRanges(view)
  const first = ranges[0]
  if (!first) return null
  // AQU-758: sanitize against the slot text the insertion actually lands in —
  // the first range — so a space never doubles against its neighbors.
  const before = idmlSlotBoundaryChar(view.state.doc, first.from, "before")
  const after = idmlSlotBoundaryChar(view.state.doc, first.to, "after")
  return replaceIdmlRangesWithPlainText(view, ranges, sanitizeIdmlSlotInsertion(text, before, after, mode))
}

/**
 * AQU-740: Backspace/Delete for a protected IDML cell. The browser's own delete
 * drops the emptied slot `<span>`, which the round-trip guard has to refuse as
 * anchor removal — leaving the last character of every slot undeletable — so the
 * range is computed and applied as a document change instead.
 */
function deleteIdmlSelection(
  view: EditorView,
  direction: IdmlDeleteDirection,
  granularity: IdmlDeleteGranularity,
): void {
  const range = idmlDeletionRange(view.state.doc, view.state.selection, direction, granularity)
  if (!range) return
  const ranges = editableIdmlRangesIn(view.state.doc, range.from, range.to)
  if (ranges.length === 0) return
  replaceIdmlRangesWithPlainText(view, ranges, "")
}

export interface TranslatedEditorHandle {
  /**
   * AQU-2874: the live TipTap instance, for the row's rail formatting menu —
   * the visible entry point to Bold/Italic for a translator who never selects
   * text. Null before the editor has mounted (and after it is destroyed), so
   * every caller must handle that; read on demand, never held in row state,
   * so the rail adds no render as the translator types.
   */
  getEditor: () => TiptapEditor | null
  getFootnoteInsertionAnchor: () => FootnoteInsertionAnchor | null
  insertFootnoteMarker: (marker: string, anchor?: FootnoteInsertionAnchor | null, anchorText?: string) => boolean
  /**
   * Replace the whole target with plain text and commit it through the editor's
   * normal snapshot path — the write a translator could have typed themselves,
   * not a privileged one. Used by the Examples panel's exact-match Insert
   * (AQU-1393). Returns false, writing nothing, when the editor is read-only or
   * the cell is IDML: an IDML target is a structured slot document, and pouring
   * flat text over it would drop the protected anchors the export depends on.
   */
  replacePlainText: (text: string) => boolean
  /** Commit text still inside the idle window, without waiting for blur. */
  flushPendingCommit: () => void
}

interface PendingFootnoteDelete {
  index: number
  label: string
}

interface TranslatedEditorProps {
  /** Stable cell id — switching cells re-hydrates the editor from html. */
  cellId: string
  /** Initial content. Plain string fallback used when html is absent. */
  initialHtml?: string
  initialPlain: string
  /** Strict IDML v2 editing contract. Invalid/future metadata is fail-closed. */
  idmlConfiguration?: IdmlEditorConfiguration | null
  /** Pointer-derived slot position captured before the read view is replaced. */
  initialIdmlSelection?: IdmlPointerSelection | null
  onInitialIdmlSelectionApplied?: () => void
  /** Receives actionable protected-anchor errors for the parent row banner. */
  onIdmlValidationError?: (message: string | null) => void
  /**
   * AQU-758 for a plain editor: drop the leading, trailing and doubled spaces
   * the IDML run editor refuses at entry. Set for an IDML preview, whose
   * sentence "Pass to style segments" later moves into the runs unchanged.
   */
  sanitizeEntryWhitespace?: boolean
  /**
   * AQU-667: the current authoritative value is an AI draft (sparkle / batch
   * "Draft all") that the store — not this editor — produced. When set and the
   * value changes, the editor absorbs it *even while focused* so the prediction
   * is visible and a later blur can't commit the pre-draft text over it. A
   * human's own in-flight edit commits with `aiDrafted=false`, so it keeps the
   * normal focused-editing / discard-and-reload banner path instead.
   */
  aiDrafted?: boolean
  onCommit: (snapshot: TranslatedEditorCommit) => void
  /**
   * AQU-746: keystrokes a fast typist enters after clicking a cell but before
   * this editor has mounted + focused are buffered by the parent row (they have
   * no editor to land in yet). On focus, once the caret is placed, this editor
   * drains the buffer into the document so the first character(s) are never lost.
   */
  pendingInputRef?: MutableRefObject<string>
  /**
   * AQU-1393: text to REPLACE the target with once this editor focuses, drained
   * like `pendingInputRef` above. The Examples panel's exact-match Insert sets
   * it when the row's editor is not mounted yet, so one click both opens the
   * cell and fills it. Ignored for IDML cells (see `replacePlainText`).
   */
  pendingReplaceRef?: MutableRefObject<string | null>
  onFocus?: () => void
  onBlur?: () => void
  onSelectionChange?: (selection: TargetPresenceSelection | null) => void
  placeholder?: string
  className?: string
  compactHeight?: boolean
  editable?: boolean
  textDirection?: TextDirection
  directionMode?: DirectionMode
  lang?: string
  /** Curly quotes as you type: in `quoteMarks`' style when the project recorded them, else in `lang`'s. */
  smartQuotes?: boolean
  /** The project's recorded quotation marks (its Language profile slot), if any. */
  quoteMarks?: QuoteMarksProfile | null
  /** Remote lock holder — when present, the editor is read-only. */
  heldByLabel?: string | null
  infractions?: RuleInfraction[]
  ruleSeverity?: Map<string, "major" | "minor">
  /** AQU-1740: one key per active waiver on this cell — `waiverKey(ruleId)`
   *  cell-wide, `waiverKey(ruleId, matchHash)` for a single accepted finding.
   *  See `waivedKeys` in `src/lib/rules/waivers.ts`. */
  waivedKeys?: Set<string>
  /** AQU-1740: `matchHash` names the finding the clicked blot covers, so the
   *  caller's rule card can act on that match alone. */
  onRuleClick?: (ruleId: string, anchor: HTMLElement, matchHash?: string) => void
  /**
   * AQU-664: hover ("wave over") a violation blot to preview the rule
   * explanation. Fires with the blot's `data-rule-id` + the blot element on
   * mouse-in, and `(null, null)` on mouse-out so the caller can dismiss the
   * popover reliably. Mirrors the footnote-marker hover handlers below.
   */
  onRuleHover?: (ruleId: string | null, anchor: HTMLElement | null) => void
  /**
   * AQU-664: called on a short debounce with the live editor text (before the
   * ~1.2s commit-idle debounce fires) so the caller can recompute terminology
   * violations off the live buffer and surface the inline blot as-you-type.
   */
  onLiveTextChange?: (text: string) => void
  /** Smart edits for this cell (`isSmartEditsEnabled`). Offsets are into the
   *  committed plain text; see smart-edit-decoration-plugin.ts. */
  smartEdits?: SmartEditSuggestion[]
  onSmartEditFeedback?: (s: SmartEditSuggestion, action: "accept" | "dismiss") => void
  /** Opt-in LLM tier (flag `smartEditsLlm`): offered only while the cell has
   *  no smart edits of its own. Spends credits, so it always waits for a click. */
  onAskLlmEdits?: () => Promise<AskLlmResult>
  audioTimings?: WordTiming[]
  /** Audio playback time in seconds. Drives the karaoke decoration. */
  audioCurrentTime?: number
  /** Called on alt+click of a word when timings are present. */
  onSeekToTime?: (t: number) => void
  /**
   * Banner / change-while-editing reconciliation. When set, the parent has
   * received a remote `event.applied` for this cell while we hold the lock.
   * The editor stays editable; the banner offers a Discard-and-Reload action.
   */
  remoteChangedDuringEdit?: boolean
  onDiscardLocal?: () => void
  /**
   * Keyboard cell navigation. Up/Down move between cells (only when the caret
   * is at the first/last visual line, so multi-line cells still scroll
   * internally); Tab/Shift+Tab always move to the next/previous cell. The
   * parent resolves direction → target cell and focuses it (caret at end).
   */
  onNavigateCell?: (direction: "prev" | "next") => void
  /**
   * Optional managed terminology concepts. When provided, active concepts are
   * shown with the shared subtle blue highlight on each match.
   * Defaults to undefined (feature off) so other call sites are unaffected.
   * Highlight clicks expose `data-source-term` for AQU-204 (TermLookupPopover).
   */
  terminologyConcepts?: Concept[]
  /**
   * AQU-1271: project-level source-matching defaults (mark folding, affix
   * inventory). Chips resolve each concept's match options against this, so a
   * highlight covers exactly the surface forms the rule engine enforces.
   */
  termMatching?: TermMatchingSettings
  /**
   * AQU-204: Called when the user clicks a managed-term highlight in the editor.
   * Receives the sourceTerm string and the highlight DOM element as an anchor.
   * The caller is responsible for opening TermLookupPopover.
   */
  onTermChipClick?: (term: string, anchor: HTMLElement) => void
  /** Number of automatic numeric footnotes before this cell in the current chapter/file. */
  footnoteNumberOffset?: number
  /** Show the footnote text on marker hover when no separate footnote panel is visible. */
  showFootnoteTooltips?: boolean
  /** Called when the user hovers a rendered target footnote marker. */
  onFootnoteHover?: (index: number | null) => void
  /**
   * AQU-297: Accessible label for the target editor textbox.
   * Should include the cell reference and validation state,
   * e.g. "GEN 1:1 — validated". Announced by screen readers.
   */
  ariaLabel?: string
  /**
   * AQU-297: Called when the user presses Escape while editing.
   * The editor commits any pending changes (via blur) and signals
   * the parent to return focus to the grid row wrapper.
   */
  onEscapeToGrid?: () => void
  /** Display-only AI-draft provenance wash (#946). Empty when the toggle is off. */
  healthSpans?: readonly HealthScoreDecorationSpan[]
}

export const TranslatedEditor = forwardRef<TranslatedEditorHandle, TranslatedEditorProps>(function TranslatedEditor({
  cellId,
  initialHtml,
  initialPlain,
  idmlConfiguration = null,
  initialIdmlSelection = null,
  onInitialIdmlSelectionApplied,
  onIdmlValidationError,
  sanitizeEntryWhitespace = false,
  aiDrafted = false,
  onCommit,
  pendingInputRef,
  pendingReplaceRef,
  onFocus,
  onBlur,
  onSelectionChange,
  placeholder,
  className,
  compactHeight = false,
  editable = true,
  textDirection = "ltr",
  directionMode = "ltr",
  lang,
  smartQuotes = false,
  quoteMarks,
  heldByLabel,
  infractions,
  ruleSeverity,
  waivedKeys,
  onRuleClick,
  onRuleHover,
  onLiveTextChange,
  smartEdits,
  onSmartEditFeedback,
  onAskLlmEdits,
  audioTimings,
  audioCurrentTime,
  onSeekToTime,
  remoteChangedDuringEdit,
  onDiscardLocal,
  onNavigateCell,
  terminologyConcepts,
  termMatching,
  onTermChipClick,
  footnoteNumberOffset = 0,
  showFootnoteTooltips = true,
  onFootnoteHover,
  ariaLabel,
  onEscapeToGrid,
  healthSpans = EMPTY_HEALTH_SPANS,
}, ref) {
  const t = useT()
  // BIA ghost text: read through refs by the editor plugin, which is created
  // once per cell. Null (setting off / no provider / read-only) = no ghost.
  const forecast = useForecast()
  const ghostClientRef = useRef<ForecastClient | null>(null)
  useEffect(() => {
    ghostClientRef.current = forecast?.ghostTextEnabled && editable ? forecast.client : null
  }, [forecast, editable])
  const ghostCellIdRef = useRef(cellId)
  useEffect(() => { ghostCellIdRef.current = cellId }, [cellId])
  // Held in a ref so the editor's keydown handler — created once per cellId —
  // always sees the latest navigation callback without re-creating the editor.
  const onNavigateCellRef = useRef(onNavigateCell)
  useEffect(() => { onNavigateCellRef.current = onNavigateCell }, [onNavigateCell])
  const onEscapeToGridRef = useRef(onEscapeToGrid)
  useEffect(() => { onEscapeToGridRef.current = onEscapeToGrid }, [onEscapeToGrid])
  const onSelectionChangeRef = useRef(onSelectionChange)
  useEffect(() => { onSelectionChangeRef.current = onSelectionChange }, [onSelectionChange])
  const textDirectionRef = useRef<TextDirection>(textDirection)
  useEffect(() => { textDirectionRef.current = textDirection }, [textDirection])
  // AQU-2181: the direction the text is actually rendered in. `dir` is set on
  // the ProseMirror node, so the absolutely-positioned overlays below it (the
  // Ask-AI button, the LLM note) do NOT inherit it and cannot use logical
  // insets — they need the resolved value in React state to pick their side.
  const [resolvedTextDirection, setResolvedTextDirection] = useState<TextDirection>(
    directionMode === "auto" ? detectStrongTextDirection(initialPlain ?? "") ?? textDirection : textDirection,
  )
  const directionModeRef = useRef<DirectionMode>(directionMode)
  useEffect(() => { directionModeRef.current = directionMode }, [directionMode])
  const footnoteNumberOffsetRef = useRef(footnoteNumberOffset)
  useEffect(() => { footnoteNumberOffsetRef.current = footnoteNumberOffset }, [footnoteNumberOffset])
  const showFootnoteTooltipsRef = useRef(showFootnoteTooltips)
  useEffect(() => { showFootnoteTooltipsRef.current = showFootnoteTooltips }, [showFootnoteTooltips])
  const onFootnoteHoverRef = useRef(onFootnoteHover)
  useEffect(() => { onFootnoteHoverRef.current = onFootnoteHover }, [onFootnoteHover])
  const initialIdmlSelectionRef = useRef(initialIdmlSelection)
  // AQU-2173: true once the user has actually been in this cell's editor. Any
  // rail affordance the user reaches for next takes DOM focus off the editor,
  // so `editor.isFocused` alone cannot tell "the user never put a caret here"
  // (anchor at the end of the cell) apart from "the user selected a phrase and
  // then clicked the rail" (anchor at that phrase). This flag carries that
  // distinction; ProseMirror keeps the selection itself across the blur. It is
  // about THIS cell, so a recycled editor starts over on a new one.
  const hasBeenFocusedRef = useRef(false)
  useEffect(() => { hasBeenFocusedRef.current = false }, [cellId])
  const [pendingFootnoteDelete, setPendingFootnoteDelete] = useState<PendingFootnoteDelete | null>(null)
  const pendingFootnoteDeleteRef = useRef<PendingFootnoteDelete | null>(null)
  // AQU-810: while the OS input method is composing (Japanese romaji→kana,
  // Devanagari transliteration, …) every keystroke and DOM mutation belongs to
  // the IME, not to the IDML slot-redirect handlers. The flag spans from
  // compositionstart until one macrotask after compositionend, because
  // ProseMirror reads the composed text out of the DOM in a microtask *after*
  // the compositionend event and that read must still see "composing".
  const idmlComposingRef = useRef(false)
  const idmlCompositionResetRef = useRef<number | undefined>(undefined)
  useEffect(() => {
    pendingFootnoteDeleteRef.current = pendingFootnoteDelete
  }, [pendingFootnoteDelete])
  const latestViolationStateRef = useRef({
    infractions: infractions ?? [],
    ruleSeverity: ruleSeverity ?? new Map<string, "major" | "minor">(),
    waivedKeys: waivedKeys ?? new Set<string>(),
  })
  const latestHealthSpansRef = useRef(healthSpans)

  const latestSmartEditsRef = useRef<readonly SmartEditSuggestion[]>(smartEdits ?? [])
  const [openSmartEdit, setOpenSmartEdit] = useState<{ suggestion: SmartEditSuggestion; anchor: HTMLElement } | null>(null)
  // LLM ask: `pending` drives the two-stage loader; the result is held until
  // the loader has played through, then revealed (IntelligentProgress).
  const [llmAsk, setLlmAsk] = useState<{ pending: boolean } | null>(null)
  const llmResultRef = useRef<AskLlmResult | null>(null)
  const [llmNote, setLlmNote] = useState<string | null>(null)

  const latestKaraokeStateRef = useRef<KaraokePluginState>({
    timings: audioTimings,
    activeIdx: -1,
    onSeekToWord: undefined,
  })

  const latestTerminologyConceptsRef = useRef<Concept[]>(terminologyConcepts ?? [])
  const latestTermMatchingRef = useRef<TermMatchingSettings | undefined>(termMatching)
  // Null while smart quotes are off. Read by the typing rule on each keystroke.
  const smartQuoteMarksRef = useRef<SmartQuoteMarks | null>(smartQuotes ? smartQuoteMarks(lang, quoteMarks) : null)
  useEffect(() => {
    smartQuoteMarksRef.current = smartQuotes ? smartQuoteMarks(lang, quoteMarks) : null
  }, [smartQuotes, lang, quoteMarks])

  const preparedIdmlContent = useMemo(
    () => idmlConfiguration
      ? prepareIdmlEditorContent(idmlConfiguration, initialHtml, initialPlain)
      : null,
    [idmlConfiguration, initialHtml, initialPlain],
  )
  const [idmlError, setIdmlError] = useState<string | null>(preparedIdmlContent?.error ?? null)
  const onIdmlValidationErrorRef = useRef(onIdmlValidationError)
  useEffect(() => {
    onIdmlValidationErrorRef.current = onIdmlValidationError
  }, [onIdmlValidationError])
  // The editor's handlers are built once per mount; read the flag through a ref.
  const sanitizeEntryWhitespaceRef = useRef(sanitizeEntryWhitespace)
  useEffect(() => {
    sanitizeEntryWhitespaceRef.current = sanitizeEntryWhitespace
  }, [sanitizeEntryWhitespace])
  useEffect(() => {
    setIdmlError(preparedIdmlContent?.error ?? null)
    if (preparedIdmlContent?.error) {
      onIdmlValidationErrorRef.current?.(preparedIdmlContent.error)
    }
  }, [preparedIdmlContent?.error])
  const idmlContext = idmlConfiguration?.kind === "ready"
    ? idmlConfiguration.context
    : null
  const idmlEditorKey = idmlConfiguration?.kind === "ready"
    ? `idml:2:${idmlConfiguration.context.metadata.anchorSequenceHash}:${idmlConfiguration.context.sourceHtml}`
    : idmlConfiguration?.kind === "error"
      ? `idml:error:${idmlConfiguration.error}`
      : "generic"

  // Resolve initial content once per cellId — prefer rich HTML, fall back to
  // plain text. Either form may carry raw `\f...\f*` (legacy) or footnote spans
  // (our own serialisation); prepareEditorContent normalises both into the
  // <span data-usfm-footnote> form that parses into footnote nodes.
  const initialContent = useMemo(
    () => preparedIdmlContent?.html ?? prepareEditorContent(initialHtml, initialPlain),
    [preparedIdmlContent?.html, initialHtml, initialPlain],
  )

  const isReadOnly = !editable || Boolean(heldByLabel) || Boolean(preparedIdmlContent?.error)
  const isReadOnlyRef = useRef(isReadOnly)
  useEffect(() => { isReadOnlyRef.current = isReadOnly }, [isReadOnly])
  // Visible style segments lock a placed IDML cell so a bold, italic, or
  // small-caps edge can be dragged without the caret taking the pointer. The preview sentence,
  // before it is passed into the runs, never mounts this IDML editor.
  const visibleStyleSegments = useVisibleStyleSegments()
  const segmentEdgeMode = Boolean(idmlContext) && !isReadOnly && visibleStyleSegments

  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // AQU-664: emits live text on a short debounce so terminology blots can be
  // recomputed off the live buffer, well ahead of the ~1.2s commit-idle path.
  const liveTextTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const selectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const presenceDraftIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastSelectionKeyRef = useRef<string | null>(null)
  const lastPublishedDraftRef = useRef(initialPlain)
  /** Draft text last put ON THE WIRE this focus session — caret-only frames
   *  omit `draftText` when it has not changed (bandwidth: every frame fans
   *  out to all peers). Null until the first publish after focus. */
  const lastSentDraftRef = useRef<string | null>(null)
  const presenceDraftDeferredRef = useRef(false)
  const lastTypingEndedAtBoundaryRef = useRef(false)
  const lastCommittedRef = useRef<string>(initialPlain)
  // Formatting-only edits (bold, underline, a link) leave the plain text
  // identical, so a text-only dirty check drops them on blur and the user
  // watches their formatting vanish. Track the serialized HTML alongside the
  // text and commit when EITHER moved.
  const lastCommittedHtmlRef = useRef<string | null>(null)
  // Latest typed-but-not-yet-committed snapshot. Held so the unmount cleanup
  // can flush it (navigate-away / reload during the idle window must not drop
  // the edit into the void — the commit has to reach the outbox to survive).
  const pendingCommitRef = useRef<TranslatedEditorCommit | null>(null)
  const flushPendingCommitRef = useRef<() => void>(() => {})
  const onCommitRef = useRef(onCommit)
  useEffect(() => { onCommitRef.current = onCommit }, [onCommit])
  // AQU-667: mirrors read by the blur handler / re-hydrate effect so both can
  // reason about "has an authoritative AI draft landed that this editor has not
  // yet absorbed?" without recreating the editor.
  const aiDraftedRef = useRef(aiDrafted)
  useEffect(() => { aiDraftedRef.current = aiDrafted }, [aiDrafted])
  const initialPlainRef = useRef(initialPlain)
  useEffect(() => { initialPlainRef.current = initialPlain }, [initialPlain])
  // The last stored value we hydrated the editor from. Declared here (not next
  // to its effect) so the blur handler can compare against it: an editor still
  // holding pre-draft text has NOT absorbed a newer authoritative value while
  // `initialPlain !== lastHydratedPlainRef`.
  const lastHydratedPlainRef = useRef(initialPlain)
  const lastHydratedContentRef = useRef(initialContent)
  const onLiveTextChangeRef = useRef(onLiveTextChange)
  useEffect(() => { onLiveTextChangeRef.current = onLiveTextChange }, [onLiveTextChange])
  const onRuleHoverRef = useRef(onRuleHover)
  useEffect(() => { onRuleHoverRef.current = onRuleHover }, [onRuleHover])
  // Through a reader: the IDML extensions hold this callback (useRefReader).
  const readOnIdmlValidationError = useRefReader(onIdmlValidationErrorRef)
  const reportIdmlError = useCallback((message: string) => {
    setIdmlError(message)
    readOnIdmlValidationError()?.(message)
  }, [readOnIdmlValidationError])

  /**
   * AQU-1962: write typed or pasted text into a slot, and say so when there is
   * nowhere for it to go. A cell whose every run is protected has no editable
   * write target, so the keystroke was swallowed with no message — the editor
   * looked like it was simply refusing to accept the character. An edit the
   * round-trip guard refuses already surfaces its diagnostic through
   * `onRejected`; this covers the one refusal that never reached a guard.
   */
  const writeIdmlPlainText = useCallback((
    view: EditorView,
    text: string,
    mode: "paste" | "type" = "type",
  ): void => {
    if (replaceIdmlSelectionWithPlainText(view, text, mode) === null) {
      reportIdmlError(t("editor.idml.noEditableSlotError"))
    }
  }, [reportIdmlError, t])

  /**
   * The editor's own serialized HTML, by the same serializer a commit uses —
   * but WITHOUT validation or error reporting, so seeding the committed
   * baseline can never surface a diagnostic on mount.
   */
  const canonicalHtml = useCallback((editorInstance: TiptapEditor): string | null => {
    if (!idmlContext) return editorInstance.getHTML()
    return serializeIdmlEditorDocument(editorInstance.state.doc)
  }, [idmlContext])

  const snapshotEditor = useCallback((editorInstance: TiptapEditor): TranslatedEditorCommit | null => {
    if (!idmlContext) return { value: editorInstance.getText(), valueHtml: editorInstance.getHTML() }
    // An idle or blur commit can fire while a composition sentinel is still in
    // the slot; the serializer strips it from the HTML, and the plain value
    // must match (AQU-810).
    const value = editorInstance.getText().replace(new RegExp(IDML_COMPOSITION_SENTINEL, "g"), "")
    const valueHtml = serializeIdmlEditorDocument(editorInstance.state.doc)
    if (valueHtml === null) {
      reportIdmlError(t("editor.idml.structureChanged"))
      return null
    }
    const validation = validateIdmlTranslation(
      idmlContext.sourceHtml,
      valueHtml,
      idmlContext.metadata,
    )
    if (!validation.valid) {
      reportIdmlError(idmlDiagnosticMessage(validation.diagnostics[0]))
      return null
    }
    setIdmlError(null)
    onIdmlValidationErrorRef.current?.(null)
    return { value, valueHtml }
  }, [idmlContext, reportIdmlError, t])

  const commitEditorSnapshot = useRef<(reason?: string) => void>(() => undefined)
  // NOTE on `isDestroyed` guards here and in the effects below: `useEditor`'s
  // deps are [cellId, idmlEditorKey], so a call site that swaps cell/schema on ONE mounted
  // instance (the Media details panel) destroys the old editor while the new
  // one arrives a render later. Effects keyed on other changed deps (content,
  // readonly, direction) re-run inside that window with the stale DESTROYED
  // instance from their closure — non-null, but its view/command manager are
  // gone, so `.commands`/`.view` dereferences crash the workspace boundary.
  const applyEditorDirection = useCallback((editorInstance: TiptapEditor | null) => {
    if (!editorInstance || editorInstance.isDestroyed) return
    const next = directionModeRef.current === "auto"
      ? detectStrongTextDirection(editorInstance.getText()) ?? textDirectionRef.current
      : textDirectionRef.current
    editorInstance.view.dom.setAttribute("dir", next)
    setResolvedTextDirection(next)
    if (lang) editorInstance.view.dom.setAttribute("lang", lang)
    else editorInstance.view.dom.removeAttribute("lang")
  }, [lang])
  const publishSelection = useCallback((editorInstance: TiptapEditor | null) => {
    if (!editorInstance || isReadOnlyRef.current) return
    const { selection, doc } = editorInstance.state
    const anchor = pmPositionToPlainPosition(doc, selection.anchor)
    const head = pmPositionToPlainPosition(doc, selection.head)
    const text = editorInstance.getText()
    // Oversized cells still get live caret/selection presence, but wait for
    // the durable commit before broadcasting their full text. A draft that
    // already went out this session rides on the DO's stored copy instead.
    const sendDraft = text.length <= MAX_PRESENCE_DRAFT_LENGTH && text !== lastSentDraftRef.current
    const next: TargetPresenceSelection = {
      side: "target",
      anchor,
      head,
      ...(sendDraft ? { draftText: text } : {}),
    }
    const key = `${next.side}:${next.anchor}:${next.head}:${text}`
    if (key === lastSelectionKeyRef.current) return
    lastSelectionKeyRef.current = key
    lastPublishedDraftRef.current = text
    if (sendDraft) lastSentDraftRef.current = text
    presenceDraftDeferredRef.current = false
    onSelectionChangeRef.current?.(next)
  }, [])
  const scheduleSelectionPublish = useCallback((editorInstance: TiptapEditor | null) => {
    if (!editorInstance || isReadOnlyRef.current) return
    if (selectionTimerRef.current !== null) return
    selectionTimerRef.current = setTimeout(() => {
      selectionTimerRef.current = null
      // The caret offsets belong to the current draft. Until that draft has
      // passed the paused word-boundary gate, sending them would either leak
      // a partial word or position a caret against different remote text.
      if (editorInstance.getText() !== lastPublishedDraftRef.current) return
      publishSelection(editorInstance)
    }, PRESENCE_SELECTION_THROTTLE_MS)
  }, [publishSelection])
  const scheduleTypingPresencePublish = useCallback((editorInstance: TiptapEditor | null) => {
    if (!editorInstance || isReadOnlyRef.current) return
    if (presenceDraftIdleTimerRef.current !== null) {
      clearTimeout(presenceDraftIdleTimerRef.current)
    }
    const onIdle = () => {
      presenceDraftIdleTimerRef.current = null
      const action = presenceDraftIdleAction({
        atWordBoundary: lastTypingEndedAtBoundaryRef.current,
        alreadyDeferred: presenceDraftDeferredRef.current,
        previous: lastPublishedDraftRef.current,
        next: editorInstance.getText(),
      })
      if (action === "skip") return
      if (action === "defer") {
        presenceDraftDeferredRef.current = true
        presenceDraftIdleTimerRef.current = setTimeout(onIdle, PRESENCE_DRAFT_IDLE_MS)
        return
      }
      publishSelection(editorInstance)
    }
    presenceDraftIdleTimerRef.current = setTimeout(onIdle, PRESENCE_DRAFT_IDLE_MS)
  }, [publishSelection])

  // The plugins read these live values when they draw (see useRefReader).
  const readFootnoteNumberOffset = useRefReader(footnoteNumberOffsetRef)
  const readShowFootnoteTooltips = useRefReader(showFootnoteTooltipsRef)
  const readViolationState = useRefReader(latestViolationStateRef)
  const readHealthSpans = useRefReader(latestHealthSpansRef)
  const readSmartEdits = useRefReader(latestSmartEditsRef)
  const readKaraokeState = useRefReader(latestKaraokeStateRef)
  const readGhostClient = useRefReader(ghostClientRef)
  const readGhostCellId = useRefReader(ghostCellIdRef)
  const readSmartQuoteMarks = useRefReader(smartQuoteMarksRef)
  const readTerminologyConcepts = useRefReader(latestTerminologyConceptsRef)
  const readTermMatching = useRefReader(latestTermMatchingRef)

  const editor = useEditor({
    editable: !isReadOnly && !segmentEdgeMode,
    content: initialContent,
    // IDML click offsets are source-artifact offsets. Preserve every space so
    // the rendered geometry, DOM range, and ProseMirror position stay aligned.
    parseOptions: idmlContext ? { preserveWhitespace: "full" } : {},
    extensions: [
      StarterKit.configure({
        ...(idmlContext ? { document: false } : {}),
        heading: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        blockquote: false,
        codeBlock: false,
        horizontalRule: false,
      }),
      // A Word line's highlighting, kept through editing.
      HighlightMark,
      // Footnotes are atomic inline nodes (selectable as one unit, like Word).
      UsfmFootnote,
      // The callback is invoked by the PM plugin, not during React render —
      // the lint rule is overly conservative here.
      createFootnoteDecorationExtension(readFootnoteNumberOffset, readShowFootnoteTooltips),
      createViolationDecorationExtension(readViolationState),
      createHealthScoreDecorationExtension(readHealthSpans),
      createSmartEditDecorationExtension(readSmartEdits),
      createKaraokeExtension(readKaraokeState),
      ...(idmlContext
        ? []
        : [createGhostTextExtension({
            getClient: readGhostClient,
            getCellId: readGhostCellId,
            onEvent: captureGhostTextEvent,
          })]),
      createSmartQuotesExtension(readSmartQuoteMarks),
      ...(terminologyConcepts !== undefined
        ? [createTerminologyChipExtension(readTerminologyConcepts, readTermMatching)]
        : []),
      ...(idmlContext
        ? [
            ...idmlEditorExtensions({
              context: idmlContext,
              onRejected: (diagnostic) => reportIdmlError(idmlDiagnosticMessage(diagnostic)),
            }),
            createIdmlActiveSegmentExtension(),
          ]
        : []),
    ],
    editorProps: {
      attributes: {
        // AQU-297: expose explicit textbox role + accessible label so screen
        // readers announce "GEN 1:1 — validated, editing" instead of the
        // generic ProseMirror contenteditable. The cell still holds multi-line
        // content (imported cells, deliberate Shift+Enter hard breaks), so
        // aria-multiline stays true even though plain Enter now confirms the
        // edit rather than inserting a newline (AQU-584).
        role: "textbox",
        "aria-multiline": "true",
        ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
        dir: textDirection,
        ...(lang ? { lang } : {}),
        class: cn(
          // The surrounding bg-muted well in EditorTable already reads as an
          // input, so the editor surface itself stays transparent — no flat
          // background tints competing with the recessed fill.
          // No fixed text-* class: font size inherits from the target column
          // wrapper, which carries the per-file font-size pref inline.
          // AQU-1101: `break-words` on the editable surface too. ProseMirror's
          // own `word-wrap: break-word` does not survive `prose`'s reset here,
          // and without it the active cell re-widens its grid track the moment
          // an unbreakable token is typed or pasted into it — the read surface
          // and the editing surface have to agree or the row jumps on focus.
          compactHeight
            ? "prose prose-sm max-w-none min-w-0 break-words px-1 py-0 leading-snug focus:outline-none"
            : "prose prose-sm max-w-none h-full min-h-[40px] min-w-0 break-words px-1 py-0.5 leading-relaxed focus:outline-none",
          idmlContext && "whitespace-pre-wrap",
          "rounded-lg",
          className
        ),
      },
      transformPastedHTML(html: string) {
        return idmlContext ? sanitizeIdmlEditorHtml(html) : sanitizeEditorHtml(html)
      },
      handleTextInput(view, from, to, text) {
        if (!idmlContext) {
          if (!sanitizeEntryWhitespaceRef.current || view.composing) return false
          return writeSanitizedPlainText(view, from, to, text, "type")
        }
        // AQU-810: composed text is applied by ProseMirror's native DOM-change
        // path, which the click handlers have already anchored inside an
        // editable slot. Redirecting it here would dispatch during the
        // composition and double-commit every IME update.
        if (idmlComposingRef.current || view.composing) return false
        writeIdmlPlainText(view, text)
        return true
      },
      handlePaste(view, event, slice) {
        if (!idmlContext) {
          if (!sanitizeEntryWhitespaceRef.current) return false
          // A preview is a plain sentence: its formatting never reaches the
          // runs, so the paste is taken as text under the AQU-758 rules.
          const plainText = event.clipboardData?.getData("text/plain")
            ?? slice.content.textBetween(0, slice.content.size, "\n")
          event.preventDefault()
          const { from, to } = view.state.selection
          writeSanitizedPlainText(view, from, to, plainText, "paste")
          return true
        }
        // IDML accepts only literal text and bare line breaks inside a slot.
        // Rich clipboard markup, including forged data-idml-* attributes, is
        // deliberately discarded before the transaction reaches the guards.
        const plainText = event.clipboardData?.getData("text/plain")
          ?? slice.content.textBetween(0, slice.content.size, "\n")
        event.preventDefault()
        // AQU-758: paste mode strips leading/trailing/doubled spaces so a paste
        // never injects the spurious whitespace the health check later flags.
        writeIdmlPlainText(view, plainText, "paste")
        return true
      },
      handleDoubleClick(view, pos, event) {
        const didSelect = selectVisibleWord(view, pos)
        if (!didSelect) return false
        event.preventDefault()
        window.requestAnimationFrame(() => {
          selectVisibleWord(view, pos)
        })
        return true
      },
      handleClick(view, pos, event) {
        if (!idmlContext) return false
        // AQU-1031: the slot-caret clamp is for caret placement (tall well /
        // phantom trailing br), not for selecting text. A drag or Shift-click
        // range must not be collapsed on mouseup.
        const native = view.dom.ownerDocument.getSelection()
        const target = event.target instanceof HTMLElement
          ? event.target.closest<HTMLElement>("[data-idml-slot]")
          : null
        const clickedSlot = target?.getAttribute("data-idml-slot")
        const requestedSlot = clickedSlot !== null && clickedSlot !== undefined
          ? Number(clickedSlot)
          : undefined
        const hitEditableSlot = Boolean(
          target
          && target.getAttribute("contenteditable") !== "false"
          && Number.isSafeInteger(requestedSlot)
        )
        const textDrag = view.state.selection instanceof TextSelection && !view.state.selection.empty
        if (event.shiftKey || textDrag) return false
        // A click that missed every slot must not collapse a browser drag
        // ProseMirror has not adopted yet. A click on a slot always places the
        // caret there: the first click otherwise selects the paragraph, which
        // reads as selecting the whole cell, and a second click is required.
        if (!hitEditableSlot && (
          !view.state.selection.empty
          || (native !== null && native !== undefined && !native.isCollapsed)
        )) {
          return false
        }
        const resolvedClick = view.state.doc.resolve(pos)
        const position = (
          Number.isSafeInteger(requestedSlot)
          && resolvedClick.parent.type.name === "idmlSlot"
          && Number(resolvedClick.parent.attrs.slot) === requestedSlot
          && resolvedClick.parent.attrs.editable === true
        )
          ? pos
            : idmlEditableSlotPosition(
                view.state.doc,
                Number.isSafeInteger(requestedSlot) ? requestedSlot : undefined,
                "end",
              )
        if (position === null) return false
        view.dispatch(
          view.state.tr
            .setSelection(TextSelection.create(view.state.doc, position))
            .scrollIntoView(),
        )
        view.focus()
        // A same-position transaction does not force ProseMirror to repaint
        // the browser selection. Map the authoritative PM position back into
        // the slot DOM so a click in a tall blank well cannot leave the native
        // caret on the contenteditable's phantom trailing line.
        placeDomCaretAtProseMirrorPosition(view, position)
        event.preventDefault()
        return true
      },
      handleDOMEvents: {
        mousedown(view, event) {
          if (!idmlContext) return false
          const target = event.target instanceof HTMLElement
            ? event.target.closest<HTMLElement>("[data-idml-slot]")
            : null
          // An empty run (faint Regular, or an empty bold/italic box) has no
          // text node. Leaving mousedown to the browser selects the paragraph
          // — the whole cell — and the click never becomes a caret in the run.
          if (
            target
            && target.getAttribute("contenteditable") !== "false"
            && !(target.textContent ?? "").replace(/\u200b/g, "")
          ) {
            const requestedSlot = Number(target.getAttribute("data-idml-slot"))
            const position = idmlEditableSlotPosition(
              view.state.doc,
              Number.isSafeInteger(requestedSlot) ? requestedSlot : undefined,
            )
            if (position === null) return false
            event.preventDefault()
            view.dispatch(
              view.state.tr
                .setSelection(TextSelection.create(view.state.doc, position))
                .scrollIntoView(),
            )
            view.focus()
            placeDomCaretAtProseMirrorPosition(view, position)
            return true
          }
          // Direct text/slot clicks retain their precise browser coordinates.
          if (target) return false
          // AQU-1031: the caret gap after the last letter is on the slot's
          // line, not in the tall well. Stealing that mousedown made
          // drag-select fail whenever the caret was already at the end.
          if (!idmlPointerIsBelowEditableSlots(view.dom, event.clientY)) return false
          const selectedSlot = isEditableIdmlSelection(view.state.selection)
            ? Number(view.state.selection.$from.parent.attrs.slot)
            : undefined
          const position = idmlEditableSlotPosition(
            view.state.doc,
            Number.isSafeInteger(selectedSlot) ? selectedSlot : undefined,
            "end",
          )
          if (position === null) return false
          event.preventDefault()
          view.dispatch(
            view.state.tr
              .setSelection(TextSelection.create(view.state.doc, position))
              .scrollIntoView(),
          )
          view.focus()
          placeDomCaretAtProseMirrorPosition(view, position)
          return true
        },
        click(view, event) {
          if (!idmlContext) return false
          const target = event.target instanceof HTMLElement
            ? event.target.closest<HTMLElement>("[data-idml-slot]")
            : null
          if (!target || target.textContent !== "") return false
          const requestedSlot = Number(target.getAttribute("data-idml-slot"))
          const position = idmlEditableSlotPosition(
            view.state.doc,
            Number.isSafeInteger(requestedSlot) ? requestedSlot : undefined,
          )
          if (position === null) return true
          event.preventDefault()
          view.dispatch(
            view.state.tr
              .setSelection(TextSelection.create(view.state.doc, position))
              .scrollIntoView(),
          )
          view.focus()
          placeDomCaretAtProseMirrorPosition(view, position)
          return true
        },
        // AQU-810: composition input must be left entirely to the browser and
        // to ProseMirror's DOM-change reader. The previous handler intercepted
        // `insertCompositionText` beforeinput events and dispatched its own
        // transaction — but that event is not cancelable during an active
        // composition, so the IME's DOM text landed *in addition to* the
        // manual insert, and each dispatch redrew the slot mid-composition,
        // aborting the IME session. The result was doubled characters
        // interleaved with leftover romaji. ProseMirror applies composed text
        // itself (tagged so the redraw preserves the live composition node);
        // these handlers only track the composing window for handleTextInput
        // and handleKeyDown.
        compositionstart(view) {
          if (!idmlContext) return false
          window.clearTimeout(idmlCompositionResetRef.current)
          idmlComposingRef.current = true
          // An empty slot span gives the caret no editable text box, so the
          // browser would compose into the paragraph instead — outside the
          // protected structure. Seed the slot with a zero-width sentinel
          // before the IME picks its insertion point, and bind the DOM caret
          // inside the new text node. The sentinel is deleted when the
          // composition ends and stripped from every commit besides.
          const selection = view.state.selection
          if (
            selection.empty
            && isEditableIdmlSelection(selection)
            && selection.$from.parent.content.size === 0
          ) {
            const transaction = view.state.tr
              .insertText(IDML_COMPOSITION_SENTINEL, selection.from)
              .setMeta("addToHistory", false)
            transaction.setSelection(TextSelection.create(transaction.doc, selection.from + 1))
            view.dispatch(transaction)
            placeDomCaretAtProseMirrorPosition(view, selection.from + 1)
          }
          return false
        },
        compositionupdate() {
          if (!idmlContext) return false
          idmlComposingRef.current = true
          return false
        },
        compositionend(view) {
          if (!idmlContext) return false
          window.clearTimeout(idmlCompositionResetRef.current)
          // ProseMirror absorbs the final composition text through deferred
          // reads (a microtask flush plus a 20ms compose-end pass). Deleting
          // the sentinel dispatches a transaction that redraws the slot from
          // state, so doing it while a read is still pending would wipe the
          // tail of the composition. Wait until the DOM and the document
          // agree on their text (bounded retries), then clean up.
          scheduleIdmlCompositionCleanup(view, idmlCompositionResetRef, idmlComposingRef, 0)
          return false
        },
        mouseover(view, event) {
          const target = event.target as HTMLElement | null
          const marker = target?.closest<HTMLElement>(".usfm-footnote-marker")
          if (marker && view.dom.contains(marker)) {
            const index = Number(marker.dataset.footnoteIndex)
            onFootnoteHoverRef.current?.(Number.isFinite(index) ? index : null)
            return false
          }
          // AQU-664: hovering a violation blot previews its rule explanation.
          const blot = target?.closest<HTMLElement>("[data-rule-id]")
          if (blot && view.dom.contains(blot)) {
            onRuleHoverRef.current?.(blot.getAttribute("data-rule-id"), blot)
          }
          return false
        },
        mouseout(view, event) {
          const target = event.target as HTMLElement | null
          const blot = target?.closest<HTMLElement>("[data-rule-id]")
          if (blot && view.dom.contains(blot)) {
            // AQU-664: dismiss the explanation once the pointer leaves the blot
            // (ignore moves within the same blot's own children).
            const related = event.relatedTarget as HTMLElement | null
            if (!related || !blot.contains(related)) onRuleHoverRef.current?.(null, null)
          }
          const marker = target?.closest<HTMLElement>(".usfm-footnote-marker")
          if (!marker || !view.dom.contains(marker)) return false
          const related = event.relatedTarget as HTMLElement | null
          if (related && marker.contains(related)) return false
          onFootnoteHoverRef.current?.(null)
          return false
        },
        focusin(view, event) {
          const target = event.target as HTMLElement | null
          const marker = target?.closest<HTMLElement>(".usfm-footnote-marker")
          if (!marker || !view.dom.contains(marker)) return false
          const index = Number(marker.dataset.footnoteIndex)
          onFootnoteHoverRef.current?.(Number.isFinite(index) ? index : null)
          return false
        },
        focusout(view, event) {
          const target = event.target as HTMLElement | null
          const marker = target?.closest<HTMLElement>(".usfm-footnote-marker")
          if (!marker || !view.dom.contains(marker)) return false
          onFootnoteHoverRef.current?.(null)
          return false
        },
        dblclick(view, event) {
          const mouseEvent = event as MouseEvent
          const position = view.posAtCoords({
            left: mouseEvent.clientX,
            top: mouseEvent.clientY,
          })
          if (!position) return false
          const didSelect = selectVisibleWord(view, position.pos)
          if (!didSelect) return false
          mouseEvent.preventDefault()
          window.requestAnimationFrame(() => {
            selectVisibleWord(view, position.pos)
          })
          return true
        },
      },
      // Cell navigation. Tab/Shift+Tab always step cells; Up/Down step cells
      // only at the first/last visual line so the caret can still move between
      // wrapped lines within a multi-line cell. Left/Right are untouched.
      // AQU-297: Escape commits pending work (via blur) and signals the parent
      // to return keyboard focus to the grid-row wrapper, exiting edit mode.
      handleKeyDown(view, event) {
        // A visible ghost suggestion owns Tab / → (at the end) / Esc first:
        // Tab accepts instead of moving cells, Esc dismisses instead of exiting.
        if (handleGhostKeyDown(view, event)) return true
        // AQU-297: Esc — commit-and-exit back to grid focus.
        if (event.key === "Escape") {
          event.preventDefault()
          // Blur the editor — this triggers the onBlur commit path so any
          // pending idle edits are flushed before focus moves to the row.
          view.dom.blur()
          onEscapeToGridRef.current?.()
          return true
        }
        if (
          idmlContext
          && event.key.length === 1
          && !event.metaKey
          && !event.altKey
          && !event.ctrlKey
          && !event.isComposing
          // AQU-810: the keydown that *starts* an IME composition still
          // reports isComposing === false; keyCode 229 is the only signal
          // that the raw character ("k" of an eventual "か") belongs to the
          // IME, not the document. preventDefault would not stop the IME, so
          // handling it here used to leak stray romaji into the slot.
          && event.keyCode !== 229
        ) {
          event.preventDefault()
          writeIdmlPlainText(view, event.key)
          return true
        }
        // AQU-740: own the delete keys too. Native deletion empties the slot's
        // DOM node, which the guard must reject as anchor removal, so the last
        // character of a slot could never be removed. Modifier conventions:
        // Alt/Ctrl delete a word, Cmd deletes to the line start/end.
        if (
          idmlContext
          && (event.key === "Backspace" || event.key === "Delete")
          && !event.isComposing
        ) {
          event.preventDefault()
          const direction: IdmlDeleteDirection = event.key === "Backspace" ? "backward" : "forward"
          const granularity: IdmlDeleteGranularity = event.metaKey
            ? "line"
            : event.altKey || event.ctrlKey
              ? "word"
              : "character"
          deleteIdmlSelection(view, direction, granularity)
          return true
        }
        const plain = !event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey
        // An IDML cell represents exactly one InDesign paragraph. Both Enter
        // variants add a line break inside the current protected text slot;
        // neither may create another ProseMirror/InDesign paragraph.
        if (
          idmlContext
          && event.key === "Enter"
          && !event.metaKey
          && !event.altKey
          && !event.ctrlKey
        ) {
          event.preventDefault()
          const { selection, schema } = view.state
          const hardBreak = schema.nodes.hardBreak
          if (
            hardBreak
            && selection.$from.sameParent(selection.$to)
            && selection.$from.parent.type.name === "idmlSlot"
          ) {
            view.dispatch(
              view.state.tr.replaceSelectionWith(hardBreak.create()).scrollIntoView(),
            )
          } else {
            reportIdmlError(t("editor.idml.caretOutsideSlot"))
          }
          return true
        }
        // Visible style segments: regular text arrows through like one sentence.
        // Entering or leaving a bold or italic run stops in that block, including
        // an empty one, so the next letters belong to it. Right is forward in
        // LTR; left is forward in RTL.
        if (
          idmlContext
          && getVisibleStyleSegments()
          && !event.isComposing
          && !event.shiftKey
          && !event.metaKey
          && !event.altKey
          && !event.ctrlKey
          && (event.key === "ArrowLeft" || event.key === "ArrowRight")
        ) {
          const rtl = view.dom.ownerDocument.defaultView?.getComputedStyle(view.dom).direction === "rtl"
          const forward = rtl ? event.key === "ArrowLeft" : event.key === "ArrowRight"
          const next = idmlSegmentCaretStep(
            view.state.doc,
            view.state.selection,
            forward ? "forward" : "backward",
            {
              catalog: idmlContext.styleCatalog,
              paragraphStyleId: idmlContext.paragraphStyleId,
            },
          )
          if (next !== null) {
            event.preventDefault()
            view.dispatch(
              view.state.tr
                .setSelection(TextSelection.create(view.state.doc, next))
                .scrollIntoView(),
            )
            placeDomCaretAtProseMirrorPosition(view, next)
            return true
          }
        }
        // AQU-584: plain Enter confirms the edit. Left to StarterKit's default,
        // Enter split the paragraph and left a trailing newline inside the cell
        // (the caret stayed put), which serialized to plain text with an extra
        // "\n" and tripped the "extra white space" QA rule. Intercept it to
        // commit-and-exit to the grid — the same path as Escape (blur flushes
        // the pending idle commit; the parent returns focus to the row). A
        // deliberate line break is still available via Shift+Enter (hard break).
        if (plain && event.key === "Enter") {
          event.preventDefault()
          view.dom.blur()
          onEscapeToGridRef.current?.()
          return true
        }
        if (plain && (event.key === "Backspace" || event.key === "Delete")) {
          const target = findFootnoteDeleteTarget(view, event.key, footnoteNumberOffsetRef.current)
          if (target) {
            event.preventDefault()
            const pending = pendingFootnoteDeleteRef.current
            if (pending?.index === target.index) {
              if (deleteFootnoteByIndex(view, target.index, footnoteNumberOffsetRef.current)) {
                setPendingFootnoteDelete(null)
                commitEditorSnapshot.current("footnote-delete")
              }
              return true
            }
            setPendingFootnoteDelete({ index: target.index, label: target.label })
            return true
          }
        } else if (pendingFootnoteDeleteRef.current) {
          setPendingFootnoteDelete(null)
        }
        // Shift+Arrow in a footnote-containing cell: drive the selection
        // ourselves. Real Safari's native keyboard selection extension across
        // contenteditable=false inline atoms is unreliable (it flips the
        // anchor / paints a split, ballooned selection — the bug seen on
        // Safari but not Chromium, and not reproducible via WebDriver synthetic
        // keys). By intercepting the key, preventing the default, and setting a
        // deterministic TextSelection, native Safari selection never runs, so
        // it can't corrupt the range. This pairs with two other fixes: the
        // marker is not focusable (no tabIndex focus-steal) and the footnote
        // decoration set is not rebuilt on selection change (no mid-selection
        // DOM churn). Ordinary cells (no footnote) keep native selection.
        const shiftArrow = event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey
        if (shiftArrow && event.key === "ArrowLeft" && extendSelectionAcrossFootnote(view, "left")) {
          event.preventDefault()
          return true
        }
        if (shiftArrow && event.key === "ArrowRight" && extendSelectionAcrossFootnote(view, "right")) {
          event.preventDefault()
          return true
        }
        const navigate = onNavigateCellRef.current
        if (!navigate) return false
        if (event.key === "Tab") {
          event.preventDefault()
          navigate(event.shiftKey ? "prev" : "next")
          return true
        }
        if (plain && event.key === "ArrowUp" && view.endOfTextblock("up")) {
          event.preventDefault()
          navigate("prev")
          return true
        }
        if (plain && event.key === "ArrowDown" && view.endOfTextblock("down")) {
          event.preventDefault()
          navigate("next")
          return true
        }
        return false
      },
    },
    onUpdate({ editor }) {
      applyEditorDirection(editor)
      const { selection, doc } = editor.state
      const caretOffset = pmPositionToPlainPosition(doc, selection.head)
      lastTypingEndedAtBoundaryRef.current = isPresenceWordBoundary(editor.getText(), caretOffset)
      scheduleTypingPresencePublish(editor)
      // Reset idle timer on every keystroke; commit when the user pauses.
      if (idleTimerRef.current !== null) clearTimeout(idleTimerRef.current)
      const snapshot = snapshotEditor(editor)
      if (!snapshot) {
        pendingCommitRef.current = null
        return
      }
      const { value: text, valueHtml: html } = snapshot
      pendingCommitRef.current = snapshot
      idleTimerRef.current = setTimeout(() => {
        pendingCommitRef.current = null
        if (text === lastCommittedRef.current && html === lastCommittedHtmlRef.current) return
        lastCommittedRef.current = text
        lastCommittedHtmlRef.current = html
        onCommitRef.current({ value: text, valueHtml: html })
      }, COMMIT_IDLE_MS)
      // AQU-664: publish the live buffer on a much shorter debounce so the
      // caller can recompute terminology blots off it, well before the commit.
      if (onLiveTextChangeRef.current) {
        if (liveTextTimerRef.current !== null) clearTimeout(liveTextTimerRef.current)
        liveTextTimerRef.current = setTimeout(() => {
          onLiveTextChangeRef.current?.(text)
        }, LIVE_CHECK_MS)
      }
    },
    onSelectionUpdate({ editor, transaction }) {
      // A typing transaction also moves the caret; onUpdate owns its batched
      // draft publication. Pointer/arrow selection changes remain responsive.
      if (transaction.docChanged) return
      scheduleSelectionPublish(editor)
    },
    onFocus({ editor }) {
      hasBeenFocusedRef.current = true
      applyEditorDirection(editor)
      const pointerSelection = initialIdmlSelectionRef.current
      initialIdmlSelectionRef.current = null
      if (idmlContext && pointerSelection) {
        const position = pointerSelection.kind === "slot"
          ? idmlEditableSlotOffsetPosition(
              editor.state.doc,
              pointerSelection.slot,
              pointerSelection.offset,
            )
          : idmlEditablePlainOffsetPosition(editor.state.doc, pointerSelection.offset)
        const safePosition = position
          ?? idmlEditableSlotPosition(editor.state.doc, undefined, "end")
        if (safePosition !== null) editor.commands.setTextSelection(safePosition)
        onInitialIdmlSelectionApplied?.()
      } else if (idmlContext && !isEditableIdmlSelection(editor.state.selection)) {
        // Read-view activation mounts a fresh editor after the original click,
        // so there is no pointer position to preserve. Use ProseMirror's real
        // end-of-slot position: populated targets append where users expect,
        // while empty slots have the same start/end and avoid the browser's
        // phantom trailing <br> selection.
        const position = idmlEditableSlotPosition(editor.state.doc, undefined, "end")
        if (position !== null) editor.commands.setTextSelection(position)
      }
      onFocus?.()
      // AQU-1393: a TM insert requested while this editor was still unmounted
      // replaces the whole target, so it drains BEFORE the buffered keystrokes
      // below — otherwise the replace would wipe keys the user had already
      // typed into the activation window.
      const pendingReplace = pendingReplaceRef?.current
      if (pendingReplaceRef && pendingReplace != null) {
        pendingReplaceRef.current = null
        if (!idmlContext) {
          editor.commands.setContent(plainTextDocument(pendingReplace))
          commitEditorSnapshot.current("tm-insert")
        }
      }
      // AQU-746: drain any keystrokes the parent row buffered while this editor
      // was mounting/focusing (a fast typist after a click). The caret is now
      // placed — IDML at its protected slot position above, plain at end via the
      // insert path — so replaying preserves order and lands where a normal edit
      // would. Route through the same insertion logic as live typing.
      const buffered = pendingInputRef?.current
      if (buffered) {
        pendingInputRef.current = ""
        if (idmlContext) {
          replaceIdmlSelectionWithPlainText(editor.view, buffered)
        } else {
          // Insert as a literal text node (not HTML) so characters like "<" or
          // "&" are preserved verbatim rather than parsed as markup. Buffered
          // content is printable single keys only — never a newline.
          editor.chain().focus("end").insertContent({ type: "text", text: buffered }).run()
        }
      }
      publishSelection(editor)
    },
    onBlur({ editor }) {
      if (selectionTimerRef.current !== null) {
        clearTimeout(selectionTimerRef.current)
        selectionTimerRef.current = null
      }
      if (presenceDraftIdleTimerRef.current !== null) {
        clearTimeout(presenceDraftIdleTimerRef.current)
        presenceDraftIdleTimerRef.current = null
      }
      lastSelectionKeyRef.current = null
      lastSentDraftRef.current = null
      presenceDraftDeferredRef.current = false
      onSelectionChangeRef.current?.(null)
      if (idleTimerRef.current !== null) {
        clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
      // AQU-664: flush the live buffer immediately on blur (so the blot tracks
      // the final text without waiting on the debounce) and dismiss any hover
      // explanation the pointer left behind.
      if (liveTextTimerRef.current !== null) {
        clearTimeout(liveTextTimerRef.current)
        liveTextTimerRef.current = null
      }
      onLiveTextChangeRef.current?.(editor.getText())
      onRuleHoverRef.current?.(null, null)
      const snapshot = snapshotEditor(editor)
      pendingCommitRef.current = null
      if (!snapshot) {
        onBlur?.()
        return
      }
      const { value: text, valueHtml: html } = snapshot
      // AQU-667 invariant: a blur must never commit text older than the newest
      // authoritative draft for this cell. If an AI draft is pending in the
      // store that this editor has not yet absorbed (its value differs from what
      // we last hydrated) and the editor still holds the pre-draft text,
      // committing here would chain a stale/blank revert onto the draft — the
      // sparkle/batch prediction "randomly doesn't save". Skip: the draft is
      // already durable in the store + outbox and the re-hydrate effect absorbs
      // it on the next render.
      const hasUnabsorbedDraft =
        aiDraftedRef.current &&
        initialPlainRef.current !== lastHydratedPlainRef.current &&
        text !== initialPlainRef.current
      const changed =
        text !== lastCommittedRef.current || html !== lastCommittedHtmlRef.current
      if (!hasUnabsorbedDraft && changed) {
        lastCommittedRef.current = text
        lastCommittedHtmlRef.current = html
        onCommitRef.current({ value: text, valueHtml: html })
      }
      onBlur?.()
    },
  }, [cellId, idmlEditorKey])

  useEffect(() => {
    applyEditorDirection(editor)
  }, [applyEditorDirection, editor, textDirection, directionMode])

  useEffect(() => {
    return () => {
      if (selectionTimerRef.current !== null) {
        clearTimeout(selectionTimerRef.current)
        selectionTimerRef.current = null
      }
      if (presenceDraftIdleTimerRef.current !== null) {
        clearTimeout(presenceDraftIdleTimerRef.current)
        presenceDraftIdleTimerRef.current = null
      }
      if (liveTextTimerRef.current !== null) {
        clearTimeout(liveTextTimerRef.current)
        liveTextTimerRef.current = null
      }
      lastSelectionKeyRef.current = null
      onSelectionChangeRef.current?.(null)
    }
  }, [])

  // The editor's own handlers are created before `editor` exists, so they
  // reach the current commit through this ref. Set before any event or
  // passive effect can call it.
  useLayoutEffect(() => {
    commitEditorSnapshot.current = (reason?: string) => {
      if (!editor) return
      if (idleTimerRef.current !== null) {
        clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
      const snapshot = snapshotEditor(editor)
      pendingCommitRef.current = null
      if (!snapshot) return
      const { value: text, valueHtml: html } = snapshot
      if (text !== lastCommittedRef.current || html !== lastCommittedHtmlRef.current) {
        lastCommittedRef.current = text
        lastCommittedHtmlRef.current = html
        // AQU-1393: the host tells an Insert apart from typing by this flag alone
        // — both arrive through this one commit path.
        onCommitRef.current(
          reason === "tm-insert"
            ? { value: text, valueHtml: html, tmInsert: true }
            : { value: text, valueHtml: html },
        )
      }
    }
  }, [editor, snapshotEditor])

  const confirmPendingFootnoteDelete = useCallback(() => {
    if (!editor || isReadOnly) return
    const pending = pendingFootnoteDeleteRef.current
    if (!pending) return
    if (deleteFootnoteByIndex(editor.view, pending.index, footnoteNumberOffsetRef.current)) {
      setPendingFootnoteDelete(null)
      commitEditorSnapshot.current("footnote-delete")
      editor.commands.focus()
    }
  }, [editor, isReadOnly])

  const cancelPendingFootnoteDelete = useCallback(() => {
    setPendingFootnoteDelete(null)
    editor?.commands.focus()
  }, [editor])

  useImperativeHandle(ref, () => ({
    getEditor() {
      return editor && !editor.isDestroyed ? editor : null
    },
    getFootnoteInsertionAnchor() {
      if (!editor || isReadOnly) return null
      const { state } = editor
      // AQU-2173: fall back to the end of the cell only when the user never had
      // a caret in here (the rail reached by hover alone). Once they have been
      // in the editor, the selection ProseMirror still holds is their anchor —
      // opening the `⋯` overflow blurs the editor before "Add footnote" can
      // run, and reading `isFocused` alone sent every one of those footnotes to
      // the end of the cell with no prefill.
      if (!editor.isFocused && !hasBeenFocusedRef.current) {
        return withFootnotePreview(state.doc, {
          position: getDocumentEndPosition(state.doc),
          from: getDocumentEndPosition(state.doc),
          to: getDocumentEndPosition(state.doc),
          plainPosition: getDocumentPlainText(state.doc).length,
          source: "end",
          previewText: getDocumentEndPreview(state.doc),
        })
      }
      const { from, to, empty } = state.selection
      if (!empty) {
        return withFootnotePreview(state.doc, {
          position: to,
          from,
          to,
          plainPosition: pmPositionToPlainPosition(state.doc, to),
          source: "selection",
          previewText: state.doc.textBetween(from, to, "", ""),
        })
      }
      const wordAnchor = getWordAnchor(state.doc, from)
      if (wordAnchor) return withFootnotePreview(state.doc, wordAnchor)
      return withFootnotePreview(state.doc, {
        position: from,
        from,
        to: from,
        plainPosition: pmPositionToPlainPosition(state.doc, from),
        source: "cursor",
        previewText: t("editor.anchor.cursorPosition"),
      })
    },
    insertFootnoteMarker(marker, anchor, anchorText) {
      if (!editor || isReadOnly) return false
      const fallbackPosition = getDocumentEndPosition(editor.state.doc)
      const fallback = {
        position: fallbackPosition,
        from: fallbackPosition,
        to: fallbackPosition,
        plainPosition: getDocumentPlainText(editor.state.doc).length,
        source: "end",
      } satisfies FootnoteInsertionAnchor
      const insertion = anchor ?? fallback
      const maxPosition = Math.max(1, editor.state.doc.content.size - 1)
      const shouldReplaceAnchor = anchorText !== undefined && insertion.from !== insertion.to
      const includeText = anchorText !== undefined && anchorText.length > 0
      const content = [
        ...(includeText ? [{ type: "text", text: anchorText as string }] : []),
        { type: FOOTNOTE_NODE_NAME, attrs: { raw: marker } },
      ]
      const inserted = shouldReplaceAnchor
        ? editor.commands.insertContentAt({
          from: Math.max(1, Math.min(insertion.from, maxPosition)),
          to: Math.max(1, Math.min(insertion.to, maxPosition)),
        }, content, { updateSelection: false })
        : editor.commands.insertContentAt(
          Math.max(1, Math.min(insertion.position, maxPosition)),
          content,
          { updateSelection: false },
        )
      if (!inserted) return false
      commitEditorSnapshot.current("footnote")
      return true
    },
    replacePlainText(text) {
      if (!editor || isReadOnly || idmlContext) return false
      editor.commands.setContent(plainTextDocument(text))
      commitEditorSnapshot.current("tm-insert")
      return true
    },
    flushPendingCommit() {
      flushPendingCommitRef.current()
    },
  }), [editor, idmlContext, isReadOnly, t])

  // The committed baseline is the editor's OWN canonical text, never the raw
  // stored value. Stored values can be HTML-escaped or otherwise differ from
  // what TipTap parses + serializes — legacy-import wrote `--&gt;`, which
  // hydrates as `-->`. Comparing editor.getText() against the raw `initialPlain`
  // would misread that load-time normalization as a user edit and emit a
  // phantom revision on the next blur, corrupting files just by opening them.
  // Seed once per editor instance (one editor per cellId). (AQU-216)
  // (`lastHydratedPlainRef` is declared above so the blur handler can read it.)
  // The seed reads the hydration inputs current at that moment without making
  // them dependencies: a later value change is the re-hydrate effect's job.
  const seedCommittedBaseline = useEffectEvent((seeded: TiptapEditor) => {
    lastCommittedRef.current = seeded.getText()
    lastCommittedHtmlRef.current = canonicalHtml(seeded)
    lastHydratedPlainRef.current = initialPlain
    lastHydratedContentRef.current = initialContent
  })
  useEffect(() => {
    if (!editor) return
    seedCommittedBaseline(editor)
  }, [editor])

  // Re-hydrate only when the stored value genuinely changes — keyed on the raw
  // `initialPlain` so an escaping-only difference never forces a reload.
  //
  // We normally never overwrite a focused editor — that's what the banner is
  // for. AQU-667 EXCEPTION: an authoritative AI draft (sparkle / batch "Draft
  // all") can land on this cell *while it is focused*. That draft lives in the
  // store but is invisible inside the editor, and a later blur would commit the
  // editor's stale pre-draft text over it (the prediction "randomly doesn't
  // save"). So when the incoming value is an AI draft, absorb it even while
  // focused, caret to end so the next keystroke edits the prediction — not the
  // pre-prediction text. `aiDrafted` is the gate: a human's own in-flight edit
  // commits with `aiDrafted=false`, so live typing is never yanked out.
  useEffect(() => {
    // isDestroyed: see applyEditorDirection — a stale destroyed instance can
    // reach this effect when initialPlain changes during an in-place cellId
    // swap. Skip it; the replacement editor is created with the new
    // initialContent and this effect re-runs when its identity lands.
    if (!editor || editor.isDestroyed) return
    if (
      initialPlain === lastHydratedPlainRef.current
      && (!idmlContext || initialContent === lastHydratedContentRef.current)
    ) return
    if (editor.isFocused && !aiDrafted) return
    const wasFocused = editor.isFocused
    lastHydratedPlainRef.current = initialPlain
    lastHydratedContentRef.current = initialContent
    editor.commands.setContent(initialContent, {
      parseOptions: idmlContext ? { preserveWhitespace: "full" } : {},
    })
    // Our own hydration must not schedule a phantom commit: clear any idle timer
    // / pending snapshot the setContent onUpdate may have armed, so a stray
    // commit can't fire the just-absorbed value back through the write path.
    if (idleTimerRef.current !== null) {
      clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
    pendingCommitRef.current = null
    if (wasFocused) editor.commands.focus("end")
    lastCommittedRef.current = editor.getText()
    lastCommittedHtmlRef.current = canonicalHtml(editor)
  }, [editor, initialContent, initialPlain, aiDrafted, idmlContext, canonicalHtml])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    // `false`: TipTap emits an update by default, and an editability flip is
    // not an edit — onUpdate would re-send the unchanged text to the row
    // (one more render of it per activation) and re-arm the commit timer.
    editor.setEditable(!isReadOnly && !segmentEdgeMode, false)
  }, [editor, isReadOnly, segmentEdgeMode])

  const segmentEditorRef = useRef(editor)
  useLayoutEffect(() => {
    segmentEditorRef.current = editor
  }, [editor])
  useStyleSegmentEdgeDrag({
    enabled: segmentEdgeMode && editor != null && !editor.isDestroyed,
    getContainer: () => {
      const current = segmentEditorRef.current
      if (!current || current.isDestroyed) return null
      return current.view.dom
    },
    getPieces: () => {
      const current = segmentEditorRef.current
      if (!current || current.isDestroyed || !idmlContext) return null
      return segmentPiecesFromDoc(current.state.doc, idmlContext)
    },
    onEdge: (slotIndex, edge, boundary) => {
      const current = segmentEditorRef.current
      if (!current || current.isDestroyed || !idmlContext) return
      applyIdmlSegmentEdge(current.view, slotIndex, edge, boundary, idmlContext)
    },
    onGestureEnd: () => commitEditorSnapshot.current(),
  })

  // AQU-2654: no per-transaction re-render of this component. The one thing
  // drawn from live editor state is the selection bubble's pressed marks, and
  // `FormattingBubbleToolbar` subscribes to exactly that.

  const handleEditorKeyDownCapture = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return
    const target = event.target as HTMLElement | null
    if (!target?.closest(".ProseMirror")) return
    // A visible ghost suggestion takes Tab (accept) before cell navigation —
    // this capture handler runs ahead of ProseMirror's own keydown props.
    if (!event.shiftKey && editor && !editor.isDestroyed && getGhostText(editor.state)) {
      event.preventDefault()
      event.stopPropagation()
      acceptGhostText(editor.view)
      return
    }
    const navigate = onNavigateCellRef.current
    if (!navigate) return
    event.preventDefault()
    event.stopPropagation()
    navigate(event.shiftKey ? "prev" : "next")
  }, [editor])

  const handleFormattingToolbarMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault()
  }, [])

  useEffect(() => {
    latestViolationStateRef.current = {
      infractions: infractions ?? [],
      ruleSeverity: ruleSeverity ?? new Map<string, "major" | "minor">(),
      waivedKeys: waivedKeys ?? new Set<string>(),
    }
    if (editor) {
      const tr = editor.state.tr.setMeta(violationPluginKey, "rebuild")
      editor.view.dispatch(tr)
    }
  }, [editor, infractions, ruleSeverity, waivedKeys])

  useEffect(() => {
    latestHealthSpansRef.current = healthSpans
    if (editor) {
      editor.view.dispatch(editor.state.tr.setMeta(healthScorePluginKey, "rebuild"))
    }
  }, [editor, healthSpans])

  useEffect(() => {
    latestSmartEditsRef.current = smartEdits ?? []
    if (editor) editor.view.dispatch(editor.state.tr.setMeta(smartEditPluginKey, "rebuild"))
  }, [editor, smartEdits])

  const startLlmAsk = useCallback(async () => {
    if (!onAskLlmEdits) return
    setLlmNote(null)
    llmResultRef.current = null
    setLlmAsk({ pending: true })
    llmResultRef.current = await onAskLlmEdits()
    setLlmAsk({ pending: false })
  }, [onAskLlmEdits])

  const settleLlmAsk = useCallback(() => {
    const result = llmResultRef.current
    setLlmAsk(null)
    if (result?.ok && result.count > 0) {
      result.reveal()
      return
    }
    setLlmNote(
      result?.ok
        ? t("smartEdits.noLlmEdits")
        : result?.reason === "allowance"
          ? t("smartEdits.allowanceReached")
          : t("smartEdits.llmFailed"),
    )
  }, [t])

  useEffect(() => {
    if (!llmNote) return
    const timer = window.setTimeout(() => setLlmNote(null), 3500)
    return () => window.clearTimeout(timer)
  }, [llmNote])

  const acceptSmartEdit = useCallback((s: SmartEditSuggestion) => {
    setOpenSmartEdit(null)
    if (!editor) return
    const range = smartEditRange(editor.state.doc, s)
    if (!range) return
    // Plain text through the normal transaction path, so the edit commits on
    // idle like typing would — the commit is the translator's own.
    editor.view.dispatch(editor.state.tr.insertText(s.new, range.from, range.to))
    onSmartEditFeedback?.(s, "accept")
  }, [editor, onSmartEditFeedback])

  useEffect(() => {
    latestKaraokeStateRef.current = {
      ...latestKaraokeStateRef.current,
      timings: audioTimings,
      onSeekToWord: onSeekToTime ? (_, timing) => onSeekToTime(timing.t0) : undefined,
    }
    if (editor) {
      editor.view.dispatch(editor.state.tr.setMeta(karaokePluginKey, "rebuild"))
    }
  }, [editor, audioTimings, onSeekToTime])

  useEffect(() => {
    latestTerminologyConceptsRef.current = terminologyConcepts ?? []
    latestTermMatchingRef.current = termMatching
    if (editor && terminologyConcepts !== undefined) {
      editor.view.dispatch(editor.state.tr.setMeta(terminologyChipPluginKey, "rebuild"))
    }
  }, [editor, terminologyConcepts, termMatching])

  useEffect(() => {
    if (!editor) return
    editor.view.dispatch(editor.state.tr.setMeta(footnoteDecorationPluginKey, "rebuild"))
  }, [editor, footnoteNumberOffset, showFootnoteTooltips])

  const lastActiveIdxRef = useRef(-1)
  useEffect(() => {
    if (!editor) return
    const idx = findActiveTimingIndex(audioTimings, audioCurrentTime ?? 0)
    if (idx === lastActiveIdxRef.current) return
    lastActiveIdxRef.current = idx
    latestKaraokeStateRef.current = { ...latestKaraokeStateRef.current, activeIdx: idx }
    editor.view.dispatch(editor.state.tr.setMeta(karaokePluginKey, "rebuild"))
  }, [editor, audioTimings, audioCurrentTime])

  // Flush the pending idle commit so work still inside the 1.2s idle window
  // isn't dropped. The commit lands in the outbox (AD-3) and reconciles from
  // there; without this it was silently discarded. Runs on unmount (file/tab
  // switch, route change) and — AQU-1334 — when the document is hidden or
  // about to unload (tab close, reload, navigation off the SPA), which never
  // unmounts anything. Idempotent: a flush clears the snapshot, so a later
  // trigger finds nothing to commit.
  const flushPendingCommit = useCallback(() => {
    if (idleTimerRef.current !== null) {
      clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
    const pending = pendingCommitRef.current
    pendingCommitRef.current = null
    if (
      pending
      && (pending.value !== lastCommittedRef.current
        || pending.valueHtml !== lastCommittedHtmlRef.current)
    ) {
      lastCommittedRef.current = pending.value
      lastCommittedHtmlRef.current = pending.valueHtml
      onCommitRef.current(pending)
    }
  }, [])
  useLayoutEffect(() => {
    flushPendingCommitRef.current = flushPendingCommit
  }, [flushPendingCommit])
  useEffect(() => flushPendingCommit, [flushPendingCommit])
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushPendingCommit()
    }
    window.addEventListener("pagehide", flushPendingCommit)
    // The desktop quit keeps the window visible until the process exits.
    window.addEventListener(FLUSH_PENDING_EDITS_EVENT, flushPendingCommit)
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      window.removeEventListener("pagehide", flushPendingCommit)
      window.removeEventListener(FLUSH_PENDING_EDITS_EVENT, flushPendingCommit)
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [flushPendingCommit])

  if (!editor) {
    return (
      <div className={cn("min-h-[40px] px-2 py-1 text-muted-foreground", className)}>
        {placeholder}
      </div>
    )
  }

  return (
    <div className={cn("relative", compactHeight ? "" : "h-full")}>
      {remoteChangedDuringEdit && onDiscardLocal && (
        <div className="mb-1 flex items-center justify-between gap-2 rounded-xl bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:bg-amber-950 dark:text-amber-300">
          <span>{t("editor.conflict.changedElsewhere")}</span>
          <button
            type="button"
            onClick={onDiscardLocal}
            className="rounded-md bg-amber-500/20 px-2 py-0.5 text-amber-900 hover:bg-amber-500/30 dark:text-amber-100"
          >
            {t("editor.conflict.discardAndReload")}
          </button>
        </div>
      )}
      {pendingFootnoteDelete && (
        <div className="absolute end-2 top-2 z-20 flex items-center gap-2 rounded-lg border border-destructive/20 bg-background px-2 py-1 text-[11px]">
          <span className="text-muted-foreground">
            {t("editor.footnotes.deletePrompt", { label: pendingFootnoteDelete.label })}
          </span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={confirmPendingFootnoteDelete}
            className="rounded px-2 py-0.5 font-medium text-destructive hover:bg-destructive/10"
          >
            {t("editor.footnotes.deleteConfirm")}
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={cancelPendingFootnoteDelete}
            className="rounded px-2 py-0.5 text-muted-foreground hover:bg-muted"
          >
            {t("common.cancel")}
          </button>
        </div>
      )}
      {!idmlConfiguration && <BubbleMenu
        editor={editor}
        shouldShow={({ editor, from, to }) => editor.isFocused && from !== to}
        // AQU-2874: anchor the bubble to the whole editable box, not to the
        // selection's own rect. Anchored to the selection, `placement: "top"`
        // put the bubble on the line ABOVE the selected words — inside the
        // same cell — so selecting a word on line 2 hid line 1 of the very
        // text being edited. Measured against the cell, "top" is above the
        // cell's text, and Floating UI's default `flip` drops it below the
        // cell when there is no room above (the file's first row, under the
        // sticky header).
        getReferencedVirtualElement={() => bubbleAnchorElement(editor)}
        options={{ placement: "top" }}
      >
        <FormattingBubbleToolbar
          editor={editor}
          onMouseDown={handleFormattingToolbarMouseDown}
          forecastClient={forecast?.client}
          cellId={cellId}
        />
      </BubbleMenu>}
      {idmlError && (
        <div
          role="alert"
          className="mb-1 rounded-lg border border-destructive/30 bg-destructive/5 px-2 py-1 text-[11px] text-destructive"
        >
          {idmlError}
        </div>
      )}
      <div
        className={cn(compactHeight ? "" : "h-full")}
        onKeyDownCapture={handleEditorKeyDownCapture}
        onClick={(e) => {
          // AQU-205: a violation owns the term text when both decorations
          // overlap, so a flagged managed term opens the infraction detail
          // (which carries the term's guidance) rather than the read-only
          // lookup popover. AQU-204: an unflagged managed-term highlight opens
          // TermLookupPopover. Precedence lives in `resolveEditorClickTarget`.
          const hit = resolveEditorClickTarget(e.target as HTMLElement, {
            rule: Boolean(onRuleClick),
            smartEdit: Boolean(smartEdits?.length),
            term: Boolean(onTermChipClick),
          })
          if (hit?.kind === "rule") onRuleClick?.(hit.ruleId, hit.element, hit.matchHash)
          else if (hit?.kind === "smartEdit") {
            const suggestion = smartEdits?.find((s) => suggestionId(s) === hit.id)
            if (suggestion) setOpenSmartEdit({ suggestion, anchor: hit.element })
          }
          else if (hit?.kind === "term") onTermChipClick?.(hit.term, hit.element)
        }}
      >
        <EditorContent
          editor={editor}
          // OPS-3: the drafting surface is a contenteditable, so PostHog's
          // `maskAllInputs` does not reach it — replay would capture every
          // keystroke of an unpublished translation as page text. `data-ph-mask`
          // is the configured maskTextSelector (src/lib/posthog.ts).
          data-ph-mask
          className={cn(compactHeight ? "" : "h-full [&>.ProseMirror]:h-full")}
        />
      </div>
      {onAskLlmEdits && !llmAsk && !llmNote && !smartEdits?.length && (
        <button
          type="button"
          // Keep focus in the editor: a blur here would close the cell.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { void startLlmAsk() }}
          // Icon-only at rest so it can't cover text; the label slides out on hover/focus.
          aria-label={t("smartEdits.askAi")}
          // AQU-2181: the button parks in the slack after the last line, so it
          // has to sit on the side the text ENDS on — right in an LTR cell,
          // left in an RTL one. `right-1` in both covered the text of every
          // RTL cell. The overlays are siblings of the `dir`-carrying
          // ProseMirror node, so logical insets would not mirror here.
          dir={resolvedTextDirection}
          className={cn(
            "group/ask-ai absolute bottom-1 inline-flex items-center rounded-full p-1 text-[11px] text-violet-700 opacity-60 transition-all hover:bg-background hover:px-2 hover:opacity-100 hover:shadow-sm hover:ring-1 hover:ring-violet-500/30 focus-visible:bg-background focus-visible:px-2 focus-visible:opacity-100 dark:text-violet-300",
            resolvedTextDirection === "rtl" ? "left-1" : "right-1",
          )}
          data-testid="smart-edit-ask-ai"
        >
          <Sparkles className="size-3 shrink-0" aria-hidden />
          <span className="max-w-0 overflow-hidden whitespace-nowrap transition-all group-hover/ask-ai:ms-1 group-hover/ask-ai:max-w-40 group-focus-visible/ask-ai:ms-1 group-focus-visible/ask-ai:max-w-40">
            {t("smartEdits.askAi")}
          </span>
        </button>
      )}
      {llmAsk && (
        <div className="pointer-events-none absolute inset-x-1 bottom-0.5">
          <IntelligentProgress pending={llmAsk.pending} label={t("smartEdits.askingAi")} onSettled={settleLlmAsk} />
        </div>
      )}
      {llmNote && (
        <div
          role="status"
          // AQU-2181: same slot as the Ask-AI button, so it mirrors with it.
          className={cn(
            "absolute bottom-1 rounded-md bg-background/90 px-1.5 py-0.5 text-[11px] text-muted-foreground",
            resolvedTextDirection === "rtl" ? "left-1" : "right-1",
          )}
        >
          {llmNote}
        </div>
      )}
      {openSmartEdit && (
        <SmartEditPopover
          suggestion={openSmartEdit.suggestion}
          anchor={openSmartEdit.anchor}
          onAccept={() => acceptSmartEdit(openSmartEdit.suggestion)}
          onDismiss={() => {
            onSmartEditFeedback?.(openSmartEdit.suggestion, "dismiss")
            setOpenSmartEdit(null)
          }}
          onClose={() => setOpenSmartEdit(null)}
        />
      )}
    </div>
  )
})

function getDocumentEndPosition(doc: ProseMirrorNode): number {
  return Math.max(1, doc.content.size - 1)
}

function docContainsFootnote(doc: ProseMirrorNode): boolean {
  let found = false
  doc.descendants((node) => {
    if (found) return false
    if (node.type.name === FOOTNOTE_NODE_NAME) {
      found = true
      return false
    }
    return true
  })
  return found
}

// Deterministic horizontal Shift+Arrow for cells that contain footnotes. We
// step one position (one char, or the whole footnote atom when the neighbour is
// a footnote) and dispatch the extended TextSelection ourselves, so real
// Safari's unreliable native selection extension across contenteditable=false
// atoms never runs. Returns false (letting native handle it) when there is no
// footnote in the cell, so ordinary cells keep grapheme-aware native selection.
function extendSelectionAcrossFootnote(view: EditorView, direction: "left" | "right"): boolean {
  const { selection, doc } = view.state
  if (!docContainsFootnote(doc)) return false

  const head = selection.head
  const $head = doc.resolve(head)
  const neighbour = direction === "left" ? $head.nodeBefore : $head.nodeAfter
  const step = neighbour && neighbour.type.name === FOOTNOTE_NODE_NAME ? neighbour.nodeSize : 1
  const min = 1
  const max = Math.max(1, doc.content.size - 1)
  const newHead = direction === "left"
    ? Math.max(min, head - step)
    : Math.min(max, head + step)
  if (newHead === head) return false

  view.dispatch(
    view.state.tr
      .setSelection(TextSelection.create(doc, selection.anchor, newHead))
      .scrollIntoView(),
  )
  return true
}

function findFootnoteDeleteTarget(
  view: EditorView,
  key: "Backspace" | "Delete",
  numberOffset: number,
): (PendingFootnoteDelete & { from: number; to: number }) | null {
  const { selection, doc } = view.state
  // Range selections delete the whole range (footnote nodes go with it cleanly,
  // since they're atomic) — only guard caret-adjacent single-press deletes.
  if (!selection.empty) return null
  const ranges = getFootnotePmTargets(doc, numberOffset)
  const pos = selection.from
  return ranges.find((range) => (
    key === "Backspace"
      ? pos > range.from && pos <= range.to
      : pos >= range.from && pos < range.to
  )) ?? null
}

function deleteFootnoteByIndex(view: EditorView, index: number, numberOffset: number): boolean {
  const target = getFootnotePmTargets(view.state.doc, numberOffset).find((range) => range.index === index)
  if (!target) return false
  view.dispatch(view.state.tr.delete(target.from, target.to).scrollIntoView())
  return true
}

function selectVisibleWord(view: EditorView, position: number): boolean {
  const selection = findVisibleWordSelection(view.state.doc, position)
  if (!selection) return false
  view.dispatch(
    view.state.tr
      .setSelection(TextSelection.create(view.state.doc, selection.from, selection.to))
      .scrollIntoView(),
  )
  return true
}

function findVisibleWordSelection(
  doc: ProseMirrorNode,
  position: number,
): { from: number; to: number } | null {
  const map = buildUsfmPlainTextMap(doc)
  if (!map.text) return null
  const footnotes = extractUsfmFootnotes(map.text)
  const hiddenRanges = footnotes.map((footnote) => ({
    from: footnote.index,
    to: footnote.index + footnote.raw.length,
  }))
  const isHidden = (offset: number) => hiddenRanges.some((range) => offset >= range.from && offset < range.to)
  const hiddenAtPosition = hiddenRanges.find((range) => {
    const plain = pmToPlainOffset(doc, position)
    return plain >= range.from && plain <= range.to
  })

  let plainPosition = pmToPlainOffset(doc, position)
  if (hiddenAtPosition) plainPosition = Math.max(0, hiddenAtPosition.from - 1)
  if (!isWordChar(map.text[plainPosition] ?? "") && plainPosition > 0 && isWordChar(map.text[plainPosition - 1] ?? "")) {
    plainPosition -= 1
  }
  if (!isWordChar(map.text[plainPosition] ?? "") || isHidden(plainPosition)) return null

  let start = plainPosition
  while (start > 0 && !isHidden(start - 1) && isWordChar(map.text[start - 1] ?? "")) {
    start -= 1
  }
  let end = plainPosition + 1
  while (end < map.text.length && !isHidden(end) && isWordChar(map.text[end] ?? "")) {
    end += 1
  }

  const from = map.plainToPm[start]
  const to = map.plainToPm[end]
  if (from === undefined || to === undefined || from >= to) return null
  return { from, to }
}

function getFootnotePmTargets(
  doc: ProseMirrorNode,
  numberOffset: number,
): Array<PendingFootnoteDelete & { from: number; to: number }> {
  const targets: Array<PendingFootnoteDelete & { from: number; to: number }> = []
  let ordinal = 0
  doc.descendants((node, pos) => {
    if (node.type.name !== FOOTNOTE_NODE_NAME) return true
    const parsed = extractUsfmFootnotes((node.attrs.raw as string) ?? "")[0]
    targets.push({
      index: ordinal,
      label: footnoteTargetLabel(parsed?.caller ?? "", ordinal, numberOffset),
      from: pos,
      to: pos + node.nodeSize,
    })
    ordinal += 1
    return false
  })
  return targets
}

function footnoteTargetLabel(caller: string, index: number, numberOffset: number): string {
  const trimmed = caller.trim()
  if (trimmed && trimmed !== "+" && trimmed !== "-") return trimmed
  return String(numberOffset + index + 1)
}

function isWordChar(value: string): boolean {
  return /^(?:[\p{L}\p{M}\p{N}'’-]|\u200C|\u200D)$/u.test(value)
}

function getWordAnchor(
  doc: ProseMirrorNode,
  position: number,
): FootnoteInsertionAnchor | null {
  // Work in plain-text space (footnote nodes expand to their raw `\f...\f*`) so
  // the word boundaries — and the bail-out when the caret sits on footnote
  // syntax — stay correct even with footnotes earlier in the same paragraph.
  const { text, plainToPm } = buildUsfmPlainTextMap(doc)
  const offset = pmToPlainOffset(doc, position)
  if (
    offset >= text.length ||
    /\s/.test(text[offset] ?? "") ||
    isFootnoteSyntaxAtOffset(text, offset)
  ) {
    return null
  }

  let start = offset
  while (start > 0 && !/\s/.test(text[start - 1] ?? "")) start -= 1
  let end = offset
  while (end < text.length && !/\s/.test(text[end] ?? "")) end += 1

  const candidate = text.slice(start, end)
  if (candidate.includes("\\") || /^f\*?$/.test(candidate)) return null

  const from = plainToPm[start]
  const to = plainToPm[end]
  if (from === undefined || to === undefined) return null
  return {
    position: to,
    from,
    to,
    plainPosition: end,
    source: "word",
    previewText: candidate,
  }
}

function isFootnoteSyntaxAtOffset(text: string, offset: number): boolean {
  if (text[offset] === "\\") return true
  const before = text.slice(Math.max(0, offset - 8), offset)
  return /\\$/.test(before) || /\\f\s*$/.test(before)
}

function getDocumentEndPreview(doc: ProseMirrorNode): string {
  const text = normalizeAnchorPreview(doc.textBetween(0, doc.content.size, " ", " "))
  if (!text) return "End of cell"
  const words = text.split(/\s+/)
  return words.slice(Math.max(0, words.length - 6)).join(" ")
}

function withFootnotePreview(
  doc: ProseMirrorNode,
  anchor: FootnoteInsertionAnchor,
): FootnoteInsertionAnchor {
  const text = getDocumentPlainText(doc)
  const plainPosition = Math.max(0, Math.min(anchor.plainPosition, text.length))
  return {
    ...anchor,
    plainPosition,
    previewBefore: text.slice(0, plainPosition),
    previewAfter: text.slice(plainPosition),
  }
}

function getDocumentPlainText(doc: ProseMirrorNode): string {
  return buildUsfmPlainTextMap(doc).text
}

function pmPositionToPlainPosition(doc: ProseMirrorNode, position: number): number {
  return pmToPlainOffset(doc, position)
}

function normalizeAnchorPreview(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim()
  if (normalized.length <= 80) return normalized
  return `${sliceGraphemes(normalized, 77).trimEnd()}...`
}
