// AQU-2489 (review finding 5, Nov 9): the product says it uses LAME, under
// the LGPL, and lets a person read the licence and find the source.
//
// LAME's licence (LGPL-2.0, section 6) asks for a prominent notice that the
// library is used and under what licence, a copy of the licence, the
// library's copyright beside the app's own where the app shows one, and the
// source. The desktop About window is the one place the app shows its
// copyright today; the web app has no such place (THIRD-PARTY-NOTICES says
// what the Export window must show when it offers MP3).

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it, expect } from "vitest"
import { MP3_ENCODER_NOTICE } from "./mp3-lame"

const ROOT = join(__dirname, "../../../..")
const about = readFileSync(join(ROOT, "src-tauri/src/about.html"), "utf8")
const licence = readFileSync(join(__dirname, "LAME-COPYING.txt"), "utf8")

const unescape = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")

describe("the LAME notice in the desktop About window", () => {
  it("one short visible line, the notice and the links behind a click", () => {
    const details = /<details class="notice">([\s\S]*?)<\/details>/.exec(about)![1]!
    expect(/<summary>([^<]*)<\/summary>/.exec(details)![1]).toBe(MP3_ENCODER_NOTICE.line)
    expect(unescape(details)).toContain(MP3_ENCODER_NOTICE.text)
    expect(details).toContain(`href="${MP3_ENCODER_NOTICE.sourceUrl}"`)
    expect(details).toContain(`href="${MP3_ENCODER_NOTICE.homepageUrl}"`)
  })

  it("carries the licence's full text, word for word as it ships", () => {
    const pre = /<pre class="licence">([\s\S]*?)<\/pre>/.exec(about)![1]!
    expect(unescape(pre)).toBe(licence)
    expect(pre).not.toMatch(/<(?!\/?pre)/)
  })

  it("sits beside the app's own copyright line, and the page stays script-free", () => {
    const footer = /<footer>([\s\S]*?)<\/footer>/.exec(about)![1]!
    expect(footer).toContain("© 2026 Frontier R&amp;D Ltd.")
    expect(footer).toContain('<details class="notice">')
    expect(about).not.toContain("<script")
    // The shell compiles this file in as the About page.
    expect(readFileSync(join(ROOT, "src-tauri/src/about.rs"), "utf8")).toContain('include_str!("about.html")')
  })

  it("the source pointer is the one THIRD-PARTY-NOTICES names", () => {
    expect(readFileSync(join(__dirname, "THIRD-PARTY-NOTICES"), "utf8")).toContain(MP3_ENCODER_NOTICE.sourceUrl)
  })
})
