// COMEANDSEE slice 1 (board 77): the Subtitles → Dub link marks, and the Dub's
// borrowed folder and film. File shapes follow episode 207.
import { describe, expect, it } from "vitest"

import { isHiddenTimelineFile, isListedFile, type FileReference } from "@/lib/parsers/types"
import { buildFileLinks, dubFileName, newestDubBySubtitles, withDubDefaults } from "./dub-link"

const file = (over: Partial<FileReference>): FileReference => ({
  id: "x",
  name: "x",
  type: "vtt",
  createdAt: "2026-11-30T00:00:00.000Z",
  cellCount: 0,
  ...over,
})

const subtitles = file({ id: "0193-sub", name: "207 · Subtitles", corpusMarker: "The Chosen · Season 2", coreMediaUrl: "https://cdn.example/207/master.m3u8" })
const dub = file({ id: "0194-dub", name: "207 · Dub", role: "audio-cues", anchorFileId: "0193-sub" })
const other = file({ id: "0190-206", name: "206 · Subtitles" })

describe("isListedFile", () => {
  it("lists the audio cue file (the Dub) while the other companions stay hidden", () => {
    expect(isListedFile(dub)).toBe(true)
    expect(isHiddenTimelineFile(dub)).toBe(true) // org-level surfaces are unchanged
    expect(isListedFile(file({ role: "timeline-content" }))).toBe(false)
    expect(isListedFile(file({ role: "extension-data" }))).toBe(false)
    expect(isListedFile(subtitles)).toBe(true)
  })
})

describe("buildFileLinks", () => {
  it("marks the Subtitles file → and the Dub ←, each naming the other", () => {
    const links = buildFileLinks([other, subtitles, dub])
    expect(links.get("0193-sub")).toEqual({ direction: "to", otherName: "207 · Dub" })
    expect(links.get("0194-dub")).toEqual({ direction: "from", otherName: "207 · Subtitles" })
    expect(links.has("0190-206")).toBe(false)
  })

  it("names the newest Dub when a failed replace left two (the workspace's rule)", () => {
    const older = { ...dub, id: "0194-aaa", name: "207 · audio cues" }
    const newer = { ...dub, id: "0195-bbb", name: "207 · Dub" }
    expect(newestDubBySubtitles([older, newer, subtitles]).get("0193-sub")?.id).toBe("0195-bbb")
    expect(buildFileLinks([subtitles, older, newer]).get("0193-sub")?.otherName).toBe("207 · Dub")
  })

  it("draws no mark when the other file is not in the list", () => {
    expect(buildFileLinks([dub]).size).toBe(0)
  })
})

describe("withDubDefaults", () => {
  it("puts a Dub with no folder of its own in its Subtitles file's", () => {
    const [, shown] = withDubDefaults([subtitles, dub])
    expect(shown.corpusMarker).toBe("The Chosen · Season 2")
  })

  it("never borrows the film: the film controls write what they read", () => {
    const [, shown] = withDubDefaults([subtitles, dub])
    expect(shown.coreMediaUrl).toBeUndefined()
  })

  it("keeps the Dub's own folder", () => {
    const own = { ...dub, corpusMarker: "Dubs" }
    const files = [subtitles, own]
    expect(withDubDefaults(files)).toBe(files)
  })

  it("returns the same array when there is nothing to fill", () => {
    const files = [other, subtitles]
    expect(withDubDefaults(files)).toBe(files)
  })
})

describe("dubFileName", () => {
  it("names a new Dub after its Subtitles file", () => {
    expect(dubFileName("The Chosen 207 - Reckoning")).toBe("The Chosen 207 - Reckoning · Dub")
  })
})
