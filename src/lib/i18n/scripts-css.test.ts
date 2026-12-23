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

// Headings use font-medium. A first face with no medium weight draws them as
// plain text, so these languages map medium to semibold.
it.each(["ar", "ur", "th", "am"])("keeps headings heavier than body text in %s", (code) => {
  const block = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].find(
    ([, selector, body]) => selector.includes(`:root:lang(${code})`) && body.includes("--font-weight-medium"),
  )
  expect(block?.[2]).toContain("--font-weight-medium: 600")
})
