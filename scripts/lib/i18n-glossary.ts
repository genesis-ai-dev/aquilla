/**
 * The settled vocabulary of each interface language:
 * `scripts/i18n-glossary/<locale>.json`, one file a locale, with the reasons in
 * `docs/i18n/<locale>.md`.
 *
 * The fill job shows a model the shipped strings nearest to a new one, which
 * repeats whatever those strings say, right or wrong. A glossary says which
 * word is right, so a corrected term stays corrected when the next string that
 * needs it is translated.
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export interface GlossaryTerm {
  /** The English term, as the interface writes it. */
  en: string
  /** Its translation, in dictionary or button form. */
  tr: string
  /** Words that are wrong for this concept, though a translator may reach for them. */
  avoid?: string[]
  /** When to use it, or how it inflects. */
  note?: string
  /** Where the word is attested. */
  evidence?: string
  status?: "attested" | "shipped" | "needs-speaker"
}

export interface Glossary {
  locale: string
  /** One-line rules for every string: register, punctuation, digits. */
  rules?: string[]
  terms: GlossaryTerm[]
}

export const GLOSSARY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../i18n-glossary")

/** The glossary of `locale`, or undefined when none has been written. */
export function loadGlossary(locale: string, dir = GLOSSARY_DIR): Glossary | undefined {
  const file = join(dir, `${locale}.json`)
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Glossary) : undefined
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** `term` as a whole word, in its simple English inflections ("cells", "validated", "syncing"). */
function matcher(term: string): RegExp {
  const words = escapeRegExp(term.trim()).replace(/[\s-]+/g, "[\\s-]+")
  const stem = words.replace(/e$/, "")
  const ending = stem === words ? "(?:s|es|d|ed|ing)?" : "(?:e|es|ed|ing)"
  return new RegExp(`\\b${stem}${ending}\\b`, "i")
}

/** The terms any of `english` uses, in glossary order. `{placeholder}` names are not words. */
export function termsIn(glossary: Glossary, english: readonly string[]): GlossaryTerm[] {
  const text = english.map((value) => value.replace(/\{[^{}]*\}/g, " ")).join("\n")
  return glossary.terms.filter((term) => matcher(term.en).test(text))
}
