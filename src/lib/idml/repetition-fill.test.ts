import { describe, expect, it } from "vitest"
import { validateIdmlTranslation } from "@aquilla/idml-roundtrip"
import {
  parseRepeatedParagraphUnits,
  repeatedParagraphTargetHtml,
  type RepeatedParagraphUnits,
} from "./__fixtures__/repeated-paragraphs"
import { planIdmlRepetitionFill, type IdmlRepetitionCell } from "./repetition-fill"
import { emptyIdmlEditableHtml } from "./preview-segment"
import { idmlTargetHoldsTranslation } from "./protected-html"

describe("planIdmlRepetitionFill (AQU-2923)", () => {
  it("rebuilds the receiving cell's target on its OWN contract, keeping a token the origin lacks", async () => {
    const { origin, receiver, units } = await fixture()
    const withBreak = units.withBreak

    const fill = planIdmlRepetitionFill(receiver, "Objetivos", origin)

    expect(fill.kind).toBe("rebuilt")
    if (fill.kind !== "rebuilt") return
    // Valid against ITS own source — the thing the copied shell was not.
    expect(
      validateIdmlTranslation(withBreak.sourceHtml, fill.valueHtml, withBreak.metadata).valid,
    ).toBe(true)
    // The translation is in the editable slot, and the <br> token survives.
    expect(fill.valueHtml).toContain("Objetivos")
    expect(fill.valueHtml).toContain('data-idml-token="0"')
    expect(fill.value.replace(/\n+$/, "")).toBe("Objetivos")
    expect(idmlTargetHoldsTranslation(fill.valueHtml)).toBe(true)
  })

  it("documents the bug: copying the origin's HTML verbatim fails the receiver's own contract", async () => {
    const { origin, units } = await fixture()
    const withBreak = units.withBreak

    // Exactly what propagation used to write: the confirmed cell's own HTML.
    const copied = validateIdmlTranslation(
      withBreak.sourceHtml,
      origin.translatedHtml!,
      withBreak.metadata,
    )
    expect(copied.valid).toBe(false)
  })

  it("leaves a plain (non-IDML) cell to the caller's existing copy", async () => {
    const { origin } = await fixture()
    expect(planIdmlRepetitionFill({ id: "plain-cell" }, "Objetivos", origin)).toEqual({
      kind: "plain",
    })
  })

  it("refuses a receiver whose slots are split differently instead of writing something invalid", async () => {
    const { origin, units } = await fixture()
    const receiver: IdmlRepetitionCell = {
      id: units.twoSlots.id,
      originalHtml: units.twoSlots.sourceHtml,
      metadata: { idml: units.twoSlots.metadata },
    }

    expect(planIdmlRepetitionFill(receiver, "Objetivos", origin)).toEqual({
      kind: "refused",
      reason: "slot-boundaries-differ",
    })
  })

  it("refuses an IDML cell with no protected source HTML to rebuild on", async () => {
    const { origin, units } = await fixture()
    expect(
      planIdmlRepetitionFill({ id: "no-source", metadata: { idml: units.plain.metadata } }, "x", origin),
    ).toEqual({ kind: "refused", reason: "missing-source-contract" })
  })

  it("refuses metadata it cannot read rather than guessing at the structure", async () => {
    const { origin, units } = await fixture()
    expect(
      planIdmlRepetitionFill(
        { id: "v1", originalHtml: units.plain.sourceHtml, metadata: { idml: { version: 1 } } },
        "x",
        origin,
      ),
    ).toEqual({ kind: "refused", reason: "unsupported-metadata" })
  })

  it("fills a one-slot receiver from a plain origin, the propagated text going in that slot", async () => {
    const { receiver } = await fixture()
    const fill = planIdmlRepetitionFill(receiver, "Objetivos", { id: "plain-origin" })
    expect(fill.kind).toBe("rebuilt")
    if (fill.kind !== "rebuilt") return
    expect(fill.valueHtml).toContain("Objetivos")
    expect(fill.valueHtml).toContain('data-idml-token="0"')
  })

  it("rebuilds a one-slot receiver when the IDML origin is still an unplaced preview (empty editable slot)", async () => {
    const { receiver, units } = await fixture()
    // Exact shape `EditorTable.commitTranslated` writes when a user types into
    // an untranslated IDML cell and leaves it: plain text in `value`, empty
    // editable slot in `translatedHtml`.
    const previewOrigin: IdmlRepetitionCell = {
      id: units.plain.id,
      originalHtml: units.plain.sourceHtml,
      translatedHtml: emptyIdmlEditableHtml(units.plain.sourceHtml, units.plain.metadata),
      metadata: { idml: units.plain.metadata },
    }

    const fill = planIdmlRepetitionFill(receiver, "Objectifs", previewOrigin)

    expect(fill.kind).toBe("rebuilt")
    if (fill.kind !== "rebuilt") return
    expect(
      validateIdmlTranslation(units.withBreak.sourceHtml, fill.valueHtml, units.withBreak.metadata).valid,
    ).toBe(true)
    expect(fill.valueHtml).toContain("Objectifs")
    expect(fill.valueHtml).toContain('data-idml-token="0"')
    expect(fill.value.replace(/\n+$/, "")).toBe("Objectifs")

    const twoSlotsReceiver: IdmlRepetitionCell = {
      id: units.twoSlots.id,
      originalHtml: units.twoSlots.sourceHtml,
      metadata: { idml: units.twoSlots.metadata },
    }
    expect(planIdmlRepetitionFill(twoSlotsReceiver, "Objectifs", previewOrigin)).toEqual({
      kind: "refused",
      reason: "slot-boundaries-differ",
    })
  })
})

async function fixture(): Promise<{
  origin: IdmlRepetitionCell
  receiver: IdmlRepetitionCell
  units: RepeatedParagraphUnits
}> {
  const units = await parseRepeatedParagraphUnits()
  return {
    origin: {
      id: units.plain.id,
      originalHtml: units.plain.sourceHtml,
      translatedHtml: repeatedParagraphTargetHtml(units.plain, "Objetivos"),
      metadata: { idml: units.plain.metadata },
    },
    receiver: {
      id: units.withBreak.id,
      originalHtml: units.withBreak.sourceHtml,
      metadata: { idml: units.withBreak.metadata },
    },
    units,
  }
}
