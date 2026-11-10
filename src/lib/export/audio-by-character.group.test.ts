import { describe, it, expect } from "vitest"
import { asHeardCharacterOf, previewAudioByCharacter, previewExtraStems, type ResolveCharacterName } from "./audio-by-character"
import { buildAsHeardList, type AsHeardClip } from "./as-heard/list"
import { MAIN } from "./as-heard/test-lines"
import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"

function cell(over: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f", original: "", translated: "", context: "", group: "",
    type: "cue", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
  }
}

const SETTINGS: ProjectTtsSettings = {
  voices: [
    { id: "v-mary", name: "Mary", color: "#ec4899" },
    { id: "v-john", name: "John", color: "#0ea5e9" },
  ],
  defaultVoiceId: "v-mary",
  castAssignments: { c1: "v-mary", c2: "v-john", c3: "v-mary" },
}

/**
 * AQU-2488: the stems are written from the list of what plays when, and each
 * recording in it carries its line's character (`asHeardCharacterOf`). This
 * is that list for a file that follows its source, grouped the way the stems
 * are: by character key, in the order each is first heard.
 */
function clipsByCharacter(cells: CellData[], resolveName?: ResolveCharacterName): { key: string; name: string; clips: AsHeardClip[] }[] {
  const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN], characterOf: asHeardCharacterOf(SETTINGS, resolveName) })
  const groups: { key: string; name: string; clips: AsHeardClip[] }[] = []
  for (const clip of list.clips) {
    let group = groups.find((g) => g.key === clip.character.key)
    if (!group) groups.push((group = { key: clip.character.key, name: clip.character.name, clips: [] }))
    group.clips.push(clip)
  }
  return groups
}

describe("who each recording in the export belongs to", () => {
  it("buckets lines by resolved cast voice, in the order they are heard, picking best-available audio", () => {
    const cells = [
      cell({ id: "c1", startTime: 1, endTime: 2, selectedAudioId: "a1", attachments: { a1: { url: "frontier-audio://a1.webm", type: "audio/webm", durationMs: 500 } } }),
      cell({ id: "c2", startTime: 2, endTime: 3, selectedGeneratedVoiceAudioId: "g2", attachments: { g2: { url: "frontier-audio://g2.wav", type: "audio/wav", durationMs: 500 } } }),
      cell({ id: "c3", startTime: 3, endTime: 4, selectedAudioId: "a3", attachments: { a3: { url: "frontier-audio://a3.webm", type: "audio/webm", durationMs: 500 } } }),
      cell({ id: "c4", startTime: 4, endTime: 5 }), // no audio → nothing of it in the export
    ]
    const groups = clipsByCharacter(cells)
    const mary = groups.find((g) => g.key === "v-mary")!
    const john = groups.find((g) => g.key === "v-john")!
    expect(mary.clips.map((x) => x.audioId)).toEqual(["a1", "a3"]) // playing order, recording slot
    expect(john.clips.map((x) => x.audioId)).toEqual(["g2"])       // generated fallback
    expect(groups.flatMap((g) => g.clips).some((c) => c.cellId === "c4")).toBe(false)
  })
})

describe("previewAudioByCharacter", () => {
  it("reports per-character clip counts and (when known) total duration ms", () => {
    const cells = [
      cell({ id: "c1", startTime: 1, endTime: 2, selectedAudioId: "a1", attachments: { a1: { url: "frontier-audio://a1.webm", type: "audio/webm", durationMs: 1000 } } }),
      cell({ id: "c3", startTime: 5, endTime: 6.5, selectedAudioId: "a3", attachments: { a3: { url: "frontier-audio://a3.webm", type: "audio/webm", durationMs: 1500 } } }),
    ]
    const preview = previewAudioByCharacter(cells, SETTINGS)
    const mary = preview.find((p) => p.key === "v-mary")!
    expect(mary.clipCount).toBe(2)
    expect(mary.totalDurationMs).toBe(2500)
  })

  it("returns null totalDurationMs when any clip's attachment lacks durationMs", () => {
    const cells = [
      cell({ id: "c1", startTime: 1, endTime: 2, selectedAudioId: "a1", attachments: { a1: { url: "frontier-audio://a1.webm", type: "audio/webm", durationMs: 1000 } } }),
      // c3 attachment has no durationMs → total becomes unknown
      cell({ id: "c3", startTime: 5, endTime: 6, selectedAudioId: "a3", attachments: { a3: { url: "frontier-audio://a3.webm", type: "audio/webm" } } }),
    ]
    const preview = previewAudioByCharacter(cells, SETTINGS)
    const mary = preview.find((p) => p.key === "v-mary")!
    expect(mary.clipCount).toBe(2)
    expect(mary.totalDurationMs).toBeNull()
  })
})

// ── Naming the character the way the app does ────────────────────────────
//
// Grouping used to go straight to `resolveCastVoice`, which reads
// `castAssignments`. Right when the AUDIO sheet was imported (it writes
// assignments for cue ids); silently wrong when only the SUBTITLE sheet was,
// because a cue then has no assignment of its own and every take collapses
// into one default-voice group.

describe("grouping by the resolved character name", () => {
  let at = 0
  const withAudio = (id: string) => {
    at += 10
    return cell({
      id,
      startTime: at,
      endTime: at + 2,
      selectedAudioId: `a-${id}`,
      attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.webm`, type: "audio/webm", durationMs: 1000 } },
    })
  }

  it("groups by NAME when a resolver supplies one, across different voices", () => {
    // Two cells the voice map disagrees about, one character. The name wins.
    const groups = clipsByCharacter(
      [withAudio("c1"), withAudio("c2")],
      () => "NICODEMUS",
    )
    expect(groups).toHaveLength(1)
    expect(groups[0].name).toBe("NICODEMUS")
    expect(groups[0].clips).toHaveLength(2)
  })

  it("falls back to the voice when nothing names the cell", () => {
    const groups = clipsByCharacter([withAudio("c1")], () => null)
    expect(groups[0].key).toBe("v-mary")
    expect(groups[0].name).toBe("Mary")
  })

  it("keeps a cell whose name resolves to blank on the voice path", () => {
    const groups = clipsByCharacter([withAudio("c1")], () => "   ")
    expect(groups[0].name).toBe("Mary")
  })

  it("separates two characters that share one voice", () => {
    // The default-voice collapse this exists to prevent: with only the
    // subtitle sheet imported every cue resolves to the same fallback voice.
    const groups = clipsByCharacter(
      [withAudio("c1"), withAudio("c2")],
      (c) => (c.id === "c1" ? "JESUS" : "MARY MAGDALENE"),
    )
    expect(groups.map((g) => g.name)).toEqual(["JESUS", "MARY MAGDALENE"])
  })

  it("carries the resolved name into the preview", () => {
    const [p] = previewAudioByCharacter([withAudio("c1")], SETTINGS, () => "SIMON")
    expect(p.name).toBe("SIMON")
    expect(p.clipCount).toBe(1)
  })
})

// ── Who is MISSING (the codex-editor lesson, 2026-08-18) ──────────────────
//
// The preview used to describe only what would be written, so a character with
// no takes at all simply was not in the list — you found out by opening the zip
// and noticing someone absent. codex-editor's export preview scans every
// labelled line whether or not it has audio, precisely so an unrecorded
// character is visible BEFORE the export.

describe("the preview names characters with nothing recorded", () => {
  const timed = (id: string, startTime: number, over: Partial<CellData> = {}) =>
    cell({ id, startTime, endTime: startTime + 2, ...over })
  const withAudio = (id: string, startTime: number) =>
    timed(id, startTime, {
      selectedAudioId: `a-${id}`,
      attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.webm`, type: "audio/webm", durationMs: 1000 } },
    })

  it("lists a character whose every line is still unrecorded", () => {
    const rows = previewAudioByCharacter(
      [withAudio("c1", 10), timed("c2", 20), timed("c3", 30)],
      SETTINGS,
      (c) => (c.id === "c1" ? "JESUS" : "THOMAS"),
    )
    const thomas = rows.find((r) => r.name === "THOMAS")!
    expect(thomas.clipCount).toBe(0)
    expect(thomas.missingCount).toBe(2)
  })

  it("counts a recorded line that cannot be placed separately from a missing one", () => {
    // No start time: there IS a take, it just has nowhere to go.
    const rows = previewAudioByCharacter(
      [
        cell({
          id: "c1",
          selectedAudioId: "a1",
          attachments: { a1: { url: "frontier-audio://a1.webm", type: "audio/webm" } },
        }),
        timed("c2", 20),
      ],
      SETTINGS,
      () => "JESUS",
    )
    expect(rows[0].untimedCount).toBe(1)
    expect(rows[0].missingCount).toBe(1)
    expect(rows[0].clipCount).toBe(0)
  })

  it("AQU-2488: following the recordings every take has a place, so none is 'untimed'", () => {
    // A Bible book's lines have no times; its stems are written from the
    // layout Play uses, so the same take is simply recorded.
    const rows = previewAudioByCharacter(
      [
        cell({
          id: "c1",
          selectedAudioId: "a1",
          attachments: { a1: { url: "frontier-audio://a1.webm", type: "audio/webm" } },
        }),
      ],
      SETTINGS,
      () => "JESUS",
      "recordings",
    )
    expect(rows[0]).toMatchObject({ untimedCount: 0, clipCount: 1, missingCount: 0 })
  })

  it("AQU-2488: a line recorded only on an added voice track counts as recorded", () => {
    const voice2 = { id: "trk-voice2", slot: "trk-voice2", name: "Voices 2", layer: false }
    const onAddedTrack = timed("c1", 10, {
      selectedBySlot: { "trk-voice2": "a-v2" },
      attachments: { "a-v2": { url: "frontier-audio://a-v2.webm", type: "audio/webm", slot: "trk-voice2", durationMs: 1000 } },
    })
    const mainOnly = previewAudioByCharacter([onAddedTrack], SETTINGS, () => "JESUS")
    expect(mainOnly[0]).toMatchObject({ clipCount: 0, missingCount: 1 })
    // AQU-2488 (second review, Nov 9): recorded, so not missing; and its file
    // is the track's own stem, "JESUS (Voices 2)", which the preview lists
    // beside the characters (`previewExtraStems`), not JESUS's own.
    const everyTrack = previewAudioByCharacter([onAddedTrack], SETTINGS, () => "JESUS", "source", [MAIN, voice2])
    expect(everyTrack[0]).toMatchObject({ clipCount: 0, missingCount: 0 })
    expect(previewExtraStems([onAddedTrack], SETTINGS, () => "JESUS", "source", [MAIN, voice2])).toEqual([
      expect.objectContaining({ name: "JESUS (Voices 2)", clipCount: 1, missingCount: 0, totalDurationMs: 1000 }),
    ])
  })

  it("counts a take shared by several lines ONCE", () => {
    // A combined "voice together" clip is attached to every cell it covers.
    const shared = { url: "frontier-audio://combined.wav", type: "audio/wav", durationMs: 4000 }
    const rows = previewAudioByCharacter(
      [
        timed("c1", 10, { selectedAudioId: "combined", attachments: { combined: shared } }),
        timed("c2", 12, { selectedAudioId: "combined", attachments: { combined: shared } }),
      ],
      SETTINGS,
      () => "CROWD",
    )
    expect(rows[0].clipCount).toBe(1)
    expect(rows[0].totalDurationMs).toBe(4000)
  })

  it("AQU-981: a range uploaded as one file — its own take per line, one url — is ONE clip", () => {
    const url = "frontier-audio://audio-c1-1700000000-range.wav"
    const take = (id: string) => ({ selectedAudioId: `audio-${id}-x.wav`, attachments: { [`audio-${id}-x.wav`]: { url, type: "audio/wav", durationMs: 4000 } } })
    const cells = [timed("c1", 10, take("c1")), timed("c2", 12, take("c2")), timed("c3", 14, take("c3"))]
    const rows = previewAudioByCharacter(cells, SETTINGS, () => "CROWD")
    expect(rows[0].clipCount).toBe(1)
    expect(rows[0].totalDurationMs).toBe(4000)
    // …and the export holds it once, at the earliest line it covers.
    const groups = clipsByCharacter(cells, () => "CROWD")
    expect(groups[0].clips).toHaveLength(1)
    expect(groups[0].clips[0].startSec).toBe(10)
  })
})

// ── A line nobody cast is not a character called Narrator ───────────────────
//
// `resolveCastVoice` falls back to the project's built-in Narrator for any
// cell with no assignment, so every unlabeled line used to collect under a
// row called "Narrator" — in this preview, in the project report Anna files
// per episode, and in a delivered track named `..._NARRATOR.wav`. In a
// document about who says what that reads as somebody's casting decision.
// Sam, on the first real report: there is no Narrator in this episode.

describe("lines nobody has cast", () => {
  const recorded = (id: string) =>
    cell({
      id,
      startTime: 1,
      endTime: 2,
      selectedAudioId: `a-${id}`,
      attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.wav`, type: "audio/wav", durationMs: 500 } },
    })

  it("calls them what they are instead of naming a character", () => {
    const rows = previewAudioByCharacter([recorded("x1")], SETTINGS)
    expect(rows).toHaveLength(1)
    expect(rows[0].name).toBe("(no character assigned)")
    expect(rows[0].name).not.toBe("Narrator")
  })

  it("gathers all of them into one row rather than one per default voice", () => {
    const rows = previewAudioByCharacter([recorded("x1"), recorded("x2")], SETTINGS)
    expect(rows).toHaveLength(1)
    expect(rows[0].clipCount).toBe(2)
  })

  it("keeps a real assignment's own name — the Narrator is editable in place", () => {
    // Deciding "uncast" by matching the Narrator's identity would file every
    // line of a project that renames and genuinely uses it under "no character
    // assigned", which is the same lie in the opposite direction. The test is
    // whether an EXPLICIT assignment exists.
    const rows = previewAudioByCharacter([recorded("c1")], SETTINGS)
    expect(rows[0].name).toBe("Mary")
  })

  it("honours a cell's own voice choice as an assignment", () => {
    const rows = previewAudioByCharacter(
      [{ ...recorded("x1"), ttsSettings: { voiceId: "v-john" } } as CellData],
      SETTINGS,
    )
    expect(rows[0].name).toBe("John")
  })

  it("puts them after the cast, not in the middle of the list", () => {
    // Sorted by first appearance otherwise, so an uncast line early in the
    // episode would sit above every real character.
    const rows = previewAudioByCharacter([recorded("x1"), recorded("c1")], SETTINGS)
    expect(rows.map((r) => r.name)).toEqual(["Mary", "(no character assigned)"])
  })

  it("groups the takes for export under the same single key", () => {
    const groups = clipsByCharacter([recorded("x1"), { ...recorded("x2"), startTime: 3, endTime: 4 }])
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe("NO_CHARACTER")
    // AQU-2488: ONE word for a line nobody cast, in every file name and list
    // (the preview above keeps its sentence, which is for reading on screen).
    expect(groups[0].name).toBe("NO_CHARACTER")
    expect(groups[0].clips).toHaveLength(2)
  })
})

// ── AQU-646 stage 4: the mix track agrees with the timeline ──────────────────
//
// This is the MIX deliverable — every clip laid on silence at its timeline
// second — and it read `cell.startTime`, which stage 3 stopped being the whole
// answer when placement moved onto the take. A chip somebody dragged came out
// of the zip where it USED to be, so the mix and the timeline that produced it
// disagreed. `targetChipGeom` is the resolver the lane itself draws with.
describe("placing a take that was dragged", () => {
  it("groups it at the take's own position, not the line's start", () => {
    const dragged = cell({
      id: "c1",
      startTime: 10,
      endTime: 14,
      selectedAudioId: "a1",
      attachments: {
        a1: {
          url: "frontier-audio://a1.wav",
          type: "audio/wav",
          durationMs: 1000,
          targetOffsetMs: 2500,
        },
      },
    } as Partial<CellData>)
    const [group] = clipsByCharacter([dragged])
    expect(group.clips[0].startSec).toBeCloseTo(12.5, 3)
  })

  // Every take made before there was anywhere else to put one, which is all of
  // them on every existing project — the fallback has to stay exact.
  it("leaves an unplaced take exactly where its line starts", () => {
    const plain = cell({
      id: "c1",
      startTime: 7,
      endTime: 9,
      selectedAudioId: "a1",
      attachments: { a1: { url: "frontier-audio://a1.wav", type: "audio/wav", durationMs: 1000 } },
    } as Partial<CellData>)
    const [group] = clipsByCharacter([plain])
    expect(group.clips[0].startSec).toBeCloseTo(7, 3)
  })
})
