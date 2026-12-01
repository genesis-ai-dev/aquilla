import { describe, it, expect } from "vitest"
import { buildCastAdditions, buildCastRemovals, buildSpeakerCastWrite, carriesCharacterSheetData, castLikeSpeakers, prunePhantomVoices } from "./cast-from-speakers"
import { assignedCastVoiceId } from "@/lib/audio/voices"
import type { ProjectTtsSettings } from "@/lib/parsers/types"

describe("buildCastAdditions", () => {
  it("creates one voice per new distinct speaker and assigns cells, reusing existing names", () => {
    const existing: ProjectTtsSettings = { voices: [{ id: "v-mary", name: "Mary", color: "#ec4899" }] }
    const result = buildCastAdditions(
      [
        { cellId: "c1", speaker: "Mary" },   // reuse existing
        { cellId: "c2", speaker: "John" },   // new
        { cellId: "c3", speaker: "John" },   // reuse the just-created John
        { cellId: "c4", speaker: undefined }, // no speaker → no assignment
      ],
      existing,
      () => "new-id",  // deterministic id minter for the test
    )
    // Mary already existed; only John is added.
    expect(result.voices.map((v) => v.name)).toEqual(["Mary", "John"])
    expect(result.castAssignments).toEqual({ c1: "v-mary", c2: "new-id", c3: "new-id" })
  })

  it("returns a no-op when there are no speakers, preserving the Narrator built-in as default", () => {
    // When the voice library is empty, getVoiceLibrary falls back to PRESET_VOICES (Narrator).
    // No new voices should be added, and castAssignments must be empty.
    const existing: ProjectTtsSettings = { voices: [] }
    const result = buildCastAdditions([{ cellId: "c1", speaker: undefined }], existing, () => "x")
    expect(result.castAssignments).toEqual({})
    // Narrator preset is preserved as library[0]; no custom voices added.
    expect(result.voices.every((v) => v.builtIn)).toBe(true)
    expect(result.voices.length).toBe(1)
  })
})

// AQU-813 regression guard: a Codex project whose audio carries no voice labels
// must not be imported as one fabricated "voice" per clip.
describe("castLikeSpeakers", () => {
  const pairsFrom = (labels: string[]) => labels.map((speaker, i) => ({ cellId: `c${i}`, speaker }))
  const minter = () => {
    let n = 0
    return () => `v${n++}`
  }

  it("keeps a real cast — a few names recurring across many lines", () => {
    const pairs = pairsFrom(["MARY", "PETER", "MARY", "JOHN", "PETER", "MARY", "JOHN", "MARY"])
    expect(castLikeSpeakers(pairs)).toEqual(pairs)
  })

  it("drops the whole set when every clip carries its own label (no repetition)", () => {
    const pairs = pairsFrom(["E10_S01_0001", "E10_S01_0002", "E10_S01_0003", "E10_S01_0004"])
    expect(castLikeSpeakers(pairs)).toEqual([])
  })

  it("drops a mostly-unique set even when a couple of labels happen to repeat", () => {
    const pairs = pairsFrom(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a1", "a2"])
    expect(castLikeSpeakers(pairs)).toEqual([])
  })

  it("drops labels that are structurally identifiers, not names", () => {
    expect(castLikeSpeakers(pairsFrom(["1", "2", "3", "4", "5"]))).toEqual([])
    expect(castLikeSpeakers(pairsFrom(["00:01:23,456", "00:02:01,000", "00:03:11,500", "00:04:00,250"]))).toEqual([])
    expect(castLikeSpeakers(pairsFrom(["clip 1", "segment_2", "Cell-3", "take 4"]))).toEqual([])
    expect(castLikeSpeakers(pairsFrom(["e10_001.wav", "e10_002.wav", "e10_003.mp3", "e10_004.mp3"]))).toEqual([])
  })

  it("strips identifier labels but keeps the real names mixed in with them", () => {
    const pairs = [
      { cellId: "c0", speaker: "MARY" },
      { cellId: "c1", speaker: "12" },
      { cellId: "c2", speaker: "MARY" },
      { cellId: "c3", speaker: "clip 4" },
      { cellId: "c4", speaker: "PETER" },
      { cellId: "c5", speaker: "MARY" },
    ]
    expect(castLikeSpeakers(pairs)).toEqual([
      { cellId: "c0", speaker: "MARY" },
      { cellId: "c2", speaker: "MARY" },
      { cellId: "c4", speaker: "PETER" },
      { cellId: "c5", speaker: "MARY" },
    ])
  })

  it("trims labels and skips blank/absent ones", () => {
    const pairs = [
      { cellId: "c0", speaker: "  MARY  " },
      { cellId: "c1", speaker: "   " },
      { cellId: "c2", speaker: undefined },
      { cellId: "c3", speaker: "MARY" },
    ]
    expect(castLikeSpeakers(pairs)).toEqual([
      { cellId: "c0", speaker: "MARY" },
      { cellId: "c3", speaker: "MARY" },
    ])
  })

  it("keeps a small label set — too little signal to judge repetition", () => {
    const pairs = pairsFrom(["MARY", "PETER", "JOHN"])
    expect(castLikeSpeakers(pairs)).toEqual(pairs)
  })

  it("yields no phantom voices downstream for label-less imported audio", () => {
    const pairs = pairsFrom(["seg_01", "seg_02", "seg_03", "seg_04", "seg_05", "seg_06"])
    const result = buildCastAdditions(castLikeSpeakers(pairs), { voices: [] }, () => "x")
    expect(result.castAssignments).toEqual({})
    expect(result.voices.every((v) => v.builtIn)).toBe(true)
  })

  // ── Verse references are never a cast (AQU-1942) ──────────────────────
  //
  // A Bible notebook's `cellLabel` is the verse reference, and the repetition
  // guard above only judges sets of four or more — so the batch size must not
  // be what saves us here.

  it("drops scripture-reference labels whatever the batch size", () => {
    for (const refs of [
      ["GEN 1:1"],
      ["GEN 1:1", "GEN 1:2", "GEN 1:3"],
      ["1JN 2:3", "1 JN 2:4", "MAT 5:1-10", "PSA 23:1a", "REV 21:1–2"],
    ]) {
      expect(castLikeSpeakers(pairsFrom(refs))).toEqual([])
    }
  })

  it("mints no voices for a three-verse Bible file (the delta-run case)", () => {
    const pairs = pairsFrom(["GEN 1:1", "GEN 1:2", "GEN 1:3"])
    const result = buildCastAdditions(castLikeSpeakers(pairs), { voices: [] }, () => "x")
    expect(result.castAssignments).toEqual({})
    expect(result.voices.every((v) => v.builtIn)).toBe(true)
  })

  it("still builds the character cast for a subtitle notebook", () => {
    const pairs = pairsFrom(["MARY MAGDALENE", "SIMON", "MARY MAGDALENE", "SIMON", "MARY MAGDALENE"])
    expect(castLikeSpeakers(pairs)).toEqual(pairs)
    const result = buildCastAdditions(castLikeSpeakers(pairs), { voices: [] }, minter())
    expect(new Set(Object.values(result.castAssignments)).size).toBe(2)
    expect(result.voices.filter((v) => !v.builtIn).map((v) => v.name))
      .toEqual(["MARY MAGDALENE", "SIMON"])
  })

  it("keeps only the character voices for a mixed Bible + subtitle project", () => {
    // One project's labels arrive as a single flat list (the cast is a
    // whole-project judgement), so the Bible file's references sit alongside
    // the Chosen file's characters.
    const pairs = [
      { cellId: "gen1", speaker: "GEN 1:1" },
      { cellId: "gen2", speaker: "GEN 1:2" },
      { cellId: "gen3", speaker: "GEN 1:3" },
      { cellId: "ch1", speaker: "MARY MAGDALENE" },
      { cellId: "ch2", speaker: "SIMON" },
      { cellId: "ch3", speaker: "MARY MAGDALENE" },
    ]
    expect(castLikeSpeakers(pairs)).toEqual([
      { cellId: "ch1", speaker: "MARY MAGDALENE" },
      { cellId: "ch2", speaker: "SIMON" },
      { cellId: "ch3", speaker: "MARY MAGDALENE" },
    ])
    const result = buildCastAdditions(castLikeSpeakers(pairs), { voices: [] }, minter())
    expect(Object.keys(result.castAssignments)).toEqual(["ch1", "ch2", "ch3"])
    expect(result.voices.filter((v) => !v.builtIn).map((v) => v.name))
      .toEqual(["MARY MAGDALENE", "SIMON"])
  })
})

// ── Clearing a character sheet (AQU-646, Sam 2026-08-20) ─────────────────
//
// "Removing a character sheet would just clear all characters on subtitles or
// all characters on audio." The cells are emptied by `cast.assign` events; this
// is the other half — what the project SETTINGS must look like afterwards, and
// the half that is easy to forget because nothing on screen points at it.

describe("buildCastRemovals", () => {
  const settings = (): ProjectTtsSettings => ({
    voices: [
      { id: "v-mary", name: "Mary", color: "#ec4899" },
      { id: "v-john", name: "John", color: "#3b82f6" },
    ],
    castAssignments: { s1: "v-mary", s2: "v-john", other: "v-mary" },
    characterResolutions: {
      "s1 q1": { name: { chose: "subtitle", rejected: "JOHN" }, at: 1 },
      "s2 q2": { camera: { chose: "audio", rejected: "off" }, at: 2 },
      "other q9": { name: { chose: "audio", rejected: "MARY" }, at: 3 },
    },
  })

  it("drops the cleared cells' voice assignments and leaves every other file's alone", () => {
    const out = buildCastRemovals(["s1", "s2"], settings())
    expect(out.castAssignments).toEqual({ other: "v-mary" })
  })

  it("keeps the cast list exactly as it was, so a re-import restores the same colours", () => {
    // THE decision, and the reason for it: `buildCastAdditions` matches by name
    // and reuses the entry it finds, so the roster surviving is what keeps Mary
    // pink across a clear and a re-import.
    const before = settings()
    const out = buildCastRemovals(["s1", "s2", "other"], before) as unknown as Record<string, unknown>
    expect(out.voices).toBeUndefined() // not ours to touch — saveTts must not receive it
    expect(before.voices).toEqual([
      { id: "v-mary", name: "Mary", color: "#ec4899" },
      { id: "v-john", name: "John", color: "#3b82f6" },
    ])
  })

  it("forgets a decision when either side of it was cleared", () => {
    // The subtitle side of "s1 q1" and the CUE side of "s2 q2" — a resolution
    // is about two cells disagreeing, so emptying either one ends the argument.
    const out = buildCastRemovals(["s1", "q2"], settings())
    expect(Object.keys(out.characterResolutions)).toEqual(["other q9"])
  })

  it("does not mutate the settings it was handed", () => {
    const before = settings()
    buildCastRemovals(["s1"], before)
    expect(Object.keys(before.castAssignments!)).toEqual(["s1", "s2", "other"])
    expect(Object.keys(before.characterResolutions!)).toHaveLength(3)
  })

  it("survives a project that has never had either", () => {
    const out = buildCastRemovals(["s1"], undefined)
    expect(out).toEqual({ castAssignments: {}, characterResolutions: {} })
  })
})

// ── What a clear is defined by (AQU-646, 2026-08-20) ─────────────────────
//
// The confirmation used to quote the NAMED count while the clear collected a
// wider set, so on a file where somebody had resolved a camera angle onto an
// unnamed line the dialog promised fewer lines than it touched. Both sides now
// count through this predicate, which is the only way they cannot drift again.

describe("carriesCharacterSheetData", () => {
  it("counts a named line", () => {
    expect(carriesCharacterSheetData({ metadata: { cast_name: "JESUS" } })).toBe(true)
  })

  it("counts a line carrying ONLY a camera angle — the case that diverged", () => {
    // The drawer's resolve path writes an angle on its own. A clear that
    // stepped over these would leave stray angles for a corrected sheet to
    // export against lines nobody speaks.
    expect(carriesCharacterSheetData({ metadata: null, cameraState: "group" })).toBe(true)
  })

  it("counts a line carrying only her line number", () => {
    expect(carriesCharacterSheetData({ metadata: { line_number: "310" } })).toBe(true)
  })

  it("ignores a line the sheet never touched", () => {
    expect(carriesCharacterSheetData({ metadata: null })).toBe(false)
    expect(carriesCharacterSheetData({ metadata: {} })).toBe(false)
    expect(carriesCharacterSheetData({ metadata: { aquillaOrigin: { kind: "user-insert" } } })).toBe(false)
  })

  it("treats an empty string as nothing, not as something", () => {
    // An empty name is what a cleared cell looks like mid-flight; counting it
    // would make a second clear promise lines it would not change.
    expect(carriesCharacterSheetData({ metadata: { cast_name: "", line_number: "" } })).toBe(false)
  })
})

describe("prunePhantomVoices", () => {
  const narrator = { id: "preset-narrator", name: "Narrator", color: "#475569", voiceName: "Charon", builtIn: true }

  it("drops import-minted verse-number voices and their line assignments", () => {
    const settings: ProjectTtsSettings = {
      provider: "inworld",
      voices: [
        narrator,
        { id: "v1", name: "1", color: "#0e7490" },
        { id: "v2", name: "2", color: "#0d9488" },
        { id: "v12a", name: "12a", color: "#2563eb" },
        { id: "vbridge", name: "1-2", color: "#b45309" },
      ],
      castAssignments: { c1: "v1", c2: "v2", c3: "v1", c4: "vbridge" },
    }
    const result = prunePhantomVoices(settings)
    expect(result.removedVoices.map((v) => v.name)).toEqual(["1", "2", "12a", "1-2"])
    expect(result.removedAssignments).toBe(4)
    expect(result.settings).toEqual({ provider: "inworld", voices: [narrator], castAssignments: {} })
  })

  it("keeps real cast names, and their assignments, beside the phantoms", () => {
    const mary = { id: "v-mary", name: "MARY MAGDALENE", color: "#be123c" }
    const result = prunePhantomVoices({
      voices: [narrator, mary, { id: "v7", name: "7", color: "#15803d" }],
      castAssignments: { c1: "v-mary", c2: "v7" },
    })
    expect(result.settings.voices).toEqual([narrator, mary])
    expect(result.settings.castAssignments).toEqual({ c1: "v-mary" })
  })

  it("keeps a numerically named voice that somebody configured", () => {
    const configured = { id: "v3", name: "3", color: "#0ea5e9", voiceName: "Dennis" }
    const cloned = { id: "v4", name: "4", color: "#ea580c", referenceAudioId: "clip.wav" }
    const settings: ProjectTtsSettings = { voices: [narrator, configured, cloned], castAssignments: { c1: "v3" } }
    const result = prunePhantomVoices(settings)
    expect(result.removedVoices).toEqual([])
    expect(result.settings).toBe(settings)
  })

  it("keeps the project's default voice even when it looks like a phantom", () => {
    const settings: ProjectTtsSettings = {
      voices: [{ id: "v1", name: "1", color: "#0e7490" }, { id: "v2", name: "2", color: "#0d9488" }],
      defaultVoiceId: "v1",
      castAssignments: { c1: "v1", c2: "v2" },
    }
    const result = prunePhantomVoices(settings)
    expect(result.settings.voices?.map((v) => v.id)).toEqual(["v1"])
    expect(result.settings.castAssignments).toEqual({ c1: "v1" })
  })

  it("is a no-op for settings with no voices", () => {
    expect(prunePhantomVoices(undefined)).toEqual({ settings: {}, removedVoices: [], removedAssignments: 0 })
  })
})

describe("buildSpeakerCastWrite (AQU-2125)", () => {
  const library = { voices: [{ id: "narr", name: "Narrator", color: "#fff" }], defaultVoiceId: "narr" }
  let n = 0
  const mint = () => `v${++n}`

  it("casts each named speaker once, by character, and stores no line entries", () => {
    n = 0
    const pairs = [
      { cellId: "c1", speaker: "JESUS", castNamed: true },
      { cellId: "c2", speaker: "PETER", castNamed: true },
      { cellId: "c3", speaker: "JESUS", castNamed: true },
      { cellId: "c4", speaker: undefined },
    ]
    const out = buildSpeakerCastWrite(pairs, library, mint)
    expect(out.castAssignments).toEqual({ "character:JESUS": "v1", "character:PETER": "v2" })
    expect(out.voices.map((v) => v.name)).toEqual(["Narrator", "JESUS", "PETER"])
  })

  it("keeps one entry per line for lines the import could not name (a re-import)", () => {
    n = 0
    const out = buildSpeakerCastWrite(
      [
        { cellId: "c1", speaker: "JESUS", castNamed: true },
        { cellId: "c9", speaker: "JESUS" },
        { cellId: "c8", speaker: "MARY" },
      ],
      library,
      mint,
    )
    expect(out.castAssignments).toEqual({ "character:JESUS": "v1", c9: "v1", c8: "v2" })
    expect(out.voices.map((v) => v.name)).toEqual(["Narrator", "JESUS", "MARY"])
  })

  it("reuses a voice already named for the speaker, and never undoes a recast character", () => {
    const settings = {
      voices: [
        { id: "narr", name: "Narrator", color: "#fff" },
        { id: "jesus-old", name: "JESUS", color: "#0f0" },
        { id: "clone", name: "Pedro (cloned)", color: "#00f" },
      ],
      castAssignments: { "character:JESUS": "clone", other: "narr" },
    }
    const out = buildSpeakerCastWrite([{ cellId: "c1", speaker: "JESUS", castNamed: true }], settings, () => "never")
    expect(out.castAssignments).toEqual({ "character:JESUS": "clone", other: "narr" })
    expect(out.voices).toHaveLength(3)
  })

  it("gives every line the same voice the old per-line casting did, on a real-sized project", () => {
    // 12 episodes × 650 lines, 30 characters, cast the old way and the new way.
    const names = Array.from({ length: 30 }, (_, i) => `CHARACTER ${i + 1}`)
    const pairs = Array.from({ length: 12 * 650 }, (_, i) => ({
      cellId: `ep${Math.floor(i / 650)}-line${i % 650}`,
      speaker: i % 17 === 0 ? undefined : names[(i * 7) % names.length],
    }))
    let a = 0
    const before = buildCastAdditions(pairs, library, () => `voice-${++a}`)
    let b = 0
    const after = buildSpeakerCastWrite(pairs.map((p) => ({ ...p, castNamed: Boolean(p.speaker) })), library, () => `voice-${++b}`)
    const oldSettings = { ...library, voices: before.voices, castAssignments: before.castAssignments }
    const newSettings = { ...library, voices: after.voices, castAssignments: after.castAssignments }
    for (const p of pairs) {
      const subject = { id: p.cellId, castName: p.speaker ?? null }
      expect(assignedCastVoiceId(newSettings, subject)).toBe(assignedCastVoiceId(oldSettings, p.cellId))
    }
    expect(Object.keys(before.castAssignments).length).toBeGreaterThan(7000)
    expect(Object.keys(after.castAssignments)).toHaveLength(30)
    expect(after.voices).toEqual(before.voices)
  })
})
