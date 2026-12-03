/**
 * AQU-2799: a PDF import keeps its formatting.
 *
 * WHY each group matters:
 *  - Sam's typeset CV came in as plain text: its bold and italic words, its
 *    heading, its bullet lists and its flush-right dates were lost, and worse,
 *    a date ran into its line and the lines after it ("Wheaton College 2022 –
 *    May 2026 Wheaton, Illinois Dual degree…"). The PDFs here are built in the
 *    test to show each case on its own.
 *  - Formatting is stored as the Word import stores it (`originalHtml` with
 *    `<b>`/`<i>`, "Heading N" contexts), so the Word export keeps it.
 *  - A font's look is read from its name, and only a PDF typeset with a bold,
 *    italic or small-caps font is read with formatting: a PDF without one
 *    imports exactly as before.
 */

import { describe, expect, it } from "vitest"
import { buildPdf, type PdfFixtureRun } from "./__fixtures__/build-pdf"
import { splitFootnoteAware } from "./docx"
import { extractPdfImport } from "./pdf"
import { fontLook, pdfPagesToParagraphs, type PdfPageContent } from "./pdf-blocks"

async function cells(bytes: ArrayBuffer, cellUnit: "paragraph" | "sentence" = "paragraph") {
  const read = await extractPdfImport(bytes, { cellUnit })
  return read.strings.map((s) => ({ context: s.context, type: s.type ?? "text", text: s.original, ...(s.originalHtml ? { html: s.originalHtml } : {}) }))
}

const BODY = "This line of body text is set across the whole column so the reader finds its edges"

describe("a font's look, from its name", () => {
  it.each([
    ["ABCDEF+Helvetica-Bold", { bold: true, italic: false, smallCaps: false }],
    ["TimesNewRomanPS-BoldItalicMT", { bold: true, italic: true, smallCaps: false }],
    ["Arial-ItalicMT", { bold: false, italic: true, smallCaps: false }],
    ["Helvetica-Oblique", { bold: false, italic: true, smallCaps: false }],
    ["IXFAWU+EBGaramond-SemiBold", { bold: true, italic: false, smallCaps: false }],
    ["MinionPro-BoldIt", { bold: true, italic: true, smallCaps: false }],
    ["MinionPro-It", { bold: false, italic: true, smallCaps: false }],
    ["Minion-RegularSC", { bold: false, italic: false, smallCaps: true }],
    ["AGaramond-SmallCaps", { bold: false, italic: false, smallCaps: true }],
    ["CMBX10", { bold: true, italic: false, smallCaps: false }],
    ["CMTI10", { bold: false, italic: true, smallCaps: false }],
    ["CMCSC10", { bold: false, italic: false, smallCaps: true }],
    ["CMR10", { bold: false, italic: false, smallCaps: false }],
    ["IHAIZV+EBGaramond-Regular", { bold: false, italic: false, smallCaps: false }],
    ["Calibri", { bold: false, italic: false, smallCaps: false }],
    ["TimesNewRomanPSMT", { bold: false, italic: false, smallCaps: false }],
    ["Helvetica-Light", { bold: false, italic: false, smallCaps: false }],
    // review: "SC" in a Chinese font's name is Simplified Chinese; "demi"
    // inside a word is no weight; TeX's math italic is no emphasis
    ["ABCDEF+NotoSansSC-Regular", { bold: false, italic: false, smallCaps: false }],
    ["SourceHanSerifSC-Bold", { bold: true, italic: false, smallCaps: false }],
    ["NotoSerifTC-Regular", { bold: false, italic: false, smallCaps: false }],
    ["Academica-Book", { bold: false, italic: false, smallCaps: false }],
    ["Futura-Demi", { bold: true, italic: false, smallCaps: false }],
    ["CMMI10", { bold: false, italic: false, smallCaps: false }],
  ])("%s", (name, look) => {
    expect(fontLook(name)).toEqual(look)
  })
})

describe("an untagged PDF typeset with bold and italic fonts", () => {
  it("keeps bold and italic words as the Word import keeps them", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "", x: 72, y: 700, spans: [{ text: "A " }, { text: "bold", font: "bold" }, { text: " word and an " }, { text: "italic phrase", font: "italic" }, { text: " & a " }, { text: "both", font: "boldItalic" }, { text: "." }] },
    ] }] })
    expect(await cells(pdf)).toEqual([{
      context: "Paragraph", type: "text",
      text: "A bold word and an italic phrase & a both.",
      html: "A <b>bold</b> word and an <i>italic phrase</i> &amp; a <i><b>both</b></i>.",
    }])
  })

  it("gives each sentence its own formatting on the Sentence setting", async () => {
    const first = "First comes a sentence with one bold word in it, long enough to be a cell."
    const second = "Then comes a plain sentence, which is also long enough to be its own cell."
    const third = "Last comes a sentence with an italic word in it, and it is long enough too."
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "", x: 72, y: 700, size: 4, spans: [{ text: "First comes a sentence with one " }, { text: "bold", font: "bold" }, { text: ` word in it, long enough to be a cell. ${second} Last comes a sentence with an ` }, { text: "italic", font: "italic" }, { text: " word in it, and it is long enough too." }] },
    ] }] })
    // cut where the Word import's splitter cuts; each cell keeps its own words' looks
    const cut = splitFootnoteAware(`${first} ${second} ${third}`, "sentence").map((seg) => seg.text)
    expect(cut.length).toBeGreaterThan(1)
    const looks = (text: string) => {
      const html = text.replace("bold", "<b>bold</b>").replace("italic", "<i>italic</i>")
      return html === text ? {} : { html }
    }
    expect(await cells(pdf, "sentence")).toEqual(cut.map((text) => ({ context: "Paragraph", type: "text", text, ...looks(text) })))
  })

  it("types text clearly larger than the body as headings, the largest first", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "The Report", x: 72, y: 760, size: 22 },
      { text: "The First Part", x: 72, y: 720, size: 15 },
      { text: "", x: 72, y: 690, spans: [{ text: "Some " }, { text: "body", font: "bold" }, { text: " text." }] },
      { text: "The Second Part", x: 72, y: 650, size: 15 },
      { text: "More body text.", x: 72, y: 620 },
    ] }] })
    expect((await cells(pdf)).map((c) => [c.type, c.context, c.text])).toEqual([
      ["heading", "Heading 1", "The Report"],
      ["heading", "Heading 2", "The First Part"],
      ["text", "Paragraph", "Some body text."],
      ["heading", "Heading 2", "The Second Part"],
      ["text", "Paragraph", "More body text."],
    ])
  })

  it("types a line wholly in small caps as a heading: a small-caps font, or capitals drawn at two sizes", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "Selected Works", x: 72, y: 760, font: "smallCaps" },
      { text: "", x: 72, y: 740, spans: [{ text: "Dawn", font: "italic" }, { text: " for brass quintet." }] },
      { text: "E", x: 72, y: 710 },
      { text: "DUCATION", x: 79.34, y: 710, size: 8.8 },
      { text: "Wheaton College, in Illinois.", x: 72, y: 690 },
    ] }] })
    expect((await cells(pdf)).map((c) => [c.type, c.context, c.text])).toEqual([
      ["heading", "Heading 1", "Selected Works"],
      ["text", "Paragraph", "Dawn for brass quintet."],
      ["heading", "Heading 1", "EDUCATION"],
      ["text", "Paragraph", "Wheaton College, in Illinois."],
    ])
  })

  it("keeps a flush-right date apart from its line, and the line after it apart too", async () => {
    // Sam's CV: "Wheaton College 2022 – May 2026 Wheaton, Illinois Dual degree…"
    const pdf = buildPdf({ pages: [{ runs: [
      { text: BODY, x: 72, y: 760 },
      { text: "Wheaton College", x: 72, y: 740, font: "bold" },
      { text: "2022 – May 2026", x: 480, y: 740, size: 9 },
      { text: "Wheaton, Illinois", x: 72, y: 728, font: "italic" },
      { text: "", x: 72, y: 716, spans: [{ text: "Dual degree: " }, { text: "B.M. Music Composition", font: "bold" }, { text: " and more" }] },
      { text: BODY, x: 72, y: 704 },
    ] }] })
    expect((await cells(pdf)).map((c) => c.text)).toEqual([
      BODY,
      "Wheaton College",
      "2022 – May 2026",
      "Wheaton, Illinois",
      `Dual degree: B.M. Music Composition and more ${BODY}`,
    ])
  })

  // Sam, question 135 (Nov 27): the date stays its own line in the editor, and
  // the exports set it back on its title's line, pushed right with a tab
  it("records which line a flush-right date sat on, for the exports", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: BODY, x: 72, y: 760 },
      { text: "Wheaton College", x: 72, y: 740, font: "bold" },
      { text: "2022 – May 2026", x: 480, y: 740, size: 9 },
      { text: "Wheaton, Illinois", x: 72, y: 728, font: "italic" },
    ] }] })
    const read = await extractPdfImport(pdf, { cellUnit: "paragraph" })
    // by the title line's id: the app stores it as the line's own id
    const title = read.strings[1].id
    expect(read.strings.map((s) => [s.original, s.metadata?.rightTabOf])).toEqual([
      [BODY, undefined],
      ["Wheaton College", undefined],
      ["2022 – May 2026", title],
      ["Wheaton, Illinois", undefined],
    ])
  })

  it("keeps a flush-right date apart when the typesetter fills the gap with one wide space", async () => {
    // pdf.js gives a typesetter's fill as a space piece as wide as the gap
    const pdf = buildPdf({ pages: [{ runs: [
      { text: BODY, x: 72, y: 760 },
      { text: "", x: 72, y: 740, spans: [{ text: "Broadcast Mixer", font: "bold" }] },
      { text: " ", x: 160, y: 740, size: 11 },
      { text: "Sept 2025 – present", x: 470, y: 740, size: 9 },
      { text: BODY, x: 72, y: 728 },
    ] }] })
    expect((await cells(pdf)).map((c) => c.text)).toEqual([BODY, "Broadcast Mixer", "Sept 2025 – present", BODY])
  })

  it("starts a paragraph at a gap a little wider than the lines' own spacing", async () => {
    // Sam's CV: "…6.5 min. Tropics in New York (2024)…" ran together
    const runs: PdfFixtureRun[] = [
      { text: "", x: 72, y: 760, spans: [{ text: "Works", font: "bold" }] },
      { text: BODY, x: 72, y: 740 },
      { text: BODY, x: 72, y: 726 },
      { text: "and string quartet, six and a half minutes.", x: 72, y: 712 },
      { text: "", x: 72, y: 695, spans: [{ text: "Tropics in New York", font: "italic" }, { text: " (2024), for baritone and piano" }] },
      { text: BODY, x: 72, y: 681 },
    ]
    expect((await cells(buildPdf({ pages: [{ runs }] }))).map((c) => c.text)).toEqual([
      "Works",
      `${BODY} ${BODY} and string quartet, six and a half minutes.`,
      `Tropics in New York (2024), for baritone and piano ${BODY}`,
    ])
  })

  it("reads bullet items and numbered items as list items, each label dropped and kept as a tagged list's is", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "", x: 72, y: 760, spans: [{ text: "Skills", font: "bold" }] },
      { text: "•", x: 74, y: 740, size: 8 },
      { text: "", x: 84, y: 740, spans: [{ text: "Production:", font: "bold" }, { text: " Pro Tools and Logic Pro" }] },
      { text: "•", x: 74, y: 726, size: 8 },
      { text: "Piano: advanced", x: 84, y: 726 },
      { text: "1. Mix the flour and the water.", x: 90, y: 706 },
      { text: "2. Knead the dough.", x: 90, y: 692 },
      { text: "Bake it after that.", x: 72, y: 672 },
    ] }] })
    expect(await cells(pdf)).toEqual([
      { context: "Paragraph", type: "text", text: "Skills", html: "<b>Skills</b>" },
      { context: "List Paragraph", type: "text", text: "Production: Pro Tools and Logic Pro", html: "<b>Production:</b> Pro Tools and Logic Pro" },
      { context: "List Paragraph", type: "text", text: "Piano: advanced" },
      { context: "List Paragraph", type: "text", text: "Mix the flour and the water." },
      { context: "List Paragraph", type: "text", text: "Knead the dough." },
      { context: "Paragraph", type: "text", text: "Bake it after that." },
    ])
    // what the exports number the list from (AQU-2680's list metadata)
    const read = await extractPdfImport(pdf, { cellUnit: "paragraph" })
    expect(read.strings.map((s) => [s.metadata?.list, s.metadata?.listLevel, s.metadata?.listLabel])).toEqual([
      [undefined, undefined, undefined],
      ["bullet", 0, "•"],
      ["bullet", 0, "•"],
      // set in further than the bullets, straight after them: a list inside
      // the last bullet, as a tagged list's depth is read (AQU-2680)
      ["number", 1, "1."],
      ["number", 1, "2."],
      [undefined, undefined, undefined],
    ])
  })
})

describe("what formatting does not change", () => {
  // review: a long italic title that fills a whole line of a justified paragraph
  it("keeps a paragraph whole when one of its full lines is wholly italic", async () => {
    // Helvetica's oblique has the regular's widths: every line here is full
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "", x: 72, y: 700, spans: [{ text: BODY.slice(0, 40) }, { text: BODY.slice(40), font: "italic" }] },
      { text: BODY, x: 72, y: 687, font: "italic" },
      { text: BODY, x: 72, y: 674 },
      { text: "", x: 72, y: 661, spans: [{ text: "and on, to " }, { text: "an italic end.", font: "italic" }] },
    ] }] })
    expect((await cells(pdf)).map((c) => c.text)).toEqual([`${BODY} ${BODY} ${BODY} and on, to an italic end.`])
  })

  it("keeps a paragraph's last line wholly in italic when the italic runs on from the line before", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "", x: 72, y: 700, spans: [{ text: BODY.slice(0, 40) }, { text: BODY.slice(40), font: "italic" }] },
      { text: "and the italic ends.", x: 72, y: 687, font: "italic" },
    ] }] })
    expect((await cells(pdf)).map((c) => c.text)).toEqual([`${BODY} and the italic ends.`])
  })

  // review: a page with tightly set lines (a list) and looser body text of the same size
  it("keeps a paragraph whole whose lines sit a little wider apart than other lines on the page", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "", x: 72, y: 780, spans: [{ text: "Contents", font: "bold" }] },
      { text: "First short line.", x: 72, y: 760 },
      { text: "Second short line.", x: 72, y: 748 },
      { text: "Third short line.", x: 72, y: 736 },
      { text: "Fourth short line.", x: 72, y: 724 },
      { text: "Fifth short line.", x: 72, y: 712 },
      { text: BODY, x: 72, y: 690 },
      { text: BODY, x: 72, y: 675.5 },
      { text: BODY, x: 72, y: 661 },
      { text: "and so it ends.", x: 72, y: 646.5 },
    ] }] })
    expect((await cells(pdf)).map((c) => c.text).slice(-1)).toEqual([`${BODY} ${BODY} ${BODY} and so it ends.`])
  })

  // review: a bibliography entry starts with an author's initial and hangs its later lines
  it("reads a hanging entry that starts with an initial as text, not a lettered list item", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "", x: 72, y: 780, spans: [{ text: "Books", font: "bold" }] },
      { text: "A. W. Tozer, The Pursuit of God, a book about seeking God that many people", x: 72, y: 760 },
      { text: "have read.", x: 90, y: 747 },
      { text: "J. I. Packer, Knowing God, another book that many people have read since", x: 72, y: 730 },
      { text: "it came out.", x: 90, y: 717 },
    ] }] })
    const read = await extractPdfImport(pdf, { cellUnit: "paragraph" })
    expect(read.strings.map((s) => [s.context, s.original])).toEqual([
      ["Paragraph", "Books"],
      ["Paragraph", "A. W. Tozer, The Pursuit of God, a book about seeking God that many people have read."],
      ["Paragraph", "J. I. Packer, Knowing God, another book that many people have read since it came out."],
    ])
  })

  it("still reads a lettered list whose letters run on", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "", x: 72, y: 780, spans: [{ text: "Steps", font: "bold" }] },
      { text: "a) Wash the dish.", x: 72, y: 760 },
      { text: "b) Rinse the dish.", x: 72, y: 746 },
    ] }] })
    const read = await extractPdfImport(pdf, { cellUnit: "paragraph" })
    expect(read.strings.map((s) => [s.original, s.metadata?.listLabel])).toEqual([["Steps", undefined], ["Wash the dish.", "a)"], ["Rinse the dish.", "b)"]])
  })

  // review: pdf.js gives a lam-alef's vowel after the alef; the reader moves it
  // back onto the lam, and the looks must stay on their own words
  it("keeps bold on its own word after a vowelled lam-alef", () => {
    const piece = (s: string, x: number, bold = false) => ({ s, x, y: 700, b: 0, w: s.length * 5, h: 11, eol: false, dir: "rtl", ...(bold ? { bold: true } : {}) })
    const pages: PdfPageContent[] = [{ n: 1, box: { x0: 0, y0: 0, x1: 595, y1: 842 }, tree: null, items: [
      piece("لاَ باب باب باب ", 400), piece("كتاب", 300, true), piece(" باب باب", 200),
    ] }]
    const [p] = pdfPagesToParagraphs(pages, (t) => t).paragraphs
    expect(p.runs?.filter((r) => r.marks.has("b")).map((r) => r.text)).toEqual(["كتاب"])
    expect(p.runs?.map((r) => r.text).join("")).toBe(p.text)
  })

  it("types no heading from a drop cap, a single large letter", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "O", x: 72, y: 740, size: 40 },
      { text: "", x: 110, y: 760, spans: [{ text: "nce upon a time there was a " }, { text: "bold", font: "bold" }, { text: " start." }] },
    ] }] })
    expect((await cells(pdf)).every((c) => c.type === "text")).toBe(true)
  })

  it("starts a bullet item at a page's top as its own item, not the previous page's paragraph", async () => {
    const pdf = buildPdf({ pages: [
      { runs: [{ text: "", x: 72, y: 100, spans: [{ text: "The list goes on with " }, { text: "these", font: "italic" }] }] },
      { runs: [{ text: "\u2022", x: 74, y: 760, size: 8 }, { text: "An item", x: 84, y: 760 }] },
    ] })
    expect((await cells(pdf)).map((c) => [c.context, c.text])).toEqual([["Paragraph", "The list goes on with these"], ["List Paragraph", "An item"]])
  })

  it("keeps the looks after a dot leader the reader drops", async () => {
    const pdf = buildPdf({ pages: [{ runs: [
      { text: "", x: 72, y: 700, size: 6, spans: [{ text: "Chapter " }, { text: "One", font: "bold" }, { text: ` ${".".repeat(60)} ` }, { text: "12", font: "italic" }] },
    ] }] })
    expect(await cells(pdf)).toEqual([{ context: "Paragraph", type: "text", text: "Chapter One 12", html: "Chapter <b>One</b> <i>12</i>" }])
  })
})

describe("a tagged PDF typeset with bold and italic fonts", () => {
  it("keeps its tags' headings, its bold and italic words, and its list items", async () => {
    const pdf = buildPdf({
      pages: [{ runs: [
        { text: "Notes", x: 72, y: 760, size: 16, tag: "h", font: "bold" },
        { text: "", x: 72, y: 730, tag: "p", spans: [{ text: "One " }, { text: "italic", font: "italic" }, { text: " word." }] },
        { text: "•", x: 72, y: 710, tag: "l1" },
        { text: "A bullet", x: 84, y: 710, tag: "b1" },
        { text: "1.", x: 72, y: 696, tag: "l2" },
        { text: "A number", x: 84, y: 696, tag: "b2" },
      ] }],
      structure: [{ role: "Document", children: [
        { role: "H1", id: "h" },
        { role: "P", id: "p" },
        { role: "L", children: [{ role: "LI", children: [{ role: "Lbl", id: "l1" }, { role: "LBody", id: "b1" }] }] },
        { role: "L", children: [{ role: "LI", children: [{ role: "Lbl", id: "l2" }, { role: "LBody", id: "b2" }] }] },
      ] }],
    })
    expect(await cells(pdf)).toEqual([
      { context: "Heading 1", type: "heading", text: "Notes", html: "<b>Notes</b>" },
      { context: "Paragraph", type: "text", text: "One italic word.", html: "One <i>italic</i> word." },
      { context: "List Paragraph", type: "text", text: "A bullet" },
      { context: "List Paragraph", type: "text", text: "A number" },
    ])
  })
})

describe("a PDF without a bold, italic or small-caps font", () => {
  const runs: PdfFixtureRun[] = [
    { text: "A Large Title", x: 72, y: 760, size: 22 },
    { text: BODY, x: 72, y: 730 },
    { text: "Wheaton College", x: 72, y: 716 },
    { text: "2022 – May 2026", x: 480, y: 716, size: 9 },
    { text: "•", x: 74, y: 700, size: 8 },
    { text: "An item", x: 84, y: 700 },
  ]

  it("imports exactly as before: no headings, lists or formatting, a flush-right date on its line", async () => {
    expect(await cells(buildPdf({ pages: [{ runs }] }))).toEqual([
      { context: "Paragraph", type: "text", text: "A Large Title" },
      { context: "Paragraph", type: "text", text: `${BODY} Wheaton College 2022 – May 2026` },
      { context: "Paragraph", type: "text", text: "An item" },
    ])
  })

  it("reads the same with its plain font named as with none", () => {
    const pages = (font?: string): PdfPageContent[] => [{
      n: 1, box: { x0: 0, y0: 0, x1: 595, y1: 842 }, tree: null,
      items: runs.map((r) => ({ s: r.text, x: r.x, y: r.y, b: 0, w: r.text.length * (r.size ?? 11) * 0.5, h: r.size ?? 11, eol: false, dir: "ltr", ...(font ? { font } : {}) })),
    }]
    expect(pdfPagesToParagraphs(pages("g_d0_f1"), (t) => t)).toEqual(pdfPagesToParagraphs(pages(), (t) => t))
  })
})
