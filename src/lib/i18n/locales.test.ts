import { describe, it, expect } from "vitest"
import {
  DEFAULT_LOCALE,
  directionFor,
  isSupportedLocale,
  LOCALE_ALIASES,
  LOCALES,
  normalizeLocale,
} from "./locales"
import { CATALOGS } from "./messages/all"
import { detectInitialLocale } from "./store"
import { isPluralMessage } from "./plurals"

describe("locale registry", () => {
  it("English is the default and is LTR", () => {
    expect(DEFAULT_LOCALE).toBe("en")
    expect(directionFor("en")).toBe("ltr")
  })
  it("Arabic and Urdu are the RTL locales", () => {
    expect(directionFor("ar")).toBe("rtl")
    expect(directionFor("ur")).toBe("rtl")
    for (const l of LOCALES) {
      if (l.code !== "ar" && l.code !== "ur") expect(l.dir).toBe("ltr")
    }
  })
  it("directionFor defaults unknown codes to LTR", () => {
    expect(directionFor("zz")).toBe("ltr")
  })
  it("isSupportedLocale reflects the registry", () => {
    expect(isSupportedLocale("my")).toBe(true)
    expect(isSupportedLocale("ms")).toBe(true)
    expect(isSupportedLocale("zz")).toBe(false)
  })
})

describe("Malay is offered under its real code, not Patani Malay's (AQU-1306)", () => {
  it("does not offer a Patani Malay entry while the catalog is standard Malay", () => {
    // The Pattani Malay team selected "Bahasa Melayu Patani" and got ordinary
    // Bahasa Malaysia. A mislabelled locale is worse than a missing one, because
    // the label is the only thing a speaker can check before trusting the UI.
    expect(LOCALES.find((l) => l.code === "mfa")).toBeUndefined()
    expect(LOCALES.map((l) => l.nativeName)).not.toContain("Bahasa Melayu Patani")
    expect(LOCALES.map((l) => l.englishName)).not.toContain("Patani Malay")
  })
  it("registers the catalog as standard Malay with the matching endonym", () => {
    const malay = LOCALES.find((l) => l.code === "ms")
    expect(malay).toBeDefined()
    expect(malay?.englishName).toBe("Malay")
    expect(malay?.nativeName).toBe("Bahasa Melayu")
    expect(malay?.dir).toBe("ltr")
  })
  it("ships the populated catalog under `ms`, with nothing left under `mfa`", () => {
    expect(Object.keys(CATALOGS.ms ?? {}).length).toBeGreaterThan(4000)
    expect(CATALOGS.mfa).toBeUndefined()
  })
  it("migrates a stored `mfa` preference to the same strings instead of English", () => {
    // Anyone already on "Bahasa Melayu Patani" must keep the UI they had — the
    // strings were always Malay. Dropping to English would read as the app
    // losing their language rather than correcting its name.
    expect(LOCALE_ALIASES.mfa).toBe("ms")
    expect(normalizeLocale("mfa")).toBe("ms")
    expect(detectInitialLocale("mfa", ["en-US"])).toBe("ms")
  })
  it("keeps aliases out of the switcher", () => {
    // An alias is reachable from storage or Accept-Language, never offered as a
    // choice — otherwise removing the false claim would just reintroduce it.
    for (const retired of Object.keys(LOCALE_ALIASES)) {
      expect(LOCALES.some((l) => l.code === retired)).toBe(false)
    }
  })
  it("resolves every alias target to a real registered locale", () => {
    for (const target of Object.values(LOCALE_ALIASES)) {
      expect(isSupportedLocale(target)).toBe(true)
    }
  })
})

describe("Indonesian (AQU-869)", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const indonesian = LOCALES.find((l) => l.code === "id")
    expect(indonesian).toBeDefined()
    expect(indonesian?.englishName).toBe("Indonesian")
    expect(indonesian?.nativeName).toBe("Bahasa Indonesia")
    expect(indonesian?.dir).toBe("ltr")
  })
  it("ships a populated catalog, not an empty stub", () => {
    // Same bar as every other locale: registering the code is not the
    // deliverable, the strings are. An empty catalog falls back to English per
    // key and would look, from the switcher alone, exactly like a working one.
    expect(Object.keys(CATALOGS.id ?? {}).length).toBeGreaterThan(4000)
  })
  it("is Indonesian, not Malay wearing an Indonesian label (AQU-1306)", () => {
    // `id` and `ms` are close relatives, so the cheap way to produce this
    // catalog would have been to transform the Malay one. The UI register is
    // where that shortcut shows: these pairs mean the same thing and differ by
    // language, so Malay forms appearing under `id` mean the wrong language
    // shipped — the exact defect AQU-1306 was filed for, under a new code.
    const id = CATALOGS.id ?? {}
    const values = Object.values(id).filter((v): v is string => typeof v === "string")
    const joined = values.join("\n").toLowerCase()
    for (const malayOnly of ["muat naik", "muat turun", "pratonton", "tetapan", "projek"]) {
      expect(joined).not.toContain(malayOnly)
    }
    expect(id["common.save"]).toBe("Simpan")
    expect(id["common.delete"]).toBe("Hapus")
    expect(id["common.preview"]).toBe("Pratinjau")
    expect(id["common.project"]).toBe("Proyek")
    expect(id["nav.settings"]).toBe("Pengaturan")
    expect(id["common.comments"]).toBe("Komentar")
  })
  it("addresses the reader as `Anda`, never `kamu`", () => {
    // One register throughout. `kamu` is the familiar form; a Bible-translation
    // team reading their own tooling should not be addressed like a child.
    const values = Object.values(CATALOGS.id ?? {}).filter((v): v is string => typeof v === "string")
    expect(values.filter((v) => /\bkamu\b/i.test(v))).toEqual([])
    expect(values.some((v) => /\bAnda\b/.test(v))).toBe(true)
  })
  it("migrates the retired `in` code instead of dropping it to English", () => {
    // `in` is Indonesian's pre-1989 ISO 639-1 code. It shares no primary subtag
    // with `id`, so without the alias the subtag branch cannot save it.
    expect(LOCALE_ALIASES.in).toBe("id")
    expect(normalizeLocale("in")).toBe("id")
    expect(detectInitialLocale("in", ["en-US"])).toBe("id")
    expect(normalizeLocale("id")).toBe("id")
    expect(normalizeLocale("id-ID")).toBe("id")
  })
})

describe("Simplified Chinese (AQU-978)", () => {
  it("is registered as a selectable LTR locale under its script subtag", () => {
    const zhHans = LOCALES.find((l) => l.code === "zh-Hans")
    expect(zhHans).toBeDefined()
    expect(zhHans?.dir).toBe("ltr")
    // The switcher lists locales by endonym, so this is what a Chinese reader
    // actually scans the menu for — it must not regress to an English name.
    expect(zhHans?.nativeName).toBe("简体中文")
  })
  it("ships a populated catalog, not an empty stub", () => {
    // The locale being registered is not the deliverable — the strings are. An
    // empty catalog falls back to English per key and would look, from the
    // switcher alone, exactly like a working locale.
    expect(Object.keys(CATALOGS["zh-Hans"] ?? {}).length).toBeGreaterThan(4000)
  })
  it("resolves to itself rather than collapsing onto the bare `zh` subtag", () => {
    expect(normalizeLocale("zh-Hans")).toBe("zh-Hans")
  })
  it("sends every other Chinese code to the script its readers use", () => {
    for (const code of ["zh", "zh-CN", "zh-SG", "zh-Hans-HK"]) expect(normalizeLocale(code), code).toBe("zh-Hans")
    // AQU-3025: Taiwan, Hong Kong and Macau read Traditional.
    for (const code of ["zh-TW", "zh-HK", "zh-MO", "zh-Hant-TW", "zh-tw"]) expect(normalizeLocale(code), code).toBe("zh-Hant")
  })
})

describe("Traditional Chinese (AQU-976)", () => {
  it("is registered as a selectable LTR locale under its script subtag", () => {
    const zhHant = LOCALES.find((l) => l.code === "zh-Hant")
    expect(zhHant).toBeDefined()
    expect(zhHant?.dir).toBe("ltr")
    expect(zhHant?.nativeName).toBe("繁體中文")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS["zh-Hant"] ?? {}).length).toBeGreaterThan(4000)
  })
  it("resolves to itself rather than falling through to zh-Hans", () => {
    expect(normalizeLocale("zh-Hant")).toBe("zh-Hant")
  })
})

describe("French (AQU-1432)", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const fr = LOCALES.find((l) => l.code === "fr")
    expect(fr?.dir).toBe("ltr")
    expect(fr?.nativeName).toBe("Français")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS.fr ?? {}).length).toBeGreaterThan(4000)
  })
  it("serves French to regional browser codes", () => {
    // Browsers rarely send bare `fr`; without the primary-subtag fallback a
    // Canadian or Senegalese French speaker would land on English.
    expect(normalizeLocale("fr-CA")).toBe("fr")
    expect(normalizeLocale("fr-FR")).toBe("fr")
    expect(normalizeLocale("fr-SN")).toBe("fr")
  })
})


describe("Spanish", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const es = LOCALES.find((l) => l.code === "es")
    expect(es?.dir).toBe("ltr")
    expect(es?.englishName).toBe("Spanish")
    // One catalog, worded as Latin American. The menu stays the language
    // endonym, the same honesty as Français.
    expect(es?.nativeName).toBe("Español")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS.es ?? {}).length).toBeGreaterThan(4000)
  })
  it("serves Spanish to regional browser codes", () => {
    expect(normalizeLocale("es-MX")).toBe("es")
    expect(normalizeLocale("es-ES")).toBe("es")
    expect(normalizeLocale("es-419")).toBe("es")
    expect(detectInitialLocale(null, ["es-MX"])).toBe("es")
  })
  it("supplies Spanish's one/many/other forms for a count-governed key", () => {
    const counted = CATALOGS.es?.["common.cellCount"]
    expect(isPluralMessage(counted)).toBe(true)
    if (isPluralMessage(counted)) {
      for (const category of ["one", "many", "other"] as const) {
        expect(counted.forms[category], `common.cellCount#${category}`).toBeTruthy()
      }
      expect(counted.forms.one).not.toBe(counted.forms.other)
    }
  })
})

describe("Portuguese", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const pt = LOCALES.find((l) => l.code === "pt")
    expect(pt?.dir).toBe("ltr")
    expect(pt?.englishName).toBe("Portuguese")
    // One catalog, worded as Brazilian. The menu stays the language endonym.
    expect(pt?.nativeName).toBe("Português")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS.pt ?? {}).length).toBeGreaterThan(4000)
  })
  it("serves Portuguese to regional browser codes", () => {
    expect(normalizeLocale("pt-BR")).toBe("pt")
    expect(normalizeLocale("pt-PT")).toBe("pt")
    expect(detectInitialLocale(null, ["pt-BR"])).toBe("pt")
  })
  it("supplies Portuguese's one/many/other forms for a count-governed key", () => {
    const counted = CATALOGS.pt?.["common.cellCount"]
    expect(isPluralMessage(counted)).toBe(true)
    if (isPluralMessage(counted)) {
      for (const category of ["one", "many", "other"] as const) {
        expect(counted.forms[category], `common.cellCount#${category}`).toBeTruthy()
      }
      expect(counted.forms.one).not.toBe(counted.forms.other)
    }
  })
})

describe("Swahili (AQU-2198)", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const sw = LOCALES.find((l) => l.code === "sw")
    expect(sw?.dir).toBe("ltr")
    expect(sw?.englishName).toBe("Swahili")
    // One catalog, worded as Kiswahili sanifu. The menu stays the endonym.
    expect(sw?.nativeName).toBe("Kiswahili")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS.sw ?? {}).length).toBeGreaterThan(4000)
  })
  it("serves standard Swahili to Kenyan and Tanzanian browser codes", () => {
    // One written standard, not a national dialect. Congolese Swahili (`swc`)
    // does not share the `sw` primary subtag and must not land here.
    expect(normalizeLocale("sw")).toBe("sw")
    expect(normalizeLocale("sw-KE")).toBe("sw")
    expect(normalizeLocale("sw-TZ")).toBe("sw")
    expect(normalizeLocale("swc")).toBe("en")
    expect(detectInitialLocale(null, ["sw-TZ"])).toBe("sw")
  })
  it("supplies Swahili's one/other forms for a count-governed key", () => {
    // CLDR `sw`: `one` is exactly 1; 0 and everything else are `other`.
    // Class 9/10 nouns often keep the same shape, so identical wording is grammatical.
    const counted = CATALOGS.sw?.["common.cellCount"]
    expect(counted, "common.cellCount must be count-governed in sw").toBeDefined()
    expect(isPluralMessage(counted)).toBe(true)
    if (isPluralMessage(counted)) {
      for (const category of ["one", "other"] as const) {
        expect(counted.forms[category], `common.cellCount#${category}`).toBeTruthy()
      }
    }
  })
})

describe("Hindi", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const hi = LOCALES.find((l) => l.code === "hi")
    expect(hi?.dir).toBe("ltr")
    expect(hi?.englishName).toBe("Hindi")
    // Devanagari is LTR. The menu stays the language endonym.
    expect(hi?.nativeName).toBe("हिन्दी")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS.hi ?? {}).length).toBeGreaterThan(4000)
  })
  it("serves Hindi to regional browser codes", () => {
    expect(normalizeLocale("hi")).toBe("hi")
    expect(normalizeLocale("hi-IN")).toBe("hi")
    expect(detectInitialLocale(null, ["hi-IN"])).toBe("hi")
  })
  it("supplies Hindi's one/other forms for a count-governed key", () => {
    // Hindi has two categories. `one` covers 0 and 1; the noun often does not
    // change, so identical wording on one and other is grammatical.
    const counted = CATALOGS.hi?.["common.cellCount"]
    expect(counted, "common.cellCount must be count-governed in hi").toBeDefined()
    expect(isPluralMessage(counted)).toBe(true)
    if (isPluralMessage(counted)) {
      for (const category of ["one", "other"] as const) {
        expect(counted.forms[category], `common.cellCount#${category}`).toBeTruthy()
      }
    }
  })
})

describe("Hausa (AQU-2199)", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const ha = LOCALES.find((l) => l.code === "ha")
    expect(ha?.dir).toBe("ltr")
    expect(ha?.englishName).toBe("Hausa")
    // One catalog, worded as standard written Hausa (Kano / Boko).
    expect(ha?.nativeName).toBe("Hausa")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS.ha ?? {}).length).toBeGreaterThan(4000)
  })
  it("serves Hausa to regional browser codes", () => {
    expect(normalizeLocale("ha-NG")).toBe("ha")
    expect(normalizeLocale("ha-NE")).toBe("ha")
    expect(detectInitialLocale(null, ["ha-NG"])).toBe("ha")
  })
  it("supplies Hausa's one/other forms for a count-governed key", () => {
    const counted = CATALOGS.ha?.["common.cellCount"]
    expect(isPluralMessage(counted)).toBe(true)
    if (isPluralMessage(counted)) {
      // `one` is only for 1. 0 uses `other`. Identical wording is grammatical
      // when the noun does not change, so the forms are not required to differ.
      for (const category of ["one", "other"] as const) {
        expect(counted.forms[category], `common.cellCount#${category}`).toBeTruthy()
      }
    }
  })
})

describe("Urdu (AQU-2200)", () => {
  it("is registered as a selectable RTL locale with its endonym", () => {
    const ur = LOCALES.find((l) => l.code === "ur")
    expect(ur?.dir).toBe("rtl")
    expect(ur?.englishName).toBe("Urdu")
    // One catalog, worded as Modern Standard Urdu. The menu stays the endonym.
    expect(ur?.nativeName).toBe("اردو")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS.ur ?? {}).length).toBeGreaterThan(4000)
  })
  it("serves Urdu to regional browser codes", () => {
    expect(normalizeLocale("ur-PK")).toBe("ur")
    expect(normalizeLocale("ur-IN")).toBe("ur")
    expect(detectInitialLocale(null, ["ur-PK"])).toBe("ur")
  })
  it("supplies Urdu's one/other forms for a count-governed key", () => {
    // `one` is only for 1. 0 uses `other`. The same wording on both forms is
    // grammatical when the noun does not change.
    const rules = new Intl.PluralRules("ur")
    expect(rules.select(1)).toBe("one")
    expect(rules.select(0)).toBe("other")
    const counted = CATALOGS.ur?.["common.cellCount"]
    expect(isPluralMessage(counted)).toBe(true)
    if (isPluralMessage(counted)) {
      expect(counted.forms.one, "common.cellCount#one").toBeTruthy()
      expect(counted.forms.other, "common.cellCount#other").toBeTruthy()
    }
  })
})

describe("Bengali (AQU-2201)", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const bn = LOCALES.find((l) => l.code === "bn")
    expect(bn?.dir).toBe("ltr")
    expect(bn?.englishName).toBe("Bengali")
    // One catalog, worded as Bangladeshi standard colloquial. The menu stays
    // the language endonym, the same honesty as Português.
    expect(bn?.nativeName).toBe("বাংলা")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS.bn ?? {}).length).toBeGreaterThan(4000)
  })
  it("serves Bengali to regional browser codes", () => {
    expect(normalizeLocale("bn-BD")).toBe("bn")
    expect(normalizeLocale("bn-IN")).toBe("bn")
    expect(detectInitialLocale(null, ["bn-BD"])).toBe("bn")
  })
  it("supplies Bengali's one/other forms for a count-governed key", () => {
    // `one` covers 0 and 1. The noun does not change, so the two forms may
    // share wording.
    const counted = CATALOGS.bn?.["common.cellCount"]
    expect(isPluralMessage(counted)).toBe(true)
    if (isPluralMessage(counted)) {
      for (const category of ["one", "other"] as const) {
        expect(counted.forms[category], `common.cellCount#${category}`).toBeTruthy()
      }
    }
  })
})

describe("Amharic (AQU-2203)", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const am = LOCALES.find((l) => l.code === "am")
    expect(am?.dir).toBe("ltr")
    expect(am?.englishName).toBe("Amharic")
    // One catalog, worded as standard written Amharic (Addis Ababa). The menu
    // stays the language endonym. Geʽez is LTR.
    expect(am?.nativeName).toBe("አማርኛ")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS.am ?? {}).length).toBeGreaterThan(4000)
  })
  it("serves Amharic to regional browser codes", () => {
    expect(normalizeLocale("am-ET")).toBe("am")
    expect(detectInitialLocale(null, ["am-ET"])).toBe("am")
  })
  it("supplies Amharic's one/other forms for a count-governed key", () => {
    // Amharic `one` covers 0 and 1. Identical wording on both forms is
    // grammatical when the noun does not change.
    const rules = new Intl.PluralRules("am")
    expect(rules.select(0)).toBe("one")
    expect(rules.select(1)).toBe("one")
    const counted = CATALOGS.am?.["common.cellCount"]
    expect(isPluralMessage(counted)).toBe(true)
    if (isPluralMessage(counted)) {
      for (const category of ["one", "other"] as const) {
        expect(counted.forms[category], `common.cellCount#${category}`).toBeTruthy()
      }
    }
  })
})

describe("Punjabi (AQU-2202)", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const pa = LOCALES.find((l) => l.code === "pa")
    expect(pa?.dir).toBe("ltr")
    expect(pa?.englishName).toBe("Punjabi")
    expect(pa?.nativeName).toBe("ਪੰਜਾਬੀ")
  })
  it("ships a populated catalog, not an empty stub", () => {
    expect(Object.keys(CATALOGS.pa ?? {}).length).toBeGreaterThan(4000)
  })
  it("folds Indian Punjabi onto this Gurmukhi catalog", () => {
    expect(normalizeLocale("pa")).toBe("pa")
    expect(normalizeLocale("pa-IN")).toBe("pa")
    expect(detectInitialLocale(null, ["pa-IN"])).toBe("pa")
    // This catalog is Gurmukhi. `pa-Arab` is Shahmukhi, so folding it here is
    // the wrong script for a Shahmukhi reader. Shahmukhi needs its own future
    // locale. `normalizeLocale` is unchanged, and the primary subtag still wins.
    expect(normalizeLocale("pa-Arab")).toBe("pa")
  })
  it("supplies one and other, and one covers 0 and 1", () => {
    // Punjabi `one` covers 0 and 1. Identical wording on both forms is
    // grammatical when the noun does not change.
    const counted = CATALOGS.pa?.["common.cellCount"]
    expect(isPluralMessage(counted)).toBe(true)
    if (isPluralMessage(counted)) {
      expect(counted.forms.one).toBeTruthy()
      expect(counted.forms.other).toBeTruthy()
    }
    const rules = new Intl.PluralRules("pa")
    expect(rules.select(0)).toBe("one")
    expect(rules.select(1)).toBe("one")
    expect(rules.select(2)).toBe("other")
  })
})

describe("Russian (AQU-1226)", () => {
  it("is registered as a selectable LTR locale with its endonym", () => {
    const ru = LOCALES.find((l) => l.code === "ru")
    expect(ru).toBeDefined()
    expect(ru?.dir).toBe("ltr")
    // Cyrillic is LTR; the switcher lists locales by endonym, so this is the
    // string a Russian reader scans the menu for.
    expect(ru?.nativeName).toBe("\u0420\u0443\u0441\u0441\u043a\u0438\u0439")
    expect(ru?.englishName).toBe("Russian")
  })
  it("ships a populated catalog, not an empty stub", () => {
    // Registering the locale is not the deliverable — the strings are. An empty
    // catalog falls back to English per key and would look, from the switcher
    // alone, exactly like a working locale.
    expect(Object.keys(CATALOGS.ru ?? {}).length).toBeGreaterThan(4000)
  })
  it("resolves region and script variants onto it", () => {
    expect(normalizeLocale("ru")).toBe("ru")
    expect(normalizeLocale("ru-RU")).toBe("ru")
    expect(detectInitialLocale(null, ["ru-RU"])).toBe("ru")
  })
  it("supplies Russian's one/few/many forms for a count-governed key", () => {
    // Russian has four categories where English wrote two, so a catalog that
    // only carried English's pair would read ungrammatically at 2 and at 5 —
    // see plurals.ts. Assert the forms are actually present, not just the key.
    const counted = CATALOGS.ru?.["common.cellCount"]
    expect(counted, "common.cellCount must be count-governed in ru").toBeDefined()
    expect(isPluralMessage(counted)).toBe(true)
    if (isPluralMessage(counted)) {
      for (const category of ["one", "few", "many", "other"] as const) {
        expect(counted.forms[category], `common.cellCount#${category}`).toBeTruthy()
      }
      expect(counted.forms.one).not.toBe(counted.forms.few)
      expect(counted.forms.few).not.toBe(counted.forms.many)
    }
  })
})

describe("normalizeLocale", () => {
  it("keeps an exact supported code", () => {
    expect(normalizeLocale("ar")).toBe("ar")
  })
  it("matches on the primary subtag", () => {
    expect(normalizeLocale("en-US")).toBe("en")
    expect(normalizeLocale("ar-EG")).toBe("ar")
  })
  it("falls back to the default for unsupported or empty input", () => {
    expect(normalizeLocale("zz")).toBe("en")
    expect(normalizeLocale(null)).toBe("en")
    expect(normalizeLocale(undefined)).toBe("en")
  })
})

describe("detectInitialLocale", () => {
  it("takes the first of the browser's languages that we support", () => {
    expect(detectInitialLocale(null, ["ti-ET", "am-ET", "en"])).toBe("am")
  })
  it("prefers a stored, supported locale", () => {
    expect(detectInitialLocale("my", ["en-US"])).toBe("my")
  })
  it("ignores an unsupported stored locale and uses the navigator", () => {
    expect(detectInitialLocale("zz", ["ar-EG"])).toBe("ar")
  })
  it("falls back to English when nothing matches", () => {
    expect(detectInitialLocale(null, ["zz"])).toBe("en")
  })
})
