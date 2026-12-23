import { formatDate } from "./format"

/**
 * The typed date field prints a date in the app language with the month as a
 * word, and reads that same text back (AQU-3025). Reading works by comparing
 * the typed words with what `formatDate` prints for each month, so the field
 * accepts exactly the format its example shows, in every locale, without a
 * parser per language.
 *
 * Numbers alone are read only year first ("2026-07-03"). "03/04/2026" is March
 * in one country and April in another, so it is never guessed.
 */

const LONG: Intl.DateTimeFormatOptions = { day: "2-digit", month: "long", year: "numeric" }
const SHORT: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }

export function formatDateInput(date: Date, locale: string): string {
  return formatDate(date, locale, LONG)
}

/** A real calendar date in a plausible year, or undefined ("2026-02-31", or the Buddhist 2569). */
function calendarDate(year: number, month: number, day: number): Date | undefined {
  if (year < 1900 || year > new Date().getFullYear() + 100) return undefined
  const date = new Date(year, month, day)
  return date.getMonth() === month && date.getDate() === day ? date : undefined
}

/** Lowercase words and numbers, with native digits as ASCII and no leading zeros. */
function tokenize(text: string): string[] {
  const ascii = text.normalize("NFKC").toLowerCase().replace(/\p{Nd}/gu, (digit) => {
    // Every decimal digit block starts at a code point whose value is 0.
    let zero = digit.codePointAt(0)!
    const value = zero
    while (value - zero < 9 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--
    return String(value - zero)
  })
  return (ascii.match(/[\p{L}\p{M}]+|\d+/gu) ?? []).map((token) => token.replace(/^0+(?=\d)/, ""))
}

const isNumber = (token: string) => /^\d+$/.test(token)

/** The date's tokens for each month, without the words every month shares ("de", "年"). */
function monthPatterns(year: number, day: number, locale: string, options: Intl.DateTimeFormatOptions) {
  // Day 28 exists in every month and is never a month number, so it marks the day's place.
  const months = Array.from({ length: 12 }, (_, month) =>
    tokenize(formatDate(new Date(year, month, 28), locale, options))
      .map((token) => (token === "28" ? String(day) : token)))
  const shared = new Set(months[0].filter((token) =>
    !isNumber(token) && months.every((tokens) => tokens.includes(token))))
  return { months: months.map((tokens) => tokens.filter((token) => !shared.has(token))), shared }
}

export function parseDateInput(text: string, locale: string): Date | undefined {
  const typed = tokenize(text)
  const numbers = typed.filter(isNumber)
  if (typed.length === 3 && numbers.length === 3 && numbers[0].length === 4) {
    return calendarDate(Number(numbers[0]), Number(numbers[1]) - 1, Number(numbers[2]))
  }
  const year = Number(numbers.find((token) => token.length === 4))
  const days = numbers.map(Number).filter((n) => n >= 1 && n <= 31)
  if (!year) return undefined

  for (const [language, options] of [[locale, LONG], [locale, SHORT], ["en", LONG], ["en", SHORT]] as const) {
    for (const day of days) {
      const { months, shared } = monthPatterns(year, day, language, options)
      const words = typed.filter((token) => !shared.has(token))
      const month = months.findIndex((tokens) => {
        // A month written as a number is only safe in the printed order.
        const ordered = tokens.every(isNumber)
        const [a, b] = ordered ? [words, tokens] : [[...words].sort(), [...tokens].sort()]
        return a.length === b.length && a.every((token, i) => token === b[i])
      })
      if (month >= 0) return calendarDate(year, month, day)
    }
  }
  return undefined
}
