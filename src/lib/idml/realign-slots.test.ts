import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { validateIdmlTranslation, type IdmlFormatMetadataV2 } from "@aquilla/idml-roundtrip"
import { repairInvalidIdmlTargetHtml } from "./repair-invalid-target"

// Shapes taken from Biblica's EBL and BSB files: a translation whose HTML was
// copied from a paragraph with the same words and a different number of runs.

const PLAIN = "CharacterStyle/$ID/[No character style]"
const BOLD = "CharacterStyle/Bold"
const BR = Symbol("forced line break")
type Piece = readonly [style: string, text: string] | typeof BR

function paragraph(pieces: readonly Piece[]): { html: string; metadata: IdmlFormatMetadataV2 } {
  let slots = 0
  let tokens = 0
  const sequence: string[] = []
  const html = pieces.map((piece) => {
    if (piece === BR) {
      sequence.push(`token:${tokens}:br`)
      return `<br data-idml-token="${tokens++}" data-idml-token-kind="br" data-idml-protected="token" contenteditable="false">`
    }
    const [style, text] = piece
    sequence.push(`slot:${slots}:editable:${style}`)
    return `<span data-idml-slot="${slots++}" data-idml-character-style="${style}" data-idml-protected="slot">${text}</span>`
  }).join("")
  return {
    html: `<p data-idml-version="2">${html}</p>`,
    metadata: {
      version: 2,
      slotCount: slots,
      editableSlotIndexes: Array.from({ length: slots }, (_, index) => index),
      protectedTokenCount: tokens,
      anchorSequenceHash: createHash("sha256").update(sequence.join("\u0000")).digest("hex"),
    },
  }
}

function repair(source: readonly Piece[], target: readonly Piece[], translated: string) {
  const own = paragraph(source)
  const copied = paragraph(target)
  expect(validateIdmlTranslation(own.html, own.html, own.metadata).valid).toBe(true)
  expect(validateIdmlTranslation(own.html, copied.html, own.metadata).valid).toBe(false)
  const repaired = repairInvalidIdmlTargetHtml({
    id: "cell",
    originalHtml: own.html,
    translatedHtml: copied.html,
    translated,
    metadata: { idml: own.metadata },
  })
  if (!repaired) return undefined
  const proof = validateIdmlTranslation(own.html, repaired.valueHtml, own.metadata)
  expect(proof.valid).toBe(true)
  return proof.valid ? [...proof.slots] : undefined
}

describe("a target copied from a paragraph with a different number of runs", () => {
  it("puts a heading's number in its bold run and the words in the plain one", () => {
    expect(repair(
      [[BOLD, "1.1 "], [PLAIN, "How God shows himself"]],
      [[PLAIN, "1.1 كيف يُظهر الله نفسه"]],
      "1.1 كيف يُظهر الله نفسه",
    )).toEqual(["1.1", " كيف يُظهر الله نفسه"])
  })

  it("restores the line break the copied paragraph did not have", () => {
    expect(repair(
      [[BOLD, "1.6 "], [PLAIN, "How to use the Biblica Study Bible"], BR],
      [[PLAIN, "1.6 बिब्लिका स्टडी बायबलचा वापर कसा करावा"]],
      "1.6 बिब्लिका स्टडी बायबलचा वापर कसा करावा",
    )).toEqual(["1.6", " बिब्लिका स्टडी बायबलचा वापर कसा करावा"])
  })

  it("follows the copied runs where both sides change style in the same order", () => {
    expect(repair(
      [["CharacterStyle/k", "Ex\u00adile:"], [PLAIN, " "], ["CharacterStyle/xt", "2 Kings 17:1–"], ["CharacterStyle/xt", "41"], [PLAIN, "."], BR],
      [["CharacterStyle/k", "Пленение:"], [PLAIN, " "], ["CharacterStyle/xt", "4 Царств 17:1–41"], [PLAIN, "."]],
      "Пленение: 4 Царств 17:1–41.",
    )).toEqual(["Пленение:", " ", "4 Царств 17:1–41", "", "."])
  })

  it("keeps one sentence whole when the source only splits it inside one style", () => {
    expect(repair(
      [[PLAIN, "Write down any useful ideas that you an"], [PLAIN, "d your group think of."], BR],
      [[PLAIN, "Yaadawwan faayidaa qaban barreessaa."], BR],
      "Yaadawwan faayidaa qaban barreessaa.\n",
    )).toEqual(["Yaadawwan faayidaa qaban barreessaa.", ""])
  })

  it("leaves the last lines empty when the translation has fewer lines", () => {
    expect(repair(
      [[BOLD, "TOPIC "], BR, [BOLD, "SUMMARY"], BR],
      [[PLAIN, "विषय सारांश"], BR],
      "विषय सारांश\n",
    )).toEqual(["विषय सारांश", ""])
  })

  it("keeps every word when the copied paragraph had more runs than this one", () => {
    // Reading only the slot numbers this cell has left "आदम" of "Adam and Eve".
    expect(repair(
      [[BOLD, "ADAM AND EVE"], BR],
      [[BOLD, "आदम"], [PLAIN, " "], [BOLD, "और"], [PLAIN, " "], [BOLD, "हव्वा"]],
      "आदम और हव्वा\n",
    )).toEqual(["आदम और हव्वा"])
    expect(repair(
      [[PLAIN, "Break into groups to discuss the following questions."], BR],
      [[PLAIN, "समूहों में बाटें"], [PLAIN, " और प्रश्नों पर चर्चा करें।"], BR],
      "समूहों में बाटें और प्रश्नों पर चर्चा करें।\n",
    )).toEqual(["समूहों में बाटें और प्रश्नों पर चर्चा करें।"])
  })

  it("does not guess when the translation has more lines than the source", () => {
    expect(repair(
      [[BOLD, "1.1 "], [PLAIN, "How God "], [PLAIN, "shows himself"]],
      [[PLAIN, "1.1"], BR, [PLAIN, "كيف يُظهر الله نفسه"]],
      "1.1\nكيف يُظهر الله نفسه",
    )).toBeUndefined()
  })

  it("does not guess when the markup and the stored translation say different words", () => {
    expect(repair(
      [[BOLD, "1.1 "], [PLAIN, "How God shows himself"]],
      [[PLAIN, "1.1 كيف يُظهر الله نفسه"]],
      "1.1 كيف أعلن الله عن نفسه",
    )).toBeUndefined()
  })
})
