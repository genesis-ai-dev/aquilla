/**
 * AQU-2799 (Sam, Nov 27): right-to-left text in a PDF printed from Chrome.
 *
 * WHY: Chrome (Skia) draws a right-to-left line in the order it is seen, left
 * to right, one glyph at a time, with Arabic letters as their presentation
 * forms and each vowel mark as its own glyph before its letter. A Mac or Word
 * PDF draws the same line in reading order. Read in drawing order, "تقرير
 * الترجمة" came in as "ةمجرتلر ايرقت". The reader now puts such a line back in
 * reading order from where its glyphs sit, and the PDFs made on a Mac (the
 * AQU-2551 tests) read as before.
 *
 * The fixtures are printed by Playwright's Chromium from the pages in
 * __fixtures__/pdf/chrome-src (make-pdfs.mjs); chrome-arabic-typeset.pdf is
 * the one on the PDF Formatting evidence sheet (scenario 6a).
 */

import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { extractPdfImport } from "./pdf"

const FIXTURES = "src/lib/parsers/__fixtures__/pdf"

async function texts(name: string): Promise<{ text: string; type: string }[]> {
  const b = readFileSync(`${FIXTURES}/${name}`)
  const read = await extractPdfImport(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, { cellUnit: "paragraph" })
  // vowel marks compared in one canonical order (a shadda and its vowel)
  return read.strings.map((s) => ({ text: s.original.normalize("NFC"), type: s.type ?? "text" }))
}

const nfc = (s: string) => s.normalize("NFC")
/** An untagged PDF in plain fonts runs one-line paragraphs together when no
 *  gap or short line tells them apart (in any direction); its text is checked. */
const joined = (got: { text: string }[]) => got.map((p) => p.text).join(" ")

describe("an Arabic PDF printed from Chrome", () => {
  for (const name of ["chrome-arabic-typeset.pdf", "chrome-arabic-typeset-tagged.pdf"]) {
    it(`reads each line in reading order, with its letters as written (${name})`, async () => {
      const got = await texts(name)
      expect(got[0]).toEqual({ text: "تقرير الترجمة", type: "heading" })
      expect(got.map((p) => p.text)).toEqual(expect.arrayContaining([
        "أنهى الفريق ترجمة إنجيل مرقس هذا العام.",
        "راجع القراء في القرية كل فصل مرتين.",
      ]))
      const all = got.map((p) => p.text).join("\n")
      expect(all).toContain("بدأ العمل في الربيع.")
      expect(all).toContain("انتهت المراجعة في الخريف.")
      // no presentation forms are left
      expect(all).not.toMatch(/[\uFB50-\uFDFF\uFE70-\uFEFF]/)
    })
  }

  it("puts each vowel mark on its letter, also on the lam-alef and Allah glyphs", async () => {
    const got = await texts("chrome-arabic-vowels.pdf")
    expect(joined(got)).toBe(nfc([
      "بِسْمِ اللَّهِ الرَّحْمَنِ الرَّحِيمِ",
      "كَانَ رَجُلٌ يَعِيشُ فِي قَرْيَةٍ صَغِيرَةٍ.",
      "لَا إِلَهَ إِلَّا اللَّهُ",
    ].join(" ")))
  })

  for (const name of ["chrome-mixed.pdf", "chrome-mixed-tagged.pdf"]) {
    it(`keeps English words and numbers in their place on an Arabic line, and an Arabic word on an English one (${name})`, async () => {
      const got = await texts(name)
      const lines = ["قرأ المعلم كتاب Pilgrim's Progress في عام 2024 مع الطلاب.", "The word سلام means peace in this line."]
      if (name.includes("tagged")) expect(got.map((p) => p.text)).toEqual(lines)
      else expect(joined(got)).toBe(lines.join(" "))
    })
  }
})

describe("a Hebrew PDF printed from Chrome", () => {
  it("reads a pointed line in reading order with each point on its letter", async () => {
    const got = await texts("chrome-hebrew.pdf")
    expect(joined(got)).toBe(nfc("ספר בראשית נכתב לפני שנים רבות. בְּרֵאשִׁית בָּרָא אֱלֹהִים אֵת הַשָּׁמַיִם וְאֵת הָאָרֶץ."))
  })
})
