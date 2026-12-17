// @vitest-environment node
import { describe, it, expect } from "vitest"
import type { CodexNotebookFile } from "../../src/lib/codex-editor/types"
import {
  couldRepairFile,
  decideFileRepair,
  decideLaneRepair,
  laneIsBlank,
  type LaneRow,
  type MigratedFileRow,
  type PersonTouched,
} from "./repair-codex-migration"

const STEM = "subcue_source-0000aaaa-1111-2222-3333-444455556666"
const FILM = "https://films.example.org/ep-01.mp4"
const nobody: PersonTouched = { renamed: new Set(), filmSet: new Set() }

const row = (over: Partial<MigratedFileRow> = {}): MigratedFileRow => ({
  id: "f1",
  name: STEM,
  kind: "vtt",
  meta: JSON.stringify({ legacyCodex: { importerType: "subtitles", videoUrl: FILM } }),
  ...over,
})
const notebook = (metadata: Partial<CodexNotebookFile["metadata"]>): CodexNotebookFile => ({
  metadata: { id: "n", originalName: STEM, ...metadata },
  cells: [{ kind: 2, languageId: "html", value: "<p>x</p>", metadata: { id: "c1", type: "text" } }],
})

describe("decideFileRepair", () => {
  it("renames a file still called by its stem and gives it its Codex film", () => {
    const d = decideFileRepair(row(), STEM, {
      target: notebook({ fileDisplayName: "Harbour · Episode 1" }),
      source: notebook({ fileDisplayName: "Source name" }),
    }, nobody)
    expect(d).toEqual({ rename: { from: STEM, to: "Harbour · Episode 1" }, film: FILM })
  })

  it("takes the source's display name when the target has none", () => {
    const d = decideFileRepair(row({ meta: null, kind: "codex" }), STEM, {
      target: notebook({}),
      source: notebook({ fileDisplayName: "Episode 2" }),
    }, nobody)
    expect(d).toEqual({ rename: { from: STEM, to: "Episode 2" } })
  })

  it("never renames a file a person renamed, even back to the stem", () => {
    const pair = { target: notebook({ fileDisplayName: "Episode 1" }) }
    expect(decideFileRepair(row({ name: "My episode" }), STEM, pair, nobody).rename).toBeUndefined()
    const renamedBack = { renamed: new Set(["f1"]), filmSet: new Set<string>() }
    expect(decideFileRepair(row(), STEM, pair, renamedBack).rename).toBeUndefined()
  })

  it("leaves the name alone when Codex shows no display name", () => {
    expect(decideFileRepair(row({ meta: "{}" }), STEM, { target: notebook({}) }, nobody)).toEqual({})
  })

  it("never replaces or restores a film a person set or cleared", () => {
    const linked = row({ meta: JSON.stringify({ coreMediaUrl: "https://mine.example/x.mp4", legacyCodex: { videoUrl: FILM } }) })
    expect(decideFileRepair(linked, STEM, undefined, nobody).film).toBeUndefined()
    const cleared = { renamed: new Set<string>(), filmSet: new Set(["f1"]) }
    expect(decideFileRepair(row(), STEM, undefined, cleared).film).toBeUndefined()
  })

  it("applies the migration's playable-link rule", () => {
    const withUrl = (videoUrl: string, kind = "vtt") =>
      decideFileRepair(row({ name: "named", kind, meta: JSON.stringify({ legacyCodex: { videoUrl } }) }), STEM, undefined, nobody).film
    expect(withUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBeUndefined()
    expect(withUrl(".project/attachments/files/ep.mp4")).toBeUndefined()
    expect(withUrl(FILM, "usfm")).toBeUndefined()
    expect(withUrl(FILM, "srt")).toBe(FILM)
  })

  it("reads the film from the notebook for a row that recorded no legacyCodex, typing it as the migration would", () => {
    const d = decideFileRepair(row({ name: "named", kind: "codex", meta: "{}" }), STEM, {
      source: notebook({ importerType: "subtitles", originalFileName: "ep.srt", videoUrl: FILM }),
    }, nobody)
    expect(d).toEqual({ film: FILM })
  })
})

describe("couldRepairFile", () => {
  it("says which fields are still open", () => {
    expect(couldRepairFile(row(), STEM, nobody)).toEqual({ name: true, film: true })
    expect(couldRepairFile(row({ name: "x", meta: '{"coreMediaUrl":"u"}' }), STEM, nobody)).toEqual({ name: false, film: false })
  })
})

const lane = (over: Partial<LaneRow>): LaneRow => ({ id: "l", role: "target", language: "", name: null, legacy_tag: "", ...over })
const LANGS = { source: "English", target: "French" }

describe("decideLaneRepair", () => {
  it("fills a blank source lane and a blank default target lane", () => {
    const r = decideLaneRepair([lane({ id: "s", role: "source", legacy_tag: null }), lane({ id: "t" })], LANGS)
    expect(r.asks).toEqual([
      { role: "source", language: "English" },
      { role: "target", language: "French", legacyTag: "" },
    ])
    expect(r.changes.map((c) => `${c.lane}:${c.action}`)).toEqual(["source:fill", "default target:fill"])
  })

  it("treats a placeholder name as blank but a person's name as set", () => {
    expect(laneIsBlank(lane({ name: "Untitled lane" }))).toBe(true)
    expect(laneIsBlank(lane({ role: "source", name: "Source" }))).toBe(true)
    expect(laneIsBlank(lane({ name: "Team B draft" }))).toBe(false)
    expect(laneIsBlank(lane({ language: "Spanish" }))).toBe(false)
    // Only what the lane upsert would fill counts: whitespace is kept by it.
    expect(laneIsBlank(lane({ role: "source", language: "  " }))).toBe(false)
    expect(laneIsBlank(lane({ id: "ab12cd34", language: "ab12cd34" }))).toBe(true)
  })

  it("never overwrites a language a person typed", () => {
    const r = decideLaneRepair([
      lane({ id: "s", role: "source", language: "Greek", legacy_tag: null }),
      lane({ id: "t", language: "Québécois" }),
    ], LANGS)
    expect(r).toEqual({ asks: [], changes: [], notes: [] })
  })

  it("creates the default lane only when the project has no target lane at all", () => {
    const none = decideLaneRepair([lane({ id: "s", role: "source", language: "English", legacy_tag: null })], LANGS)
    expect(none.changes).toEqual([{ lane: "default target", action: "create", language: "French" }])
    const other = decideLaneRepair([lane({ id: "t2", language: "German", legacy_tag: "German" })], { target: "French" })
    expect(other.asks).toEqual([])
    expect(other.notes[0]).toMatch(/no default lane/)
  })

  it("does not give the default lane a name another lane already shows", () => {
    const r = decideLaneRepair([lane({ id: "t" }), lane({ id: "t2", language: "french", legacy_tag: "french" })], { target: "French" })
    expect(r.asks).toEqual([])
    expect(r.notes[0]).toMatch(/already called that/)
  })

  it("does nothing when Codex records no languages", () => {
    expect(decideLaneRepair([lane({ id: "t" })], undefined)).toEqual({ asks: [], changes: [], notes: [] })
  })
})
