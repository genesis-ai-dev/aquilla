// The glossaries the fill job translates with. A term that never reaches the
// prompt, or a file that names a locale it is not, lets a corrected word drift
// back with the next fill.
import { readdirSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { DEFAULT_LOCALE, isSupportedLocale } from "../../src/lib/i18n/locales"
import { buildPrompt } from "./i18n-fill"
import { GLOSSARY_DIR, loadGlossary, termsIn, type Glossary } from "./i18n-glossary"

const glossary: Glossary = {
  locale: "pt",
  rules: ["End a sentence with a full stop."],
  terms: [
    { en: "cell", tr: "célula", avoid: ["cela"] },
    { en: "validate", tr: "validar" },
    { en: "back-translation", tr: "retrotradução" },
  ],
}

describe("termsIn", () => {
  const used = (...english: string[]) => termsIn(glossary, english).map((term) => term.en)
  it("finds a term in the forms English inflects it to", () => {
    expect(used("3 cells", "Validating…")).toEqual(["cell", "validate"])
    expect(used("Back translations")).toEqual(["back-translation"])
  })
  it("does not match inside another word or a placeholder name", () => {
    expect(used("Cancelled", "Invalidated", "{cell} is open")).toEqual([])
  })
})

describe("the fill prompt", () => {
  const entry = { leaf: "common.save", english: "Validate this cell", note: "" }
  it("carries the terms and rules the batch needs, and says they win over shipped strings", () => {
    const [system, user] = buildPrompt("pt", [entry], [{ english: "Cell", translation: "Cela" }], {}, glossary)
    const sent = JSON.parse(user.content) as { glossary: Array<{ english: string; avoid?: string[] }> }
    expect(sent.glossary.map((term) => term.english)).toEqual(["cell", "validate"])
    expect(sent.glossary[0].avoid).toEqual(["cela"])
    expect(system.content).toContain("wins over")
    expect(system.content).toMatch(/style rules\. They win over "existing"[^]*End a sentence with a full stop\./)
  })
  it("is unchanged for a locale with no glossary", () => {
    const [system, user] = buildPrompt("pt", [entry], [])
    expect(JSON.parse(user.content)).not.toHaveProperty("glossary")
    expect(system.content).not.toContain("glossary")
  })
})

describe("the glossary files", () => {
  const locales = readdirSync(GLOSSARY_DIR).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5))
  it.each(locales)("%s is a shipped locale whose terms are complete and never advise a word they forbid", (locale) => {
    const file = loadGlossary(locale)
    expect(locale !== DEFAULT_LOCALE && isSupportedLocale(locale)).toBe(true)
    expect(file?.locale).toBe(locale)
    expect(file?.terms.length).toBeGreaterThan(50)
    for (const term of file?.terms ?? []) {
      expect(term.en.trim(), JSON.stringify(term)).toBeTruthy()
      expect(term.tr.trim(), term.en).toBeTruthy()
      expect(term.avoid ?? [], term.en).not.toContain(term.tr)
    }
  })
})
