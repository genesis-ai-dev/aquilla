import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { parseIdml } from "./engine.js"
import {
  buildIdmlLayoutModel,
  forEachIdmlLayoutParagraph,
  idmlLayoutMasterPage,
  idmlLayoutParagraphKey,
} from "./layout-model.js"
import type { IdmlLayoutParagraph } from "./layout-model.js"
import { makeFacingPagesIdml as facingPagesPackage } from "./test-helpers/layout-fixture.js"

const fixture = (name: string): Promise<Uint8Array> => (
  readFile(resolve(import.meta.dirname, "../fixtures/valid", name)).then((bytes) => new Uint8Array(bytes))
)

describe("buildIdmlLayoutModel", () => {
  it.each(["feature-rich.idml", "biblica-profile.idml"])(
    "holds every paragraph unit parseIdml finds in %s, with the same slots",
    async (name) => {
      const bytes = await fixture(name)
      const parsed = await parseIdml(bytes)
      const model = await buildIdmlLayoutModel(bytes)
      const paragraphs = new Map<string, IdmlLayoutParagraph>()
      forEachIdmlLayoutParagraph(model, (paragraph, story) => {
        paragraphs.set(idmlLayoutParagraphKey(story.memberPath, paragraph.elementPath), paragraph)
      })

      const units = parsed.units.filter((unit) => unit.locator.scope !== "custom-variable")
      expect(units.length).toBeGreaterThan(0)
      for (const unit of units) {
        const paragraph = paragraphs.get(idmlLayoutParagraphKey(unit.locator.memberPath, unit.locator.elementPath))
        expect(paragraph, unit.id).toBeDefined()
        // A translation is written by slot number, so an editable slot must be one item with the engine's text.
        const slotTexts = new Map<number, string>()
        for (const item of paragraph!.items) {
          if (item.kind === "text" && item.editable) slotTexts.set(item.slot, item.text)
        }
        for (const slot of unit.slots.filter((entry) => entry.editable)) {
          expect(slotTexts.get(slot.index), `${unit.id} slot ${slot.index}`).toBe(slot.text)
        }
        expect(paragraph!.style).toBe(unit.paragraphStyleId ?? "")
      }
    },
  )

  it("reads pages, threaded frames, masters and flattened styles", async () => {
    const model = await buildIdmlLayoutModel(await facingPagesPackage())

    expect(model.pages.map((page) => [page.name, page.side, page.width, page.height, page.spreadX])).toEqual([
      ["8", "left", 400, 600, 0],
      ["9", "right", 400, 600, 400],
    ])
    expect(model.pages[0]).toMatchObject({ master: "m", overrides: ["mx"], margins: [33, 39, 22, 21] })
    // Both pages' corners coincide on the spread, so the master's items do not move, whatever
    // the two pages' inner zero points are. The right page moves them by its transform.
    expect(idmlLayoutMasterPage(model, model.pages[0]!)).toEqual({ page: model.masters.m!.pages[0], dx: 0, dy: 0 })
    expect(idmlLayoutMasterPage(model, model.pages[1]!)).toEqual({ page: model.masters.m!.pages[1], dx: 3, dy: 4 })

    // Thread order, whatever order the spread lists its frames in.
    const body = model.stories.body!
    expect(body.frames.map((index) => model.frames[index]!.id)).toEqual(["f1", "f2"])
    const first = model.frames[body.frames[0]!]!
    expect(first).toMatchObject({
      page: 0,
      box: { x: 40, y: 50, width: 160, height: 500 },
      // The frame's own setting wins over its object style; the rest comes from the style.
      columns: 2,
      gutter: 9,
      insets: [1, 2, 3, 4],
      firstBaseline: "LeadingOffset",
      rotated: false,
    })
    expect(model.frames[body.frames[1]!]).toMatchObject({ page: 1, box: { x: 40, y: 50 } })
    expect(model.pages[0]!.items).toEqual([
      expect.objectContaining({ kind: "text", id: "f1", fill: "rgb(255 255 255)" }),
    ])

    // The master: a header frame on its right page, a band that crosses both, nothing from the hidden layer.
    const master = model.masters.m!
    expect(master.pages.map((page) => page.items.map((item) => item.id))).toEqual([["band"], ["mh", "band"]])
    expect(master.pages[0]!.items[0]).toMatchObject({
      kind: "shape",
      box: { x: 0, y: 0, width: 800, height: 5 },
      path: "M0 0L0 5L800 5L800 0L0 0Z",
      fill: "rgb(128 186 200)",
    })
    expect(master.pages[1]!.items[1]).toMatchObject({ box: { x: -400, y: 0 } })
    expect(model.stories.head!.frames.map((index) => model.frames[index]!.page)).toEqual([-1])

    expect(model.paragraphStyles["ParagraphStyle/Body"]).toEqual({
      appliedFont: "Root Serif",
      pointSize: 9.5,
      horizontalScale: 92,
      leading: 10,
      firstLineIndent: 8,
      justification: "LeftJustified",
    })
    // A style with no BasedOn still stands on the root paragraph style.
    expect(model.paragraphStyles["ParagraphStyle/Title"]).toMatchObject({
      appliedFont: "Root Serif",
      pointSize: 14,
      // A title outlined in the paper's colour, to clear a rule drawn through it.
      strokeColor: "Color/Paper",
      strokeWeight: 4,
      sameParaStyleSpacing: 0,
    })
    expect(model.characterStyles["CharacterStyle/Verse"]).toEqual({ fontStyle: "Bold", position: "Superscript" })
    expect(model.textVariables.vBook).toMatchObject({
      type: "MatchParagraphStyleType",
      appliedStyle: "ParagraphStyle/Title",
      searchStrategy: "FirstOnPage",
    })
  })

  it("keeps a paragraph's breaks, tabs, markers and variables in document order", async () => {
    const model = await buildIdmlLayoutModel(await facingPagesPackage())
    const shape = (paragraph: IdmlLayoutParagraph): string[] => paragraph.items.map((item) => {
      if (item.kind === "text") return `${item.slot}${item.editable ? "" : "!"}:${item.text}`
      if (item.kind === "marker") return item.marker
      if (item.kind === "variable") return `var:${item.variable}=${item.resultText}`
      return item.kind
    })

    const [title, verse] = model.stories.body!.paragraphs
    expect(shape(title!)).toEqual(["0:Genesis", "break"])
    expect(title!.items[0]).toMatchObject({ props: { paragraphBreakType: "NextPage" } })
    expect(shape(verse!)).toEqual(["0:1", "1:In the", "tab", "2:beginning", "break", "3:second"])
    expect(verse!.items[0]).toMatchObject({ style: "CharacterStyle/Verse" })
    expect(verse!.props).toEqual({ spaceBefore: 4 })

    expect(shape(model.stories.head!.paragraphs[0]!)).toEqual([
      "page-number", "1:", "tab", "2:page ", "var:vBook=Genesis",
    ])
  })
})
