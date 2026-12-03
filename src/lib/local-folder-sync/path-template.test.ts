import { describe, expect, it } from "vitest"
import {
  DEFAULT_OUTPUT_TEMPLATE,
  isIgnoredSourcePath,
  outputRootPrefix,
  resolveOutputPath,
  validateOutputTemplate,
} from "./path-template"

describe("local-folder-sync path templates", () => {
  it.each([
    [
      "default subfolder + language suffix",
      DEFAULT_OUTPUT_TEMPLATE,
      { relPath: "01GEN.usfm", fileName: "Genesis", lang: "fr", exportExt: ".usfm" },
      "translations/01GEN_fr.usfm",
    ],
    [
      "subfolder by language",
      "translations/{lang}/{file}",
      { relPath: "docs/sermon.docx", fileName: "Sermon", lang: "pt-BR", exportExt: ".docx" },
      "translations/pt-BR/sermon.docx",
    ],
    [
      "mirrored subdirectory under language",
      "translations/{lang}/{dir}/{file}",
      { relPath: "ot/01GEN.usfm", fileName: "Genesis", lang: "es", exportExt: ".usfm" },
      "translations/es/ot/01GEN.usfm",
    ],
    [
      "mirrored subdirectory for root file collapses empty {dir}",
      "translations/{lang}/{dir}/{file}",
      { relPath: "intro.md", fileName: "Intro", lang: "de", exportExt: ".md" },
      "translations/de/intro.md",
    ],
    [
      "sibling translations folder inside source directory",
      "{dir}/translations/{stem}_{lang}{ext}",
      { relPath: "chapters/ch1.md", fileName: "Chapter 1", lang: "sw", exportExt: ".md" },
      "chapters/translations/ch1_sw.md",
    ],
    [
      "custom template using {name} sanitizes illegal characters",
      "out/{lang}/{name}{ext}",
      { relPath: "raw.txt", fileName: "Book: 1/2?", lang: "hi", exportExt: "txt" },
      "out/hi/Book_ 1_2_.txt",
    ],
  ])("resolves %s", (_label, template, input, expected) => {
    expect(resolveOutputPath(template, input)).toBe(expected)
  })

  it.each([
    ["empty string", ""],
    ["parent escape", "../outside/{stem}_{lang}{ext}"],
    ["nested parent escape", "translations/../../{file}"],
    ["absolute unix path", "/tmp/{stem}_{lang}{ext}"],
    ["windows drive path", "C:/translations/{file}"],
    ["wildcard chars", "translations/{stem}*{lang}{ext}"],
    ["overwrites source in place (no subdir and no {lang})", "{file}"],
  ])("rejects unsafe template: %s", (_label, template) => {
    expect(validateOutputTemplate(template).ok).toBe(false)
  })

  it("extracts static output root prefix and ignores generated outputs and temp files", () => {
    expect(outputRootPrefix(DEFAULT_OUTPUT_TEMPLATE)).toBe("translations")
    expect(outputRootPrefix("{dir}/translations/{stem}_{lang}{ext}")).toBeNull()

    const written = new Set(["custom_out/genesis_fr.usfm"])
    const opts = { outputTemplate: DEFAULT_OUTPUT_TEMPLATE, writtenOutputPaths: written }

    expect(isIgnoredSourcePath("translations/01GEN_fr.usfm", opts)).toBe(true)
    expect(isIgnoredSourcePath("custom_out/genesis_fr.usfm", opts)).toBe(true)
    expect(isIgnoredSourcePath("~$sermon.docx", opts)).toBe(true)
    expect(isIgnoredSourcePath(".git/config", opts)).toBe(true)
    expect(isIgnoredSourcePath("books/.01GEN.usfm.aquilla.tmp.123.456", opts)).toBe(true)
    expect(isIgnoredSourcePath("books/01GEN.usfm", opts)).toBe(false)
    expect(
      isIgnoredSourcePath("books/translations/01GEN_fr.usfm", {
        outputTemplate: "{dir}/translations/{stem}_{lang}{ext}",
      }),
    ).toBe(true)
  })
})
