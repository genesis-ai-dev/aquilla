// One-pass HTML5 unescape, matching Python's html.unescape (html.entities.html5).
// Repair comparison needs this, not src/lib/html-entities.ts: that decoder turns
// `&nbsp;` into an ASCII space, while html.unescape turns it into U+00A0.
// fullUnescape repeats the pass so `&amp;nbsp;` becomes U+00A0, as the Python helper did.

import { HTML5_ENTITIES, INVALID_CHARREFS, INVALID_CODEPOINTS } from "./html5-entities"

const CHARREF = /&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/g

function replaceCharref(body: string): string {
  if (body[0] === "#") {
    const hex = body[1] === "x" || body[1] === "X"
    const num = Number.parseInt(body.slice(hex ? 2 : 1).replace(/;+$/, ""), hex ? 16 : 10)
    const invalid = INVALID_CHARREFS[num]
    if (invalid !== undefined) return invalid
    if ((num >= 0xd800 && num <= 0xdfff) || num > 0x10ffff) return "\uFFFD"
    if (INVALID_CODEPOINTS.has(num)) return ""
    return String.fromCodePoint(num)
  }
  const exact = HTML5_ENTITIES[body]
  if (exact !== undefined) return exact
  for (let x = body.length - 1; x > 1; x--) {
    const prefix = HTML5_ENTITIES[body.slice(0, x)]
    if (prefix !== undefined) return prefix + body.slice(x)
  }
  return "&" + body
}

/** One Python html.unescape pass. */
export function unescapeHtml(s: string): string {
  if (!s || !s.includes("&")) return s
  return s.replace(CHARREF, (_m, body: string) => replaceCharref(body))
}

/** html.unescape repeatedly until stable, at most `maxPasses` (default 5). */
export function fullUnescape(s: string, maxPasses = 5): string {
  if (!s || !s.includes("&")) return s
  let cur = s
  for (let i = 0; i < maxPasses; i++) {
    const next = unescapeHtml(cur)
    if (next === cur) break
    cur = next
  }
  return cur
}
