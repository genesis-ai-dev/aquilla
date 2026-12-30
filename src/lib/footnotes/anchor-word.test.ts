import { expect, it } from "vitest"
import { lastVisibleWordBeforeFootnote } from "./anchor-word"

// The word is written into the footnote, so a fragment would be saved.
it.each([
  ["In the well-known beginning, ", "beginning"],
  ["a well-known", "well-known"],
  ["he said \\f + \\ft note\\f*", "said"],
  ["यीशु प्रभु", "प्रभु"],
  ["في البَدْءِ", "البَدْءِ"],
  ["ਯਿਸੂ ਪ੍ਰਭੂ।", "ਪ੍ਰਭੂ"],
  ["พระเจ้าทรงสร้าง โลก", "โลก"],
  ["", ""],
])("takes the whole last word of %j", (text, word) => {
  expect(lastVisibleWordBeforeFootnote(text)).toBe(word)
})

it("takes one word, not the whole phrase, from text without spaces", () => {
  const text = "พระเจ้าทรงสร้างโลก"
  const word = lastVisibleWordBeforeFootnote(text)
  expect(text.endsWith(word)).toBe(true)
  expect(word).toBe("โลก")
})
