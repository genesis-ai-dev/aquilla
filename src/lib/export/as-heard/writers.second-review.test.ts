// AQU-2488 (second review, Nov 9): the writers' findings of the second
// review ("exports-writers-fixes-findings.md"), each as the scenario the
// reviewer gave, entered at the export a person runs (a Mix, a chapter file,
// a Clip), never at a part of it on its own. Audio is faked as in
// write.test.ts: each recording is a known length at a known level.

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { exportAudioByChapter } from "@/lib/export/audio-chapter"
import { exportAudioByCharacter } from "@/lib/export/audio-by-character"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { encodeWavPcm16, quantisePcm16 } from "@/lib/audio/wav-encode"
import { ExportTooLongError } from "./encode"
import { guardedLevel } from "./peak-guard"
import { exportAsHeard } from "./run"
import { buildAsHeardList } from "./list"
import { MAIN, MUSIC, bookLine, fakeAudio, takeId, timedLine, withCutTake, withTake } from "./test-lines"
import { timecode, writeClips, writeMix } from "./write"

const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)
const RATE = 48_000

/** A 16-bit mono WAV's samples, as stored (−32768 … 32767). */
async function pcm16(blob: Blob): Promise<Int16Array> {
  const buf = await blob.arrayBuffer()
  const view = new DataView(buf)
  let at = 12
  while (at + 8 <= buf.byteLength) {
    const id = String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))
    const size = view.getUint32(at + 4, true)
    if (id === "data") return new Int16Array(buf.slice(at + 8, at + 8 + size))
    at += 8 + size + (size % 2)
  }
  throw new Error("no data chunk")
}

/** Byte for byte (a failing `toEqual` on a whole WAV takes minutes to print). */
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])
const loudest = (samples: Int16Array) => samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
/** What the guard holds a steady level to, as a 16-bit sample (rounded up). */
const heldTo = (level: number) => Math.ceil(guardedLevel(level) * 32767) + 1

describe("finding 4: a file loud from its very first sample is limited from that sample, not clipped", () => {
  it("a Mix whose two takes start together at 0:00, summing to 1.5", async () => {
    const cells = [
      withTake(timedLine("a", 0, 2), { ms: 2000 }),
      withTake(timedLine("b", 0, 2), { ms: 2000 }),
      withTake(timedLine("c", 3, 4), { ms: 1000 }),
    ]
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    const audio = fakeAudio({ [rec("a")]: { sec: 2, level: 0.75 }, [rec("b")]: { sec: 2, level: 0.75 }, [rec("c")]: { sec: 1, level: 0.4 } })
    const out = await writeMix(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], name: "ep" })
    const samples = await pcm16(out.entries[0].data)
    // Nothing reaches full scale, from sample 0 on.
    expect(loudest(samples.subarray(0, 600))).toBeLessThanOrEqual(heldTo(1.5))
    expect(loudest(samples)).toBeLessThan(32767)
    // Exactly as long as before, and nothing moved: the loud part stops and
    // the quiet take starts on the same samples as they are placed.
    expect(samples.length).toBe(4 * RATE)
    expect(samples[2 * RATE - 1]).not.toBe(0)
    expect(samples[2 * RATE]).toBe(0)
    expect(samples[3 * RATE - 1]).toBe(0)
    expect(samples[3 * RATE]).toBe(Math.round(Math.fround(0.4) * 32767))
  })

  it("a By chapter file that starts while music and a voice overlap across the cut", async () => {
    const cells = [
      withTake(bookLine("v1", { context: "GEN 1:1", group: "GEN 1:1" }), { ms: 2000 }),
      withTake(withTake(bookLine("v2", { context: "GEN 2:1", group: "GEN 2:1" }), { ms: 2000 }), { ms: 3000, slot: MUSIC.slot }),
    ]
    const audio = fakeAudio({ [rec("v1")]: { sec: 2, level: 0.3 }, [rec("v2")]: { sec: 2, level: 0.75 }, [rec("v2", MUSIC.slot)]: { sec: 3, level: 0.75 } })
    const result = await exportAudioByChapter({
      cells, timing: "recordings", tracks: [MAIN, MUSIC], projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const two = await pcm16(new Blob([(await zip.file("GEN_2.wav")!.async("uint8array")) as BlobPart]))
    expect(loudest(two.subarray(0, 600))).toBeLessThanOrEqual(heldTo(1.5))
    expect(loudest(two)).toBeLessThan(32767)
    // Its length is the music's, and the voice stops where it stops.
    expect(two.length).toBe(3 * RATE)
    const one = await pcm16(new Blob([(await zip.file("GEN_1.wav")!.async("uint8array")) as BlobPart]))
    expect(one.length).toBe(2 * RATE)
    expect(one[0]).toBe(Math.round(Math.fround(0.3) * 32767))
  })

  it("a Clip of a 0.9 take raised by 6 dB", async () => {
    const cells = [withTake(timedLine("a", 10, 11), { ms: 1000, gainDb: 6 })]
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.9 } })
    const out = await writeClips(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], as: "encoded" })
    const samples = await pcm16(out.entries[0].data)
    const raised = 0.9 * 10 ** (6 / 20)
    expect(loudest(samples.subarray(0, 600))).toBeLessThanOrEqual(heldTo(raised))
    expect(loudest(samples)).toBeLessThan(32767)
    expect(samples.length).toBe(RATE)
  })
})

describe("finding 5: a stem, a one-voice chapter file and a raised Clip are the recordings unless their own sound would pass full scale", () => {
  const io = (recordings: Parameters<typeof fakeAudio>[0]) => {
    const audio = fakeAudio(recordings)
    return { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }
  }
  const zipped = async (blob: Blob) => {
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    return {
      wav: async (name: string) => pcm16(new Blob([(await zip.file(name)!.async("uint8array")) as BlobPart])),
      text: async (name: string) => zip.file(name)!.async("string"),
      bytes: async (name: string) => zip.file(name)!.async("uint8array"),
      names: Object.keys(zip.files),
    }
  }
  const atLevel = (level: number) => quantisePcm16(Math.fround(level))

  it("the reviewer's probe: one take at 0.95, alone, is its stem bit for bit (the Mix is still guarded, as Play is)", async () => {
    const cells = [withTake(timedLine("a", 0, 1), { ms: 1000 })]
    const recordings = { [rec("a")]: { sec: 1, level: 0.95 } }
    const result = await exportAudioByCharacter({ cells, settings: undefined, timing: "source", tracks: [MAIN], fileBase: "ep", langCode: "en", ...io(recordings) })
    const zip = await zipped(result.blob)
    const stem = await zip.wav("ep_en_NO_CHARACTER.wav")
    const recorded = new Uint8Array(await encodeWavPcm16(new Float32Array(RATE).fill(0.95), RATE).arrayBuffer())
    expect(sameBytes(await zip.bytes("ep_en_NO_CHARACTER.wav"), recorded)).toBe(true)
    expect(stem[0]).toBe(31129)
    // Nothing in its list says it was turned down.
    expect(await zip.text("manifest.csv")).not.toMatch(/full scale/)
    // The Mix of the same line still goes through Play's guard.
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    const mix = await writeMix(list, { io: io(recordings), tracks: [MAIN], name: "m" })
    expect((await pcm16(mix.entries[0].data))[RATE / 2]).toBeLessThan(31129)
  })

  it("two overlapping loud takes in one stem are guarded from where they would pass full scale, and the list says so", async () => {
    const cells = [withTake(timedLine("a", 0, 2), { ms: 2000 }), withTake(timedLine("b", 1, 3), { ms: 2000 })]
    const recordings = { [rec("a")]: { sec: 2, level: 0.95 }, [rec("b")]: { sec: 2, level: 0.3 } }
    const result = await exportAudioByCharacter({ cells, settings: undefined, timing: "source", tracks: [MAIN], fileBase: "ep", langCode: "en", ...io(recordings) })
    const zip = await zipped(result.blob)
    const stem = await zip.wav("ep_en_NO_CHARACTER.wav")
    // Before the overlap it is the recording, hot as it is.
    expect(stem[RATE / 2]).toBe(31129)
    // Where they sum to 1.25 it is held to Play's curve, never clipped.
    expect(loudest(stem)).toBeLessThan(32767)
    expect(stem[Math.round(1.5 * RATE)]).toBeLessThanOrEqual(heldTo(1.25))
    expect(stem.length).toBe(3 * RATE)
    // Every row in that stem says it was turned down, and from when.
    // (AQU-2488, third review, Nov 10: and to when, here the stem's end.)
    const rows = (await zip.text("manifest.csv")).trim().split("\n").slice(1)
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row).toMatch(/turned down from 00:00:00\.99\d to 00:00:0\d\.\d{3}, where its sound would pass full scale/)
  })

  it("a By chapter file of one voice is its recordings; one of two voices is guarded as the Mix is", async () => {
    const cells = [
      withTake(bookLine("v1", { context: "GEN 1:1", group: "GEN 1:1" }), { ms: 1000 }),
      withTake(bookLine("v2", { context: "GEN 2:1", group: "GEN 2:1" }), { ms: 1000 }),
      withTake(bookLine("v3", { context: "GEN 2:2", group: "GEN 2:2" }), { ms: 1000 }),
    ]
    const recordings = { [rec("v1")]: { sec: 1, level: 0.95 }, [rec("v2")]: { sec: 1, level: 0.95 }, [rec("v3")]: { sec: 1, level: 0.95 } }
    // Chapter 2 has two characters in it.
    const characterOf = (cell: { id: string }) => (cell.id === "v3" ? { key: "JESUS", name: "JESUS" } : { key: "NARRATOR", name: "NARRATOR" })
    const result = await exportAudioByChapter({ cells, timing: "recordings", tracks: [MAIN], characterOf, ...io(recordings) })
    const zip = await zipped(result.blob)
    const one = await zip.wav("GEN_1.wav")
    expect([...new Set(one)]).toEqual([31129])
    const two = await zip.wav("GEN_2.wav")
    expect(two[RATE / 2]).toBeLessThan(31129)
  })

  it("a Clip raised by 1.5 dB that stays under full scale is written as raised, untouched", async () => {
    const cells = [withTake(timedLine("a", 10, 11), { ms: 1000, gainDb: 1.5 })]
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    const out = await writeClips(list, { io: io({ [rec("a")]: { sec: 1, level: 0.8 } }), tracks: [MAIN], as: "encoded" })
    const samples = await pcm16(out.entries[0].data)
    expect([...new Set(samples)]).toEqual([atLevel(Math.fround(0.8) * 10 ** (1.5 / 20))])
  })
})

describe("finding 8: By line, a cut take one of whose pieces fails — the zip, the lists and the window agree", () => {
  // A WAV take cut in two; piece 1 has a fade, so it is decoded; piece 2 is
  // copied by byte range. "Convert every recording to WAV" is off.
  const ROOT = "audio-a-1700000000-main-p1"
  const cutWav = () => {
    const cell = withCutTake(timedLine("a", 0, 4), 4000, [{ trimStartMs: 0, trimEndMs: 1500 }, { trimStartMs: 2000, trimEndMs: 4000 }])
    const attachments = Object.fromEntries(
      Object.entries(cell.attachments ?? {}).map(([id, att], i) => [id, { ...att, url: `frontier-audio://${ROOT}.wav`, ...(i === 0 ? { fadeInMs: 100 } : {}) }]),
    )
    return { ...cell, attachments } as typeof cell
  }
  const stored = async () => new Uint8Array(await encodeWavPcm16(new Float32Array(4 * RATE).fill(0.25), RATE).arrayBuffer())
  const lists = async (blob: Blob) => {
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const rows = async (name: string) => ((await zip.file(name)?.async("string")) ?? "").trim().split("\n").slice(1).filter((r) => r !== "")
    return { audio: Object.keys(zip.files).filter((n) => n.endsWith(".wav")), manifest: await rows("manifest.csv"), notExported: await rows("not-exported.csv") }
  }

  it("the recording's one fetch fails: no piece is in the zip, both are listed as unreadable, and it is fetched once", async () => {
    let fetches = 0
    const result = await exportAudioPerLine({
      cells: [cutWav()], settings: undefined, projectId: "p1", langCode: "en", timing: "source", tracks: [MAIN], format: "original",
      fetchBytes: async () => {
        fetches += 1
        if (fetches === 1) throw new Error("network blip")
        return stored()
      },
      decode: async () => new Float32Array(4 * RATE).fill(0.25),
    })
    const got = await lists(result.blob)
    expect(fetches).toBe(1)
    expect(got.audio).toEqual([])
    expect(got.manifest).toEqual([])
    expect(got.notExported).toHaveLength(2)
    for (const row of got.notExported) expect(row).toMatch(/the recording could not be read/)
    // What the Export window is told.
    expect({ files: result.files, skipped: result.skipped }).toEqual({ files: 0, skipped: 2 })
  })

  it("the recording is fetched but piece 1 cannot be decoded: piece 2 is shipped and listed, piece 1 is listed as unreadable", async () => {
    let fetches = 0
    const result = await exportAudioPerLine({
      cells: [cutWav()], settings: undefined, projectId: "p1", langCode: "en", timing: "source", tracks: [MAIN], format: "original",
      fetchBytes: async () => {
        fetches += 1
        return stored()
      },
      decode: async () => {
        throw new Error("Unable to decode audio data")
      },
    })
    const got = await lists(result.blob)
    expect(fetches).toBe(1)
    expect(got.audio).toEqual(["en_L0001p2_NO_CHARACTER.wav"])
    expect(got.manifest).toHaveLength(1)
    expect(got.manifest[0]).toMatch(/^en_L0001p2_NO_CHARACTER\.wav,/)
    expect(got.notExported).toHaveLength(1)
    expect(got.notExported[0]).toMatch(/the recording could not be read/)
    expect({ files: result.files, skipped: result.skipped }).toEqual({ files: 1, skipped: 1 })
  })
})

describe("finding 9: what the comments claim is what the export does", () => {
  it("where two takes overlap, a sample can differ from the old two-roundings sum by 2 steps (the comment in render.ts)", async () => {
    const [a, b] = [Math.fround(0.5704654455184937), Math.fround(-0.985214352607727)]
    const cells = [withTake(timedLine("a", 0, 1), { ms: 1000 }), withTake(timedLine("b", 0, 1), { ms: 1000 })]
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: a }, [rec("b")]: { sec: 1, level: b } })
    const out = await writeMix(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], name: "m" })
    const now = (await pcm16(out.entries[0].data))[RATE / 2]
    const before = quantisePcm16(a) + quantisePcm16(b)
    expect(now).toBe(quantisePcm16(Math.fround(a + b)))
    expect(Math.abs(now - before)).toBe(2)
  })
})

describe("finding 9: an export too long for its format is refused before anything is fetched, when the stored lengths already say so", () => {
  it("a film's 13-hour clock and a take nobody has measured: refused, and the take is never fetched to measure it", async () => {
    const cells = [withTake(timedLine("a", 10, 12), { ms: 1000 }), withTake(timedLine("b", 20, 22), { ms: 1000, unmeasured: true })]
    const audio = fakeAudio({ [rec("a")]: { sec: 1, level: 0.1 }, [rec("b")]: { sec: 1, level: 0.1 } })
    const job = { cells, timing: "source" as const, tracks: [MAIN], clockLengthSec: 13 * 3600, io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode } }
    await expect(exportAsHeard(job, { shape: "mix", name: "ep" })).rejects.toThrow(ExportTooLongError)
    expect(audio.fetched).toEqual([])
  })
})

describe("finding 2: By line with 'Convert every recording to WAV' ticked gives the vendor's scripts what dev gave them", () => {
  // A LOTE-like file that follows its recordings, so where a take plays as
  // heard is not where its cue is. c2 is hidden; c4 and c5 are voiced
  // together (one recording over both).
  const SETTINGS = { voices: [{ id: "v-mary", name: "Mary" }], castAssignments: { c1: "v-mary" } }
  const together = "frontier-audio://audio-c4-1700000000-together.wav"
  const project = () => [
    withTake(timedLine("c1", 0.5, 2.25), { ms: 1500, offsetMs: 250, trimStartMs: 125 }),
    withTake(timedLine("c2", 2.5, 3, { hidden: true }), { ms: 500 }),
    withTake(timedLine("c3", 3.5, 5), { ms: 1000 }),
    withTake(timedLine("c4", 5.5, 6), { ms: 1500, url: together }),
    withTake(timedLine("c5", 6, 7), { ms: 1500, url: together }),
  ]
  const recordings = {
    [rec("c1")]: { sec: 1.5, level: 0.1 }, [rec("c2")]: { sec: 0.5, level: 0.1 }, [rec("c3")]: { sec: 1, level: 0.1 },
    "audio-c4-1700000000-together.wav": { sec: 1.5, level: 0.1 },
  }
  const run = async (format: "wav" | "original") => {
    const audio = fakeAudio(recordings)
    const result = await exportAudioPerLine({
      cells: project(), settings: SETTINGS, projectId: "p1", langCode: "en", fileBase: "ep", timing: "recordings", tracks: [MAIN], format,
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const csv = async (name: string) => {
      const text = await zip.file(name)?.async("string")
      if (text == null) return null
      const [header, ...rows] = text.trim().split("\n")
      return { header: header.split(","), rows: rows.map((r) => r.split(",")) }
    }
    return { zip, result, manifest: (await csv("manifest.csv"))!, shared: await csv("shared-lines.csv") }
  }
  /** The `bext` chunk of a WAV: its description and its TimeReference; null when it has none. */
  const stampOf = async (bytes: Uint8Array) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let at = 12
    while (at + 8 <= bytes.byteLength) {
      const id = String.fromCharCode(...bytes.subarray(at, at + 4))
      const size = view.getUint32(at + 4, true)
      if (id === "bext") {
        const p = at + 8
        const description = String.fromCharCode(...bytes.subarray(p, p + 256)).replace(/\0+$/, "")
        const ref = String.fromCharCode(...bytes.subarray(p + 288, p + 320)).replace(/\0+$/, "")
        return { description, ref, timeReference: view.getUint32(p + 338, true) + view.getUint32(p + 342, true) * 0x1_0000_0000 }
      }
      at += 8 + size + (size % 2)
    }
    return null
  }

  // What dev's By line wrote for this file (48cf9166a, audio-per-line.ts),
  // worked out by hand from its code: lines numbered in time order with the
  // hidden one not counted; an uncast line's character "(no character
  // assigned)"; start and end the line's own cue, seconds as stored; each
  // WAV stamped where the take sits following the source (line start, plus
  // the take's own offset, plus its head trim), at 48,000 samples a second.
  const DEV_HEADER = ["file", "line", "character", "start", "end", "start_seconds", "end_seconds", "cell_id"]
  const DEV_ROWS = [
    ["ep_en_L0001_Mary.wav", "1", "Mary", "00:00:00.500", "00:00:02.250", "0.5", "2.25", "c1"],
    ["ep_en_L0002_NO_CHARACTER.wav", "2", "(no character assigned)", "00:00:03.500", "00:00:05.000", "3.5", "5", "c3"],
    ["ep_en_L0003_NO_CHARACTER.wav", "3", "(no character assigned)", "00:00:05.500", "00:00:06.000", "5.5", "6", "c4"],
    // Dev wrote line 4 a copy of the same recording; it is now listed in
    // shared-lines.csv against line 3's file.
  ]
  const DEV_STAMPS: Record<string, { description: string; ref: string; timeReference: number }> = {
    "ep_en_L0001_Mary.wav": { description: "Mary - line 1", ref: "c1", timeReference: 0.875 * 48000 },
    "ep_en_L0002_NO_CHARACTER.wav": { description: "(no character assigned) - line 2", ref: "c3", timeReference: 3.5 * 48000 },
    "ep_en_L0003_NO_CHARACTER.wav": { description: "(no character assigned) - line 3", ref: "c4", timeReference: 5.5 * 48000 },
  }

  it("every column dev had, in dev's order and with dev's values, and the stamp inside each WAV", async () => {
    const { zip, manifest } = await run("wav")
    expect(manifest.header.slice(0, 8)).toEqual(DEV_HEADER)
    expect(manifest.rows.map((r) => r.slice(0, 8))).toEqual(DEV_ROWS)
    for (const [name, stamp] of Object.entries(DEV_STAMPS)) {
      expect(await stampOf(await zip.file(name)!.async("uint8array"))).toEqual(stamp)
    }
    // Exactly the files listed, and no second row naming any of them.
    expect(Object.keys(zip.files).filter((n) => n.endsWith(".wav")).sort()).toEqual(DEV_ROWS.map((r) => r[0]).sort())
    expect(new Set(manifest.rows.map((r) => r[0])).size).toBe(manifest.rows.length)
  })

  it("where it plays as heard is in new columns after cell_id; the lines voiced together are in also_lines and shared-lines.csv", async () => {
    const { manifest, shared } = await run("wav")
    expect(manifest.header).toEqual([
      ...DEV_HEADER, "heard_start", "heard_end", "heard_start_seconds", "heard_end_seconds", "reference", "piece", "take", "approved", "note", "also_lines",
    ])
    const col = (row: string[], name: string) => row[manifest.header.indexOf(name)]
    // Where each take plays as heard: the list's own answer.
    const heard = buildAsHeardList({ cells: project(), timing: "recordings", tracks: [MAIN] }).clips
    const heardOf = (id: string) => heard.find((c) => c.cellId === id)!
    expect(manifest.rows.map((r) => col(r, "heard_start"))).toEqual(["c1", "c3", "c4"].map((id) => timecode(heardOf(id).startSec)))
    expect(col(manifest.rows[1], "heard_start_seconds")).toBe(String(heardOf("c3").startSec))
    expect(col(manifest.rows[1], "heard_start_seconds")).not.toBe("3.5")
    expect(manifest.rows.map((r) => col(r, "also_lines"))).toEqual(["", "", "4"])
    expect(shared).toEqual({
      header: ["line", "cell_id", "file", "note"],
      rows: [["4", "c5", "ep_en_L0003_NO_CHARACTER.wav", "recorded together with line 3: its sound is in this file and it has no file of its own"]],
    })
  })

  it("without the box, as heard stays the meaning: start is where it plays, every line counted, one row per file still", async () => {
    const { manifest, shared } = await run("original")
    expect(manifest.header.slice(0, 8)).toEqual(DEV_HEADER)
    const col = (row: string[], name: string) => row[manifest.header.indexOf(name)]
    // (c3's take plays whole, so it is copied as it was saved.)
    expect(manifest.rows.map((r) => r[0])).toEqual(["ep_en_L0001_Mary.wav", "ep_en_L0003_NO_CHARACTER.webm", "ep_en_L0004_NO_CHARACTER.wav"])
    const heard = buildAsHeardList({ cells: project(), timing: "recordings", tracks: [MAIN] }).clips
    expect(col(manifest.rows[0], "start")).toBe(timecode(heard.find((c) => c.cellId === "c1")!.startSec))
    expect(col(manifest.rows[0], "start")).not.toBe("00:00:00.500")
    expect(col(manifest.rows[0], "source_start")).toBe("00:00:00.500")
    expect(col(manifest.rows[1], "character")).toBe("NO_CHARACTER")
    expect(new Set(manifest.rows.map((r) => r[0])).size).toBe(manifest.rows.length)
    expect(shared?.rows).toEqual([["5", "c5", "ep_en_L0004_NO_CHARACTER.wav", "recorded together with line 4: its sound is in this file and it has no file of its own"]])
  })
})
