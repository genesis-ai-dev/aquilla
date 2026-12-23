import { afterEach, describe, expect, it, vi } from "vitest"
import { parseIdml, renderIdmlUnitHtml, type IdmlTranslationUnit } from "@aquilla/idml-roundtrip"
import type { CellData } from "@/hooks/useCells"
import { createPagedPreviewController, type PagedPreviewController, type PagedPreviewStatus } from "./controller"
import { fidelityReport, lineFidelity } from "./fidelity"
import { facingPagesPackage, flatMeasure, loopbackWorker } from "./test-loopback"

// The whole preview for one frame, as the panel runs it: a real package, the
// real worker code, the real renderer drawing into the test's document, and
// cells as an import makes them. Only type measuring is stood in for.

function cellFor(unit: IdmlTranslationUnit, translation?: string): CellData {
  const first = unit.metadata.editableSlotIndexes[0]
  const slots = unit.slots.map((slot, index) => ({
    ...slot,
    text: slot.editable ? (translation !== undefined && index === first ? translation : "") : slot.text,
  }))
  return {
    id: unit.id,
    fileId: "file-idml",
    original: unit.sourceText,
    originalHtml: unit.sourceHtml,
    translated: translation ?? "",
    translatedHtml: renderIdmlUnitHtml({ ...unit, slots }),
    context: "IDML",
    group: `idml-${unit.order}`,
    type: "text",
    status: "empty",
    validationStatus: "empty",
    activeValidators: [],
    validationHistory: [],
    history: [],
    threads: [],
    metadata: { idml: unit.metadata, aquillaImport: { sourceLocator: unit.locator } },
  }
}

let controller: PagedPreviewController | undefined

afterEach(() => {
  controller?.destroy()
  controller = undefined
})

async function open(onPickCell = vi.fn()) {
  const statuses: PagedPreviewStatus[] = []
  const faces = vi.fn()
  const measure = vi.fn(flatMeasure)
  controller = createPagedPreviewController({
    doc: document,
    bytes: await facingPagesPackage(),
    // An organization that has uploaded nothing: every face falls back, and says so.
    fonts: { list: async () => [], bytes: async () => new ArrayBuffer(0) },
    labels: { page: (name) => `Page ${name}`, note: (note) => `note:${note}` },
    onStatus: (status) => statuses.push(status),
    onPickCell,
    onFaces: faces,
    createWorker: loopbackWorker,
    measure,
    schedule: (run) => run(),
  })
  const status = (): PagedPreviewStatus | undefined => statuses[statuses.length - 1]
  const drawn = (): string => [...document.querySelectorAll(".pp-page .ln")].map((line) => line.textContent).join("\n")
  return { controller, status, drawn, faces, measure, onPickCell }
}

describe("paged preview controller", () => {
  it("sets the pages once the cells arrive, then redraws an edit without setting the file again", async () => {
    const units = (await parseIdml(await facingPagesPackage())).units
    const title = units.find((unit) => unit.sourceText.trim() === "Genesis")!
    const { controller: preview, status, drawn, faces, measure, onPickCell } = await open()

    // Nothing is set before the whole file's cells are here; the pages have their places already.
    await vi.waitFor(() => expect(status()?.fonts.length).toBeGreaterThan(0))
    expect(status()).toMatchObject({ phase: "opening" })
    expect(faces).toHaveBeenCalledOnce()
    expect(status()!.fonts.every((font) => font.source === "missing")).toBe(true)
    // The page boxes are mounted, but no word is measured until the fonts are in and the first pass runs:
    // a width taken while a font is still loading would be a fallback's, and it would be kept.
    expect(document.querySelectorAll(".pp-page").length).toBeGreaterThan(0)
    expect(measure).not.toHaveBeenCalled()

    const cells = units.map((unit) => cellFor(unit))
    preview.setCells(cells)
    await vi.waitFor(() => expect(status()).toMatchObject({ phase: "ready", updating: false }))
    await vi.waitFor(() => expect(drawn()).toContain("Genesis"))
    // A page set in a fallback face is flagged.
    expect(document.querySelector(".pp-flag")?.textContent).toContain("note:missing-font")

    // A click on a line goes to the cell that holds it.
    const line = [...document.querySelectorAll(".pp-page .ln")].find((each) => each.textContent === "Genesis")!
    line.querySelector("text")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    expect(onPickCell).toHaveBeenCalledWith(title.id)

    // The cell the editor is on is highlighted, and only it.
    preview.setActiveCell(title.id, true)
    expect([...document.querySelectorAll(".ln.act")].map((each) => each.textContent)).toEqual(["Genesis"])

    // One cell changes; the others are the same objects.
    preview.setCells(cells.map((cell) => (cell.id === title.id ? cellFor(title, "Bereshit") : cell)))
    await vi.waitFor(() => expect(drawn()).toContain("Bereshit"))
    expect(drawn()).not.toMatch(/^Genesis$/m)
    await vi.waitFor(() => expect(status()).toMatchObject({ phase: "ready", updating: false, behind: 0 }))

    // What the fidelity check reads: each page's lines of cell text, under the page's own label.
    const texts = await preview.pageTexts()
    const page = texts.find((each) => each.lines.some((each) => each.text === "Bereshit"))!
    expect(fidelityReport(texts, [
      { page: page.name, text: "Bereshit" },
      { page: texts.find((each) => each !== page)!.name, text: "bereshit" },
      { page: page.name, text: "no such words" },
    ])).toMatchObject({
      sampled: 3,
      matched: 1,
      results: [{ outcome: "match" }, { outcome: "moved" }, { outcome: "not-found" }],
    })
  })

  it("compares the lines of the pages with the lines of a PDF's pages", () => {
    const line = (text: string) => ({ story: "Stories/Story_u1.xml", text })
    const pages = [
      { name: "1", lines: [line("1 In the beginning God created"), line("the heavens and the earth.")] },
      { name: "2", lines: [line("2 The earth did not have any shape."), line("And it was empty."), line("Nowhere in the reference")] },
    ]
    // The PDF sets the verse number on a line of its own, breaks one line at another word,
    // and has page 2's second line on page 1.
    const reference = [
      ["1", "In the beginning God created", "the heavens and the earth. And it was empty."],
      ["2 The earth did not", "have any shape."],
    ]
    expect(lineFidelity(pages, reference)).toEqual({
      pages: 2, lines: 5, same: 1, samePage: 2, moved: 1, unknown: 1, pagesSame: 1, pagesOff: ["2"],
    })
  })
})
