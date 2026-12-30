import { useMemo, type KeyboardEvent, type MouseEvent, type ReactNode } from "react"
import { AppTooltip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import {
  prepareReadOnlyRichTextHtml,
  sanitizeSourceDisplayHtml,
} from "@/lib/richtext/editor-content"
import {
  looksLikeIdmlHtml,
  prepareIdmlDisplayHtml,
  type IdmlStyleCatalog,
} from "@/lib/richtext/idml-style-display"
import {
  segmentUsfmForDisplay,
  type UsfmInlineMark,
  type UsfmNoteSegment,
} from "@/lib/parsers/usfm-display"
import { decorateTermsInHtml } from "@/lib/richtext/terminology-html"
import { decorateRuleRangesInHtml, RULE_RANGE_ATTR } from "@/lib/richtext/rule-ranges-html"
import type { RangeHighlight } from "@/lib/richtext/rule-ranges"
import type { Concept, TermMatchingSettings } from "@/lib/terminology/types"
import { useT } from "@/lib/i18n/I18nProvider"

/**
 * Renders a USFM display segment with the inline styling its character
 * markers carried (AQU-578). `segmentUsfmForDisplay` unwraps `\bd`/`\it`/
 * `\bdit`/`\em`/`\add`/`\sc`/`\nd`/`\sup` and reports them as `marks`; without
 * this wrapper the source column showed bold and italic source text as plain.
 *
 * Nesting order is fixed (strong → em → small-caps → sup) so the same marks
 * always produce the same DOM regardless of the order the markers opened in.
 */
export function UsfmMarkedText({
  marks,
  children,
}: {
  marks: readonly UsfmInlineMark[]
  children: ReactNode
}) {
  if (marks.length === 0) return <>{children}</>
  let node: ReactNode = children
  if (marks.includes("superscript")) node = <sup>{node}</sup>
  if (marks.includes("small-caps")) node = <span style={{ fontVariantCaps: "small-caps" }}>{node}</span>
  if (marks.includes("italic")) node = <em>{node}</em>
  if (marks.includes("bold")) node = <strong>{node}</strong>
  return <>{node}</>
}

export function UsfmNoteChip({
  note,
  ordinal,
  panelActive,
}: {
  note: UsfmNoteSegment
  ordinal: number
  panelActive?: boolean
}) {
  const t = useT()
  const label =
    note.noteKind === "xref" ? "†" : note.caller && note.caller !== "+" && note.caller !== "-" ? note.caller : String(ordinal)
  const kindLabel = t(
    note.noteKind === "xref"
      ? "editor.note.crossReference"
      : note.noteKind === "endnote" ? "editor.note.endnote" : "editor.note.footnote",
  )
  const tooltipContent = (
    <div className="max-w-72 text-xs">
      <div className="mb-0.5 flex items-center gap-1.5">
        <span className="text-[9px] font-medium text-muted-foreground">{kindLabel}</span>
        {note.ref && <span className="font-mono text-[10px] text-muted-foreground">{note.ref}</span>}
      </div>
      <div>{note.text || <span className="italic text-muted-foreground">{t("agentWorkspace.empty")}</span>}</div>
    </div>
  )
  const chip = (
    <button
      type="button"
      className={cn(
        "mx-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-md bg-muted px-0.5 align-super text-[9px] font-bold leading-none text-muted-foreground transition-colors hover:bg-primary/15 hover:text-primary focus-visible:bg-primary/15 focus-visible:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20",
        panelActive ? "cursor-default" : "cursor-help",
      )}
      aria-label={`${kindLabel}${note.ref ? ` ${note.ref}` : ""}`}
    >
      {label}
    </button>
  )

  return (
    <AppTooltip content={tooltipContent} side="bottom">
      {chip}
    </AppTooltip>
  )
}

/** Sanitized source-rich-text surface shared by the grid and agent workbench. */
export function SanitizedRichHtml({
  html,
  idmlStyleCatalog,
  idmlParagraphStyleId,
  concepts,
  termMatching,
  ranges,
  rangeText,
  onRangeClick,
}: {
  html: string
  idmlStyleCatalog?: IdmlStyleCatalog
  idmlParagraphStyleId?: string
  /**
   * AQU-1135: managed terminology for this project. When supplied, every
   * active-concept match is wrapped in the shared `.term-chip-host
   * [data-source-term]` highlight so a FORMATTED source cell gets the same key
   * terms — and the same clickable lookup — a plain-text one already had.
   * Omitted by callers with no terminology surface (the agent workbench).
   */
  concepts?: Concept[]
  /**
   * AQU-1272: the project's affix inventory / fold defaults, so a formatted
   * source cell highlights the same occurrences the plain-text path does.
   */
  termMatching?: TermMatchingSettings
  /**
   * AQU-1757: the checks' findings on this cell, as offsets into `rangeText`
   * (the plain source text the checks read). Drawn with the same underlines
   * as the plain-text path; a finding that can't be placed exactly on the
   * markup's text is left undrawn rather than drawn in the wrong place.
   */
  ranges?: RangeHighlight[]
  rangeText?: string
  /** Opens a finding, as `HighlightedText`'s `onRangeClick` does. */
  onRangeClick?: (ruleId: string, anchor: HTMLElement) => void
}) {
  const t = useT()
  const safeHtml = useMemo(
    () => {
      const sanitized = looksLikeIdmlHtml(html)
        ? prepareIdmlDisplayHtml(html, idmlStyleCatalog, idmlParagraphStyleId)
        : sanitizeSourceDisplayHtml(html)
      // Strictly after sanitizing — the source sanitizer drops data-* attrs.
      const withTerms = decorateTermsInHtml(sanitized, concepts, {
        label: (term) => t("editor.term.managed", { term }),
        termMatching,
      })
      // After the terms, so a finding on a key term sits inside its chip and,
      // being innermost, takes the click first (it then goes on to the chip).
      return rangeText === undefined
        ? withTerms
        : decorateRuleRangesInHtml(withTerms, rangeText, ranges, { clickable: Boolean(onRangeClick) })
    },
    [concepts, html, idmlParagraphStyleId, idmlStyleCatalog, onRangeClick, rangeText, ranges, t, termMatching],
  )
  const innerHtml = useMemo(() => ({ __html: safeHtml }), [safeHtml])

  // The innermost highlight under the pointer decides: a finding opens its
  // rule card here; a key-term chip is left to bubble to the caller's
  // delegated term handler, exactly as before.
  const findingAt = (target: EventTarget, host: HTMLElement): HTMLElement | null => {
    const hit = (target as HTMLElement).closest?.<HTMLElement>(`[${RULE_RANGE_ATTR}], [data-source-term]`)
    return hit && host.contains(hit) && hit.hasAttribute(RULE_RANGE_ATTR) ? hit : null
  }
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const hit = onRangeClick && findingAt(event.target, event.currentTarget)
    if (!hit) return
    // AQU-2659: a finding on a key term opens its rule card and lets the click
    // go on to the term handler, so the lookup opens too — the card says a
    // rendering is missing, the lookup says which. The plain path's rule
    // (`HighlightedText`'s `rangeClickBubbles`).
    const chip = hit.closest<HTMLElement>("[data-source-term]")
    if (!chip || !event.currentTarget.contains(chip)) event.stopPropagation()
    onRangeClick(hit.getAttribute("data-rule-id") ?? "", hit)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return
    const hit = onRangeClick && findingAt(event.target, event.currentTarget)
    if (!hit) return
    event.preventDefault()
    event.stopPropagation()
    onRangeClick(hit.getAttribute("data-rule-id") ?? "", hit)
  }

  return (
    <div
      data-ph-mask
      dangerouslySetInnerHTML={innerHtml}
      onClick={onRangeClick ? handleClick : undefined}
      onKeyDown={onRangeClick ? handleKeyDown : undefined}
    />
  )
}

/** Sanitized target-rich-text read surface shared by all editor layouts. */
export function TargetRichHtml({
  html,
  footnotePanelActive,
  footnoteNumberOffset = 0,
}: {
  html: string
  footnotePanelActive?: boolean
  footnoteNumberOffset?: number
}) {
  const safeHtml = useMemo(
    () => prepareReadOnlyRichTextHtml(html, {
      footnoteNumberOffset,
      showFootnoteTooltips: !footnotePanelActive,
    }),
    [footnoteNumberOffset, footnotePanelActive, html],
  )
  const innerHtml = useMemo(() => ({ __html: safeHtml }), [safeHtml])

  return (
    <div
      dangerouslySetInnerHTML={innerHtml}
    />
  )
}

export function TargetIdmlHtml({
  html,
  idmlStyleCatalog,
  idmlParagraphStyleId,
}: {
  html: string
  idmlStyleCatalog?: IdmlStyleCatalog
  idmlParagraphStyleId?: string
}) {
  const safeHtml = useMemo(
    () => prepareIdmlDisplayHtml(html, idmlStyleCatalog, idmlParagraphStyleId),
    [html, idmlParagraphStyleId, idmlStyleCatalog],
  )
  const innerHtml = useMemo(() => ({ __html: safeHtml }), [safeHtml])
  return (
    <div
      // Keep canonical slot identities in the read surface so a pointer click
      // can survive the subsequent ProseMirror remount.
      dangerouslySetInnerHTML={innerHtml}
    />
  )
}

/**
 * Lightweight plain/USFM reader for contexts that do not have the main
 * editor's terminology and violation decoration state available.
 */
export function EditorPlainReadText({
  text,
  emptyLabel,
  footnotePanelActive,
  footnoteNumberOffset = 0,
}: {
  text: string
  emptyLabel?: ReactNode
  footnotePanelActive?: boolean
  footnoteNumberOffset?: number
}) {
  const segments = useMemo(() => segmentUsfmForDisplay(text), [text])

  if (!text) return <>{emptyLabel}</>
  if (segments === null) return <span>{text}</span>

  let ordinal = footnoteNumberOffset
  const parts: ReactNode[] = []
  segments.forEach((segment, index) => {
    if (segment.kind === "break") {
      if (parts.length === 0) return
      parts.push(<br key={`br-${index}`} />)
      if (segment.blank) parts.push(<br key={`br2-${index}`} />)
      if (segment.indent > 0) {
        parts.push(
          <span
            key={`indent-${index}`}
            aria-hidden
            className="inline-block"
            style={{ width: `${segment.indent}em` }}
          />,
        )
      }
      return
    }
    if (segment.kind === "note") {
      ordinal += 1
      parts.push(
        <UsfmNoteChip
          key={`note-${index}`}
          note={segment}
          ordinal={ordinal}
          panelActive={footnotePanelActive}
        />,
      )
      return
    }
    parts.push(
      <UsfmMarkedText key={`text-${index}`} marks={segment.marks}>
        <span>{segment.text}</span>
      </UsfmMarkedText>,
    )
  })

  return <div>{parts}</div>
}
