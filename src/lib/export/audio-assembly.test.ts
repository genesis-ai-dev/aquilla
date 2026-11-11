// Audio for the organization's Data egress: one file's lines as zip entries,
// in the shape chosen there.
//
// AQU-2488 (Sam, Nov 9): the four shapes are written from the list of what
// plays when (lib/export/as-heard) — Clips, Mix, Stems closed up, Stems — in
// the file's own Timing choice. Everything here goes through
// `assembleAudioEntries`; the timeline helpers these tests used to call are
// gone. Where an expectation changed by design, a comment on the case says
// what changed.

import { describe, it, expect } from "vitest"
import { assembleAudioEntries, type AudioAssemblyArgs } from "./audio-assembly"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { ProjectTtsSettings } from "@/lib/parsers/types"

/** Samples in a millisecond: every length below is in whole milliseconds. */
const MS = TARGET_RATE / 1000

function cell(over: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f", original: "", translated: "", context: "", group: "",
    type: "cue", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
  }
}

/** A line of a book (no times) whose chosen recording is `<audioId>.<ext>`,
 *  `ms` long, with an optional trim window. */
function audioCell(
  id: string,
  audioId: string,
  ext: string,
  ms: number,
  over: Partial<CodexCellAttachment> = {},
  slot: "selectedAudioId" | "selectedGeneratedVoiceAudioId" = "selectedAudioId",
): CellData {
  return cell({
    id,
    [slot]: audioId,
    attachments: { [audioId]: { url: `frontier-audio://${audioId}.${ext}`, type: `audio/${ext}`, durationMs: ms, ...over } },
  })
}

const SETTINGS: ProjectTtsSettings = {
  voices: [{ id: "v-mary", name: "Mary" }, { id: "v-john", name: "John" }],
  castAssignments: { c1: "v-mary", c2: "v-john", c3: "v-mary" },
}

/** Deterministic fake decode: PCM length = byte count, value = first byte / 100. */
const fakeDecode = async (bytes: Uint8Array): Promise<Float32Array> =>
  new Float32Array(bytes.length).fill((bytes[0] ?? 0) / 100)

/** "Stored bytes" that decode to `ms` of audio at `marker / 100`. */
function clipBytes(marker: number, ms: number): Uint8Array {
  const b = new Uint8Array(ms * MS)
  b.fill(marker)
  return b
}

/** Registry-backed fetch fake keyed `<audioId>.<ext>`; records every call. */
function makeFetch(clips: Record<string, Uint8Array>) {
  const calls: string[] = []
  const fetchBytes: AudioAssemblyArgs["fetchBytes"] = async ({ audioId, ext }) => {
    const key = `${audioId}.${ext}`
    calls.push(key)
    const bytes = clips[key]
    if (!bytes) throw Object.assign(new Error(`audio not found (404): ${key}`), { status: 404 })
    return bytes
  }
  return { calls, fetchBytes }
}

function baseArgs(over: Partial<AudioAssemblyArgs>): AudioAssemblyArgs {
  return {
    cells: [],
    settings: SETTINGS,
    projectId: "p1",
    fileSlug: "genesis",
    langCode: "swh",
    mode: "separate-clips",
    // A book has nothing to follow, so it follows its recordings.
    timing: "recordings",
    fetchBytes: async () => new Uint8Array([1]),
    decode: fakeDecode,
    ...over,
  }
}

/** The audio entries: everything but the list beside them. */
const audioOf = (result: { entries: { name: string; data: Blob }[] }) => result.entries.filter((e) => !e.name.endsWith(".csv"))
const namesOf = (result: { entries: { name: string; data: Blob }[] }) => audioOf(result).map((e) => e.name)

/** A written WAV: its format and its samples, found by walking its chunks (a
 *  clip's WAV carries a timestamp chunk ahead of its audio). */
async function readWav(blob: Blob) {
  const buf = await blob.arrayBuffer()
  const dv = new DataView(buf)
  const chunks = new Map<string, { start: number; size: number }>()
  let at = 12
  while (at + 8 <= buf.byteLength) {
    const id = String.fromCharCode(dv.getUint8(at), dv.getUint8(at + 1), dv.getUint8(at + 2), dv.getUint8(at + 3))
    const size = dv.getUint32(at + 4, true)
    chunks.set(id, { start: at + 8, size })
    at += 8 + size + (size % 2)
  }
  const fmt = chunks.get("fmt ")!
  const data = chunks.get("data")!
  const samples = new Int16Array(data.size / 2)
  for (let i = 0; i < samples.length; i++) samples[i] = dv.getInt16(data.start + i * 2, true)
  return {
    samples,
    audioFormat: dv.getUint16(fmt.start, true),
    channels: dv.getUint16(fmt.start + 2, true),
    sampleRate: dv.getUint32(fmt.start + 4, true),
    bitsPerSample: dv.getUint16(fmt.start + 14, true),
  }
}

const wavSamples = async (blob: Blob): Promise<Int16Array> => (await readWav(blob)).samples
const wavSampleCount = async (blob: Blob): Promise<number> => (await wavSamples(blob)).length

/** A list beside the audio, each row by column name. */
async function csvRows(result: { entries: { name: string; data: Blob }[] }, name = "manifest.csv"): Promise<Record<string, string>[]> {
  const [header, ...rows] = (await result.entries.find((e) => e.name === name)!.data.text()).trim().split("\n")
  const cols = header.split(",")
  return rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [cols[i], v])))
}
const manifestRows = (result: { entries: { name: string; data: Blob }[] }) => csvRows(result)

describe("assembleAudioEntries — separate-clips", () => {
  // CHANGED BY DESIGN (AQU-2488): entries are named by the line's number among
  // the file's lines and its character (they were `<nnn>_<line id>_<voice>`).
  // AQU-2488 (fifth review, Nov 10): decoded once, only to be measured.
  it("passes untrimmed unique clips through as raw stored bytes", async () => {
    const stored = clipBytes(10, 6)
    const { fetchBytes } = makeFetch({ "a1.mp3": stored })
    let decodes = 0
    const result = await assembleAudioEntries(baseArgs({
      cells: [audioCell("c1", "a1", "mp3", 6)],
      fetchBytes,
      decode: async (b) => { decodes++; return fakeDecode(b) },
    }))
    expect(namesOf(result)).toEqual(["L0001_Mary.mp3"])
    expect(result.entries[0].data.type).toBe("audio/mpeg")
    expect(new Uint8Array(await result.entries[0].data.arrayBuffer())).toEqual(stored)
    expect(decodes).toBe(1)
  })

  // AQU-2488: one list in every zip.
  it("writes the list beside the clips: line, character, track, place and take", async () => {
    const { fetchBytes } = makeFetch({ "a1.mp3": clipBytes(10, 100), "a2.mp3": clipBytes(20, 150) })
    const result = await assembleAudioEntries(baseArgs({
      cells: [audioCell("c1", "a1", "mp3", 100), audioCell("c2", "a2", "mp3", 150)],
      fetchBytes,
    }))
    expect(result.entries.map((e) => e.name)).toEqual(["L0001_Mary.mp3", "L0002_John.mp3", "manifest.csv"])
    expect((await manifestRows(result)).map((r) => [r.file, r.line, r.character, r.start_seconds, r.end_seconds, r.take, r.cell_id])).toEqual([
      ["L0001_Mary.mp3", "1", "Mary", "0", "0.1", "a1", "c1"],
      ["L0002_John.mp3", "2", "John", "0.1", "0.25", "a2", "c2"],
    ])
  })

  it("decodes + slices trimmed clips to per-cell WAVs", async () => {
    const { fetchBytes } = makeFetch({ "a1.webm": clipBytes(10, 10) })
    const result = await assembleAudioEntries(baseArgs({
      cells: [audioCell("c1", "a1", "webm", 10, { trimStartMs: 2, trimEndMs: 7 })],
      fetchBytes,
    }))
    expect(namesOf(result)).toEqual(["L0001_Mary.wav"])
    expect(await wavSampleCount(result.entries[0].data)).toBe(5 * MS) // 5ms of the 10ms clip
  })

  // CHANGED BY DESIGN (AQU-2488): one recording over several lines (a voice
  // generated for lines together, a chapter uploaded as one file) is written
  // ONCE. It used to come out as one WAV per line it covers.
  it("writes a clip shared by neighbouring lines once, fetched once", async () => {
    const { calls, fetchBytes } = makeFetch({ "combo.webm": clipBytes(10, 100) })
    const result = await assembleAudioEntries(baseArgs({
      cells: [audioCell("c1", "combo", "webm", 100), audioCell("c2", "combo", "webm", 100)],
      fetchBytes,
    }))
    expect(namesOf(result)).toEqual(["L0001_Mary.webm"])
    expect(calls).toEqual(["combo.webm"])
    // Neither line is reported as having no audio.
    expect(result.skipped).toEqual([])
  })

  it("prefers the lossless WAV sibling for generated webm clips, falling back when missing", async () => {
    const wavBytes = clipBytes(20, 8)
    const havingSibling = makeFetch({ "gen-1.wav": wavBytes, "gen-1.webm": clipBytes(10, 4) })
    const withSibling = await assembleAudioEntries(baseArgs({
      cells: [audioCell("c1", "gen-1", "webm", 8, {}, "selectedGeneratedVoiceAudioId")],
      fetchBytes: havingSibling.fetchBytes,
    }))
    expect(havingSibling.calls).toEqual(["gen-1.wav"])
    expect(namesOf(withSibling)).toEqual(["L0001_Mary.wav"])
    expect(new Uint8Array(await withSibling.entries[0].data.arrayBuffer())).toEqual(wavBytes)

    const missingSibling = makeFetch({ "gen-1.webm": clipBytes(10, 4) })
    const fallback = await assembleAudioEntries(baseArgs({
      cells: [audioCell("c1", "gen-1", "webm", 4, {}, "selectedGeneratedVoiceAudioId")],
      fetchBytes: missingSibling.fetchBytes,
    }))
    expect(missingSibling.calls).toEqual(["gen-1.wav", "gen-1.webm"])
    expect(namesOf(fallback)).toEqual(["L0001_Mary.webm"])
    expect(fallback.skipped).toEqual([]) // a sibling miss is not a skipped clip
  })

  // AQU-1575: LOTE's broadcast vendor needs 16-bit / 48 kHz / mono WAV, and a
  // stored clip may be a 24 kHz WAV, a 22.05 kHz WAV or compressed webm. Asked
  // for WAV, nothing passes through as stored.
  it("writes every clip as a 16-bit, 48 kHz, mono WAV when WAV is asked for", async () => {
    const { calls, fetchBytes } = makeFetch({
      "a1.mp3": clipBytes(10, 6),
      "gen-1.wav": clipBytes(20, 8),
      "gen-1.webm": clipBytes(30, 4),
    })
    let decodes = 0
    const result = await assembleAudioEntries(baseArgs({
      audioFormat: "wav",
      cells: [
        audioCell("c1", "a1", "mp3", 6),
        audioCell("c2", "gen-1", "webm", 8, {}, "selectedGeneratedVoiceAudioId"),
      ],
      fetchBytes,
      decode: async (b) => { decodes++; return fakeDecode(b) },
    }))
    expect(namesOf(result)).toEqual(["L0001_Mary.wav", "L0002_John.wav"])
    // The generated clip still starts from its lossless copy. (Fetches run
    // ahead of the writing, so their order is not the lines'.)
    expect([...calls].sort()).toEqual(["a1.mp3", "gen-1.wav"])
    expect(decodes).toBe(2)
    for (const entry of audioOf(result)) {
      expect(await readWav(entry.data)).toMatchObject({ audioFormat: 1, channels: 1, sampleRate: 48_000, bitsPerSample: 16 })
    }
    expect(await wavSampleCount(result.entries[0].data)).toBe(6 * MS)
    expect(await wavSampleCount(result.entries[1].data)).toBe(8 * MS)
  })

  it("keeps passing stored clips through when the format is the original", async () => {
    const stored = clipBytes(10, 6)
    const { fetchBytes } = makeFetch({ "a1.mp3": stored })
    const result = await assembleAudioEntries(baseArgs({
      audioFormat: "original",
      cells: [audioCell("c1", "a1", "mp3", 6)],
      fetchBytes,
    }))
    expect(namesOf(result)).toEqual(["L0001_Mary.mp3"])
    expect(new Uint8Array(await result.entries[0].data.arrayBuffer())).toEqual(stored)
  })

  it("records skips (no audio, fetch failure) and still completes with the rest", async () => {
    const { fetchBytes } = makeFetch({ "a1.mp3": clipBytes(10, 6) }) // a2 missing → 404
    const result = await assembleAudioEntries(baseArgs({
      cells: [audioCell("c1", "a1", "mp3", 6), cell({ id: "c-text" }), audioCell("c2", "a2", "mp3", 6)],
      fetchBytes,
    }))
    expect(namesOf(result)).toEqual(["L0001_Mary.mp3"])
    expect(result.skipped).toEqual([
      { cellId: "c-text", reason: "no audio" },
      { cellId: "c2", reason: expect.stringContaining("404") },
    ])
  })

  // AQU-2488: a take nobody has measured is measured by decoding it before it
  // is placed; one that cannot be read is reported, not dropped in silence.
  it("measures a take whose length nobody stored, and reports one it cannot read", async () => {
    const unmeasured = (id: string, audioId: string) =>
      cell({ id, selectedAudioId: audioId, attachments: { [audioId]: { url: `frontier-audio://${audioId}.mp3`, type: "audio/mp3" } } })
    const { fetchBytes } = makeFetch({ "a1.mp3": clipBytes(10, 100) })
    const result = await assembleAudioEntries(baseArgs({
      cells: [unmeasured("c1", "a1"), unmeasured("c2", "a2")],
      fetchBytes,
    }))
    expect(namesOf(result)).toEqual(["L0001_Mary.mp3"])
    expect((await manifestRows(result)).map((r) => [r.start_seconds, r.end_seconds])).toEqual([["0", "0.1"]])
    // AQU-2488 (review, Nov 9): the take that could not be read is named.
    expect((await csvRows(result, "not-exported.csv")).map((r) => [r.cell_id, r.reason])).toEqual([["c2", "the recording could not be read"]])
    expect(result.skipped).toEqual([{ cellId: "c2", reason: expect.stringContaining("404") }])
  })

  it("reports per-clip progress and aborts between clips with an AbortError", async () => {
    const { fetchBytes } = makeFetch({ "a1.mp3": clipBytes(10, 6), "a2.mp3": clipBytes(10, 6) })
    const progress: [number, number][] = []
    await assembleAudioEntries(baseArgs({
      cells: [audioCell("c1", "a1", "mp3", 6), audioCell("c2", "a2", "mp3", 6)],
      fetchBytes,
      onProgress: (done, total) => progress.push([done, total]),
    }))
    expect(progress).toEqual([[1, 2], [2, 2]])

    const controller = new AbortController()
    await expect(
      assembleAudioEntries(baseArgs({
        cells: [audioCell("c1", "a1", "mp3", 6), audioCell("c2", "a2", "mp3", 6)],
        fetchBytes,
        signal: controller.signal,
        onProgress: (done) => { if (done === 1) controller.abort() },
      })),
    ).rejects.toMatchObject({ name: "AbortError" })
  })
})

describe("assembleAudioEntries — file-clip", () => {
  it("joins every line's post-trim audio into one <fileSlug>_all.wav", async () => {
    const { fetchBytes } = makeFetch({
      "a1.webm": clipBytes(10, 100),
      "a2.webm": clipBytes(20, 10),
    })
    const result = await assembleAudioEntries(baseArgs({
      mode: "file-clip",
      cells: [
        audioCell("c1", "a1", "webm", 100),
        audioCell("c2", "a2", "webm", 10, { trimStartMs: 2, trimEndMs: 7 }), // → 5 ms
        cell({ id: "c-text" }),
      ],
      fetchBytes,
    }))
    expect(result.entries.map((e) => e.name)).toEqual(["genesis_all.wav", "manifest.csv"])
    expect(await wavSampleCount(result.entries[0].data)).toBe(105 * MS) // 100 + 5, trims applied
    expect(result.skipped).toEqual([{ cellId: "c-text", reason: "no audio" }])
  })

  it("emits no entry when nothing decodes", async () => {
    const { fetchBytes } = makeFetch({})
    const result = await assembleAudioEntries(baseArgs({
      mode: "file-clip",
      cells: [audioCell("c1", "a1", "webm", 100)],
      fetchBytes,
    }))
    expect(result.entries).toEqual([])
    expect(result.skipped).toEqual([{ cellId: "c1", reason: expect.stringContaining("404") }])
  })

  // AQU-2488: every track that holds sound is in the export (it used to be
  // the main track only).
  it("mixes a second voice on an added track in with the main one", async () => {
    const line = cell({
      id: "c1",
      selectedAudioId: "a-main",
      selectedBySlot: { "trk-2": "a-two" },
      attachments: {
        "a-main": { url: "frontier-audio://a-main.webm", type: "audio/webm", durationMs: 100 },
        "a-two": { url: "frontier-audio://a-two.webm", type: "audio/webm", durationMs: 100, slot: "trk-2" },
      },
    } as Partial<CellData>)
    const { fetchBytes } = makeFetch({ "a-main.webm": clipBytes(20, 100), "a-two.webm": clipBytes(30, 100) })
    const result = await assembleAudioEntries(baseArgs({ mode: "file-clip", cells: [line], fetchBytes }))
    const s = await wavSamples(result.entries[0].data)
    expect(s.length).toBe(100 * MS)
    expect(Math.abs(s[50 * MS] - (Math.round(0.2 * 32767) + Math.round(0.3 * 32767)))).toBeLessThanOrEqual(1)
  })

  // Data egress takes everything: a hidden line's recording too (its own
  // option for that is a later step).
  it("includes a hidden line's recording", async () => {
    const { fetchBytes } = makeFetch({ "a1.webm": clipBytes(10, 100), "a2.webm": clipBytes(20, 50) })
    const result = await assembleAudioEntries(baseArgs({
      mode: "file-clip",
      cells: [audioCell("c1", "a1", "webm", 100), { ...audioCell("c2", "a2", "webm", 50), hidden: true } as CellData],
      fetchBytes,
    }))
    expect(await wavSampleCount(result.entries[0].data)).toBe(150 * MS)
    expect(result.skipped).toEqual([])
  })
})

describe("assembleAudioEntries — voice-clips", () => {
  it("joins each voice's sound with trims applied, first-appearance order", async () => {
    const { fetchBytes } = makeFetch({
      "a1.webm": clipBytes(10, 10),
      "a2.webm": clipBytes(20, 150),
      "a3.webm": clipBytes(30, 60),
    })
    const result = await assembleAudioEntries(baseArgs({
      mode: "voice-clips",
      cells: [
        audioCell("c1", "a1", "webm", 10, { trimStartMs: 2, trimEndMs: 7 }), // Mary, 5 ms
        audioCell("c2", "a2", "webm", 150), // John, 150 ms
        audioCell("c3", "a3", "webm", 60), // Mary, 60 ms
      ],
      fetchBytes,
    }))
    expect(namesOf(result)).toEqual(["Mary.wav", "John.wav"])
    expect(await wavSampleCount(result.entries[0].data)).toBe(65 * MS) // 5 + 60
    expect(await wavSampleCount(result.entries[1].data)).toBe(150 * MS)
    // The list says where each recording sits in the file it is in.
    expect((await manifestRows(result)).map((r) => [r.cell_id, r.file, r.start_seconds, r.end_seconds])).toEqual([
      ["c1", "Mary.wav", "0", "0.005"],
      ["c2", "John.wav", "0", "0.15"],
      ["c3", "Mary.wav", "0.005", "0.065"],
    ])
  })

  it("disambiguates same-named cast members with _2 suffixes", async () => {
    const twins: ProjectTtsSettings = {
      voices: [{ id: "v1", name: "Sam" }, { id: "v2", name: "Sam" }],
      castAssignments: { c1: "v1", c2: "v2" },
    }
    const { fetchBytes } = makeFetch({ "a1.webm": clipBytes(10, 10), "a2.webm": clipBytes(20, 10) })
    const result = await assembleAudioEntries(baseArgs({
      mode: "voice-clips",
      settings: twins,
      cells: [audioCell("c1", "a1", "webm", 10), audioCell("c2", "a2", "webm", 10)],
      fetchBytes,
    }))
    expect(namesOf(result)).toEqual(["Sam.wav", "Sam_2.wav"])
  })

  // CHANGED BY DESIGN (AQU-2488): one word for a line nobody cast. Data egress
  // used to file it under the project's default voice's name.
  it("files a line nobody cast under NO_CHARACTER, names in their own script kept", async () => {
    const cast: ProjectTtsSettings = { voices: [{ id: "v-m", name: "موسى" }], castAssignments: { c1: "v-m" } }
    const { fetchBytes } = makeFetch({ "a1.webm": clipBytes(10, 10), "a2.webm": clipBytes(20, 10) })
    const result = await assembleAudioEntries(baseArgs({
      mode: "voice-clips",
      settings: cast,
      cells: [audioCell("c1", "a1", "webm", 10), audioCell("c-uncast", "a2", "webm", 10)],
      fetchBytes,
    }))
    expect(namesOf(result)).toEqual(["موسى.wav", "NO_CHARACTER.wav"])
  })
})

describe("voice-timeline", () => {
  it("emits equal-length stems per voice with clips at their offsets", async () => {
    const { fetchBytes } = makeFetch({
      "a1.webm": clipBytes(50, 100), // Mary
      "a2.webm": clipBytes(40, 150), // John
      "a3.webm": clipBytes(30, 50),  // Mary
    })
    const result = await assembleAudioEntries(baseArgs({
      mode: "voice-timeline",
      cells: [
        audioCell("c1", "a1", "webm", 100),
        audioCell("c2", "a2", "webm", 150),
        audioCell("c3", "a3", "webm", 50),
      ],
      fetchBytes,
    }))
    expect(namesOf(result)).toEqual(["Mary_timeline.wav", "John_timeline.wav"])
    // Identical length is the mode's contract — stems must line up in a DAW.
    const mary = await wavSamples(result.entries[0].data)
    const john = await wavSamples(result.entries[1].data)
    expect(mary.length).toBe(300 * MS)
    expect(john.length).toBe(300 * MS)
    expect(mary[0]).not.toBe(0)
    expect(mary[150 * MS]).toBe(0) // John's span is silence on Mary's stem
    expect(mary[250 * MS]).not.toBe(0)
    expect(john[0]).toBe(0)
    expect(john[150 * MS]).not.toBe(0)
    expect(john[250 * MS]).toBe(0)
  })

  // CHANGED BY DESIGN (AQU-2488): "Voice timeline stems" IS the timeline now.
  // On a file that follows its source each take sits at its own time on the
  // file's clock (the stems used to be the takes laid end to end in document
  // order, which did not line up with a film).
  it("on a file that follows its source, lays each voice's takes at their own times", async () => {
    const timed = (id: string, audioId: string, startTime: number) =>
      ({ ...audioCell(id, audioId, "webm", 100), startTime, endTime: startTime + 0.5 }) as CellData
    const { fetchBytes } = makeFetch({ "a1.webm": clipBytes(50, 100), "a2.webm": clipBytes(40, 100) })
    const result = await assembleAudioEntries(baseArgs({
      mode: "voice-timeline",
      timing: "source",
      cells: [timed("c1", "a1", 1), timed("c2", "a2", 2)],
      fetchBytes,
    }))
    const mary = await wavSamples(result.entries[0].data)
    const john = await wavSamples(result.entries[1].data)
    // From 0:00 to the end of the last line: 2.5 s.
    expect([mary.length, john.length]).toEqual([2500 * MS, 2500 * MS])
    expect([mary[500 * MS], mary[1050 * MS], mary[2050 * MS]]).toEqual([0, Math.round(0.5 * 32767), 0])
    expect([john[1050 * MS], john[2050 * MS]]).toEqual([0, Math.round(0.4 * 32767)])
  })

  // AQU-2488: a line with no times has no place on the clock of a file that
  // follows its source. It is left out and the manifest says why.
  it("reports a line with no place on the file's clock", async () => {
    const timed = { ...audioCell("c1", "a1", "webm", 100), startTime: 1, endTime: 2 } as CellData
    const { fetchBytes } = makeFetch({ "a1.webm": clipBytes(50, 100), "a2.webm": clipBytes(40, 100) })
    const result = await assembleAudioEntries(baseArgs({
      mode: "voice-timeline",
      timing: "source",
      cells: [timed, audioCell("c2", "a2", "webm", 100)],
      fetchBytes,
    }))
    expect(namesOf(result)).toEqual(["Mary_timeline.wav"])
    expect(result.skipped).toEqual([{ cellId: "c2", reason: "no time on this file's clock" }])
  })
})

// AQU-1862: an hour of audio is ~690 MB of Float32, so what the assembler is
// still HOLDING when it moves to the next clip is the whole bug. peakPcmBytes
// reports it; these lock it to roughly one clip in every mode.
describe("assembleAudioEntries — retained PCM is bounded by one clip", () => {
  const clips = { "a1.webm": clipBytes(50, 100), "a2.webm": clipBytes(40, 150), "a3.webm": clipBytes(30, 50) }
  const cells = () => [
    audioCell("c1", "a1", "webm", 100),
    audioCell("c2", "a2", "webm", 150),
    audioCell("c3", "a3", "webm", 50),
  ]
  /** Decoded Float32 (4 B) + its PCM16 copy (2 B) for the biggest clip. */
  const oneClipCeiling = 150 * MS * 6
  const allClipsFloat32 = (100 + 150 + 50) * MS * 4

  for (const mode of ["file-clip", "voice-clips", "voice-timeline"] as const) {
    it(`${mode} never retains more than the clip in flight`, async () => {
      const { fetchBytes } = makeFetch(clips)
      const result = await assembleAudioEntries(baseArgs({ mode, cells: cells(), fetchBytes }))
      expect(result.entries.length).toBeGreaterThan(0)
      expect(result.peakPcmBytes).toBeLessThanOrEqual(oneClipCeiling)
      expect(result.peakPcmBytes).toBeLessThan(allClipsFloat32)
    })
  }

  it("decodes a recording once for every piece cut from it, and lets it go", async () => {
    // A take cut in three is one recording: one fetch, one decode, and it must
    // not then sit in memory for the rest of the file.
    const P1 = "audio-c1-1700000000-take", P2 = "audio-c1-1700000001-take", P3 = "audio-c1-1700000002-take"
    const piece = (trimStartMs: number, trimEndMs: number, pieceOf?: string) => ({
      url: `frontier-audio://${P1}.webm`, type: "audio/webm", durationMs: 300, trimStartMs, trimEndMs, ...(pieceOf ? { pieceOf } : {}),
    })
    const cut = cell({
      id: "c1",
      selectedAudioId: P1,
      attachments: { [P1]: piece(0, 100), [P2]: piece(100, 200, P1), [P3]: piece(200, 300, P1) } as unknown as CellData["attachments"],
    })
    const { fetchBytes, calls } = makeFetch({ [`${P1}.webm`]: clipBytes(60, 300) })
    let decodes = 0
    const result = await assembleAudioEntries(baseArgs({
      mode: "separate-clips",
      cells: [cut],
      fetchBytes,
      decode: async (b) => { decodes++; return fakeDecode(b) },
    }))
    expect(calls).toEqual([`${P1}.webm`])
    expect(decodes).toBe(1)
    expect(namesOf(result)).toEqual(["L0001p1_Mary.wav", "L0001p2_Mary.wav", "L0001p3_Mary.wav"])
    // The recording's floats, plus one piece's 16-bit copy at a time.
    expect(result.peakPcmBytes).toBeLessThanOrEqual(300 * MS * 4 + 100 * MS * 2)
  })
})

// AQU-1758 (Sam, Oct 29): on a book, a pause someone dragged open — before a
// verse's take, or between two pieces of a cut take — plays as silence in the
// app, so the shapes that keep the timeline put it in as silence, and every
// piece of a cut take is in it.
describe("assembleAudioEntries — a book's dragged-open pauses", () => {
  // A take is the line's own when its id is seeded with the line's.
  const A1 = "audio-c1-1700000000-take", P1 = "audio-c2-1700000000-take", P2 = "audio-c2-1700000001-take"
  // c1 (Mary): a 100 ms take, 50 ms into its line → 50 + 100 ms.
  // c2 (John): a cut take of one 100 ms recording — 0–40 ms, then 60–100 ms
  // moved 60 ms along from the first piece's end → 40 + 60 (silence) + 40 ms.
  const book = () => [
    cell({
      id: "c1",
      selectedAudioId: A1,
      attachments: { [A1]: { url: `frontier-audio://${A1}.webm`, type: "audio/webm", durationMs: 100, targetOffsetMs: 50 } },
    }),
    cell({
      id: "c2",
      selectedAudioId: P1,
      attachments: {
        [P1]: { url: `frontier-audio://${P1}.webm`, type: "audio/webm", durationMs: 100, trimEndMs: 40 },
        [P2]: { url: `frontier-audio://${P1}.webm`, type: "audio/webm", durationMs: 100, trimStartMs: 60, pieceOf: P1, targetOffsetMs: 60 },
      } as unknown as CellData["attachments"],
    }),
  ]
  const clips = () => makeFetch({ [`${A1}.webm`]: clipBytes(50, 100), [`${P1}.webm`]: clipBytes(40, 100) })
  const C1 = (50 + 100) * MS
  const C2 = (40 + 60 + 40) * MS

  it("file-clip: the pause and the gap between pieces are silence; every piece is there", async () => {
    const { fetchBytes, calls } = clips()
    const result = await assembleAudioEntries(baseArgs({ mode: "file-clip", cells: book(), fetchBytes }))
    const s = await wavSamples(result.entries[0].data)
    expect(s.length).toBe(C1 + C2)
    expect(s.slice(0, 50 * MS).every((v) => v === 0)).toBe(true)
    expect(s[50 * MS]).not.toBe(0)
    expect(s[C1]).not.toBe(0) // piece 1
    expect(s.slice(C1 + 40 * MS, C1 + 100 * MS).every((v) => v === 0)).toBe(true)
    expect(s[C1 + 100 * MS]).not.toBe(0) // piece 2
    // The two pieces are one recording, fetched once.
    expect(calls.filter((c) => c === `${P1}.webm`)).toHaveLength(1)
  })

  // CHANGED BY DESIGN (AQU-2488, E3): "One clip per voice" is Stems with the
  // silence closed up — each voice's SOUND joined with no silence, for a voice
  // sample. It used to keep the dragged pause and the gap between pieces
  // (150 ms and 140 ms); every piece is still there.
  it("voice-clips: each voice's sound, every piece, with no silence between", async () => {
    const { fetchBytes } = clips()
    const result = await assembleAudioEntries(baseArgs({ mode: "voice-clips", cells: book(), fetchBytes }))
    expect(namesOf(result)).toEqual(["Mary.wav", "John.wav"])
    expect(await wavSampleCount(result.entries[0].data)).toBe(100 * MS)
    const john = await wavSamples(result.entries[1].data)
    expect(john.length).toBe((40 + 40) * MS)
    expect(john.every((v) => v !== 0)).toBe(true)
  })

  it("voice-timeline: each line takes its whole length, pause and gaps included", async () => {
    const { fetchBytes } = clips()
    const result = await assembleAudioEntries(baseArgs({ mode: "voice-timeline", cells: book(), fetchBytes }))
    const mary = await wavSamples(result.entries[0].data)
    const john = await wavSamples(result.entries[1].data)
    expect(mary.length).toBe(C1 + C2)
    expect(john.length).toBe(C1 + C2)
    expect(mary[10]).toBe(0)
    expect(mary[50 * MS]).not.toBe(0)
    expect(john[C1]).not.toBe(0)
    expect(john[C1 + 50 * MS]).toBe(0)
    expect(john[C1 + 100 * MS]).not.toBe(0)
  })
})

// AQU-2432 (Sam, Nov 6, rule 7): following the recordings a take can be
// dragged over the end of the take before it, and playback plays both. The
// shapes that keep the timeline lay it there and mix the two.
describe("assembleAudioEntries — a book's line dragged over the end of the one before it (AQU-2432)", () => {
  const A1 = "audio-c1-1700000000-take", A2 = "audio-c2-1700000000-take", A3 = "audio-c3-1700000000-take"
  // c1 (Mary) and c2 (John): 100 ms takes; c2 pulled 60 ms back over c1's end (more than the 50 ms wobble).
  const line = (id: string, take: string, recordingsOffsetMs?: number) =>
    cell({
      id,
      selectedAudioId: take,
      attachments: { [take]: { url: `frontier-audio://${take}.webm`, type: "audio/webm", durationMs: 100, ...(recordingsOffsetMs != null ? { recordingsOffsetMs } : {}) } },
    })
  // AQU-2488 (review, Nov 9): levels whose sums stay under Play's -1 dBFS peak
  // guard, so where two sound at once the sum comes out exactly.
  const clips = () => makeFetch({ [`${A1}.webm`]: clipBytes(50, 100), [`${A2}.webm`]: clipBytes(35, 100), [`${A3}.webm`]: clipBytes(30, 100) })
  const q = (v: number) => Math.round(v * 32767)

  it("file-clip: the later take starts 60 ms before the earlier ends, and the two are summed there", async () => {
    const { fetchBytes } = clips()
    const result = await assembleAudioEntries(baseArgs({ mode: "file-clip", cells: [line("c1", A1), line("c2", A2, -60)], fetchBytes }))
    const s = await wavSamples(result.entries[0].data)
    expect(s.length).toBe(140 * MS)
    expect(s[10]).toBe(q(0.5))
    expect(Math.abs(s[80 * MS] - (q(0.5) + q(0.35)))).toBeLessThanOrEqual(1)
    expect(s[130 * MS]).toBe(q(0.35))
  })

  it("voice-timeline: each voice's line where playback starts it", async () => {
    const { fetchBytes } = clips()
    const result = await assembleAudioEntries(baseArgs({ mode: "voice-timeline", cells: [line("c1", A1), line("c2", A2, -60)], fetchBytes }))
    const mary = await wavSamples(result.entries[0].data)
    const john = await wavSamples(result.entries[1].data)
    expect(mary.length).toBe(140 * MS)
    expect(john.length).toBe(140 * MS)
    expect(mary[99 * MS]).not.toBe(0)
    expect(mary[110 * MS]).toBe(0)
    expect(john[30 * MS]).toBe(0)
    expect(john[50 * MS]).toBe(q(0.35))
  })

  it("voice-timeline: one voice's lines that overlap are mixed in its stem", async () => {
    const { fetchBytes } = clips()
    // c1 and c3 are both Mary's; c3 pulled 60 ms back over c1's end.
    const result = await assembleAudioEntries(baseArgs({ mode: "voice-timeline", cells: [line("c1", A1), line("c3", A3, -60)], fetchBytes }))
    expect(audioOf(result)).toHaveLength(1)
    const mary = await wavSamples(result.entries[0].data)
    expect(mary.length).toBe(140 * MS)
    expect(mary[10]).toBe(q(0.5))
    expect(Math.abs(mary[80 * MS] - (q(0.5) + q(0.3)))).toBeLessThanOrEqual(1)
    expect(mary[130 * MS]).toBe(q(0.3))
  })
})
