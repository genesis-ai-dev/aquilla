// AQU-2551 (question 54): a plain Word document written from a file's lines,
// for a file that has no uploaded .docx to write the translation into — a PDF
// source, and any other source without one. The round-trip Word export
// (exporters/docx.ts) still serves a file imported from Word.
//
// What it keeps:
//   * headings stay headings (Title, Heading 1–6, from the line's type and
//     "Heading N" context), so the document re-imports with the same headings;
//   * paragraphs are paragraphs: a paragraph's lines are joined with one
//     space, as the text and Markdown exports join them. A line starts a new
//     paragraph where the import marked one (paragraphStart); a file that
//     carries no paragraph starts joins only lines that share a group, as
//     those exports do;
//   * footnotes become real Word footnotes, from the inline `\f … \f*` notes
//     the Word, PDF and USFM imports carry (any note kind becomes a footnote);
//   * a paragraph whose text reads right-to-left is set right-to-left;
//   * AQU-2799: bold, italic, underlined and struck words stay so (from the
//     translation's own formatting, or the source's when the line falls back
//     to it), and a list item ("List Bullet" / "List Number", what the PDF
//     import names them) stays a bulleted or numbered list item. A numbered
//     item that already starts with its number keeps it and is not numbered
//     again.
// An untranslated line falls back to its source text, as the other exports do.
//
// Valid against the ECMA-376 WordprocessingML schema (document, styles,
// footnotes, settings); see docx-from-lines.test.ts.

import type { CellData } from "@/hooks/useCells"
import { effectiveSourceText } from "@/lib/cell-text"
import { detectStrongTextDirection } from "@/lib/text-direction"
import { htmlToSpans, type Mark } from "./docx-runs"
import { cellLines, type InlineRun } from "./html-blocks"

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

/** AQU-2799: a run of text with the looks it is written in. */
export type LineRun = InlineRun & { looks?: ReadonlySet<Mark> }

/** One paragraph of the document: its style, and its runs in order. */
export interface LinesParagraph {
  /** "Title", "Heading1"…"Heading6", "ListBullet", "ListNumber", or null
   *  for body text. */
  style: string | null
  /** The paragraph's lines; a break inside a line (a poetry line) is a line too. */
  lines: LineRun[][]
}

/** AQU-2799: a list item's context, as the PDF import names it, and the
 *  Word style it is written in. */
const LIST_STYLE: Record<string, string> = { "List Bullet": "ListBullet", "List Number": "ListNumber" }
const isListStyle = (style: string | null) => style === "ListBullet" || style === "ListNumber"
/** A numbered item that already starts with its own number or letter. */
const OWN_NUMBER = /^\(?(?:\d{1,3}|[a-z]|[ivxlc]{1,6})[.)]\s/i

/** The lines' text as the export writes it: the translation, else the source. */
function lineText(cell: CellData): string {
  return (cell.translated || effectiveSourceText(cell) || "").trim()
}

/** AQU-2799: the HTML of the text `lineText` gives, when it has one: the
 *  translation's, or the source's when the line falls back to it unchanged. */
function lineHtml(cell: CellData): string | undefined {
  if (cell.translated) return cell.translatedHtml
  return effectiveSourceText(cell) === cell.original ? cell.originalHtml : undefined
}

/** AQU-2799: the line's runs with their looks, from its HTML. Only for plain
 *  text (no notes or markers) whose HTML holds the same words; otherwise
 *  undefined and the line is written as before. */
function markedLines(text: string, html: string | undefined): LineRun[][] | undefined {
  if (!html) return undefined
  const spans = htmlToSpans(html)
  const squash = (s: string) => s.replace(/\s+/g, " ").trim()
  if (squash(spans.map((sp) => sp.text).join("")) !== squash(text)) return undefined
  if (!spans.some((sp) => sp.marks.size > 0)) return undefined
  const lines: LineRun[][] = [[]]
  for (const sp of spans) {
    sp.text.split("\n").forEach((piece, k) => {
      if (k > 0) lines.push([])
      if (piece) lines[lines.length - 1].push({ kind: "text", text: piece, marks: [], roles: [], looks: sp.marks })
    })
  }
  // the line's outer whitespace goes, as cellLines trims it
  return lines.filter((l) => l.length > 0).map((line) => {
    const out = line.map((r) => ({ ...r }))
    out[0] = { ...out[0], text: out[0].text.replace(/^\s+/, "") }
    out[out.length - 1] = { ...out[out.length - 1], text: out[out.length - 1].text.replace(/\s+$/, "") }
    return out.filter((r) => r.text)
  }).filter((l) => l.length > 0)
}

function paragraphStyle(cell: CellData): string | null {
  return headingStyle(cell) ?? (cell.type === "heading" ? null : LIST_STYLE[cell.context ?? ""] ?? null)
}

function headingStyle(cell: CellData): string | null {
  if (cell.type !== "heading") return null
  if (cell.context === "Title") return "Title"
  const level = Number(/^Heading (\d)$/.exec(cell.context ?? "")?.[1] ?? 1)
  return `Heading${Math.min(6, Math.max(1, level))}`
}

/** Group the lines into paragraphs (see the module comment). */
export function linesToParagraphs(cells: readonly CellData[]): LinesParagraph[] {
  const byStarts = cells.some((c) => c.paragraphStart === true)
  const paragraphs: LinesParagraph[] = []
  let prev: CellData | null = null
  for (const cell of cells) {
    const text = lineText(cell)
    if (!text) continue
    const style = paragraphStyle(cell)
    const { lines } = cellLines(text)
    if (lines.length === 0) continue
    const plain = lines.length === 1 && lines[0].runs.length === 1 && lines[0].runs[0].kind === "text" && lines[0].runs[0].marks.length === 0
    const runs: LineRun[][] = (plain ? markedLines(text, lineHtml(cell)) : undefined) ?? lines.map((l) => l.runs)
    const current = paragraphs[paragraphs.length - 1]
    // a list item cut into several lines is one item
    const continues = current !== undefined && prev !== null
      && style === current.style && (style === null || isListStyle(style))
      && (byStarts ? cell.paragraphStart !== true : Boolean(cell.group) && cell.group === prev.group)
    if (continues) {
      // joined with one space, as the other exports join a paragraph's lines
      const last = current.lines[current.lines.length - 1]
      last.push({ kind: "text", text: " ", marks: [], roles: [] }, ...runs[0])
      current.lines.push(...runs.slice(1))
    } else {
      paragraphs.push({ style, lines: runs })
    }
    prev = cell
  }
  return paragraphs
}

// Characters XML 1.0 cannot hold at all.
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
const escapeXml = (s: string) =>
  s.replace(XML_INVALID, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/** Text runs for a piece of text: tabs and newlines as Word's own elements. */
function textRuns(text: string, rPr: string): string {
  let out = ""
  for (const piece of text.split(/(\t|\r?\n)/)) {
    if (piece === "") continue
    if (piece === "\t") out += `<w:r>${rPr}<w:tab/></w:r>`
    else if (piece === "\n" || piece === "\r\n") out += `<w:r>${rPr}<w:br/></w:r>`
    else out += `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(piece)}</w:t></w:r>`
  }
  return out
}

interface Built {
  documentXml: string
  footnotesXml: string | null
  /** AQU-2799: the numbering part, when a list item is numbered. */
  numberingXml: string | null
}

/** AQU-2799: a run's properties, in the schema's order. */
function runProperties(looks: ReadonlySet<Mark> | undefined, rtl: boolean): string {
  const parts = [
    looks?.has("b") ? "<w:b/>" : "",
    looks?.has("i") ? "<w:i/>" : "",
    looks?.has("s") ? "<w:strike/>" : "",
    looks?.has("u") ? `<w:u w:val="single"/>` : "",
    rtl ? "<w:rtl/>" : "",
  ].join("")
  return parts ? `<w:rPr>${parts}</w:rPr>` : ""
}

/** AQU-2799: Word numbering. Bullets share one list (numId 1); each run of
 *  numbered items is its own list, counting from 1 (numId 2, 3, …). */
const BULLET_NUM = 1
const LIST_INDENT = `<w:ind w:left="720" w:hanging="360"/>`
function numberingPart(numberedLists: number): string {
  const level = (fmt: string, text: string) =>
    `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr>${LIST_INDENT}</w:pPr></w:lvl>`
  let nums = `<w:num w:numId="${BULLET_NUM}"><w:abstractNumId w:val="0"/></w:num>`
  for (let k = 0; k < numberedLists; k++) {
    nums += `<w:num w:numId="${BULLET_NUM + 1 + k}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:numbering xmlns:w="${W_NS}">` +
    `<w:abstractNum w:abstractNumId="0">${level("bullet", "•")}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1">${level("decimal", "%1.")}</w:abstractNum>` +
    `${nums}</w:numbering>`
}

/** The document and footnote parts for these paragraphs. */
export function buildDocxParts(paragraphs: readonly LinesParagraph[]): Built {
  const footnotes: string[] = []
  const body: string[] = []
  let numberedLists = 0
  let usesBullets = false
  let prevStyle: string | null = null
  for (const p of paragraphs) {
    const plain = p.lines.flat().map((r) => r.text).join("")
    const rtl = detectStrongTextDirection(plain) === "rtl"
    // AQU-2799: a list item is numbered by Word, unless it starts with its own number
    let numId: number | null = null
    if (p.style === "ListBullet") { numId = BULLET_NUM; usesBullets = true }
    else if (p.style === "ListNumber" && !OWN_NUMBER.test(plain.trimStart())) {
      if (prevStyle !== "ListNumber") numberedLists++
      numId = BULLET_NUM + numberedLists
    }
    prevStyle = p.style
    const numPr = numId === null ? "" : `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>`
    const pPr = p.style || rtl
      ? `<w:pPr>${p.style ? `<w:pStyle w:val="${p.style}"/>` : ""}${numPr}${rtl ? "<w:bidi/>" : ""}</w:pPr>`
      : ""
    const rPr = rtl ? "<w:rPr><w:rtl/></w:rPr>" : ""
    let runs = ""
    p.lines.forEach((line, i) => {
      if (i > 0) runs += `<w:r>${rPr}<w:br/></w:r>`
      for (const run of line) {
        if (run.kind === "text") {
          runs += textRuns(run.text, run.looks ? runProperties(run.looks, rtl) : rPr)
          continue
        }
        const note = run.text.trim()
        if (!note) continue
        const id = footnotes.length + 1
        footnotes.push(
          `<w:footnote w:id="${id}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/>${detectStrongTextDirection(note) === "rtl" ? "<w:bidi/>" : ""}</w:pPr>` +
          `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>` +
          `<w:r><w:t xml:space="preserve"> ${escapeXml(note)}</w:t></w:r></w:p></w:footnote>`,
        )
        runs += `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`
      }
    })
    body.push(`<w:p>${pPr}${runs}</w:p>`)
  }
  const sectPr = `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>` +
    `<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>${body.join("")}${sectPr}</w:body></w:document>`
  const footnotesXml = footnotes.length === 0 ? null : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:footnotes xmlns:w="${W_NS}" xmlns:r="${R_NS}">` +
    `<w:footnote w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote>` +
    `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
    `${footnotes.join("")}</w:footnotes>`
  const numberingXml = usesBullets || numberedLists > 0 ? numberingPart(numberedLists) : null
  return { documentXml, footnotesXml, numberingXml }
}

const heading = (id: string, name: string, size: number, outline: number | null) =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="${outline === null ? 10 : 9}"/><w:qFormat/>` +
  `<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="120"/>${outline === null ? "" : `<w:outlineLvl w:val="${outline}"/>`}</w:pPr>` +
  `<w:rPr><w:b/><w:bCs/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`

export function stylesXml(lang: string | null): string {
  const langEl = lang ? `<w:lang w:val="${escapeXml(lang)}"/>` : ""
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:styles xmlns:w="${W_NS}">` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/><w:szCs w:val="22"/>${langEl}</w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    `<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>` +
    heading("Title", "Title", 56, null) +
    heading("Heading1", "heading 1", 32, 0) +
    heading("Heading2", "heading 2", 28, 1) +
    heading("Heading3", "heading 3", 26, 2) +
    heading("Heading4", "heading 4", 24, 3) +
    heading("Heading5", "heading 5", 22, 4) +
    heading("Heading6", "heading 6", 22, 5) +
    // AQU-2799: list items; their numbering is set on each item (numPr)
    `<w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr>${LIST_INDENT}<w:contextualSpacing/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="ListNumber"><w:name w:val="List Number"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr>${LIST_INDENT}<w:contextualSpacing/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/>` +
    `<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/>` +
    `<w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>` +
    `</w:styles>`
}

export function settingsXml(hasFootnotes: boolean): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<w:settings xmlns:w="${W_NS}">` +
    (hasFootnotes ? `<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>` : "") +
    `<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>` +
    `</w:settings>`
}

/** A BCP 47 tag Word can carry, or null ("und" and empty carry none). */
function wordLang(lang: string | undefined): string | null {
  const tag = (lang ?? "").trim()
  if (!tag || tag === "und" || !/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(tag)) return null
  return tag
}

export interface DocxFromLinesOptions {
  /** The language the document is written in (the export's target language). */
  lang?: string
}

/** Every part of the package, by its path. */
export function docxFromLinesFiles(cells: readonly CellData[], options?: DocxFromLinesOptions): Record<string, string> {
  const { documentXml, footnotesXml, numberingXml } = buildDocxParts(linesToParagraphs(cells))
  const rels = [
    `<Relationship Id="rId1" Type="${R_NS}/styles" Target="styles.xml"/>`,
    `<Relationship Id="rId2" Type="${R_NS}/settings" Target="settings.xml"/>`,
    ...(footnotesXml ? [`<Relationship Id="rId3" Type="${R_NS}/footnotes" Target="footnotes.xml"/>`] : []),
    ...(numberingXml ? [`<Relationship Id="rId4" Type="${R_NS}/numbering" Target="numbering.xml"/>`] : []),
  ]
  const overrides = [
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`,
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>`,
    `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>`,
    ...(footnotesXml ? [`<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>`] : []),
    ...(numberingXml ? [`<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>`] : []),
  ]
  const head = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
  return {
    "[Content_Types].xml": `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}</Types>`,
    "_rels/.rels": `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${R_NS}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`,
    "word/document.xml": documentXml,
    "word/styles.xml": stylesXml(wordLang(options?.lang)),
    "word/settings.xml": settingsXml(footnotesXml !== null),
    ...(footnotesXml ? { "word/footnotes.xml": footnotesXml } : {}),
    ...(numberingXml ? { "word/numbering.xml": numberingXml } : {}),
  }
}

/** The Word document, zipped. */
export async function exportDocxFromLines(cells: readonly CellData[], options?: DocxFromLinesOptions): Promise<Blob> {
  const { default: JSZip } = await import("jszip")
  const zip = new JSZip()
  const files = docxFromLinesFiles(cells, options)
  // [Content_Types].xml first, as Word writes it.
  for (const name of Object.keys(files)) zip.file(name, files[name])
  const bytes = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE", mimeType: DOCX_MIME })
  return new Blob([bytes], { type: DOCX_MIME })
}
