import { afterEach, describe, expect, it } from "vitest"
import {
  FOOTNOTE_MARKER_STYLE_STORAGE_PREFIX,
  readFootnoteMarkerStylePreference,
  resolveDefaultFootnoteMarkerStyle,
  writeFootnoteMarkerStylePreference,
  type ResolveDefaultFootnoteMarkerStyleInput,
} from "./marker-style-pref"
import type { FootnoteMarkerStyle } from "./types"

const BASE_INPUT: ResolveDefaultFootnoteMarkerStyleInput = {
  savedPreference: null,
  cellLetterCount: 0,
  cellNumericCount: 0,
  chapterLetterOffset: 0,
  chapterNumericOffset: 0,
  fileTargetFootnoteStyle: null,
}

describe("footnote marker style preference", () => {
  afterEach(() => {
    localStorage.clear()
  })

  it("persists and reads per-project style preference, ignoring invalid values", () => {
    expect(readFootnoteMarkerStylePreference("proj-a")).toBeNull()

    writeFootnoteMarkerStylePreference("proj-a", "lettered")
    expect(readFootnoteMarkerStylePreference("proj-a")).toBe("lettered")
    expect(readFootnoteMarkerStylePreference("proj-b")).toBeNull()

    writeFootnoteMarkerStylePreference("proj-a", "numbered")
    expect(readFootnoteMarkerStylePreference("proj-a")).toBe("numbered")

    localStorage.setItem(`${FOOTNOTE_MARKER_STYLE_STORAGE_PREFIX}proj-a`, "bogus")
    expect(readFootnoteMarkerStylePreference("proj-a")).toBeNull()
  })

  it.each<{
    name: string
    input: Partial<ResolveDefaultFootnoteMarkerStyleInput>
    expected: FootnoteMarkerStyle
  }>([
    {
      name: "defaults to numbered when file and preference are empty",
      input: {},
      expected: "numbered",
    },
    {
      name: "explicitStyle overrides savedPreference and file style",
      input: { explicitStyle: "lettered", savedPreference: "numbered", fileTargetFootnoteStyle: "numbered" },
      expected: "lettered",
    },
    {
      name: "explicitCaller infers style and overrides savedPreference",
      input: { explicitCaller: "b", savedPreference: "numbered" },
      expected: "lettered",
    },
    {
      name: "savedPreference preserves lettered across a new chapter with zero offsets",
      input: { savedPreference: "lettered" },
      expected: "lettered",
    },
    {
      name: "savedPreference preserves explicit numbered choice even when chapter has lettered notes",
      input: { savedPreference: "numbered", cellLetterCount: 1, chapterLetterOffset: 1, fileTargetFootnoteStyle: "lettered" },
      expected: "numbered",
    },
    {
      name: "fresh session falls back to fileTargetFootnoteStyle in a new chapter",
      input: { fileTargetFootnoteStyle: "lettered" },
      expected: "lettered",
    },
    {
      name: "fresh session prefers chapter lettered style over file numbered style",
      input: { chapterLetterOffset: 1, fileTargetFootnoteStyle: "numbered" },
      expected: "lettered",
    },
    {
      name: "fresh session prefers chapter numbered style over file lettered style",
      input: { chapterNumericOffset: 2, fileTargetFootnoteStyle: "lettered" },
      expected: "numbered",
    },
  ])("resolveDefaultFootnoteMarkerStyle: $name", ({ input, expected }) => {
    expect(resolveDefaultFootnoteMarkerStyle({ ...BASE_INPUT, ...input })).toBe(expected)
  })
})
