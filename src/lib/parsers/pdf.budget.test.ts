/**
 * AQU-2551 review finding 4: a crafted PDF tied up the tab for 74 s at
 * 1.65 GB, with no budget. The reader now stops after a fixed time, ends
 * pdf.js's work (its worker, in the browser) and says the PDF is too complex.
 * The reviewer's crafted files, made small: many pages that all draw one
 * content stream full of tiny positioned text pieces.
 */

import { describe, expect, it, vi } from "vitest"
import { buildPdf } from "./__fixtures__/build-pdf"
import { extractPdfImport, PAGE_BUDGET_MS, PdfReadError, READ_BUDGET_CAP_MS, readBudgetMs } from "./pdf"
import { readPdfImport } from "@/lib/import/pdf-import"

/** One content stream, drawn by every page: `pieces` one-letter text pieces. */
function manyPiecesPdf(pages: number, pieces: number): ArrayBuffer {
  const stream = "BT /F1 1 Tf 72 400 Td " + "1 0 Td (a) Tj ".repeat(pieces) + " ET"
  const kids = Array.from({ length: pages }, (_, i) => `${5 + i} 0 R`).join(" ")
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ...Array.from({ length: pages }, () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 3 0 R >> >> >>"),
  ]
  let out = "%PDF-1.7\n"
  const offsets: number[] = []
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(out).buffer as ArrayBuffer
}

describe("a PDF too complex to read in time", () => {
  it("is stopped at the budget and refused, and the tab is not held", async () => {
    const pdf = manyPiecesPdf(400, 20_000)
    expect(pdf.byteLength).toBeLessThan(400_000) // a small file
    const t0 = performance.now()
    const err = await extractPdfImport(pdf, { budgetMs: 150 }).catch((e: unknown) => e)
    const took = performance.now() - t0
    expect(err).toBeInstanceOf(PdfReadError)
    expect((err as PdfReadError).code).toBe("too-complex")
    expect(took).toBeLessThan(2_000)
  })

  // AQU-2838: a slow device can run out of time too, so it is named.
  it("says the PDF may be too complex or this device too slow", async () => {
    await expect(readPdfImport(manyPiecesPdf(400, 20_000), { budgetMs: 150 })).rejects.toThrow(
      "This PDF took too long to read. It may be very complex, or this device may be too slow for it. Try it on a faster computer, or save it again from the program that made it.",
    )
  })

  it("reads an ordinary PDF well inside the default budget", async () => {
    const read = await extractPdfImport(manyPiecesPdf(1, 50), {})
    expect(read.strings.length).toBeGreaterThan(0)
  })
})

// AQU-2838 (slow machines): the budget follows the read's progress. An old
// iPad is often 5–8× slower than a Mac, so a fixed 20 s refused ordinary long
// books there. The whole read now has 20 s plus 0.5 s a page (at most 3
// minutes), and each page its own 8 s, so a hostile file that stalls on one
// page is still stopped.
const twoPages = () =>
  buildPdf({ pages: [{ runs: [{ text: "First page.", x: 72, y: 700 }] }, { runs: [{ text: "Second page.", x: 72, y: 700 }] }] })

describe("the PDF read budget (AQU-2838)", () => {
  it("is 20 s plus half a second a page, at most 3 minutes", () => {
    expect(readBudgetMs(0)).toBe(20_000)
    expect(readBudgetMs(1)).toBe(20_500)
    expect(readBudgetMs(58)).toBe(49_000)
    expect(readBudgetMs(300)).toBe(170_000)
    expect(readBudgetMs(320)).toBe(READ_BUDGET_CAP_MS)
    expect(readBudgetMs(5_000)).toBe(180_000)
    expect(PAGE_BUDGET_MS).toBe(8_000)
  })

  it("says which page it is reading, of how many", async () => {
    const seen: [number, number][] = []
    await extractPdfImport(twoPages(), { onProgress: (page, pages) => seen.push([page, pages]) })
    expect(seen).toEqual([[1, 2], [2, 2]])
  })

  it("refuses a PDF whose one page takes longer than a page's limit", async () => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs")
    const task = pdfjs.getDocument({ data: new Uint8Array(twoPages()) })
    const proto = Object.getPrototypeOf(await (await task.promise).getPage(1)) as { getTextContent: () => Promise<unknown> }
    await task.destroy()
    const spy = vi.spyOn(proto, "getTextContent").mockImplementation(() => new Promise(() => {}))
    try {
      const started = performance.now()
      const err = await extractPdfImport(twoPages(), { pageBudgetMs: 150 }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(PdfReadError)
      expect((err as PdfReadError).code).toBe("too-complex")
      expect((err as PdfReadError).message).toMatch(/page took over 150 ms/)
      // stopped by the page's limit, long before the whole read's 21 s
      expect(performance.now() - started).toBeLessThan(5_000)
    } finally {
      spy.mockRestore()
    }
  })
})
