// AQU-1138 — the Bible stylesheet. Three properties, pinned here because the
// whole feature rests on them: a style says only how it DIFFERS from the
// built-in page, it cannot reach past the style block, and it resolves field by
// field across the organization and project scopes.
import { describe, it, expect } from "vitest"
import { bibleStyleCss, resolveBibleStyle, sanitizeBibleStyle, type BibleStyle } from "./style"

describe("resolveBibleStyle", () => {
  it("gives a project with no style of its own the organization's house style", () => {
    const org: BibleStyle = { bodyFont: "charis", measure: 36, justify: true }
    expect(resolveBibleStyle(org, undefined)).toEqual(org)
    expect(resolveBibleStyle(org, {})).toEqual(org)
    expect(resolveBibleStyle(org, null)).toEqual(org)
  })

  it("lays the project's choices over the organization's field by field", () => {
    const resolved = resolveBibleStyle(
      { bodyFont: "charis", measure: 36, leading: 1.6 },
      { measure: 50 },
    )
    // The project changed the measure and nothing else; it did not have to
    // restate the house typeface to keep it.
    expect(resolved).toEqual({ bodyFont: "charis", measure: 50, leading: 1.6 })
  })

  it("is the project's own style when the organization has none", () => {
    expect(resolveBibleStyle(null, { verseNumbers: "hidden" })).toEqual({ verseNumbers: "hidden" })
    expect(resolveBibleStyle(undefined, undefined)).toEqual({})
  })

  it("drops a bad value stored at either scope rather than passing it to a page", () => {
    const resolved = resolveBibleStyle(
      { bodyFont: "comic-sans" as BibleStyle["bodyFont"], textColor: "red" },
      { measure: Number.NaN, redLetter: "#c00" },
    )
    expect(resolved).toEqual({ redLetter: "#c00" })
  })
})

describe("sanitizeBibleStyle", () => {
  it("keeps only the keys and values it understands", () => {
    const stored = {
      bodyFont: "gentium",
      headingFont: "not-a-font",
      bodySize: 1.25,
      leading: "wide",
      verseNumbers: "marginal",
      justify: "yes",
      textColor: "#112233",
      pageColor: "rgb(0,0,0)",
      somethingElse: "ignored",
    } as unknown as BibleStyle
    expect(sanitizeBibleStyle(stored)).toEqual({ bodyFont: "gentium", bodySize: 1.25, textColor: "#112233" })
  })

  it("clamps a number outside its range instead of dropping it, so the page stays legible", () => {
    expect(sanitizeBibleStyle({ bodySize: 48 }).bodySize).toBe(2)
    expect(sanitizeBibleStyle({ bodySize: 0.01 }).bodySize).toBe(0.75)
    expect(sanitizeBibleStyle({ leading: 0 }).leading).toBe(1.1)
    expect(sanitizeBibleStyle({ measure: 1000 }).measure).toBe(80)
    expect(sanitizeBibleStyle({ indentStep: -5 }).indentStep).toBe(0.25)
  })

  it("drops a size that is not a finite number", () => {
    expect(sanitizeBibleStyle({ bodySize: Number.NaN })).toEqual({})
    expect(sanitizeBibleStyle({ bodySize: Number.POSITIVE_INFINITY })).toEqual({})
    expect(sanitizeBibleStyle({ measure: "42rem" as unknown as number })).toEqual({})
  })

  it("accepts only hex colours, normalized", () => {
    expect(sanitizeBibleStyle({ redLetter: "#C00" }).redLetter).toBe("#c00")
    expect(sanitizeBibleStyle({ redLetter: "#AABBCC" }).redLetter).toBe("#aabbcc")
    expect(sanitizeBibleStyle({ redLetter: "darkred" })).toEqual({})
    expect(sanitizeBibleStyle({ redLetter: "#ab" })).toEqual({})
  })

  it("survives a stored style that is not an object at all", () => {
    expect(sanitizeBibleStyle(null)).toEqual({})
    expect(sanitizeBibleStyle("serif" as unknown as BibleStyle)).toEqual({})
  })
})

describe("bibleStyleCss", () => {
  it("says nothing when there is no house style", () => {
    expect(bibleStyleCss(undefined)).toBe("")
    expect(bibleStyleCss({})).toBe("")
  })

  it("says nothing when the style only restates the page's own typography", () => {
    // A settings form that writes every field, defaults included, must not
    // change a single exported byte.
    expect(bibleStyleCss({ bodySize: 1.0625, leading: 1.7, measure: 42, indentStep: 1.25, verseNumbers: "superscript", justify: false })).toBe("")
  })

  it("sets the body face, size and leading in one rule", () => {
    const css = bibleStyleCss({ bodyFont: "charis", bodySize: 1.25, leading: 1.5 })
    expect(css).toBe(`body{font-family:"Charis SIL","Charis SIL Compact",Charis,"Noto Serif",Georgia,serif;font-size:1.25rem;line-height:1.5}`)
  })

  it("sets headings in their own face without touching the body", () => {
    const css = bibleStyleCss({ headingFont: "noto-sans" })
    expect(css).toContain(".book-title,.chapter-title,.chapter-label,.section-heading,.major-heading,.intro-heading{font-family:")
    expect(css).not.toContain("body{")
  })

  it("widens the measure", () => {
    expect(bibleStyleCss({ measure: 55 })).toBe("main{max-width:55rem}")
  })

  it("indents every poetry, list and paragraph level by multiples of one step", () => {
    const css = bibleStyleCss({ indentStep: 0.5 })
    expect(css.split("\n")).toEqual([
      ".para-indent-1,.list-1,.poetry-1{padding-left:0.5rem}",
      ".para-indent-2,.list-2,.poetry-2{padding-left:1rem}",
      ".para-indent-3,.list-3,.poetry-3{padding-left:1.5rem}",
      ".para-indent-4,.list-4,.poetry-4{padding-left:2rem}",
      ".para-inset{padding-left:0.5rem;padding-right:0.5rem}",
      ".para-hanging{text-indent:-0.5rem}",
    ])
  })

  it("sets verse numbers run-in or hides them", () => {
    expect(bibleStyleCss({ verseNumbers: "inline" })).toBe(
      ".verse-number{font-size:inherit;line-height:inherit;vertical-align:baseline}",
    )
    expect(bibleStyleCss({ verseNumbers: "hidden" })).toBe(".verse-number{display:none}")
  })

  it("justifies body paragraphs only when asked", () => {
    expect(bibleStyleCss({ justify: true })).toBe(".verse,.text,.para{text-align:justify;hyphens:auto}")
    expect(bibleStyleCss({ justify: false })).toBe("")
  })

  it("sets ink, paper and red letter as the page's own tokens", () => {
    expect(bibleStyleCss({ textColor: "#1a1a1a", pageColor: "#fffdf7", redLetter: "#b00020" })).toBe(
      ":root{--text:#1a1a1a;--bg:#fffdf7;--accent:#b00020}",
    )
  })

  it("cannot be made to emit anything but declarations — no braces, no tags, no comments", () => {
    const hostile = {
      bodyFont: `Georgia}</style><script>alert(1)</script><style>{` as unknown as BibleStyle["bodyFont"],
      textColor: "#fff;} body{display:none",
      measure: "48rem;}main{position:fixed" as unknown as number,
      verseNumbers: "hidden;}*{display:none" as unknown as BibleStyle["verseNumbers"],
    }
    expect(bibleStyleCss(hostile)).toBe("")
  })

  it("never emits a number with float dust", () => {
    // 0.1 * 3 is 0.30000000000000004; an indent step must not reach a page
    // that way.
    expect(bibleStyleCss({ indentStep: 0.3 })).toContain(".para-indent-3,.list-3,.poetry-3{padding-left:0.9rem}")
  })
})
