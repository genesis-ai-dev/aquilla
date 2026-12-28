// The review round trip: a locale's translations out to a spreadsheet file and
// the corrected file back in. No file, model or network: the catalogs are
// values, and the import is the real `importCatalog`.
import { describe, expect, it } from "vitest"
import { importCatalog, renderCatalogModule, sourceHash, type SourceHashes } from "../../src/lib/i18n/catalog-export"
import { CATALOGS } from "../../src/lib/i18n/messages/all"
import type { Catalog } from "../../src/lib/i18n/messages/en"
import { plural } from "../../src/lib/i18n/plurals"
import sourceHashes from "../../src/lib/i18n/source-hashes.json" with { type: "json" }
import {
  decodeReviewFile,
  parseDelimited,
  parseReviewCsv,
  planReviewImport,
  renderReviewCsv,
  reviewImportJson,
  reviewReportLines,
  reviewRows,
  type ReviewRow,
} from "./i18n-review"

// Real keys: a plain one, one with a placeholder, a plural one, and one whose
// English starts with "+", which a spreadsheet would run as a formula.
const SAVE = "common.save"
const CANCEL = "common.cancel"
const ATTACHED = "editor.footnote.attachedTo"
const RESULTS = "search.resultCount"
const MORE = "terminology.match.moreForms"

/** Russian has four plural categories, so one key is four rows. */
const RU = "ru"
const shipped: Catalog = {
  [SAVE]: "Сохранить",
  [ATTACHED]: "Привязано к {ref}.",
  [RESULTS]: plural({
    one: "{count} результат",
    few: "{count} результата",
    many: "{count} результатов",
    other: "{count} результата",
  }),
  [MORE]: "+ещё {count}",
}
const hashes: SourceHashes = { [SAVE]: sourceHash(SAVE), [ATTACHED]: "an older English" }

/** The file as exported, with the reviewer's edits typed into the translation column. */
function reviewed(catalog: Catalog, edits: Record<string, string>, extraRows: ReviewRow[] = []): string {
  const rows = reviewRows(RU, catalog, hashes).map((row) =>
    edits[row.key] === undefined ? row : { ...row, translation: edits[row.key] },
  )
  return renderReviewCsv(RU, [...rows, ...extraRows])
}

/** The same file as a spreadsheet in a semicolon locale saves it: no mark, LF, every field quoted. */
function resaved(csv: string): string {
  return parseDelimited(csv)
    .map((row) => row.map((field) => `"${field.replace(/"/g, '""')}"`).join(";"))
    .join("\n")
}

const plan = (csv: string, catalog: Catalog = shipped) => planReviewImport(RU, parseReviewCsv(csv, RU), catalog)

describe("the review file", () => {
  it("lists every leaf in catalog order with its English, translation, status and note", () => {
    const rows = reviewRows(RU, shipped, hashes)
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]))

    expect(rows.findIndex((row) => row.key === SAVE)).toBeLessThan(rows.findIndex((row) => row.key === CANCEL))
    expect(byKey[SAVE]).toMatchObject({ english: "Save", translation: "Сохранить", status: "translated" })
    expect(byKey[CANCEL]).toMatchObject({ english: "Cancel", translation: "", status: "untranslated" })
    expect(byKey[ATTACHED].status).toBe("stale")
    expect(byKey[`${RESULTS}#few`]).toMatchObject({ translation: "{count} результата", status: "translated" })
    expect(byKey[ATTACHED].context).toContain("Placeholder {ref}")
    expect(byKey[ATTACHED].context).not.toContain("\n")
  })

  it("carries corrections back losslessly, however the spreadsheet saved the file", () => {
    const corrections = {
      [SAVE]: "Записать",
      [ATTACHED]: "К {ref} привязано.",
      [`${RESULTS}#one`]: "Найден {count} результат",
      [`${RESULTS}#many`]: "Найдено {count} результатов",
      // A comma, a quote and a line break in one value.
      [CANCEL]: 'Отмена, "нет"\nвторая строка',
      // A leading "+", which goes out behind the guard apostrophe and comes back without it.
      [MORE]: "+ещё {count} шт.",
    }
    const csv = reviewed(shipped, corrections)
    expect(csv.startsWith("\uFEFF")).toBe(true)

    for (const file of [csv, resaved(csv)]) {
      const result = plan(decodeReviewFile(new TextEncoder().encode(file)))
      expect(result.accepted).toEqual(corrections)
      expect(result.refused).toEqual([])

      const outcome = importCatalog(reviewImportJson(result), shipped, hashes)
      expect(outcome.catalog).toEqual({
        [SAVE]: "Записать",
        [ATTACHED]: "К {ref} привязано.",
        // The two forms the reviewer left alone are still there.
        [RESULTS]: plural({
          one: "Найден {count} результат",
          few: "{count} результата",
          many: "Найдено {count} результатов",
          other: "{count} результата",
        }),
        [CANCEL]: 'Отмена, "нет"\nвторая строка',
        [MORE]: "+ещё {count} шт.",
      })
      // A corrected stale row is current again, as after any import.
      expect(outcome.hashes[ATTACHED]).toBe(sourceHash(ATTACHED))

      // And the file exported from the result reads back as the corrections.
      const again = parseReviewCsv(renderReviewCsv(RU, reviewRows(RU, outcome.catalog, outcome.hashes)), RU)
      for (const [key, value] of Object.entries(corrections)) {
        expect(again.find((cell) => cell.key === key)?.translation).toBe(value)
      }
    }

    // Traditional Chinese, the first locale reviewed this way: full-width punctuation, no spaces.
    const zh = CATALOGS["zh-Hant"]
    const zhRows = reviewRows("zh-Hant", zh, {}).map((row) =>
      row.key === SAVE ? { ...row, translation: "儲存，「全部」\n第二行" } : row,
    )
    const zhPlan = planReviewImport("zh-Hant", parseReviewCsv(resaved(renderReviewCsv("zh-Hant", zhRows)), "zh-Hant"), zh)
    expect(zhPlan.accepted).toEqual({ [SAVE]: "儲存，「全部」\n第二行" })
    expect(importCatalog(reviewImportJson(zhPlan), zh, {}).catalog[SAVE]).toBe("儲存，「全部」\n第二行")
  })

  it.each(["zh-Hant", "ar"])("imports an untouched %s export as a no-op", (locale) => {
    const catalog = CATALOGS[locale]
    const localeHashes = (sourceHashes as Record<string, SourceHashes>)[locale]
    const cells = parseReviewCsv(renderReviewCsv(locale, reviewRows(locale, catalog, localeHashes)), locale)
    const result = planReviewImport(locale, cells, catalog)

    expect(result).toEqual({
      accepted: {},
      messages: {},
      refused: [],
      emptied: [],
      sameAsEnglish: [],
      unknown: [],
      replaced: [],
      unchanged: cells.length,
      movedOn: 0,
    })
    // What an import of it would write is what is on disk already.
    const outcome = importCatalog(reviewImportJson(result), catalog, localeHashes)
    expect(renderCatalogModule(locale, outcome.catalog)).toBe(renderCatalogModule(locale, catalog))
    expect(outcome.hashes).toEqual(localeHashes)
  })

  it("names every row it does not import, and imports the rest", () => {
    const stray: ReviewRow = {
      key: "common.noSuchKey",
      english: "Gone",
      translation: "Удалено",
      status: "translated",
      context: "",
      ref: "",
    }
    // One plural form ships equal to its English, which the importer would drop on a rebuild.
    const catalog: Catalog = {
      ...shipped,
      [RESULTS]: plural({ one: "{count} результат", few: "{count} результата", many: "{count} результатов", other: "{count} results" }),
    }
    const result = plan(
      reviewed(
        catalog,
        {
          [SAVE]: "Записать",
          [ATTACHED]: "К {ссылка} привязано.", // the placeholder renamed
          [`${RESULTS}#many`]: "{count} результатов из {total}", // a placeholder the app does not fill
          [`${RESULTS}#few`]: "", // emptied
          [`${RESULTS}#one`]: "Найден {count} результат", // fine, but importing it would lose #other
          [CANCEL]: "Cancel", // typed as the English
          [MORE]: "#NAME?", // what a spreadsheet leaves when it ran the cell as a formula
        },
        [stray],
      ),
      catalog,
    )

    expect(result.accepted).toEqual({ [SAVE]: "Записать" })
    expect(Object.fromEntries(result.refused.map(({ key, reason }) => [key, reason]))).toEqual({
      [ATTACHED]: expect.stringContaining("{ссылка}"),
      [`${RESULTS}#many`]: expect.stringContaining("{total}"),
      [`${RESULTS}#one`]: expect.stringContaining(`${RESULTS}#other`),
      [MORE]: expect.stringContaining("#NAME?"),
    })
    expect(result.emptied).toEqual([`${RESULTS}#few`])
    expect(result.sameAsEnglish).toEqual([CANCEL])
    expect(result.unknown).toEqual([stray.key])

    const report = reviewReportLines(RU, result).join("\n")
    for (const key of [ATTACHED, `${RESULTS}#many`, `${RESULTS}#one`, MORE, `${RESULTS}#few`, CANCEL, stray.key]) {
      expect(report).toContain(key)
    }

    // Nothing but the accepted row reaches the catalog.
    expect(importCatalog(reviewImportJson(result), catalog, hashes).catalog).toEqual({ ...catalog, [SAVE]: "Записать" })
  })

  it("leaves alone what changed in the catalog after the export, unless the reviewer changed it too", () => {
    const csv = reviewed(shipped, { [SAVE]: "Записать" })
    // After the export the fill retranslated two rows; the reviewer touched one of them.
    const later: Catalog = { ...shipped, [SAVE]: "Сохранить всё", [ATTACHED]: "Прикреплено к {ref}.", [CANCEL]: "Отмена" }

    const result = plan(csv, later)
    expect(result.accepted).toEqual({ [SAVE]: "Записать" })
    expect(result.replaced).toEqual([SAVE])
    expect(result.movedOn).toBe(2)
    expect(result.emptied).toEqual([])

    // Without the ref column there is nothing to tell the two apart, and the English cell is the check.
    const withoutRef = (text: string) => parseReviewCsv(text, RU).map(({ ref: _ref, ...cell }) => cell)
    expect(Object.keys(planReviewImport(RU, withoutRef(csv), later).accepted)).toEqual([SAVE, ATTACHED])
    const reworded = withoutRef(csv).map((cell) => (cell.key === SAVE ? { ...cell, english: "Save file" } : cell))
    expect(planReviewImport(RU, reworded, shipped).refused).toEqual([
      { key: SAVE, reason: expect.stringContaining("English has changed") },
    ])
  })

  it("refuses a file for another locale, a file without its header, and bytes that are not UTF-8", () => {
    const csv = reviewed(shipped, {})
    expect(() => parseReviewCsv(csv, "fr")).toThrow(/holds ru translations, not fr/)
    expect(() => parseReviewCsv("common.save,Save,Записать\r\n", RU)).toThrow(/"key" and "translation" columns/)
    // "Сохранить" as Windows-1251, which is what a legacy "CSV" save writes.
    expect(() => decodeReviewFile(Uint8Array.from([0xd1, 0xee, 0xf5, 0xf0]))).toThrow(/not UTF-8/)
  })
})
