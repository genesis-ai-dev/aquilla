import { describe, expect, it } from "vitest"
import { validateIdmlTranslation } from "@aquilla/idml-roundtrip"
import {
  parseRepeatedParagraphUnits,
  repeatedParagraphTargetHtml,
} from "./__fixtures__/repeated-paragraphs"
import { replaceInIdmlCell, type ReplaceableIdmlCell } from "./replace-protected"
import { emptyIdmlEditableHtml } from "./preview-segment"

// AQU-2923 — Joel's reproduction: two rows read "Objectives", repetition
// auto-fill wrote the first row's shell into the second, and Find & replace
// then refused the whole file. The replacement has to go through on both.
describe("replaceInIdmlCell (AQU-2923)", () => {
  it("repairs a cell an earlier propagation corrupted, then replaces in it", async () => {
    const units = await parseRepeatedParagraphUnits()
    const corrupted: ReplaceableIdmlCell = {
      id: units.withBreak.id,
      originalHtml: units.withBreak.sourceHtml,
      // The other paragraph's target: no <br> token, and its slot identity
      // does not satisfy this paragraph's contract.
      translatedHtml: repeatedParagraphTargetHtml(units.plain, "Objectives"),
      translated: "Objectives",
      metadata: { idml: units.withBreak.metadata },
    }
    // The state the ticket describes: unusable as it stands.
    expect(
      validateIdmlTranslation(
        units.withBreak.sourceHtml,
        corrupted.translatedHtml!,
        units.withBreak.metadata,
      ).valid,
    ).toBe(false)

    const snapshot = replaceInIdmlCell(corrupted, "Objectives", "Objective", "Objective")

    expect(snapshot).toBeDefined()
    expect(snapshot!.value.replace(/\n+$/, "")).toBe("Objective")
    expect(snapshot!.valueHtml).toContain("Objective")
    expect(snapshot!.valueHtml).toContain('data-idml-token="0"')
    expect(
      validateIdmlTranslation(
        units.withBreak.sourceHtml,
        snapshot!.valueHtml,
        units.withBreak.metadata,
      ).valid,
    ).toBe(true)
  })

  it("replaces in a healthy cell without touching anything else", async () => {
    const units = await parseRepeatedParagraphUnits()
    const healthy: ReplaceableIdmlCell = {
      id: units.withBreak.id,
      originalHtml: units.withBreak.sourceHtml,
      translatedHtml: repeatedParagraphTargetHtml(units.withBreak, "Objectives"),
      translated: "Objectives\n",
      metadata: { idml: units.withBreak.metadata },
    }

    const snapshot = replaceInIdmlCell(healthy, "Objectives", "Objective", "Objective\n")

    expect(snapshot).toBeDefined()
    expect(snapshot!.valueHtml).toContain("Objective")
    expect(snapshot!.valueHtml).toContain('data-idml-token="0"')
  })

  it("replaces in a cell whose copied paragraph had a different number of runs", async () => {
    const units = await parseRepeatedParagraphUnits()
    const copied: ReplaceableIdmlCell = {
      id: units.twoSlots.id,
      originalHtml: units.twoSlots.sourceHtml,
      translatedHtml: repeatedParagraphTargetHtml(units.plain, "Objectives"),
      translated: "Objectives",
      metadata: { idml: units.twoSlots.metadata },
    }

    const snapshot = replaceInIdmlCell(copied, "Objectives", "Objective", "Objective")

    expect(snapshot?.value).toBe("Objective")
    expect(
      validateIdmlTranslation(units.twoSlots.sourceHtml, snapshot!.valueHtml, units.twoSlots.metadata).valid,
    ).toBe(true)
  })

  it("returns undefined, rather than throwing, for a cell it cannot repair", async () => {
    const units = await parseRepeatedParagraphUnits()
    const unrepairable: ReplaceableIdmlCell = {
      id: units.twoSlots.id,
      originalHtml: units.twoSlots.sourceHtml,
      // Another paragraph's shell, and not the words the cell holds.
      translatedHtml: repeatedParagraphTargetHtml(units.plain, "Objectives"),
      translated: "Objectives of the lesson",
      metadata: { idml: units.twoSlots.metadata },
    }

    expect(replaceInIdmlCell(unrepairable, "Objectives", "Objective", "Objective")).toBeUndefined()
  })

  it("rebuilds and replaces a single-slot preview cell, and refuses a multi-slot preview cell without wiping it", async () => {
    const units = await parseRepeatedParagraphUnits()
    const singlePreview: ReplaceableIdmlCell = {
      id: units.plain.id,
      originalHtml: units.plain.sourceHtml,
      translatedHtml: emptyIdmlEditableHtml(units.plain.sourceHtml, units.plain.metadata),
      translated: "Objectifs",
      metadata: { idml: units.plain.metadata },
    }
    const snapshot = replaceInIdmlCell(singlePreview, "Objectifs", "Buts")
    expect(snapshot).toBeDefined()
    expect(snapshot!.value).toBe("Buts")
    expect(snapshot!.valueHtml).toContain("Buts")
    expect(
      validateIdmlTranslation(units.plain.sourceHtml, snapshot!.valueHtml, units.plain.metadata).valid,
    ).toBe(true)

    const multiPreview: ReplaceableIdmlCell = {
      id: units.twoSlots.id,
      originalHtml: units.twoSlots.sourceHtml,
      translatedHtml: emptyIdmlEditableHtml(units.twoSlots.sourceHtml, units.twoSlots.metadata),
      translated: "Objectifs",
      metadata: { idml: units.twoSlots.metadata },
    }
    expect(replaceInIdmlCell(multiPreview, "Objectifs", "Buts")).toBeUndefined()
  })
})
