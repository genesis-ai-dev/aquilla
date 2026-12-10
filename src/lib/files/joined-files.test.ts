import { describe, expect, it } from "vitest"

import { joinedFileSets, joinedGroupName, orderWithJoinedGroups } from "./joined-files"

const file = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, ...extra })

describe("joined files in the files list (question 280)", () => {
  const harbor = file("h", "Harbor episode 3.vtt")
  const keeper = file("k", "Keeper.vtt")
  const genesis = file("g", "Genesis 1")
  const cues = file("c", "Keeper cues.vtt", { references: ["k"] })

  it("joins a file and the file it refers to, and nothing else", () => {
    expect(joinedFileSets([harbor, keeper, genesis, cues])).toEqual([["k", "c"]])
  })

  it("joins an older Subtitles file and its Dub", () => {
    const subs = file("s", "207 · Subtitles")
    const dub = file("d", "207 · Dub", { role: "audio-cues", anchorFileId: "s" })
    expect(joinedFileSets([dub, harbor, subs])).toEqual([["d", "s"]])
  })

  it("draws a joined set together where its first member sits, the rest in place", () => {
    const list = [genesis, harbor, keeper, file("z", "Zebra"), cues]
    const { files, groups } = orderWithJoinedGroups(list, joinedFileSets(list))
    expect(files.map((f) => f.id)).toEqual(["g", "h", "k", "c", "z"])
    expect(groups.get("c")).toEqual({ key: "k", fileIds: ["k", "c"] })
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
})
