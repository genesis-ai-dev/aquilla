// Media redesign, layout: which arrangement a file starts from, by its kind.

import { describe, expect, it } from "vitest"
import { isScriptureBook, mediaFileKind, startingLayout } from "./media-layout-start"

const kind = (over: Partial<Parameters<typeof mediaFileKind>[0]>) =>
  mediaFileKind({ hasVideo: false, isSubtitleFile: false, hasAudioCues: false, isScripture: false, ...over })

describe("mediaFileKind", () => {
  it("reads a film dubbed against audio cues as a dubbing file", () => {
    expect(kind({ hasVideo: true, hasAudioCues: true })).toBe("dub")
    // Even when its lines came from a subtitle import.
    expect(kind({ hasVideo: true, hasAudioCues: true, isSubtitleFile: true })).toBe("dub")
  })

  it("reads a film with subtitles as a subtitles file", () => {
    expect(kind({ hasVideo: true, isSubtitleFile: true })).toBe("subtitles")
  })

  it("reads a scripture book with no film as scripture", () => {
    expect(kind({ isScripture: true })).toBe("scripture")
    expect(kind({ isScripture: true, hasVideo: true })).toBe("plain")
  })

  it("leaves everything else on today's layout", () => {
    expect(kind({})).toBe("plain")
    expect(kind({ hasAudioCues: true })).toBe("plain")
  })
})

// AQU-2497 (review, Nov 9): a sermon VTT dragged into the sidebar folder
// "Series 1" opened as a scripture book (the timeline 460 px tall, and Reset
// layout's note said "scripture book"): the workspace also counted the file's
// corpusMarker, which is where the sidebar keeps its folder. What the file
// is decides, by the app's own Scripture-content check (`fileHasSections`).
describe("isScriptureBook", () => {
  it("is a scripture book for USFM, eBible, helloao and a Codex book", () => {
    for (const type of ["usfm", "ebible", "helloao", "codex"]) expect(isScriptureBook({ type })).toBe(true)
  })

  // AQU-2497 (review, Nov 9): the earlier fix read the type alone.
  it("is one for a spreadsheet or custom import whose lines carry verse addresses", () => {
    expect(isScriptureBook({ type: "xlsx", hasScriptureContent: true })).toBe(true)
    expect(isScriptureBook({ type: "custom", hasScriptureContent: true })).toBe(true)
    expect(isScriptureBook({ type: "xlsx" })).toBe(false)
  })

  it("is not, for any other file, whichever folder it sits in", () => {
    for (const type of ["vtt", "srt", "docx", "md", "audio", "source", "custom"]) {
      const inAFolder = { type, corpusMarker: "Series 1" }
      expect(isScriptureBook(inAFolder)).toBe(false)
    }
    // An ordinary IDML file, even in a folder named like a Biblica edition's.
    // (A Biblica Bible edition does count, by its import profile: that is the
    // partner's own test, src/partner-integrations/biblica/__tests__/scripture-book.test.ts.)
    const brochure = { type: "idml", corpusMarker: "Treasure Hunt Bible", importProfile: "builtin:idml-roundtrip" }
    expect(isScriptureBook(brochure)).toBe(false)
    expect(isScriptureBook({ type: "idml" })).toBe(false)
    expect(isScriptureBook(undefined)).toBe(false)
    expect(isScriptureBook(null)).toBe(false)
    expect(kind({ isScripture: isScriptureBook({ type: "vtt" }) })).toBe("plain")
    expect(kind({ isScripture: isScriptureBook({ type: "codex" }) })).toBe("scripture")
  })
})

describe("startingLayout", () => {
  // AQU-2343 (Sam, Nov 2): a file whose film shows starts with the timeline at
  // 45% of the media view and the film at 38% of the row below, whatever its kind.
  const film = { timelineHeight: "45%", videoWidth: "38%" }

  it("opens a dubbing file and a subtitles file with the film arrangement", () => {
    expect(startingLayout("dub")).toEqual(film)
    expect(startingLayout("subtitles")).toEqual(film)
  })

  it("opens any other file with a film the same way", () => {
    expect(startingLayout("plain", true)).toEqual(film)
    expect(startingLayout("scripture", true)).toEqual(film)
  })

  it("keeps a dubbing or subtitles file whose film is hidden (Follows recordings) on pixel sizes", () => {
    expect(startingLayout("subtitles", false)).toEqual({ timelineHeight: 304, videoWidth: 288 })
  })

  it("gives a scripture book's timeline the room", () => {
    expect(startingLayout("scripture").timelineHeight).toBe(460)
  })

  it("keeps today's sizes for every other file", () => {
    expect(startingLayout("plain")).toEqual({ timelineHeight: 304, videoWidth: 288 })
  })
})
