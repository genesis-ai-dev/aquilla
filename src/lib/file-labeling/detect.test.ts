import { describe, it, expect } from "vitest"
import { detectSuggestions, freeName } from "./detect"
import type { ProjectRecord, FileReference } from "@/lib/parsers/types"

function mkFile(overrides: Partial<FileReference>): FileReference {
  return {
    id: "f", name: "x", type: "usfm",
    createdAt: "2026-01-01T00:00:00Z", cellCount: 0,
    ...overrides,
  }
}

function mkProject(files: FileReference[]): ProjectRecord {
  return {
    id: "p1", name: "t", sourceLanguage: "en", targetLanguage: "fr",
    createdAt: "2026-01-01T00:00:00Z", files, members: [],
  }
}

describe("detectSuggestions — bible-book", () => {
  it("recognizes book code in USFM filename stem", () => {
    const p = mkProject([mkFile({ id: "1", name: "gen.usfm", type: "usfm" })])
    const s = detectSuggestions(p)
    expect(s).toHaveLength(1)
    expect(s[0]).toMatchObject({
      fileId: "1", suggestedName: "Genesis",
      suggestedCorpus: "OT", source: "bible-book",
    })
  })
  it("handles numbered prefix like '40-MAT.usfm'", () => {
    const p = mkProject([mkFile({ id: "2", name: "40-MAT.usfm", type: "usfm" })])
    const s = detectSuggestions(p)
    expect(s[0]).toMatchObject({ suggestedName: "Matthew", suggestedCorpus: "NT" })
  })
  it("handles ebible type", () => {
    const p = mkProject([mkFile({ id: "3", name: "psa", type: "ebible" })])
    const s = detectSuggestions(p)
    expect(s[0]).toMatchObject({ suggestedName: "Psalms", suggestedCorpus: "OT" })
  })
  it("does not suggest if corpus is already the canonical testament and name matches", () => {
    const p = mkProject([mkFile({
      id: "5", name: "Genesis", type: "usfm", corpusMarker: "OT",
    })])
    expect(detectSuggestions(p)).toHaveLength(0)
  })
  it("does not re-suggest when the friendly book name is already applied", () => {
    const p = mkProject([mkFile({ id: "6", name: "Genesis", type: "usfm" })])
    expect(detectSuggestions(p)).toHaveLength(0)
  })
  it("drops a no-op corpus change but keeps the name rename (AQU-374)", () => {
    // Repro: "1sa.usfm" already in corpus "OT" — the book-name rename is real,
    // but the corpus is already "OT", so "OT → OT" must not be listed.
    const p = mkProject([mkFile({
      id: "8", name: "gen.usfm", type: "usfm", corpusMarker: "OT",
    })])
    const s = detectSuggestions(p)
    expect(s).toHaveLength(1)
    expect(s[0]).toMatchObject({ suggestedName: "Genesis" })
    expect(s[0].suggestedCorpus).toBeUndefined()
  })
  it("ignores non-scripture types", () => {
    const p = mkProject([mkFile({ id: "7", name: "gen.docx", type: "docx" })])
    expect(detectSuggestions(p)).toHaveLength(0)
  })
})

describe("detectSuggestions — season-episode", () => {
  it("recognizes S01E02 pattern", () => {
    const p = mkProject([mkFile({ id: "1", name: "show.S01E02.vtt", type: "vtt" })])
    const s = detectSuggestions(p)
    expect(s[0]).toMatchObject({
      suggestedName: "Season 1 · Episode 2",
      suggestedCorpus: "Season 1",
      source: "season-episode",
    })
  })
  it("recognizes 3-digit run as S1E{23}", () => {
    const p = mkProject([mkFile({ id: "2", name: "101.vtt", type: "vtt" })])
    const s = detectSuggestions(p)
    expect(s[0]).toMatchObject({
      suggestedName: "Season 1 · Episode 1",
      suggestedCorpus: "Season 1",
    })
  })
  it("recognizes 4-digit run as S{12}E{34}", () => {
    const p = mkProject([mkFile({ id: "3", name: "1004.srt", type: "srt" })])
    const s = detectSuggestions(p)
    expect(s[0]).toMatchObject({
      suggestedName: "Season 10 · Episode 4",
      suggestedCorpus: "Season 10",
    })
  })
  it("does not match 5+ digit runs", () => {
    const p = mkProject([mkFile({ id: "4", name: "10004.vtt", type: "vtt" })])
    expect(detectSuggestions(p)).toHaveLength(0)
  })
  it("does not match 2-digit runs", () => {
    const p = mkProject([mkFile({ id: "5", name: "10.vtt", type: "vtt" })])
    expect(detectSuggestions(p)).toHaveLength(0)
  })
  it("is case-insensitive on S/E", () => {
    const p = mkProject([mkFile({ id: "6", name: "s3e7.srt", type: "srt" })])
    const s = detectSuggestions(p)
    expect(s[0]).toMatchObject({ suggestedName: "Season 3 · Episode 7" })
  })
})

describe("detectSuggestions — numbered-family", () => {
  it("groups files sharing a stem with numeric suffixes", () => {
    const p = mkProject([
      mkFile({ id: "1", name: "lesson-01.docx", type: "docx" }),
      mkFile({ id: "2", name: "lesson-02.docx", type: "docx" }),
      mkFile({ id: "3", name: "lesson-03.docx", type: "docx" }),
    ])
    const s = detectSuggestions(p)
    expect(s).toHaveLength(3)
    expect(s.map((x) => x.suggestedName).sort()).toEqual(["01", "02", "03"])
    expect(s[0].suggestedCorpus).toBe("lesson")
  })
  it("does not fire for single-file 'family'", () => {
    const p = mkProject([mkFile({ id: "1", name: "lesson-01.docx", type: "docx" })])
    expect(detectSuggestions(p)).toHaveLength(0)
  })
  it("normalizes zero-padding across the family", () => {
    const p = mkProject([
      mkFile({ id: "1", name: "part1.docx", type: "docx" }),
      mkFile({ id: "2", name: "part10.docx", type: "docx" }),
    ])
    const s = detectSuggestions(p)
    const byId = new Map(s.map((x) => [x.fileId, x.suggestedName]))
    expect(byId.get("1")).toBe("01")
    expect(byId.get("2")).toBe("10")
  })
})

describe("detectSuggestions — priority", () => {
  it("bible-book wins over numbered-family for scripture files", () => {
    const p = mkProject([
      mkFile({ id: "1", name: "gen.usfm", type: "usfm" }),
      mkFile({ id: "2", name: "exo.usfm", type: "usfm" }),
    ])
    const s = detectSuggestions(p)
    expect(s.every((x) => x.source === "bible-book")).toBe(true)
  })
})

// Sam, Dec 11: an episode's Dub and Subtitles were both offered
// "Season 2 · Episode 7", and the files list could not tell them apart.
describe("detectSuggestions — an episode's Dub and Subtitles", () => {
  const names = (files: FileReference[]) =>
    Object.fromEntries(detectSuggestions(mkProject(files)).map((s) => [s.fileId, s.suggestedName]))

  it("a name that says audio is the Dub; the plain one beside it is the Subtitles", () => {
    expect(names([
      mkFile({ id: "sub", name: "show_207_en_v2.vtt", type: "vtt" }),
      mkFile({ id: "dub", name: "show_207_en_audio_timestamps.vtt", type: "vtt" }),
    ])).toEqual({ sub: "Season 2 · Episode 7 · Subtitles", dub: "Season 2 · Episode 7 · Dub" })
  })

  it("a speaker or dub word marks the Dub too; sub, subs, captions, SDH mark the Subtitles", () => {
    expect(names([
      mkFile({ id: "a", name: "Show S01E03 singlespeaker.vtt", type: "vtt" }),
      mkFile({ id: "b", name: "Show S01E03 SDH.srt", type: "srt" }),
      mkFile({ id: "c", name: "Show S01E04 DUB.vtt", type: "vtt" }),
      mkFile({ id: "d", name: "Show S01E04 subs.vtt", type: "vtt" }),
    ])).toEqual({
      a: "Season 1 · Episode 3 · Dub", b: "Season 1 · Episode 3 · Subtitles",
      c: "Season 1 · Episode 4 · Dub", d: "Season 1 · Episode 4 · Subtitles",
    })
  })

  it("a lone file says what it is when its name does, and stays plain when it doesn't", () => {
    expect(names([
      mkFile({ id: "a", name: "show_306_audio.vtt", type: "vtt" }),
      mkFile({ id: "b", name: "show_307.vtt", type: "vtt" }),
    ])).toEqual({ a: "Season 3 · Episode 6 · Dub", b: "Season 3 · Episode 7" })
  })

  it("never offers two files the same name: the second gets (1), the next (2)", () => {
    expect(names([
      mkFile({ id: "a", name: "show_302_en.vtt", type: "vtt" }),
      mkFile({ id: "b", name: "show_302_en-2.vtt", type: "vtt" }),
      mkFile({ id: "c", name: "show_303_audio.vtt", type: "vtt" }),
      mkFile({ id: "d", name: "show_303_dub.vtt", type: "vtt" }),
      mkFile({ id: "e", name: "show_303_voice.vtt", type: "vtt" }),
    ])).toEqual({
      a: "Season 3 · Episode 2", b: "Season 3 · Episode 2 (1)",
      c: "Season 3 · Episode 3 · Dub", d: "Season 3 · Episode 3 · Dub (1)", e: "Season 3 · Episode 3 · Dub (2)",
    })
  })

  it("never offers a name another file already has", () => {
    expect(names([
      mkFile({ id: "kept", name: "Season 4 · Episode 1 · Dub", type: "vtt" }),
      mkFile({ id: "a", name: "show_401_audio.vtt", type: "vtt" }),
      mkFile({ id: "b", name: "show_401.vtt", type: "vtt" }),
    ])).toEqual({ a: "Season 4 · Episode 1 · Dub (1)", b: "Season 4 · Episode 1 · Subtitles" })
  })

  it("a name that says both, or neither beside another plain one, is not guessed", () => {
    expect(names([
      mkFile({ id: "a", name: "show_501_audio_subs.vtt", type: "vtt" }),
      mkFile({ id: "b", name: "show_501.vtt", type: "vtt" }),
    ])).toEqual({ a: "Season 5 · Episode 1", b: "Season 5 · Episode 1 (1)" })
  })
})

describe("freeName", () => {
  it("keeps a free name and numbers a taken one past every taken number", () => {
    expect(freeName("Episode 207", new Set(["Other"]))).toBe("Episode 207")
    expect(freeName("Episode 207", new Set(["Episode 207"]))).toBe("Episode 207 (1)")
    expect(freeName("Episode 207", new Set(["Episode 207", "Episode 207 (1)"]))).toBe("Episode 207 (2)")
  })
})
