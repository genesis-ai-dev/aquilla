import { describe, it, expect } from "vitest"
import { interpolate, translate } from "./translate"
import { bidiIsolate, stripBidiIsolates } from "./bidi"
import { en } from "./messages/en"

describe("interpolate", () => {
  it("fills named placeholders from vars", () => {
    expect(interpolate("Switch to {language}", { language: "Thai" })).toBe("Switch to Thai")
  })
  it("stringifies numeric vars", () => {
    expect(interpolate("{n} items", { n: 3 })).toBe("3 items")
  })
  it("leaves unknown placeholders intact", () => {
    expect(interpolate("Hello {name}", {})).toBe("Hello {name}")
  })
  it("returns the template unchanged when no vars are given", () => {
    expect(interpolate("Hello {name}")).toBe("Hello {name}")
  })
})

describe("translate", () => {
  it("uses the catalog value when the key is present", () => {
    expect(translate({ "common.save": "บันทึก" }, "common.save")).toBe("บันทึก")
  })
  it("falls back to English when the catalog omits the key", () => {
    expect(translate({}, "common.save")).toBe(en["common.save"])
  })
  it("falls back to English when the catalog is undefined", () => {
    expect(translate(undefined, "common.cancel")).toBe(en["common.cancel"])
  })
  it("interpolates against the resolved template", () => {
    expect(translate(undefined, "language.switchTo", { language: "Arabic" })).toBe(
      "Switch language to Arabic",
    )
  })
  it("never returns a raw key for any base key", () => {
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(translate({}, key)).not.toBe(key)
    }
  })
})

// AQU-3025: "01_GEN.usfm" or "1 John" is torn apart inside an Arabic sentence.
describe("bidi isolation of values", () => {
  const empty = { "importExport.errors.emptyFile": "{fileName} فارغ." }
  const say = (fileName: string, locale: string) => translate(empty, "importExport.errors.emptyFile", { fileName }, locale)

  it.each(["ar", "ur"])("isolates a value in %s, and stripping gives the plain sentence", (locale) => {
    expect(say("01_GEN.usfm", locale)).toBe("\u206801_GEN.usfm\u2069 فارغ.")
    expect(stripBidiIsolates(say("01_GEN.usfm", locale))).toBe("01_GEN.usfm فارغ.")
  })
  it("adds nothing in a left-to-right locale", () => {
    expect(say("01_GEN.usfm", "fr")).toBe("01_GEN.usfm فارغ.")
  })
  it("leaves plain numbers, empty values and isolated values alone", () => {
    expect(interpolate("{a}|{b}|{c}|{d}", { a: 12, b: "1,234.5", c: "", d: bidiIsolate("2/4") }, "ar")).toBe(
      `12|1,234.5||${bidiIsolate("2/4")}`,
    )
  })
  it("isolates a value made of several isolates as one unit", () => {
    const pair = `${bidiIsolate("a")} / ${bidiIsolate("b")}`
    expect(interpolate("{pair}", { pair }, "ar")).toBe(bidiIsolate(pair))
  })
})
