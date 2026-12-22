import { describe, expect, it } from "vitest"
import { parseIdml } from "@aquilla/idml-roundtrip"
import type { DisplayLine, DisplayPage } from "./display"
import type { MeasureAsk } from "./engine"
import { facingPagesPackage as fixture, flatMeasure, loopbackWorker } from "./test-loopback"
import { createPagedPreviewClient } from "./worker-client"

// A real package (two facing pages, a threaded story, a master with a running
// header), through the real worker code, over a channel that copies every
// message the way postMessage does. Only the browser is stood in for: every
// character measures half its point size.
function lineTexts(pages: readonly DisplayPage[]): string[][] {
  return pages.map((page) => page.ops
    .filter((op): op is DisplayLine => op.op === "line")
    .map((line) => line.runs.map((run) => run.text).join("")))
}

function client() {
  const asks: MeasureAsk[] = []
  const preview = createPagedPreviewClient({
    createWorker: loopbackWorker,
    measure: async (ask) => {
      asks.push(ask)
      return flatMeasure(ask)
    },
  })
  return { preview, asks }
}

describe("paged preview worker", () => {
  it("opens a package, has the page measure its words once, and draws its pages", async () => {
    const { preview, asks } = client()
    const opened = await preview.open(await fixture())
    expect(opened.boxes.length).toBeGreaterThan(0)
    expect(opened.faces.length).toBeGreaterThan(0)
    expect(asks).toHaveLength(0)

    const layout = await preview.compose([])
    expect(layout.boxes.length).toBeGreaterThanOrEqual(opened.boxes.length)
    // Every face is told to the page before any text in it is measured, and no word is asked for twice.
    const told = new Set(asks.flatMap((ask) => ask.faces.map((face) => face.id)))
    const seen = new Set<string>()
    for (const ask of asks) {
      for (const request of ask.requests) {
        expect(told.has(request.face)).toBe(true)
        for (const text of request.texts) {
          expect(seen.has(`${request.face}\n${text}`)).toBe(false)
          seen.add(`${request.face}\n${text}`)
        }
      }
    }
    expect(seen.size).toBeGreaterThan(0)

    const all = layout.boxes.map((_, index) => index)
    const drawn = await preview.pages(all)
    const lines = drawn.pages.flatMap((page) => page.ops.filter((op): op is DisplayLine => op.op === "line"))
    // The title's page break sends the verse to the second page, under the master's running
    // header: that page's number, then the title the header's variable finds before the page.
    expect(lineTexts(drawn.pages)).toEqual([["Genesis"], ["9page Genesis", "1In thebeginning", "second"]])
    // Every format a run names was sent with the pages, and only once.
    const formats = new Set(drawn.formats.map((format) => format.id))
    expect(lines.every((line) => line.runs.every((run) => formats.has(run.format)))).toBe(true)
    expect((await preview.pages(all)).formats).toEqual([])

    // The pages hold the package's translatable text: every unit the importer makes is on a line.
    const parsed = await parseIdml(await fixture())
    const keys = new Set(lines.map((line) => line.key))
    expect(parsed.units.length).toBeGreaterThan(0)
    for (const unit of parsed.units) {
      expect(keys.has(`${unit.locator.memberPath}#${unit.locator.elementPath}`), unit.id).toBe(true)
    }
    preview.dispose()
  })

  it("redraws only the pages an edit moved, with the new text on them", async () => {
    const { preview } = client()
    await preview.open(await fixture())
    const layout = await preview.compose([])
    const all = layout.boxes.map((_, index) => index)
    const before = await preview.pages(all)
    const line = before.pages
      .flatMap((page) => page.ops.filter((op): op is DisplayLine => op.op === "line"))
      .find((each) => each.key && each.slot >= 0)
    expect(line).toBeDefined()

    const changed = await preview.patch([{ key: line!.key!, slots: [[line!.slot, "Zzyzx"]] }])
    expect(changed.all || changed.pages.length > 0).toBe(true)
    const after = await preview.pages(changed.all ? all : changed.pages)
    expect(lineTexts(after.pages).flat().some((text) => text.includes("Zzyzx"))).toBe(true)

    // Patching the same text again moves nothing.
    const again = await preview.patch([{ key: line!.key!, slots: [[line!.slot, "Zzyzx"]] }])
    expect(again).toMatchObject({ pages: [], all: false })
    preview.dispose()
  })

  it("rejects calls made after it is closed", async () => {
    const { preview } = client()
    preview.dispose()
    await expect(preview.pages([0])).rejects.toThrow("closed")
  })
})
