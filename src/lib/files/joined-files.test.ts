import { describe, expect, it } from "vitest"

import { drawnFiles, joinedFileSets, joinedGroupName, orderWithJoinedGroups, slotInFullList } from "./joined-files"

const file = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, ...extra })

describe("joined files in the files list (question 280)", () => {
  const harbor = file("h", "Harbor episode 3.vtt")
  const keeper = file("k", "Keeper.vtt")
  const genesis = file("g", "Genesis 1")
  const cues = file("c", "Keeper cues.vtt", { references: ["k"] })

  it("joins a file and the file it refers to, and nothing else", () => {
    expect(joinedFileSets([harbor, keeper, genesis, cues])).toEqual([["k", "c"]])
  })

  it("joins an older Subtitles file and its Dub by their references, not by the anchor (one source with the cards)", () => {
    const subs = file("s", "207 · Subtitles")
    const dub = file("d", "207 · Dub", { role: "audio-cues", anchorFileId: "s" })
    // Anchored only: the reference cards would be empty, so no group.
    expect(joinedFileSets([dub, harbor, subs])).toEqual([])
    // Converted (references both ways): a group, and the cards show it.
    const converted = { ...dub, references: ["s"] }
    expect(joinedFileSets([converted, harbor, { ...subs, references: ["d"] }])).toEqual([["d", "s"]])
  })

  it("draws a joined set together where its first member sits, the rest in place", () => {
    const list = [genesis, harbor, keeper, file("z", "Zebra"), cues]
    const { files, groups } = orderWithJoinedGroups(list, joinedFileSets(list))
    expect(files.map((f) => f.id)).toEqual(["g", "h", "k", "c", "z"])
    // Keyed by its members (sorted), drawn from its first.
    expect(groups.get("c")).toEqual({ key: "c|k", fileIds: ["k", "c"] })
    expect(groups.has("h")).toBe(false)
  })

  it("leaves the list as it is when nothing is joined", () => {
    const list = [genesis, harbor]
    expect(orderWithJoinedGroups(list, []).files).toBe(list)
  })

  it("names the group by the words its files start with", () => {
    expect(joinedGroupName(["Keeper.vtt", "Keeper cues.vtt"])).toBe("Keeper")
    expect(joinedGroupName(["207 · Subtitles", "207 · Dub"])).toBe("207")
    expect(joinedGroupName(["Keeper cues.vtt", "Keeper cast.vtt"])).toBe("Keeper")
    expect(joinedGroupName(["Alpha.vtt", "Beta.vtt"])).toBe("Alpha")
  })

  it("draws a folded group as its first row, and counts a drawn slot in the whole list", () => {
    const list = [genesis, keeper, cues, harbor]
    const { files, groups } = orderWithJoinedGroups(list, joinedFileSets(list))
    const folded = drawnFiles(files, groups, () => true)
    expect(folded.map((f) => f.id)).toEqual(["g", "k", "h"])
    expect(drawnFiles(files, groups, () => false)).toEqual(files)
    // Without Genesis: drawn [k, h], whole [k, c, h]. Slot 1 (before h) is
    // after the hidden member; slot 2 is the end.
    const rest = files.filter((f) => f.id !== "g")
    const drawn = folded.filter((f) => f.id !== "g")
    expect(slotInFullList(rest, drawn, 1)).toBe(2)
    expect(slotInFullList(rest, drawn, 2)).toBe(3)
    expect(slotInFullList(rest, drawn, 0)).toBe(0)
  })
})
