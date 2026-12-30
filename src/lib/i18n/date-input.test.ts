import { describe, expect, it } from "vitest"
import { formatDateInput, parseDateInput } from "./date-input"
import { formatDate } from "./format"
import { LOCALES } from "./locales"

const same = (a: Date | undefined, b: Date) => expect(a?.toDateString()).toBe(b.toDateString())

describe("parseDateInput", () => {
  // The field shows an example date and refuses what it cannot read, so the
  // two must agree in every language and month, or a user cannot type a date.
  it.each(LOCALES.map((l) => l.code))("reads back what it prints in %s", (locale) => {
    for (let month = 0; month < 12; month++) {
      for (const day of [1, 9, 12, 28]) {
        const date = new Date(2026, month, day)
        same(parseDateInput(formatDateInput(date, locale), locale), date)
        same(parseDateInput(formatDate(date, locale, { day: "numeric", month: "short", year: "numeric" }), locale), date)
      }
    }
  })

  it("reads the last day of a long month and native digits", () => {
    same(parseDateInput("31 জানুয়ারি ২০২৬", "bn"), new Date(2026, 0, 31))
    same(parseDateInput("July 3 2026", "fr"), new Date(2026, 6, 3))
  })

  it("never guesses which number is the month", () => {
    for (const { code } of LOCALES) {
      expect(parseDateInput("03/04/2026", code)).toBeUndefined()
      expect(parseDateInput("13.4.2026", code)).toBeUndefined()
    }
    same(parseDateInput("2026-04-03", "fr"), new Date(2026, 3, 3))
    same(parseDateInput("2026年4月3日", "zh-Hans"), new Date(2026, 3, 3))
  })

  it("refuses impossible dates, Buddhist years and half-typed text", () => {
    for (const text of ["2026-02-31", "February 31, 2026", "July 3", "July 3, 202", "tomorrow", "3 2026"]) {
      expect(parseDateInput(text, "en")).toBeUndefined()
    }
    expect(parseDateInput("3 กรกฎาคม 2569", "th")).toBeUndefined()
  })
})
