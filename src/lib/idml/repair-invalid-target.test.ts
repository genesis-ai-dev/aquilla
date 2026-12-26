import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { validateIdmlTranslation, type IdmlFormatMetadataV2 } from "@aquilla/idml-roundtrip"
import {
  parseRepeatedParagraphUnits,
  repeatedParagraphTargetHtml,
} from "./__fixtures__/repeated-paragraphs"
import { repairInvalidIdmlTargetHtml } from "./repair-invalid-target"

const STYLE = "CharacterStyle/$ID/[No character style]"

function paragraph(slots: readonly string[], withBreak: boolean): string {
  const spans = slots.map((text, index) =>
    `<span data-idml-slot="${index}" data-idml-character-style="${STYLE}" data-idml-protected="slot">${text}</span>`,
  ).join("")
  const br = withBreak
    ? `<br data-idml-token="0" data-idml-token-kind="br" data-idml-protected="token" contenteditable="false">`
    : ""
  return `<p data-idml-version="2">${spans}${br}</p>`
}

function metadata(slotCount: number, withBreak: boolean): IdmlFormatMetadataV2 {
  const sequence = Array.from({ length: slotCount }, (_, index) => `slot:${index}:editable:${STYLE}`)
  if (withBreak) sequence.push("token:0:br")
  return {
    version: 2,
    slotCount,
    editableSlotIndexes: Array.from({ length: slotCount }, (_, index) => index),
    protectedTokenCount: withBreak ? 1 : 0,
    anchorSequenceHash: createHash("sha256").update(sequence.join("\u0000")).digest("hex"),
  }
}

describe("repairInvalidIdmlTargetHtml", () => {
  it("drops an extra line break copied onto a paragraph that has none, keeping the slot texts", () => {
    const source = paragraph(["อวยพรชนทุกชาติ:", " ", "ปฐมกาล 12:1 – 14:24", "."], false)
    const target = paragraph(["อวยพรชนทุกชาติ:", " ", "ปฐมกาล 12:1 – 14:24", "."], true)
    const meta = metadata(4, false)
    expect(validateIdmlTranslation(source, target, meta).valid).toBe(false)

    const repaired = repairInvalidIdmlTargetHtml({
      id: "176",
      originalHtml: source,
      translatedHtml: target,
      translated: "อวยพรชนทุกชาติ: ปฐมกาล 12:1 – 14:24.\n",
      metadata: { idml: meta },
    })

    expect(repaired).toBeDefined()
    expect(repaired!.valueHtml).not.toContain("data-idml-token")
    expect(repaired!.valueHtml).toContain("อวยพรชนทุกชาติ:")
    expect(repaired!.value).not.toMatch(/\n$/)
    expect(validateIdmlTranslation(source, repaired!.valueHtml, meta).valid).toBe(true)
  })

  it("restores a line break the source has when the copied target dropped it", () => {
    const source = paragraph(["ทาส:", " ", "ปฐมกาล 15:1 – 20:18", ""], true)
    const target = paragraph(["ทาส:", " ", "ปฐมกาล 15:1 – 20:18", ""], false)
    const meta = metadata(4, true)
    expect(validateIdmlTranslation(source, target, meta).valid).toBe(false)

    const repaired = repairInvalidIdmlTargetHtml({
      id: "191",
      originalHtml: source,
      translatedHtml: target,
      translated: "ทาส: ปฐมกาล 15:1 – 20:18",
      metadata: { idml: meta },
    })

    expect(repaired?.valueHtml).toContain('data-idml-token="0"')
    expect(repaired?.value).toMatch(/\n$/)
    expect(validateIdmlTranslation(source, repaired!.valueHtml, meta).valid).toBe(true)
  })

  it("leaves a target that already matches its source alone", () => {
    const source = paragraph(["Alpha"], false)
    const meta = metadata(1, false)
    expect(repairInvalidIdmlTargetHtml({
      id: "ok",
      originalHtml: source,
      translatedHtml: paragraph(["Beta"], false),
      metadata: { idml: meta },
    })).toBeUndefined()
  })

  it("repairs the reported repetition shape by putting the translation on the receiver's own break", async () => {
    const units = await parseRepeatedParagraphUnits()
    const repaired = repairInvalidIdmlTargetHtml({
      id: units.withBreak.id,
      originalHtml: units.withBreak.sourceHtml,
      translatedHtml: repeatedParagraphTargetHtml(units.plain, "Objectives"),
      translated: "Objectives",
      metadata: { idml: units.withBreak.metadata },
    })
    expect(repaired?.valueHtml).toContain("Objectives")
    expect(repaired?.valueHtml).toContain('data-idml-token="0"')
    expect(validateIdmlTranslation(
      units.withBreak.sourceHtml,
      repaired!.valueHtml,
      units.withBreak.metadata,
    ).valid).toBe(true)
  })
})
