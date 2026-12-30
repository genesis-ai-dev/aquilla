import { describe, it, expect } from "vitest"
import JSZip from "jszip"
import { exportAudioByCharacter, type ExportAudioArgs } from "./audio-by-character"
import { MANIFEST_NAME } from "./as-heard/write"
import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"

// AQU-2488 (Sam, Nov 9): By character is Stems per character, written from
// the list of what plays when. These fixtures are a dubbing episode (lines
// with times), following its source — the file's clock is the film's.

function cell(over: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f", original: "", translated: "", context: "", group: "",
    type: "cue", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
  }
}

const SETTINGS: ProjectTtsSettings = {
  voices: [{ id: "v-mary", name: "Mary", color: "#ec4899" }, { id: "v-john", name: "John" }],
  castAssignments: { c1: "v-mary", c2: "v-john" },
}

const RATE = 48000

/** One second of full-scale tone, so its position is unmistakable. */
const oneSecond = () => new Float32Array(RATE).fill(1)
/** That tone in a stem. AQU-2488 (second review, Nov 9): a stem is its
 *  recordings unless its own sound would pass full scale, and full scale
 *  itself does not, so the tone is written as recorded. */
const HEARD = 32767

/** A line with a one-second take on the main track. */
const timed = (id: string, startTime: number, endTime: number, ext = "wav") =>
  cell({
    id,
    startTime,
    endTime,
    selectedAudioId: `a-${id}`,
    attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.${ext}`, type: `audio/${ext}`, durationMs: 1000 } },
  })

const run = (over: Partial<ExportAudioArgs> & Pick<ExportAudioArgs, "cells">) =>
  exportAudioByCharacter({
    settings: SETTINGS,
    projectId: "p1",
    langCode: "swh",
    timing: "source",
    fetchBytes: async () => new Uint8Array([1, 2, 3, 4]),
    decode: async () => oneSecond(),
    ...over,
  })

/** The audio files in the zip (the list beside them, manifest.csv, apart). */
async function stemNames(blob: Blob): Promise<string[]> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  return Object.keys(zip.files).filter((n) => n !== MANIFEST_NAME)
}

describe("exportAudioByCharacter", () => {
  it("produces a zip with one WAV per character, sanitized filenames, and the list beside them", async () => {
    const result = await run({ cells: [timed("c1", 1, 2), timed("c2", 5, 6)] })
    expect(result.skipped).toBe(0)
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    // AQU-2488: one list in every zip.
    expect(Object.keys(zip.files).sort()).toEqual([MANIFEST_NAME, "swh_Mary.wav", "swh_John.wav"].sort())
    const rows = (await zip.file(MANIFEST_NAME)!.async("string")).trim().split("\n")
    expect(rows).toHaveLength(3)
    // file, line, character: the columns By line has always started with.
    expect(rows[1].split(",").slice(0, 3)).toEqual(["swh_Mary.wav", "1", "Mary"])
  })

  it("prefers the lossless WAV sibling for generated webm clips, with fallback", async () => {
    const cells = [
      // Generated voice, compressed primary → the .wav sibling should be
      // fetched first (meeting 2026-08-05: exports are ALWAYS lossless).
      cell({
        id: "c1",
        startTime: 1,
        endTime: 2,
        selectedGeneratedVoiceAudioId: "gen-1.webm",
        attachments: { "gen-1.webm": { url: "frontier-audio://gen-1.webm", type: "audio/webm", durationMs: 1000 } },
      }),
      // Mic take — webm too, but never eligible; fetched as-is.
      cell({
        id: "c2",
        startTime: 5,
        endTime: 6,
        selectedAudioId: "take-2.webm",
        attachments: { "take-2.webm": { url: "frontier-audio://take-2.webm", type: "audio/webm", durationMs: 1000 } },
      }),
    ]
    const fetched: string[] = []
    const result = await run({
      cells,
      fetchBytes: async ({ audioId, ext }) => {
        fetched.push(`${audioId}.${ext}`)
        return new Uint8Array([1, 2, 3, 4])
      },
    })
    expect(result.skipped).toBe(0)
    // Each is asked for once (the take is fetched ahead while the voice decodes).
    expect(fetched.sort()).toEqual(["gen-1.wav", "take-2.webm"])
  })

  it("falls back to the compressed bytes when the WAV sibling is missing", async () => {
    const cells = [
      cell({
        id: "c1",
        startTime: 1,
        endTime: 2,
        selectedGeneratedVoiceAudioId: "gen-1.webm",
        attachments: { "gen-1.webm": { url: "frontier-audio://gen-1.webm", type: "audio/webm", durationMs: 1000 } },
      }),
    ]
    const fetched: string[] = []
    const result = await run({
      cells,
      fetchBytes: async ({ audioId, ext }) => {
        fetched.push(`${audioId}.${ext}`)
        if (ext === "wav") throw Object.assign(new Error("audio not found (404)"), { status: 404 })
        return new Uint8Array([1, 2, 3, 4])
      },
    })
    expect(result.skipped).toBe(0) // a sibling miss is not a skipped clip
    expect(fetched).toEqual(["gen-1.wav", "gen-1.webm"])
  })

  it("skips characters with no audio and reports zero entries cleanly", async () => {
    const result = await run({
      cells: [cell({ id: "c1" })],
      fetchBytes: async () => new Uint8Array(),
      decode: async () => new Float32Array(),
    })
    expect(result.skipped).toBe(0)
    expect(await stemNames(result.blob)).toHaveLength(0)
  })
})

// ── Counting what came out ───────────────────────────────────────────────
//
// An empty zip is still a perfectly valid archive, and handing one to someone
// as a download reads as success. Episode 302's export did exactly that, and
// the cause turned out to be upstream (it was fed the subtitle rows, which
// carry no audio, instead of the cue cells where takes live). The counts let
// the caller refuse instead of downloading nothing.

describe("saying what actually came out", () => {
  it("reports zero characters and zero clips when no cell has audio", async () => {
    const result = await run({ cells: [cell({ id: "c1" }), cell({ id: "c2" })] })
    expect(result.clips).toBe(0)
    expect(result.characters).toBe(0)
    // …and the blob is still a real archive with no audio in it.
    expect(await stemNames(result.blob)).toEqual([])
  })

  it("distinguishes 'nothing to export' from 'everything failed to decode'", async () => {
    const result = await run({
      cells: [timed("c1", 1, 2)],
      fetchBytes: async () => { throw new Error("gone") },
    })
    // There WAS something to export; it just could not be read.
    expect(result.clips).toBe(1)
    expect(result.characters).toBe(0)
    expect(result.skipped).toBe(1)
    expect(result.skippedClips).toEqual([{ cellId: "c1", audioId: "a-c1", reason: "audio failed: gone" }])
  })

  it("counts the characters it actually wrote", async () => {
    const result = await run({ cells: [timed("c1", 1, 2), timed("c2", 5, 6)] })
    expect(result.characters).toBe(2)
    expect(result.clips).toBe(2)
  })

  it("names the files by the RESOLVED character, not the voice", async () => {
    const result = await run({ cells: [timed("c1", 1, 2)], resolveName: () => "MARY MAGDALENE'S FATHER" })
    // …sanitized for the filesystem, but recognisably the character.
    expect(await stemNames(result.blob)).toEqual(["swh_MARY_MAGDALENE_S_FATHER.wav"])
  })

  it("AQU-2488: keeps a character's name in its own script", async () => {
    // It used to come out as `swh_unnamed.wav`.
    const result = await run({ cells: [timed("c1", 1, 2)], resolveName: () => "مريم المجدلية" })
    expect(await stemNames(result.blob)).toEqual(["swh_مريم_المجدلية.wav"])
  })
})

// ── The zip is a DAW deliverable, not a scrapbook (2026-08-18) ────────────
//
// These read the bytes back out of the archive, because the whole complaint
// about the old export was invisible from its counts: it wrote a WAV per
// character and reported success, and what was inside was every take glued
// together with the timing thrown away.

/** Pull one entry out of the zip and read its RIFF header + samples. */
async function readWav(blob: Blob, name: string) {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const file = zip.file(name)
  if (!file) throw new Error(`no entry ${name} in ${Object.keys(zip.files).join(", ")}`)
  const bytes = await file.async("uint8array")
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const sampleRate = view.getUint32(24, true)
  const dataBytes = view.getUint32(40, true)
  const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + 44 + dataBytes))
  return { sampleRate, samples }
}

describe("what is actually inside the zip", () => {
  it("places each take at its own second, on silence, from 0:00", async () => {
    const result = await run({ cells: [timed("c1", 10, 11)], resolveName: () => "JESUS" })
    const { sampleRate, samples } = await readWav(result.blob, "swh_JESUS.wav")
    expect(sampleRate).toBe(RATE)
    // Ten seconds of silence, then the line — not a file that opens with it.
    expect(samples[0]).toBe(0)
    expect(samples[RATE * 10 - 1]).toBe(0)
    expect(samples[RATE * 10]).toBe(HEARD)
    expect(samples[RATE * 11 - 1]).toBe(HEARD)
    // AQU-2488: every stem is as long as the export — here the end of the last
    // line. (It used to stop a quarter second after this character's last
    // take, so stems had different lengths.)
    expect(samples.length).toBe(RATE * 11)
  })

  it("gives two characters tracks that line up with each other, and are the same length", async () => {
    // Drop both onto adjacent DAW tracks and the conversation is intact.
    const result = await run({
      cells: [timed("c1", 2, 3), timed("c2", 30, 31)],
      resolveName: (c) => (c.id === "c1" ? "JESUS" : "THOMAS"),
    })
    const jesus = await readWav(result.blob, "swh_JESUS.wav")
    const thomas = await readWav(result.blob, "swh_THOMAS.wav")
    expect(jesus.samples[RATE * 2]).toBe(HEARD)
    expect(thomas.samples[RATE * 30]).toBe(HEARD)
    // Thomas's file still begins at 0:00 — it is silence up to his line.
    expect(thomas.samples[0]).toBe(0)
    expect(thomas.samples[RATE * 2]).toBe(0)
    // AQU-2488 (E3): all the same length. Jesus's used to end at 3.25 s.
    expect(jesus.samples.length).toBe(RATE * 31)
    expect(thomas.samples.length).toBe(RATE * 31)
  })

  it("AQU-2488 (E2): lasts as long as the film when the file's clock runs that long", async () => {
    const result = await run({ cells: [timed("c1", 2, 3)], resolveName: () => "JESUS", clockLengthSec: 40 })
    expect((await readWav(result.blob, "swh_JESUS.wav")).samples.length).toBe(RATE * 40)
  })

  it("names entries by episode, language and character", async () => {
    const result = await run({ cells: [timed("c1", 1, 2)], fileBase: "The Chosen 101", resolveName: () => "JESUS" })
    expect(await stemNames(result.blob)).toEqual(["The_Chosen_101_swh_JESUS.wav"])
  })

  it("counts a take with no timing as unplaceable rather than exporting it wrong", async () => {
    // The old export glued it on the end, which put words somewhere they were
    // never spoken. Following the source there is nowhere honest to put it,
    // so it is reported.
    const untimedLine = cell({
      id: "c2",
      selectedAudioId: "a-c2",
      attachments: { "a-c2": { url: "frontier-audio://a-c2.wav", type: "audio/wav", durationMs: 1000 } },
    })
    const result = await run({ cells: [timed("c1", 5, 6), untimedLine], resolveName: () => "JESUS" })
    expect(result.untimed).toBe(1)
    const { samples } = await readWav(result.blob, "swh_JESUS.wav")
    // Only the timed line is in there: 6 s, not 7 s of audio.
    expect(samples.length).toBe(RATE * 6)
  })

  it("AQU-2488: a Bible book, whose lines have no times, gets stems too — it follows its recordings", async () => {
    // It used to fail with "None of the N recordings could be read".
    const verse = (id: string) =>
      cell({
        id,
        selectedAudioId: `a-${id}`,
        attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.wav`, type: "audio/wav", durationMs: 1000 } },
      })
    const result = await run({
      cells: [verse("v1"), verse("v2")],
      timing: "recordings",
      resolveName: (c) => (c.id === "v1" ? "NARRATOR" : "EVE"),
    })
    expect(result).toMatchObject({ characters: 2, untimed: 0, skipped: 0 })
    const narrator = await readWav(result.blob, "swh_NARRATOR.wav")
    const eve = await readWav(result.blob, "swh_EVE.wav")
    // The verses end to end, as Play plays them; both stems two seconds long.
    expect([narrator.samples.length, eve.samples.length]).toEqual([RATE * 2, RATE * 2])
    expect([narrator.samples[RATE * 0.5], narrator.samples[RATE * 1.5]]).toEqual([HEARD, 0])
    expect([eve.samples[RATE * 0.5], eve.samples[RATE * 1.5]]).toEqual([0, HEARD])
  })

  it("leaves an untimed take out BEFORE fetching it", async () => {
    // A Bible book is a thousand takes with no start time between them.
    // Downloading and decoding every one only to leave it out was minutes of
    // work for a refusal — and the refusal has to be able to say why.
    const fetched: string[] = []
    const verse = (id: string) =>
      cell({
        id,
        selectedAudioId: `a-${id}`,
        attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.wav`, type: "audio/wav" } },
      })
    const progress: [number, number][] = []
    const result = await exportAudioByCharacter({
      cells: [verse("v1"), verse("v2")],
      // AQU-2488: a file that follows its source; one following its
      // recordings gives every take a place.
      timing: "source",
      settings: SETTINGS,
      projectId: "p1",
      langCode: "swh",
      fetchBytes: async ({ audioId }) => {
        fetched.push(audioId)
        return new Uint8Array([1, 2, 3, 4])
      },
      decode: async () => oneSecond(),
      resolveName: () => "LUKE",
      onProgress: (d, t) => progress.push([d, t]),
    })
    expect(fetched).toEqual([])
    expect(result).toMatchObject({ clips: 2, untimed: 2, skipped: 0, characters: 0 })
    // AQU-2488: progress counts the recordings the export places; none here.
    expect(progress).toEqual([])
  })

  // ── The mix contains what you hear (Sam, 2026-08-27) ─────────────────────
  //
  // `startSec` is the take's AUDIBLE start — anchor plus head trim — so laying
  // the whole recording there put every take late by exactly its head trim,
  // with the trimmed material audible in front of it. `take-margins.ts` gives
  // every recorded take one at birth, so this was nearly every take in the
  // deliverable, and no fixture in this file set a trim before today.
  it("lays only the audible part of a trimmed take, at the second the timeline draws it", async () => {
    const trimmedCell = cell({
      id: "c1", startTime: 10, endTime: 12,
      selectedAudioId: "a1",
      attachments: {
        // A one-second clip, of which the middle half second is audible.
        a1: { url: "frontier-audio://a1.wav", type: "audio/wav", durationMs: 1000, trimStartMs: 250, trimEndMs: 750 },
      },
    })
    const result = await run({
      cells: [trimmedCell],
      // Ramp, so which slice landed is identifiable rather than just its length.
      decode: async () => Float32Array.from({ length: RATE }, (_, i) => i / RATE),
      resolveName: () => "PETER",
    })
    const { samples } = await readWav(result.blob, "swh_PETER.wav")
    // Audible from 10.25s (anchor 10 + 250 ms head trim) …
    expect(samples[RATE * 10 + RATE * 0.25 - 1]).toBe(0)
    expect(samples[RATE * 10 + RATE * 0.25]).toBeGreaterThan(0)
    // …and the first sample laid is the one at 250 ms into the clip, not 0.
    expect(samples[RATE * 10 + RATE * 0.25]).toBeCloseTo(Math.round(0.25 * 32767), -2)
    // …for half a second, then silence.
    expect(samples[RATE * 10 + RATE * 0.74]).toBeGreaterThan(0)
    expect(samples[RATE * 10 + RATE * 0.76] ?? 0).toBe(0)
  })

  // The other half of the same change: two cells CAN share one audio id and
  // still be different audio, because an imported file is split per cue by
  // giving each cell its own window into it (`attach-media.ts`). Collapsing
  // those exported one cue's slice for all of them.
  it("keeps two slices of one imported clip apart", async () => {
    const shared = (trimStartMs: number, trimEndMs: number) => ({
      url: "frontier-audio://import.wav", type: "audio/wav", durationMs: 1000, trimStartMs, trimEndMs,
    })
    const decodes: number[] = []
    const result = await run({
      cells: [
        cell({ id: "c1", startTime: 5, endTime: 6, selectedAudioId: "import", attachments: { import: shared(0, 250) } }),
        cell({ id: "c2", startTime: 30, endTime: 31, selectedAudioId: "import", attachments: { import: shared(750, 1000) } }),
      ],
      decode: async () => { decodes.push(1); return oneSecond() },
      resolveName: () => "CROWD",
    })
    // Still ONE fetch and decode — the recording is decoded once for every
    // clip that plays it.
    expect(decodes).toHaveLength(1)
    const { samples } = await readWav(result.blob, "swh_CROWD.wav")
    // But TWO placements, each a quarter second long, at their own cues.
    expect(samples[RATE * 5]).toBe(HEARD)
    expect(samples[RATE * 5 + RATE * 0.3] ?? 0).toBe(0)
    expect(samples[RATE * 30 + RATE * 0.75]).toBe(HEARD)
  })

  // ── How long the stems run ───────────────────────────────────────────────
  //
  // AQU-2488: every stem runs the length of the export: to the end of the
  // last line or of the last take, whichever is later. (Each character's
  // track used to end a quarter second after its own last take or line.)
  const trackSeconds = (samples: Int16Array) => samples.length / RATE

  it("runs to the end of the LINE when the take stops short of it", async () => {
    // A one-second take on a four-second line. The track should hold the line,
    // not stop a moment after the voice does.
    const short = cell({
      id: "c1", startTime: 10, endTime: 14,
      selectedAudioId: "a1",
      attachments: { a1: { url: "frontier-audio://a1.wav", type: "audio/wav", durationMs: 1000 } },
    })
    const result = await run({ cells: [short], resolveName: () => "PETER" })
    const { samples } = await readWav(result.blob, "swh_PETER.wav")
    // 14 s of line — NOT 11 s, which is where the audio stops.
    expect(trackSeconds(samples)).toBeCloseTo(14, 2)
  })

  it("runs to the end of the AUDIO when a take overruns its line", async () => {
    const overrun = cell({
      id: "c1", startTime: 10, endTime: 11,
      selectedAudioId: "a1",
      attachments: { a1: { url: "frontier-audio://a1.wav", type: "audio/wav", durationMs: 3000 } },
    })
    const result = await run({
      cells: [overrun],
      decode: async () => new Float32Array(RATE * 3).fill(1),
      resolveName: () => "PETER",
    })
    const { samples } = await readWav(result.blob, "swh_PETER.wav")
    // Losing recorded audio to save silence is the wrong trade in a mix.
    expect(trackSeconds(samples)).toBeCloseTo(13, 2)
    expect(samples[RATE * 12.5]).toBe(HEARD)
  })

  // Two characters whose names differ only by case are two files to this
  // sanitiser and ONE file to macOS and Windows, so the second replaced the
  // first on extraction (2026-08-27). Same rule as the per-line folder names.
  it("keeps two characters apart when their names differ only by case", async () => {
    const result = await run({
      cells: [timed("c1", 5, 6), timed("c2", 9, 10)],
      resolveName: (c) => (c.id === "c1" ? "Jesus" : "JESUS"),
    })
    const names = (await stemNames(result.blob)).sort()
    expect(names).toHaveLength(2)
    // Distinct even once the filesystem folds their case.
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(2)
    expect(result.characters).toBe(2)
  })

  it("places a take shared by several lines ONCE, at the earliest of them", async () => {
    // A combined "voice together" clip hangs off every cell it covers. The old
    // export concatenated it once per cell; placed on a timeline that would be
    // three copies stacked on themselves, three times too loud.
    const shared = { url: "frontier-audio://combined.wav", type: "audio/wav", durationMs: 1000 }
    const decodes: number[] = []
    const result = await run({
      cells: [
        cell({ id: "c1", startTime: 20, endTime: 21, selectedAudioId: "combined", attachments: { combined: shared } }),
        cell({ id: "c2", startTime: 12, endTime: 13, selectedAudioId: "combined", attachments: { combined: shared } }),
      ],
      decode: async () => { decodes.push(1); return new Float32Array(RATE).fill(0.5) },
      resolveName: () => "CROWD",
    })
    expect(decodes).toHaveLength(1) // fetched and decoded once, as before
    const { samples } = await readWav(result.blob, "swh_CROWD.wav")
    expect(samples[RATE * 12]).toBe(16384) // the earliest covering cue, not doubled in amplitude
    expect(samples[RATE * 20]).toBe(0)     // NOT a second copy
    expect(result.clips).toBe(1)
  })
})

// AQU-2595 (review, Nov 19): the language is typed by a person and starts
// every stem's name. A "/" or "\" in it made a folder of the zip
// (`MAT_a/b_JESUS.wav`), and a ".." a step up. Cleaned once, where the
// prefix is built, by the rule clipFileStem uses: each becomes "_".
describe("a language name holding a slash, a backslash or '..' (AQU-2595)", () => {
  it.each(["a/b", "a\\b", "..", "x/../../y"])("names every stem in the zip's top folder, with %s", async (langCode) => {
    const result = await run({ cells: [timed("c1", 0, 1)], langCode, fileBase: "MAT" })
    const names = await stemNames(result.blob)
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      expect(name).not.toMatch(/[\\/]/)
      expect(name).not.toContain("..")
      expect(name.startsWith("MAT_")).toBe(true)
    }
  })

  it("keeps a language name in another script whole", async () => {
    const names = await stemNames((await run({ cells: [timed("c1", 0, 1)], langCode: "عربي", fileBase: "MAT" })).blob)
    expect(names).toEqual(["MAT_عربي_Mary.wav"])
  })
})
