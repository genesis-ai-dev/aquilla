import { scanXmlTags, startTagName } from "@/lib/parsers/xml-lite"
import { decodeHtmlEntities } from "@/lib/html-entities"

/** `h` is a highlight (`<mark>` in a line, `w:highlight` in Word). */
export type Mark = "b" | "i" | "u" | "s" | "sup" | "sub" | "code" | "h"
export interface Span {
  text: string
  marks: Set<Mark>
  /** AQU-2539 (Word export): this text is a line with no translation, written
   *  as its source: where it starts in the paragraph's line, or -1 when it is
   *  not found there. It keeps the source's own looks and characters. */
  fromLine?: number
  /** AQU-2552 (review r6): which line of a paragraph cut into several this
   *  text is (its place among the paragraph's lines); none between lines. */
  line?: number
}

export const TAG_TO_MARK: Record<string, Mark> = {
  b: "b", strong: "b", i: "i", em: "i", u: "u",
  s: "s", strike: "s", del: "s", sup: "sup", sub: "sub", code: "code", mark: "h",
}

const VOID_HTML_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"])
const FOOTNOTE_ATTR_RE = /\bdata-usfm-footnote\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i
const TAG_OPEN_RE = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>])/

function decodeHtmlText(input: string): string {
  if (!input || input.indexOf("&") === -1) return input
  return decodeHtmlEntities(input.replace(/&nbsp;/g, "\u00A0"))
}

/**
 * Find the closing `>` of an HTML tag starting at `start` (`<`), skipping over
 * `>` characters inside single- or double-quoted attribute values. Returns -1
 * if no closing `>` exists.
 */
function findHtmlTagEnd(html: string, start: number): number {
  let quote: '"' | "'" | null = null
  for (let i = start + 1; i < html.length; i++) {
    const ch = html[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ">") {
      return i
    }
  }
  return -1
}

interface ParsedHtmlTag {
  readonly end: number
  readonly isClose: boolean
  readonly tag: string
  readonly attrs: string
  readonly selfClosing: boolean
}

function parseHtmlTagAt(html: string, start: number): ParsedHtmlTag | null {
  const head = TAG_OPEN_RE.exec(html.slice(start))
  if (!head) return null
  const end = findHtmlTagEnd(html, start)
  if (end === -1) return null
  const isClose = head[1] === "/"
  const tag = head[2].toLowerCase()
  const rawRest = html.slice(start + head[0].length, end)
  const trimmedRest = rawRest.trimEnd()
  const slashClosed = !isClose && trimmedRest.endsWith("/")
  const attrs = slashClosed ? trimmedRest.slice(0, -1) : rawRest
  const selfClosing = slashClosed || VOID_HTML_TAGS.has(tag)
  return { end: end + 1, isClose, tag, attrs, selfClosing }
}

/**
 * Pure-JS HTML-to-spans parser for run building in Worker/Node/test runtimes
 * without `DOMParser`. Matches the DOM walk in `htmlToSpans`: inline mark tags,
 * `<br>`, block separators (`<p>`, `<div>`), HTML comments, and
 * `data-usfm-footnote` atoms (including quoted `>` inside attribute values).
 */
export function htmlToSpansLite(html: string): Span[] {
  if (!html || !html.trim()) return []
  const spans: Span[] = []
  const push = (text: string, marks: ReadonlySet<Mark>) => {
    if (text) spans.push({ text, marks: new Set(marks) })
  }
  const stack: Array<{ tag: string; mark?: Mark }> = []
  const activeMarks = (): Set<Mark> => {
    const out = new Set<Mark>()
    for (const entry of stack) {
      if (entry.mark) out.add(entry.mark)
    }
    return out
  }

  let blocks = 0
  let cursor = 0
  let scan = 0
  while (scan < html.length) {
    const lt = html.indexOf("<", scan)
    if (lt === -1) break

    // HTML comments (`<!-- ... -->`) are ignored, matching DOMParser.
    if (html.startsWith("<!--", lt)) {
      if (lt > cursor) {
        push(decodeHtmlText(html.slice(cursor, lt)), activeMarks())
      }
      const commentEnd = html.indexOf("-->", lt + 4)
      cursor = commentEnd === -1 ? html.length : commentEnd + 3
      scan = cursor
      continue
    }

    const parsed = parseHtmlTagAt(html, lt)
    if (!parsed) {
      scan = lt + 1
      continue
    }

    if (lt > cursor) {
      push(decodeHtmlText(html.slice(cursor, lt)), activeMarks())
    }
    cursor = parsed.end
    scan = cursor

    const { isClose, tag, attrs, selfClosing } = parsed
    if (isClose) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          stack.length = i
          break
        }
      }
      continue
    }

    const footnoteAttr = attrs ? FOOTNOTE_ATTR_RE.exec(attrs) : null
    if (footnoteAttr) {
      const rawNote = footnoteAttr[1] ?? footnoteAttr[2] ?? footnoteAttr[3] ?? ""
      push(decodeHtmlText(rawNote), new Set())
      if (!selfClosing) {
        let depth = 1
        let innerScan = cursor
        while (depth > 0 && innerScan < html.length) {
          const nextLt = html.indexOf("<", innerScan)
          if (nextLt === -1) {
            cursor = html.length
            break
          }
          if (html.startsWith("<!--", nextLt)) {
            const commentEnd = html.indexOf("-->", nextLt + 4)
            innerScan = commentEnd === -1 ? html.length : commentEnd + 3
            cursor = innerScan
            continue
          }
          const innerTag = parseHtmlTagAt(html, nextLt)
          if (!innerTag) {
            innerScan = nextLt + 1
            continue
          }
          innerScan = innerTag.end
          cursor = innerScan
          if (innerTag.tag === tag) {
            if (innerTag.isClose) depth--
            else if (!innerTag.selfClosing) depth++
          }
        }
        scan = cursor
      }
      continue
    }

    if (tag === "br") {
      push("\n", activeMarks())
      continue
    }
    if (tag === "p" || tag === "div") {
      if (blocks > 0) push("\n", new Set())
      blocks++
    }
    if (!selfClosing) {
      stack.push({ tag, mark: TAG_TO_MARK[tag] })
    }
  }
  if (cursor < html.length) {
    push(decodeHtmlText(html.slice(cursor)), activeMarks())
  }
  return spans.filter((s) => s.text.length > 0)
}

// Characters XML 1.0 cannot hold at all; one in a w:t makes the part unreadable.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const XML_INVALID_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g

export function escapeXml(s: string): string {
  return s
    .replace(XML_INVALID_RE, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

const MARK_TO_TAG: Partial<Record<Mark, string>> = {
  b: "<w:b/>", i: "<w:i/>", u: '<w:u w:val="single"/>', s: "<w:strike/>",
  sup: '<w:vertAlign w:val="superscript"/>', sub: '<w:vertAlign w:val="subscript"/>', // code → none
  h: '<w:highlight w:val="yellow"/>',
}

/** OOXML element name behind each inline mark (`code` has no run property). */
const MARK_TO_ELEMENT: Partial<Record<Mark, string>> = {
  b: "b", i: "i", u: "u", s: "strike", sup: "vertAlign", sub: "vertAlign", h: "highlight",
}

/** The marks a run can carry, in the order their toggles are written. */
const RUN_MARKS: Mark[] = ["b", "i", "u", "s", "sup", "sub", "h"]

/**
 * String-based run builder: returns clean OOXML run markup with NO xmlns pollution.
 */
export function spansToRunXml(spans: Span[], baseRprXml: string | null): string {
  return spans.map((span) => textRunXml(span.text, rPrWithMarks(baseRprXml, span.marks))).join("")
}

/**
 * The `<w:rPr>` for a stretch of translation: the base run look with the
 * stretch's marks switched on. Returns "" when there is nothing to write.
 */
export function rPrWithMarks(baseRprXml: string | null, marks: ReadonlySet<Mark>, highlightXml?: string): string {
  const applied = RUN_MARKS.filter((m) => marks.has(m))
  const elementOf = (m: Mark) =>
    m === "h" && highlightXml ? (/^<w:shd\b/.test(highlightXml) ? "shd" : "highlight") : (MARK_TO_ELEMENT[m] as string)
  const tagOf = (m: Mark) => (m === "h" && highlightXml ? highlightXml : (MARK_TO_TAG[m] as string))
  if (!baseRprXml) {
    if (applied.length === 0) return ""
    let rPr = "<w:rPr></w:rPr>"
    for (const m of applied) rPr = setRprChild(rPr, elementOf(m), tagOf(m))
    return rPr
  }
  let rPr = baseRprXml
  for (const m of applied) rPr = setRprChild(rPr, elementOf(m), tagOf(m))
  return /<w:rPr\b[^>]*\/>$/.test(rPr.trim()) ? "<w:rPr></w:rPr>" : rPr
}

/** ECMA-376 order of `w:rPr` children (CT_RPr). */
const RPR_ORDER = [
  "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike",
  "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden",
  "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect",
  "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout",
  "specVanish", "oMath", "rPrChange",
]

export function setRprChild(rPrXml: string, name: string, elementXml: string | null): string {
  let rPr = rPrXml.trim()
  const selfClosed = /^<w:rPr\b[^>]*\/>$/.exec(rPr)
  if (selfClosed) rPr = `${rPr.slice(0, -2)}></w:rPr>`
  const openEnd = rPr.indexOf(">") + 1
  const closeStart = rPr.lastIndexOf("</w:rPr>")
  if (openEnd <= 0 || closeStart < openEnd) return rPrXml
  const inner = rPr.slice(openEnd, closeStart)
  const children: { name: string; start: number; end: number }[] = []
  let depth = 0
  let current: { name: string; start: number } | null = null
  scanXmlTags(inner, {
    open(body, start, end, selfClosing) {
      if (depth === 0) {
        const local = startTagName(body).replace(/^w:/, "")
        if (selfClosing) children.push({ name: local, start, end })
        else current = { name: local, start }
      }
      if (!selfClosing) depth++
    },
    close(_name, _start, end) {
      depth--
      if (depth === 0 && current) {
        children.push({ ...current, end })
        current = null
      }
    },
  })
  const rank = (local: string) => {
    const i = RPR_ORDER.indexOf(local)
    return i === -1 ? RPR_ORDER.length : i
  }
  let out = ""
  let cursor = 0
  let placed = elementXml === null
  for (const child of children) {
    if (!placed && rank(child.name) > rank(name)) {
      out += inner.slice(cursor, child.start) + elementXml
      cursor = child.start
      placed = true
    }
    if (child.name === name) {
      out += inner.slice(cursor, child.start)
      cursor = child.end
    }
  }
  out += inner.slice(cursor)
  if (!placed) out += elementXml
  return rPr.slice(0, openEnd) + out + "</w:rPr>"
}

export function rPrWithLanguage(rPrXml: string, lang: string): string {
  const code = lang.replace(/_/g, "-").replace(/[^A-Za-z0-9-]/g, "")
  if (!code) return rPrXml
  const existing = rPrXml ? directRprChild(rPrXml, "lang") : null
  const el = existing && /^<w:lang\b[^>]*\/>$/.test(existing) ? existing : null
  const next = el
    ? /\sw:val="[^"]*"/.test(el)
      ? el.replace(/\sw:val="[^"]*"/, ` w:val="${code}"`)
      : el.replace(/^<w:lang\b/, `<w:lang w:val="${code}"`)
    : `<w:lang w:val="${code}"/>`
  return setRprChild(rPrXml || "<w:rPr></w:rPr>", "lang", next)
}

export function directRprChild(rPrXml: string, name: string): string | null {
  const rPr = rPrXml.trim()
  const openEnd = rPr.indexOf(">") + 1
  const closeStart = rPr.lastIndexOf("</w:rPr>")
  if (openEnd <= 0 || closeStart < openEnd) return null
  const inner = rPr.slice(openEnd, closeStart)
  let depth = 0
  let found: string | null = null
  let start = -1
  scanXmlTags(inner, {
    open(body, at, end, selfClosing) {
      if (depth === 0 && found === null && startTagName(body) === `w:${name}`) {
        if (selfClosing) found = inner.slice(at, end)
        else start = at
      }
      if (!selfClosing) depth++
    },
    close(_tag, _at, end) {
      depth--
      if (depth === 0 && start !== -1 && found === null) {
        found = inner.slice(start, end)
        start = -1
      }
    },
  })
  return found
}

export function textRunXml(text: string, rPrXml: string): string {
  let inner = ""
  for (const part of text.split(/(\t|\r\n|\n|\r|\u2011|\u00AD)/)) {
    if (part === "") continue
    if (part === "\t") inner += "<w:tab/>"
    else if (part === "\n" || part === "\r" || part === "\r\n") inner += "<w:br/>"
    else if (part === "\u2011") inner += "<w:noBreakHyphen/>"
    else if (part === "\u00AD") inner += "<w:softHyphen/>"
    else {
      const escaped = escapeXml(part)
      if (escaped) inner += `<w:t xml:space="preserve">${escaped}</w:t>`
    }
  }
  return inner ? `<w:r>${rPrXml}${inner}</w:r>` : ""
}
