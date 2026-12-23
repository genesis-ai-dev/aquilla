// Turns a page's drawing list into SVG markup.
//
// SVG, not HTML: a `<text>` is placed by its baseline, which is what the
// composer computed, and it takes a transform, which is how a face set at 92%
// of its width is drawn. Every run is put at its own x, so a small difference
// between how a word was measured and how it is drawn cannot build up along
// a line.
//
// Everything that comes from the package (text, colours, path data, names) is
// escaped here. The markup is only ever assigned inside the preview frame,
// which runs no scripts.

import type { DisplayFormat, DisplayLine, DisplayOp, DisplayPage } from "./display"
import { faceCss, faceStyle } from "./fonts"

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

/** Numbers as short as they can be without moving anything a reader could see. */
function n(value: number): string {
  return String(Math.round(value * 1000) / 1000)
}

/** The CSS rule for one format: `.f<id>`. Lengths are in points, the page's own unit. */
export function formatRule(format: DisplayFormat): string {
  const decoration = [format.underline ? "underline" : "", format.strike ? "line-through" : ""].filter(Boolean).join(" ")
  // InDesign paints a character's outline behind its fill, so the letter keeps its shape and
  // only the outer half of the outline shows: a title outlined in the paper's colour clears
  // the rule drawn through it.
  const outline = format.stroke && format.strokeWidth
    ? `;stroke:${escape(format.stroke)};stroke-width:${n(format.strokeWidth)}px;paint-order:stroke`
    : ""
  return `.f${format.id}{${faceStyle(faceCss(format), format.ligatures)};font-size:${n(format.size)}px;`
    + `fill:${escape(format.color || "none")}${outline}${decoration ? `;text-decoration:${decoration}` : ""}}`
}

function line(op: DisplayLine, formats: ReadonlyMap<number, DisplayFormat>): string {
  let runs = ""
  for (const run of op.runs) {
    const format = formats.get(run.format)
    if (!format) continue
    const scale = format.horizontalScale * (run.elastic ? op.glyphScale : 1)
    // Spacing is given as it should appear; the transform will stretch it, so it is written unstretched.
    const letter = (format.tracking + (run.elastic ? op.letterSpacing : 0)) / scale
    const word = run.wordSpacing / scale
    const style = `${Math.abs(letter) > 0.0005 ? `letter-spacing:${n(letter)}px;` : ""}`
      + `${Math.abs(word) > 0.0005 ? `word-spacing:${n(word)}px` : ""}`
    const transform = `translate(${n(run.x)} ${n(op.y - format.shift)})`
      + `${Math.abs(scale - 1) > 0.0005 ? ` scale(${n(scale)} 1)` : ""}`
      + `${format.skew ? ` skewX(${n(-format.skew)})` : ""}`
    runs += `<text class="f${format.id}" transform="${transform}"${style ? ` style="${style}"` : ""}>${escape(run.text)}</text>`
  }
  const box = `<rect class="hl" x="${n(op.left)}" y="${n(op.y - op.height * 0.78)}" `
    + `width="${n(Math.max(0, op.right - op.left))}" height="${n(op.height)}"/>`
  return `<g class="ln"${op.key ? ` data-k="${escape(op.key)}" data-s="${op.slot}" data-e="${op.lastSlot}"` : ""}>${box}${runs}</g>`
}

function paint(fill: string | undefined, stroke: string | undefined, strokeWidth: number | undefined): string {
  return ` fill="${escape(fill ?? "none")}"`
    + (stroke ? ` stroke="${escape(stroke)}" stroke-width="${n(strokeWidth ?? 1)}"` : "")
}

function shape(op: Exclude<DisplayOp, DisplayLine>): string {
  switch (op.op) {
    case "path":
      return `<path d="${escape(op.d)}"${paint(op.fill, op.stroke, op.strokeWidth)}`
        + `${op.dx || op.dy ? ` transform="translate(${n(op.dx)} ${n(op.dy)})"` : ""}/>`
    case "rect":
      return `<rect x="${n(op.x)}" y="${n(op.y)}" width="${n(op.width)}" height="${n(op.height)}" fill="${escape(op.fill)}"/>`
    case "rule":
      return `<line x1="${n(op.x1)}" x2="${n(op.x2)}" y1="${n(op.y)}" y2="${n(op.y)}" `
        + `stroke="${escape(op.color)}" stroke-width="${n(op.weight)}"/>`
    case "image": {
      const box = `x="${n(op.x)}" y="${n(op.y)}" width="${n(op.width)}" height="${n(op.height)}"`
      if (op.href?.startsWith("data:image/")) {
        return `<image ${box} preserveAspectRatio="none" href="${escape(op.href)}"/>`
      }
      // A picture the package only links to: the box it goes in, crossed, with its file name.
      const right = op.x + op.width
      const bottom = op.y + op.height
      return `<g class="ph"><rect ${box}/>`
        + `<path d="M${n(op.x)} ${n(op.y)}L${n(right)} ${n(bottom)}M${n(right)} ${n(op.y)}L${n(op.x)} ${n(bottom)}"/>`
        + `<text x="${n(op.x + 3)}" y="${n(op.y + 9)}">${escape(op.name)}</text></g>`
    }
  }
}

/** The inside of a page's `<svg>`. Runs whose format is not known yet are left out. */
export function pageMarkup(page: DisplayPage, formats: ReadonlyMap<number, DisplayFormat>): string {
  let markup = ""
  for (const op of page.ops) markup += op.op === "line" ? line(op, formats) : shape(op)
  return markup
}

/** Format ids a page's text uses. */
export function pageFormats(page: DisplayPage): Set<number> {
  const used = new Set<number>()
  for (const op of page.ops) {
    if (op.op === "line") for (const run of op.runs) used.add(run.format)
  }
  return used
}
