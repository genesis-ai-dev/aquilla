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

  // QA walk on PR #2283: `books/{stem}{ext}` passed the "has a subfolder" rule
  // and its own example (books/genesis.usfm) was the source path it overwrites.
  // A subfolder is only safe if it is not the folder the sources live in, so the
  // check has to resolve the template against the real source paths.
  it.each([
    ["the source's own folder", "books/{stem}{ext}", ["books/genesis.usfm"]],
    ["{dir}/{file} mirrors every source onto itself", "{dir}/{file}", ["books/genesis.usfm"]],
    ["a root source under {file} in a static folder that is the source folder", "ot/{file}", ["ot/01GEN.usfm"]],
  ])("rejects a template that lands on a source file: %s", (_label, template, sources) => {
    const result = validateOutputTemplate(template, { sourceRelPaths: sources })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toEqual({ code: "overwrites-source", path: sources[0] })
  })

  it("accepts templates that never resolve onto a tracked source", () => {
    const sources = ["books/genesis.usfm", "ot/01GEN.usfm", "intro.md"]
    expect(validateOutputTemplate(DEFAULT_OUTPUT_TEMPLATE, { sourceRelPaths: sources }).ok).toBe(true)
    expect(validateOutputTemplate("translations/{lang}/{dir}/{file}", { sourceRelPaths: sources }).ok).toBe(true)
    expect(validateOutputTemplate("books/{stem}_{lang}{ext}", { sourceRelPaths: sources }).ok).toBe(true)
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
