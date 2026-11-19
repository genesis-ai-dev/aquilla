// One file per recording, carrying its own timing. (AQU-646, 2026-08-18)
//
// The second of codex-editor's two audio shapes. The character export is for
// whoever mixes the episode; this is for whoever reviews it — and the thing it
// must never do is hand over a folder of audio that has forgotten where any of
// it belongs.
//
// AQU-2488 (Sam, Nov 9): By line is Clips, written from the list of what plays
// when (lib/export/as-heard). Everything here goes through the export a person
// presses; the placing helpers these tests used to call are gone. Where an
// expectation changed by design, a comment on the case says what changed.

import { describe, expect, it } from "vitest"
import JSZip from "jszip"

import { exportAudioPerLine, type ExportPerLineArgs } from "./audio-per-line"
import { buildBextPayload, withBwfTimestamp } from "./audio-bwf"
import { timecode } from "./as-heard/write"
import type { AsHeardTrack } from "./as-heard/list"
import { MAIN, timedLine, withCutTake } from "./as-heard/test-lines"
import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"

const SETTINGS: ProjectTtsSettings = {
  voices: [{ id: "v-mary", name: "Mary" }],
  castAssignments: {},
}

function cell(over: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f1", original: "", translated: "", context: "", group: "",
    type: "cue", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
  } as CellData
}

/** A line with a one-second take on the main track. */
const withTake = (id: string, startTime: number, ext = "wav", over: Record<string, unknown> = {}) =>
  cell({
    id,
    startTime,
    endTime: startTime + 1,
    selectedAudioId: `a-${id}`,
    attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.${ext}`, type: "audio", durationMs: 1000, ...over } },
  } as Partial<CellData>)

/** A minimal but real RIFF/WAVE: header, `fmt `, `data`. */
function makeWav(dataBytes = 8, sampleRate = 48000): Uint8Array {
  const bytes = new Uint8Array(12 + 8 + 16 + 8 + dataBytes)
  const view = new DataView(bytes.buffer)
  const tag = (at: number, s: string) => { for (let i = 0; i < 4; i += 1) view.setUint8(at + i, s.charCodeAt(i)) }
  tag(0, "RIFF"); view.setUint32(4, bytes.length - 8, true); tag(8, "WAVE")
  tag(12, "fmt "); view.setUint32(16, 16, true)
  // A REAL `fmt ` body. It used to be left as zeros — the tag and the size were
  // written and the 16 bytes after them never filled — which was invisible
  // while nothing read it, and would have made every frame-width calculation
  // see a blockAlign of 0 the moment something did (2026-08-27).
  view.setUint16(20, 1, true)      // audioFormat: PCM
  view.setUint16(22, 1, true)      // channels: mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)  // byteRate = rate * blockAlign
  view.setUint16(32, 2, true)      // blockAlign: 1 channel * 16 bits
  view.setUint16(34, 16, true)     // bitsPerSample
  tag(36, "data"); view.setUint32(40, dataBytes, true)
  for (let i = 0; i < dataBytes; i += 1) view.setUint8(44 + i, i + 1)
  return bytes
}

/** Stored bytes that are not a WAV (a webm mic take). */
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4])

/** Every take decodes to one second of 48 kHz audio. */
const oneSecond = async () => new Float32Array(48_000).fill(0.25)

/** What every case hands the export unless it says otherwise: a file that
 *  follows its source, stored WAVs, a decoder for whatever needs one. */
const base = {
  settings: SETTINGS,
  projectId: "p1",
  langCode: "es",
  timing: "source",
  decode: oneSecond,
  fetchBytes: async () => makeWav(),
} satisfies Partial<ExportPerLineArgs>

// AQU-2488 (Sam, Nov 10): one list, one clock: start and end are where the
// take plays. `track` is there only when the files are in a folder per track.
// AQU-2488 (second review, Nov 9): one row per file, the lines voiced
// together with a file's line in its `also_lines` (and shared-lines.csv).
// AQU-2488 (fifth review, Nov 10): and the line's own times in its source.
const MANIFEST_HEADER =
  "file,line,character,start,end,start_seconds,end_seconds,source_start,source_end,source_start_seconds,source_end_seconds,cell_id,reference,piece,take,approved,note,also_lines"
const MANIFEST_HEADER_TRACKS = MANIFEST_HEADER.replace("file,line,", "file,track,line,")

async function unzip(blob: Blob) {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir)
  const table = async (name: string) => {
    const text = await zip.file(name)!.async("string")
    const [header, ...rows] = text.trim().split("\n")
    const cols = header.split(",")
    const cells = rows.map((r) => r.split(","))
    return { header, rows, cells, named: cells.map((c) => Object.fromEntries(cols.map((col, i) => [col, c[i]]))) }
  }
  return {
    zip,
    names,
    audio: names.filter((n) => !n.endsWith(".csv")),
    bytes: (name: string) => zip.file(name)!.async("uint8array"),
    /** The list beside the audio: its header, its rows, and each row by column. */
    manifest: () => table("manifest.csv"),
    /** The recorded lines with no file, and why. */
    notExported: () => table("not-exported.csv"),
    table,
  }
}

/** A written WAV's chunks, read from its own header. */
function wavChunks(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks = new Map<string, { start: number; size: number }>()
  let at = 12
  while (at + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])
    const size = view.getUint32(at + 4, true)
    chunks.set(id, { start: at + 8, size })
    at += 8 + size + (size % 2)
  }
  const fmt = chunks.get("fmt ")
  const bext = chunks.get("bext")
  return {
    view,
    chunks,
    audioFormat: fmt ? view.getUint16(fmt.start, true) : null,
    channels: fmt ? view.getUint16(fmt.start + 2, true) : null,
    sampleRate: fmt ? view.getUint32(fmt.start + 4, true) : null,
    bitsPerSample: fmt ? view.getUint16(fmt.start + 14, true) : null,
    dataBytes: chunks.get("data")?.size ?? null,
    /** The BWF time reference, in samples of this file. */
    timeReference: bext ? view.getUint32(bext.start + 342, true) * 2 ** 32 + view.getUint32(bext.start + 338, true) : null,
  }
}

describe("numbering the lines", () => {
  it("counts every line, not just the recorded ones", async () => {
    // L003 has to mean the third line of the episode in both of two exports
    // taken a week apart, whatever got recorded in between.
    const result = await exportAudioPerLine({
      ...base,
      cells: [withTake("c1", 10), cell({ id: "c2", startTime: 20, endTime: 21 }), withTake("c3", 30)],
    })
    expect((await unzip(result.blob)).audio).toEqual(["es_L0001_NO_CHARACTER.wav", "es_L0003_NO_CHARACTER.wav"])
  })

  it("numbers in the order the lines are heard, not the order they arrive", async () => {
    const result = await exportAudioPerLine({ ...base, cells: [withTake("late", 90), withTake("early", 5)] })
    const { named } = await (await unzip(result.blob)).manifest()
    expect(named.map((r) => [r.line, r.cell_id])).toEqual([["1", "early"], ["2", "late"]])
  })

  // AQU-2488: "a file's number does not change when another line is hidden".
  // The Export window used to drop hidden lines before numbering.
  it("keeps every other line's number when a line is hidden", async () => {
    const lines = [withTake("c1", 10), withTake("c2", 20), withTake("c3", 30)]
    const hidden = lines.map((c) => (c.id === "c2" ? ({ ...c, hidden: true } as CellData) : c))
    const result = await exportAudioPerLine({ ...base, cells: hidden })
    expect((await unzip(result.blob)).audio).toEqual(["es_L0001_NO_CHARACTER.wav", "es_L0003_NO_CHARACTER.wav"])
  })

  // CHANGED BY DESIGN (AQU-2488): a line with no times in a file that follows
  // its source has no place on the file's clock. It used to be exported with
  // no timestamp; now it is left out and counted, as By character counts it.
  it("leaves out a recording on a line with no times, and says so", async () => {
    const loose = cell({
      id: "loose",
      selectedAudioId: "a-loose",
      attachments: { "a-loose": { url: "frontier-audio://a-loose.wav", type: "audio", durationMs: 1000 } },
    })
    const result = await exportAudioPerLine({ ...base, cells: [withTake("c1", 10), loose] })
    expect(result.untimed).toBe(1)
    expect(result.files).toBe(1)
    expect(result.clips).toBe(2)
  })

  it("carries the resolved character, not the fallback voice", async () => {
    const result = await exportAudioPerLine({ ...base, cells: [withTake("c1", 10)], resolveName: () => "NICODEMUS" })
    const { audio, manifest } = await unzip(result.blob)
    expect(audio).toEqual(["es_L0001_NICODEMUS.wav"])
    expect((await manifest()).named[0].character).toBe("NICODEMUS")
  })
})

describe("naming the files", () => {
  it("puts the file, the language and the padded line number before the character, so the folder sorts into playing order", async () => {
    const result = await exportAudioPerLine({
      ...base, langCode: "swh", fileBase: "The Chosen 101",
      cells: [withTake("c1", 10)], resolveName: () => "MARY MAGDALENE",
    })
    expect((await unzip(result.blob)).audio).toEqual(["The_Chosen_101_swh_L0001_MARY_MAGDALENE.wav"])
  })

  // CHANGED BY DESIGN (AQU-2488): names keep their script. A character named
  // in Arabic used to become "unnamed".
  it("keeps a name in its own script", async () => {
    const result = await exportAudioPerLine({ ...base, langCode: "ar", cells: [withTake("c1", 10)], resolveName: () => "موسى" })
    expect((await unzip(result.blob)).audio).toEqual(["ar_L0001_موسى.wav"])
  })

  // AQU-2488: a file is named by the line's own reference, where it has one.
  it("carries the line's own reference", async () => {
    const result = await exportAudioPerLine({
      ...base, cells: [{ ...withTake("c1", 10), context: "JHN 6:5" }], resolveName: () => "JESUS",
    })
    const { audio, manifest } = await unzip(result.blob)
    expect(audio).toEqual(["es_L0001_JHN_6_5_JESUS.wav"])
    expect((await manifest()).named[0].reference).toBe("JHN 6:5")
  })
})

describe("the manifest", () => {
  // AQU-2488 (Sam, Nov 10): the times are where the take plays.
  it("gives every file a row with both timecode and raw seconds", async () => {
    const result = await exportAudioPerLine({
      ...base, fileBase: "episode", cells: [withTake("c1", 61.5)], resolveName: () => "JESUS",
    })
    const { header, rows } = await (await unzip(result.blob)).manifest()
    expect(header).toBe(MANIFEST_HEADER)
    expect(rows).toEqual(["episode_es_L0001_JESUS.wav,1,JESUS,00:01:01.500,00:01:02.500,61.5,62.5,00:01:01.500,00:01:02.500,61.5,62.5,c1,,,a-c1,no,,"])
  })

  // AQU-2488 (review, Nov 9): no byte-order mark, as before: a script that
  // opens the file as plain UTF-8 reads its first column as "file".
  it("starts with the first column's name, with no byte-order mark", async () => {
    const result = await exportAudioPerLine({ ...base, cells: [withTake("c1", 1)] })
    const raw = await (await unzip(result.blob)).bytes("manifest.csv")
    expect(new TextDecoder().decode(raw.subarray(0, 5))).toBe("file,")
  })

  it("quotes a character whose name contains a comma", async () => {
    const result = await exportAudioPerLine({ ...base, cells: [withTake("c1", 1)], resolveName: () => "SIMON, CALLED PETER" })
    const { rows } = await (await unzip(result.blob)).manifest()
    expect(rows[0]).toContain('"SIMON, CALLED PETER"')
  })
})

describe("timecode", () => {
  it("formats hours, minutes, seconds and milliseconds", () => {
    expect(timecode(0)).toBe("00:00:00.000")
    expect(timecode(3723.456)).toBe("01:02:03.456")
  })

  it("is blank for no time at all", () => {
    expect(timecode(null)).toBe("")
    expect(timecode(NaN)).toBe("")
  })
})

// ── The timestamp inside the file ────────────────────────────────────────

describe("the BWF timestamp", () => {
  const info = {
    description: "JESUS — line 4",
    originator: "Aquilla",
    originatorRef: "cell-1",
    timeReferenceSamples: 48000 * 12,
  }

  it("is exactly 602 bytes, whatever the text", () => {
    expect(buildBextPayload(info).length).toBe(602)
    expect(buildBextPayload({ ...info, description: "x".repeat(1000) }).length).toBe(602)
  })

  it("writes the sample position where a DAW looks for it", () => {
    const payload = buildBextPayload(info)
    const view = new DataView(payload.buffer)
    // Description(256) + Originator(32) + OriginatorRef(32) + Date(10) + Time(8)
    expect(view.getUint32(338, true)).toBe(48000 * 12)
    expect(view.getUint32(342, true)).toBe(0)
  })

  it("carries a position past the 32-bit boundary into the high word", () => {
    // Over twenty-four hours of samples. Not a real episode, but a wrong split
    // here would silently place a file at the wrong hour.
    const big = 0x1_0000_0002
    const view = new DataView(buildBextPayload({ ...info, timeReferenceSamples: big }).buffer)
    expect(view.getUint32(338, true)).toBe(2)
    expect(view.getUint32(342, true)).toBe(1)
  })

  it("adds the chunk to a WAV without touching its audio", () => {
    const original = makeWav(8)
    const out = withBwfTimestamp(original, info)
    expect(out.length).toBeGreaterThan(original.length)
    // The `data` payload survives byte for byte.
    const text = new TextDecoder("latin1").decode(out)
    const dataAt = text.lastIndexOf("data")
    expect(Array.from(out.subarray(dataAt + 8, dataAt + 16))).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(text).toContain("bext")
  })

  it("keeps the RIFF size honest", () => {
    const out = withBwfTimestamp(makeWav(8), info)
    expect(new DataView(out.buffer).getUint32(4, true)).toBe(out.length - 8)
  })

  it("puts the chunk BEFORE the audio, where a reader expects it", () => {
    const text = new TextDecoder("latin1").decode(withBwfTimestamp(makeWav(), info))
    expect(text.indexOf("bext")).toBeLessThan(text.lastIndexOf("data"))
  })

  it("replaces an existing timestamp rather than writing a second one", () => {
    // Re-exporting must be idempotent; two bext chunks is not a legal file.
    const once = withBwfTimestamp(makeWav(), info)
    const twice = withBwfTimestamp(once, { ...info, timeReferenceSamples: 99 })
    expect(twice.length).toBe(once.length)
    const text = new TextDecoder("latin1").decode(twice)
    expect(text.indexOf("bext")).toBe(text.lastIndexOf("bext"))
    expect(new DataView(twice.buffer).getUint32(text.indexOf("bext") + 8 + 338, true)).toBe(99)
  })

  it("passes a non-WAV through untouched", () => {
    // A webm mic take has nowhere to put this and must not be corrupted trying.
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(withBwfTimestamp(webm, info)).toBe(webm)
  })
})

// ── End to end ───────────────────────────────────────────────────────────

describe("the exported folder", () => {
  const episode = { ...base, fileBase: "episode" }

  it("writes one file per recording, plus a manifest", async () => {
    const result = await exportAudioPerLine({
      ...episode,
      cells: [withTake("c1", 10), withTake("c2", 20)],
      resolveName: () => "JESUS",
    })
    expect((await unzip(result.blob)).names.sort()).toEqual([
      "episode_es_L0001_JESUS.wav",
      "episode_es_L0002_JESUS.wav",
      "manifest.csv",
    ])
    expect(result.files).toBe(2)
  })

  it("stamps each file with its own position", async () => {
    const result = await exportAudioPerLine({
      ...episode,
      cells: [withTake("c1", 10), withTake("c2", 20)],
      resolveName: () => "JESUS",
    })
    const { bytes } = await unzip(result.blob)
    for (const [name, atSec] of [["episode_es_L0001_JESUS.wav", 10], ["episode_es_L0002_JESUS.wav", 20]] as const) {
      expect(wavChunks(await bytes(name)).timeReference).toBe(atSec * 48000)
    }
  })

  it("prefers the lossless sibling of a generated voice", async () => {
    const fetched: string[] = []
    await exportAudioPerLine({
      ...episode,
      cells: [
        cell({
          id: "g1",
          startTime: 5,
          endTime: 6,
          selectedGeneratedVoiceAudioId: "gen-1.webm",
          attachments: { "gen-1.webm": { url: "frontier-audio://gen-1.webm", type: "audio", durationMs: 1000 } },
        }),
      ],
      fetchBytes: async ({ audioId, ext }) => { fetched.push(`${audioId}.${ext}`); return makeWav() },
    })
    expect(fetched).toEqual(["gen-1.wav"])
  })

  it("counts a recording it cannot read rather than failing the export", async () => {
    const result = await exportAudioPerLine({
      ...episode,
      cells: [withTake("c1", 10), withTake("c2", 20)],
      fetchBytes: async ({ audioId }) => {
        if (audioId === "a-c1") throw new Error("gone")
        return makeWav()
      },
    })
    expect(result.skipped).toBe(1)
    expect(result.skippedClips).toEqual([{ cellId: "c1", audioId: "a-c1", reason: "audio failed: gone" }])
    expect(result.files).toBe(1)
    // AQU-2488 (review, Nov 9): every row of the manifest names a file; the
    // recording in none is in not-exported.csv, with why.
    const zip = await unzip(result.blob)
    expect((await zip.manifest()).named.map((r) => [r.cell_id, r.file])).toEqual([["c2", "episode_es_L0002_NO_CHARACTER.wav"]])
    expect((await zip.notExported()).named.map((r) => [r.cell_id, r.reason])).toEqual([["c1", "the recording could not be read"]])
  })

  // CHANGED BY DESIGN (AQU-2488): one recording over several lines is written
  // once (a chapter uploaded as one file, a voice generated for lines
  // together). It used to come out once per line it covers.
  it("writes a recording that covers several lines once", async () => {
    const shared = { url: "frontier-audio://shared.wav", type: "audio" as const, durationMs: 1000 }
    const result = await exportAudioPerLine({
      ...episode,
      cells: [
        cell({ id: "c1", startTime: 10, endTime: 11, selectedAudioId: "shared", attachments: { shared } }),
        cell({ id: "c2", startTime: 20, endTime: 21, selectedAudioId: "shared", attachments: { shared } }),
      ],
      resolveName: () => "CROWD",
    })
    expect(result.files).toBe(1)
    const zip = await unzip(result.blob)
    expect(zip.audio).toEqual(["episode_es_L0001_CROWD.wav"])
    // AQU-2488 (review, Nov 9): …and every line it covers is listed, naming
    // the file its sound is in. AQU-2488 (second review, Nov 9): in
    // shared-lines.csv and the file's own row, so no second row of
    // manifest.csv names the same file.
    expect((await zip.manifest()).named.map((r) => [r.line, r.file, r.note, r.also_lines])).toEqual([
      ["1", "episode_es_L0001_CROWD.wav", "", "2"],
    ])
    expect((await zip.table("shared-lines.csv")).named).toEqual([
      { line: "2", cell_id: "c2", file: "episode_es_L0001_CROWD.wav", note: "recorded together with line 1: its sound is in this file and it has no file of its own" },
    ])
  })

  it("writes no audio when nothing is recorded", async () => {
    const result = await exportAudioPerLine({ ...episode, cells: [cell({ id: "c1", startTime: 1, endTime: 2 })] })
    expect(result.files).toBe(0)
    expect(result.clips).toBe(0)
    expect((await unzip(result.blob)).audio).toEqual([])
  })

  it("reports progress over the recordings it will write", async () => {
    const seen: string[] = []
    await exportAudioPerLine({
      ...episode,
      cells: [withTake("c1", 10), withTake("c2", 20)],
      onProgress: (d, t) => seen.push(`${d}/${t}`),
    })
    expect(seen).toEqual(["1/2", "2/2"])
  })

  it("stops when asked", async () => {
    const stop = new AbortController()
    stop.abort()
    await expect(
      exportAudioPerLine({ ...episode, cells: [withTake("c1", 10)], signal: stop.signal }),
    ).rejects.toBeTruthy()
  })
})

/** Guards the fixture itself: a broken WAV here would make every test above
 *  pass for the wrong reason. */
describe("the test fixture", () => {
  it("is a WAV the writer recognises", () => {
    expect(withBwfTimestamp(makeWav(), {
      description: "", originator: "", originatorRef: "", timeReferenceSamples: 0,
    })).not.toBe(makeWav())
  })
})

// ── AQU-646 stage 4: one folder per track ────────────────────────────────────
//
// Sam, 2026-08-26: per line is the multi-track deliverable. One folder per
// track, names sanitised, everything a single-track export already carries
// carried per folder.

const track = (id: string, name: string): AsHeardTrack => ({ id, slot: id, name, layer: false })

/** A cell with a take on an ADDED track — its slot IS the track id, and it
 *  holds recorded and generated takes alike. */
const withTrackTake = (
  id: string,
  startTime: number,
  trackId: string,
  over: { voiceId?: string | null; ext?: string } = {},
) =>
  cell({
    id,
    startTime,
    endTime: startTime + 1,
    selectedBySlot: { [trackId]: `t-${id}-${trackId}` },
    attachments: {
      [`t-${id}-${trackId}`]: {
        url: `frontier-audio://t-${id}-${trackId}.${over.ext ?? "wav"}`,
        type: "audio",
        slot: trackId,
        durationMs: 1000,
        voiceId: over.voiceId ?? null,
      },
    },
  } as Partial<CellData>)

/** One line with a take on the main track and one on the Spanish track. */
const twoTrackLine = () =>
  cell({
    id: "c1", startTime: 1, endTime: 2,
    selectedAudioId: "a-main",
    selectedBySlot: { "trk-es": "a-es" },
    attachments: {
      "a-main": { url: "frontier-audio://a-main.wav", type: "audio", durationMs: 1000 },
      "a-es": { url: "frontier-audio://a-es.wav", type: "audio", slot: "trk-es", durationMs: 1000 },
    },
  } as Partial<CellData>)

describe("the single-track export stays flat", () => {
  // AQU-2488 (review, Nov 9): as By line always did, the manifest names a
  // track only when more than one has a recording in the export, and the zip
  // has folders only then.
  it("writes flat entries with no tracks given", async () => {
    const result = await exportAudioPerLine({ ...base, cells: [withTake("a", 1), withTake("b", 5)] })
    const { names, manifest } = await unzip(result.blob)
    expect(names.every((n) => !n.includes("/"))).toBe(true)
    expect((await manifest()).header).toBe(MANIFEST_HEADER)
  })

  // A file that HAS added tracks but nobody has recorded onto them is still a
  // one-track export. A lone folder — or one folder beside empty siblings — is
  // a worse deliverable than the flat zip it replaced. THE PRODUCTION SHAPE:
  // the dialog always passes the file's tracks.
  it("stays flat when only one track contributed", async () => {
    const result = await exportAudioPerLine({
      ...base, cells: [withTake("a", 1)], tracks: [MAIN, track("trk-es", "Spanish")],
    })
    const { names, manifest } = await unzip(result.blob)
    expect(names.every((n) => !n.includes("/"))).toBe(true)
    expect((await manifest()).header).toBe(MANIFEST_HEADER)
  })

  it("folders once a second track contributes", async () => {
    const result = await exportAudioPerLine({
      ...base, cells: [twoTrackLine()], tracks: [MAIN, track("trk-es", "Spanish")],
    })
    const { audio, manifest } = await unzip(result.blob)
    expect(audio.every((n) => n.includes("/"))).toBe(true)
    expect((await manifest()).header).toBe(MANIFEST_HEADER_TRACKS)
  })
})

describe("across tracks", () => {
  // L047 has to mean the forty-seventh line of the episode in EVERY folder, or
  // the folders cannot be talked about together — "L047 in Spanish" would name
  // a different line from "L047 in Target audio".
  it("numbers lines per FILE, never per track", async () => {
    const result = await exportAudioPerLine({
      ...base,
      cells: [withTake("a", 1), withTrackTake("b", 5, "trk-es"), withTake("c", 9)],
      tracks: [MAIN, track("trk-es", "Spanish")],
    })
    expect((await unzip(result.blob)).audio.sort()).toEqual([
      "Spanish/es_L0002_NO_CHARACTER.wav",
      "Target_audio/es_L0001_NO_CHARACTER.wav",
      "Target_audio/es_L0003_NO_CHARACTER.wav",
    ])
  })

  // The lossless-WAV preference asks "is this a generated voice". On the
  // default row a pointer says so; an added track's ONE slot holds both kinds,
  // so the take itself has to — via `voiceId`, the discriminator stage 3
  // verified against all three synthesis paths.
  it("reads generated-ness off the take on an added track", async () => {
    const fetchedFor = async (line: CellData) => {
      const fetched: string[] = []
      await exportAudioPerLine({
        ...base, cells: [line], tracks: [MAIN, track("trk-es", "Spanish")],
        fetchBytes: async ({ audioId, ext }) => { fetched.push(`${audioId}.${ext}`); return ext === "wav" ? makeWav() : WEBM },
      })
      return fetched
    }
    expect(await fetchedFor(withTrackTake("a", 1, "trk-es", { ext: "webm" }))).toEqual(["t-a-trk-es.webm"])
    expect(await fetchedFor(withTrackTake("b", 1, "trk-es", { ext: "webm", voiceId: "v-mary" }))).toEqual(["t-b-trk-es.wav"])
  })
})

describe("folder names", () => {
  /** The folders a file's tracks get, in track order: one line with a take on
   *  each of them. */
  const foldersFor = async (names: string[]) => {
    const tracks = names.map((name, i) => track(`trk-${i}`, name))
    const line = cell({
      id: "c1", startTime: 1, endTime: 2,
      selectedBySlot: Object.fromEntries(tracks.map((tr) => [tr.slot, `t-${tr.id}`])),
      attachments: Object.fromEntries(
        tracks.map((tr) => [`t-${tr.id}`, { url: `frontier-audio://t-${tr.id}.wav`, type: "audio", slot: tr.slot, durationMs: 1000 }]),
      ),
    } as Partial<CellData>)
    const result = await exportAudioPerLine({ ...base, cells: [line], tracks: [MAIN, ...tracks] })
    const { cells } = await (await unzip(result.blob)).manifest()
    return cells.map((r) => r[0].split("/")[0])
  }

  // CHANGED BY DESIGN (AQU-2488): names keep their script. "Español (M)" used
  // to become "Espa_ol_M"; only what a filesystem cannot hold is replaced.
  it("sanitises the way character names are, keeping the name's own letters", async () => {
    expect(await foldersFor(["Español (M)", "Target audio"])).toEqual(["Español_M", "Target_audio"])
  })

  // Track names are free text and REPEAT in practice — the client's own test
  // file carries two called "Audio". Without de-duplication the second would
  // silently overwrite the first's entire folder.
  it("de-duplicates repeated names rather than letting one eat the other", async () => {
    expect(await foldersFor(["Audio", "Audio", "Audio"])).toEqual(["Audio", "Audio_2", "Audio_3"])
  })

  it("never produces an empty folder name", async () => {
    // CHANGED BY DESIGN (AQU-2488): a track with nothing nameable in its name
    // is "track" (it used to be "unnamed", a character's word).
    expect(await foldersFor(["///", "Spanish"])).toEqual(["track", "Spanish"])
  })

  // …AND NAMES THAT DIFFER ONLY BY CASE ARE THE SAME NAME to the filesystem
  // doing the unpacking. A zip may legally hold "Spanish/" and "spanish/";
  // macOS and Windows merge them on extraction and one track's take per line
  // is silently lost — the exact loss the de-duplication above exists to
  // prevent, reached the long way round (2026-08-27).
  it("de-duplicates names that differ only by case, and leaves an unambiguous name's own case alone", async () => {
    const folders = await foldersFor(["Spanish", "spanish", "SPANISH"])
    expect(folders).toEqual(["Spanish", "spanish_2", "SPANISH_3"])
    expect(new Set(folders.map((n) => n.toLowerCase())).size).toBe(3)
  })
})

describe("the multi-track zip", () => {
  const twoTracks = [MAIN, track("trk-es", "Spanish")]
  const cells = () => [twoTrackLine(), withTake("c2", 5)]

  it("puts each track's files in its own folder", async () => {
    const result = await exportAudioPerLine({ ...base, cells: cells(), tracks: twoTracks })
    const audio = (await unzip(result.blob)).audio.sort()
    expect(audio).toEqual([
      "Spanish/es_L0001_NO_CHARACTER.wav",
      "Target_audio/es_L0001_NO_CHARACTER.wav",
      "Target_audio/es_L0002_NO_CHARACTER.wav",
    ])
    // The same line name in two folders is two FILES, not a collision — the
    // dedupe suffix must not fire across folders.
    expect(audio.some((n) => n.includes("_2."))).toBe(false)
  })

  it("writes ONE manifest at the root, naming each file's track", async () => {
    const result = await exportAudioPerLine({ ...base, cells: cells(), tracks: twoTracks })
    const { names, manifest } = await unzip(result.blob)
    expect(names.filter((n) => n.endsWith("manifest.csv"))).toEqual(["manifest.csv"])
    const { header, named } = await manifest()
    // As By line always wrote it: the track second, when there are several.
    expect(header).toBe(MANIFEST_HEADER_TRACKS)
    // The REAL name, not the sanitised folder — the sidecar is where a name a
    // filesystem could not hold survives.
    expect(named.map((r) => r.track).sort()).toEqual(["Spanish", "Target audio", "Target audio"])
  })
})

// ── AQU-646 stage 4: exports place a take where the take IS ──────────────────
//
// Stage 3 moved placement onto the take — `targetOffsetMs`, with the cell's own
// offset as the permanent fallback for takes made before there was anywhere
// else to put one — and both exporters went on stamping `cell.startTime`. So a
// chip somebody dragged came out of the zip at the position it USED to have,
// and the deliverable disagreed with the timeline that produced it.
describe("where a take is placed in the export", () => {
  const ENTRY = "es_L0001_NO_CHARACTER.wav"
  /** The BWF time reference of a written WAV, in seconds at 48 kHz. */
  const placedSeconds = async (blob: Blob, entry = ENTRY) =>
    (wavChunks(await (await unzip(blob)).bytes(entry)).timeReference ?? NaN) / 48000
  const dataBytesOf = async (blob: Blob, entry = ENTRY) => wavChunks(await (await unzip(blob)).bytes(entry)).dataBytes

  /** A one-second take at 48 kHz mono 16-bit: 48,000 frames, 96,000 bytes. */
  const secondLongWav = async () => makeWav(96_000)

  const take = (over: Record<string, unknown>, line: Partial<CellData> = { startTime: 10, endTime: 14 }) =>
    cell({
      id: "c1", ...line,
      selectedAudioId: "a1",
      attachments: {
        a1: { url: "frontier-audio://a1.wav", type: "audio", durationMs: 1000, ...over },
      },
    } as Partial<CellData>)

  it("stamps the take's own placement, not the line's start", async () => {
    // The line starts at 10s; the take was dragged to 2.5s past that.
    const result = await exportAudioPerLine({ ...base, cells: [take({ targetOffsetMs: 2500 })] })
    expect(await placedSeconds(result.blob)).toBeCloseTo(12.5, 3)
  })

  // ── The export contains what you hear (Sam, 2026-08-27) ──────────────────
  //
  // The stamp is the take's AUDIBLE start — anchor plus head trim — so
  // exporting the untrimmed bytes stamped with it put the line into a DAW late
  // by exactly that trim, with the material the trim hides audible in front of
  // it. And it is the ordinary case: `take-margins.ts` gives every recorded
  // take a head trim at birth to undo the pre-roll anchor shift.
  it("exports only the audible part of a trimmed take, and stamps where that part starts", async () => {
    // 250 ms cut off the head. The take is anchored at the line's start, so
    // the audible content begins at 10.25s — and THAT is the first sample now.
    let decodes = 0
    const result = await exportAudioPerLine({
      ...base, cells: [take({ trimStartMs: 250 })], fetchBytes: secondLongWav,
      decode: async () => { decodes += 1; return oneSecond() },
    })
    expect(await placedSeconds(result.blob)).toBeCloseTo(10.25, 3)
    // 750 ms survives: 36,000 frames at 2 bytes each.
    expect(await dataBytesOf(result.blob)).toBe(72_000)
    // A PCM WAV is cut by byte range, in its own format. AQU-2488 (fifth
    // review, Nov 10): it is decoded once, only to be measured.
    expect(decodes).toBe(1)
  })

  it("cuts the tail too", async () => {
    const result = await exportAudioPerLine({
      ...base, cells: [take({ trimStartMs: 100, trimEndMs: 600 })], fetchBytes: secondLongWav,
    })
    // 500 ms of audio, starting a tenth of a second into the line.
    expect(await dataBytesOf(result.blob)).toBe(48_000)
    expect(await placedSeconds(result.blob)).toBeCloseTo(10.1, 3)
  })

  // 2026-09-29: the cut ran only beside the timestamp, on a timed line, so a
  // take trimmed in the recorder on an untimed line exported its false start.
  // (AQU-2488: a file whose lines have no times follows its recordings.)
  it("cuts a trimmed take on a line with no times too", async () => {
    const result = await exportAudioPerLine({
      ...base, timing: "recordings", cells: [take({ trimStartMs: 250 }, {})], fetchBytes: secondLongWav,
    })
    expect(result.untimed).toBe(0)
    expect(result.files).toBe(1)
    expect(await dataBytesOf(result.blob)).toBe(72_000)
  })

  it("leaves an untrimmed take byte-for-byte as it was", async () => {
    const result = await exportAudioPerLine({ ...base, cells: [take({})], fetchBytes: secondLongWav })
    expect(await dataBytesOf(result.blob)).toBe(96_000)
  })

  // CHANGED BY DESIGN (AQU-2488, review dev-io 19): a trimmed webm or MP3 used
  // to go out whole and be counted "untrimmed". An export contains what you
  // hear: it is decoded, cut to its trim and written as WAV, WAV box or not.
  it("decodes and cuts a trimmed take that is not a WAV", async () => {
    const result = await exportAudioPerLine({
      ...base,
      cells: [cell({
        id: "c1", startTime: 10, endTime: 14,
        selectedAudioId: "a1",
        attachments: { a1: { url: "frontier-audio://a1.webm", type: "audio", durationMs: 1000, trimStartMs: 250 } },
      } as Partial<CellData>)],
      format: "original",
      fetchBytes: async () => WEBM,
    })
    expect(result.files).toBe(1)
    expect(await dataBytesOf(result.blob)).toBe(72_000)
    expect(await placedSeconds(result.blob)).toBeCloseTo(10.25, 3)
  })

  // AQU-1575: the timestamp is a count of the FILE'S samples. Inworld takes
  // are stored at 24 kHz and converted takes at 22.05 kHz; stamped as if every
  // WAV were 48 kHz, a DAW placed them at about twice their real time.
  it("stamps a 24 kHz and a 22.05 kHz take at their own sample rates", async () => {
    const rates: Record<string, number> = { "a-inworld": 24_000, "a-converted": 22_050 }
    const result = await exportAudioPerLine({
      ...base,
      cells: [withTake("inworld", 10), withTake("converted", 20)],
      fetchBytes: async ({ audioId }) => makeWav(8, rates[audioId]),
    })
    const { bytes } = await unzip(result.blob)
    // 10 s at 24,000 a second, and 20 s at 22,050 a second.
    expect(wavChunks(await bytes("es_L0001_NO_CHARACTER.wav")).timeReference).toBe(240_000)
    expect(wavChunks(await bytes("es_L0002_NO_CHARACTER.wav")).timeReference).toBe(441_000)
  })

  it("falls back to the line's start for a take nobody has placed", async () => {
    const result = await exportAudioPerLine({ ...base, cells: [withTake("c1", 7)] })
    expect(await placedSeconds(result.blob)).toBeCloseTo(7, 3)
  })

  // CHANGED BY DESIGN (AQU-2488, review dev-io 19): the manifest used to keep
  // describing the LINE, so the stamp inside the file and the list disagreed
  // about a dragged take. The list now says where the take itself sits on the
  // export's clock, the same place the stamp carries.
  it("puts the take's own place in the manifest, the place the stamp carries", async () => {
    const result = await exportAudioPerLine({ ...base, cells: [take({ targetOffsetMs: 2500 })] })
    const { named } = await (await unzip(result.blob)).manifest()
    expect([named[0].start, named[0].end, named[0].start_seconds, named[0].end_seconds]).toEqual(["00:00:12.500", "00:00:13.500", "12.5", "13.5"])
    expect(await placedSeconds(result.blob)).toBeCloseTo(12.5, 3)
  })

  // AQU-2488 (E2): the same file, following its recordings, is stamped and
  // listed where Play plays it there.
  it("follows the file's Timing choice", async () => {
    const lines = [withTake("c1", 10, "wav", { durationMs: 3000 }), withTake("c2", 11)]
    const result = await exportAudioPerLine({ ...base, timing: "recordings", cells: lines })
    const { named } = await (await unzip(result.blob)).manifest()
    // Laid end to end: the first take's three seconds, then the second.
    // AQU-2488 (fifth review, Nov 10): the first take ends where it really
    // does, at its decoded second, as Play plays it, not at the three
    // seconds stored for it, which still lay out the line after it.
    expect(named.map((r) => [r.start_seconds, r.end_seconds])).toEqual([["0", "1"], ["3", "4"]])
    expect(await placedSeconds(result.blob, "es_L0002_NO_CHARACTER.wav")).toBeCloseTo(3, 3)
  })
})

// ── AQU-1575: every take as 16-bit / 48 kHz / mono WAV ─────────────────────
//
// The file format a broadcast studio asks for, while the stored takes are a
// mix: 24 kHz Inworld WAVs, 22.05 kHz converted WAVs, compressed webm for Gemini
// and MMS and for denoised takes. The WAV choice decodes each one and writes it
// again.
describe("the WAV format", () => {
  const entryOf = async (blob: Blob, name: string) => wavChunks(await (await unzip(blob)).bytes(name))

  const mixed = () => [
    // A recorded mic take, stored compressed.
    withTake("mic", 10, "webm"),
    // A 24 kHz Inworld take, stored as a WAV.
    withTake("inworld", 20, "wav"),
    // A Gemini take: compressed, with a lossless WAV copy uploaded beside it.
    cell({
      id: "gemini", startTime: 30, endTime: 31,
      selectedGeneratedVoiceAudioId: "gen-1.webm",
      attachments: { "gen-1.webm": { url: "frontier-audio://gen-1.webm", type: "audio", durationMs: 1000 } },
    }),
  ]

  it("writes every take as a 16-bit, 48 kHz, mono WAV, whatever it was stored as", async () => {
    const result = await exportAudioPerLine({
      ...base, cells: mixed(), format: "wav",
      fetchBytes: async ({ ext }) => (ext === "wav" ? makeWav(8, 24_000) : WEBM),
    })
    const names = (await unzip(result.blob)).audio
    expect(names.sort()).toEqual([
      "es_L0001_NO_CHARACTER.wav",
      "es_L0002_NO_CHARACTER.wav",
      "es_L0003_NO_CHARACTER.wav",
    ])
    for (const name of names) {
      const entry = await entryOf(result.blob, name)
      expect(entry).toMatchObject({ audioFormat: 1, channels: 1, sampleRate: 48_000, bitsPerSample: 16 })
      // One second of audio: 48,000 frames of 2 bytes.
      expect(entry.dataBytes).toBe(96_000)
      // The RIFF size is honest with the timestamp chunk in front of the audio.
      expect(entry.view.getUint32(4, true)).toBe(entry.view.byteLength - 8)
    }
  })

  it("stamps each converted take's position in 48 kHz samples", async () => {
    const result = await exportAudioPerLine({
      ...base, cells: mixed(), format: "wav", fetchBytes: async () => makeWav(8, 24_000),
    })
    expect((await entryOf(result.blob, "es_L0001_NO_CHARACTER.wav")).timeReference).toBe(10 * 48_000)
    expect((await entryOf(result.blob, "es_L0002_NO_CHARACTER.wav")).timeReference).toBe(20 * 48_000)
    expect((await entryOf(result.blob, "es_L0003_NO_CHARACTER.wav")).timeReference).toBe(30 * 48_000)
  })

  it("decodes a generated take from its WAV copy, and from the webm only when there is none", async () => {
    const fetched: string[] = []
    const generated = (id: string, at: number) => cell({
      id, startTime: at, endTime: at + 1,
      selectedGeneratedVoiceAudioId: `${id}.webm`,
      attachments: { [`${id}.webm`]: { url: `frontier-audio://${id}.webm`, type: "audio", durationMs: 1000 } },
    })
    const result = await exportAudioPerLine({
      ...base, cells: [generated("with-copy", 5), generated("no-copy", 15)], format: "wav",
      fetchBytes: async ({ audioId, ext }) => {
        fetched.push(`${audioId}.${ext}`)
        if (audioId === "no-copy" && ext === "wav") throw new Error("404")
        return ext === "wav" ? makeWav() : WEBM
      },
    })
    // (Fetches run ahead of the writing, so their order is not the lines'.)
    expect([...fetched].sort()).toEqual(["no-copy.wav", "no-copy.webm", "with-copy.wav"])
    expect(fetched.indexOf("no-copy.wav")).toBeLessThan(fetched.indexOf("no-copy.webm"))
    expect(result.files).toBe(2)
  })

  it("cuts a trim out of the decoded audio, compressed takes included", async () => {
    const result = await exportAudioPerLine({
      ...base,
      cells: [cell({
        id: "c1", startTime: 10, endTime: 14,
        selectedAudioId: "a1",
        attachments: { a1: { url: "frontier-audio://a1.webm", type: "audio", durationMs: 1000, trimStartMs: 250 } },
      } as Partial<CellData>)],
      format: "wav",
      fetchBytes: async () => WEBM,
    })
    const entry = await entryOf(result.blob, "es_L0001_NO_CHARACTER.wav")
    // 750 ms survives, and it starts a quarter second into the line.
    expect(entry.dataBytes).toBe(72_000)
    expect(entry.timeReference).toBe(10.25 * 48_000)
  })

  // AQU-2327, found in the browser walk: the dialog handed no decoder unless
  // the WAV box was ticked, so a take at its own volume came out as stored.
  it("writes a take at its own volume and fades as WAV even when the rest are copied as stored", async () => {
    const result = await exportAudioPerLine({
      ...base,
      cells: [withTake("quiet", 10, "webm", { gainDb: -6, fadeInMs: 100 }), withTake("plain", 20, "webm")],
      format: "original",
      fetchBytes: async () => WEBM,
    })
    const { audio, bytes } = await unzip(result.blob)
    expect(audio.sort()).toEqual(["es_L0001_NO_CHARACTER.wav", "es_L0002_NO_CHARACTER.webm"])
    // The plain take is the stored bytes, untouched.
    expect(Array.from(await bytes("es_L0002_NO_CHARACTER.webm"))).toEqual(Array.from(WEBM))
    const wav = wavChunks(await bytes("es_L0001_NO_CHARACTER.wav"))
    const data = wav.chunks.get("data")!
    const at = (i: number) => wav.view.getInt16(data.start + i * 2, true) / 32767
    expect(at(0)).toBe(0) // the fade starts from silence
    expect(at(24_000)).toBeCloseTo(0.25 * Math.pow(10, -6 / 20), 3) // −6 dB after it
  })

  // A cut take's pieces are parts of one recording: one fetch, one decode,
  // each piece its own file. (A recording shared by neighbouring LINES is one
  // file now — see "writes a recording that covers several lines once".)
  it("decodes a recording once for every piece cut from it", async () => {
    const cut = withCutTake(timedLine("c1", 1, 4), 3000, [
      { trimStartMs: 0, trimEndMs: 1000 }, { trimStartMs: 1000, trimEndMs: 2000 }, { trimStartMs: 2000, trimEndMs: 3000 },
    ])
    let decodes = 0
    let fetches = 0
    const result = await exportAudioPerLine({
      ...base, cells: [cut], tracks: [MAIN], format: "wav",
      decode: async () => { decodes += 1; return new Float32Array(144_000).fill(0.25) },
      fetchBytes: async () => { fetches += 1; return WEBM },
    })
    expect(result.files).toBe(3)
    expect((await unzip(result.blob)).audio.sort()).toEqual([
      "es_L0001p1_NO_CHARACTER.wav", "es_L0001p2_NO_CHARACTER.wav", "es_L0001p3_NO_CHARACTER.wav",
    ])
    expect([fetches, decodes]).toEqual([1, 1])
  })

  it("counts a take it cannot decode rather than slipping the original into a WAV export", async () => {
    const result = await exportAudioPerLine({
      ...base,
      cells: [withTake("c1", 10, "webm"), withTake("c2", 20)],
      format: "wav",
      decode: async (bytes) => {
        if (bytes[0] === 0x1a) throw new Error("EncodingError")
        return oneSecond()
      },
      fetchBytes: async ({ ext }) => (ext === "wav" ? makeWav() : WEBM),
    })
    expect(result.skipped).toBe(1)
    // AQU-2488 (review, Nov 9): the one with no file is named in not-exported.csv.
    expect((await unzip(result.blob)).names.sort()).toEqual(["es_L0002_NO_CHARACTER.wav", "manifest.csv", "not-exported.csv"])
  })

  it("leaves the stored files alone when the format is the original", async () => {
    let decodes = 0
    const result = await exportAudioPerLine({
      ...base,
      cells: [withTake("c1", 10, "webm")],
      format: "original",
      decode: async () => { decodes += 1; return oneSecond() },
      fetchBytes: async () => WEBM,
    })
    expect((await unzip(result.blob)).audio).toEqual(["es_L0001_NO_CHARACTER.webm"])
    // AQU-2488 (fifth review, Nov 10): decoded once, only to be measured.
    expect(decodes).toBe(1)
  })

  // AQU-2488 (review dev-io 14's rule, for every export): a decoded take is
  // let go once it is written, so what is held does not grow with the file.
  it("holds one take's decoded audio at a time, however many there are", async () => {
    const lines = Array.from({ length: 40 }, (_, i) => withTake(`c${i}`, i + 1, "webm"))
    const result = await exportAudioPerLine({ ...base, cells: lines, format: "wav", fetchBytes: async () => WEBM })
    expect(result.files).toBe(40)
    // One second of 48 kHz floats and its 16-bit copy.
    expect(result.peakPcmBytes).toBeLessThanOrEqual(48_000 * 4 * 1.5)
  })
})

// An 800-line export took over twenty minutes because each take was fetched
// only after the one before it had been written: every network round-trip
// sat end to end. Fetches now run ahead; the zip must not notice.
describe("fetching ahead", () => {
  const lines = () => Array.from({ length: 12 }, (_, i) => withTake(`c${i}`, i + 1))
  const mostInFlight = async (format: "original" | "wav") => {
    let inFlight = 0
    let most = 0
    await exportAudioPerLine({
      ...base, cells: lines(), format,
      fetchBytes: async () => {
        inFlight += 1
        most = Math.max(most, inFlight)
        await new Promise((r) => setTimeout(r, 5))
        inFlight -= 1
        return makeWav()
      },
    })
    return most
  }

  it("has several fetches in flight at once, copying recordings as stored", async () => {
    expect(await mostInFlight("original")).toBeGreaterThan(1)
  })

  it("has several fetches in flight at once, writing every take as WAV", async () => {
    expect(await mostInFlight("wav")).toBeGreaterThan(1)
  })

  it("still writes files and manifest rows in line order when later fetches finish first", async () => {
    const result = await exportAudioPerLine({
      ...base, cells: lines(),
      // Earlier lines answer slowest, so arrival order is the reverse of line order.
      fetchBytes: async ({ audioId }) => {
        const n = Number(audioId.match(/\d+/)![0])
        await new Promise((r) => setTimeout(r, 30 - n * 2))
        return makeWav()
      },
    })
    const { audio, manifest } = await unzip(result.blob)
    const expected = lines().map((_, i) => `es_L${String(i + 1).padStart(4, "0")}_NO_CHARACTER.wav`)
    expect(audio).toEqual(expected)
    expect((await manifest()).cells.map((r) => r[0])).toEqual(expected)
  })

  it("stores audio uncompressed, since DEFLATE only slows a big export down", async () => {
    const result = await exportAudioPerLine({ ...base, cells: lines().slice(0, 1) })
    const { zip } = await unzip(result.blob)
    const entry = zip.file("es_L0001_NO_CHARACTER.wav") as unknown as { _data: { compression: { magic: string } } }
    // JSZip's STORE method is magic "\x00\x00".
    expect(entry._data.compression.magic).toBe("\x00\x00")
  })
})

// AQU-2595 (review, Nov 19): the language starts every name this export
// writes (and, on the session-files branch, the session files' names too).
// A "/", a "\" or a ".." in it never makes a folder or a step up.
describe("a language name holding a slash, a backslash or '..' (AQU-2595)", () => {
  it.each(["a/b", "a\\b", "..", "x/../../y"])("keeps every file in its own place, with %s", async (langCode) => {
    const { audio } = await unzip((await exportAudioPerLine({ ...base, cells: [withTake("c1", 0)], langCode, fileBase: "MAT" })).blob)
    expect(audio.length).toBeGreaterThan(0)
    for (const name of audio) {
      expect(name.split("/").slice(-1)[0]).toMatch(/^MAT_/)
      expect(name.split("/").length).toBeLessThanOrEqual(2)
      expect(name).not.toContain("\\")
      expect(name).not.toContain("..")
    }
  })
})
