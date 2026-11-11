// @vitest-environment node
// AQU-2488 (fifth review, Nov 10): every message the Export window shows comes
// from the catalogue, so it can be translated; none is written into the
// dialog in English. A status or toast message given as a string literal or
// a template is what this looks for.

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

describe("the Export window's messages", () => {
  it("are never written into the dialog as English text", () => {
    const source = readFileSync(fileURLToPath(new URL("./ExportDialog.tsx", import.meta.url)), "utf8")
    // A literal or template message with words in it; a template that only
    // joins messages already translated (`${a}${b}`) holds none.
    const written = source
      .split("\n")
      .map((line) => /\b(?:msg|title):\s*(["'`])(.*?)\1/.exec(line)?.[2])
      .filter((text): text is string => text != null && /\p{L}/u.test(text.replace(/\$\{[^}]*\}/g, "")))
    expect(written).toEqual([])
  })
})
