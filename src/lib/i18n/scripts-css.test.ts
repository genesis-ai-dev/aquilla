import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { LOCALES } from "./locales"

// Geist draws Latin, Vietnamese and Cyrillic only. A language in any other
// script needs its faces named, or each computer picks its own.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "scripts.css"), "utf8")
const needsFaces = LOCALES.filter((l) => /[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Common}]/u.test(l.nativeName))

it.each(needsFaces.map((l) => l.code))("names system faces for %s", (code) => {
  const block = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].find(
    ([, selector, body]) => selector.includes(`:root:lang(${code})`) && body.includes("--app-font-sans"),
  )
  expect(block).toBeDefined()
})

// The theme inlines semibold as 500, and the first face for these scripts has
// no 500, so without this rule a heading is drawn as plain text.
it.each(["ar", "ur", "th", "am"])("keeps headings heavier than body text in %s", (code) => {
  const block = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].find(
    ([, selector]) => selector.includes(".font-semibold") && selector.includes(`:lang(${code})`),
  )
  expect(block?.[2]).toMatch(/(?<!-)font-weight: 600/)
})
