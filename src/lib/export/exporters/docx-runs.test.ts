import { describe, it, expect } from "vitest"
import { htmlToSpans, htmlToSpansLite, spansToRuns, spansToRunXml } from "./docx-runs"

describe("htmlToSpans", () => {
  it("plain text → one markless span", () => {
    expect(htmlToSpans("hello world")).toEqual([{ text: "hello world", marks: new Set() }])
  })
  it("bold word → three spans, middle bold", () => {
    const spans = htmlToSpans("the <strong>Lord</strong> said")
    expect(spans.map(s => s.text)).toEqual(["the ", "Lord", " said"])
    expect([...spans[1].marks]).toEqual(["b"])
    expect(spans[0].marks.size).toBe(0)
  })
  it("nested italic+bold → both marks", () => {
    const spans = htmlToSpans("<em><strong>x</strong></em>")
    expect([...spans[0].marks].sort()).toEqual(["b", "i"])
  })
  it("empty/whitespace → []", () => {
    expect(htmlToSpans("")).toEqual([])
    expect(htmlToSpans("   ")).toEqual([])
  })
  it("mixed leading-text, element, trailing-text → three spans with correct marks", () => {
    const spans = htmlToSpans("a<b>B</b>c")
    expect(spans.map(s => s.text)).toEqual(["a", "B", "c"])
    expect(spans[0].marks.size).toBe(0)
    expect([...spans[1].marks]).toEqual(["b"])
    expect(spans[2].marks.size).toBe(0)
  })
})

describe("htmlToSpansLite (DOMParser-free Worker parity)", () => {
  it("matches htmlToSpans across nested marks, br, blocks, entities, comments, quoted '>' attrs, and USFM footnotes", () => {
    const cases = [
      "",
      "   ",
      "hello world",
      "the <strong>Lord</strong> said",
      "<em><strong>x</strong></em>",
      "<p>First <b>bold</b></p><p>Second<br>line</p>",
      "A &amp; B &lt; C &nbsp; D",
      'Before <span data-usfm-footnote="\\f + \\ft note\\f*">fn</span> after',
      'Before <span data-usfm-footnote="a > b">fn</span> after',
      "Before <span data-usfm-footnote='x > y'>fn</span> after",
      '<p>Hello<!-- comment --> world</p>',
      '<p><span data-usfm-footnote="unclosed">trailing',
    ]
    for (const html of cases) {
      expect(htmlToSpansLite(html), html).toEqual(htmlToSpans(html))
    }
    // Literal `<` / `>` in prose and unclosed comments stay single clean spans.
    expect(htmlToSpansLite("<p>a < b and c > d</p>")).toEqual([{ text: "a < b and c > d", marks: new Set() }])
    expect(htmlToSpansLite("<p>A<!-- trailing")).toEqual([{ text: "A", marks: new Set() }])
  })
})

describe("spansToRunXml", () => {
  it("builds clean run XML with no xmlns pollution", () => {
    const xml = spansToRunXml(htmlToSpans("a<strong>B</strong>"), null)
    expect(xml).not.toMatch(/xmlns/) // critical: no namespace decls in spliced fragment
    expect(xml).toMatch(/<w:r><w:t xml:space="preserve">a<\/w:t><\/w:r>/)
    expect(xml).toMatch(/<w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">B<\/w:t><\/w:r>/)
  })

  it("splices translator toggles into a cloned baseRpr", () => {
    const xml = spansToRunXml(htmlToSpans("<em>x</em>"), '<w:rPr><w:sz w:val="24"/></w:rPr>')
    // base font size kept AND italic added
    expect(xml).toContain('<w:sz w:val="24"/>')
    expect(xml).toContain("<w:i/>")
  })

  // AQU-1719: a Google Docs base rPr already declares every toggle, usually as an
  // explicit off flag. Splicing ours in beside it would leave two contradictory
  // flags for one property.
  it("replaces an explicit off toggle in the base rPr instead of contradicting it", () => {
    const base = '<w:rPr><w:b w:val="0"/><w:bCs w:val="0"/><w:i w:val="0"/><w:sz w:val="24"/></w:rPr>'
    const xml = spansToRunXml(htmlToSpans("<strong>x</strong>"), base)
    expect(xml).not.toContain('<w:b w:val="0"/>')
    expect(xml).toContain("<w:b/>")
    // untouched properties survive, including the complex-script sibling
    expect(xml).toContain('<w:bCs w:val="0"/>')
    expect(xml).toContain('<w:i w:val="0"/>')
    expect(xml).toContain('<w:sz w:val="24"/>')
  })

  it("leaves base toggles the translator did not set alone", () => {
    const base = '<w:rPr><w:b/><w:sz w:val="24"/></w:rPr>'
    const xml = spansToRunXml(htmlToSpans("<em>x</em>"), base)
    expect(xml).toContain("<w:b/>")
    expect(xml).toContain("<w:i/>")
  })

  it("escapes XML special chars in text", () => {
    expect(spansToRunXml(htmlToSpans("a & b < c"), null)).toContain("a &amp; b &lt; c")
  })

  it("emits no rPr when no toggles and no base", () => {
    const xml = spansToRunXml([{ text: "plain", marks: new Set() }], null)
    expect(xml).toBe('<w:r><w:t xml:space="preserve">plain</w:t></w:r>')
  })

  it("handles self-closed baseRpr (<w:rPr/>) by expanding it with toggles", () => {
    const xml = spansToRunXml(htmlToSpans("<strong>x</strong>"), "<w:rPr/>")
    expect(xml).toContain("<w:rPr><w:b/></w:rPr>")
  })
})

describe("spansToRuns", () => {
  it("replaces a base off toggle rather than appending a duplicate (AQU-1719)", () => {
    const doc = new DOMParser().parseFromString("<root/>", "application/xml")
    const base = doc.createElementNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "w:rPr")
    const off = doc.createElementNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "w:b")
    off.setAttribute("w:val", "0")
    base.appendChild(off)
    const runs = spansToRuns(doc, htmlToSpans("<b>x</b>"), base)
    const flags = runs[0].getElementsByTagName("w:b")
    expect(flags.length).toBe(1)
    expect(flags[0].getAttribute("w:val")).toBeNull()
  })

  it("emits one w:r per span with bold toggle", () => {
    const doc = new DOMParser().parseFromString("<root/>", "application/xml")
    const runs = spansToRuns(doc, htmlToSpans("a <b>b</b>"), null)
    expect(runs.length).toBe(2)
    expect(runs[1].getElementsByTagName("w:b").length).toBe(1)
    expect(runs[0].getElementsByTagName("w:b").length).toBe(0)
    expect(runs[1].getElementsByTagName("w:t")[0].textContent).toBe("b")
  })
  it("appends rPr even when baseRpr has zero children (baseRpr inheritance not dropped)", () => {
    const xmlDoc = new DOMParser().parseFromString("<root/>", "application/xml")
    const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    const emptyRpr = xmlDoc.createElementNS(W_NS, "w:rPr")
    const runs = spansToRuns(xmlDoc, [{ text: "x", marks: new Set() }], emptyRpr)
    expect(runs.length).toBe(1)
    // run should have two children: rPr (baseRpr clone) + w:t
    const children = Array.from(runs[0].childNodes)
    expect(children.length).toBe(2)
    expect((children[0] as Element).localName).toBe("rPr")
  })
})
