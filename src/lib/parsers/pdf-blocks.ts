// AQU-2551: turn what pdf.js reads off a PDF's pages into paragraphs.
//
// Pure: no pdf.js, no DOM. `pdf.ts` reads each page's positioned text pieces,
// marked-content brackets and structure tree with pdf.js and hands them here.
// The feasibility study (Nov 12) measured this logic on a 58-page Word PDF
// against the Word import of the same document.
//
// Two readers, one per kind of PDF:
//
//  - A TAGGED PDF (one saved from Word, InDesign…) is read by its tags. Each
//    tagged block (P, H1–H6, LI, table cell, caption, TOC line) is one
//    paragraph; headings are typed from their tags. Blocks are placed in the
//    order their text is drawn on the page, which fixes the places where a
//    producer's tag order differs from the printed order. Running headers,
//    footers and page numbers are Artifacts and never reached; list labels
//    (Lbl: bullets and generated numbers) are dropped, as the Word import
//    never sees Word's generated numbers (question 55). This is decided page
//    by page: a page with no tags, or whose tags reach little of its text, is
//    read by its layout, so a page added to a tagged PDF keeps its text.
//  - An UNTAGGED PDF is read by its layout: lines from positions, paragraphs
//    from gaps, indents and size changes. Lines in the top or bottom tenth of
//    the page that repeat on three or more pages, and lone page numbers, are
//    dropped; so are dot leaders and leading bullet glyphs. Columns are kept
//    in order. Sam's pick (critique, Nov 12): no headings at all, because
//    guessing them from text size gave 16 false headings in one document.
//    AQU-2799 (Sam's ticket): a PDF typeset with formatting fonts does get
//    headings, from text clearly larger than the body (see below).
//
// Then the same text rules for either reader:
//  1. Spacing: a line end or a visible gap between two pieces is one space. A
//     hyphen at a line end joins the word only when the joined word appears
//     unbroken elsewhere in the document ("col-|umns" → "columns", but
//     "non-|commercial" stays). A dash at a line end that is attached to its
//     word ("57–|58") takes no space.
//  2. Page continuation: a paragraph cut by a page (or column) foot
//     mid-sentence continues on the next.
//  Plus: the right-to-left mark repair (pdf.js reverses a right-to-left run
//  as a whole, so each letter's vowel marks land before it; they are put back
//  after their letter), and the Word import's footnote rule: a footnote goes in
//  at its mark, as an inline `\f + \ft …\f*` marker.
//
// AQU-2799: formatting. A PDF typeset with a bold, italic or small-caps font
// (read from each piece's font name, see pdf.ts) is read with its formatting;
// any other PDF imports as before. On top of AQU-2680's whole-paragraph bold
// and italic and tagged lists, formatting is:
//  - bold and italic words, kept as the Word import keeps them (`<b>`, `<i>`);
//  - headings: an untagged page's text clearly larger than the body text, or
//    a line wholly in small caps (a small-caps font, or capitals drawn at two
//    sizes); a tagged page keeps its tags' headings;
//  - an untagged page's bullet and numbered list items (a bullet glyph, or
//    "1." / "a)" with an indent), with their label dropped and kept, as a
//    tagged list's are;
//  - paragraph breaks the layout reader missed: a line wholly in one look
//    (all bold, all italic, all small caps) beside a line in another, a
//    vertical gap a little wider than the lines' own spacing, and a part of a
//    line set flush right after a wide gap (a date), which is its own
//    paragraph instead of running into its line.
// Exact fonts, sizes, colours, tables and columns stay plain.

/** One positioned text piece, as pdf.js gives it (transform[4], [5], …). */
export interface PdfTextPiece {
  s: string
  x: number
  y: number
  /** transform[1]: non-zero for rotated text. */
  b: number
  w: number
  h: number
  eol: boolean
  dir: string
  /** AQU-2680: pdf.js's name for the piece's font (its `fontName`). */
  font?: string
  /** AQU-2680: set in a bold or an italic face (from its font's name). */
  bold?: boolean
  italic?: boolean
  /** AQU-2799: set in a small-caps face (from its font's name). */
  smallCaps?: boolean
  /** AQU-2799: rebuilt in reading order from a line drawn in visual order
   *  (see `readingOrder`): its text needs no right-to-left repair. */
  ordered?: boolean
  /** AQU-2799: a later piece of such a line. It continues the piece before
   *  it, which it need not sit beside: no jump starts a line before it and no
   *  gap adds a space (the rebuilt line has its spaces). */
  cont?: boolean
}

/** AQU-2799: what a font's name says about its look. */
export interface PdfFontLook {
  bold: boolean
  italic: boolean
  smallCaps: boolean
}

/** AQU-2799: a stretch of a paragraph's text in one look. */
export interface PdfTextRun {
  text: string
  marks: ReadonlySet<"b" | "i">
}

/** A marked-content bracket from `getTextContent({ includeMarkedContent })`. */
export type PdfMarkedContent =
  | { mc: "begin"; id: string | null; tag: string | null }
  | { mc: "end" }

export type PdfPageItem = PdfTextPiece | PdfMarkedContent

/** pdf.js `getStructTree()` node: an element (role, children) or a leaf
 *  (`type: "content"` with the marked-content id it owns). */
export interface PdfStructNode {
  role?: string
  type?: string
  id?: string
  alt?: string
  children?: PdfStructNode[]
}

export interface PdfPageContent {
  /** 1-based page number. */
  n: number
  /** The page's box in the PDF's own coordinates, which text positions use
   *  (pdf.js `page.view`): it need not start at zero, and a rotated page's
   *  box is not swapped. */
  box: { x0: number; y0: number; x1: number; y1: number }
  items: PdfPageItem[]
  tree: PdfStructNode | null
}

/** AQU-2680: a tagged list item: bulleted or numbered (from its dropped
 *  label), and how deep it is nested (0 = a top-level item). */
export interface PdfListItem {
  /** AQU-2680 review finding 7: "none" for an item with no label (its text
   *  may carry its own "1)"); the export adds no bullet or number to it. */
  kind: "bullet" | "number" | "none"
  level: number
  /** AQU-2680 review findings 2, 3 and 7: the dropped label as printed ("1.",
   *  "a)", "1.1.3.", "iv."); none on an item that has no label. */
  label?: string
  /** AQU-2680 review finding 1: how far the label sits from the page's
   *  starting edge (the right edge for right-to-left text), in points. Used
   *  for the depth, then dropped. */
  indent?: number
}

export interface PdfParagraph {
  text: string
  /** "Title", "Heading 1"…"Heading 6", "Heading" for a heading; null otherwise. */
  heading: string | null
  /** A tagged PDF's list items; AQU-2799: and an untagged page's, in a PDF
   *  typeset with formatting fonts. */
  list?: PdfListItem
  /** AQU-2680: every piece of the paragraph's text is bold (or italic).
   *  Set only when the whole paragraph is: a word in a sentence has no place
   *  in the translated sentence. */
  bold?: true
  italic?: true
  /** The page the paragraph starts on (1-based). */
  page: number
  /** AQU-2799: the paragraph's text in runs of one look (their texts join
   *  to `text`), when some of it is bold or italic. */
  runs?: PdfTextRun[]
  /** AQU-2799 (Sam, question 135): a part of the line before's line, set
   *  flush with the column's end (a date beside its title). Its own
   *  paragraph here; the exports set it back on that line, at the right. */
  rightOfPrevious?: true
}

export interface PdfReadResult {
  paragraphs: PdfParagraph[]
  /** True when the tagged reader was used. */
  tagged: boolean
}

/** A footnote marker in the Word import's inline form (createUsfmFootnoteMarker). */
export type FootnoteMarker = (text: string) => string

const isPiece = (it: PdfPageItem | NotePart): it is PdfTextPiece => "s" in it
/** A footnote put in at its mark; `eol` is the mark's own line end. */
type NotePart = { note: string; eol?: boolean }
type Part = PdfTextPiece | NotePart

const BLOCK_ROLES = new Set(["P", "H", "H1", "H2", "H3", "H4", "H5", "H6", "Title", "Caption", "TOCI", "LI", "TH", "TD", "BlockQuote", "BibEntry", "Code", "Index"])
const HEADING_ROLE = /^(H[1-6]?|Title)$/
/** A paragraph that ends with one of these ended its sentence. */
const END_PUNCT = /[.!?:;"”’)\]…»]$/
/** Share of a page's text the tags must cover for the tagged reader to be used. */
const MIN_TAG_COVERAGE = 0.8

/** AQU-2799: a font's look from its name ("ABCDEF+Minion-BoldIt",
 *  "TimesNewRomanPS-ItalicMT", "EBGaramond-SemiBold", "CMBX10", "CMCSC10",
 *  "Minion-RegularSC"). The subset prefix is dropped. */
export function fontLook(name: string): PdfFontLook {
  const n = name.replace(/^[A-Z]{6}\+/, "")
  const cm = /^(?:CM|LM)([A-Z]+)\d/.exec(n)?.[1] ?? ""
  // review: "SC" after a Chinese family's name is Simplified Chinese
  // ("NotoSansSC", "SourceHanSerifSC"), not small caps
  const chinese = /(?:Sans|Serif|Han|Hei|Song|Kai|Ming|Mono)[-_ ]?(?:SC|TC|HK|CN)(?:$|[-_\d])/i.test(n)
  return {
    // review: "demi" as a weight starts its word ("Futura-Demi", "DemiBold"),
    // never inside one ("Academica")
    bold: /bold|black|heavy|(?:^|[-_,\s])(?:demi(?!-?light)|Bd|Blk|Hv)(?:It)?(?:$|[-_\d]|[A-Z])/i.test(n) || /Demi(?!-?[Ll]ight)/.test(n) || /^(?:BX|B)(?:TI|SL)?$/.test(cm),
    // TeX's math italic (CMMI) sets formulas, not emphasis
    italic: /italic|oblique|kursiv|slanted|(?:^|[-_,\s]|Bold|Bd|Semibold|Regular|Light|Medium)(?:It|Ita|Ital)(?:$|[-_\d])/i.test(n) || /^(?:TI|SL|BXTI|BXSL)$/.test(cm),
    smallCaps: /small\s?caps|smcp/i.test(n) || (!chinese && /(?:^|[a-z\d_-])SC(?:$|[-_\d])/.test(n)) || cm === "CSC",
  }
}

/** AQU-2799: a piece's look as a short key: "b", "i", "c" (small caps), combined. */
const pieceKey = (p: PdfTextPiece) => `${p.bold ? "b" : ""}${p.italic ? "i" : ""}${p.smallCaps ? "c" : ""}`

/** AQU-2799: a whole stretch's look: its key when every piece with ink has
 *  that look, "mixed" otherwise ("" is plain). */
function wholeLook(pieces: readonly PdfTextPiece[]): string {
  let key: string | null = null
  for (const p of pieces) {
    if (!p.s.trim()) continue
    const k = pieceKey(p)
    if (key === null) key = k
    else if (key !== k) return "mixed"
  }
  return key ?? ""
}

/** AQU-2799: a list item's leading label, as the layout reader sees it. */
const BULLET_START = /^[•●▪◦○■]/
const NUMBER_START = /^\(?(?:\d{1,3}|[a-z])[.)]\s/i

/** AQU-2799: the paragraph's text in runs of one look. Each character takes
 *  the look of the piece it came from: the pieces' characters are matched to
 *  the text's in order, skipping what the reader dropped (a list label, a
 *  line end's hyphen, a heading's number); a character the reader added takes
 *  the look before it, and a space the look of both its neighbours when they
 *  share one. Undefined when nothing is bold or italic, or the paragraph
 *  holds a footnote (the Word import keeps no looks there either). */
function textRuns(text: string, pieces: readonly PdfTextPiece[]): PdfTextRun[] | undefined {
  if (text.includes("\\f ")) return undefined
  const src: { c: string; k: string }[] = []
  for (const p of pieces) {
    const k = `${p.bold ? "b" : ""}${p.italic ? "i" : ""}`
    for (const c of p.s) if (!/\s/.test(c)) src.push({ c, k })
  }
  if (!src.some((s) => s.k)) return undefined
  const chars = [...text]
  const ink = chars.filter((c) => !/\s/.test(c))
  /** True when the text's ink from `q` on matches the pieces' from `t` on,
   *  for a few characters: a safe place to pick up again after a long
   *  stretch the reader dropped (a dot leader). */
  const resumes = (q: number, t: number) => {
    for (let d = 0; d < 4 && q + d < ink.length; d++) if (src[t + d]?.c !== ink[q + d]) return false
    return true
  }
  const keys: (string | null)[] = []
  let j = 0
  let q = 0
  let last = ""
  for (const c of chars) {
    if (/\s/.test(c)) { for (let u = 0; u < c.length; u++) keys.push(null); continue }
    let found = -1
    for (let t = j; t < Math.min(src.length, j + 12) && found < 0; t++) if (src[t].c === c) found = t
    for (let t = j + 12; t < Math.min(src.length, j + 400) && found < 0; t++) if (resumes(q, t)) found = t
    if (found >= 0) { last = src[found].k; j = found + 1 }
    q++
    for (let u = 0; u < c.length; u++) keys.push(last)
  }
  // a whitespace character: its neighbours' look when they share one
  const resolved = keys.map((key, k) => {
    if (key !== null) return key
    let a = k - 1
    while (a >= 0 && keys[a] === null) a--
    let b = k + 1
    while (b < keys.length && keys[b] === null) b++
    return a >= 0 && b < keys.length && keys[a] === keys[b] ? keys[a]! : ""
  })
  const runs: PdfTextRun[] = []
  let start = 0
  for (let k = 1; k <= text.length; k++) {
    if (k < text.length && resolved[k] === resolved[start]) continue
    runs.push({ text: text.slice(start, k), marks: new Set([...resolved[start]] as ("b" | "i")[]) })
    start = k
  }
  return runs.some((r) => r.marks.size > 0) ? runs : undefined
}

/** pdf.js puts a right-to-left run's combining marks before their letter.
 *  AQU-2551 review finding 10: decided for the whole piece, not by its first
 *  character. No word starts with a mark, so a right-to-left piece in which
 *  any word does ("ספר ְּבֵראִׁשית", " ְּבֵראִׁשית") is in pdf.js's reversed
 *  order and is repaired; one in which none does ("לֹא" in a Word PDF) is
 *  already in reading order. */
const MARK_AT_WORD_START = /(?:^|\s)\p{Mn}/u
/**
 * AQU-2551 review finding 7. `perGlyph`: the page draws its right-to-left
 * text one glyph at a time (see `drawnPerGlyph`), so a piece is one glyph and
 * its marks. A glyph that stands for several letters (Geeza Pro's lam-meem in
 * "المدرسة", the "الله" ligature) had its text reversed by pdf.js with the
 * run: it is reversed back. Then presentation forms become their letters.
 */
function repairRtl(piece: PdfTextPiece, perGlyph: boolean, script: ArabicScript): PdfTextPiece {
  let s = piece.s
  if (piece.dir === "rtl" && !piece.ordered) {
    if (perGlyph && SEVERAL_LETTER_GLYPH.test(s)) s = unreverseGlyph(s)
    else if (MARK_AT_WORD_START.test(s)) s = s.replace(/(\p{Mn}+)(\p{L})/gu, "$2$1")
  }
  s = normalizePresentationForms(s, script)
  return s === piece.s ? piece : { ...piece, s }
}

/** One glyph's text as pdf.js gives it reversed: its marks, then two or more letters. */
const SEVERAL_LETTER_GLYPH = /^\p{Mn}*\p{L}{2,}$/u
const SHADDA = "\u0651"

/** A several-letter glyph's text back in reading order. Its letters are
 *  reversed; its marks (in drawing order once reversed) go to its letters
 *  from the last back, a shadda sharing its letter with one vowel, as Arabic
 *  writes it: "َْني" → "يْنَ", "َِّهلل" → "للَّهِ". */
function unreverseGlyph(s: string): string {
  const chars = [...s].reverse()
  const letters = chars.filter((c) => /\p{L}/u.test(c))
  const marks = chars.filter((c) => /\p{Mn}/u.test(c))
  const groups: string[][] = []
  for (const m of marks) {
    const last = groups[groups.length - 1]
    if (last && last.length === 1 && (last[0] === SHADDA) !== (m === SHADDA)) last.push(m)
    else groups.push([m])
  }
  const onLetter = letters.map(() => "")
  for (let g = groups.length - 1, k = letters.length - 1; g >= 0; g--, k = Math.max(0, k - 1)) {
    onLetter[k] = groups[g].join("") + onLetter[k]
  }
  return letters.map((l, i) => l + onLetter[i]).join("")
}

/** Arabic presentation forms (U+FB50–FDFF, U+FE70–FEFF), which Arial and
 *  Times map their glyphs to, as the letters they show (NFKC). A mark's own
 *  form decomposes with a space or a tatweel before the mark; both go.
 *  AQU-2551 re-review finding 2 (question 79): Arial and Times draw the
 *  Arabic yeh as the Persian yeh (U+06CC, or its forms) and the Arabic heh as
 *  the Urdu heh (U+06BE, or its forms; at a word's start Arial gives the
 *  letter itself). So, once the forms are letters: outside an Urdu document
 *  the Urdu heh is the Arabic heh, and outside a Persian or Urdu one the
 *  Persian yeh is the Arabic yeh. */
function normalizePresentationForms(s: string, script: ArabicScript): string {
  let out = /[\uFB50-\uFDFF\uFE70-\uFEFF]/.test(s)
    ? s.replace(/[\uFB50-\uFDFF\uFE70-\uFEFF]/g, (c) => c.normalize("NFKC").replace(/^[ \u0640]+(?=\p{Mn})/u, ""))
    : s
  if (script !== "urdu") out = out.replace(/\u06BE/g, "\u0647")
  if (script === "arabic") out = out.replace(/\u06CC/g, "\u064A")
  return out
}

/** AQU-2551 re-review finding 5: a lam-alef glyph (Arial's U+FEFB) carries
 *  its lam's vowel, and pdf.js gives it after the pair, on the alef. A bare
 *  alef takes no vowel or shadda (only a fathatan), so marks after a lam-alef
 *  go back on the lam: "لاَ" → "لَا", "إِلاَّ" → "إِلَّا". Run on the whole
 *  text, as a zero-width piece can carry the marks. */
const lamAlefMarks = (s: string) => s.replace(/\u0644\u0627([\u064C-\u0652]+)/g, "\u0644$1\u0627")

/** Which language an Arabic-script document is in, as far as its yeh and heh
 *  go (re-review finding 2). */
type ArabicScript = "arabic" | "persian" | "urdu"
/** Letters only Urdu uses, of the three: ٹ ڈ ڑ ں ے and the like. */
const URDU_LETTERS = /[\u0679\u0688\u0691\u06BA\u06BB\u06C1-\u06C3\u06D2\u06D3]/
/** Letters Persian (and Urdu) use and Arabic lacks: پ چ ژ گ, and the keheh ک. */
const PERSIAN_LETTERS = /[\u067E\u0686\u0698\u06AF\u06A9]/

/** Decided once for the whole document, from every page's text. */
function documentScript(pages: readonly PdfPageContent[]): ArabicScript {
  let persian = false
  for (const page of pages) for (const it of page.items) {
    if (!isPiece(it)) continue
    const s = it.s.normalize("NFKC")
    if (URDU_LETTERS.test(s)) return "urdu"
    if (PERSIAN_LETTERS.test(s)) persian = true
  }
  return persian ? "persian" : "arabic"
}

/** True when the page's right-to-left text is drawn one glyph a piece: most
 *  of its right-to-left pieces hold one letter. Then a piece with several
 *  letters is one glyph that stands for them. */
function drawnPerGlyph(page: PdfPageContent): boolean {
  let pieces = 0, single = 0
  for (const it of page.items) {
    if (!isPiece(it) || it.dir !== "rtl") continue
    const letters = it.s.match(/\p{L}/gu)?.length ?? 0
    if (letters === 0) continue
    pieces++
    if (letters === 1) single++
  }
  return pieces >= 8 && single >= 0.7 * pieces
}

// ─── lines drawn in visual order (AQU-2799) ─────────────────────────────────

/** Letters of the right-to-left scripts. */
const RTL_LETTER = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u
/** A piece of vowel marks only (pdf.js may put a space before them; a
 *  shadda with its vowel can come as one presentation form, U+FC5E–FC63). */
const MARKS_ONLY = /^\s*\p{M}+\s*$/u
const marksOnly = (s: string) => MARKS_ONLY.test(s.normalize("NFKC").replace(/\u0640/g, ""))

/** A piece's direction for reordering: R (right-to-left letters), L (other
 *  letters, or digits, which keep their order on a right-to-left line), or N. */
function strongOf(s: string): "R" | "L" | "N" {
  let r = 0, l = 0
  for (const c of s) {
    if (/\p{L}/u.test(c)) { if (RTL_LETTER.test(c)) r++; else l++ }
    else if (/\p{Nd}/u.test(c)) l++
  }
  return r > 0 && r >= l ? "R" : l > 0 ? "L" : "N"
}

/**
 * AQU-2799 (Sam, Nov 27): Chrome (Skia) draws a right-to-left line in visual
 * order: left to right, one glyph a piece, Arabic letters as presentation
 * forms, each vowel mark its own glyph drawn before its letter. pdf.js gives
 * the pieces in that order, so the line read backwards ("تقرير الترجمة" as
 * "ةمجرتلر ايرقت"). A Mac or Word PDF draws in reading order, right to left.
 *
 * So the order is decided from where the glyphs sit: a stretch of one line
 * whose right-to-left pieces run left to right is rebuilt in reading order.
 * Its marks go on their letter (the next glyph drawn; within a glyph of
 * several letters, the lam-alef or "الله", the letter under the mark), its
 * spaces come from the gaps between glyphs (pdf.js adds false ones beside
 * marks), and its runs are put in reading order as the bidi algorithm does:
 * on a right-to-left line the runs read right to left and an English run or
 * number left to right, and on a left-to-right line only its right-to-left
 * runs turn. Every other line is left as drawn.
 */
function readingOrder(page: PdfPageContent, script: ArabicScript): PdfPageContent {
  if (!page.items.some((it) => isPiece(it) && it.dir === "rtl")) return page
  // each piece's owner: its marked-content id and whether it is an Artifact,
  // so a stretch never mixes two tagged blocks
  const owner: string[] = []
  const stack: { id: string | null; tag: string | null }[] = []
  page.items.forEach((it, i) => {
    if (!isPiece(it)) { if (it.mc === "begin") stack.push({ id: it.id, tag: it.tag }); else stack.pop(); return }
    let id = ""
    for (let k = stack.length - 1; k >= 0; k--) if (stack[k].id) { id = stack[k].id!; break }
    owner[i] = `${id}|${stack.some((e) => e.tag === "Artifact") ? "a" : ""}`
  })
  // one slot per item; a rebuilt stretch fills its first piece's slot
  const out: PdfPageItem[][] = page.items.map((it) => [it])
  let run: number[] = []
  let ink: PdfTextPiece | null = null
  let changed = false
  const close = () => {
    if (run.length > 1) {
      const pieces = run.map((i) => page.items[i] as PdfTextPiece)
      const rebuilt = drawnLeftToRight(pieces) ? rebuildLine(pieces, script) : null
      if (rebuilt) {
        run.forEach((i) => { out[i] = [] })
        out[run[0]] = rebuilt
        changed = true
      }
    }
    run = []
    ink = null
  }
  page.items.forEach((it, i) => {
    if (!isPiece(it)) return
    if (!it.s || Math.abs(it.b) > 0.01) { close(); return }
    const blank = !it.s.trim() || marksOnly(it.s)
    const h = Math.max(it.h, ink?.h ?? 0, 1)
    // a mark or a space need only be on the line; a glyph also near the last
    const joins = run.length > 0 && owner[i] === owner[run[0]]
      && (!ink || (Math.abs(it.y - ink.y) <= 0.45 * h && (blank || gapBetween(ink, it) <= 3 * h)))
    if (!joins) close()
    run.push(i)
    if (!blank) ink = it
  })
  close()
  return changed ? { ...page, items: out.flat() } : page
}

/** True when the stretch's right-to-left pieces are drawn left to right. */
function drawnLeftToRight(pieces: readonly PdfTextPiece[]): boolean {
  let inc = 0, dec = 0
  let prev: PdfTextPiece | null = null
  for (const p of pieces) {
    if (!p.s.trim() || marksOnly(p.s) || p.w <= 0) continue
    const k = strongOf(p.s)
    if (k === "L") { prev = null; continue }
    if (k !== "R") continue
    if (prev) { if (p.x + p.w / 2 > prev.x + prev.w / 2) inc++; else dec++ }
    prev = p
  }
  return inc > 0 && inc >= 3 * dec
}

/** The stretch in reading order (see `readingOrder`), or null when it has no ink. */
function rebuildLine(pieces: readonly PdfTextPiece[], script: ArabicScript): PdfTextPiece[] | null {
  type Glyph = PdfTextPiece & { k: "R" | "L" | "N" }
  const glyphs: Glyph[] = []
  const pending: PdfTextPiece[] = []
  const eol = pieces.some((p) => p.eol)
  const putMark = (g: Glyph, m: PdfTextPiece) => {
    const marks = normalizePresentationForms(m.s, script).replace(/[^\p{M}]/gu, "")
    const chars = [...g.s]
    const letters = chars.flatMap((c, j) => (/\p{L}/u.test(c) ? [j] : []))
    if (!letters.length) { g.s += marks; return }
    // the letter under the mark: right-to-left letters run from the right
    const at = g.w > 0 ? (g.k === "R" ? g.x + g.w - m.x : m.x - g.x) / g.w : 0
    let j = letters[Math.min(letters.length - 1, Math.max(0, Math.floor(at * letters.length)))]
    while (j + 1 < chars.length && /\p{M}/u.test(chars[j + 1])) j++
    chars.splice(j + 1, 0, marks)
    g.s = chars.join("")
  }
  for (const p of pieces) {
    if (!p.s.trim()) continue // pdf.js's spaces; the gaps give the real ones
    if (marksOnly(p.s)) { pending.push(p); continue }
    let s = normalizePresentationForms(p.s, script)
    // pdf.js reversed the piece's glyphs, so its marks came before their letter
    if (MARK_AT_WORD_START.test(s)) s = s.replace(/(\p{Mn}+)(\p{L})/gu, "$2$1")
    const g: Glyph = { ...p, s, eol: false, ordered: true, k: strongOf(s) }
    for (const m of pending.splice(0)) putMark(g, m)
    glyphs.push(g)
  }
  if (!glyphs.length) return null
  for (const m of pending) putMark(glyphs[glyphs.length - 1], m)
  glyphs.sort((a, b) => a.x - b.x)
  // the spaces: a visible gap between two glyphs
  const seen: Glyph[] = []
  glyphs.forEach((g, n) => {
    const a = glyphs[n - 1]
    if (a && g.x - (a.x + a.w) > 0.15 * Math.max(a.h, g.h, 1) && !/\s$/.test(a.s) && !/^\s/.test(g.s)) {
      seen.push({ ...a, s: " ", x: a.x + a.w, w: g.x - (a.x + a.w), dir: "ltr", k: "N", bold: undefined, italic: undefined, smallCaps: undefined })
    }
    seen.push(g)
  })
  // bidi levels: the line's direction from its letters, a neutral between
  // two runs of one direction takes it, else the line's
  const letters = (k: "R" | "L") => seen.reduce((n, g) => n + (g.k === k ? (g.s.match(/[\p{L}\p{Nd}]/gu)?.length ?? 0) : 0), 0)
  const rtl = letters("R") > letters("L")
  const base = rtl ? 1 : 0
  const strong = seen.map((g) => g.k)
  const level = strong.map((_, n) => {
    let k = strong[n]
    if (k === "N") {
      let a = n - 1, b = n + 1
      while (a >= 0 && strong[a] === "N") a--
      while (b < seen.length && strong[b] === "N") b++
      k = a >= 0 && b < seen.length && strong[a] === strong[b] ? strong[a] : "N"
    }
    return k === "R" ? 1 : k === "L" ? (rtl ? 2 : 0) : base
  })
  const order = seen.map((_, n) => n)
  for (let lv = Math.max(...level); lv >= 1; lv--) {
    for (let n = 0; n < order.length; ) {
      if (level[order[n]] < lv) { n++; continue }
      let e = n
      while (e < order.length && level[order[e]] >= lv) e++
      const span = order.slice(n, e).reverse()
      order.splice(n, e - n, ...span)
      n = e
    }
  }
  return order.map((n, i) => {
    const { k: _k, ...g } = seen[n]
    return { ...g, ordered: true, ...(i > 0 ? { cont: true } : {}), eol: eol && i === order.length - 1 }
  })
}

/** Dot leaders (TOC lines) become one space; every whitespace run one space. */
const clean = (s: string) => s.replace(/\s*\.{5,}\s*/g, " ").replace(/\s+/g, " ").trim()

/** Word's heading numbers ("2.1.1.", "1.1. ", "3.1 ") are printed in a tagged
 *  PDF's heading text, not in a Lbl. Drop them, as the Word import never sees
 *  them (question 55). A bare number with no dot ("1 Corinthians") stays. */
const stripHeadingNumber = (s: string) => s.replace(/^(?:\d{1,3}(?:\.\d{1,2})+\.?|\d{1,3}\.)(?=\s|\p{L})\s*/u, "")

/** Inline notes (and a layout line's raised footnote mark) at a text's end,
 *  which say nothing about whether its sentence ended. */
// eslint-disable-next-line no-control-regex -- U+0001 / U+0002 are MARK_OPEN / MARK_CLOSE, the footnote-mark sentinels
const TRAILING_NOTES = /(?:\s*\\f\s(?:(?!\\f\*)[\s\S])*\\f\*|\s*\u0001\d+\u0002)+\s*$/
/** True when the text ends its sentence, ignoring notes after the full stop. */
const endsSentence = (text: string) => END_PUNCT.test(text.replace(TRAILING_NOTES, "").trim())

/** The gap between two pieces, in either reading direction. */
const gapBetween = (a: PdfTextPiece, b: PdfTextPiece) => Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w))
/** AQU-2551: a zero-width piece (marks drawn on their own) sits on the letter
 *  it is nearer. True when that is the next piece: Hebrew points drawn just
 *  before their letter, so the next piece is the same word. A shadda drawn
 *  after its letter (vowelled Arabic) is nearer that letter, and the next gap
 *  is measured from the letter. */
const marksOnNext = (mark: PdfTextPiece, letter: PdfTextPiece, next: PdfTextPiece) => gapBetween(mark, next) < gapBetween(letter, mark)

class TextJoiner {
  private readonly words = new Set<string>()

  constructor(pages: readonly PdfPageContent[]) {
    for (const page of pages) for (const it of page.items) {
      if (!isPiece(it)) continue
      for (const w of it.s.toLowerCase().match(/\p{L}+/gu) ?? []) this.words.add(w)
    }
  }

  /** `left` ends in "letter-": drop the hyphen when the joined word appears
   *  unbroken elsewhere in the document. A soft hyphen always joins. */
  joinHyphen(left: string, right: string): string {
    if (left.endsWith("­")) return left.slice(0, -1) + right
    const a = /(\p{L}+)-$/u.exec(left)
    const b = /^(\p{L}+)/u.exec(right)
    if (a && b && this.words.has((a[1] + b[1]).toLowerCase())) return left.slice(0, -1) + right
    return left + right
  }

  /** Join a run of pieces (and inline notes) into one string. */
  join(parts: readonly Part[]): string {
    let s = ""
    let prev: PdfTextPiece | null = null
    let mark: PdfTextPiece | null = null
    let pendingBreak = false
    for (const it of parts) {
      if (!isPiece(it)) {
        // the note sits right after its word, as the Word import puts it
        s = s.replace(/\s+$/, "") + it.note
        if (it.eol && !/\s$/.test(s)) s += " "
        prev = null
        mark = null
        pendingBreak = false
        continue
      }
      if (it.s) {
        if (pendingBreak) {
          pendingBreak = false
          s = this.joinHyphen(s, it.s).slice(0, -it.s.length || undefined)
        } else if (prev && prev.w > 0 && it.w > 0 && !it.cont && !/\s$/.test(s) && !/^\s/.test(it.s) && !(mark && marksOnNext(mark, prev, it))) {
          // Two pieces on one baseline with a visible gap, in either reading
          // direction, and no space between them: one space.
          const h = Math.max(it.h, prev.h, 1)
          const gap = gapBetween(prev, it)
          if (Math.abs(it.y - prev.y) < 0.3 * h && gap > 0.15 * h) s += " "
        }
        s += it.s
        // AQU-2551 re-review finding 5: a zero-width piece (a shadda drawn on
        // its own) is no position to measure the next gap from
        if (it.w > 0 || !prev) { prev = it; mark = null } else mark = it
      }
      if (it.eol) {
        if (/\p{L}[-­]$/u.test(s)) { pendingBreak = true; continue }
        // A dash attached to its word ("57–") runs on without a space.
        if (/\S[–—]$/u.test(s)) continue
        if (!/\s$/.test(s)) s += " "
      }
    }
    return s
  }
}

// ─── tagged ─────────────────────────────────────────────────────────────────

/** AQU-2680: a paragraph's whole-paragraph bold and italic, from its text pieces. */
interface WholeStyle { bold?: true; italic?: true }

function wholeStyle(pieces: readonly PdfTextPiece[]): WholeStyle {
  const visible = pieces.filter((p) => p.s.trim() !== "")
  if (visible.length === 0) return {}
  return {
    ...(visible.every((p) => p.bold) ? { bold: true as const } : {}),
    ...(visible.every((p) => p.italic) ? { italic: true as const } : {}),
  }
}

interface TaggedBlock extends WholeStyle {
  role: string
  text: string
  list?: PdfListItem
  page: number
  /** Index of the block's first drawn piece on its page. */
  order: number
  /** AQU-2799 (formatted PDFs): the block's pieces, in its text's order. */
  pieces: PdfTextPiece[]
}

interface Coverage { tagged: number; untagged: number }

function readTaggedPage(page: PdfPageContent, joiner: TextJoiner, footnote: FootnoteMarker, coverage: Coverage, script: ArabicScript, formatted: boolean): TaggedBlock[] {
  // marked-content id → its pieces, in drawing order
  const byId = new Map<string, (PdfTextPiece & { order: number })[]>()
  const stack: { id: string | null; tag: string | null }[] = []
  const perGlyph = drawnPerGlyph(page)
  page.items.forEach((it, order) => {
    if (!isPiece(it)) {
      if (it.mc === "begin") stack.push({ id: it.id, tag: it.tag })
      else stack.pop()
      return
    }
    let owner: string | null = null
    for (let k = stack.length - 1; k >= 0; k--) if (stack[k].id) { owner = stack[k].id; break }
    if (owner) {
      const list = byId.get(owner) ?? []
      list.push({ ...repairRtl(it, perGlyph, script), order })
      byId.set(owner, list)
    } else if (!stack.some((e) => e.tag === "Artifact")) {
      coverage.untagged += it.s.trim().length
    }
  })
  const used = new Set<string>()
  const blocks: TaggedBlock[] = []
  let cur: { role: string; parts: Part[]; list?: PdfListItem } | null = null
  /** AQU-2680: how many lists (L) the walk is inside. */
  let listDepth = 0

  const contentOf = (node: PdfStructNode): Part[] => {
    const out: Part[] = []
    for (const c of node.children ?? []) {
      if (c.type === "content" && c.id) { out.push(...(byId.get(c.id) ?? [])); used.add(c.id) }
      else if (!c.type) out.push(...contentOf(c))
    }
    return out
  }
  const flush = () => {
    if (!cur) return
    const text = clean(joiner.join(cur.parts))
    const pieces = cur.parts.filter((p): p is PdfTextPiece & { order: number } => isPiece(p) && p.s.trim() !== "")
    if (text && pieces.length) {
      blocks.push({ role: cur.role, text, page: page.n, order: Math.min(...pieces.map((p) => p.order)), ...(cur.list ? { list: cur.list } : {}), ...wholeStyle(pieces), pieces: formatted ? cur.parts.filter(isPiece) : [] })
    }
    cur = null
  }
  // A Note is a footnote only when it looks like one: its text starts with a
  // number and it holds no list, heading or table (Word also wraps linked
  // heading lists in Note; those are read as ordinary content).
  const hasStructure = (n: PdfStructNode): boolean =>
    (n.children ?? []).some((k) => !k.type && (/^(L|LI|H[1-6]?|Table)$/.test(k.role ?? "") || hasStructure(k)))

  const visit = (node: PdfStructNode, inBlock: boolean): void => {
    for (const c of node.children ?? []) {
      if (c.type === "content") {
        if (!c.id) continue
        used.add(c.id)
        const pieces = byId.get(c.id) ?? []
        if (cur) cur.parts.push(...pieces)
        else if (joiner.join(pieces).trim()) cur = { role: "P", parts: [...pieces] }
        continue
      }
      if (c.type) continue // an annotation or object reference
      const role = c.role ?? ""
      if (role === "Figure" || role === "Artifact") { contentOf(c); continue }
      if (role === "Lbl") {
        // AQU-2680: the label is dropped from the text, but says whether the
        // item is numbered ("1.", "iv)", "(a)") or bulleted ("•", "o", "–").
        const labelParts = contentOf(c).filter((p): p is PdfTextPiece & { order: number } => isPiece(p) && p.s.trim() !== "")
        const label = clean(joiner.join(labelParts))
        if (cur?.list && label) {
          // review finding 1: the label's place on the page gives the depth
          const rtl = labelParts.some((p) => p.dir === "rtl")
          const indent = rtl ? page.box.x1 - Math.max(...labelParts.map((p) => p.x + p.w)) : Math.min(...labelParts.map((p) => p.x)) - page.box.x0
          cur.list = { ...cur.list, kind: listKind(label), label, indent: Math.round(indent * 10) / 10 }
        }
        continue
      }
      if (role === "L") {
        listDepth++
        visit(c, inBlock)
        listDepth--
        continue
      }
      if (role === "Note") {
        const noteParts = contentOf(c)
        const raw = joiner.join(noteParts)
        if (hasStructure(c) || !/^\s*\d/.test(raw)) {
          // not a footnote: read what it holds as ordinary content
          visit(c, inBlock)
          continue
        }
        const note = clean(raw).replace(/^\d+\s*/, "")
        if (cur) {
          // drop the reference mark: a digits-only piece, or digits at the end
          // of the piece just before the note; the note takes the mark's line end
          let eol = false
          for (let k = cur.parts.length - 1; k >= 0; k--) {
            const it = cur.parts[k]
            if (!isPiece(it) || !it.s.trim()) continue
            eol = it.eol
            cur.parts[k] = { ...it, eol: false, s: /^\s*\d{1,3}\s*$/.test(it.s) ? "" : it.s.replace(/(\D)\d{1,3}$/, "$1") }
            break
          }
          cur.parts.push({ note: footnote(note), eol })
        } else if (note) {
          const order = Math.min(...noteParts.filter(isPiece).map((p) => (p as PdfTextPiece & { order: number }).order))
          blocks.push({ role: "P", text: note, page: page.n, order, pieces: [] })
        }
        continue
      }
      if (BLOCK_ROLES.has(role)) {
        const outer = cur?.role
        const outerList = cur?.list
        // review finding 4: LI > Lbl + LBody > P: the item's first paragraph,
        // opened before the item has any text, is the list item
        const takesList = role !== "LI" && outer === "LI" && outerList !== undefined
          && !cur!.parts.some((p) => isPiece(p) && p.s.trim() !== "")
        flush()
        const list = role === "LI" ? { kind: "none" as const, level: Math.min(8, Math.max(0, listDepth - 1)) } : takesList ? outerList : undefined
        cur = { role, parts: [], ...(list ? { list } : {}) }
        visit(c, true)
        flush()
        if (outer && inBlock) cur = { role: outer, parts: [], ...(outerList && !takesList ? { list: outerList } : {}) }
        continue
      }
      visit(c, inBlock)
    }
  }
  if (page.tree) visit(page.tree, false)
  flush()
  // How much of the page's text the tags reach (dropped labels, figures and
  // artifacts count as reached: the tags placed them).
  for (const [id, pieces] of byId) {
    const chars = pieces.reduce((n, p) => n + p.s.trim().length, 0)
    if (used.has(id)) coverage.tagged += chars
    else coverage.untagged += chars
  }
  // The tags say what a paragraph is; the page's drawing order says where it goes.
  return blocks.sort((a, b) => a.order - b.order)
}

/** AQU-2680: a list label that counts (digits, or a letter or roman numeral
 *  with its "." or ")") marks a numbered item; anything else is a bullet. */
function listKind(label: string): PdfListItem["kind"] {
  return /^\(?(\d+(\.\d+)*[.)]?|[a-z][.)]|[ivxlcdm]+[.)])$/i.test(label.trim()) ? "number" : "bullet"
}

function headingContext(role: string): string | null {
  if (!HEADING_ROLE.test(role)) return null
  if (role === "Title") return "Title"
  return role === "H" ? "Heading" : `Heading ${role.slice(1)}`
}

/** One page's block, from either reader. */
interface PageBlock extends WholeStyle {
  text: string
  page: number
  heading: string | null
  list?: PdfListItem
  /** Ordinary body text, which page continuation may join. */
  body: boolean
  /** The layout reader's text size; null from the tags. */
  size: number | null
  /** AQU-2799 (formatted PDFs): the block's pieces, in its text's order. */
  pieces?: PdfTextPiece[]
  /** AQU-2799: see PdfParagraph.rightOfPrevious. */
  rightOfPrevious?: true
}

/** Page continuation: the first body paragraph of a page continues the last
 *  one of the previous page when that one stopped mid-sentence. A paragraph
 *  may run over any number of pages; a word hyphenated across the page break
 *  is joined by the spacing rule. The layout reader only joins text of one
 *  size, so a heading set larger at a page's top never runs into the
 *  paragraph before it. */
function continueAcrossPages(pages: readonly PageBlock[][], joiner: TextJoiner): (PdfParagraph & { pieces?: PdfTextPiece[] })[] {
  const out: (PageBlock & { endPage: number })[] = []
  for (const blocks of pages) {
    blocks.forEach((b, i) => {
      const prev = out[out.length - 1]
      // AQU-2680 review finding 3: a list item with no label at the top of a
      // page is the rest of the previous page's last item
      const restOfItem = i === 0 && prev?.list !== undefined && b.list !== undefined && !b.list.label && b.page === prev.endPage + 1
      if (
        // AQU-2799: a list item at a page's top starts its own item
        restOfItem || (i === 0 && prev && prev.body && b.body && !b.list && b.page === prev.endPage + 1
        && (prev.size === null || b.size === null || prev.size === b.size)
        && !endsSentence(prev.text))
      ) {
        const joined = /\p{L}[-\u00ad]$/u.test(prev.text) ? joiner.joinHyphen(prev.text, b.text)
          : /\S[–—]$/u.test(prev.text) ? prev.text + b.text
          : `${prev.text} ${b.text}`
        // AQU-2680: the joined paragraph is bold (italic) only if both halves are
        out[out.length - 1] = { ...prev, text: clean(joined), endPage: b.page, bold: prev.bold && b.bold, italic: prev.italic && b.italic,
          pieces: prev.pieces && b.pieces ? [...prev.pieces, ...b.pieces] : prev.pieces }
        return
      }
      out.push({ ...b, endPage: b.page })
    })
  }
  return out.map((b) => ({
    text: b.text, heading: b.heading, page: b.page,
    ...(b.list ? { list: b.list } : {}), ...(b.bold ? { bold: true as const } : {}), ...(b.italic ? { italic: true as const } : {}),
    ...(b.pieces ? { pieces: b.pieces } : {}), ...(b.rightOfPrevious ? { rightOfPrevious: true as const } : {}),
  })).filter((p) => p.text)
}

/** The tagged reader's blocks for one page, and whether its tags reach the
 *  page's text (MIN_TAG_COVERAGE). */
function taggedPageBlocks(page: PdfPageContent, joiner: TextJoiner, footnote: FootnoteMarker, script: ArabicScript, formatted: boolean): { blocks: PageBlock[]; byTags: boolean } {
  if (!page.tree || (page.tree.children?.length ?? 0) === 0) return { blocks: [], byTags: false }
  const coverage: Coverage = { tagged: 0, untagged: 0 }
  const blocks = readTaggedPage(page, joiner, footnote, coverage, script, formatted).map((b): PageBlock => {
    const heading = headingContext(b.role)
    return { text: heading ? stripHeadingNumber(b.text) : b.text, page: b.page, heading, body: b.role === "P", size: null, ...(b.list ? { list: b.list } : {}), bold: b.bold, italic: b.italic, ...(formatted ? { pieces: b.pieces } : {}) }
  })
  const total = coverage.tagged + coverage.untagged
  return { blocks, byTags: blocks.length > 0 && total > 0 && coverage.tagged / total >= MIN_TAG_COVERAGE }
}

// ─── layout ─────────────────────────────────────────────────────────────────

interface Line {
  y: number
  x: number
  right: number
  h: number
  size: number
  sizeChars: Map<number, number>
  text: string
  prev: (PdfTextPiece & { sup: boolean }) | null
  /** A zero-width piece after `prev`, if any (see marksOnNext). */
  mark: PdfTextPiece | null
  /** The last piece that is not one of pdf.js's zero-height spaces. */
  lastReal: PdfTextPiece | null
  /** Letters in right-to-left pieces minus the others: the line reads
   *  right to left when positive. */
  rtlBalance: number
  rtl: boolean
  /** AQU-2680: every visible piece of the line is bold (italic). */
  bold: boolean
  italic: boolean
  /** AQU-2799 (formatted PDFs): the line's pieces, in order. */
  pieces: PdfTextPiece[]
  /** AQU-2799 (formatted PDFs): the last piece with ink (not a space). */
  lastInk: PdfTextPiece | null
  /** AQU-2799 (formatted PDFs): some ink sits off the line's baseline (a
   *  raised verse or footnote number), so its spacing is not the lines'. */
  raised: boolean
  /** AQU-2799 (formatted PDFs): the whole line's look (see wholeLook), with
   *  "c" for a line of capitals drawn at two sizes (small caps). */
  look: string
}

// Private-use sentinels around a raised footnote number in a line.
const MARK_OPEN = "\u0001"
const MARK_CLOSE = "\u0002"

function layoutLines(page: PdfPageContent, script: ArabicScript, formatted: boolean): Line[] {
  const lines: Line[] = []
  let cur: Line | null = null
  const perGlyph = drawnPerGlyph(page)
  for (const raw of page.items) {
    if (!isPiece(raw) || !raw.s) continue
    if (Math.abs(raw.b) > 0.01) continue // rotated text is not reading text
    const it = repairRtl(raw, perGlyph, script)
    const h = Math.max(it.h, 1)
    // gap to the previous piece, reading left-to-right or right-to-left
    const gap: number = cur?.prev ? Math.max(it.x - (cur.prev.x + cur.prev.w), cur.prev.x - (it.x + it.w)) : 0
    // A new line: the baseline moved, or a wide jump sideways (a table cell,
    // a second column). pdf.js's own end-of-line flags are not trusted, so a
    // raised superscript stays on its line. AQU-2551 re-review finding 4: the
    // jump is measured for right-to-left pieces too, so a Hebrew or Arabic
    // table splits into its cells (it skipped them, and a right-to-left table
    // came in as one paragraph).
    // AQU-2551 review finding 6: the zero-height space pdf.js adds between
    // two pieces is not a position (after a right-to-left run it sits where
    // the run began), so it never starts a line, and a jump is measured from
    // the last real piece before it.
    const zeroSpace = it.h === 0 && !it.s.trim()
    const from = cur?.lastReal ?? null
    const jump = from ? Math.max(it.x - (from.x + from.w), from.x - (it.x + it.w)) : 0
    // AQU-2799 (formatted PDFs): a wide space piece (a typesetter's fill or
    // tab before a flush-right date) is no position either: a jump is also
    // measured from the last ink before it.
    const ink = cur?.lastInk ?? null
    const inkJump = formatted && ink && it.s.trim() ? Math.max(it.x - (ink.x + ink.w), ink.x - (it.x + it.w)) : 0
    const newLine = !cur
      || Math.abs(it.y - cur.y) > 0.45 * Math.max(h, cur.h)
      || (!zeroSpace && !it.cont && jump > 3 * h)
      || (!it.cont && inkJump > 3 * h)
    const sup = !!cur && !newLine && h < 0.85 * cur.h && it.y - cur.y > 0.12 * cur.h
    if (newLine || !cur) {
      cur = { y: it.y, x: it.x, right: it.x + it.w, h, size: 0, sizeChars: new Map(), text: "", prev: null, mark: null, lastReal: null, rtlBalance: 0, rtl: false, bold: true, italic: true, pieces: [], lastInk: null, raised: false, look: "" }
      lines.push(cur)
    } else if (!sup && !it.cont && cur.prev && !cur.prev.sup && cur.prev.w > 0 && it.w > 0 && gap > 0.15 * h && !/\s$/.test(cur.text) && !/^\s/.test(it.s) && !(cur.mark && marksOnNext(cur.mark, cur.prev, it))) {
      cur.text += " "
    }
    // re-review finding 5: as in TextJoiner.join, a zero-width piece is not
    // where the next gap is measured from, so it never joins two words
    if (it.w > 0 || !cur.prev) { cur.prev = { ...it, sup }; cur.mark = null } else cur.mark = it
    if (!zeroSpace) {
      cur.lastReal = it
      cur.x = Math.min(cur.x, it.x)
      cur.h = Math.max(cur.h, h)
      // AQU-2799 (formatted PDFs): a line ends at its last ink, not at a wide
      // space after it
      if (!formatted || it.s.trim()) cur.right = Math.max(cur.right, it.x + it.w)
    }
    if (formatted) {
      cur.pieces.push(it)
      if (it.s.trim()) cur.lastInk = it
    }
    if (sup && /^\s*\d{1,3}\s*$/.test(it.s)) { cur.text += `${MARK_OPEN}${it.s.trim()}${MARK_CLOSE}`; continue }
    cur.text += it.s
    if (it.s.trim()) { cur.bold &&= it.bold === true; cur.italic &&= it.italic === true }
    cur.rtlBalance += (it.dir === "rtl" ? 1 : -1) * (it.s.match(/\p{L}/gu)?.length ?? 0)
    const k = Math.round(h * 2) / 2
    cur.sizeChars.set(k, (cur.sizeChars.get(k) ?? 0) + it.s.replace(/\s/g, "").length)
  }
  for (const l of lines) {
    let best = 0, bestCount = -1
    for (const [size, count] of l.sizeChars) if (count > bestCount) { best = size; bestCount = count }
    l.size = best
    l.rtl = l.rtlBalance > 0
    l.text = l.text.replace(/\s+/g, " ").trim()
    if (formatted) {
      const inked = l.pieces.filter((p) => p.s.trim())
      l.raised = inked.some((p) => Math.abs(p.y - l.y) > 0.12 * l.h)
      l.look = drawnSmallCaps(l.text, inked) ? "c" : wholeLook(inked)
    }
  }
  return lines.filter((l) => l.text)
}

/** AQU-2799: small caps drawn as capitals at two sizes (a full-size capital,
 *  smaller ones for the lower case): the line has no lower-case letter, three
 *  or more capitals, and its capitals come at two heights a set ratio apart. */
function drawnSmallCaps(text: string, inked: readonly PdfTextPiece[]): boolean {
  if (/\p{Ll}/u.test(text) || (text.match(/\p{Lu}/gu)?.length ?? 0) < 3) return false
  const heights = inked.filter((p) => /\p{Lu}/u.test(p.s)).map((p) => p.h).filter((h) => h > 0)
  if (heights.length < 2) return false
  const ratio = Math.min(...heights) / Math.max(...heights)
  return ratio >= 0.6 && ratio <= 0.9
}

/** A running line's identity: digits as #, accents folded, spaces collapsed. */
const runKey = (t: string) =>
  // eslint-disable-next-line no-control-regex -- U+0001 / U+0002 are MARK_OPEN / MARK_CLOSE, the footnote-mark sentinels
  t.normalize("NFD").replace(/\p{M}/gu, "").replace(/[\u0001\u0002]/g, "").replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase()

/** The most common value; on a tie the smallest (the outermost edge). */
const mostCommon = (values: number[]): number | null => {
  const counts = new Map<number, number>()
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
  let best: number | null = null, bestCount = 0
  for (const [v, c] of counts) if (c > bestCount || (c === bestCount && best !== null && v < best)) { best = v; bestCount = c }
  return best
}

/** AQU-2551 review finding 5: a line's start and end edges in its reading
 *  direction. A right-to-left line starts at its right edge, so its edges are
 *  measured mirrored (negated): a right indent is then an indent, and a line
 *  that stops short on the left is short, by the same tests as left to right. */
const lineStart = (l: Line) => (l.rtl ? -l.right : l.x)
const lineEnd = (l: Line) => (l.rtl ? -l.x : l.right)

/** A page number: digits, or a Roman numeral ("civil" is not one). */
const PAGE_NUMBER = /^(?:page\s*)?(?:\d+|(?=[ivxlcdm]+$)m{0,4}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3}))$/i

/** A label beside its text: a list number or letter ("1.", "(a)", "iv."),
 *  a bullet, or a short term (up to four words) ending in a colon or dash. */
const LABEL = /^(?:[•●▪◦○■\-–]|\(?(?:\d{1,3}|[a-z]|[ivxlc]{1,6})[.)]|[^\s:–—-]+(?: [^\s:–—-]+){0,3} ?[:–—-])$/iu

/** The layout reader's blocks, page by page, before page continuation. */
function layoutPageBlocks(pages: readonly PdfPageContent[], joiner: TextJoiner, footnote: FootnoteMarker, script: ArabicScript, formatted: boolean): PageBlock[][] {
  const pagesLines = pages.map((p) => layoutLines(p, script, formatted))
  // repeated top/bottom lines: running headers, footers, page numbers
  const inBand = (l: Line, p: PdfPageContent) => {
    const tenth = (p.box.y1 - p.box.y0) * 0.1
    return l.y > p.box.y1 - tenth || l.y < p.box.y0 + tenth
  }
  const seen = new Map<string, number>()
  pagesLines.forEach((lines, i) => {
    for (const l of lines) if (inBand(l, pages[i])) seen.set(runKey(l.text), (seen.get(runKey(l.text)) ?? 0) + 1)
  })
  const minRepeat = Math.min(3, pages.length)
  const isRunning = (l: Line, p: PdfPageContent) =>
    inBand(l, p) && ((pages.length > 1 && (seen.get(runKey(l.text)) ?? 0) >= minRepeat) || PAGE_NUMBER.test(l.text))
  // body size: the size carrying the most characters
  const sizeChars = new Map<number, number>()
  for (const lines of pagesLines) for (const l of lines) sizeChars.set(l.size, (sizeChars.get(l.size) ?? 0) + l.text.length)
  let body = 0, bodyChars = -1
  for (const [size, chars] of sizeChars) if (chars > bodyChars) { body = size; bodyChars = chars }

  const perPage = pagesLines.map((lines, i): (PageBlock & { headingBy?: "size" | "caps" })[] => {
    const p = pages[i]
    const kept = lines.filter((l) => !isRunning(l, p))
    // the column box, per reading direction: the edge most body lines start
    // at, and the edge most reach
    const bodyLines = kept.filter((l) => l.size === body)
    const columnBox = (rtl: boolean) => {
      const lines = bodyLines.filter((l) => l.rtl === rtl)
      const start = mostCommon(lines.map((l) => Math.round(lineStart(l)))) ?? (rtl ? -p.box.x1 : 0)
      const ends = lines.map(lineEnd).sort((a, b) => a - b)
      const end = ends.length ? ends[Math.floor(ends.length * 0.9)] : rtl ? -p.box.x0 : p.box.x1
      return { start, end }
    }
    const boxes = { ltr: columnBox(false), rtl: columnBox(true) }
    const boxOf = (l: Line) => (l.rtl ? boxes.rtl : boxes.ltr)
    const pitch = new Map<number, number[]>()
    for (let k = 1; k < kept.length; k++) {
      const a = kept[k - 1], b = kept[k]
      if (a.size !== b.size) continue
      const g = Math.round((a.y - b.y) * 2) / 2
      if (g > 0) pitch.set(a.size, [...(pitch.get(a.size) ?? []), g])
    }
    const lead = (size: number) => {
      const g = [...(pitch.get(size) ?? [])].sort((x, y) => x - y)
      return g.length ? g[Math.floor(g.length * 0.3)] : size * 1.2
    }
    // AQU-2551 review finding 8: lines drawn one after another on the same
    // baseline are a table row's cells (a wide jump sideways split them).
    // Each cell is its own paragraph, row by row, as the Word import gives a
    // table; before this a table came in as one paragraph.
    const sameBaseline = (a: Line, b: Line) => Math.abs(a.y - b.y) < 0.45 * Math.max(a.h, b.h)
    // AQU-2551 re-review finding 3: a label beside its text (a list's number
    // in its own margin column, a glossary's term) is two lines on one
    // baseline too. Lines are cells only when two or more rows in a row share
    // their column starts: two of their starts line up, in reading direction.
    const rows: Line[][] = []
    const rowOf = kept.map((l, k) => {
      if (k > 0 && sameBaseline(kept[k - 1], l)) rows[rows.length - 1].push(l)
      else rows.push([l])
      return rows.length - 1
    })
    // AQU-2551 check of fix 2: a row of two lines whose first (in reading
    // direction) is a label (a list number, or a short term ending in a colon
    // or dash) is a label and its text, never table cells, even when the
    // next item's row lines up with it (one-line list items, a glossary).
    const labelRow = (r: Line[]) => r.length === 2 && LABEL.test([...r].sort((x, y) => lineStart(x) - lineStart(y))[0].text)
    const shareStarts = (a: Line[], b: Line[]) => {
      if (a.length < 2 || b.length < 2 || labelRow(a) || labelRow(b)) return false
      const tol = 0.3 * Math.max(...a.map((l) => l.size), ...b.map((l) => l.size))
      return a.filter((x) => b.some((y) => Math.abs(lineStart(x) - lineStart(y)) <= tol)).length >= 2
    }
    const tableRow = rows.map((r, i) => (i > 0 && shareStarts(rows[i - 1], r)) || (i + 1 < rows.length && shareStarts(r, rows[i + 1])))
    const isCell = kept.map((_, k) => tableRow[rowOf[k]])
    // AQU-2799 (formatted PDFs): a part of a line set flush with the column's
    // end after a wide gap (a date beside a title) is its own paragraph, and
    // the line after it starts another.
    const flushEnd = kept.map((l, k) => {
      if (!formatted || k === 0 || isCell[k] || !sameBaseline(kept[k - 1], l) || LABEL.test(kept[k - 1].text)) return false
      const box = boxOf(l)
      return lineEnd(l) >= box.end - l.size && lineStart(l) - lineEnd(kept[k - 1]) > 3 * l.size
    })
    const blocks: { lines: Line[]; size: number; topY: number; flushRight?: true }[] = []
    let blk: { lines: Line[]; size: number; topY: number; flushRight?: true } | null = null
    let prev: Line | null = null
    for (const [k, l] of kept.entries()) {
      let brk = !blk || !prev || isCell[k] || isCell[k - 1]
      if (!brk && prev) {
        const gap = prev.y - l.y
        const sizeChange = Math.abs(l.size - prev.size) > 0.12 * Math.max(l.size, prev.size)
        const newColumn = gap < -1
        // a paragraph cut by a column foot mid-sentence runs on at the next column's top
        const runsOn = newColumn && l.size === prev.size && !endsSentence(prev.text)
        const bigGap = gap > lead(l.size) * 1.3 || (newColumn && !runsOn)
        const startsItem = /^([•●▪◦○■\-–]|\(?\d{1,2}[.)]|\(?[a-z][.)])\s/.test(l.text)
        // a first-line indent after a line that stopped short (a hanging
        // indent's run-on lines follow a FULL line, so they stay together)
        const box = boxOf(l), prevBox = boxOf(prev)
        const prevWidth = prevBox.end - prevBox.start
        const prevShort = lineEnd(prev) < prevBox.end - 0.05 * prevWidth
        const indentIn = lineStart(l) - box.start > 0.8 * l.size && lineStart(prev) - prevBox.start < 0.3 * l.size && prevShort
        const shortPrev = lineEnd(prev) < prevBox.end - 0.12 * prevWidth && endsSentence(prev.text)
        const tocPrev = /\.{4,}\s*\d+$/.test(prev.text)
        // re-review finding 3: a label on its text's baseline ("1.", a
        // glossary's term) runs on into its text, whatever it ends with
        const label = sameBaseline(prev, l)
        // a label row (see labelRow) starts its own item
        brk = !label && (sizeChange || bigGap || startsItem || labelRow(rows[rowOf[k]]) || indentIn || shortPrev || tocPrev)
        if (formatted && !brk) {
          // AQU-2799: a line wholly in one look beside a line in another, a
          // gap a little wider than the lines' own spacing (between lines
          // with nothing raised), and a flush-end part of a line
          // review: only after a line that stops short (a title, a name), or
          // before a short line in one look that does not carry on the look
          // the line before ends in (a bold title after a full line), so a
          // full line wholly in italic inside a paragraph stays in it; and a
          // gap only after a line that ends a sentence or stops short, so a
          // page whose other lines sit tighter splits no paragraph
          const short = lineEnd(l) < box.end - 0.05 * (box.end - box.start)
          const carriesOn = prev.lastInk !== null && pieceKey(prev.lastInk) === l.look
          const lookChange = !label && (prevShort || (short && !carriesOn)) && prev.look !== l.look && [prev.look, l.look].some((x) => x !== "" && x !== "mixed")
          const wideGap = !label && (prevShort || endsSentence(prev.text)) && !prev.raised && !l.raised && l.size === prev.size && gap > lead(l.size) * 1.15
          brk = lookChange || wideGap || flushEnd[k] || flushEnd[k - 1]
        }
      }
      if (brk || !blk) {
        blk = { lines: [], size: l.size, topY: l.y, ...(flushEnd[k] ? { flushRight: true as const } : {}) }
        blocks.push(blk)
      }
      blk.lines.push(l)
      prev = l
    }
    /* eslint-disable no-control-regex -- U+0001 / U+0002 are MARK_OPEN / MARK_CLOSE, the footnote-mark sentinels */
    // footnotes: small-type blocks below the last body-size line, starting with a number
    const lastBodyY = Math.min(...bodyLines.map((l) => l.y), Infinity)
    const built = blocks.map((b, n) => {
      let text = clean(b.lines.reduce((s, l) => (/\p{L}[-­]$/u.test(s) ? joiner.joinHyphen(s, l.text) : /\S[–—]$/u.test(s) ? s + l.text : `${s} ${l.text}`), ""))
      const raw = text
      text = text.replace(/^[•●▪◦○■]\s*/, "")
      const isNote = b.size < body * 0.92 && b.topY < lastBodyY && /^\u0001?\d/.test(text)
      const style: WholeStyle = {
        ...(b.lines.every((l) => l.bold) ? { bold: true as const } : {}),
        ...(b.lines.every((l) => l.italic) ? { italic: true as const } : {}),
      }
      // AQU-2799 (formatted PDFs): a list item, its label dropped from the
      // text and kept, as a tagged list's is
      const list = formatted && !isNote ? layoutListItem(b, raw, blocks[n - 1], blocks[n + 1], p) : undefined
      if (list?.kind === "number") text = text.replace(NUMBER_START, "")
      const headingBy = formatted && !isNote && !list ? layoutHeading(b, raw, body) : undefined
      return { text, size: b.size, footnote: isNote, used: false, style, list, headingBy, pieces: formatted ? b.lines.flatMap((l) => l.pieces) : undefined, flushRight: b.flushRight }
    })
    // put each footnote at its mark, as the Word import does
    const notes = new Map<string, (typeof built)[number] & { body: string }>()
    for (const b of built) if (b.footnote) {
      const m = /^\u0001?(\d+)\u0002?\s*([\s\S]*)$/.exec(b.text)
      if (m) notes.set(m[1], Object.assign(b, { body: m[2].replace(/[\u0001\u0002]/g, "") }))
    }
    for (const b of built) if (!b.footnote) {
      // the note sits right after its word, as the Word import puts it
      b.text = b.text.replace(/(\s*)\u0001(\d+)\u0002/g, (_m, space: string, n: string) => {
        const note = notes.get(n)
        if (!note) return `${space}${n}`
        note.used = true
        return footnote(note.body)
      })
    }
    return built
      .filter((b) => !(b.footnote && b.used))
      .map((b) => ({
        text: b.text.replace(/\u0001(\d+)\u0002/g, "$1"), page: p.n, heading: null, body: !b.footnote && !b.headingBy, size: b.size, ...b.style,
        ...(b.list ? { list: b.list } : {}), ...(b.headingBy ? { headingBy: b.headingBy } : {}), ...(b.pieces ? { pieces: b.pieces } : {}),
        ...(b.flushRight ? { rightOfPrevious: true as const } : {}),
      }))
      .filter((b) => b.text)
    /* eslint-enable no-control-regex */
  })
  if (!formatted) return perPage
  // AQU-2799: heading levels, for the whole document: the larger the text,
  // the higher the level; small-caps headings come after the sized ones.
  const sizes = [...new Set(perPage.flat().filter((b) => b.headingBy === "size").map((b) => b.size!))].sort((a, b) => b - a)
  return perPage.map((blocks) => blocks.map(({ headingBy, ...b }) => {
    if (!headingBy) return b
    const level = headingBy === "size" ? sizes.indexOf(b.size!) + 1 : sizes.length + 1
    return { ...b, heading: `Heading ${Math.min(6, level)}` }
  }))
}

/** AQU-2799: a layout block's list item. A bullet glyph starts a bullet item.
 *  A number or letter ("1.", "a)") starts a numbered item when the item is
 *  set in from the column, hangs its later lines under its text, stands in
 *  its own label column, or sits among other numbered items at its start.
 *  The label's place on the page gives its depth (listLevelsByIndent). */
function layoutListItem(b: { lines: Line[] }, raw: string, before: { lines: Line[] } | undefined, after: { lines: Line[] } | undefined, page: PdfPageContent): PdfListItem | undefined {
  const [first, second] = b.lines
  const indent = Math.round((first.rtl ? page.box.x1 - first.right : first.x - page.box.x0) * 10) / 10
  if (BULLET_START.test(raw)) return { kind: "bullet", level: 0, label: raw[0], indent }
  const label = NUMBER_START.exec(raw)?.[0].trim()
  if (!label) return undefined
  const size = first.size
  const start = lineStart(first)
  const numbered = (o: { lines: Line[] } | undefined) =>
    !!o && NUMBER_START.test(o.lines[0].text) && Math.abs(lineStart(o.lines[0]) - start) <= 0.3 * size
  // review: a letter ("a)", "B.") is a list's only beside the letter before
  // or after it, so an entry that starts with an initial ("A. W. Tozer…")
  // is no list item
  const letter = (t: string) => /^\(?([a-z])[.)]\s/i.exec(t)?.[1].toLowerCase().charCodeAt(0)
  const own = letter(raw)
  if (own !== undefined) {
    const runsOn = (o: { lines: Line[] } | undefined, step: number) => numbered(o) && letter(o!.lines[0].text) === own + step
    return runsOn(before, -1) || runsOn(after, 1) ? { kind: "number", level: 0, label, indent } : undefined
  }
  const hangs = !!second && (Math.abs(first.y - second.y) < 0.45 * size || lineStart(second) - start >= 0.8 * size)
  return hangs || numbered(before) || numbered(after) ? { kind: "number", level: 0, label, indent } : undefined
}

/** AQU-2799: a layout block that is a heading: at most three short lines of
 *  text clearly larger than the body text, or at most two lines wholly in
 *  small caps. */
function layoutHeading(b: { lines: Line[]; size: number }, raw: string, body: number): "size" | "caps" | undefined {
  // a drop cap (one large letter) is no heading
  if (raw.length > 200 || b.lines.length > 3 || (raw.match(/\p{L}/gu)?.length ?? 0) < 2) return undefined
  if (b.size >= body * 1.25) return "size"
  if (b.lines.length <= 2 && raw.length <= 120 && b.lines.every((l) => l.look.includes("c"))) return "caps"
  return undefined
}

/** Read the pages' paragraphs. Each page is read by its tags when it has them
 *  and they reach its text, otherwise by its layout, so a page added to a
 *  tagged PDF without tags keeps its text. */
export function pdfPagesToParagraphs(drawn: readonly PdfPageContent[], footnote: FootnoteMarker): PdfReadResult {
  const script = documentScript(drawn)
  // AQU-2799: lines drawn in visual order (Chrome) put in reading order
  const pages = drawn.map((p) => readingOrder(p, script))
  const joiner = new TextJoiner(pages)
  // AQU-2799: a PDF with any text in a bold, italic or small-caps face is
  // read with its formatting; any other reads as before
  const formatted = pages.some((p) => p.items.some((it) => isPiece(it) && it.s.trim() !== "" && (it.bold || it.italic || it.smallCaps)))
  const tagged = pages.map((p) => taggedPageBlocks(p, joiner, footnote, script, formatted))
  const anyTags = tagged.some((t) => t.byTags)
  const layout = anyTags && tagged.every((t) => t.byTags) ? null : layoutPageBlocks(pages, joiner, footnote, script, formatted)
  const perPage = pages.map((_, i) => (tagged[i].byTags ? tagged[i].blocks : layout![i]))
  const paragraphs = listLevelsByIndent(continueAcrossPages(perPage, joiner).map(({ pieces, ...p }): PdfParagraph => {
    const text = lamAlefMarks(p.text)
    // AQU-2799: bold and italic words. Review: matched to the pieces before
    // the lam-alef repair moves a vowel, which the pieces do not have there;
    // looks that no longer join to the text are dropped.
    let runs = formatted && pieces ? textRuns(p.text, pieces) : undefined
    if (runs && text !== p.text) {
      runs = runs.map((r) => ({ ...r, text: lamAlefMarks(r.text) }))
      if (runs.map((r) => r.text).join("") !== text) runs = undefined
    }
    return { ...p, text, ...(runs ? { runs } : {}) }
  }))
  return { paragraphs, tagged: anyTags }
}

/** AQU-2680 review finding 1: a list item's depth is where its label sits,
 *  not how its tags nest (Word nests each later list in the previous list's
 *  last item, so the tags' depth creeps). Within a run of list items with no
 *  other paragraph between them, the label indents are ranked, indents within
 *  LIST_INDENT_SAME points of each other counting as one; the nearest the
 *  page's edge is depth 0. Each run ranks its own: Word sets each list at its
 *  own indent, so a later list further in is not deeper. An item with no
 *  label takes the depth of the item before it. */
const LIST_INDENT_SAME = 4
function listLevelsByIndent(paragraphs: PdfParagraph[]): PdfParagraph[] {
  const out = [...paragraphs]
  for (let start = 0; start < out.length; start++) {
    if (!out[start].list) continue
    let end = start
    while (end < out.length && out[end].list) end++
    const indents = [...new Set(out.slice(start, end).flatMap((p) => (p.list!.indent !== undefined ? [p.list!.indent] : [])))].sort((a, b) => a - b)
    const steps: number[] = []
    for (const x of indents) if (steps.length === 0 || x - steps[steps.length - 1] > LIST_INDENT_SAME) steps.push(x)
    let level = 0
    for (let k = start; k < end; k++) {
      const { indent, ...list } = out[k].list!
      if (indent !== undefined) level = Math.min(8, Math.max(0, steps.filter((step) => step <= indent).length - 1))
      out[k] = { ...out[k], list: { ...list, level } }
    }
    start = end - 1
  }
  return out
}
