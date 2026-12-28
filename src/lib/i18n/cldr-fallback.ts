/**
 * Dates, relative times, units and lists for the app locales Chromium ships no
 * data for (AQU-3025).
 *
 * `Intl.DateTimeFormat("my")` and `("ha")` do not throw in Chrome: they answer
 * in English. `("pa")` answers with skeleton data ("2026 M12 22", "-3 h"). Node
 * and Firefox carry full CLDR, so tests that go through `Intl` cannot see it.
 * The tables below are copied from CLDR (via Node's full ICU) and are used only
 * when the running browser fails `needsCldrFallback`.
 *
 * Digits are Latin and the calendar is Gregorian, as everywhere in `format.ts`.
 */

/** `[one, other]`. All three locales pick `one` for exactly 1 in these tables. */
type Forms = readonly [string, string]

type RelativeUnit = "second" | "minute" | "hour" | "day" | "week" | "month" | "year"
export type DurationUnit = "second" | "minute" | "hour"

interface DateParts {
  weekday?: string
  day?: string
  month?: string
  year?: string
}

interface FallbackData {
  months: { long: readonly string[]; short: readonly string[] }
  weekdays: { long: readonly string[]; short: readonly string[]; narrow: readonly string[] }
  relative: Record<RelativeUnit, { named: Readonly<Record<string, string>>; past: Forms; future: Forms }>
  units: Record<DurationUnit, Forms>
  /** How the last two items join: `[two items in all, three or more]`. */
  lastPair: Record<"conjunction" | "disjunction", Forms>
  hour12: boolean
  date: (parts: DateParts) => string
  dateTimeSeparator: string
}

function joinParts(parts: (string | undefined)[], separator: string): string {
  return parts.filter(Boolean).join(separator)
}

const DATA: Readonly<Record<string, FallbackData>> = {
  my: {
    months: {
      long: ["ဇန်နဝါရီ", "ဖေဖော်ဝါရီ", "မတ်", "ဧပြီ", "မေ", "ဇွန်", "ဇူလိုင်", "ဩဂုတ်", "စက်တင်ဘာ", "အောက်တိုဘာ", "နိုဝင်ဘာ", "ဒီဇင်ဘာ"],
      short: ["ဇန်", "ဖေ", "မတ်", "ဧ", "မေ", "ဇွန်", "ဇူ", "ဩ", "စက်", "အောက်", "နို", "ဒီ"],
    },
    weekdays: {
      long: ["တနင်္ဂနွေ", "တနင်္လာ", "အင်္ဂါ", "ဗုဒ္ဓဟူး", "ကြာသပတေး", "သောကြာ", "စနေ"],
      short: ["တနင်္ဂနွေ", "တနင်္လာ", "အင်္ဂါ", "ဗုဒ္ဓဟူး", "ကြာသပတေး", "သောကြာ", "စနေ"],
      narrow: ["တ", "တ", "အ", "ဗ", "က", "သ", "စ"],
    },
    relative: {
      second: { named: {0: "ယခု"}, past: ["ပြီးခဲ့သည့် {n} စက္ကန့်", "ပြီးခဲ့သည့် {n} စက္ကန့်"], future: ["{n} စက္ကန့်အတွင်း", "{n} စက္ကန့်အတွင်း"] },
      minute: { named: {0: "ဤမိနစ်"}, past: ["ပြီးခဲ့သည့် {n} မိနစ်", "ပြီးခဲ့သည့် {n} မိနစ်"], future: ["{n} မိနစ်အတွင်း", "{n} မိနစ်အတွင်း"] },
      hour: { named: {0: "ဤအချိန်"}, past: ["ပြီးခဲ့သည့် {n} နာရီ", "ပြီးခဲ့သည့် {n} နာရီ"], future: ["{n} နာရီအတွင်း", "{n} နာရီအတွင်း"] },
      day: { named: {0: "ယနေ့", 1: "မနက်ဖြန်", 2: "သန်ဘက်ခါ", "-2": "တစ်နေ့က", "-1": "မနေ့က"}, past: ["ပြီးခဲ့သည့် {n} ရက်", "ပြီးခဲ့သည့် {n} ရက်"], future: ["{n} ရက်အတွင်း", "{n} ရက်အတွင်း"] },
      week: { named: {0: "ယခု သီတင်းပတ်", 1: "လာမည့် သီတင်းပတ်", "-1": "ပြီးခဲ့သည့် သီတင်းပတ်"}, past: ["ပြီးခဲ့သည့် {n} ပတ်", "ပြီးခဲ့သည့် {n} ပတ်"], future: ["{n} ပတ်အတွင်း", "{n} ပတ်အတွင်း"] },
      month: { named: {0: "ယခုလ", 1: "လာမည့်လ", "-1": "ပြီးခဲ့သည့်လ"}, past: ["ပြီးခဲ့သည့် {n} လ", "ပြီးခဲ့သည့် {n} လ"], future: ["{n} လအတွင်း", "{n} လအတွင်း"] },
      year: { named: {0: "ယခုနှစ်", 1: "လာမည့်နှစ်", "-1": "ယမန်နှစ်"}, past: ["ပြီးခဲ့သည့် {n} နှစ်", "ပြီးခဲ့သည့် {n} နှစ်"], future: ["{n} နှစ်အတွင်း", "{n} နှစ်အတွင်း"] },
    },
    units: {
      second: ["{n} စက္ကန့်", "{n} စက္ကန့်"],
      minute: ["{n} မိနစ်", "{n} မိနစ်"],
      hour: ["{n} နာရီ", "{n} နာရီ"],
    },
    lastPair: { conjunction: ["{a}နှင့် {b}", "{a}နှင့် {b}"], disjunction: ["{a} သို့မဟုတ် {b}", "{a} သို့မဟုတ် {b}"] },
    hour12: false,
    date: ({ weekday, day, month, year }) => joinParts([year, month, day, weekday], " "),
    dateTimeSeparator: " ",
  },
  ha: {
    months: {
      long: ["Janairu", "Faburairu", "Maris", "Afirilu", "Mayu", "Yuni", "Yuli", "Agusta", "Satumba", "Oktoba", "Nuwamba", "Disamba"],
      short: ["Jan", "Fab", "Mar", "Afi", "May", "Yun", "Yul", "Agu", "Sat", "Okt", "Nuw", "Dis"],
    },
    weekdays: {
      long: ["Lahadi", "Litinin", "Talata", "Laraba", "Alhamis", "Jummaʼa", "Asabar"],
      short: ["Lah", "Lit", "Tal", "Lar", "Alh", "Jum", "Asa"],
      narrow: ["L", "L", "T", "L", "A", "J", "A"],
    },
    relative: {
      second: { named: {0: "yanzu"}, past: ["dakika {n} da ta gabata", "dakiku {n} da suka gabata"], future: ["cikin dakika {n}", "cikin dakiku {n}"] },
      minute: { named: {0: "wannan mintin"}, past: ["minti {n} da ya gabata", "mintuna {n} da suka gabata"], future: ["cikin minti {n}", "cikin mintuna {n}"] },
      hour: { named: {0: "wannan awa"}, past: ["awa {n} da ta gabata", "awanni {n} da suka gabata"], future: ["cikin awa {n}", "cikin awanni {n}"] },
      day: { named: {0: "yau", 1: "gobe", "-1": "jiya"}, past: ["kwana {n} da ya gabata", "kwanaki {n} da suka gabata"], future: ["a cikin kwanaki {n}", "a cikin kwanaki {n}"] },
      week: { named: {0: "wannan satin", 1: "sati na gaba", "-1": "satin da ya gabata"}, past: ["mako {n} da ya gabata", "makonni {n} da suka gabata"], future: ["a cikin mako {n}", "a cikin makonni {n}"] },
      month: { named: {0: "wannan watan", 1: "wata na gaba", "-1": "watan da ya gabata"}, past: ["wata {n} da ya gabata", "watanni {n} da suka gabata"], future: ["a cikin watan {n}", "a cikin watanni {n}"] },
      year: { named: {0: "bana", 1: "badi", "-1": "bara"}, past: ["shekara {n} da ta gabata", "shekaru {n} da suka gabata"], future: ["a shekarar {n}", "a shekaru {n}"] },
    },
    units: {
      second: ["daƙiƙa {n}", "daƙiƙoƙi {n}"],
      minute: ["minti {n}", "mintoci {n}"],
      hour: ["sa′a {n}", "sa′o′i {n}"],
    },
    lastPair: { conjunction: ["{a} da {b}", "{a}, da {b}"], disjunction: ["{a} ko {b}", "{a} ko {b}"] },
    hour12: false,
    date: ({ weekday, day, month, year }) =>
      joinParts([weekday, joinParts(year && day ? [day, month] : [month, day], " "), day ? year : undefined], ", ") +
      (year && !day ? (month ? ` ${year}` : year) : ""),
    dateTimeSeparator: ", ",
  },
  pa: {
    months: {
      long: ["ਜਨਵਰੀ", "ਫ਼ਰਵਰੀ", "ਮਾਰਚ", "ਅਪ੍ਰੈਲ", "ਮਈ", "ਜੂਨ", "ਜੁਲਾਈ", "ਅਗਸਤ", "ਸਤੰਬਰ", "ਅਕਤੂਬਰ", "ਨਵੰਬਰ", "ਦਸੰਬਰ"],
      short: ["ਜਨ", "ਫ਼ਰ", "ਮਾਰਚ", "ਅਪ੍ਰੈ", "ਮਈ", "ਜੂਨ", "ਜੁਲਾ", "ਅਗ", "ਸਤੰ", "ਅਕਤੂ", "ਨਵੰ", "ਦਸੰ"],
    },
    weekdays: {
      long: ["ਐਤਵਾਰ", "ਸੋਮਵਾਰ", "ਮੰਗਲਵਾਰ", "ਬੁੱਧਵਾਰ", "ਵੀਰਵਾਰ", "ਸ਼ੁੱਕਰਵਾਰ", "ਸ਼ਨੀਵਾਰ"],
      short: ["ਐਤ", "ਸੋਮ", "ਮੰਗਲ", "ਬੁੱਧ", "ਵੀਰ", "ਸ਼ੁੱਕਰ", "ਸ਼ਨੀ"],
      narrow: ["ਐ", "ਸੋ", "ਮੰ", "ਬੁੱ", "ਵੀ", "ਸ਼ੁੱ", "ਸ਼"],
    },
    relative: {
      second: { named: {0: "ਹੁਣ"}, past: ["{n} ਸਕਿੰਟ ਪਹਿਲਾਂ", "{n} ਸਕਿੰਟ ਪਹਿਲਾਂ"], future: ["{n} ਸਕਿੰਟ ਵਿੱਚ", "{n} ਸਕਿੰਟਾਂ ਵਿੱਚ"] },
      minute: { named: {0: "ਇਸ ਮਿੰਟ"}, past: ["{n} ਮਿੰਟ ਪਹਿਲਾਂ", "{n} ਮਿੰਟ ਪਹਿਲਾਂ"], future: ["{n} ਮਿੰਟ ਵਿੱਚ", "{n} ਮਿੰਟਾਂ ਵਿੱਚ"] },
      hour: { named: {0: "ਇਸ ਘੰਟੇ"}, past: ["{n} ਘੰਟਾ ਪਹਿਲਾਂ", "{n} ਘੰਟੇ ਪਹਿਲਾਂ"], future: ["{n} ਘੰਟੇ ਵਿੱਚ", "{n} ਘੰਟਿਆਂ ਵਿੱਚ"] },
      day: { named: {0: "ਅੱਜ", 1: "ਭਲਕੇ", "-1": "ਬੀਤਿਆ ਕੱਲ੍ਹ"}, past: ["{n} ਦਿਨ ਪਹਿਲਾਂ", "{n} ਦਿਨ ਪਹਿਲਾਂ"], future: ["{n} ਦਿਨ ਵਿੱਚ", "{n} ਦਿਨਾਂ ਵਿੱਚ"] },
      week: { named: {0: "ਇਹ ਹਫ਼ਤਾ", 1: "ਅਗਲਾ ਹਫ਼ਤਾ", "-1": "ਪਿਛਲਾ ਹਫ਼ਤਾ"}, past: ["{n} ਹਫ਼ਤਾ ਪਹਿਲਾਂ", "{n} ਹਫ਼ਤੇ ਪਹਿਲਾਂ"], future: ["{n} ਹਫ਼ਤੇ ਵਿੱਚ", "{n} ਹਫ਼ਤਿਆਂ ਵਿੱਚ"] },
      month: { named: {0: "ਇਹ ਮਹੀਨਾ", 1: "ਅਗਲਾ ਮਹੀਨਾ", "-1": "ਪਿਛਲਾ ਮਹੀਨਾ"}, past: ["{n} ਮਹੀਨਾ ਪਹਿਲਾਂ", "{n} ਮਹੀਨੇ ਪਹਿਲਾਂ"], future: ["{n} ਮਹੀਨੇ ਵਿੱਚ", "{n} ਮਹੀਨਿਆਂ ਵਿੱਚ"] },
      year: { named: {0: "ਇਹ ਸਾਲ", 1: "ਅਗਲਾ ਸਾਲ", "-1": "ਪਿਛਲਾ ਸਾਲ"}, past: ["{n} ਸਾਲ ਪਹਿਲਾਂ", "{n} ਸਾਲ ਪਹਿਲਾਂ"], future: ["{n} ਸਾਲ ਵਿੱਚ", "{n} ਸਾਲਾਂ ਵਿੱਚ"] },
    },
    units: {
      second: ["{n} ਸਕਿੰਟ", "{n} ਸਕਿੰਟ"],
      minute: ["{n} ਮਿੰਟ", "{n} ਮਿੰਟ"],
      hour: ["{n} ਘੰਟਾ", "{n} ਘੰਟੇ"],
    },
    lastPair: { conjunction: ["{a} ਅਤੇ {b}", "{a} ਅਤੇ {b}"], disjunction: ["{a} ਜਾਂ {b}", "{a} ਜਾਂ {b}"] },
    hour12: true,
    date: ({ weekday, day, month, year }) => joinParts([weekday, joinParts([day, month, year], " ")], ", "),
    dateTimeSeparator: ", ",
  },

}

const JANUARY = new Date(2026, 0, 15)
const needsFallback = new Map<string, boolean>()

/** True when this browser cannot name January in `locale` and we can. */
export function needsCldrFallback(locale: string): boolean {
  const data = DATA[locale]
  if (!data) return false
  let needed = needsFallback.get(locale)
  if (needed === undefined) {
    needed = new Intl.DateTimeFormat(locale, { month: "long" }).format(JANUARY) !== data.months.long[0]
    needsFallback.set(locale, needed)
  }
  return needed
}

const DATE_STYLES: Record<string, Intl.DateTimeFormatOptions> = {
  full: { weekday: "long", year: "numeric", month: "long", day: "numeric" },
  long: { year: "numeric", month: "long", day: "numeric" },
  medium: { year: "numeric", month: "short", day: "numeric" },
  short: { year: "numeric", month: "numeric", day: "numeric" },
}

export function fallbackDateTime(date: Date, locale: string, options: Intl.DateTimeFormatOptions): string {
  const data = DATA[locale]
  const { dateStyle, timeStyle, timeZone } = options
  const fields: Intl.DateTimeFormatOptions = {
    ...options,
    ...(dateStyle ? DATE_STYLES[dateStyle] : {}),
    ...(timeStyle
      ? { hour: "numeric", minute: "2-digit", ...(timeStyle === "short" ? {} : { second: "2-digit" as const }) }
      : {}),
  }
  // No field at all means a numeric date, as in Intl.
  if (!fields.weekday && !fields.year && !fields.month && !fields.day && !fields.hour && !fields.minute && !fields.second) {
    Object.assign(fields, DATE_STYLES.short)
  }

  const raw = (type: "year" | "month" | "day") =>
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" })
      .formatToParts(date)
      .find((part) => part.type === type)?.value ?? ""
  const monthNumber = Number(raw("month"))
  const weekdayIndex = new Date(Number(raw("year")), monthNumber - 1, Number(raw("day"))).getDay()

  const day = fields.day ? (fields.day === "2-digit" ? raw("day").padStart(2, "0") : raw("day")) : undefined
  const year = fields.year ? raw("year") : undefined
  let dateText: string
  if (fields.month === "numeric" || fields.month === "2-digit") {
    dateText = joinParts([day, raw("month"), year], "/")
  } else {
    dateText = data.date({
      weekday: fields.weekday ? data.weekdays[fields.weekday][weekdayIndex] : undefined,
      day,
      month: fields.month ? data.months[fields.month === "long" ? "long" : "short"][monthNumber - 1] : undefined,
      year,
    })
  }

  if (!fields.hour && !fields.minute && !fields.second) return dateText
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: fields.hour,
    minute: fields.minute,
    second: fields.second,
    ...(data.hour12 ? { hour12: true } : { hourCycle: "h23" as const }),
  }).format(date)
  return joinParts([dateText, time], data.dateTimeSeparator)
}

function pick(forms: Forms, value: number, text: string): string {
  return forms[value === 1 ? 0 : 1].replace("{n}", text)
}

export function fallbackRelativeTime(value: number, unit: Intl.RelativeTimeFormatUnit, locale: string, numeric: "auto" | "always"): string {
  const table = DATA[locale].relative[unit.replace(/s$/, "") as RelativeUnit]
  const named = table.named[String(value)]
  if (named && numeric === "auto") return named
  const size = Math.abs(value)
  return pick(value < 0 ? table.past : table.future, size, new Intl.NumberFormat("en").format(size))
}

export function fallbackUnit(value: number, text: string, unit: DurationUnit, locale: string): string {
  return pick(DATA[locale].units[unit], value, text)
}

export function fallbackList(
  items: readonly string[],
  locale: string,
  type: "conjunction" | "disjunction",
  separator: string,
): string {
  if (items.length < 2) return items[0] ?? ""
  const pattern = DATA[locale].lastPair[type][items.length === 2 ? 0 : 1]
  const head = items.slice(0, -1).join(separator)
  return pattern.replace(/\{([ab])\}/g, (_, slot) => (slot === "a" ? head : items[items.length - 1]))
}
