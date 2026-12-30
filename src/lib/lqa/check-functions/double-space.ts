import type { InfractionSpan } from "@/lib/parsers/types"

export const MESSAGE = "Extra whitespace in translation"

const DOUBLE_SPACE_RE = / {2,}/g
const LEADING_RE = /^\s+/
const TRAILING_RE = /\s+$/

function findAll(text: string): { start: number; end: number; matchedText: string }[] {
  const out: { start: number; end: number; matchedText: string }[] = []
  for (const m of text.matchAll(DOUBLE_SPACE_RE)) {
    if (m.index === undefined) continue
    out.push({ start: m.index, end: m.index + m[0].length, matchedText: m[0] })
  }
  const lead = text.match(LEADING_RE)
  if (lead) out.unshift({ start: 0, end: lead[0].length, matchedText: lead[0] })
  const trail = text.match(TRAILING_RE)
  if (trail) {
    const start = text.length - trail[0].length
    out.push({ start, end: text.length, matchedText: trail[0] })
  }
  return out
}

/**
 * An IDML forced line break is stored as a trailing `\n` on the translation
 * and omitted from the source plain text. That newline is the break, not
 * extra whitespace the translator typed.
 *
 * So is one with no break in the markup at all: a repetition fill copied it
 * from a paragraph that had one, and the repair took the break back out of the
 * HTML without editing the translation. A newline the translator did type is a
 * `<br>` in the markup and is still reported.
 */
export function withoutIdmlBreakNewlines(text: string, html: string | undefined): string {
  if (!html || !text.endsWith("\n")) return text
  const breakIsProtected = html.includes('data-idml-token-kind="br"')
  const breakIsGone = html.includes('data-idml-protected="slot"') && !/<br\b/i.test(html)
  if (!breakIsProtected && !breakIsGone) return text
  return text.replace(/\n+$/g, "")
}

export function runCheck(source: string, target: string): InfractionSpan[] | null {
  const targetHits = findAll(target)
  if (targetHits.length === 0) return null

  const sourceWidths = findAll(source).map((h) => h.matchedText.length).sort()
  const targetWidths = targetHits.map((h) => h.matchedText.length).sort()
  if (sourceWidths.length === targetWidths.length
      && sourceWidths.every((w, i) => w === targetWidths[i])) {
    return null
  }

  return targetHits.map((h) => ({
    side: "target" as const,
    start: h.start,
    end: h.end,
    matchedText: h.matchedText,
  }))
}
