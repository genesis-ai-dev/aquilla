/**
 * The review file: one locale's shipped translations beside their English, for
 * a fluent speaker to correct in a spreadsheet, and the rules for reading the
 * corrected file back.
 *
 *   pnpm i18n:review <locale> [outFile]          writes the file
 *   pnpm i18n:import-review <locale> <file>      reads it back
 *
 * `pnpm i18n:todo` writes only what is still English, so a reviewer could not
 * see a translation that is wrong. This file holds every leaf: its key, its
 * English, what the locale ships (empty when nothing), a status, the context
 * note, and a `ref`.
 *
 * Why CSV with a byte-order mark: Excel, Numbers and Google Sheets all open
 * it, a text editor does too, and the mark is what makes Excel read it as
 * UTF-8 and save it back as UTF-8. Every field is quoted, so a comma, a quote
 * or a line break inside a translation stays inside its cell.
 *
 * What the import does with a row is decided here, as pure functions, so it is
 * tested without files (i18n-review.test.ts). `scripts/i18n-catalog.ts` is the
 * command around it, and the accepted rows go through the same `importCatalog`
 * as `pnpm i18n:import`.
 *
 * The `ref` column is two fingerprints: the English and the translation as
 * they were exported. Catalogs change between an export and its import (the
 * fill job, another review). Without `ref`, a row the reviewer never touched
 * would read as "differs from what ships" and put the old translation back.
 * With it:
 *
 *   - a cell the reviewer left as exported is never a change;
 *   - a correction made against English that has since been reworded is
 *     refused, because it would be recorded as current when it is not.
 *
 * A file without the column still imports: every cell that differs from what
 * ships is then a change, and the English cell stands in for the fingerprint.
 */
import { createHash } from "node:crypto"
import { neutralizeFormulaLeader, restoreFormulaLeader } from "../../src/lib/export/exporters/csv-safety"
import {
  CATALOG_SOURCE_ROOT,
  buildCatalogSourceDocument,
  catalogLeafKeys,
  contextNote,
  parseLeafKey,
  pluralLeafKey,
  sourceHash,
  type SourceHashes,
} from "../../src/lib/i18n/catalog-export"
import type { Catalog, MessageKey } from "../../src/lib/i18n/messages/en"
import { isPluralMessage, pluralCategoriesFor } from "../../src/lib/i18n/plurals"
import { leafIssue } from "./i18n-fill"

export type ReviewStatus = "translated" | "untranslated" | "stale"

/** One line of the review file. */
export interface ReviewRow {
  /** The leaf: a message key, or `<key>#<category>` for one plural form. */
  key: string
  english: string
  /** What the locale ships for this leaf; empty when it ships nothing. */
  translation: string
  status: ReviewStatus
  context: string
  ref: string
}

/** A row as it came back: only the columns the import reads. */
export interface ReviewCell {
  key: string
  translation: string
  /** Undefined when the file has no such column. */
  english?: string
  ref?: string
}

export interface ReviewPlan {
  /** Leaf → the value to import, for every row that is a usable change. */
  accepted: Record<string, string>
  /**
   * What goes to `importCatalog`: `accepted`, plus the other forms of every
   * plural key it touches. The importer builds a plural message from the forms
   * in the file alone, so a file holding one form would drop the rest.
   */
  messages: Record<string, string>
  /** Changed rows that cannot be imported, and why. */
  refused: Array<{ key: string; reason: string }>
  /** Rows whose translation was deleted. An empty cell deletes nothing. */
  emptied: string[]
  /** Rows now equal to their English, which the importer reads as untranslated. */
  sameAsEnglish: string[]
  /** Keys that are not a leaf of this locale's catalog. */
  unknown: string[]
  /** Accepted rows whose shipped translation had also changed since the export. */
  replaced: string[]
  /** Rows equal to what ships. */
  unchanged: number
  /** Rows the reviewer left as exported, where what ships has changed since. */
  movedOn: number
}

const COLUMNS = ["key", "english", "translation", "status", "context", "ref"] as const
const translationHeader = (locale: string) => `translation (${locale})`

/** A cell without what a spreadsheet changes on its own: line endings and the space at either end. */
const tidy = (text: string): string => text.replace(/\r\n?/g, "\n").trim()

const fingerprint = (text: string): string => createHash("sha256").update(tidy(text), "utf8").digest("hex").slice(0, 10)

// Letters on both sides, so no spreadsheet reads it as a number.
const refFor = (english: string, translation: string): string => `e${fingerprint(english)}t${fingerprint(translation)}`

function parseRef(ref: string | undefined): { english: string; translation: string } | null {
  const match = /^e([0-9a-f]{10})t([0-9a-f]{10})$/.exec(ref?.trim() ?? "")
  return match ? { english: match[1], translation: match[2] } : null
}

/** What `catalog` ships for one leaf, or "" when it ships nothing. */
function shippedLeaf(catalog: Catalog, leaf: string): string {
  const { key, category } = parseLeafKey(leaf)
  const value = catalog[key as MessageKey]
  if (value === undefined) return ""
  // A plain string under a key English has since made plural is what every
  // form of that key renders, so it is each form's current translation.
  if (!isPluralMessage(value)) return value
  return category ? (value.forms[category] ?? "") : ""
}

/** Every leaf of `locale`, in base-catalog order, with what it ships now. */
export function reviewRows(locale: string, catalog: Catalog, hashes: SourceHashes): ReviewRow[] {
  const english = buildCatalogSourceDocument(locale)[CATALOG_SOURCE_ROOT]
  return catalogLeafKeys(locale).map((leaf) => {
    const { key, category } = parseLeafKey(leaf)
    const messageKey = key as MessageKey
    const value = catalog[messageKey]
    // The same three states, by the same rules, as scripts/i18n-todo.ts.
    const hasValue =
      value !== undefined && (!isPluralMessage(value) || (category ? value.forms[category] !== undefined : true))
    const stale = hashes[messageKey] !== undefined && hashes[messageKey] !== sourceHash(messageKey)
    const translation = shippedLeaf(catalog, leaf)
    return {
      key: leaf,
      english: english[leaf],
      translation,
      status: !hasValue ? "untranslated" : stale ? "stale" : "translated",
      // One line: a spreadsheet makes a row as tall as its tallest cell.
      context: contextNote(messageKey, locale, category).replace(/\s*\n\s*/g, " | "),
      ref: refFor(english[leaf], translation),
    }
  })
}

/**
 * The review file's text. Every field is quoted, and one that starts with
 * `=`, `+`, `-` or `@` gets the app's guard apostrophe (csv-safety.ts), so a
 * spreadsheet shows "+{count} more" as text and does not run it as a formula.
 */
export function renderReviewCsv(locale: string, rows: readonly ReviewRow[]): string {
  const line = (fields: readonly string[]) =>
    fields.map((field) => `"${neutralizeFormulaLeader(field).replace(/"/g, '""')}"`).join(",")
  const header = COLUMNS.map((name) => (name === "translation" ? translationHeader(locale) : name))
  const lines = rows.map((row) => line(COLUMNS.map((name) => row[name])))
  return `\uFEFF${[line(header), ...lines].join("\r\n")}\r\n`
}

/** The file's text. Excel's "Unicode Text" is UTF-16; anything else must be UTF-8. */
export function decodeReviewFile(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes)
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new Error(
      'the file is not UTF-8, so its non-Latin text cannot be read. Save it again as "CSV UTF-8" ' +
        "(Excel), or download it as CSV from Google Sheets or Numbers.",
    )
  }
}

/**
 * Rows of fields, RFC 4180. The separator is read off the header line: a
 * spreadsheet set to a language that writes decimals with a comma saves "CSV"
 * with semicolons, and a file saved as text has tabs.
 */
export function parseDelimited(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  const header = (/^[^\r\n]*/.exec(text)?.[0] ?? "").replace(/"(?:[^"]|"")*"/g, "")
  const count = (separator: string) => header.split(separator).length - 1
  const separator = [",", ";", "\t"].reduce((best, next) => (count(next) > count(best) ? next : best))

  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch !== '"') field += ch
      else if (text[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = false
    } else if (ch === '"') quoted = true
    else if (ch === separator) {
      row.push(field)
      field = ""
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else field += ch
  }
  if (field !== "" || row.length > 0) rows.push([...row, field])
  return rows
}

/** The rows of a review file for `locale`. Throws when the file is not one. */
export function parseReviewCsv(text: string, locale: string): ReviewCell[] {
  const [header = [], ...rows] = parseDelimited(text).map((row) => row.map(restoreFormulaLeader))
  const names = header.map((name) => name.trim().toLowerCase())
  const at = (name: string) => names.findIndex((candidate) => candidate === name || candidate.startsWith(`${name} `))
  const [key, english, translation, ref] = [at("key"), at("english"), at("translation"), at("ref")]
  if (key === -1 || translation === -1) {
    throw new Error(
      'no "key" and "translation" columns in the first row. The file must keep the header row ' +
        "pnpm i18n:review wrote, and be saved as CSV.",
    )
  }
  const named = /\(([^)]+)\)/.exec(header[translation])?.[1].trim()
  if (named !== undefined && named.toLowerCase() !== locale.toLowerCase()) {
    throw new Error(`this file holds ${named} translations, not ${locale}`)
  }
  return rows.flatMap((row, index) => {
    if (row.every((cell) => cell.trim() === "")) return []
    const cell: ReviewCell = {
      // A row someone added without a key is reported by where it is in the sheet.
      key: (row[key] ?? "").trim() || `(no key, row ${index + 2})`,
      translation: row[translation] ?? "",
    }
    if (english !== -1) cell.english = row[english] ?? ""
    if (ref !== -1) cell.ref = row[ref] ?? ""
    return [cell]
  })
}

/** What a spreadsheet writes into a cell it could not compute. */
const SPREADSHEET_ERROR = /^#(?:NAME\?|VALUE!|REF!|DIV\/0!|N\/A|NUM!|NULL!|ERROR!)$/

/** The reviewer's text with the English's own leading and trailing whitespace, as the fill writes it. */
function withEnglishEdges(english: string, value: string): string {
  return `${/^\s*/.exec(english)?.[0] ?? ""}${value}${/\s*$/.exec(english)?.[0] ?? ""}`
}

/**
 * Decide every row of a returned review file against what `catalog` ships now.
 * Nothing is written here; `messages` is what the caller hands to the importer.
 */
export function planReviewImport(locale: string, cells: readonly ReviewCell[], catalog: Catalog): ReviewPlan {
  const english = buildCatalogSourceDocument(locale)[CATALOG_SOURCE_ROOT]
  const plan: ReviewPlan = {
    accepted: {},
    messages: {},
    refused: [],
    emptied: [],
    sameAsEnglish: [],
    unknown: [],
    replaced: [],
    unchanged: 0,
    movedOn: 0,
  }
  const seen = new Set<string>()

  for (const cell of cells) {
    const leaf = cell.key
    if (!Object.hasOwn(english, leaf)) {
      plan.unknown.push(leaf)
      continue
    }
    if (seen.has(leaf)) {
      plan.refused.push({ key: leaf, reason: "is in the file more than once; only its first row was read" })
      continue
    }
    seen.add(leaf)

    const shipped = shippedLeaf(catalog, leaf)
    const next = tidy(cell.translation)
    if (next === tidy(shipped)) {
      plan.unchanged++
      continue
    }
    const ref = parseRef(cell.ref)
    if (ref && fingerprint(next) === ref.translation) {
      plan.movedOn++
      continue
    }
    if (next === "") {
      plan.emptied.push(leaf)
      continue
    }
    const source = english[leaf]
    const englishMoved = ref
      ? fingerprint(source) !== ref.english
      : cell.english !== undefined && tidy(cell.english) !== tidy(source)
    const value = withEnglishEdges(source, next)
    if (!englishMoved && value === source) {
      plan.sameAsEnglish.push(leaf)
      continue
    }
    const reason = englishMoved
      ? "its English has changed since this file was exported; export again and review it against the new English"
      : SPREADSHEET_ERROR.test(next)
        ? `holds the spreadsheet error ${next}, not a translation`
        : next.includes("\uFFFD")
          ? "holds text that was damaged when the file was saved (not UTF-8)"
          : leafIssue(locale, leaf, source, value)
    if (reason !== null) {
      plan.refused.push({ key: leaf, reason })
      continue
    }
    plan.accepted[leaf] = value
    if (ref && shipped !== "" && fingerprint(shipped) !== ref.translation) plan.replaced.push(leaf)
  }

  for (const [leaf, value] of Object.entries(plan.accepted)) {
    const { key, category } = parseLeafKey(leaf)
    if (!category) {
      plan.messages[leaf] = value
      continue
    }
    const forms = pluralCategoriesFor(locale).map((other) => pluralLeafKey(key, other))
    // The importer drops a form equal to its English. A form that ships that
    // way and is not corrected here would be lost with the rest rebuilt.
    const lost = forms.find((form) => plan.accepted[form] === undefined && shippedLeaf(catalog, form) === english[form])
    if (lost !== undefined) {
      delete plan.accepted[leaf]
      plan.refused.push({
        key: leaf,
        reason: `${lost} ships the same as its English, which the importer drops; correct that form in the same file`,
      })
      continue
    }
    for (const form of forms) {
      const formValue = plan.accepted[form] ?? shippedLeaf(catalog, form)
      if (formValue !== "") plan.messages[form] = formValue
    }
  }
  plan.replaced = plan.replaced.filter((leaf) => plan.accepted[leaf] !== undefined)
  return plan
}

/** `plan.messages` in the document shape `importCatalog` reads. */
export function reviewImportJson(plan: ReviewPlan): string {
  return JSON.stringify({ [CATALOG_SOURCE_ROOT]: plan.messages })
}

/** What the import command prints: every row it did not import, by key, with the reason. */
export function reviewReportLines(locale: string, plan: ReviewPlan): string[] {
  const list = (title: string, keys: readonly string[]) =>
    keys.length === 0 ? [] : ["", `  ${title} (${keys.length}):`, ...keys.map((key) => `    • ${key}`)]
  return [
    `i18n-review: ${locale}: ${Object.keys(plan.accepted).length} corrected row(s) to import, ` +
      `${plan.unchanged} unchanged.`,
    ...list(
      "Refused, not imported",
      plan.refused.map(({ key, reason }) => `${key}: ${reason}`),
    ),
    ...list("Emptied, not imported (an empty cell does not delete a translation)", plan.emptied),
    ...list("Same as the English, not imported (the importer reads that as untranslated)", plan.sameAsEnglish),
    ...list("Not a key of this locale, skipped (renamed or removed since the export, or the key cell was edited)", plan.unknown),
    ...list("Imported over a translation that had also changed since the export", plan.replaced),
    ...(plan.movedOn === 0
      ? []
      : ["", `  ${plan.movedOn} row(s) changed in the catalog since the export; the reviewer had not touched them, so they stay as they ship.`]),
  ]
}
