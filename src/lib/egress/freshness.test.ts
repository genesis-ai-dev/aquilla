// The freshness key is what lets an unchanged project skip a full re-export.
// It must move when the project's exportable content moves (commits bump
// lastEditAt; imports/deletes change the id set; renames change the name;
// validate/unvalidate moves approvedCount) and must NOT move when the server
// merely reorders its recency-sorted file list. Audio mutations move NO
// files-projection field at all — that's what computeAudioFreshness is for.

import { describe, expect, it } from "vitest"
import {
  combineFreshness,
  computeAudioFreshness,
  computeProjectFreshness,
  computeSettingsFreshness,
} from "./freshness"
import type { FileSummary } from "@/lib/sync/cells-read-types"
import type { FileAudioAttachmentsResponse } from "@/lib/sync/cell-audio-read-types"

const file = (over: Partial<FileSummary>): FileSummary => ({
  fileId: "f1",
  projectId: "p1",
  name: "GEN.SFM",
  fileType: "usfm",
  declaredSourceLanguage: "en",
  declaredTargetLanguage: "fr",
  cellCount: 10,
  approvedCount: 0,
  filledCount: 5,
  wordCount: 100,
  lastEditAt: 1111,
  ...over,
})

describe("computeProjectFreshness", () => {
  it("is order-insensitive — recency resorting is not a content change", async () => {
    const a = file({ fileId: "a", lastEditAt: 1 })
    const b = file({ fileId: "b", lastEditAt: 2 })
    expect(await computeProjectFreshness([a, b])).toBe(await computeProjectFreshness([b, a]))
  })

  it("changes when a file's lastEditAt moves (any cell commit)", async () => {
    const before = await computeProjectFreshness([file({ lastEditAt: 1111 })])
    const after = await computeProjectFreshness([file({ lastEditAt: 2222 })])
    expect(after).not.toBe(before)
  })

  it("changes when cellCount moves and when the file set changes", async () => {
    const base = await computeProjectFreshness([file({})])
    expect(await computeProjectFreshness([file({ cellCount: 11 })])).not.toBe(base)
    expect(await computeProjectFreshness([file({}), file({ fileId: "f2" })])).not.toBe(base)
    expect(await computeProjectFreshness([])).not.toBe(base)
  })

  it("changes on rename and on validate/unvalidate — neither moves lastEditAt", async () => {
    const base = await computeProjectFreshness([file({})])
    // A rename changes the exported entry paths; stale cache = wrong names.
    expect(await computeProjectFreshness([file({ name: "GENESIS.SFM" })])).not.toBe(base)
    // Validation state is exported in structured formats (status columns).
    expect(await computeProjectFreshness([file({ approvedCount: 3 })])).not.toBe(base)
    expect(await computeProjectFreshness([file({ filledCount: 6 })])).not.toBe(base)
    expect(await computeProjectFreshness([file({ wordCount: 101 })])).not.toBe(base)
  })

  it("distinguishes null lastEditAt (fresh file) from an epoch value", async () => {
    expect(await computeProjectFreshness([file({ lastEditAt: null })])).not.toBe(
      await computeProjectFreshness([file({ lastEditAt: 0 })]),
    )
  })
})

describe("computeAudioFreshness", () => {
  const listing = (
    over: Partial<FileAudioAttachmentsResponse["cells"][string]> = {},
  ): FileAudioAttachmentsResponse => ({
    cells: {
      c1: {
        attachments: {
          a1: {
            audioId: "a1",
            url: "frontier-audio://a1.wav",
            slot: "recording",
            mimeType: "audio/wav",
            voiceId: null,
            referenceAudioId: null,
            durationMs: 1000,
            trimStartMs: null,
            trimEndMs: null,
          },
        },
        selectedAudioId: "a1",
        selectedGeneratedVoiceAudioId: null,
        audioTimings: {},
        ...over,
      },
    },
  })

  it("moves on take select, trim, and voice reassign — mutations invisible to the files projection", async () => {
    const base = await computeAudioFreshness(new Map([["f1", listing()]]))
    // Selecting a different take swaps the exported bytes.
    expect(
      await computeAudioFreshness(new Map([["f1", listing({ selectedAudioId: "a2" })]])),
    ).not.toBe(base)
    // A trim changes the sliced window of the same clip.
    const trimmed = listing()
    trimmed.cells.c1.attachments.a1 = { ...trimmed.cells.c1.attachments.a1, trimStartMs: 250 }
    expect(await computeAudioFreshness(new Map([["f1", trimmed]]))).not.toBe(base)
    // A voice reassign renames voice-grouped entries.
    const revoiced = listing()
    revoiced.cells.c1.attachments.a1 = { ...revoiced.cells.c1.attachments.a1, voiceId: "v2" }
    expect(await computeAudioFreshness(new Map([["f1", revoiced]]))).not.toBe(base)
  })

  // AQU-2488 (review, Nov 9): Data egress now writes each file as Play plays
  // it, so everything that moves a take or changes how it sounds changes the
  // export, and must refresh a cached one.
  it("moves on everything that changes the audio as heard", async () => {
    const base = await computeAudioFreshness(new Map([["f1", listing()]]))
    const withAtt = (over: Partial<FileAudioAttachmentsResponse["cells"][string]["attachments"][string]>) => {
      const l = listing()
      l.cells.c1.attachments.a1 = { ...l.cells.c1.attachments.a1, ...over }
      return computeAudioFreshness(new Map([["f1", l]]))
    }
    const changes: Record<string, Promise<string>> = {
      "its id's recording (url)": withAtt({ url: "frontier-audio://a1-new.wav" }),
      "its tail trim": withAtt({ trimEndMs: 800 }),
      "its stored length": withAtt({ durationMs: 1200 }),
      "its place following the source": withAtt({ targetOffsetMs: 250 }),
      "its place following the recordings": withAtt({ recordingsOffsetMs: -300 }),
      "its volume": withAtt({ gainDb: 3 }),
      // AQU-2668 (review, Dec 5): a line edit leaves gain_db where it was.
      "its volume line": withAtt({ gainPoints: [{ atMs: 200, db: -40 }] }),
      // AQU-2664: evening out, and the reading it works from.
      "its evened-out target": withAtt({ evenTargetLufs: -16 }),
      "its loudness reading": withAtt({ loudnessLufs: -24 }),
      "its true peak": withAtt({ truePeakDb: -3 }),
      "its fade in": withAtt({ fadeInMs: 200 }),
      "its fade out": withAtt({ fadeOutMs: 200 }),
      "the take it was cut from": withAtt({ pieceOf: "a0" }),
      "its track": withAtt({ slot: "trk-voice2" }),
      "its name": withAtt({ label: "Take 3" }),
      "its approvals": withAtt({ validatorCount: 1 }),
      "being the original or a dub": withAtt({ role: "source" }),
      "a bend on its volume line": (async () => {
        const l = listing()
        l.cells.c1.attachments.a1 = { ...l.cells.c1.attachments.a1, gainPoints: [{ atMs: 200, db: -40 }, { atMs: 400, db: 0 }] }
        const straight = await computeAudioFreshness(new Map([["f1", l]]))
        l.cells.c1.attachments.a1 = { ...l.cells.c1.attachments.a1, gainPoints: [{ atMs: 200, db: -40, curve: 0.5 }, { atMs: 400, db: 0 }] }
        const bent = await computeAudioFreshness(new Map([["f1", l]]))
        return bent === straight ? base : bent
      })(),
      "the take chosen on an added track": computeAudioFreshness(
        new Map([["f1", listing({ selectedBySlot: { recording: "a1", "trk-voice2": "a1" } })]]),
      ),
    }
    for (const [what, key] of Object.entries(changes)) {
      expect(await key, what).not.toBe(base)
    }
    // A second piece of the same take is a change too.
    const cut = listing()
    cut.cells.c1.attachments.a2 = { ...cut.cells.c1.attachments.a1, audioId: "a2", pieceOf: "a1", trimStartMs: 500 }
    expect(await computeAudioFreshness(new Map([["f1", cut]]))).not.toBe(base)
  })

  it("is stable across file/cell iteration order", async () => {
    const a = new Map([
      ["f1", listing()],
      ["f2", listing()],
    ])
    const b = new Map([
      ["f2", listing()],
      ["f1", listing()],
    ])
    expect(await computeAudioFreshness(a)).toBe(await computeAudioFreshness(b))
  })
})

describe("computeSettingsFreshness / combineFreshness", () => {
  it("settings digest is key-order-independent but value-sensitive", async () => {
    const a = await computeSettingsFreshness({ ttsSettings: null, targetLanguage: "fr" })
    const b = await computeSettingsFreshness({ targetLanguage: "fr", ttsSettings: null })
    expect(a).toBe(b)
    expect(await computeSettingsFreshness({ ttsSettings: null, targetLanguage: "de" })).not.toBe(a)
  })

  it("combineFreshness folds every part — dropping the audio part must change the key", async () => {
    expect(await combineFreshness(["files", "settings", "audio"])).not.toBe(
      await combineFreshness(["files", "settings"]),
    )
    expect(await combineFreshness(["files", "settings"])).toBe(
      await combineFreshness(["files", "settings"]),
    )
  })
})
