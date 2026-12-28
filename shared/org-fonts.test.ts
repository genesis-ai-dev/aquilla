import { describe, expect, it } from "vitest"
import { findOrgFont, fontFaceKey, readFontNames } from "./org-fonts"
import { makeFontBytes } from "./org-fonts-fixture"

describe("readFontNames", () => {
  it("reads a face's names, preferring the typographic family and style", () => {
    expect(readFontNames(makeFontBytes({ family: "Minion Pro", style: "Regular", postScriptName: "MinionPro-Regular" })))
      .toEqual({ ok: true, names: { postScriptName: "MinionPro-Regular", family: "Minion Pro", style: "Regular" } })
    expect(readFontNames(makeFontBytes({
      family: "Minion Pro SmBd",
      style: "Italic",
      postScriptName: "MinionPro-SemiboldIt",
      typographicFamily: "Minion Pro",
      typographicStyle: "Semibold Italic",
    }, "truetype"))).toEqual({
      ok: true,
      names: { postScriptName: "MinionPro-SemiboldIt", family: "Minion Pro", style: "Semibold Italic" },
    })
    // No PostScript name: one is made from the names the face does have.
    expect(readFontNames(makeFontBytes({ family: "Plain Face", style: "Bold" })))
      .toEqual({ ok: true, names: { postScriptName: "PlainFace-Bold", family: "Plain Face", style: "Bold" } })
  })

  it.each([
    ["a collection", new Uint8Array([0x74, 0x74, 0x63, 0x66, 0, 1, 0, 0, 0, 0, 0, 2]), "collection"],
    ["WOFF2", new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0, 0, 0, 0, 0]), "compressed"],
    ["a text file", new TextEncoder().encode("not a font at all"), "unreadable"],
    ["a truncated font", makeFontBytes({ family: "Cut", style: "Regular" }).slice(0, 30), "unreadable"],
    ["nothing", new Uint8Array(0), "unreadable"],
  ])("refuses %s", (_label, bytes, reason) => {
    expect(readFontNames(bytes)).toEqual({ ok: false, reason })
  })
})

describe("findOrgFont", () => {
  const fonts = [
    { postScriptName: "MinionPro-Regular", family: "Minion Pro", style: "Regular" },
    { postScriptName: "MinionPro-BoldIt", family: "Minion Pro", style: "Bold Italic" },
    { postScriptName: "TimesNewRomanPSMT", family: "Times New Roman", style: "Regular" },
  ]

  it.each([
    ["the PostScript name the file records", { family: "Whatever", style: "Whatever", postScriptName: "minionpro-boldit" }, "MinionPro-BoldIt"],
    ["family and style, ignoring case and spacing", { family: "minion  pro", style: "Bold-Italic" }, "MinionPro-BoldIt"],
    ["a family InDesign marked with its font format", { family: "Times New Roman (TT)", style: "Regular" }, "TimesNewRomanPSMT"],
    ["family and style when the PostScript name is not in the library", { family: "Minion Pro", style: "Regular", postScriptName: "Other" }, "MinionPro-Regular"],
    ["nothing for a style the library lacks", { family: "Minion Pro", style: "Semibold" }, undefined],
  ])("matches %s", (_label, face, expected) => {
    expect(findOrgFont(fonts, face)?.postScriptName).toBe(expected)
  })

  it("keeps the format suffix out of the key", () => {
    expect(fontFaceKey("Times New Roman (OTF)", "Bold Italic")).toBe("timesnewroman|bolditalic")
  })
})
