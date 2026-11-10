// AQU-2489 (review finding 9, Nov 9): only mp3-lame.ts may name the MP3
// encoder's package, and only for its WebAssembly file's address.
//
// The package's main JavaScript holds LAME and an Ogg encoder inlined as
// base64 text (784 KB). One ordinary import of it anywhere puts a second copy
// of LAME inside the app's JavaScript, against the LGPL separation the encoder
// is shipped under, and no other check would notice. ESLint has the same rule
// for static imports (eslint.config.js); this scan also sees dynamic import(),
// require() and re-exports, and runs with the tests.

import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, it, expect } from "vitest"

// `__dirname`, as the app's other source-reading tests use: in this test
// environment import.meta.url is not a file: URL.
const ROOT = join(__dirname, "../../../..")
const PACKAGE = "wasm-media-encoders"
const ALLOWED_FILE = "src/lib/export/audio-format/mp3-lame.ts"
const ALLOWED_SPECIFIER = "wasm-media-encoders/wasm/mp3?url"

/** Every source file that can end up in the app's bundle. Tests are left out:
 *  they are never bundled, and some use the package to check the module. */
function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__test__") continue
      out.push(...sourceFiles(path))
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(path)
    }
  }
  return out
}

describe("the MP3 encoder's package is named in one place only", () => {
  it("no source file but mp3-lame.ts names it, in any form", () => {
    const offenders = ["src", "shared"]
      .flatMap((dir) => sourceFiles(join(ROOT, dir)))
      .map((path) => relative(ROOT, path))
      .filter((path) => path !== ALLOWED_FILE)
      .filter((path) => readFileSync(join(ROOT, path), "utf8").includes(PACKAGE))
    expect(offenders).toEqual([])
  })

  it("and mp3-lame.ts names it only for the WebAssembly file's address, never its JavaScript", () => {
    const text = readFileSync(join(ROOT, ALLOWED_FILE), "utf8")
    // Every module it loads: static imports, re-exports, import() and require().
    const specifiers = [...text.matchAll(/(?:\bfrom|\bimport\s*\(|\brequire\s*\(|^\s*import)\s*["'`]([^"'`]+)["'`]/gm)].map((m) => m[1]!)
    expect(specifiers.filter((s) => s.includes(PACKAGE))).toEqual([ALLOWED_SPECIFIER])
  })
})
