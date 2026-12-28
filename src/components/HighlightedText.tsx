import { Fragment, useMemo, type ReactNode } from "react"
import { HEALTH_SPAN_CLASS } from "@/lib/completion/draft-health-spans"
import {
  buildDisplayChunks, rangeSpanClass,
  type DisplayChunk, type HealthDisplaySpan, type RangeHighlight,
} from "@/lib/richtext/rule-ranges"

// AQU-1757: the range model and its underline classes live in
// lib/richtext/rule-ranges so the rich-text source path draws identically.
// The #946 health wash rides the same chunking, so its type lives there too.
export type { HealthDisplaySpan, RangeHighlight }

export const EXAMPLE_COLORS = [
  "#3b82f6", "#f97316", "#22c55e", "#a855f7",
  "#14b8a6", "#f43f5e", "#eab308", "#6366f1",
]

export interface TokenHighlight {
  token: string
  colorIndex: number
}

interface HighlightedTextProps {
  text: string
  /** Token-level evidence highlights (examples). Rendered only when
   *  `showEvidence` is true. */
  highlights?: TokenHighlight[]
  /** Byte-range violation highlights. Always rendered. */
  ranges?: RangeHighlight[]
  /** Display-only AI-draft provenance wash (#946). Layers under violations. */
  healthSpans?: HealthDisplaySpan[]
  showEvidence?: boolean
  /** Called with the rule id and the span element itself, so callers can
   *  anchor popovers to the violation glyph. Matches `TranslatedEditor.onRuleClick`. */
  onRangeClick?: (ruleId: string, anchor: HTMLElement, matchHash?: string) => void
  /** Set when an ancestor also acts on a click on this text — the source
   *  column's term-lookup trigger. The click then goes on to that ancestor
   *  after the finding has taken it, instead of stopping here. */
  rangeClickBubbles?: boolean
}

export function HighlightedText({
  text, highlights = [], ranges = [],
  healthSpans = [],
  showEvidence = false, onRangeClick, rangeClickBubbles = false,
}: HighlightedTextProps) {
  const highlightMap = useMemo(() => {
    const map = new Map<string, number>()
    for (const h of highlights) map.set(h.token.toLowerCase(), h.colorIndex)
    return map
  }, [highlights])

  const chunks = useMemo(
    () => buildDisplayChunks(text, ranges, healthSpans),
    [healthSpans, ranges, text],
  )
  const hasRanges = chunks.some((chunk) => chunk.ranges.length > 0)
  const hasHealth = chunks.some((chunk) => chunk.health)

  if (highlights.length === 0 && !hasRanges && !hasHealth) return <span>{text}</span>

  // A health wash is one element even where violation boundaries split the
  // text inside it, so the wash stays continuous under the stacked underlines.
  const groups: Array<{ health?: HealthDisplaySpan; chunks: DisplayChunk[] }> = []
  for (const chunk of chunks) {
    const prev = groups[groups.length - 1]
    if (prev && prev.health === chunk.health) prev.chunks.push(chunk)
    else groups.push({ health: chunk.health, chunks: [chunk] })
  }

  return (
    <span>
      {/* AQU-2655: the wash and the finding stack are drawn by plain calls,
          not components — they hold no state, and one of each per chunk of
          every highlighted term was a component render per chunk per row. */}
      {groups.map((group, i) => healthSpanWrap(
        i,
        group.health,
        group.chunks.map((chunk) => {
          if (chunk.ranges.length > 0) {
            return <Fragment key={chunk.start}>{rangeStack(chunk, onRangeClick, rangeClickBubbles)}</Fragment>
          }
          if (showEvidence && highlights.length > 0) {
            return <EvidenceTokens key={chunk.start} text={chunk.text} highlightMap={highlightMap} />
          }
          return <span key={chunk.start}>{chunk.text}</span>
        }),
      ))}
    </span>
  )
}

/** Nests one span per finding over the same characters, most severe innermost.
 *  A click is owned by the innermost span under the pointer, so the most
 *  severe finding wins a fully shared span while a partially overlapping one
 *  stays clickable on the characters only it covers. */
function rangeStack(
  chunk: DisplayChunk,
  onRangeClick: HighlightedTextProps["onRangeClick"],
  bubbles: boolean,
): ReactNode {
  let node: ReactNode = chunk.text
  for (let depth = 0; depth < chunk.ranges.length; depth++) {
    const range = chunk.ranges[chunk.ranges.length - 1 - depth]
    node = (
      <span
        role={onRangeClick ? "button" : undefined}
        tabIndex={onRangeClick ? 0 : undefined}
        onClick={onRangeClick ? (e) => {
          // A stacked finding sits inside another blot, and a blot can sit
          // inside something else that takes clicks (the target read
          // surface enters edit on one). The innermost span owns the click.
          // The one exception is the source column's term-lookup trigger:
          // there the click must also reach the trigger, or a term that
          // carries a finding could never be looked up with the mouse —
          // the rule card says a rendering is missing, the lookup is what
          // says which. The card is a corner toast (AQU-1634), so the two
          // do not land on top of each other. The outer blots of a stack
          // still stand down, so one click opens one card.
          if (bubbles) {
            if ((e.target as Element).closest("[data-rule-id]") !== e.currentTarget) return
          } else {
            e.stopPropagation()
          }
          onRangeClick(range.ruleId, e.currentTarget, range.matchHash)
        } : undefined}
        className={rangeSpanClass(range, depth)}
        data-rule-id={range.ruleId}
      >
        {node}
      </span>
    )
  }
  return node
}

function healthSpanWrap(key: number, span: HealthDisplaySpan | undefined, children: ReactNode): ReactNode {
  if (!span) return <Fragment key={key}>{children}</Fragment>
  return (
    <span
      key={key}
      data-health-span={span.kind}
      title={span.title}
      className={HEALTH_SPAN_CLASS[span.kind]}
    >
      {children}
    </span>
  )
}

function EvidenceTokens({ text, highlightMap }: { text: string; highlightMap: Map<string, number> }) {
  const parts = text.split(/(\s+)/)
  return (
    <>
      {parts.map((part, i) => {
        if (/^\s+$/.test(part)) return <span key={i}>{part}</span>
        // Unicode-aware: \w is ASCII-only and stripped accented/non-Latin
        // letters ("más" → "ms", "θεός" → ""), so highlights never matched
        // outside plain English. \p{M} keeps combining marks (niqqud etc.)
        // so the token matches what tokenizeText produces.
        const token = part.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "")
        const colorIdx = highlightMap.get(token)
        if (colorIdx !== undefined) {
          const color = EXAMPLE_COLORS[colorIdx % EXAMPLE_COLORS.length]
          return (
            <span
              key={i}
              style={{
                backgroundImage: `linear-gradient(to right, transparent, ${color}80 20%, ${color}80 80%, transparent)`,
                backgroundRepeat: "no-repeat",
                backgroundSize: "100% 2px",
                backgroundPosition: "0 100%",
                paddingBottom: "1px",
              }}
            >
              {part}
            </span>
          )
        }
        return <span key={i}>{part}</span>
      })}
    </>
  )
}

export function buildHighlightsFromExamples(
  examples: { matchedTokens: string[] }[],
  globalColorOffset = 0
): TokenHighlight[] {
  const highlights: TokenHighlight[] = []
  const seen = new Set<string>()
  for (let i = 0; i < examples.length; i++) {
    const colorIndex = (i + globalColorOffset) % EXAMPLE_COLORS.length
    for (const token of examples[i].matchedTokens) {
      const lower = token.toLowerCase()
      if (!seen.has(lower)) { seen.add(lower); highlights.push({ token: lower, colorIndex }) }
    }
  }
  return highlights
}
