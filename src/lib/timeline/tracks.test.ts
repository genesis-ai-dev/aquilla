// WHY these tests exist: this merge IS the seam between what a client persists
// and what every client draws, and it is the one place where an OLD build meets
// a NEWER build's data. Two promises are pinned hardest here — that an
// unrecognised track is merely invisible and never touched (the input map is
// compared byte-for-byte afterwards), and that the output has a TOTAL order, so
// the reorder UI stages 2–3 will bring cannot make equal `order` values jitter
// between renders. The malformed-input cases exist because these values arrive
// from remote JSON via jsonb: the function has to be total, not merely correct.
//
// Stage 2 adds the derivation matrix, and it carries one promise of its own: a
// media file's rows and labels are exactly what they were before the kinds were
// renamed. Every dubbing project in existence is on the other side of that.

import { describe, expect, it } from "vitest"
import {
  DEFAULT_TRACK_IDS,
  SOURCE_CUES_TRACK_NAME,
  TRACK_KIND_LABELS,
  deriveDefaultTracks,
  deriveTracksForFile,
  mergeTrackOverrides,
  type PersistedTrackOverrides,
  type TrackDerivationContext,
} from "./tracks"

/** Frozen inputs turn an accidental in-place patch into a thrown TypeError
 *  (modules are strict mode) rather than a test that quietly still passes. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}

const merge = (overrides: PersistedTrackOverrides | null | undefined) =>
  mergeTrackOverrides(deepFreeze(deriveDefaultTracks()), deepFreeze(overrides))

const shape = (tracks: ReturnType<typeof mergeTrackOverrides>) =>
  tracks.map((t) => [t.id, t.kind, t.name, t.order, t.groupId ?? null])

/** The rows a media file (and a caller with no context at all) derives: the
 *  three the editor has drawn since it shipped, ids renamed in stage 2 but
 *  every visible LABEL identical — one name per kind, source and target text
 *  because a name is per-track data and that row has always read that way.
 *
 *  alike. Source audio's number went 1 → 2 in stage 3, when Target text took seat
 *  1. Nothing here derives seat 1, so the gap is unobservable: same rows, same
 *  labels, same sequence. That is the guarantee the renumber hangs on. */
const DEFAULT_SHAPE = [
  ["source-subtitles", "source-subtitles", "Source text", 0, null],
  ["source-audio", "source-audio", "Source audio", 2, null],
  ["target-audio", "target-audio", "Target audio", 3, null],
]

const MEDIA: TrackDerivationContext = {
  isSubtitleImport: false,
  hasMediaCells: true,
  hasAudioCues: false,
}

const SUBTITLE_IMPORT: TrackDerivationContext = {
  isSubtitleImport: true,
  hasMediaCells: false,
  hasAudioCues: false,
}

describe("deriveDefaultTracks", () => {
  it("is the three rows the editor has always drawn, in order", () => {
    expect(shape(deriveDefaultTracks())).toEqual(DEFAULT_SHAPE)
  })

  it("hands back a fresh array every call — TimelineEditor holds one as a constant", () => {
    const a = deriveDefaultTracks()
    const b = deriveDefaultTracks()
    expect(a).not.toBe(b)
    expect(a[0]).not.toBe(b[0])
  })

  it("returns its rows already in ascending order, in every context", () => {
    // THE guard for the literal-reorder trap. deriveDefaultTracks does not
    // sort — only mergeTrackOverrides does — so reseating a kind without moving
    // its array literal fails twice over and silently: the gutter renders in
    // the old sequence, and the merge's `seats` tie-break goes on encoding the
    // old sequence too. Nothing else here would go red.
    const contexts: Array<TrackDerivationContext | null | undefined> = [
      undefined,
      null,
      MEDIA,
      { ...MEDIA, hasAudioCues: true },
      SUBTITLE_IMPORT,
      { ...SUBTITLE_IMPORT, hasAudioCues: true },
      { ...SUBTITLE_IMPORT, hasLinkedFilm: true },
      { isSubtitleImport: true, hasMediaCells: true, hasAudioCues: true },
    ]
    for (const context of contexts) {
      const orders = deriveDefaultTracks(context).map((t) => t.order)
      expect(orders).toEqual([...orders].sort((a, b) => a - b))
      expect(new Set(orders).size).toBe(orders.length) // strictly ascending
    }
  })

  it("DEFAULT_TRACK_IDS reserves all four kinds, not just the derived rows", () => {
    // Reserved, not derived: no shape below draws all four at once, and that
    // is exactly why the set has to list them — see the resurrection case.
    expect([...DEFAULT_TRACK_IDS].sort()).toEqual([
      "source-audio",
      "source-subtitles",
      "target-audio",
      "target-subtitles",
    ])
  })
})

describe("deriveDefaultTracks — the derivation context", () => {
  // Sam, Oct 29: "source audio track only shows up when the source that is
  // imported is literally just audio." A film's own sound lives on the film
  // track and never makes a Source audio row, on a subtitle file or a book.
  it("never draws a Source audio row for a linked film's own sound", () => {
    expect(deriveDefaultTracks({ ...SUBTITLE_IMPORT, hasLinkedFilm: true }).map((t) => t.id)).toEqual([
      "source-subtitles", "target-subtitles", "target-audio",
    ])
    expect(deriveDefaultTracks({
      isSubtitleImport: false, hasMediaCells: false, hasAudioCues: false, sequenceOrdered: true, hasLinkedFilm: true,
    }).map((t) => t.id)).toEqual(["source-subtitles", "target-audio"])
  })

  // Sam, Oct 29: no migration, nothing hidden. A film file that already has a
  // Source audio track (rows made from the film's sound before this rule, or a
  // video uploaded as the file's recording) keeps it exactly as it was.
  it("keeps the Source audio row a film file already has from real source audio", () => {
    expect(deriveDefaultTracks({ ...SUBTITLE_IMPORT, hasLinkedFilm: true, hasMediaCells: true }).map((t) => t.id))
      .toContain("source-audio")
    expect(deriveDefaultTracks({
      isSubtitleImport: false, hasMediaCells: false, hasAudioCues: false, sequenceOrdered: true,
      hasLinkedFilm: true, hasSourceAudio: true,
    }).map((t) => t.id)).toEqual(["source-subtitles", "source-audio", "target-audio"])
    expect(deriveDefaultTracks({ ...SUBTITLE_IMPORT, hasLinkedFilm: true, hasAudioCues: true }).map((t) => t.id))
      .toContain("source-audio")
  })

  it("gives a media file the stage-1 shape, labels included", () => {
    // The whole point of the context: every dubbing project that exists must
    // see nothing at all change after stage 2.
    expect(shape(deriveDefaultTracks(MEDIA))).toEqual(DEFAULT_SHAPE)
    expect(shape(deriveDefaultTracks(MEDIA))).toEqual(shape(deriveDefaultTracks()))
  })

  it("leaves a media file's rows alone even when an audio-cue sibling exists", () => {
    expect(shape(deriveDefaultTracks({ ...MEDIA, hasAudioCues: true }))).toEqual(DEFAULT_SHAPE)
  })

  it("keeps a dubbing file's three rows exactly where the stage-3 reseat found them", () => {
    // Spelled out rather than reusing DEFAULT_SHAPE, because this is the pin
    // with the highest blast radius in stage 3 and it should read as a literal:
    // every dubbing project that exists draws these three rows, in this
    // sequence, under these labels, before and after Target text took
    // seat 1.
    expect(shape(deriveDefaultTracks(MEDIA))).toEqual([
      ["source-subtitles", "source-subtitles", "Source text", 0, null],
      ["source-audio", "source-audio", "Source audio", 2, null],
      ["target-audio", "target-audio", "Target audio", 3, null],
    ])
  })

  it("gives a subtitle import no Source-audio row until an audio VTT is imported", () => {
    expect(shape(deriveDefaultTracks(SUBTITLE_IMPORT))).toEqual([
      ["source-subtitles", "source-subtitles", "Source text", 0, null],
      ["target-subtitles", "target-subtitles", "Target text", 1, null],
      ["target-audio", "target-audio", "Target audio", 3, null],
    ])
  })

  it("draws it once there are cues for it to hold, as the Source cues row", () => {
    expect(shape(deriveDefaultTracks({ ...SUBTITLE_IMPORT, hasAudioCues: true }))).toEqual([
      ["source-subtitles", "source-subtitles", "Source text", 0, null],
      ["target-subtitles", "target-subtitles", "Target text", 1, null],
      ["source-audio", "source-audio", "Source cues", 2, null],
      ["target-audio", "target-audio", "Target audio", 3, null],
    ])
  })

  // Sam, Oct 30: the row that holds the audio VTT's cues is "Source cues". The
  // kind and id stay "source-audio" (persisted in trackOverrides), so only the
  // name moves, and a row of real source audio keeps "Source audio".
  describe("the Source cues name", () => {
    const BOOK: TrackDerivationContext = {
      isSubtitleImport: false, hasMediaCells: false, hasAudioCues: false, sequenceOrdered: true,
    }
    const sourceRow = (context: TrackDerivationContext) =>
      deriveDefaultTracks(context).find((t) => t.id === "source-audio")

    it("names the cue row Source cues on a film's subtitle file and on a book with only cues", () => {
      expect(SOURCE_CUES_TRACK_NAME).toBe("Source cues")
      expect(sourceRow({ ...SUBTITLE_IMPORT, hasAudioCues: true, hasLinkedFilm: true })?.name).toBe("Source cues")
      expect(sourceRow({ ...BOOK, hasAudioCues: true })?.name).toBe("Source cues")
    })

    it("keeps Source audio for a row of real source audio", () => {
      expect(sourceRow({ ...BOOK, hasSourceAudio: true })?.name).toBe("Source audio")
      expect(sourceRow({ ...BOOK, hasSourceAudio: true, hasAudioCues: true })?.name).toBe("Source audio")
      expect(sourceRow(MEDIA)?.name).toBe("Source audio")
    })

    // Sam, Oct 30: a YouTube film plus an uploaded recording of the source is a
    // media file (the recording's rows), so the recording keeps its own Source
    // audio row beside the film.
    it("keeps a YouTube film's uploaded recording on its own Source audio row", () => {
      expect(sourceRow({ ...MEDIA, hasLinkedFilm: true })?.name).toBe("Source audio")
    })

    it("still gives way to a rename", () => {
      const tracks = deriveTracksForFile(
        { trackOverrides: { "source-audio": { name: "Heard lines" } } },
        { ...SUBTITLE_IMPORT, hasAudioCues: true },
      )
      expect(tracks.find((t) => t.id === "source-audio")?.name).toBe("Heard lines")
    })
  })

  it("keeps every other row's order identical across that row appearing", () => {
    // Orders are per-KIND and never the array index, so a persisted reorder
    // survives an audio-VTT import: `order: 0.5` has to go on meaning "between
    // Source text and Target text" whether or not Source audio is
    // drawn. An index-based order would slide every row below the new one.
    const before = deriveDefaultTracks(SUBTITLE_IMPORT)
    const after = new Map(
      deriveDefaultTracks({ ...SUBTITLE_IMPORT, hasAudioCues: true }).map((t) => [t.id, t.order]),
    )
    for (const track of before) expect(after.get(track.id)).toBe(track.order)
  })

  // AQU-1758: books and documents open on the timeline since the Audio view
  // went. Without source audio of their own they have no Source-audio row.
  it("gives a book or document with no source audio no Source-audio row", () => {
    const BOOK: TrackDerivationContext = {
      isSubtitleImport: false, hasMediaCells: false, hasAudioCues: false, sequenceOrdered: true,
    }
    expect(shape(deriveDefaultTracks(BOOK))).toEqual([
      ["source-subtitles", "source-subtitles", "Source text", 0, null],
      ["target-audio", "target-audio", "Target audio", 3, null],
    ])
    // A timed file that is neither subtitles nor media keeps its three rows.
    expect(shape(deriveDefaultTracks({ ...BOOK, sequenceOrdered: false }))).toEqual(DEFAULT_SHAPE)
  })

  it("keeps the Source-audio row on a book that has source audio to draw", () => {
    const BOOK: TrackDerivationContext = {
      isSubtitleImport: false, hasMediaCells: false, hasAudioCues: false, sequenceOrdered: true,
    }
    for (const extra of [{ hasSourceAudio: true }, { hasAudioCues: true }]) {
      expect(deriveDefaultTracks({ ...BOOK, ...extra }).map((t) => t.id)).toEqual([
        "source-subtitles", "source-audio", "target-audio",
      ])
    }
  })

  it("lets media cells win over the subtitle-import flag", () => {
    // A file cannot honestly be both; if both arrive true the caller is mid-
    // transition or holding a stale memo, and the legacy shape hides no row.
    expect(shape(deriveDefaultTracks({ isSubtitleImport: true, hasMediaCells: true, hasAudioCues: true })))
      .toEqual(DEFAULT_SHAPE)
  })

  it("does not resurrect target-subtitles on a media file that never derives it", () => {
    // The reserved-id rule from the outside: a delta naming a kind this file's
    // shape leaves out — written by a subtitle file, a newer build, or a hand-
    // edited meta — must not come back as a fake user-added row.
    const tracks = deriveTracksForFile(
      { trackOverrides: { "target-subtitles": { kind: "target-subtitles", name: "Impostor", order: 2 } } },
      MEDIA,
    )
    expect(shape(tracks)).toEqual(DEFAULT_SHAPE)
  })
})

describe("mergeTrackOverrides — no overrides", () => {
  it("returns the defaults verbatim for null, undefined and an empty map", () => {
    expect(shape(merge(null))).toEqual(DEFAULT_SHAPE)
    expect(shape(merge(undefined))).toEqual(DEFAULT_SHAPE)
    expect(shape(merge({}))).toEqual(DEFAULT_SHAPE)
  })

  it("an empty patch object is a no-op", () => {
    expect(shape(merge({ "source-subtitles": {}, "target-audio": {} }))).toEqual(DEFAULT_SHAPE)
  })
})

describe("mergeTrackOverrides — patching a default", () => {
  it("renames it", () => {
    const tracks = merge({ "source-subtitles": { name: "Dialogue text" } })
    expect(tracks[0].name).toBe("Dialogue text")
    expect(tracks[0].kind).toBe("source-subtitles") // identity untouched by a rename
    expect(shape(tracks).map((t) => t[0])).toEqual(["source-subtitles", "source-audio", "target-audio"])
  })

  it("reorders it, and the output is re-sorted", () => {
    const tracks = merge({ "source-subtitles": { order: 9 } })
    expect(shape(tracks).map((t) => t[0])).toEqual(["source-audio", "target-audio", "source-subtitles"])
    expect(tracks[2].order).toBe(9)
  })

  it("groups it", () => {
    const tracks = merge({ "target-audio": { groupId: "spanish" } })
    expect(tracks[2].groupId).toBe("spanish")
    expect(tracks[0].groupId).toBeNull()
  })

  it("ignores a kind written against a default id — the row's identity is derived", () => {
    const tracks = merge({ "source-subtitles": { kind: "target-audio", name: "Still subtitles" } })
    expect(tracks[0].kind).toBe("source-subtitles")
    expect(tracks[0].name).toBe("Still subtitles")
    expect(tracks).toHaveLength(3)
  })

  it("ignores a blank or whitespace-only name rather than drawing an empty label", () => {
    expect(merge({ "source-subtitles": { name: "" } })[0].name).toBe("Source text")
    expect(merge({ "source-subtitles": { name: "   " } })[0].name).toBe("Source text")
    expect(merge({ "source-subtitles": { name: "\n\t" } })[0].name).toBe("Source text")
  })

  it("applies a name verbatim — what is shown has to be what is stored", () => {
    expect(merge({ "source-subtitles": { name: " Dialogue " } })[0].name).toBe(" Dialogue ")
  })

  it("ignores a non-finite or non-numeric order", () => {
    expect(merge({ "source-subtitles": { order: Number.NaN } })[0].order).toBe(0)
    expect(merge({ "source-subtitles": { order: Number.POSITIVE_INFINITY } })[0].order).toBe(0)
    expect(merge({ "source-subtitles": { order: "3" } } as any)[0].order).toBe(0)
  })

  it("ignores a blank groupId", () => {
    expect(merge({ "source-subtitles": { groupId: "" } })[0].groupId).toBeNull()
    expect(merge({ "source-subtitles": { groupId: "  " } })[0].groupId).toBeNull()
  })

  it("accepts negative and fractional orders and sorts by them", () => {
    const tracks = merge({ "target-audio": { order: -1 }, "source-audio": { order: 0.5 } })
    expect(shape(tracks).map((t) => [t[0], t[3]])).toEqual([
      ["target-audio", -1],
      ["source-subtitles", 0],
      ["source-audio", 0.5],
    ])
  })

  it("cannot delete a default: nothing an override can say removes a row", () => {
    // Deletion is expressed by REMOVING the entry (server-side `patch: null`),
    // which returns the row to its pure default. There is no delete here.
    const tracks = merge({ "source-subtitles": { name: "", order: Number.NaN, groupId: "" } })
    expect(shape(tracks)).toEqual(DEFAULT_SHAPE)
  })
})

describe("mergeTrackOverrides — user-added tracks", () => {
  it("builds one, defaulting its name from the kind and its order below the defaults", () => {
    const tracks = merge({ "trk-a": { kind: "target-audio" } })
    expect(shape(tracks)[3]).toEqual(["trk-a", "target-audio", TRACK_KIND_LABELS["target-audio"], 4, null])
  })

  it("keeps an explicit name, order and groupId", () => {
    const tracks = merge({ "trk-a": { kind: "target-audio", name: "Spanish", order: 1.5, groupId: "es" } })
    expect(shape(tracks)).toEqual([
      ["source-subtitles", "source-subtitles", "Source text", 0, null],
      ["trk-a", "target-audio", "Spanish", 1.5, "es"],
      ["source-audio", "source-audio", "Source audio", 2, null],
      ["target-audio", "target-audio", "Target audio", 3, null],
    ])
  })

  it("stacks unordered new tracks after the defaults in id order", () => {
    const tracks = merge({ "trk-b": { kind: "target-audio" }, "trk-a": { kind: "target-audio" } })
    expect(shape(tracks).map((t) => [t[0], t[3]]).slice(3)).toEqual([
      ["trk-a", 4],
      ["trk-b", 5],
    ])
  })

  it("stacks them below a REORDERED default, not below where the defaults started", () => {
    const tracks = merge({ "source-subtitles": { order: 40 }, "trk-a": { kind: "source-subtitles" } })
    expect(tracks[3]).toMatchObject({ id: "trk-a", order: 41 })
  })

  it("assigns the same fallback orders whatever order the keys were written in", () => {
    // The same logical map reaches us from a locally built object and from
    // Postgres jsonb, which stores keys by length-then-bytes. Both must merge
    // identically.
    const a: PersistedTrackOverrides = { "trk-a": { kind: "target-audio" }, "trk-b": { kind: "target-audio" } }
    const b: PersistedTrackOverrides = { "trk-b": { kind: "target-audio" }, "trk-a": { kind: "target-audio" } }
    expect(shape(merge(a))).toEqual(shape(merge(b)))
  })

  it("drops an entry with no kind at all — there is nothing to draw it as", () => {
    const tracks = merge({ "trk-a": { name: "Mystery", order: 9 } })
    expect(shape(tracks)).toEqual(DEFAULT_SHAPE)
  })

  it("never resurrects a reserved default id as a user track", () => {
    // A caller handed a shortened defaults list must not get a fake "source-subtitles"
    // row built out of a delta.
    const tracks = mergeTrackOverrides(
      [{ id: "source-audio", kind: "source-audio", name: "Source audio", order: 0, groupId: null }],
      { "source-subtitles": { kind: "source-subtitles", name: "Impostor" } },
    )
    expect(shape(tracks)).toEqual([["source-audio", "source-audio", "Source audio", 0, null]])
  })
})

describe("mergeTrackOverrides — the kinds a user makes (stage 2)", () => {
  it("builds a folder", () => {
    const tracks = merge({ grp: { kind: "folder", name: "Dubs", order: 1.5 } })
    expect(shape(tracks)[1]).toEqual(["grp", "folder", "Dubs", 1.5, null])
  })

  it("builds an added audio track with its alignment and colour", () => {
    const tracks = merge({
      "trk-a": { kind: "audio", name: "Spanish VO", order: 4, sourceTrackId: "source-subtitles", color: "teal" },
    })
    expect(tracks[3]).toMatchObject({
      id: "trk-a",
      kind: "audio",
      sourceTrackId: "source-subtitles",
      color: "teal",
    })
  })

  // The set split, from the client side. DEFAULT_TRACK_IDS used to be an alias
  // of the kind list; re-aliasing it would reserve "folder" as a track id and
  // this entry would be silently dropped instead of drawn.
  it('treats "folder" as an ordinary track id, not a reserved one', () => {
    const tracks = merge({ folder: { kind: "audio", name: "Oddly named" } })
    expect(tracks.map((t) => t.id)).toContain("folder")
  })

  it("drops a self-reference rather than the track — it just aligns to nothing", () => {
    const tracks = merge({ "trk-a": { kind: "audio", sourceTrackId: "trk-a" } })
    expect(tracks[3]).toMatchObject({ id: "trk-a", sourceTrackId: null })
  })

  it("honours a colour on a DEFAULT track — the dub row is the first anyone recolours", () => {
    const tracks = merge({ "target-audio": { color: "fuchsia" } })
    expect(tracks[2]).toMatchObject({ id: "target-audio", color: "fuchsia" })
  })

  it("ignores kind and sourceTrackId on a default, whose identity and alignment are derived", () => {
    const tracks = merge({ "target-audio": { kind: "audio", sourceTrackId: "source-audio", name: "Dub" } })
    expect(tracks[2]).toMatchObject({ id: "target-audio", kind: "target-audio", name: "Dub" })
    // Absent, not null: a derived row never carried the field in the first
    // place, and the merge must not invent one to say "no".
    expect(tracks[2].sourceTrackId).toBeUndefined()
  })

  // AQU-2252 (Sam, Oct 29): every track sets its lines' lengths unless it was
  // made a layer, which is the only thing stored.
  it("carries an added audio track made a layer", () => {
    const tracks = merge({ "trk-a": { kind: "audio", name: "Music", setsLineLengths: false } })
    expect(tracks[3]).toMatchObject({ id: "trk-a", setsLineLengths: false })
  })

  it("leaves an added audio track setting lengths by default — absent, not invented", () => {
    const tracks = merge({ "trk-a": { kind: "audio", name: "Boaz" } })
    expect(tracks[3].setsLineLengths).toBeUndefined()
  })

  it("ignores the switch on the main track, which always sets its lines' lengths", () => {
    const tracks = merge({ "target-audio": { setsLineLengths: false } as never })
    expect(tracks[2].setsLineLengths).toBeUndefined()
  })

  it("ignores the switch on a folder, which holds no takes", () => {
    const tracks = merge({ grp: { kind: "folder", name: "Dubs", setsLineLengths: false } })
    expect(tracks.find((t) => t.id === "grp")!.setsLineLengths).toBeUndefined()
  })

  // The palette is this build's rendering, not the contract — see
  // PersistedTrackPatch.color. An id from a newer client has to survive the
  // merge intact so the renderer is the one that decides to fall back.
  it("carries a palette id this build has never heard of straight through", () => {
    const tracks = merge({ "trk-a": { kind: "audio", color: "ultramarine-2" } })
    expect(tracks[3]).toMatchObject({ color: "ultramarine-2" })
  })
})

describe("mergeTrackOverrides — forward compatibility", () => {
  it("drops a kind this build has never heard of, and leaves the stored map untouched", () => {
    // THE invariant: a newer client's track is invisible here, never destroyed.
    // Emitters only ever write per-track deltas, so nothing this build does can
    // write this map back without the entry.
    const overrides: PersistedTrackOverrides = {
      "trk-chars": { kind: "characters", name: "Characters", order: 5, groupId: "cast" },
      "trk-es": { kind: "target-audio", name: "Spanish" },
    }
    const snapshot = JSON.parse(JSON.stringify(overrides))
    const tracks = mergeTrackOverrides(deriveDefaultTracks(), overrides)
    expect(shape(tracks).map((t) => t[0])).toEqual(["source-subtitles", "source-audio", "target-audio", "trk-es"])
    expect(overrides).toEqual(snapshot)
    expect(Object.keys(overrides)).toEqual(["trk-chars", "trk-es"])
  })

  it("an unknown kind does not consume a fallback order slot", () => {
    const tracks = merge({ "trk-a": { kind: "characters" }, "trk-b": { kind: "target-audio" } })
    expect(tracks[3]).toMatchObject({ id: "trk-b", order: 4 })
  })
})

describe("mergeTrackOverrides — total order", () => {
  it("breaks a tie between defaults by their derived sequence, not by id", () => {
    // "source-audio" < "source-subtitles" by code point, so an id-first tie-break would
    // flip the two rows on screen for no reason the user asked for. The override
    // has to name Source audio's CURRENT seat (2 since stage 3, 1 before it) or
    // this stops being a tie and the case passes while asserting nothing.
    const tracks = merge({ "source-subtitles": { order: 2 } })
    expect(shape(tracks).map((t) => t[0])).toEqual(["source-subtitles", "source-audio", "target-audio"])
  })

  it("puts a default before a user track on the same order", () => {
    const tracks = merge({ "aaa-track": { kind: "source-subtitles", order: 0 } })
    expect(shape(tracks).map((t) => t[0])).toEqual(["source-subtitles", "aaa-track", "source-audio", "target-audio"])
  })

  it("breaks a tie between user tracks by id ascending", () => {
    const tracks = merge({
      "trk-z": { kind: "target-audio", order: 7 },
      "trk-a": { kind: "target-audio", order: 7 },
    })
    expect(shape(tracks).map((t) => t[0]).slice(3)).toEqual(["trk-a", "trk-z"])
  })

  it("is stable across repeated merges of the same data", () => {
    // 2 is Source audio's derived seat, so all four rows below tie on it —
    // the widest tie the merge has to keep still.
    const overrides: PersistedTrackOverrides = {
      "trk-a": { kind: "target-audio", order: 2 },
      "trk-b": { kind: "target-audio", order: 2 },
      "source-subtitles": { order: 2 },
    }
    const first = shape(merge(overrides))
    expect(shape(merge(overrides))).toEqual(first)
    expect(first.map((t) => t[0])).toEqual(["source-subtitles", "source-audio", "trk-a", "trk-b", "target-audio"])
  })
})

describe("mergeTrackOverrides — totality on malformed input", () => {
  it("survives entries that are not objects", () => {
    const tracks = merge({ a: null, b: "nope", c: 7, d: [], "source-subtitles": { name: "Kept" } } as any)
    expect(shape(tracks).map((t) => t[0])).toEqual(["source-subtitles", "source-audio", "target-audio"])
    expect(tracks[0].name).toBe("Kept")
  })

  it("survives an overrides value that is not a map at all", () => {
    expect(shape(merge([] as any))).toEqual(DEFAULT_SHAPE)
    expect(shape(merge("nope" as any))).toEqual(DEFAULT_SHAPE)
    expect(shape(merge(7 as any))).toEqual(DEFAULT_SHAPE)
  })

  it("does not treat inherited keys as a known kind", () => {
    expect(shape(merge({ "trk-a": { kind: "constructor" } } as any))).toEqual(DEFAULT_SHAPE)
    expect(shape(merge({ "trk-b": { kind: "toString" } } as any))).toEqual(DEFAULT_SHAPE)
  })
})

describe("mergeTrackOverrides — never mutates its inputs", () => {
  it("leaves the defaults array and its members alone", () => {
    const defaults = deriveDefaultTracks()
    const snapshot = JSON.parse(JSON.stringify(defaults))
    const tracks = mergeTrackOverrides(defaults, { "source-subtitles": { name: "Renamed", order: 99 } })
    expect(defaults).toEqual(snapshot)
    expect(tracks[2]).not.toBe(defaults[0])
    tracks.push({ id: "later", kind: "source-subtitles", name: "Later", order: 100, groupId: null })
    expect(defaults).toHaveLength(3)
  })

  it("leaves the overrides map alone", () => {
    const overrides: PersistedTrackOverrides = {
      "source-subtitles": { name: "Renamed" },
      "trk-a": { kind: "target-audio" },
    }
    const snapshot = JSON.parse(JSON.stringify(overrides))
    mergeTrackOverrides(deriveDefaultTracks(), overrides)
    expect(overrides).toEqual(snapshot)
  })
})

describe("deriveTracksForFile", () => {
  it("gives a fileless caller the three defaults", () => {
    expect(shape(deriveTracksForFile(null))).toEqual(DEFAULT_SHAPE)
    expect(shape(deriveTracksForFile(undefined))).toEqual(DEFAULT_SHAPE)
    expect(shape(deriveTracksForFile())).toEqual(DEFAULT_SHAPE)
  })

  it("gives a file with no overrides the three defaults", () => {
    expect(shape(deriveTracksForFile({}))).toEqual(DEFAULT_SHAPE)
    expect(shape(deriveTracksForFile({ trackOverrides: null }))).toEqual(DEFAULT_SHAPE)
    expect(shape(deriveTracksForFile({ trackOverrides: {} }))).toEqual(DEFAULT_SHAPE)
  })

  it("runs the file's own overrides through the merge", () => {
    const tracks = deriveTracksForFile({ trackOverrides: { "source-audio": { name: "Production sound" } } })
    expect(tracks[1].name).toBe("Production sound")
  })

  it("threads the context through, so the overrides land on the file's own rows", () => {
    const tracks = deriveTracksForFile(
      { trackOverrides: { "target-subtitles": { name: "Armenian" } } },
      SUBTITLE_IMPORT,
    )
    expect(shape(tracks)).toEqual([
      ["source-subtitles", "source-subtitles", "Source text", 0, null],
      ["target-subtitles", "target-subtitles", "Armenian", 1, null],
      ["target-audio", "target-audio", "Target audio", 3, null],
    ])
  })
})

describe("a YouTube film linked with no lines yet (Nov 8)", () => {
  it("draws no Source audio row: the film's sound is the film track's", () => {
    const ids = deriveDefaultTracks({
      isSubtitleImport: false, hasMediaCells: false, hasAudioCues: false, sequenceOrdered: false,
      hasLinkedFilm: true, hasSourceAudio: false,
    }).map((t) => t.id)
    expect(ids).not.toContain("source-audio")
    expect(ids).toEqual(["source-subtitles", "target-audio"])
  })
  it("with a recording of its own, the Source audio row is drawn", () => {
    const ids = deriveDefaultTracks({
      isSubtitleImport: false, hasMediaCells: false, hasAudioCues: false, sequenceOrdered: false,
      hasLinkedFilm: true, hasSourceAudio: true,
    }).map((t) => t.id)
    expect(ids).toContain("source-audio")
  })
  it("a time-ordered file with no film keeps the three rows it always had", () => {
    expect(deriveDefaultTracks({
      isSubtitleImport: false, hasMediaCells: false, hasAudioCues: false, sequenceOrdered: false,
    }).map((t) => t.id)).toEqual(["source-subtitles", "source-audio", "target-audio"])
  })
})

describe("track volume (AQU-2664)", () => {
  it("carries a stored volume onto a default row and an added track", () => {
    const tracks = mergeTrackOverrides(deriveDefaultTracks(), {
      "target-audio": { volumeDb: -9 },
      "trk-music": { kind: "audio", name: "Music", volumeDb: 3.5 },
    })
    expect(tracks.find((tr) => tr.id === "target-audio")?.volumeDb).toBe(-9)
    expect(tracks.find((tr) => tr.id === "trk-music")?.volumeDb).toBe(3.5)
  })

  it("reads an unusable or out-of-range volume as none, and clamps nothing silently", () => {
    const tracks = mergeTrackOverrides(deriveDefaultTracks(), {
      "target-audio": { volumeDb: Number.NaN },
      "trk-a": { kind: "audio", name: "A", volumeDb: "3" as unknown as number },
      "trk-b": { kind: "audio", name: "B", volumeDb: 40 },
    })
    for (const id of ["target-audio", "trk-a", "trk-b"]) expect(tracks.find((tr) => tr.id === id)?.volumeDb).toBeUndefined()
  })

  it("has no volume (0 dB) on a track nobody set", () => {
    expect(deriveTracksForFile(null).every((tr) => tr.volumeDb === undefined)).toBe(true)
  })
})

describe("COMEANDSEE batch 1: the Dub and its Subtitles file (boards 9, 18)", () => {
  it("names a Dub's source row Source cues (D1), same kind, id and seat", () => {
    const rows = deriveDefaultTracks({ ...SUBTITLE_IMPORT, isDub: true })
    expect(rows.map((r) => [r.id, r.name])).toEqual([
      ["source-subtitles", SOURCE_CUES_TRACK_NAME],
      ["target-subtitles", "Target text"],
      ["target-audio", "Target audio"],
    ])
  })

  it("a rename still wins over the Dub's derived name", () => {
    const rows = deriveTracksForFile(
      { trackOverrides: { "source-subtitles": { name: "Heard" } } },
      { ...SUBTITLE_IMPORT, isDub: true },
    )
    expect(rows[0].name).toBe("Heard")
  })

  it("draws no Target audio row on a Subtitles file that records on its Dub (D3)", () => {
    const rows = deriveDefaultTracks({ ...SUBTITLE_IMPORT, recordsElsewhere: true })
    expect(rows.map((r) => r.id)).toEqual(["source-subtitles", "target-subtitles"])
  })

  it("leaves every other shape as it was", () => {
    expect(deriveDefaultTracks({ ...MEDIA, recordsElsewhere: true, isDub: true }).map((r) => r.name))
      .toEqual(deriveDefaultTracks(MEDIA).map((r) => r.name))
  })
})
