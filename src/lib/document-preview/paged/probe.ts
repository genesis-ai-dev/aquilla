// Measures text for the composer, in the document the pages are drawn in.
//
// The composer runs in a worker and a worker has no fonts. The preview frame
// does, and it is the thing that will draw the text, so its answer is the one
// that makes a line end where the composer decided it would. Words are set as
// SVG text, the same way the pages draw them, a few thousand to a batch so the
// browser lays each batch out once.

import type { MeasureAnswer, MeasureAsk, MeasureFn } from "./engine"
import { canvasFont, faceCss, faceStyle, type FaceCss } from "./fonts"
import type { PagedFace } from "./formats"
import { DEFAULT_FACE_METRICS, type FaceMetrics } from "./measure"

const SVG = "http://www.w3.org/2000/svg"
/** Text is measured at this size and divided back: large enough that rounding does not show. */
const REFERENCE = 100
const BATCH = 4000

/** Shared by measuring and drawing: without these, small type is fitted to the pixel grid and widths stop scaling. */
export const TEXT_RENDERING = "text-rendering:geometricPrecision;font-kerning:normal"
/**
 * Goes on each `<text>` itself, for measuring and for drawing. The browser's own
 * sheet resets white space on SVG text, so setting it on a parent does nothing:
 * a space then measures as zero wide, and a word loses the space after it.
 */
export const TEXT_SPACING = "white-space:pre"

function pause(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function measureBatch(doc: Document, style: string, texts: readonly string[], from: number, to: number, into: Float64Array): void {
  const svg = doc.createElementNS(SVG, "svg")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("style", "position:absolute;left:0;top:0;width:0;height:0;overflow:hidden;visibility:hidden")
  const group = doc.createElementNS(SVG, "g")
  group.setAttribute("style", `${style};font-size:${REFERENCE}px;${TEXT_RENDERING}`)
  const nodes: SVGTextElement[] = []
  for (let index = from; index < to; index += 1) {
    const node = doc.createElementNS(SVG, "text")
    node.setAttribute("style", TEXT_SPACING)
    node.textContent = texts[index]!
    group.appendChild(node)
    nodes.push(node)
  }
  svg.appendChild(group)
  doc.body.appendChild(svg)
  try {
    for (let index = from; index < to; index += 1) {
      into[index] = nodes[index - from]!.getComputedTextLength() / REFERENCE
    }
  } finally {
    svg.remove()
  }
}

function context(doc: Document): CanvasRenderingContext2D | null {
  return doc.createElement("canvas").getContext("2d")
}

function faceMetrics(doc: Document, css: FaceCss): FaceMetrics {
  const canvas = context(doc)
  if (!canvas) return DEFAULT_FACE_METRICS
  canvas.font = canvasFont(css, REFERENCE)
  const rise = (text: string): number => canvas.measureText(text).actualBoundingBoxAscent / REFERENCE
  const ascent = rise("d")
  const descent = canvas.measureText("p").actualBoundingBoxDescent / REFERENCE
  const capHeight = rise("H")
  const xHeight = rise("x")
  // A symbol font has no such letters; a number that is not a height is worse than the default.
  const usable = (value: number): boolean => Number.isFinite(value) && value > 0
  return {
    ascent: usable(ascent) ? ascent : DEFAULT_FACE_METRICS.ascent,
    descent: usable(descent) ? descent : DEFAULT_FACE_METRICS.descent,
    capHeight: usable(capHeight) ? capHeight : DEFAULT_FACE_METRICS.capHeight,
    xHeight: usable(xHeight) ? xHeight : DEFAULT_FACE_METRICS.xHeight,
  }
}

/**
 * Whether the document can set text in this family: a font added to it, or one
 * installed on the machine. A family nothing knows is drawn in the generic
 * fallback, so it measures the same as the fallback alone against two
 * different fallbacks.
 */
export function familyAvailable(doc: Document, family: string): boolean {
  const canvas = context(doc)
  if (!canvas) return false
  const sample = "mmmmmmmmmmlliWQ@0"
  const quoted = `"${family.replace(/["\\]/g, "\\$&")}"`
  return ["monospace", "serif"].some((generic) => {
    canvas.font = `72px ${generic}`
    const plain = canvas.measureText(sample).width
    canvas.font = `72px ${quoted}, ${generic}`
    return canvas.measureText(sample).width !== plain
  })
}

export interface FrameProbe {
  readonly measure: MeasureFn
  /** Every face the composer has asked about, by id. */
  readonly faces: ReadonlyMap<number, PagedFace>
}

/** The measurer for one preview frame. Faces are told once and remembered by id. */
export function createFrameProbe(doc: Document): FrameProbe {
  const faces = new Map<number, PagedFace>()
  const measure = async (ask: MeasureAsk): Promise<MeasureAnswer> => {
    for (const face of ask.faces) faces.set(face.id, face)
    const widths: Float64Array[] = []
    let batched = 0
    for (const request of ask.requests) {
      const face = faces.get(request.face)
      const into = new Float64Array(request.texts.length)
      widths.push(into)
      if (!face) continue
      const style = faceStyle(faceCss(face), face.ligatures)
      for (let from = 0; from < request.texts.length; from += BATCH) {
        // Let the page breathe between batches: a book is tens of thousands of words.
        if (batched > 0) await pause()
        batched += 1
        measureBatch(doc, style, request.texts, from, Math.min(request.texts.length, from + BATCH), into)
      }
    }
    const metrics = ask.metrics.map((id) => {
      const face = faces.get(id)
      return face ? faceMetrics(doc, faceCss(face)) : DEFAULT_FACE_METRICS
    })
    return { widths, metrics }
  }
  return { measure, faces }
}
