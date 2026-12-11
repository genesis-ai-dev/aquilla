import { describe, it, expect } from "vitest"
import { codexProjectLanguages } from "./languages"

describe("codexProjectLanguages", () => {
  it("reads the languages list: codes for the files, names for the lanes", () => {
    expect(codexProjectLanguages({
      languages: [
        { tag: "eng", refName: "English", projectStatus: "source" },
        { tag: "fra", refName: "French", projectStatus: "target" },
      ],
    })).toEqual({
      sourceTag: "eng",
      targetTag: "fra",
      laneLanguages: { source: "English", target: "French" },
    })
  })

  it("prefers the flat fields of older projects over the list", () => {
    expect(codexProjectLanguages({
      sourceLanguage: { tag: "grc", refName: "Ancient Greek" },
      languages: [
        { tag: "eng", refName: "English", projectStatus: "source" },
        { tag: "tpi", refName: "Tok Pisin", projectStatus: "target" },
      ],
    })).toEqual({
      sourceTag: "grc",
      targetTag: "tpi",
      laneLanguages: { source: "Ancient Greek", target: "Tok Pisin" },
    })
  })

  it("borrows the list's name for a flat entry that has only a code", () => {
    expect(codexProjectLanguages({
      sourceLanguage: { tag: "eng" },
      languages: [{ tag: "eng", refName: "English", projectStatus: "source" }],
    })).toEqual({ sourceTag: "eng", laneLanguages: { source: "English" } })
  })

  it("names a lane by its code when Codex recorded no name", () => {
    expect(codexProjectLanguages({ languages: [{ tag: "xyz", projectStatus: "target" }] }))
      .toEqual({ targetTag: "xyz", laneLanguages: { target: "xyz" } })
  })

  it("returns nothing for a project that records no languages", () => {
    expect(codexProjectLanguages({})).toEqual({})
    expect(codexProjectLanguages(null)).toEqual({})
    expect(codexProjectLanguages({ languages: "eng" })).toEqual({})
    expect(codexProjectLanguages({ languages: [null, { tag: "  ", projectStatus: "source" }] })).toEqual({})
  })
})
