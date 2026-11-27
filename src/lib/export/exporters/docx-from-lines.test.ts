/**
 * AQU-2551 (question 54): a Word document written from a file's lines, for a
 * file with no uploaded .docx (a PDF source, and any other).
 *
 * WHY each group matters:
 *  - Headings stay headings, a paragraph's lines are one paragraph (joined as
 *    the text and Markdown exports join them), and footnotes are real Word
 *    footnotes. The proof is the app's own Word import reading the document
 *    back: same paragraphs, same headings, same footnotes.
 *  - A PDF imported and exported this way comes back as a Word document of
 *    its paragraphs, which is what Sam asked for.
 *  - AQU-2799: a PDF typeset with bold and italic words, headings and lists
 *    comes back as Word with them: the Word import reads the same looks,
 *    headings and list styles back.
 *  - The parts are built to the ECMA-376 schema; the schema run itself is a
 *    scratch check (xmllint against the r4 schemas), the shape is pinned here.
 */

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import type { CellData } from "@/hooks/useCells"
import { prepareImportFile } from "@/lib/import"
import { extractDocxStrings } from "@/lib/parsers/docx"
import { buildPdf, pdfOfParagraphs } from "@/lib/parsers/__fixtures__/build-pdf"
import { docxFromLinesFiles, exportDocxFromLines, linesToParagraphs } from "./docx-from-lines"
import { scopeCellsForExport } from "../validation-scope"

function cell(overrides: Partial<CellData>): CellData {
  return {
    id: "c",
    fileId: "f",
    original: "",
    translated: "",
    context: "Paragraph",
    group: "",
    type: "text",
    status: "unvalidated",
    validationStatus: "none",
    activeValidators: [],
    validationHistory: [],
    history: [],
    threads: [],
    ...overrides,
  } as CellData
}

async function reimport(blob: Blob): Promise<{ type: string; context: string; text: string }[]> {
  const strings = await extractDocxStrings(await blob.arrayBuffer(), { cellUnit: "paragraph" })
  return strings.map((s) => ({ type: s.type ?? "text", context: s.context, text: s.original }))
}

const STORY: CellData[] = [
  cell({ id: "1", type: "heading", context: "Title", original: "The Road", translated: "El camino", paragraphStart: true }),
  cell({ id: "2", type: "heading", context: "Heading 2", original: "Morning", translated: "La mañana", paragraphStart: true }),
  cell({ id: "3", original: "The rain had stopped.", translated: "La lluvia había cesado.", paragraphStart: true }),
  cell({ id: "4", original: "Anna packed the bread.", translated: "Ana guardó el pan.\\f + \\ft Pan de centeno.\\f*" }),
  cell({ id: "5", original: "They walked on.", translated: "", paragraphStart: true }),
]

describe("a Word document from the lines", () => {
  it("keeps headings, joins a paragraph's lines, makes footnotes real, and falls back to the source", async () => {
    const back = await reimport(await exportDocxFromLines(STORY))
    expect(back).toEqual([
      { type: "heading", context: "Title", text: "El camino" },
      { type: "heading", context: "Heading 2", text: "La mañana" },
      { type: "text", context: "Paragraph", text: "La lluvia había cesado. Ana guardó el pan.\\f + \\ft Pan de centeno.\\f*" },
      { type: "text", context: "Paragraph", text: "They walked on." },
    ])
  })

  it("writes the note as a Word footnote, referenced from its place in the text", () => {
    const files = docxFromLinesFiles(STORY)
    expect(files["word/footnotes.xml"]).toContain('<w:footnote w:id="1"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/>')
    expect(files["word/footnotes.xml"]).toContain("Pan de centeno.")
    expect(files["word/document.xml"]).toContain('Ana guardó el pan.</w:t></w:r><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r>')
    expect(files["word/settings.xml"]).toContain('<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>')
    expect(files["[Content_Types].xml"]).toContain('PartName="/word/footnotes.xml"')
    expect(files["word/_rels/document.xml.rels"]).toContain('Target="footnotes.xml"')
  })

  it("has no footnotes part when there are no notes", () => {
    const files = docxFromLinesFiles([cell({ original: "Plain.", paragraphStart: true })])
    expect(files["word/footnotes.xml"]).toBeUndefined()
    expect(files["[Content_Types].xml"]).not.toContain("footnotes")
    expect(files["word/settings.xml"]).not.toContain("footnotePr")
  })

  it("joins only lines that share a group when the file carries no paragraph starts", async () => {
    const back = await reimport(await exportDocxFromLines([
      cell({ original: "One.", group: "g1" }),
      cell({ original: "Two.", group: "g1" }),
      cell({ original: "Three." }),
      cell({ original: "Four." }),
    ]))
    expect(back.map((p) => p.text)).toEqual(["One. Two.", "Three.", "Four."])
  })

  it("sets a right-to-left paragraph right-to-left, and escapes what XML cannot hold", () => {
    const files = docxFromLinesFiles([
      cell({ original: "שלום עולם", paragraphStart: true }),
      cell({ original: "Fish & <chips>\u0001 \"quoted\"", paragraphStart: true }),
    ])
    expect(files["word/document.xml"]).toContain("<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr>")
    expect(files["word/document.xml"]).toContain("Fish &amp; &lt;chips&gt; &quot;quoted&quot;")
  })

  it("names the document's language when the export has one", () => {
    expect(docxFromLinesFiles([cell({ original: "Hola." })], { lang: "es-419" })["word/styles.xml"]).toContain('<w:lang w:val="es-419"/>')
    expect(docxFromLinesFiles([cell({ original: "Hola." })], { lang: "und" })["word/styles.xml"]).not.toContain("w:lang")
  })

  it("is a Word package: content types first, every part present", async () => {
    const zip = await JSZip.loadAsync(await (await exportDocxFromLines(STORY)).arrayBuffer())
    expect(Object.keys(zip.files).filter((n) => !n.endsWith("/"))).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "word/_rels/document.xml.rels",
      "word/document.xml",
      "word/styles.xml",
      "word/settings.xml",
      "word/footnotes.xml",
    ])
  })
})

describe("a PDF source comes back as Word", () => {
  it("imports a tagged PDF and exports its lines as the same headings and paragraphs", async () => {
    const pdf = pdfOfParagraphs(["# Chapter One", "A first paragraph that is long enough to wrap onto a second line of the page, so the reader joins it.", "A second paragraph."], { tagged: true })
    const prepared = await prepareImportFile(new File([pdf], "notes.pdf"), { projectId: "p", cellUnit: "sentence" })
    // as the app stores them: no group, the paragraph start kept
    const cells = prepared.results[0].strings.map((s, i) => cell({
      id: String(i), original: s.original, type: s.type, context: s.context, paragraphStart: s.paragraphStart,
    }))
    const back = await reimport(await exportDocxFromLines(cells))
    expect(back).toEqual([
      { type: "heading", context: "Heading 1", text: "Chapter One" },
      { type: "text", context: "Paragraph", text: "A first paragraph that is long enough to wrap onto a second line of the page, so the reader joins it." },
      { type: "text", context: "Paragraph", text: "A second paragraph." },
    ])
  })
})

describe("AQU-2799: a formatted PDF comes back as Word with its formatting", () => {
  const BODY = "This line of body text is set across the whole column so the reader finds its edges"
  const formattedPdf = () => buildPdf({ pages: [{ runs: [
    { text: "Samuel Example", x: 72, y: 770, size: 22 },
    { text: "", x: 72, y: 740, spans: [{ text: "Dual degree: " }, { text: "B.M. Music Composition", font: "bold" }, { text: " and " }, { text: "summa cum laude", font: "italic" }, { text: "." }] },
    { text: "\u2022", x: 74, y: 720, size: 8 },
    { text: "", x: 84, y: 720, spans: [{ text: "Production:", font: "bold" }, { text: " Pro Tools and Logic Pro" }] },
    { text: "\u2022", x: 74, y: 706, size: 8 },
    { text: "Piano: advanced", x: 84, y: 706 },
    { text: "1. Mix the flour and the water.", x: 90, y: 686 },
    { text: "2. Knead the dough.", x: 90, y: 672 },
    { text: BODY, x: 72, y: 650 },
  ] }] })

  async function importedCells(cellUnit: "paragraph" | "sentence" = "paragraph"): Promise<CellData[]> {
    const prepared = await prepareImportFile(new File([formattedPdf()], "cv.pdf"), { projectId: "p", cellUnit })
    // as the app stores them: the source's HTML kept beside its text
    return prepared.results[0].strings.map((s, i) => cell({
      id: String(i), original: s.original, originalHtml: s.originalHtml, type: s.type, context: s.context, paragraphStart: s.paragraphStart,
    }))
  }

  async function reimportWithLooks(blob: Blob) {
    const strings = await extractDocxStrings(await blob.arrayBuffer(), { cellUnit: "paragraph" })
    return strings.map((s) => ({ type: s.type ?? "text", context: s.context, text: s.original, ...(s.originalHtml ? { html: s.originalHtml } : {}) }))
  }

  it("keeps its heading, bold and italic words, and bullet and numbered lists", async () => {
    const back = await reimportWithLooks(await exportDocxFromLines(await importedCells()))
    expect(back).toEqual([
      { type: "heading", context: "Heading 1", text: "Samuel Example" },
      { type: "text", context: "Paragraph", text: "Dual degree: B.M. Music Composition and summa cum laude.", html: "Dual degree: <b>B.M. Music Composition</b> and <i>summa cum laude</i>." },
      { type: "text", context: "ListBullet", text: "Production: Pro Tools and Logic Pro", html: "<b>Production:</b> Pro Tools and Logic Pro" },
      { type: "text", context: "ListBullet", text: "Piano: advanced" },
      // a numbered item that starts with its own number keeps it, and Word does not number it again
      { type: "text", context: "ListNumber", text: "1. Mix the flour and the water." },
      { type: "text", context: "ListNumber", text: "2. Knead the dough." },
      { type: "text", context: "Paragraph", text: BODY },
    ])
  })

  it("writes bullets as a Word list, and numbers a numbered item that has no number of its own", async () => {
    const files = docxFromLinesFiles([
      cell({ id: "1", original: "A bullet", context: "List Bullet", paragraphStart: true }),
      cell({ id: "2", original: "A step", context: "List Number", paragraphStart: true }),
      cell({ id: "3", original: "Another step", context: "List Number", paragraphStart: true }),
      cell({ id: "4", original: "A paragraph", paragraphStart: true }),
      cell({ id: "5", original: "A new list", context: "List Number", paragraphStart: true }),
    ])
    const paragraphs = files["word/document.xml"].match(/<w:p>[\s\S]*?<\/w:p>/g)!
    expect(paragraphs[0]).toContain(`<w:pStyle w:val="ListBullet"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`)
    expect(paragraphs[1]).toContain(`<w:numId w:val="2"/>`)
    expect(paragraphs[2]).toContain(`<w:numId w:val="2"/>`)
    expect(paragraphs[3]).not.toContain("<w:numPr>")
    // a list after a paragraph counts from 1 again
    expect(paragraphs[4]).toContain(`<w:numId w:val="3"/>`)
    expect(files["word/numbering.xml"]).toContain(`<w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`)
    expect(files["[Content_Types].xml"]).toContain("/word/numbering.xml")
    expect(files["word/_rels/document.xml.rels"]).toContain('Target="numbering.xml"')
  })

  it("has no numbering part when there are no list items", () => {
    expect(docxFromLinesFiles([cell({ original: "Plain." })])["word/numbering.xml"]).toBeUndefined()
  })

  it("writes a translation's own bold and italic words, and a list item cut into sentences as one item", async () => {
    const files = docxFromLinesFiles([
      cell({ id: "1", original: "A bold start.", originalHtml: "A <b>bold</b> start.", translated: "Un comienzo en negrita.", translatedHtml: "<p>Un comienzo <em>en negrita</em>.</p>", context: "List Bullet", paragraphStart: true }),
      cell({ id: "2", original: "Then more.", translated: "Luego más.", context: "List Bullet" }),
    ])
    const xml = files["word/document.xml"]
    expect(xml.match(/<w:p>/g)).toHaveLength(1)
    expect(xml).toContain(`<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">en negrita</w:t></w:r>`)
    expect(xml).not.toContain("<w:b/>")
    expect(xml).toContain("Luego más.")
  })

  it("writes the source's looks only while the line falls back to that same source text", () => {
    const xml = (c: Partial<CellData>) => docxFromLinesFiles([cell({ original: "A bold word.", originalHtml: "A <b>bold</b> word.", ...c })])["word/document.xml"]
    expect(xml({})).toContain(`<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">bold</w:t></w:r>`)
    // a translation without looks of its own has none
    expect(xml({ translated: "Una palabra en negrita." })).not.toContain("<w:b/>")
  })
})

// Review finding 9 (Nov 14): hiding a paragraph's first line, or exporting
// "validated only" with that line unvalidated, ran the rest of the paragraph
// into the one before it.
describe("a paragraph whose first line is left out", () => {
  const text = (cells: CellData[]) => linesToParagraphs(cells).map((p) => p.lines.flat().map((r) => r.text).join(""))
  const lines = (second: Partial<CellData>) => [
    cell({ id: "1", original: "P1 s1.", translated: "T1 s1.", paragraphStart: true, status: "validated" }),
    cell({ id: "2", original: "P2 s1.", translated: "T2 s1.", paragraphStart: true, ...second }),
    cell({ id: "3", original: "P2 s2.", translated: "T2 s2.", status: "validated" }),
  ]

  it("stays its own paragraph when that line is hidden", () => {
    expect(text(scopeCellsForExport(lines({ status: "validated", hidden: true }), "current"))).toEqual(["T1 s1.", "T2 s2."])
  })

  it("stays its own paragraph on validated only", () => {
    expect(text(scopeCellsForExport(lines({ status: "unvalidated" }), "validated-only"))).toEqual(["T1 s1.", "T2 s2."])
  })
})
