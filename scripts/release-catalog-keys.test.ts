// The text half of the cut's catalog-key check (scripts/release-catalog-keys.mjs).
// release-cut.test.ts drives it through git on the shape of 2026-12-11.
import { readFileSync, readdirSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { en } from "../src/lib/i18n/messages/en"
import { CATALOGS } from "../src/lib/i18n/messages/all"
import { catalogModuleText } from "./locale-catalog-shape.mjs"
import { isLocaleCatalogOnly } from "./release-plan.mjs"
import {
  addedCatalogKeys,
  addedEnglishKeys,
  catalogEntryKey,
  catalogKeysIn,
  catalogWaitReason,
  dropCatalogKeys,
  ENGLISH_SOURCE_DIR,
  englishEntryKey,
  englishKeysIn,
  isLocaleCatalogModule,
  partialPickLine,
  partialPicks,
  restoreCatalogKeys,
} from "./release-catalog-keys.mjs"

const entry = (key: string, value = `fr for ${key}`) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`
const catalog = (keys: string[]) => catalogModuleText("fr", keys.map((key) => entry(key)))

// The cut decides from these two readers which translations ship. A key
// shape either cannot read is a translation wrongly left out, or a build
// that fails again, so both are held to the tree they will read.
describe("the readers against the committed catalogs", () => {
  const namespaceModules = readdirSync(ENGLISH_SOURCE_DIR).filter((name) => name.endsWith(".ts") && !name.includes(".test."))

  it("reads exactly the English keys the app compiles", () => {
    const read = namespaceModules.flatMap((name) => englishKeysIn(readFileSync(`${ENGLISH_SOURCE_DIR}/${name}`, "utf8")))
    const compiled = Object.keys(en)
    expect(read.length).toBe(compiled.length)
    expect(read.filter((key) => !(key in en))).toEqual([])
    const seen = new Set(read)
    expect(compiled.filter((key) => !seen.has(key))).toEqual([])
  })

  it("reads exactly the keys each locale catalog carries, in order", () => {
    const locales = Object.keys(CATALOGS).filter((locale) => locale !== "en")
    expect(locales.length).toBeGreaterThan(10)
    for (const locale of locales) {
      const file = `src/lib/i18n/messages/${locale}.ts`
      expect(isLocaleCatalogModule(file)).toBe(true)
      expect([locale, catalogKeysIn(readFileSync(file, "utf8"))]).toEqual([locale, Object.keys(CATALOGS[locale])])
    }
  })

  // The partial-pick marker lists keys bare, separated by spaces.
  it("finds no key the marker line could not carry", () => {
    expect(Object.keys(en).filter((key) => !/^[A-Za-z0-9_.-]+$/.test(key))).toEqual([])
  })
})

describe("englishKeysIn", () => {
  const module = [
    'import { defineNamespace, plural } from "./types"',
    "",
    "export const nav = defineNamespace({",
    "  keys: {",
    '    "nav.projects": "Projects",',
    "    // -- OutboxIndicator --",
    '    "nav.outbox.waiting": "Waiting for admin verification",',
    '    "nav.outbox.attempts": plural({',
    '      one: "{count} attempt",',
    '      other: "{count} attempts",',
    "    }),",
    '    "nav.outbox.long":',
    '      "A value the formatter wrapped onto its own line",',
    "  },",
    "  context: {",
    '    _context: { description: "Navigation." },',
    "    keys: {",
    '      "nav.projects": { description: "A link." },',
    '      "nav.notDefined.onlyNoted": { description: "No such string." },',
    "    },",
    "  },",
    "  surfaces: [],",
    "})",
    "",
  ].join("\n")

  it("reads the keys block and nothing else: no context note, no plural form", () => {
    expect(englishKeysIn(module)).toEqual(["nav.projects", "nav.outbox.waiting", "nav.outbox.attempts", "nav.outbox.long"])
  })

  it("reads a KEYS object handed to keys:, and not the quoted fields of a JSON-style note beside it", () => {
    const text = ["const KEYS = {", '    "recordingsUpload.title": "Recordings",', "} satisfies Record<string, MessageValue>", "const NOTE = {", '    "description": "x",', "}"].join("\n")
    expect(englishKeysIn(text)).toEqual(["recordingsUpload.title"])
    expect(englishEntryKey('    "description": "x",')).toBeUndefined()
  })

  it("reads the keys a commit added off its diff", () => {
    const diff = [
      "diff --git a/src/lib/i18n/namespaces/nav.ts b/src/lib/i18n/namespaces/nav.ts",
      "--- a/src/lib/i18n/namespaces/nav.ts",
      "+++ b/src/lib/i18n/namespaces/nav.ts",
      "@@ -424,0 +425,2 @@ export const nav = defineNamespace({",
      '+    "nav.outbox.waiting": "Waiting for admin verification",',
      '+      "nav.outbox.waiting": { description: "Shown while an admin has not verified." },',
      '-    "nav.outbox.gone": "Removed",',
    ].join("\n")
    expect(addedEnglishKeys(diff)).toEqual(["nav.outbox.waiting"])
  })
})

describe("catalog entries", () => {
  it("reads the key of an entry line, plural or not, and of nothing else", () => {
    expect(catalogEntryKey(entry("nav.outbox.waiting"))).toBe("nav.outbox.waiting")
    expect(catalogEntryKey('  "common.listShowMore": {"forms":{"one":"x","other":"y"},"countVar":"count"},')).toBe("common.listShowMore")
    expect(catalogEntryKey("export const fr: Catalog = {")).toBeUndefined()
    expect(catalogEntryKey(" * fr catalog — GENERATED")).toBeUndefined()
    expect(catalogEntryKey("}")).toBeUndefined()
  })

  it("knows a catalog module from the English barrel, the registries and the sidecars", () => {
    expect(["src/lib/i18n/messages/fr.ts", "src/lib/i18n/messages/zh-Hans.ts"].every(isLocaleCatalogModule)).toBe(true)
    const others = ["src/lib/i18n/messages/en.ts", "src/lib/i18n/messages/index.ts", "src/lib/i18n/messages/all.ts", "src/lib/i18n/source-hashes.json", "src/lib/i18n/messages/index.test.ts"]
    expect(others.filter(isLocaleCatalogModule)).toEqual([])
    // Every catalog module is a catalog file to the planner too.
    expect(isLocaleCatalogOnly(["src/lib/i18n/messages/fr.ts"])).toBe(true)
  })

  it("reads the keys a commit added or rewrote off its diff, per file", () => {
    const diff = [
      "diff --git a/src/lib/i18n/messages/fr.ts b/src/lib/i18n/messages/fr.ts",
      "index 3cc13db18..5ec93d749 100644",
      "--- a/src/lib/i18n/messages/fr.ts",
      "+++ b/src/lib/i18n/messages/fr.ts",
      "@@ -305,0 +306,2 @@ export const fr: Catalog = {",
      `+${entry("nav.outbox.waiting")}`,
      `+${entry("nav.outbox.verifyToSync")}`,
      "@@ -400 +402 @@ export const fr: Catalog = {",
      `-${entry("common.save", "Sauver")}`,
      `+${entry("common.save", "Enregistrer")}`,
      "diff --git a/src/lib/i18n/messages/es.ts b/src/lib/i18n/messages/es.ts",
      "--- a/src/lib/i18n/messages/es.ts",
      "+++ b/src/lib/i18n/messages/es.ts",
      "@@ -305,0 +306 @@ export const es: Catalog = {",
      `+${entry("nav.outbox.waiting")}`,
      "diff --git a/src/lib/i18n/messages/th.ts b/src/lib/i18n/messages/th.ts",
      "deleted file mode 100644",
      "--- a/src/lib/i18n/messages/th.ts",
      "+++ /dev/null",
      `-${entry("common.save")}`,
    ].join("\n")
    expect([...addedCatalogKeys(diff)]).toEqual([
      ["src/lib/i18n/messages/fr.ts", ["nav.outbox.waiting", "nav.outbox.verifyToSync", "common.save"]],
      ["src/lib/i18n/messages/es.ts", ["nav.outbox.waiting"]],
    ])
  })
})

describe("dropCatalogKeys and restoreCatalogKeys", () => {
  const dev = ["common.save", "common.retry", "nav.outbox.title", "nav.outbox.waiting", "nav.outbox.verifyToSync", "nav.outbox.allSynced"]

  it("drops the entries of the keys and leaves every other byte", () => {
    expect(dropCatalogKeys(catalog(dev), ["nav.outbox.waiting", "nav.outbox.verifyToSync"])).toBe(
      catalog(["common.save", "common.retry", "nav.outbox.title", "nav.outbox.allSynced"]),
    )
    expect(dropCatalogKeys(catalog(dev), [])).toBe(catalog(dev))
  })

  it("puts keys back where the importer has them, whatever was appended since", () => {
    const ours = catalog(["common.save", "common.retry", "common.undo", "nav.outbox.title", "nav.outbox.allSynced", "nav.outbox.later"])
    const { text, restored } = restoreCatalogKeys(ours, catalog(dev), ["nav.outbox.waiting", "nav.outbox.verifyToSync"])
    expect(restored).toEqual(["nav.outbox.waiting", "nav.outbox.verifyToSync"])
    expect(text).toBe(
      catalog(["common.save", "common.retry", "common.undo", "nav.outbox.title", "nav.outbox.waiting", "nav.outbox.verifyToSync", "nav.outbox.allSynced", "nav.outbox.later"]),
    )
  })

  it("is the inverse of the drop when nothing else changed", () => {
    for (const keys of [["common.save"], ["nav.outbox.allSynced"], ["common.save", "common.retry"], dev]) {
      expect(restoreCatalogKeys(dropCatalogKeys(catalog(dev), keys), catalog(dev), keys).text).toBe(catalog(dev))
    }
  })

  it("restores some keys and leaves the rest out", () => {
    const ours = dropCatalogKeys(catalog(dev), ["common.retry", "nav.outbox.waiting"])
    expect(restoreCatalogKeys(ours, catalog(dev), ["common.retry"]).text).toBe(dropCatalogKeys(catalog(dev), ["nav.outbox.waiting"]))
  })

  it("never writes a key twice, and never invents one the dev commit lacks", () => {
    const { text, restored } = restoreCatalogKeys(catalog(dev), catalog(dev), ["nav.outbox.waiting", "nav.not.there"])
    expect(restored).toEqual([])
    expect(text).toBe(catalog(dev))
  })

  it("repositions a key ours already carries at a different place without duplicating it", () => {
    // Mirrors #2407 + #2413: the held feature PR added the key at the bottom
    // of a block, and the catalog-only PR moved it into canonical order.
    const ours = catalog(["common.save", "common.retry", "nav.outbox.title", "nav.outbox.allSynced", "nav.outbox.waiting"])
    const theirs = catalog(["common.save", "common.retry", "nav.outbox.title", "nav.outbox.waiting", "nav.outbox.allSynced"])
    const { text, restored } = restoreCatalogKeys(ours, theirs, ["nav.outbox.waiting"])
    expect(restored).toEqual(["nav.outbox.waiting"])
    expect(text).toBe(theirs)
    expect(catalogKeysIn(text).filter((k) => k === "nav.outbox.waiting")).toHaveLength(1)
  })

  it("replaces a key ours already carries with an older translation value", () => {
    const ours = catalogModuleText("fr", [entry("common.save"), entry("nav.outbox.waiting", "old translation"), entry("nav.outbox.allSynced")])
    const theirs = catalogModuleText("fr", [entry("common.save"), entry("nav.outbox.waiting", "new translation"), entry("nav.outbox.allSynced")])
    const { text, restored } = restoreCatalogKeys(ours, theirs, ["nav.outbox.waiting"])
    expect(restored).toEqual(["nav.outbox.waiting"])
    expect(text).toBe(theirs)
  })

  it("opens an empty catalog to take its first entries", () => {
    expect(restoreCatalogKeys(catalog([]), catalog(["common.save"]), ["common.save"]).text).toBe(catalog(["common.save"]))
  })
})

describe("the partial-pick marker", () => {
  const sha = "07baa59874f49838144bc686a0f9c5dc36ffe976"

  it("round-trips the sha, the keys and what they need", () => {
    const line = partialPickLine(sha, ["nav.outbox.waiting", "nav.outbox.verifyToSync"], ["#2360", "0ddba1100"])
    expect(line).toBe(`(partially picked from commit ${sha}; left out: nav.outbox.waiting nav.outbox.verifyToSync; needs #2360 0ddba1100)`)
    expect(partialPicks(`chore(i18n): translate\n\n${line}\n`)).toEqual([{ sha, keys: ["nav.outbox.waiting", "nav.outbox.verifyToSync"], needs: ["#2360", "0ddba1100"] }])
  })

  it("carries no needs when the cut could name none", () => {
    const line = partialPickLine(sha, ["nav.outbox.waiting"])
    expect(line).toBe(`(partially picked from commit ${sha}; left out: nav.outbox.waiting)`)
    expect(partialPicks(line)).toEqual([{ sha, keys: ["nav.outbox.waiting"], needs: [] }])
  })

  it("is not the line that releases a commit, and that line is not a marker", () => {
    expect(partialPickLine(sha, ["a.b"])).not.toContain("(cherry picked from commit")
    expect(partialPicks(`(cherry picked from commit ${sha})`)).toEqual([])
    expect(partialPicks("")).toEqual([])
  })
})

describe("catalogWaitReason", () => {
  it("names the keys and the held entries they need, a direct commit by short sha", () => {
    expect(catalogWaitReason(["nav.outbox.waiting"], ["#2360"])).toBe(
      "1 catalog key(s) left out until their English source is on the release line (nav.outbox.waiting); needs #2360",
    )
    expect(catalogWaitReason(["a.b", "c.d"], ["#7", "0ddba1100"])).toBe(
      "2 catalog key(s) left out until their English source is on the release line (a.b, c.d); needs #7, direct commit 0ddba1100",
    )
  })

  it("names the first three keys of a long list, and says so when no held entry is known", () => {
    expect(catalogWaitReason(["a.a", "a.b", "a.c", "a.d", "a.e"])).toBe(
      "5 catalog key(s) left out until their English source is on the release line (a.a, a.b, a.c and 2 more); needs a held PR",
    )
  })
})
