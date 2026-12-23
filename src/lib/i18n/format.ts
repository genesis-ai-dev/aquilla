/**
 * Locale-aware formatting (AQU-511 follow-on, WS-09).
 *
 * `toLocaleDateString()` / `toLocaleString()` with no locale argument format
 * against the *browser's* language, not the app's active i18n locale — so a
 * user who switches Aquilla to Arabic still sees en-US dates and digits next
 * to Arabic UI text. Every formatter here takes (or, via `useFormat()`,
 * closes over) the app's active locale instead.
 *
 * Two call shapes, because callers exist both ways:
 *   - Inside React: `useFormat()` reads the active locale from `I18nProvider`
 *     and returns bound formatter functions — no locale threading.
 *   - Plain modules (parsers, pure helpers, tests): the explicit-locale
 *     functions (`formatDate`, `formatNumber`, …) take `locale` as an
 *     argument, defaulting to `DEFAULT_LOCALE` so existing untranslated call
 *     sites keep compiling if a locale genuinely isn't available.
 *
 * Bidi isolation: `bidiIsolate` wraps a numeric/Latin token in Unicode
 * FSI/PDI isolate characters (U+2068/U+2069) so it doesn't reorder inside
 * RTL prose under the bidi algorithm — e.g. a `2/4` ratio or `12%` embedded
 * in an Arabic sentence. This is the same technique `nav.sidebarSection`
 * already documents for its setup-progress chip; this module makes it a
 * shared helper instead of a pattern every caller reinvents.
 *
 * Digits and calendar (AQU-3025): every formatter here writes Latin digits,
 * because the catalogs and the `t()` counts do (Bengali, Burmese and some
 * Arabic regions default to native digits), and Gregorian years, because Thai
 * defaults to the Buddhist era while everything typed or stored is Gregorian.
 * Burmese, Hausa and Punjabi fall back to `cldr-fallback.ts` in browsers that
 * have no data for them, so call these helpers rather than `Intl` directly.
 */

import { useMemo } from "react"
import { useI18n } from "./I18nProvider"
import {
  fallbackDateTime,
  fallbackList,
  fallbackRelativeTime,
  fallbackUnit,
  needsCldrFallback,
  type DurationUnit,
} from "./cldr-fallback"
import { DEFAULT_LOCALE, directionFor } from "./locales"

const LATIN_DIGITS = { numberingSystem: "latn" } as const

// ---------------------------------------------------------------------------
// Bidi isolation
// ---------------------------------------------------------------------------

/** Unicode "First Strong Isolate" — opens an isolated bidi run. */
export const BIDI_FSI = "⁨"
/** Unicode "Pop Directional Isolate" — closes the isolated bidi run. */
export const BIDI_PDI = "⁩"

/**
 * Wrap a formatted number, ratio, or other Latin/neutral token in FSI/PDI
 * isolates so embedding it inside RTL text doesn't let the bidi algorithm
 * reorder it. Apply this at the call site, around the *whole* token
 * (`"2/4"`, `"12%"`, `"40.0 MB"`) — not around the sentence it sits in.
 */
export function bidiIsolate(value: string | number): string {
  return `${BIDI_FSI}${value}${BIDI_PDI}`
}

// ---------------------------------------------------------------------------
// Dates & times
// ---------------------------------------------------------------------------

function toDate(value: Date | number | string): Date {
  return value instanceof Date ? value : new Date(value)
}

function dateTimeText(
  value: Date | number | string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): string {
  const date = toDate(value)
  // Intl throws on an unreadable date; `toLocaleString()` prints this, and one bad stamp must not take a page down.
  if (Number.isNaN(date.getTime())) return "Invalid Date"
  if (needsCldrFallback(locale)) return fallbackDateTime(date, locale, options)
  return new Intl.DateTimeFormat(locale, { ...LATIN_DIGITS, calendar: "gregory", ...options }).format(date)
}

export function formatDate(
  value: Date | number | string,
  locale: string = DEFAULT_LOCALE,
  options?: Intl.DateTimeFormatOptions,
): string {
  return dateTimeText(value, locale, options ?? { dateStyle: "medium" })
}

export function formatTime(
  value: Date | number | string,
  locale: string = DEFAULT_LOCALE,
  options?: Intl.DateTimeFormatOptions,
): string {
  return dateTimeText(value, locale, options ?? { timeStyle: "short" })
}

export function formatDateTime(
  value: Date | number | string,
  locale: string = DEFAULT_LOCALE,
  options?: Intl.DateTimeFormatOptions,
): string {
  return dateTimeText(value, locale, options ?? { dateStyle: "medium", timeStyle: "short" })
}

const RELATIVE_DIVISIONS: { amount: number; unit: Intl.RelativeTimeFormatUnit }[] = [
  { amount: 60, unit: "seconds" },
  { amount: 60, unit: "minutes" },
  { amount: 24, unit: "hours" },
  { amount: 7, unit: "days" },
  { amount: 4.34524, unit: "weeks" },
  { amount: 12, unit: "months" },
  { amount: Number.POSITIVE_INFINITY, unit: "years" },
]

/** A whole number of units from now: `(-1, "day")` is "yesterday" ("1 day ago" with `"always"`). */
export function formatRelativeUnit(
  value: number,
  unit: Intl.RelativeTimeFormatUnit,
  locale: string = DEFAULT_LOCALE,
  numeric: "auto" | "always" = "auto",
): string {
  if (needsCldrFallback(locale)) return fallbackRelativeTime(value, unit, locale, numeric)
  return new Intl.RelativeTimeFormat(locale, { ...LATIN_DIGITS, numeric } as Intl.RelativeTimeFormatOptions)
    .format(value, unit)
}

/** "3 days ago" / "in 2 hours", grammatically correct for `locale`. */
export function formatRelativeTime(
  value: Date | number | string,
  locale: string = DEFAULT_LOCALE,
  now: number = Date.now(),
): string {
  let duration = (toDate(value).getTime() - now) / 1000
  for (const division of RELATIVE_DIVISIONS) {
    if (Math.abs(duration) < division.amount) {
      return formatRelativeUnit(Math.round(duration), division.unit, locale)
    }
    duration /= division.amount
  }
  return formatRelativeUnit(Math.round(duration), "years", locale)
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

export function formatNumber(
  value: number,
  locale: string = DEFAULT_LOCALE,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locale, { ...LATIN_DIGITS, ...options }).format(value)
}

/**
 * Format a count for interpolation into a plural-governed `t()` message
 * (`t("x.y", { count: formatCount(n, locale) })`). Grouping is localized like
 * `formatNumber`, and digits are always ASCII (`numberingSystem: "latn"`): `pluralCountFrom` (`i18n/plurals.ts`) recovers the selection
 * magnitude from an already-formatted count by stripping non-`[0-9]`
 * characters, and only matches ASCII digits. A locale whose default
 * numbering system renders native digits (e.g. some Arabic dialects use
 * Eastern Arabic numerals) would otherwise strip to an empty string and
 * silently fall back to the `other` plural category.
 */
export function formatCount(value: number, locale: string = DEFAULT_LOCALE): string {
  return formatNumber(value, locale)
}

/** `value` is a 0–1 fraction; renders as a localized percentage ("31%"). */
export function formatPercent(
  value: number,
  locale: string = DEFAULT_LOCALE,
  options?: Intl.NumberFormatOptions,
): string {
  return formatNumber(value, locale, { style: "percent", maximumFractionDigits: 0, ...options })
}

/** Money in minor units (cents), e.g. `(1250, "USD")` is "$12.50". */
export function formatMoney(
  minorUnits: number,
  currency: string,
  locale: string = DEFAULT_LOCALE,
  options?: Intl.NumberFormatOptions,
): string {
  return formatNumber(minorUnits / 100, locale, { style: "currency", currency: currency.toUpperCase(), ...options })
}

/**
 * A short length of time in one unit: `(3.4, "second")` is "3.4s" in English,
 * "3,4s" in French. Isolated in RTL locales, where it sits beside timecodes and
 * other left-to-right text. Timecodes themselves (`1:23.4`) do not come here.
 */
export function formatDuration(
  value: number,
  unit: DurationUnit,
  locale: string = DEFAULT_LOCALE,
  options?: Intl.NumberFormatOptions,
): string {
  const text = needsCldrFallback(locale)
    ? fallbackUnit(value, formatNumber(value, locale, options), unit, locale)
    : formatNumber(value, locale, { unitDisplay: "narrow", ...options, style: "unit", unit })
  return directionFor(locale) === "rtl" ? bidiIsolate(text) : text
}

// ---------------------------------------------------------------------------
// Byte sizes
// ---------------------------------------------------------------------------

const BYTES_PER_MB = 1024 * 1024
const BYTES_PER_GB = 1024 * BYTES_PER_MB

/**
 * Format a byte count as a one-decimal megabyte string, e.g. `"40.0 MB"`.
 *
 * `MB` is left untranslated on purpose: it's an SI-derived unit symbol, not a
 * word — ISO 80000 unit symbols are language-invariant the same way `km` or
 * `kg` are, and every shipped locale (Thai, Burmese, Patani Malay, Arabic)
 * keeps Latin unit symbols in ordinary prose. What *was* locale-blind is the
 * number in front of it (decimal separator, digit shape), which now goes
 * through `Intl.NumberFormat`. Callers embedding the result inside translated
 * RTL text should wrap it with `bidiIsolate` at the call site.
 */
export function formatMB(bytes: number, locale: string = DEFAULT_LOCALE): string {
  const mb = Math.max(0, bytes) / BYTES_PER_MB
  return `${formatNumber(mb, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`
}

/**
 * Format a byte *ceiling* the way a limit message should state it: whole
 * gigabytes from 1 GB up (`"2 GB"`), one-decimal megabytes below that
 * (`"95.0 MB"`). A cap announced as `"2,048.0 MB"` reads like a bug, which is
 * what `formatMB` alone would produce for the media import ceiling (AQU-1975).
 *
 * Same unit-symbol rule as `formatMB`: `MB`/`GB` stay untranslated, the number
 * in front of them goes through `Intl.NumberFormat`.
 */
export function formatByteLimit(bytes: number, locale: string = DEFAULT_LOCALE): string {
  const safe = Math.max(0, bytes)
  if (safe < BYTES_PER_GB) return formatMB(safe, locale)
  const gb = safe / BYTES_PER_GB
  const digits = Number.isInteger(gb) ? 0 : 1
  return `${formatNumber(gb, locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })} GB`
}

/**
 * A file's size, or a file-size limit, the way the Knowledge Base lists
 * documents: bytes, then KB or MB with at most one decimal (`"200 KB"`,
 * `"1.9 MB"`, `"25 MB"`). Same unit-symbol rule as `formatMB`. AQU-2551:
 * limit lines interpolate their enforcing constant through this, so the
 * number shown cannot drift from the one checked.
 */
export function formatFileSize(bytes: number, locale: string = DEFAULT_LOCALE): string {
  const safe = Math.max(0, bytes)
  if (safe < 1024) return `${formatNumber(safe, locale)} B`
  if (safe < BYTES_PER_MB) return `${formatNumber(safe / 1024, locale, { maximumFractionDigits: 1 })} KB`
  return `${formatNumber(safe / BYTES_PER_MB, locale, { maximumFractionDigits: 1 })} MB`
}

/**
 * Human-readable byte-transfer progress.
 *
 * - total known (> 0):  `"12.4 / 40.0 MB (31%)"` — transferred, total, percent.
 * - total unknown/0:    `"12.4 MB"` — transferred-so-far only, never a
 *   fabricated/misleading total.
 */
export function formatBytesProgress(
  received: number | undefined,
  total: number | undefined,
  locale: string = DEFAULT_LOCALE,
): string {
  const rcv = Math.max(0, received ?? 0)
  if (!total || total <= 0) return formatMB(rcv, locale)
  const pct = formatPercent(rcv / total, locale)
  return `${formatMB(rcv, locale).replace(" MB", "")} / ${formatMB(total, locale)} (${pct})`
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

const LIST_SEPARATORS: Readonly<Record<string, string>> = {
  "zh-Hans": "、",
  "zh-Hant": "、",
  ar: "، ",
  ur: "، ",
  am: "፣ ",
  my: "၊ ",
}

/**
 * Join `items` the way a sentence in `locale` would, instead of a bare
 * `.join(", ")`. By default the items are separated by the locale's own comma
 * with no conjunction, since most call sites are enumerations ("Saved: name,
 * source language.") or go on with their own "and N more". Pass `type:
 * "conjunction"` for "A, B, and C" / `"disjunction"` for "A, B, or C".
 *
 * The default does not use `Intl.ListFormat`'s `unit` type: that joins Chinese
 * with nothing (chapters 4, 9 and 17 read "4917"), Russian with spaces, and
 * adds "and" in French, Spanish and others (AQU-3025).
 */
export function formatList(
  items: readonly string[],
  locale: string = DEFAULT_LOCALE,
  options?: Intl.ListFormatOptions,
): string {
  const separator = LIST_SEPARATORS[locale] ?? ", "
  const type = options?.type ?? "unit"
  if (type === "unit") return items.join(separator)
  if (needsCldrFallback(locale)) return fallbackList(items, locale, type, separator)
  return new Intl.ListFormat(locale, { style: "long", ...options, type }).format(items)
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

const collators = new Map<string, Intl.Collator>()

/** Order for names a person reads, in the app language's alphabet. Not numeric: "Episode 10" stays before "Episode 2", as the file lists have it. */
export function compareNames(a: string, b: string, locale: string = DEFAULT_LOCALE): number {
  let collator = collators.get(locale)
  if (!collator) {
    collator = new Intl.Collator(locale)
    collators.set(locale, collator)
  }
  return collator.compare(a, b)
}

// ---------------------------------------------------------------------------
// React hook
// ---------------------------------------------------------------------------

export interface LocaleFormatters {
  locale: string
  date: (value: Date | number | string, options?: Intl.DateTimeFormatOptions) => string
  time: (value: Date | number | string, options?: Intl.DateTimeFormatOptions) => string
  dateTime: (value: Date | number | string, options?: Intl.DateTimeFormatOptions) => string
  relativeTime: (value: Date | number | string, now?: number) => string
  relativeUnit: (value: number, unit: Intl.RelativeTimeFormatUnit) => string
  number: (value: number, options?: Intl.NumberFormatOptions) => string
  count: (value: number) => string
  percent: (value: number, options?: Intl.NumberFormatOptions) => string
  money: (minorUnits: number, currency: string, options?: Intl.NumberFormatOptions) => string
  duration: (value: number, unit: DurationUnit, options?: Intl.NumberFormatOptions) => string
  bytes: (bytes: number) => string
  fileSize: (bytes: number) => string
  bytesProgress: (received: number | undefined, total: number | undefined) => string
  list: (items: readonly string[], options?: Intl.ListFormatOptions) => string
  compare: (a: string, b: string) => number
  isolate: (value: string | number) => string
}

/** Formatters bound to the active app locale (`I18nProvider`). */
export function useFormat(): LocaleFormatters {
  const { locale } = useI18n()
  return useMemo<LocaleFormatters>(
    () => ({
      locale,
      date: (value, options) => formatDate(value, locale, options),
      time: (value, options) => formatTime(value, locale, options),
      dateTime: (value, options) => formatDateTime(value, locale, options),
      relativeTime: (value, now) => formatRelativeTime(value, locale, now),
      relativeUnit: (value, unit) => formatRelativeUnit(value, unit, locale),
      number: (value, options) => formatNumber(value, locale, options),
      count: (value) => formatCount(value, locale),
      percent: (value, options) => formatPercent(value, locale, options),
      money: (minorUnits, currency, options) => formatMoney(minorUnits, currency, locale, options),
      duration: (value, unit, options) => formatDuration(value, unit, locale, options),
      bytes: (bytes) => formatMB(bytes, locale),
      fileSize: (bytes) => formatFileSize(bytes, locale),
      bytesProgress: (received, total) => formatBytesProgress(received, total, locale),
      list: (items, options) => formatList(items, locale, options),
      compare: (a, b) => compareNames(a, b, locale),
      isolate: bidiIsolate,
    }),
    [locale],
  )
}
