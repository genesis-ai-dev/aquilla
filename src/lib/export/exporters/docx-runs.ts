import {
  htmlToSpansLite,
  TAG_TO_MARK,
  type Mark,
  type Span,
} from "./docx-runs-core"

export {
  directRprChild,
  escapeXml,
  htmlToSpansLite,
  rPrWithLanguage,
  rPrWithMarks,
  setRprChild,
  spansToRunXml,
  textRunXml,
  type Mark,
  type Span,
} from "./docx-runs-core"

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"

export function htmlToSpans(html: string): Span[] {
  if (!html || !html.trim()) return []
  if (typeof DOMParser === "undefined") {
    return htmlToSpansLite(html)
  }
  const doc = new DOMParser().parseFromString(html, "text/html")
  const root = doc.body
  const spans: Span[] = []
  const push = (text: string, marks: Set<Mark>) => {
    if (text) spans.push({ text, marks: new Set(marks) })
  }
  let blocks = 0
  const walk = (node: Node, marks: Set<Mark>) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        push(child.textContent ?? "", marks)
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element
        const tag = el.tagName.toLowerCase()
        if (tag === "br") {
          push("\n", marks)
          continue
        }
        if (el.hasAttribute("data-usfm-footnote")) {
          push(el.getAttribute("data-usfm-footnote") ?? "", new Set())
          continue
        }
        if (tag === "p" || tag === "div") {
          if (blocks > 0) push("\n", new Set())
          blocks++
        }
        const mark = TAG_TO_MARK[tag]
        const next = mark ? new Set(marks).add(mark) : marks
        walk(child, next)
      }
    }
  }
  walk(root, new Set())
  return spans.filter(s => s.text.length > 0)
}

export function spansToRuns(doc: Document, spans: Span[], baseRpr: Element | null): Element[] {
  return spans.map(span => {
    const run = doc.createElementNS(W_NS, "w:r")
    const rPr = baseRpr
      ? (baseRpr.cloneNode(true) as Element)
      : doc.createElementNS(W_NS, "w:rPr")
    const addToggle = (name: string, attrs?: Record<string, string>) => {
      for (const child of Array.from(rPr.children)) {
        if (child.localName === name) rPr.removeChild(child)
      }
      const el = doc.createElementNS(W_NS, `w:${name}`)
      if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
      rPr.appendChild(el)
    }
    if (span.marks.has("b")) addToggle("b")
    if (span.marks.has("i")) addToggle("i")
    if (span.marks.has("u")) addToggle("u", { "w:val": "single" })
    if (span.marks.has("s")) addToggle("strike")
    if (baseRpr !== null || rPr.childNodes.length > 0) run.appendChild(rPr)
    const t = doc.createElementNS(W_NS, "w:t")
    t.setAttribute("xml:space", "preserve")
    t.textContent = span.text
    run.appendChild(t)
    return run
  })
}
