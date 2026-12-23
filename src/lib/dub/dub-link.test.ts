// COMEANDSEE slice 1 (board 77): the Subtitles → Dub link marks, and the Dub's
// borrowed folder and film. File shapes follow episode 207.
import { describe, expect, it } from "vitest"

import { isHiddenTimelineFile, isListedFile, type FileReference } from "@/lib/parsers/types"
import { buildFileLinks, dubFileName, filmOwnerId, filmStoredUnder, formatFilmLength, lineUpCandidates, newestDubBySubtitles, withDubDefaults } from "./dub-link"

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
  it("lists an audio cue file only once it has references (an older Dub, converted); the Import Source cues companion stays hidden", () => {
    expect(isListedFile(dub)).toBe(false) // the unlisted companion: its file draws its lines and takes
    expect(isListedFile({ ...dub, references: ["0193-sub"] })).toBe(true)
    expect(isHiddenTimelineFile(dub)).toBe(true) // org-level surfaces are unchanged
    expect(isListedFile(file({ role: "timeline-content" }))).toBe(false)
    expect(isListedFile(file({ role: "extension-data" }))).toBe(false)
    expect(isListedFile(subtitles)).toBe(true)
  })
})

describe("buildFileLinks", () => {
  it("marks a converted episode (references): the Dub ← and the Subtitles file →, each naming the other", () => {
    const links = buildFileLinks([other, subtitles, { ...dub, references: ["0193-sub"] }])
    expect(links.get("0193-sub")).toEqual({ direction: "to", otherName: "207 · Dub" })
    expect(links.get("0194-dub")).toEqual({ direction: "from", otherName: "207 · Subtitles" })
    expect(links.has("0190-206")).toBe(false)
  })

  it("draws no mark for an anchor alone: the mark opens the reference cards, and there are none", () => {
    expect(buildFileLinks([other, subtitles, dub]).size).toBe(0)
  })

  it("names the newest Dub when a failed replace left two (the workspace's rule)", () => {
    const older = { ...dub, id: "0194-aaa", name: "207 · audio cues" }
    const newer = { ...dub, id: "0195-bbb", name: "207 · Dub" }
    expect(newestDubBySubtitles([older, newer, subtitles]).get("0193-sub")?.id).toBe("0195-bbb")
  })

  it("draws no mark when the other file is not in the list", () => {
    expect(buildFileLinks([dub]).size).toBe(0)
  })
})

describe("withDubDefaults", () => {
  it("files a Dub like any file: no borrowed folder", () => {
    const [, shown] = withDubDefaults([subtitles, dub])
    expect(shown.corpusMarker).toBe(dub.corpusMarker)
  })

  it("plays its Subtitles file's film: one film per episode (slice 2)", () => {
    const [, shown] = withDubDefaults([subtitles, dub])
    expect(shown.coreMediaUrl).toBe("https://cdn.example/207/master.m3u8")
  })

  it("shows the Subtitles file's film even over a film stored on the Dub, and none when it has none", () => {
    const stray = { ...dub, coreMediaUrl: "https://cdn.example/other.m3u8" }
    expect(withDubDefaults([subtitles, stray])[1].coreMediaUrl).toBe("https://cdn.example/207/master.m3u8")
    const bare = { ...subtitles, coreMediaUrl: undefined }
    expect(withDubDefaults([bare, stray])[1].coreMediaUrl).toBeNull()
  })

  it("keeps the Dub's own folder", () => {
    const own = { ...dub, corpusMarker: "Dubs", coreMediaUrl: subtitles.coreMediaUrl }
    expect(withDubDefaults([subtitles, { ...own, corpusMarker: undefined }])[1].corpusMarker).toBeUndefined()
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

describe("filmOwnerId", () => {
  it("sends a Dub's film controls to its Subtitles file, so a film is never stored on a Dub", () => {
    expect(filmOwnerId("0194-dub", [subtitles, dub])).toBe("0193-sub")
    expect(filmOwnerId("0193-sub", [subtitles, dub])).toBe("0193-sub")
  })

  it("keeps a Dub whose Subtitles file is gone on itself", () => {
    expect(filmOwnerId("0194-dub", [dub])).toBe("0194-dub")
  })
})

describe("filmStoredUnder", () => {
  // An episode import uploads the film once, under the Subtitles file, and
  // links both files to that one address.
  const stored = "frontier-audio://audio-0201-sub-1765000000000-abc123def.mp4"
  const subs = { id: "0201-sub", coreMediaUrl: stored }
  const own = { id: "0202-dub", coreMediaUrl: stored }

  it("fetches a film linked on two files from the file it is stored under", () => {
    expect(filmStoredUnder("0202-dub", [subs, own])).toBe("0201-sub")
    expect(filmStoredUnder("0201-sub", [subs, own])).toBe("0201-sub")
  })

  it("fetches a stream, or a film stored under no other file here, from the file itself", () => {
    const stream = { ...own, coreMediaUrl: "https://example.org/207/master.m3u8" }
    expect(filmStoredUnder("0202-dub", [subs, stream])).toBe("0202-dub")
    expect(filmStoredUnder("0202-dub", [own])).toBe("0202-dub")
  })
})

describe("lineUpCandidates", () => {
  it("offers every other file from any file: its references first, then the same film, then the rest", () => {
    const sameFilm = file({ id: "0195-alt", name: "207 · Subtitles (alt)", coreMediaUrl: subtitles.coreMediaUrl })
    const open = file({ id: "0197-script", name: "207 · Script", coreMediaUrl: subtitles.coreMediaUrl, references: ["0190-206"] })
    const list = lineUpCandidates(open, [subtitles, other, open, sameFilm])
    expect(list.map((c) => [c.id, c.referenced, c.sameFilm])).toEqual([
      ["0190-206", true, false],
      ["0193-sub", false, true],
      ["0195-alt", false, true],
    ])
  })

  it("never offers a hidden companion or the file itself", () => {
    const track = file({ id: "0196-track", role: "timeline-content" })
    expect(lineUpCandidates(dub, [subtitles, dub, track]).map((c) => c.id)).toEqual(["0193-sub"])
  })
})

describe("formatFilmLength", () => {
  it("says 42:06 for episode 207, and hours when there are any", () => {
    expect(formatFilmLength(2526)).toBe("42:06")
    expect(formatFilmLength(3723)).toBe("1:02:03")
  })
})
