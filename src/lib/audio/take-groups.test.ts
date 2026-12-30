import { describe, expect, it } from "vitest"
import type { AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"
import { groupSelection, groupTakesByTrack, listedTakeCount, originalRecordingId, pieceNameIn, pieceNames, piecesOf, playingTakeId, splitTakeName, takeBaseLabel, takeDisplayName, takeRows, wholeTakeRenames } from "./take-groups"

const att = (audioId: string, slot: string, over: Partial<AudioAttachmentOut> = {}): AudioAttachmentOut => ({
  audioId, url: `frontier-audio://${audioId}`, slot, mimeType: null, voiceId: null, referenceAudioId: null,
  durationMs: 1000, trimStartMs: null, trimEndMs: null, ...over,
} as AudioAttachmentOut)

const tracks = [{ id: "target-audio", name: "Target audio" }, { id: "trk-2", name: "Track 2" }]

describe("groupTakesByTrack", () => {
  it("keeps recordings and generated voices together on the default track, added tracks apart", () => {
    const groups = groupTakesByTrack({
      "audio-c1-b.wav": att("audio-c1-b.wav", "generatedVoice", { voiceId: "v1" }),
      "audio-c1-a.wav": att("audio-c1-a.wav", "recording"),
      "audio-c1-c.wav": att("audio-c1-c.wav", "trk-2"),
    }, "f1", tracks)
    expect(groups.map((g) => [g.trackId, g.name, g.takes.map((t) => t.audioId)])).toEqual([
      ["target-audio", "Target audio", ["audio-c1-a.wav", "audio-c1-b.wav"]],
      ["trk-2", "Track 2", ["audio-c1-c.wav"]],
    ])
  })

  it("leaves out the imported source clip and removed takes, and keeps a track it cannot name", () => {
    const groups = groupTakesByTrack({
      "audio-f1-src.wav": att("audio-f1-src.wav", "recording"),
      "audio-c1-gone.wav": { ...att("audio-c1-gone.wav", "recording"), isDeleted: true } as AudioAttachmentOut,
      "audio-c1-x.wav": att("audio-c1-x.wav", "trk-new"),
    }, "f1", tracks)
    expect(groups).toEqual([{ trackId: "trk-new", name: "", takes: [att("audio-c1-x.wav", "trk-new")] }])
  })
})

// AQU-2266: with no place stated (an older server) the listed order is all
// there is, and Join stores what this lists.
it("a LangQuest version's cards stay in the order they are listed, not by id", () => {
  const cards = ["lq-c1-t-zz", "lq-c1-t-mm", "lq-c1-t-aa"].map((id, i) => att(id, "recording", i > 0 ? { pieceOf: "lq-c1-t-zz" } : {}))
  const all = [att("audio-c1-b.wav", "recording"), ...cards, att("audio-c1-a.wav", "recording")]
  const [{ takes }] = groupTakesByTrack(Object.fromEntries(all.map((a) => [a.audioId, a])), "f1", tracks)
  expect(takes.map((a) => a.audioId)).toEqual(["audio-c1-a.wav", "audio-c1-b.wav", ...cards.map((a) => a.audioId)])
  expect(piecesOf(takes, "lq-c1-t-zz")).toEqual(cards)
})

describe("which take plays", () => {
  const group = groupTakesByTrack({
    "audio-c1-rec.wav": att("audio-c1-rec.wav", "recording"),
    "audio-c1-gen.wav": att("audio-c1-gen.wav", "generatedVoice", { voiceId: "v1" }),
  }, "f1", tracks)[0]

  it("is the recording while one holds the recording slot", () => {
    const entry = { selectedAudioId: "audio-c1-rec.wav", selectedGeneratedVoiceAudioId: "audio-c1-gen.wav" }
    expect(playingTakeId(group, entry)).toBe("audio-c1-rec.wav")
  })

  it("is the generated voice when the recording slot is empty or holds the source clip", () => {
    expect(playingTakeId(group, { selectedAudioId: null, selectedGeneratedVoiceAudioId: "audio-c1-gen.wav" })).toBe("audio-c1-gen.wav")
    expect(playingTakeId(group, { selectedAudioId: "audio-f1-src.wav", selectedGeneratedVoiceAudioId: "audio-c1-gen.wav" })).toBe("audio-c1-gen.wav")
  })

  it("is nothing when nothing of the group is selected", () => {
    expect(playingTakeId(group, { selectedAudioId: "audio-f1-src.wav", selectedGeneratedVoiceAudioId: null })).toBeNull()
  })

  it("reads an added track's own slot", () => {
    const entry = { selectedBySlot: { "trk-2": "audio-c1-t2.wav" }, selectedAudioId: null, selectedGeneratedVoiceAudioId: null }
    expect(groupSelection(entry, "trk-2")).toBe("audio-c1-t2.wav")
    const g2 = { trackId: "trk-2", name: "Track 2", takes: [att("audio-c1-t2.wav", "trk-2")] }
    expect(playingTakeId(g2, entry)).toBe("audio-c1-t2.wav")
  })
})

// AQU-1767 (Sam, 2026-10-14): a split take is one take made of pieces.
describe("takeRows / piecesOf", () => {
  const takes = [
    att("t2", "recording", { label: "Take 2" }),
    att("p1b", "recording", { pieceOf: "t1", trimStartMs: 1500, label: "Take 1 · 2" }),
    att("t1", "recording", { trimEndMs: 1500, label: "Take 1 · 1" }),
    { ...att("p1c", "recording", { pieceOf: "t1", trimStartMs: 3000 }), isDeleted: true } as AudioAttachmentOut,
  ]

  it("lists each split take once, its live pieces in clip order", () => {
    expect(takeRows(takes).map((r) => [r.group, r.pieces.map((p) => p.audioId)])).toEqual([
      ["t2", ["t2"]],
      ["t1", ["t1", "p1b"]],
    ])
  })

  it("answers any piece with its whole take, and a take never split with itself", () => {
    expect(piecesOf(takes, "p1b").map((p) => p.audioId)).toEqual(["t1", "p1b"])
    expect(piecesOf(takes, "t1").map((p) => p.audioId)).toEqual(["t1", "p1b"])
    expect(piecesOf(takes, "t2").map((p) => p.audioId)).toEqual(["t2"])
    expect(piecesOf(takes, "nope")).toEqual([])
  })

  it("names a split take by its pieces' shared name", () => {
    expect(takeBaseLabel("Take 1 · 2")).toBe("Take 1")
    expect(takeBaseLabel("Hero line")).toBe("Hero line")
    expect(takeBaseLabel(null)).toBeNull()
  })
})

// AQU-1767 (Sam, 2026-10-15): piece numbers are worked out, not stored.
describe("pieceNames", () => {
  const att = (audioId: string, over: Record<string, unknown>) => ({ audioId, url: "", slot: "recording", ...over }) as unknown as AudioAttachmentOut
  it("numbers a split take's pieces by where they sit, whatever each stored", () => {
    const names = pieceNames([
      att("a", { label: "Take 2 · 9" }),
      att("c", { label: "Take 2 · 2", pieceOf: "a", trimStartMs: 3000 }),
      att("b", { label: "Take 2 · 3", pieceOf: "a", trimStartMs: 2000 }),
      att("x", { label: "Take 1" }),
    ])
    expect(names.get("a")).toBe("Take 2 · 1")
    expect(names.get("b")).toBe("Take 2 · 2")
    expect(names.get("c")).toBe("Take 2 · 3")
    expect(names.get("x")).toBe("Take 1")
  })
  it("renumbers at once when a piece goes", () => {
    const names = pieceNames([
      att("a", { label: "Take 2 · 1" }),
      att("b", { label: "Take 2 · 2", pieceOf: "a", trimStartMs: 2000, isDeleted: true }),
      att("c", { label: "Take 2 · 3", pieceOf: "a", trimStartMs: 3000 }),
    ])
    expect(names.get("c")).toBe("Take 2 · 2")
  })
  // Decision 7: each piece has its own name.
  it("keeps a piece renamed on its own by that name, its siblings numbered around it", () => {
    const names = pieceNames([
      att("a", { label: "Take 2 · 1" }),
      att("b", { label: "Chorus", pieceOf: "a", trimStartMs: 2000 }),
      att("c", { label: "Take 2 · 3", pieceOf: "a", trimStartMs: 3000 }),
    ])
    expect([names.get("a"), names.get("b"), names.get("c")]).toEqual(["Take 2 · 1", "Chorus", "Take 2 · 3"])
  })
  it("keeps the take's name when its first piece is the one renamed", () => {
    const takes = [
      att("a", { label: "Intro" }),
      att("b", { label: "Take 2 · 2", pieceOf: "a", trimStartMs: 2000 }),
      att("c", { label: "Take 2 · 3", pieceOf: "a", trimStartMs: 3000 }),
    ]
    const names = pieceNames(takes)
    expect([names.get("a"), names.get("b"), names.get("c")]).toEqual(["Intro", "Take 2 · 2", "Take 2 · 3"])
    expect(splitTakeName(takes)).toBe("Take 2")
  })
})

describe("splitTakeName", () => {
  it("is the name the numbered pieces share, most of them first, then the earliest", () => {
    expect(splitTakeName([{ label: "Take 3 · 1" }, { label: "Take 3 · 2" }])).toBe("Take 3")
    expect(splitTakeName([{ label: "Verse · 4" }, { label: "Take 3 · 2" }, { label: "Take 3 · 3" }])).toBe("Take 3")
    expect(splitTakeName([{ label: "Take 3 · 1" }, { label: "Verse · 4" }])).toBe("Take 3")
  })
  it("is null when no piece carries a numbered name", () => {
    expect(splitTakeName([{ label: "Intro" }, { label: null }])).toBeNull()
  })
})

describe("pieceNameIn", () => {
  const attachments = {
    a: { label: "Take 2 · 1", trimEndMs: 2000 },
    b: { label: "Take 2 · 5", pieceOf: "a", trimStartMs: 2000 },
    x: { label: "Take 1" },
  }
  it("reads the name a take or piece is shown by off a cell's attachments", () => {
    expect(pieceNameIn(attachments, "b")).toBe("Take 2 · 2")
    expect(pieceNameIn(attachments, "x")).toBe("Take 1")
    expect(pieceNameIn(attachments, "gone")).toBeNull()
  })
})

describe("wholeTakeRenames", () => {
  it("renames every piece of a take whose pieces all go by its name, numbered by where each sits", () => {
    expect(wholeTakeRenames([{ audioId: "a", label: "Take 2 · 1" }, { audioId: "b", label: "Take 2 · 7" }], "Hello")).toEqual([
      { audioId: "a", label: "Hello · 1", labelBefore: "Take 2 · 1" },
      { audioId: "b", label: "Hello · 2", labelBefore: "Take 2 · 7" },
    ])
  })
  it("leaves a piece renamed on its own alone", () => {
    expect(wholeTakeRenames([
      { audioId: "a", label: "Take 2 · 1" },
      { audioId: "b", label: "Chorus" },
      { audioId: "c", label: "Take 2 · 3" },
    ], "Hello").map((r) => [r.audioId, r.label])).toEqual([["a", "Hello · 1"], ["c", "Hello · 3"]])
  })
  it("renames them all when every piece has a name of its own", () => {
    expect(wholeTakeRenames([{ audioId: "a", label: "Intro" }, { audioId: "b", label: "Chorus" }], "Hello").map((r) => r.label))
      .toEqual(["Hello · 1", "Hello · 2"])
  })
})

describe("originalRecordingId", () => {
  it("traces a piece to the take it was cut from, and a cleaned copy to what it was cleaned from", () => {
    const takes = {
      "audio-c1-1.wav": {},
      "audio-c1-2.wav": { pieceOf: "audio-c1-1.wav" },
      "dn-audio-c1-1.wav": { referenceAudioId: "audio-c1-1.wav" },
      "dn-audio-c1-9.wav": { pieceOf: "dn-audio-c1-1.wav", referenceAudioId: "audio-c1-2.wav" },
    }
    expect(originalRecordingId(takes, "audio-c1-2.wav")).toBe("audio-c1-1.wav")
    expect(originalRecordingId(takes, "dn-audio-c1-9.wav")).toBe("audio-c1-1.wav")
    expect(originalRecordingId(takes, "dn-audio-c1-1.wav")).toBe("audio-c1-1.wav")
  })
  it("stops at a cleaned copy whose original is gone", () => {
    expect(originalRecordingId({ "dn-audio-c1-1.wav": { referenceAudioId: "audio-c1-1.wav" } }, "dn-audio-c1-1.wav")).toBe("dn-audio-c1-1.wav")
  })
})

// AQU-981 (Sam, Oct 29): a take split into pieces is one take. The recorder's
// "Takes 5" counted a split take once per piece, while its list showed 4.
describe("listedTakeCount", () => {
  it("counts takes as the list shows them: a split take once, on every track", () => {
    const groups = groupTakesByTrack({
      "audio-c1-1.wav": att("audio-c1-1.wav", "recording", { label: "Take 1" }),
      "audio-c1-2.wav": att("audio-c1-2.wav", "recording", { label: "Take 2 · 1", trimEndMs: 400 }),
      "audio-c1-3.wav": att("audio-c1-3.wav", "recording", { label: "Take 2 · 2", trimStartMs: 400, pieceOf: "audio-c1-2.wav" }),
      "audio-c1-4.wav": att("audio-c1-4.wav", "recording", { label: "Take 3" }),
      "audio-c1-5.wav": att("audio-c1-5.wav", "trk-2", { label: "Take 1" }),
    }, "f1", tracks)
    expect(listedTakeCount(groups)).toBe(4)
  })
})

// AQU-3025: "Take 3" is stored in English because the next number is read back
// from it, so it has to be translated where it is shown.
describe("takeDisplayName", () => {
  const t = (key: string, vars?: Record<string, unknown>) => `${key}:${Object.values(vars ?? {}).join("/")}`

  it("translates the app's own numbered names and leaves a person's name alone", () => {
    expect(takeDisplayName("Take 3", t)).toBe("audio.takesStrip.numberedTake:3")
    expect(takeDisplayName("Take 3 · 2", t)).toBe("audio.takesStrip.numberedTakePiece:3/2")
    expect(takeDisplayName("Take 3 whispered", t)).toBe("Take 3 whispered")
    expect(takeDisplayName(null, t)).toBeNull()
  })
})
