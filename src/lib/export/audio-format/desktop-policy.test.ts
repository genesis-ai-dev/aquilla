// AQU-2489 (review finding 1, Nov 9): the desktop app's security policy lets
// the MP3 encoder compile, and allows nothing more than that.
//
// The encoder is WebAssembly. A page's `script-src` without
// 'wasm-unsafe-eval' refuses to compile any, in WebKit (the Mac and Linux
// desktop) and in Chromium (Windows), so the desktop app could not write MP3
// at all. 'wasm-unsafe-eval' allows compiling WebAssembly and nothing else
// (not eval, not inline script), the same as the website's policy already
// lists. It reaches people only with a new signed desktop release: the shell
// carries the policy, the hot bundle cannot change it.

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it, expect } from "vitest"

const ROOT = join(__dirname, "../../../..")

function tauriCsp(file: string): Record<string, string> {
  return (JSON.parse(readFileSync(join(ROOT, "src-tauri", file), "utf8")) as { app: { security: { csp: Record<string, string> } } }).app
    .security.csp
}

/** The website's report-only policy's script sources, as the worker sends them. */
function webScriptSources(): string[] {
  const text = readFileSync(join(ROOT, "worker/security-headers.ts"), "utf8")
  return /"script-src ([^"]+)"/.exec(text)![1]!.split(/\s+/)
}

describe("the desktop app's policy and the MP3 encoder", () => {
  it("script-src is the app's own scripts and compiling WebAssembly: nothing wider", () => {
    for (const file of ["tauri.conf.json", "tauri.mitm.conf.json"]) {
      expect(tauriCsp(file)["script-src"]!.split(/\s+/)).toEqual(["'self'", "'wasm-unsafe-eval'"])
    }
  })

  it("the website's policy allows the same, so the two do not drift apart", () => {
    expect(webScriptSources()).toContain("'wasm-unsafe-eval'")
    expect(webScriptSources()).not.toContain("'unsafe-eval'")
  })
})
