// AQU-2488 (fifth review, Nov 10): the writers' findings of the fifth review
// ("exports-fifth-findings.md"), each as the scenario the reviewer gave. Audio
// is faked as in write.test.ts: each recording is a known length at a known
// level.

import { afterEach, describe, expect, it, vi } from "vitest"
import JSZip from "jszip"
import { quantisePcm16 } from "@/lib/audio/wav-encode"
import { exportAudioByCharacter } from "@/lib/export/audio-by-character"
import { exportAudioPerLine } from "@/lib/export/audio-per-line"
import { MAX_ENTRY_PART_BYTES } from "@/lib/export/safe-names"
import { buildAsHeardList, type AsHeardArgs } from "./list"
import { ClipStore, DAMAGED_ABOVE, mixInto } from "./render"
import { bundleAsHeard, exportAsHeard } from "./run"
import { MAIN, bookLine, fakeAudio, takeId, timedLine, wavSamples, withCutTake, withTake, type FakeRecording } from "./test-lines"
import { TITLE_BYTES, fileTitlePart, writeMix, writeStems } from "./write"

const rec = (cellId: string, slot?: string, tag?: string) => takeId(cellId, slot, tag)
const RATE = 48_000

function setup(cells: AsHeardArgs["cells"], recordings: Record<string, FakeRecording>, extra: Partial<AsHeardArgs> = {}) {
  const tracks = extra.tracks ?? [MAIN]
  const list = buildAsHeardList({ cells, timing: "source", tracks, ...extra })
  const audio = fakeAudio(recordings)
  const ctx = { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks }
  return { list, audio, ctx }
}

/** Five one-second lines of one voice, a second apart. */
const fiveLines = (level: (i: number) => number) => {
  const cells = Array.from({ length: 5 }, (_, i) => withTake(timedLine(`v${i}`, i * 2, i * 2 + 1), { ms: 1000 }))
  const recordings = Object.fromEntries(cells.map((c, i) => [rec(c.id), { sec: 1, level: level(i) }]))
  return { cells, recordings }
}

describe("finding 2: a file of one voice is written once, and nothing of it is held whole", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("a stem that never passes full scale: one pass, each take let go as soon as it is written", async () => {
    const { cells, recordings } = fiveLines(() => 0.5)
    const { list, ctx, audio } = setup(cells, recordings)
    const out = await writeStems(list, { ...ctx, by: "character" })
    expect(out.entries).toHaveLength(1)
    // Each recording fetched and decoded once.
    expect(audio.fetched).toHaveLength(5)
    expect(audio.decoded).toHaveLength(5)
    // One take's sound at a time, never the five.
    expect(out.peakCutBytes).toBeLessThanOrEqual(RATE * 4)
  })

  it("a stem that passes full scale is written again, turned down, from its recordings read again", async () => {
    const { cells, recordings } = fiveLines((i) => (i === 3 ? 1.25 : 0.5))
    const { list, ctx, audio } = setup(cells, recordings)
    const out = await writeStems(list, { ...ctx, by: "character" })
    // Twice: once as it is, once turned down.
    expect(audio.fetched).toHaveLength(10)
    expect(audio.decoded).toHaveLength(10)
    expect(out.peakCutBytes).toBeLessThanOrEqual(RATE * 4)
    expect(out.rows.every((r) => r.note.startsWith("turned down 2.0 dB to fit"))).toBe(true)
    // Progress counts each take once.
    const ticks: number[] = []
    await writeStems(list, { ...ctx, by: "character", onProgress: (done) => ticks.push(done) })
    expect(ticks).toEqual([1, 2, 3, 4, 5])
  })

  it("everything a store holds is let go when its file is finished, cancelled or failed", async () => {
    // One recording cut in two: both pieces are cut when the first is asked for.
    const cells = [withCutTake(bookLine("v1"), 2000, [{ trimStartMs: 0, trimEndMs: 1000 }, { trimStartMs: 1000, trimEndMs: 2000 }])]
    const { list, ctx } = setup(cells, { [rec("v1", undefined, "p1")]: { sec: 2, level: 0.5 } }, { timing: "recordings" })
    const store = new ClipStore(list.clips, ctx.io)
    await store.get(0)
    expect(store.heldCutBytes).toBe(2 * RATE * 4)
    store.dispose()
    expect(store.heldCutBytes).toBe(0)
    expect(store.soundSamples(1)).toBe(RATE)
  })

  it("the browser running out of storage is one plain sentence, not the browser's own words", async () => {
    const { cells, recordings } = fiveLines(() => 0.5)
    const audio = fakeAudio(recordings)
    vi.spyOn(Blob.prototype, "arrayBuffer").mockRejectedValue(
      new DOMException("The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.", "NotReadableError"),
    )
    const run = exportAudioByCharacter({
      cells, settings: undefined, projectId: "p1", langCode: "en", fileBase: "ep", timing: "source", tracks: [MAIN],
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    await expect(run).rejects.toMatchObject({
      name: "AudioFormatError", code: "write-failed",
      message: "The browser ran out of memory or storage while writing the audio, so the export stopped.",
    })
  })

  it("…and the same when it runs out while the zip is made", async () => {
    const { cells, recordings } = fiveLines(() => 0.5)
    const { list, ctx } = setup(cells, recordings)
    const out = await writeStems(list, { ...ctx, by: "character" })
    vi.spyOn(Blob.prototype, "arrayBuffer").mockRejectedValue(new DOMException("quota", "QuotaExceededError"))
    await expect(bundleAsHeard(out)).rejects.toMatchObject({ name: "AudioFormatError", code: "write-failed" })
  })
})

/** `fakeAudio`, with one sample of some recordings set to a value of its own. */
function withSamples(recordings: Record<string, FakeRecording>, set: Record<string, readonly [atSec: number, value: number]>) {
  const audio = fakeAudio(recordings)
  return {
    ...audio,
    decode: async (bytes: Uint8Array) => {
      const out = await audio.decode(bytes)
      const one = set[audio.decoded[audio.decoded.length - 1]]
      if (one) out[Math.round(one[0] * RATE)] = one[1]
      return out
    },
  }
}

/** A 16-bit mono WAV's samples, as stored. */
async function pcm16(blob: Blob): Promise<Int16Array> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const view = new DataView(bytes.buffer)
  let at = 12
  while (at + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(...bytes.subarray(at, at + 4))
    const size = view.getUint32(at + 4, true)
    if (id === "data") return new Int16Array(bytes.slice(at + 8, at + 8 + size).buffer)
    at += 8 + size + (size % 2)
  }
  throw new Error("no data chunk")
}

describe("finding 1: one bad sample never sets the level of a whole file", () => {
  it("the bound is 4 times full scale (+12 dBFS), past anything one take can reach", () => {
    // A take at full scale raised by the most the app allows, 6 dB, peaks at 2.
    expect(10 ** (6 / 20)).toBeLessThan(DAMAGED_ABOVE / 2 + 0.01)
    expect(DAMAGED_ABOVE).toBe(4)
  })

  // The values the third review tried at the sum, now in one take: each costs
  // that one sample, in a Mix and in a file of one voice alike.
  for (const shape of ["mix", "stems"] as const) {
    for (const bad of [Infinity, -Infinity, NaN, 3.4e38, 1e6, 50, -17, 5]) {
      it(`${String(bad)} in a take of a ${shape === "mix" ? "Mix" : "stem"}: silenced, counted, and nothing around it touched`, async () => {
        const cells = [withTake(timedLine("a", 0, 1), { ms: 1000 })]
        const tone = { [rec("a")]: { sec: 1, level: [0.5] } }
        const written = async (value: number) => {
          const audio = withSamples(tone, { [rec("a")]: [0.5, value] })
          const out = await exportAsHeard(
            { cells, timing: "source", tracks: [MAIN], io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode } },
            shape === "mix" ? { shape: "mix", name: "m" } : { shape: "stems", by: "character" },
          )
          return { bytes: new Uint8Array(await out.entries[0].data.arrayBuffer()), silenced: out.silencedSamples, notes: out.rows.map((r) => r.note) }
        }
        const got = await written(bad)
        const want = await written(0)
        expect([got.silenced, want.silenced]).toEqual([1, 0])
        expect(got.notes).toEqual(["1 damaged sample was written as silence"])
        expect(got.bytes.length).toBe(want.bytes.length)
        expect(got.bytes.every((v, i) => v === want.bytes[i])).toBe(true)
      })
    }
  }

  it("a 30 s narrator at 0.5 with one sample at 10: that sample is silenced and counted, and the stem is not turned down", async () => {
    const cells = [withTake(timedLine("n", 0, 30), { ms: 30_000 })]
    const audio = withSamples({ [rec("n")]: { sec: 30, level: 0.5 } }, { [rec("n")]: [10, 10] })
    const result = await exportAudioByCharacter({
      cells, settings: undefined, projectId: "p1", langCode: "en", fileBase: "ep", timing: "source", tracks: [MAIN],
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const stem = await pcm16(new Blob([(await zip.file("ep_en_NO_CHARACTER.wav")!.async("uint8array")) as BlobPart]))
    expect(stem[10 * RATE]).toBe(0)
    for (const sec of [0, 9.999, 10.001, 29.9]) expect(stem[Math.round(sec * RATE)]).toBe(quantisePcm16(0.5))
    expect(result.silencedSamples).toBe(1)
    const [, row] = (await zip.file("manifest.csv")!.async("string")).trim().split("\n")
    expect(row.endsWith(",1 damaged sample was written as silence")).toBe(true)
    expect(row).not.toMatch(/turned down/)
  })

  it("nine takes each at full scale raised 6 dB, over each other: sound, never damage; the stem is turned down to fit", async () => {
    const cells = Array.from({ length: 9 }, (_, i) => withTake(timedLine(`v${i}`, 0, 1), { ms: 1000, gainDb: 6 }))
    const { list, ctx } = setup(cells, Object.fromEntries(cells.map((c) => [rec(c.id), { sec: 1, level: 1 }])))
    const out = await writeStems(list, { ...ctx, by: "character" })
    expect(out.silencedSamples).toBe(0)
    // Nine times 1.995 is 17.96, 25.09 dB over full scale.
    expect(out.rows[0].note).toBe("turned down 25.1 dB to fit; loudest at 00:00:00.000")
  })

  it("in a Mix, a damaged sample of one take leaves the take under it sounding", async () => {
    const cells = [withTake(timedLine("a", 0, 1), { ms: 1000 }), withTake(timedLine("b", 0, 1), { ms: 1000 })]
    const audio = withSamples({ [rec("a")]: { sec: 1, level: 0.3 }, [rec("b")]: { sec: 1, level: 0.2 } }, { [rec("a")]: [0.5, Number.NaN] })
    const list = buildAsHeardList({ cells, timing: "source", tracks: [MAIN] })
    const out = await writeMix(list, { io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }, tracks: [MAIN], name: "m" })
    const wav = await wavSamples(out.entries[0].data)
    expect(Number(wav.at(0.5).toFixed(3))).toBe(0.2)
    expect(Number(wav.at(0.4).toFixed(3))).toBe(0.5)
    expect(out.silencedSamples).toBe(1)
  })

  it("a file counts only the damaged samples it holds: none in the part of a take cut off at its start", async () => {
    const cells = [withTake(bookLine("v"), { ms: 1000 })]
    const audio = withSamples({ [rec("v")]: { sec: 1, level: 0.1 } }, { [rec("v")]: [0.25, Number.POSITIVE_INFINITY] })
    const list = buildAsHeardList({ cells, timing: "recordings", tracks: [MAIN] })
    const io = { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode }
    // The take's first half second is before the file's 0:00.
    const head = await mixInto([{ index: 0, at: -RATE / 2 }], RATE / 2, new ClipStore(list.clips, io), async () => {})
    const tail = await mixInto([{ index: 0, at: 0 }], RATE / 2, new ClipStore(list.clips, io), async () => {})
    expect([head, tail]).toEqual([0, 1])
  })

  it("a Mix's turned-down file of one voice names its loudest moment, on its own clock", async () => {
    const cells = [withTake(bookLine("v1"), { ms: 2000 }), withTake(bookLine("v2"), { ms: 2000, gainDb: 6 })]
    const { list, ctx } = setup(cells, { [rec("v1")]: { sec: 2, level: 0.5 }, [rec("v2")]: { sec: 2, level: [0.5, 0.7] } }, { timing: "recordings" })
    const out = await exportAsHeard(
      { cells, timing: "recordings", tracks: [MAIN], io: ctx.io },
      { shape: "mix", name: "ch", oneVoiceAsRecorded: true },
    )
    // v2's second second, 0.7 raised 6 dB: 1.397, 2.9 dB over (3.0 down), at 0:03.
    expect(out.rows.map((r) => r.note)).toEqual(["turned down 3.0 dB to fit; loudest at 00:00:03.000", "turned down 3.0 dB to fit; loudest at 00:00:03.000"])
    expect(list.totalSec).toBe(4)
  })
})

describe("finding 5: an export made again names every file as before", () => {
  // 156 bytes: before, short enough to stay whole beside PETER and JOHN, and
  // cut once a long character joined them.
  const TITLE = "Living on the Edge with Chip Ingram - When Everything Around You Is Falling Apart - A Study - Session 03 of the Series on Hope in Hard Times - Part 12 of 20"
  const bytes = (t: string) => new TextEncoder().encode(t).byteLength
  const cast: Record<string, string> = { a: "PETER", b: "JOHN", c: "BARTHOLOMEW SON OF TALMAI THE ELDER" }

  /** The audio files' names, of an export of `ids`' lines. */
  async function names(shape: "line" | "character", ids: readonly string[], approved: (id: string) => boolean = () => true): Promise<string[]> {
    const cells = ids.map((id, i) => withTake(timedLine(id, i * 2, i * 2 + 1), { ms: 1000, approvals: approved(id) ? 1 : 0 }))
    const audio = fakeAudio(Object.fromEntries(ids.map((id) => [rec(id), { sec: 1, level: 0.1 }])))
    const args = {
      cells, settings: undefined, resolveName: (cell: { id: string }) => cast[cell.id], projectId: "p1", langCode: "en", fileBase: TITLE,
      timing: "source" as const, tracks: [MAIN], onlyApproved: true, fetchBytes: audio.fetchBytes, decode: audio.decode,
    }
    const blob = shape === "line" ? (await exportAudioPerLine({ ...args, format: "wav" })).blob : (await exportAudioByCharacter(args)).blob
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    return Object.keys(zip.files).filter((n) => n.endsWith(".wav")).sort()
  }

  it("the cut is made from the title alone, to one fixed length, with a code made from all of it", () => {
    expect(bytes(TITLE)).toBeGreaterThan(TITLE_BYTES)
    const cut = fileTitlePart(TITLE)
    expect(bytes(cut)).toBeLessThanOrEqual(TITLE_BYTES)
    expect(cut).toMatch(/^Living_on_the_Edge.*Part_12_of_20~[0-9a-f]{6}$/)
    // The same title, the same cut, whatever export it is in.
    expect(fileTitlePart(TITLE)).toBe(cut)
  })

  for (const shape of ["line", "character"] as const) {
    it(`By ${shape}: a line cast with a long name added, or a take approved, renames nothing else`, async () => {
      const before = await names(shape, ["a", "b"])
      const withLong = await names(shape, ["a", "b", "c"])
      expect(before.every((n) => withLong.includes(n))).toBe(true)
      const oneWithheld = await names(shape, ["a", "b", "c"], (id) => id !== "c")
      expect(oneWithheld).toEqual(before)
      for (const n of withLong) expect(bytes(n)).toBeLessThanOrEqual(MAX_ENTRY_PART_BYTES)
    })
  }
})

describe("finding 6: the WAV box ticked or not, the lists are made from the same measurements; only the bytes differ", () => {
  // One line of each kind the reviewer measured, and one plain one.
  const cells = [
    withTake(timedLine("plain", 0, 1), { ms: 1000 }),
    // Stored as 2 s; it decodes to 2.3 s, which is what Play plays.
    withTake(timedLine("long", 2, 4), { ms: 2000 }),
    withTake(timedLine("hot", 6, 7), { ms: 1000 }),
    withTake(timedLine("nan", 8, 9), { ms: 1000 }),
    withTake(timedLine("broken", 10, 11), { ms: 1000 }),
  ]
  const recordings = {
    [rec("plain")]: { sec: 1, level: 0.1 },
    [rec("long")]: { sec: 2.3, level: 0.1 },
    [rec("hot")]: { sec: 1, level: 1.05 },
    [rec("nan")]: { sec: 1, level: 0.1 },
    [rec("broken")]: { sec: 1, level: 0.1, broken: true },
  }

  async function exported(format: "original" | "wav") {
    const audio = withSamples(recordings, { [rec("nan")]: [0.5, Number.NaN] })
    const result = await exportAudioPerLine({
      cells, settings: undefined, projectId: "p1", langCode: "en", timing: "source", tracks: [MAIN], format,
      fetchBytes: audio.fetchBytes, decode: audio.decode,
    })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    const text = async (name: string) => (await zip.file(name)?.async("string")) ?? ""
    return {
      names: Object.keys(zip.files).filter((n) => /\.(wav|webm)$/.test(n)).sort(),
      // Every file named as it would be with the box ticked.
      manifest: (await text("manifest.csv")).replace(/\.webm,/g, ".wav,"),
      notExported: await text("not-exported.csv"),
      skipped: result.skipped,
      bytes: async (name: string) => zip.file(name)!.async("uint8array"),
    }
  }

  // AQU-2488 (sixth review, Nov 11): but for the one this browser cannot
  // decode: never lost, it is copied as saved with the box off, and left out
  // with it ticked (writers.sixth-review.test.ts).
  it("the same rows, ends, notes and reasons, apart from the file endings and the one this browser cannot decode", async () => {
    const ticked = await exported("wav")
    const off = await exported("original")
    const others = (csv: string) => csv.split("\n").filter((r) => !r.includes(",broken,")).join("\n")
    expect(others(off.manifest)).toBe(ticked.manifest)
    expect(off.manifest).toMatch(/,broken,.*,"this browser could not read it: copied as saved, not measured",$/m)
    expect(off.notExported).toBe("")
    expect([off.skipped, ticked.skipped]).toEqual([0, 1])
    const rows = ticked.manifest.trim().split("\n").map((r) => r.split(","))
    const col = (name: string) => rows[0].indexOf(name)
    const row = (id: string) => rows.find((r) => r[col("cell_id")] === id)!
    // The decoded length, as Play plays it.
    expect(row("long")[col("end_seconds")]).toBe("4.3")
    expect(row("hot")[col("note")]).toBe("turned down 0.5 dB to fit; loudest at 00:00:06.000")
    expect(row("nan")[col("note")]).toBe("1 damaged sample was written as silence")
    expect(ticked.notExported).toMatch(/^5,NO_CHARACTER,"this browser could not read the recording; untick Convert to WAV \(and Add session files, which needs it\) to get it as it was saved, or try another browser",.*,broken$/m)
  })

  it("off, a take is copied as saved only when that is the file it would be; the others are written, and the broken one is copied as saved off and left out ticked", async () => {
    const off = await exported("original")
    expect(off.names).toEqual([
      "en_L0001_NO_CHARACTER.webm", "en_L0002_NO_CHARACTER.webm", "en_L0003_NO_CHARACTER.wav", "en_L0004_NO_CHARACTER.wav", "en_L0005_NO_CHARACTER.webm",
    ])
    // The copies are the stored bytes.
    expect([...(await off.bytes("en_L0002_NO_CHARACTER.webm"))][0]).toBe(0xfa)
    expect((await exported("wav")).names).toEqual([
      "en_L0001_NO_CHARACTER.wav", "en_L0002_NO_CHARACTER.wav", "en_L0003_NO_CHARACTER.wav", "en_L0004_NO_CHARACTER.wav",
    ])
  })
})

describe("finding 7: every list says each line's own times in its source, beside where its take plays", () => {
  it("following the recordings, a take that plays at 0:00 still names its cue, 0:10 to 0:12, in every export kind", async () => {
    const cells = [withTake(timedLine("a", 10, 12), { ms: 1500 }), withTake(timedLine("b", 20, 21), { ms: 1000 })]
    const audio = () => fakeAudio({ [rec("a")]: { sec: 1.5, level: 0.1 }, [rec("b")]: { sec: 1, level: 0.2 } })
    const shared = { cells, settings: undefined, projectId: "p1", langCode: "en", timing: "recordings" as const, tracks: [MAIN] }
    const lists: Record<string, string> = {}
    const read = async (blob: Blob) => (await JSZip.loadAsync(await blob.arrayBuffer())).file("manifest.csv")!.async("string")
    let a = audio()
    lists["By line, box off"] = await read((await exportAudioPerLine({ ...shared, fetchBytes: a.fetchBytes, decode: a.decode })).blob)
    a = audio()
    lists["By line, box on"] = await read((await exportAudioPerLine({ ...shared, format: "wav", fetchBytes: a.fetchBytes, decode: a.decode })).blob)
    a = audio()
    lists["By character"] = await read((await exportAudioByCharacter({ ...shared, fetchBytes: a.fetchBytes, decode: a.decode })).blob)
    for (const [kind, csv] of Object.entries(lists)) {
      const [header, ...rows] = csv.trim().split("\n").map((r) => r.split(","))
      const at = (name: string) => header.indexOf(name)
      // Right after where the take plays.
      expect(header.slice(at("end_seconds") + 1, at("end_seconds") + 5), kind).toEqual(["source_start", "source_end", "source_start_seconds", "source_end_seconds"])
      const row = rows.find((r) => r[at("cell_id")] === "a")!
      expect([row[at("start_seconds")], row[at("end_seconds")]], kind).toEqual(["0", "1.5"])
      expect(row.slice(at("source_start"), at("source_end_seconds") + 1), kind).toEqual(["00:00:10.000", "00:00:12.000", "10", "12"])
    }
  })
})
