import { decodeHtmlEntities } from "@/lib/html-entities"

export function idmlEditableSlotText(
  slots: readonly string[],
  editableSlotIndexes: readonly number[],
): string {
  return editableSlotIndexes.map((index) => slots[index] ?? "").join("")
}

export function idmlPlainMatchesTranslation(actual: string, expected: string): boolean {
  return actual.replace(/\n+$/g, "") === expected.replace(/\n+$/g, "")
}

export function chooseIdmlHtmlMatchingTranslation(
  currentHtml: string,
  reflowedHtml: string,
  currentText: string,
  reflowedText: string,
  translation: string,
): string {
  if (idmlPlainMatchesTranslation(reflowedText, translation)) return reflowedHtml
  if (idmlPlainMatchesTranslation(currentText, translation)) return currentHtml
  return reflowedHtml
}

export function idmlTargetHoldsTranslationLite(html: string | undefined): boolean {
  if (!html?.trim()) return false
  const withoutLocked = html.replace(
    /<span\b[^>]*\bcontenteditable="false"[^>]*>[\s\S]*?<\/span>/gi,
    "",
  )
  if (/<br\b/i.test(withoutLocked)) return true
  return withoutLocked.replace(/<[^>]+>/g, "").replace(/\u200b/g, "").trim().length > 0
}

export interface ProtectedIdmlSlotMatch {
  readonly index: number
  readonly characterStyle?: string
  readonly text: string
  readonly contentStart: number
  readonly contentEnd: number
}

const SLOT_INDEX_ATTR_RE = /\bdata-idml-slot\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+)(?=[\s/>]|$))/i
const SLOT_STYLE_ATTR_RE = /\bdata-idml-character-style\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i
const TAG_HEAD_RE = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>])/

function findTagClose(html: string, start: number): number {
  let quote: '"' | "'" | null = null
  for (let i = start + 1; i < html.length; i++) {
    const ch = html[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === ">") return i
  }
  return -1
}

function decodeHtmlValue(input: string): string {
  if (!input || !input.includes("&")) return input
  return decodeHtmlEntities(input.replace(/&nbsp;/g, "\u00A0"))
}

function slotInnerText(innerHtml: string): string {
  if (!innerHtml) return ""
  let out = ""
  let cursor = 0
  let scan = 0
  while (scan < innerHtml.length) {
    const lt = innerHtml.indexOf("<", scan)
    if (lt === -1) break
    if (innerHtml.startsWith("<!--", lt)) {
      if (lt > cursor) out += decodeHtmlValue(innerHtml.slice(cursor, lt))
      const commentEnd = innerHtml.indexOf("-->", lt + 4)
      cursor = commentEnd === -1 ? innerHtml.length : commentEnd + 3
      scan = cursor
      continue
    }
    const head = TAG_HEAD_RE.exec(innerHtml.slice(lt))
    if (!head) {
      scan = lt + 1
      continue
    }
    const gt = findTagClose(innerHtml, lt)
    if (gt === -1) break
    if (lt > cursor) out += decodeHtmlValue(innerHtml.slice(cursor, lt))
    if (head[1] !== "/" && head[2].toLowerCase() === "br") {
      out += "\n"
    }
    cursor = gt + 1
    scan = cursor
  }
  if (cursor < innerHtml.length) {
    out += decodeHtmlValue(innerHtml.slice(cursor))
  }
  return out
}

function escapeSlotTextToHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>")
}

/**
 * True when `html` consists of a single top-level `<p ...>...</p>` element
 * (ignoring leading/trailing whitespace and HTML comments). Mirrors the
 * `paragraph instanceof HTMLParagraphElement && container.children.length === 1`
 * check in browser DOM normalizers without needing `document`.
 */
export function isSingleProtectedParagraph(html: string): boolean {
  let cursor = 0
  const skipTrivia = () => {
    while (cursor < html.length) {
      if (/\s/.test(html[cursor])) {
        cursor++
        continue
      }
      if (html.startsWith("<!--", cursor)) {
        const end = html.indexOf("-->", cursor + 4)
        cursor = end === -1 ? html.length : end + 3
        continue
      }
      break
    }
  }
  skipTrivia()
  const openHead = TAG_HEAD_RE.exec(html.slice(cursor))
  if (!openHead || openHead[1] === "/" || openHead[2].toLowerCase() !== "p") return false
  const openGt = findTagClose(html, cursor)
  if (openGt === -1) return false
  if (html.slice(cursor + openHead[0].length, openGt).trimEnd().endsWith("/")) return false

  let depth = 1
  let scan = openGt + 1
  while (scan < html.length && depth > 0) {
    const lt = html.indexOf("<", scan)
    if (lt === -1) return false
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4)
      scan = end === -1 ? html.length : end + 3
      continue
    }
    const head = TAG_HEAD_RE.exec(html.slice(lt))
    if (!head) {
      scan = lt + 1
      continue
    }
    const gt = findTagClose(html, lt)
    if (gt === -1) return false
    const tag = head[2].toLowerCase()
    const isClose = head[1] === "/"
    const selfClosed = !isClose && html.slice(lt + head[0].length, gt).trimEnd().endsWith("/")
    if (tag === "p") {
      if (isClose) depth--
      else if (!selfClosed) depth++
    }
    scan = gt + 1
  }
  if (depth !== 0) return false
  cursor = scan
  skipTrivia()
  return cursor === html.length
}

/**
 * DOM-free reader for `<span data-idml-slot="N" ...>...</span>` entries in
 * protected IDML HTML. Safe in browsers, Node, and Cloudflare Workers, and
 * never parses HTML into a live DOM.
 */
export function readProtectedIdmlSlots(html: string): Map<number, ProtectedIdmlSlotMatch> {
  const slots = new Map<number, ProtectedIdmlSlotMatch>()
  if (!html) return slots
  let scan = 0
  while (scan < html.length) {
    const lt = html.indexOf("<", scan)
    if (lt === -1) break
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4)
      scan = end === -1 ? html.length : end + 3
      continue
    }
    const head = TAG_HEAD_RE.exec(html.slice(lt))
    if (!head) {
      scan = lt + 1
      continue
    }
    const gt = findTagClose(html, lt)
    if (gt === -1) break
    const isClose = head[1] === "/"
    const tag = head[2].toLowerCase()
    const rawAttrs = html.slice(lt + head[0].length, gt)
    const selfClosed = !isClose && rawAttrs.trimEnd().endsWith("/")
    scan = gt + 1
    if (isClose || selfClosed || tag !== "span") continue

    const idxMatch = SLOT_INDEX_ATTR_RE.exec(rawAttrs)
    if (!idxMatch) continue
    const index = Number(idxMatch[1] ?? idxMatch[2] ?? idxMatch[3])
    const styleMatch = SLOT_STYLE_ATTR_RE.exec(rawAttrs)
    const rawStyle = styleMatch ? (styleMatch[1] ?? styleMatch[2] ?? styleMatch[3]) : undefined
    const characterStyle = rawStyle !== undefined ? decodeHtmlValue(rawStyle) : undefined

    const contentStart = gt + 1
    let depth = 1
    let innerScan = contentStart
    let contentEnd = -1
    while (innerScan < html.length && depth > 0) {
      const nextLt = html.indexOf("<", innerScan)
      if (nextLt === -1) break
      if (html.startsWith("<!--", nextLt)) {
        const end = html.indexOf("-->", nextLt + 4)
        innerScan = end === -1 ? html.length : end + 3
        continue
      }
      const innerHead = TAG_HEAD_RE.exec(html.slice(nextLt))
      if (!innerHead) {
        innerScan = nextLt + 1
        continue
      }
      const innerGt = findTagClose(html, nextLt)
      if (innerGt === -1) break
      const innerTag = innerHead[2].toLowerCase()
      const innerClose = innerHead[1] === "/"
      const innerSelfClosed = !innerClose && html.slice(nextLt + innerHead[0].length, innerGt).trimEnd().endsWith("/")
      if (innerTag === "span") {
        if (innerClose) {
          depth--
          if (depth === 0) {
            contentEnd = nextLt
            innerScan = innerGt + 1
            break
          }
        } else if (!innerSelfClosed) {
          depth++
        }
      }
      innerScan = innerGt + 1
    }
    if (contentEnd === -1) continue
    scan = innerScan
    if (!slots.has(index)) {
      slots.set(index, {
        index,
        characterStyle,
        text: slotInnerText(html.slice(contentStart, contentEnd)),
        contentStart,
        contentEnd,
      })
    }
  }
  return slots
}

/**
 * Rewrite only the text inside the given `data-idml-slot` spans of a single
 * protected `<p>...</p>`, preserving every outer tag, attribute, and locked
 * token verbatim.
 */
export function replaceProtectedIdmlSlotTexts(
  html: string,
  replacements: ReadonlyMap<number, string>,
): string {
  if (replacements.size === 0 || !isSingleProtectedParagraph(html)) return html
  const slots = readProtectedIdmlSlots(html)
  const edits: Array<{ start: number; end: number; replacement: string }> = []
  for (const [index, nextText] of replacements) {
    const slot = slots.get(index)
    if (!slot) continue
    edits.push({
      start: slot.contentStart,
      end: slot.contentEnd,
      replacement: escapeSlotTextToHtml(nextText),
    })
  }
  if (edits.length === 0) return html
  edits.sort((a, b) => a.start - b.start)
  let out = ""
  let cursor = 0
  for (const edit of edits) {
    out += html.slice(cursor, edit.start) + edit.replacement
    cursor = edit.end
  }
  out += html.slice(cursor)
  return out
}
