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
 *    headings and list paragraphs back.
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

  // AQU-2680: bold and italic the translator marked come across as Word's own.
  it("writes bold and italic marks as bold and italic runs", () => {
    const doc = docxFromLinesFiles([cell({ original: "A \\bd strong\\bd* and \\it slanted\\it* word.", paragraphStart: true })])["word/document.xml"]
    expect(doc).toContain('<w:r><w:rPr><w:b/><w:bCs/></w:rPr><w:t xml:space="preserve">strong</w:t></w:r>')
    expect(doc).toContain('<w:r><w:rPr><w:i/><w:iCs/></w:rPr><w:t xml:space="preserve">slanted</w:t></w:r>')
    expect(doc).toContain('<w:r><w:t xml:space="preserve">A </w:t></w:r>')
  })

  it("puts bold before right-to-left in a run's properties, as the schema orders them", () => {
    const doc = docxFromLinesFiles([cell({ original: "שלום \\bd עולם\\bd*", paragraphStart: true })])["word/document.xml"]
    expect(doc).toContain('<w:rPr><w:b/><w:bCs/><w:rtl/></w:rPr><w:t xml:space="preserve">עולם</w:t>')
  })

  // AQU-2680: a whole bold or italic paragraph of the source (a PDF's
  // subtitle, a quotation) is bold or italic in the translation.
  it("sets a whole paragraph bold or italic when its import says so", () => {
    const doc = docxFromLinesFiles([
      cell({ id: "1", original: "Subtitle", translated: "Subtítulo", paragraphStart: true, metadata: { paragraphBold: true } }),
      cell({ id: "2", original: "A quote.", translated: "Una cita.", paragraphStart: true, metadata: { paragraphItalic: true } }),
      cell({ id: "3", original: "Plain.", paragraphStart: true }),
    ])["word/document.xml"]
    expect(doc).toContain('<w:r><w:rPr><w:b/><w:bCs/></w:rPr><w:t xml:space="preserve">Subtítulo</w:t></w:r>')
    expect(doc).toContain('<w:r><w:rPr><w:i/><w:iCs/></w:rPr><w:t xml:space="preserve">Una cita.</w:t></w:r>')
    expect(doc).toContain('<w:r><w:t xml:space="preserve">Plain.</w:t></w:r>')
  })

  // AQU-2680: a PDF's page size; A4 when the import recorded none.
  it("takes the page size the import recorded, else A4", () => {
    const letter = docxFromLinesFiles([cell({ original: "Hi.", paragraphStart: true, metadata: { pageSize: { width: 612, height: 792 } } })])["word/document.xml"]
    expect(letter).toContain('<w:pgSz w:w="12240" w:h="15840"/>')
    const landscape = docxFromLinesFiles([cell({ original: "Hi.", metadata: { pageSize: { width: 842, height: 595 } } })])["word/document.xml"]
    expect(landscape).toContain('<w:pgSz w:w="16840" w:h="11900" w:orient="landscape"/>')
    expect(docxFromLinesFiles([cell({ original: "Hi." })])["word/document.xml"]).toContain('<w:pgSz w:w="11906" w:h="16838"/>')
    expect(docxFromLinesFiles([cell({ original: "Hi.", metadata: { pageSize: { width: "x", height: 5 } } })])["word/document.xml"]).toContain('<w:pgSz w:w="11906" w:h="16838"/>')
  })

  // AQU-2680 re-check finding 1: the partner's PDF opens on two A4 pages and
  // its other 55 are Letter; the document is on Letter, as most of it is.
  it("takes the page size most pages have, not the first page's", () => {
    const A4 = { width: 595.3, height: 841.9 }
    const LETTER = { width: 612, height: 792 }
    const pages = [A4, A4, LETTER, LETTER, LETTER].map((pageSize, i) => cell({ id: String(i), original: "Hi.", paragraphStart: true, metadata: { pageSize } }))
    const doc = docxFromLinesFiles(pages)["word/document.xml"]
    expect(doc).toContain('<w:pgSz w:w="12240" w:h="15840"/>')
    expect(doc).toContain('<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"')
    // a tie keeps the first page's size
    const tie = docxFromLinesFiles([A4, LETTER].map((pageSize, i) => cell({ id: String(i), original: "Hi.", metadata: { pageSize } })))["word/document.xml"]
    expect(tie).toContain('<w:pgSz w:w="11906" w:h="16838"/>')
  })

  // AQU-2680 review finding 8: a page under about 2.5 inches left no room
  // inside fixed 1-inch margins.
  it("keeps 1-inch margins, and narrows them on a page too small for them", () => {
    const doc = (pageSize?: { width: number; height: number }) => docxFromLinesFiles([cell({ original: "Hi.", ...(pageSize ? { metadata: { pageSize } } : {}) })])["word/document.xml"]
    expect(doc()).toContain('<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>')
    expect(doc({ width: 612, height: 792 })).toContain('<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708"')
    expect(doc({ width: 144, height: 216 })).toContain('<w:pgMar w:top="360" w:right="360" w:bottom="360" w:left="360" w:header="180" w:footer="180" w:gutter="0"/>')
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

// AQU-2680: a tagged PDF's list items are Word list items, numbered by Word.
describe("lists", () => {
  const LIST: CellData[] = [
    cell({ id: "1", original: "Before.", paragraphStart: true }),
    cell({ id: "2", original: "Bread", context: "List Paragraph", paragraphStart: true, metadata: { list: "bullet", listLevel: 0 } }),
    cell({ id: "3", original: "Rye", context: "List Paragraph", paragraphStart: true, metadata: { list: "bullet", listLevel: 1 } }),
    cell({ id: "4", original: "Wash", context: "List Paragraph", paragraphStart: true, metadata: { list: "number", listLevel: 0 } }),
    cell({ id: "5", original: "Rinse", context: "List Paragraph", paragraphStart: true, metadata: { list: "number", listLevel: 0 } }),
    cell({ id: "6", original: "Between.", paragraphStart: true }),
    cell({ id: "7", original: "Dry", context: "List Paragraph", paragraphStart: true, metadata: { list: "number", listLevel: 0 } }),
  ]

  it("writes list items as Word list paragraphs, at their level", () => {
    const doc = docxFromLinesFiles(LIST)["word/document.xml"]
    expect(doc).toContain('<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">Bread</w:t>')
    expect(doc).toContain('<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">Rye</w:t>')
    expect(doc).toContain('<w:p><w:r><w:t xml:space="preserve">Before.</w:t>')
  })

  it("numbers each numbered list from 1, and continues the numbers within one list", () => {
    const files = docxFromLinesFiles(LIST)
    const numIds = [...files["word/document.xml"].matchAll(/<w:numId w:val="(\d+)"\/><\/w:numPr><\/w:pPr><w:r><w:t xml:space="preserve">(\w+)/g)].map((m) => [m[2], m[1]])
    expect(numIds).toEqual([["Bread", "1"], ["Rye", "1"], ["Wash", "2"], ["Rinse", "2"], ["Dry", "3"]])
    expect(files["word/numbering.xml"]).toContain('<w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>')
    expect(files["word/numbering.xml"]).toContain('<w:numFmt w:val="bullet"/>')
    expect(files["word/numbering.xml"]).toContain('<w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>')
    expect(files["word/styles.xml"]).toContain('w:styleId="ListParagraph"')
    expect(files["[Content_Types].xml"]).toContain('PartName="/word/numbering.xml"')
    expect(files["word/_rels/document.xml.rels"]).toContain('Target="numbering.xml"')
  })

  // AQU-2680 review finding 2: a numbered list started again at 1 after any
  // paragraph between its items, and a numbered list under bullets carried on
  // under the next bullet. The printed label says where a list starts again.
  it("carries a numbered list on across paragraphs between its items, and starts again where the label says 1", () => {
    const item = (id: string, label: string | null, level: number, kind = "number") =>
      cell({ id, original: id, context: "List Paragraph", paragraphStart: true, metadata: { list: kind, listLevel: level, ...(label ? { listLabel: label } : {}) } })
    const files = docxFromLinesFiles([
      item("Wash", "1.", 0), cell({ id: "x", original: "A note between.", paragraphStart: true }), item("Rinse", "2.", 0),
      item("Bul", "\u2022", 0, "bullet"), item("SubOne", "1.", 1), item("SubTwo", "2.", 1),
      item("Bultwo", "\u2022", 0, "bullet"), item("SubAgain", "1.", 1),
      item("Dry", "3.", 0), cell({ id: "y", original: "Another list.", paragraphStart: true }), item("New", "1.", 0),
      cell({ id: "z", original: "Part way.", paragraphStart: true }), item("Five", "5.", 0),
    ])
    const numIds = Object.fromEntries([...files["word/document.xml"].matchAll(/<w:numId w:val="(\d+)"\/><\/w:numPr><\/w:pPr><w:r><w:t xml:space="preserve">(\w+)/g)].map((m) => [m[2], m[1]]))
    expect(numIds).toEqual({ Wash: "2", Rinse: "2", Bul: "1", SubOne: "3", SubTwo: "3", Bultwo: "1", SubAgain: "4", Dry: "2", New: "5", Five: "6" })
    expect(files["word/numbering.xml"]).toContain('<w:num w:numId="4"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="1"><w:startOverride w:val="1"/>')
    expect(files["word/numbering.xml"]).toContain('<w:num w:numId="6"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/>')
  })

  it("starts a list at its label's number", () => {
    const files = docxFromLinesFiles([cell({ original: "Later", context: "List Paragraph", paragraphStart: true, metadata: { list: "number", listLevel: 0, listLabel: "4." } })])
    expect(files["word/numbering.xml"]).toContain('<w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="4"/>')
  })

  // AQU-2680 review finding 7: "a)" and "1.1.1." came out as Word's own "1.".
  it("numbers each list in its label's form: letters, roman numerals, brackets, a section number", () => {
    const item = (id: string, label: string, level = 0) =>
      cell({ id, original: id, context: "List Paragraph", paragraphStart: true, metadata: { list: "number", listLevel: level, listLabel: label } })
    const between = (id: string) => cell({ id, original: `Text ${id}.`, paragraphStart: true })
    const files = docxFromLinesFiles([
      item("Ha", "h)"), item("Ia", "i)"), between("1"), item("Roman", "iv."), between("2"), item("Brackets", "(1)"),
      between("3"), item("Section", "1.1.3."), between("4"), item("Upper", "B."), between("5"), item("UpperRoman", "II.", 1),
    ])
    const numbering = files["word/numbering.xml"]
    const lvlOf = (numId: number) => new RegExp(`<w:num w:numId="${numId}">.*?</w:num>`).exec(numbering)?.[0]
    expect(lvlOf(2)).toContain('<w:startOverride w:val="8"/><w:lvl w:ilvl="0"><w:start w:val="8"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1)"/>')
    expect(files["word/document.xml"]).toContain('<w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">Ia</w:t>')
    expect(lvlOf(3)).toContain('<w:start w:val="4"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="%1."/>')
    expect(lvlOf(4)).toContain('<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="(%1)"/>')
    expect(lvlOf(5)).toContain('<w:start w:val="3"/><w:numFmt w:val="decimal"/><w:lvlText w:val="1.1.%1."/>')
    expect(lvlOf(6)).toContain('<w:start w:val="2"/><w:numFmt w:val="upperLetter"/><w:lvlText w:val="%1."/>')
    expect(lvlOf(7)).toContain('<w:lvlOverride w:ilvl="1"><w:startOverride w:val="2"/><w:lvl w:ilvl="1"><w:start w:val="2"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%2."/>')
  })

  it("adds no bullet or number to an item that had no label", () => {
    const doc = docxFromLinesFiles([cell({ original: "1) Its own number.", context: "List Paragraph", paragraphStart: true, metadata: { list: "none", listLevel: 1 } })])["word/document.xml"]
    expect(doc).toContain('<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:ind w:left="1440"/></w:pPr><w:r><w:t xml:space="preserve">1) Its own number.</w:t>')
  })

  it("adds no numbering part or list style to a document without lists", () => {
    const files = docxFromLinesFiles(STORY)
    expect(files["word/numbering.xml"]).toBeUndefined()
    expect(files["word/styles.xml"]).not.toContain("ListParagraph")
    expect(files["[Content_Types].xml"]).not.toContain("numbering")
  })

  it("reads back in the app's Word import with every item kept", async () => {
    const back = await reimport(await exportDocxFromLines(LIST))
    expect(back.map((p) => p.text)).toEqual(["Before.", "Bread", "Rye", "Wash", "Rinse", "Between.", "Dry"])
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

// AQU-2680: a tagged PDF's list and its bold subtitle reach the Word file.
describe("a PDF's lists and whole-paragraph bold come back as Word", () => {
  it("numbers the list and sets the subtitle bold", async () => {
    const pdf = buildPdf({
      pages: [{ runs: [
        { text: "A Bold Subtitle", x: 72, y: 770, font: "bold", tag: "s" },
        { text: "1.", x: 72, y: 730, tag: "l1" }, { text: "Wash", x: 84, y: 730, tag: "b1" },
        { text: "2.", x: 72, y: 716, tag: "l2" }, { text: "Rinse", x: 84, y: 716, tag: "b2" },
      ] }],
      structure: [{ role: "Document", children: [
        { role: "P", id: "s" },
        { role: "L", children: [
          { role: "LI", children: [{ role: "Lbl", id: "l1" }, { role: "LBody", id: "b1" }] },
          { role: "LI", children: [{ role: "Lbl", id: "l2" }, { role: "LBody", id: "b2" }] },
        ] },
      ] }],
    })
    const prepared = await prepareImportFile(new File([pdf], "notes.pdf"), { projectId: "p", cellUnit: "sentence" })
    const cells = prepared.results[0].strings.map((s, i) => cell({
      id: String(i), original: s.original, type: s.type, context: s.context, paragraphStart: s.paragraphStart, metadata: s.metadata,
    }))
    const doc = docxFromLinesFiles(cells)["word/document.xml"]
    expect(doc).toContain('<w:r><w:rPr><w:b/><w:bCs/></w:rPr><w:t xml:space="preserve">A Bold Subtitle</w:t></w:r>')
    expect(doc).toContain('<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">Wash</w:t>')
    expect(doc).toContain('<w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">Rinse</w:t>')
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
    // as the app stores them: the source's HTML kept beside its text, the
    // line's own id, and no context (AQU-2799 evidence pass)
    return prepared.results[0].strings.map((s) => cell({
      id: s.id, original: s.original, originalHtml: s.originalHtml, type: s.type, context: "", paragraphStart: s.paragraphStart, metadata: s.metadata,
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
      // list items are Word list paragraphs (AQU-2680), numbered by Word, so
      // the printed "1." is Word's own number and not in the text
      { type: "text", context: "ListParagraph", text: "Production: Pro Tools and Logic Pro", html: "<b>Production:</b> Pro Tools and Logic Pro" },
      { type: "text", context: "ListParagraph", text: "Piano: advanced" },
      { type: "text", context: "ListParagraph", text: "Mix the flour and the water." },
      { type: "text", context: "ListParagraph", text: "Knead the dough." },
      { type: "text", context: "Paragraph", text: BODY },
    ])
  })

  it("numbers the untagged list from its printed labels, as a tagged list is numbered", async () => {
    const doc = docxFromLinesFiles(await importedCells())["word/document.xml"]
    const paragraphs = doc.match(/<w:p>[\s\S]*?<\/w:p>/g)!
    expect(paragraphs[2]).toContain(`<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`)
    // the numbers sit further in than the bullets: one level down
    expect(paragraphs[4]).toContain(`<w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr>`)
    expect(paragraphs[5]).toContain(`<w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr>`)
  })

  it("writes a translation's own bold and italic words, and a list item cut into sentences as one item", async () => {
    const files = docxFromLinesFiles([
      cell({ id: "1", original: "A bold start.", originalHtml: "A <b>bold</b> start.", translated: "Un comienzo en negrita.", translatedHtml: "<p>Un comienzo <em>en negrita</em>.</p>", context: "List Paragraph", metadata: { list: "bullet", listLevel: 0 }, paragraphStart: true }),
      cell({ id: "2", original: "Then more.", translated: "Luego más.", context: "List Paragraph", metadata: { list: "bullet", listLevel: 0 } }),
    ])
    const xml = files["word/document.xml"]
    expect(xml.match(/<w:p>/g)).toHaveLength(1)
    expect(xml).toContain(`<w:r><w:rPr><w:i/><w:iCs/></w:rPr><w:t xml:space="preserve">en negrita</w:t></w:r>`)
    expect(xml).not.toContain("<w:b/>")
    expect(xml).toContain("Luego más.")
  })

  it("writes the source's looks only while the line falls back to that same source text", () => {
    const xml = (c: Partial<CellData>) => docxFromLinesFiles([cell({ original: "A bold word.", originalHtml: "A <b>bold</b> word.", ...c })])["word/document.xml"]
    expect(xml({})).toContain(`<w:r><w:rPr><w:b/><w:bCs/></w:rPr><w:t xml:space="preserve">bold</w:t></w:r>`)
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

// Sam, question 135 (Nov 27): a PDF's flush-right date (its own line in the
// editor) goes back on its title's line in Word, pushed right by a tab stop.
describe("a flush-right date beside its title", () => {
  const pair = (date: Partial<CellData> = {}) => [
    cell({ id: "1", original: "Wheaton College", paragraphStart: true }),
    cell({ id: "2", original: "2022 – May 2026", paragraphStart: true, metadata: { rightTabOf: "1" }, ...date }),
    cell({ id: "3", original: "Wheaton, Illinois", paragraphStart: true }),
  ]

  it("is one Word paragraph: the title, a tab, the date, with a right tab stop at the text's width", () => {
    const doc = docxFromLinesFiles(pair())["word/document.xml"]
    const paragraphs = doc.match(/<w:p>[\s\S]*?<\/w:p>/g)!
    expect(paragraphs).toHaveLength(2)
    // A4 less two 1-inch margins: 11906 − 2 × 1440
    expect(paragraphs[0]).toBe(
      `<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="9026"/></w:tabs></w:pPr>` +
      `<w:r><w:t xml:space="preserve">Wheaton College</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t xml:space="preserve">2022 – May 2026</w:t></w:r></w:p>`,
    )
  })

  it("stays its own paragraph when its title is not the line before it in the export", () => {
    const [title, date, next] = pair()
    expect(docxFromLinesFiles([date, next])["word/document.xml"].match(/<w:p>/g)).toHaveLength(2)
    expect(docxFromLinesFiles([title, next, date])["word/document.xml"]).not.toContain("<w:tab/>")
  })
})


// AQU-2799 evidence pass (Nov 27): the app's store keeps a line's id, text,
// HTML, type and metadata, but no context ("Heading 2") and no source
// location. A typeset PDF imported in the app came out with every heading as
// Heading 1 and every date as its own paragraph; these lines are built as the
// store gives them back.
describe("a typeset PDF's lines as the app stores them", () => {
  const BODY = "This line of plain text runs long enough to be the body of the page."
  const pdf = () => buildPdf({ mediaBox: [0, 0, 612, 792], pages: [{ runs: [
    { text: "Jordan Avery", x: 72, y: 740, size: 24, font: "bold" },
    { text: BODY, x: 72, y: 712 },
    { text: "Experience", x: 72, y: 686, size: 14, font: "bold" },
    { text: "Riverbend Press", x: 72, y: 664, font: "bold" },
    { text: "2021 – 2024", x: 480, y: 664, size: 9 },
    { text: "Lagos, Nigeria", x: 72, y: 650, font: "italic" },
    { text: BODY, x: 72, y: 630 },
  ] }] })
  async function stored(): Promise<CellData[]> {
    const prepared = await prepareImportFile(new File([pdf()], "cv.pdf"), { projectId: "p", cellUnit: "paragraph" })
    return prepared.results[0].strings.map((s) => cell({
      id: s.id, original: s.original, originalHtml: s.originalHtml, type: s.type, context: "", paragraphStart: s.paragraphStart, metadata: s.metadata,
    }))
  }

  it("keeps each heading's level", async () => {
    const back = await reimport(await exportDocxFromLines(await stored()))
    expect(back.filter((p) => p.type === "heading").map((p) => [p.text, p.context])).toEqual([
      ["Jordan Avery", "Heading 1"],
      ["Experience", "Heading 2"],
    ])
  })

  it("sets the date on its title's line after a tab", async () => {
    const doc = docxFromLinesFiles(await stored())["word/document.xml"]
    expect(doc).toMatch(/<w:tabs><w:tab w:val="right" w:pos="\d+"\/><\/w:tabs><\/w:pPr><w:r><w:rPr><w:b\/><w:bCs\/><\/w:rPr><w:t xml:space="preserve">Riverbend Press<\/w:t><\/w:r><w:r><w:tab\/><\/w:r><w:r><w:t xml:space="preserve">2021 – 2024<\/w:t><\/w:r><\/w:p>/)
  })
})
