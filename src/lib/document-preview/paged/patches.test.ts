import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import {
  exportIdml as exportWithSharedEngine,
  parseIdml,
  renderIdmlUnitHtml,
  validateExport,
  type IdmlTranslationUnit,
} from "@aquilla/idml-roundtrip"
import type { CellData } from "@/hooks/useCells"
import { exportIdml, type IdmlExportExecutor } from "@/lib/export/exporters/idml"
import { IDML_REJOIN_METADATA_KEY, idmlRejoinMetadata } from "@/lib/idml/rejoin"
import type { DisplayLine } from "./display"
import { PagedCellPatches } from "./patches"
import { facingPagesPackage as fixture, flatMeasure, loopbackWorker } from "./test-loopback"
import { createPagedPreviewClient } from "./worker-client"

// The cells here are what an import makes of a real package: the engine's own
// units, with the metadata and the protected HTML it stores.

const executor: IdmlExportExecutor = {
  parse: async (bytes) => parseIdml(bytes),
  export: (bytes, translations) => exportWithSharedEngine(bytes, translations, { strict: true }),
  validate: (bytes, manifest) => validateExport(bytes, manifest),
}

function html(unit: IdmlTranslationUnit, text: (slot: number) => string): string {
  return renderIdmlUnitHtml({
    ...unit,
    slots: unit.slots.map((slot, index) => ({ ...slot, text: slot.editable ? text(index) : slot.text })),
  })
}

function cellFor(unit: IdmlTranslationUnit, translate?: (slot: number) => string): CellData {
  return {
    id: unit.id,
    fileId: "file-idml",
    original: unit.sourceText,
    originalHtml: unit.sourceHtml,
    translated: translate ? unit.slots.map((slot, index) => (slot.editable ? translate(index) : "")).join("") : "",
    translatedHtml: html(unit, translate ?? (() => "")),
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

async function pageText(bytes: ArrayBuffer, patches: Parameters<ReturnType<typeof createPagedPreviewClient>["compose"]>[0]): Promise<string> {
  const preview = createPagedPreviewClient({ createWorker: loopbackWorker, measure: flatMeasure })
  await preview.open(bytes)
  const layout = await preview.compose(patches)
  const drawn = await preview.pages(layout.boxes.map((_, index) => index))
  preview.dispose()
  return drawn.pages
    .flatMap((page) => page.ops.filter((op): op is DisplayLine => op.op === "line"))
    .map((line) => line.runs.map((run) => run.text).join(""))
    .join("\n")
}

describe("PagedCellPatches", () => {
  // The rule the panel states: a page shows the words a download would hold.
  it("puts on the pages the slot texts the export writes into the package", async () => {
    const parsed = await parseIdml(await fixture())
    const word = (unit: IdmlTranslationUnit, slot: number): string => `Qz${unit.order}x${slot}`
    const translated = parsed.units.filter((unit) => unit.metadata.editableSlotIndexes.length > 0)
    expect(translated.length).toBeGreaterThan(0)
    const cells = parsed.units.map((unit) => cellFor(unit, (slot) => word(unit, slot)))

    const result = await exportIdml(await fixture(), cells, executor)
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const stories = (await Promise.all(
      Object.keys(zip.files).filter((name) => name.startsWith("Stories/")).map((name) => zip.file(name)!.async("string")),
    )).join("")

    const { patches, approximated, behind } = new PagedCellPatches().update(cells)
    expect({ approximated, behind }).toEqual({ approximated: 0, behind: 0 })
    const pages = await pageText(await fixture(), patches)
    let checked = 0
    for (const unit of translated) {
      for (const slot of unit.metadata.editableSlotIndexes) {
        expect(stories, unit.id).toContain(word(unit, slot))
        expect(pages, unit.id).toContain(word(unit, slot))
        checked += 1
      }
    }
    expect(checked).toBeGreaterThan(1)
  })

  it("costs nothing for cells that did not change, and gives a removed or emptied cell its source back", async () => {
    const parsed = await parseIdml(await fixture())
    const unit = parsed.units.find((each) => each.metadata.editableSlotIndexes.length > 0)!
    const cells = parsed.units.map((each) => cellFor(each, each === unit ? () => "Nuevo" : undefined))
    const tracker = new PagedCellPatches()
    const key = `${unit.locator.memberPath}#${unit.locator.elementPath}`
    const slots = unit.metadata.editableSlotIndexes.map((position) => unit.locator.slotIndexes[position]!)

    const first = tracker.update(cells)
    expect(first.patches.find((patch) => patch.key === key)?.slots).toEqual(slots.map((slot) => [slot, "Nuevo"]))
    expect(tracker.update(cells).patches).toEqual([])
    expect(tracker.place(unit.id)).toEqual({ key, slots })
    expect(tracker.cellAt(key, slots[0]!)).toBe(unit.id)

    // A line the export refuses (its protected source is gone) keeps what the page last showed.
    const broken = cells.map((cell) => (cell.id === unit.id ? { ...cell, translated: "Otro", originalHtml: undefined } : cell))
    const refused = tracker.update(broken)
    expect(refused.behind).toBe(1)
    expect(refused.patches).toEqual([])

    // The server's copy of an edit is a new object with the same text: nothing is sent for it.
    expect(tracker.update(cells.map((cell) => ({ ...cell }))).patches).toEqual([])

    const emptied = cells.map((cell) => (cell.id === unit.id ? cellFor(unit) : cell))
    expect(tracker.update(emptied)).toMatchObject({ behind: 0, patches: [{ key, slots: slots.map((slot) => [slot, null]) }] })

    tracker.update(cells)
    const removed = tracker.update(cells.filter((cell) => cell.id !== unit.id))
    expect(removed.patches).toEqual([{ key, slots: slots.map((slot) => [slot, null]) }])
    expect(tracker.place(unit.id)).toBeUndefined()
  })

  it("sends a cell cut from a paragraph as the part of the slot it holds", async () => {
    const parsed = await parseIdml(await fixture())
    const unit = parsed.units.find((each) => (
      each.metadata.editableSlotIndexes.length === 1 && each.slots.length === 1 && /^\S{4,}$/.test(each.slots[0]!.text)
    ))!
    const source = unit.slots[0]!.text
    const cut = Math.max(1, Math.floor(source.length / 2))
    const slice = (index: number, start: number, end: number, translation: string): CellData => {
      const part: IdmlTranslationUnit = { ...unit, slots: [{ ...unit.slots[0]!, text: source.slice(start, end) }] }
      const cell = cellFor({ ...part, sourceHtml: renderIdmlUnitHtml(part) }, translation ? () => translation : undefined)
      return {
        ...cell,
        id: `${unit.id}:${index}`,
        metadata: { ...cell.metadata, [IDML_REJOIN_METADATA_KEY]: idmlRejoinMetadata(index, 2, [{ slot: 0, start, end }]) },
      }
    }
    const cells = [slice(0, 0, cut, "Uno"), slice(1, cut, source.length, "")]
    const tracker = new PagedCellPatches()
    const key = `${unit.locator.memberPath}#${unit.locator.elementPath}`
    const slot = unit.locator.slotIndexes[0]!
    const { patches } = tracker.update(cells)
    expect(patches).toEqual([
      { key, slots: [], pieces: [[slot, 0, cut, "Uno"], [slot, cut, source.length, null]] },
    ])
    // Translated first half, source second half: what the export's merge writes.
    const pages = await pageText(await fixture(), patches)
    expect(pages).toContain(`Uno${source.slice(cut)}`)
  })
})
